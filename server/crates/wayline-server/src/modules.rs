use std::{
    fmt,
    future::Future,
    path::Path,
    pin::Pin,
    sync::{Arc, Mutex, PoisonError},
};

use axum::Router;
use std::collections::BTreeMap;
use wayline_kit::{BackgroundTask, Module, Readiness, Release, Settings, Shared};

use wayline_model::{Coverage, NotReady, Source};

type ReadyCheck = Box<dyn Fn() -> Pin<Box<dyn Future<Output = Readiness> + Send>> + Send + Sync>;
type ReleaseReload =
    Box<dyn Fn(Release) -> Pin<Box<dyn Future<Output = anyhow::Result<()>> + Send>> + Send + Sync>;

struct Entry {
    name: &'static str,
    coverage: Vec<Vec<[f64; 2]>>,
    /// The server's own coverage, for a module that states none.
    server_coverage: Vec<Vec<[f64; 2]>>,
    reach: Box<dyn Fn() -> Vec<[f64; 4]> + Send + Sync>,
    routes: Router,
    ready: ReadyCheck,
    reload: ReleaseReload,
}

/// The modules switched on for this host, built from their settings sections.
#[derive(Default)]
pub struct Modules {
    entries: Vec<Entry>,
    tasks: Mutex<Vec<BackgroundTask>>,
    check_only: bool,
    /// When only checking settings, the modules whose sections were read and checked, each with
    /// the area its section states.
    checked: Vec<(&'static str, Vec<Vec<[f64; 2]>>)>,
    /// Old paths that modules still serve, outside the API base. See `legacy.rs`.
    legacy: Vec<Router>,
}

impl fmt::Debug for Modules {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Modules")
            .field("names", &self.names())
            .field("tasks", &self.tasks)
            .field("check_only", &self.check_only)
            .finish()
    }
}

impl Modules {
    /// No modules yet. Use [`Modules::add`] for each one.
    pub fn new() -> Self {
        Self::default()
    }

    /// Reads `M`'s settings section and, if it is switched on, builds `M`. When only checking
    /// settings (`wayline check` and `wayline doctor`), the section is read and checked but
    /// nothing is built.
    ///
    /// Gives back the module when it was built, for wiring that only this crate does, such as
    /// compatibility routes.
    pub async fn add<M: Module>(
        &mut self,
        settings: &mut Settings,
        shared: &Shared,
    ) -> anyhow::Result<Option<Arc<M>>> {
        let Some(section) = settings.take_module::<M::Config>(M::NAME)? else {
            return Ok(None);
        };
        if self.check_only {
            self.checked.push((M::NAME, section.coverage));
            return Ok(None);
        }
        let coverage = section.coverage;
        // A module answers for its own area when its section states one, else the server's.
        let module = if coverage.is_empty() {
            M::build(section.config, shared).await?
        } else {
            M::build(
                section.config,
                &shared.clone().with_coverage(coverage.clone()),
            )
            .await?
        };
        let module = Arc::new(module);
        let routes = module.routes();
        self.tasks
            .get_mut()
            .unwrap_or_else(PoisonError::into_inner)
            .extend(module.tasks());
        let ready_module = Arc::clone(&module);
        let ready: ReadyCheck = Box::new(move || {
            let module = Arc::clone(&ready_module);
            Box::pin(async move { module.ready().await })
        });
        let release_module = Arc::clone(&module);
        let reload: ReleaseReload = Box::new(move |release| {
            let module = Arc::clone(&release_module);
            Box::pin(async move { module.on_release(&release).await })
        });
        let reach_module = Arc::clone(&module);
        self.entries.push(Entry {
            name: M::NAME,
            coverage,
            server_coverage: shared.coverage().to_vec(),
            reach: Box::new(move || reach_module.reach()),
            routes,
            ready,
            reload,
        });
        Ok(Some(module))
    }

    /// Serves old paths for a module, outside the API base.
    pub(crate) fn add_legacy(&mut self, routes: Router) {
        self.legacy.push(routes);
    }

    /// The old paths modules still serve.
    pub(crate) fn legacy_routes(&self) -> impl Iterator<Item = Router> + '_ {
        self.legacy.iter().cloned()
    }

    /// The area of each module that states one, or answers beyond the server's, by name, for
    /// the server document.
    pub fn coverage(&self) -> BTreeMap<String, Coverage> {
        self.entries
            .iter()
            .map(|entry| {
                let mut rings = entry.coverage.clone();
                let boxes = (entry.reach)();
                if !boxes.is_empty() {
                    if rings.is_empty() {
                        rings = entry.server_coverage.clone();
                    }
                    // With no stated area there is no limit to widen.
                    if !rings.is_empty() {
                        rings.extend(boxes.into_iter().map(|[west, south, east, north]| {
                            vec![
                                [west, south],
                                [east, south],
                                [east, north],
                                [west, north],
                                [west, south],
                            ]
                        }));
                    }
                }
                (entry.name, rings)
            })
            .chain(
                self.checked
                    .iter()
                    .map(|(name, coverage)| (*name, coverage.clone())),
            )
            .filter_map(|(name, rings)| {
                Coverage::from_rings(&rings).map(|area| (name.to_owned(), area))
            })
            .collect()
    }

    /// The names of the modules switched on, in the order they were added. When only checking
    /// settings, these are the modules that would be switched on.
    pub fn names(&self) -> Vec<String> {
        self.entries
            .iter()
            .map(|entry| entry.name)
            .chain(self.checked.iter().map(|(name, _)| *name))
            .map(str::to_owned)
            .collect()
    }

    /// Each module's routes, to mount under the API base.
    pub(crate) fn routes(&self) -> impl Iterator<Item = Router> + '_ {
        self.entries.iter().map(|entry| entry.routes.clone())
    }

    /// The modules that aren't ready, with their reasons.
    pub async fn not_ready(&self) -> Vec<NotReady> {
        let mut not_ready = Vec::new();
        for entry in &self.entries {
            if let Readiness::NotReady(reason) = (entry.ready)().await {
                not_ready.push(NotReady {
                    module: entry.name.to_owned(),
                    reason,
                });
            }
        }
        not_ready
    }

    /// Loads a new data release in every enabled module without replacing its routes.
    pub async fn on_release(&self, release: &Release) -> anyhow::Result<()> {
        for entry in &self.entries {
            (entry.reload)(release.clone())
                .await
                .map_err(|error| anyhow::anyhow!("reloading {}: {error:#}", entry.name))?;
        }
        Ok(())
    }

    /// Takes the modules' background work, for the server to run.
    pub fn take_tasks(&self) -> Vec<BackgroundTask> {
        std::mem::take(&mut *self.tasks.lock().unwrap_or_else(PoisonError::into_inner))
    }
}

/// Builds every module that `settings` switches on, then refuses any section no module took.
/// With `check_only`, sections are read and checked but nothing is built.
///
/// Each module crate is added here with one line, in this form:
/// `modules.add::<wayline_search::Search>(settings, shared).await?;`
pub async fn build_modules(
    settings: &mut Settings,
    shared: &Shared,
    check_only: bool,
) -> anyhow::Result<Modules> {
    let mut modules = Modules {
        check_only,
        ..Modules::default()
    };
    // Every answer a module gives names this server as its source, and a module answers for
    // the server's area unless its own section states a smaller one.
    let identity = &settings.server.identity;
    let shared = &shared
        .clone()
        .with_source(Source {
            server: identity.id.clone(),
            name: identity.name.clone(),
        })
        .with_coverage(identity.coverage.clone());
    modules
        .add::<wayline_context::Context>(settings, shared)
        .await?;
    modules
        .add::<wayline_routing::Routing>(settings, shared)
        .await?;
    if let Some(accounts) = modules
        .add::<wayline_accounts::Accounts>(settings, shared)
        .await?
    {
        modules.add_legacy(crate::legacy::accounts(&accounts));
    }
    modules
        .add::<wayline_search::Search>(settings, shared)
        .await?;
    modules
        .add::<wayline_places::Places>(settings, shared)
        .await?;
    // Departure boards carry the live module's alerts, and live connections can follow boards.
    let live = modules.add::<wayline_live::Live>(settings, shared).await?;
    // The vehicles' lines and trips come from the timetables the last sync gave the planner.
    if let Some(live) = &live
        && settings.data.transit.enabled
        && !settings.data.folder.is_empty()
    {
        live.use_timetables(&Path::new(&settings.data.folder).join("current/transit"));
    }
    let transit_shared = match &live {
        Some(live) => &shared.clone().with_alerts(Arc::clone(live) as _),
        None => shared,
    };
    let transit = modules
        .add::<wayline_transit::Transit>(settings, transit_shared)
        .await?;
    if let (Some(live), Some(transit)) = (live, transit) {
        live.connect_boards(transit);
    }
    modules
        .add::<wayline_packs::Packs>(settings, shared)
        .await?;
    // cargo xtask new-module adds one line per module above this line.
    settings.refuse_unknown_modules()?;
    Ok(modules)
}
