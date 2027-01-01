//! Serves the built web app (`dist/`) and its map files beside the API, on the same port.
//!
//! The API, the health checks and the server document keep their paths and their middleware,
//! and answer under `web.base_path` too, where the web app looks for them beside its page.
//! Every other request under `web.base_path` is a file from `web.root`: map archives answer
//! range requests, files with a content hash in their name are cached for a year, and the
//! pages are checked again on every visit. A path with no file and no extension, such as a
//! link into the app, gets `index.html`.
//!
//! When `wayline data sync` has a data folder, files its stages make for the web app, such as
//! the main roads archive, are served from `current/site/` in front of the web app's own, so a
//! new release reaches visitors as soon as `current` points at it.
//!
//! Streets are worked out from the basemap when the app asks for them (`streets.rs`).
//!
//! When the server's settings name its own OpenStreetMap or Wikimedia app, the pages that need it
//! carry its client id, so one build of the web app works on every site. The files themselves
//! aren't changed: only a browser opening the page gets it that way, and the offline download,
//! which checks each file's hash, gets the file as built.
//!
//! Files that neither has are looked for in the `web.fallback` folders, in order: map files that
//! sync doesn't build yet, kept from an older build of the web app.

use std::{
    convert::Infallible,
    hash::{DefaultHasher, Hash as _, Hasher as _},
    path::{Path, PathBuf},
    sync::Arc,
};

use axum::{
    Router,
    body::Body,
    extract::Request,
    http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header},
    response::{Html, IntoResponse as _, Response},
};
use tower::{ServiceBuilder, ServiceExt as _};
use tower_http::{
    compression::{
        CompressionLayer,
        predicate::{DefaultPredicate, NotForContentType, Predicate as _},
    },
    services::{ServeDir, ServeFile},
};
use wayline_kit::{Settings, WebSettings};

use crate::streets::Streets;

/// A year, for files whose names change whenever their contents do.
pub(crate) const IMMUTABLE: &str = "public, max-age=31536000, immutable";
/// Pages and files with fixed names: the browser may keep them but asks again each time.
pub(crate) const REVALIDATE: &str = "no-cache";

/// The client ids of the site's own apps at the services people sign in to. They aren't secret.
#[derive(Debug, Clone, Default)]
pub struct ClientIds {
    /// OpenStreetMap, for editing the map and signing in to accounts.
    pub osm: String,
    /// Wikimedia, for uploading photos.
    pub wikimedia: String,
}

impl ClientIds {
    /// The ids in the settings of the modules that are switched on. Read before the modules are
    /// built, which takes their settings.
    #[must_use]
    pub fn from_settings(settings: &Settings) -> Self {
        let id = |module: &str, setting: &str| {
            settings
                .modules
                .get(module)
                .filter(|section| {
                    section.get("enabled").and_then(toml::Value::as_bool) != Some(false)
                })
                .and_then(|section| section.get(setting))
                .and_then(toml::Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        Self {
            osm: id("accounts", "osm_client_id"),
            wikimedia: id("context", "wikimedia_client_id"),
        }
    }

    /// The tags the web app reads them from, or nothing when there are none.
    fn tags(&self) -> String {
        [("osm", &self.osm), ("wikimedia", &self.wikimedia)]
            .into_iter()
            .filter(|(_, id)| !id.is_empty())
            .map(|(service, id)| {
                format!(
                    "<meta name=\"wayline-{service}-client-id\" content=\"{}\">",
                    attribute(id)
                )
            })
            .collect()
    }
}

/// Text that is safe between double quotes in HTML.
fn attribute(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
}

/// Paths that belong to the server, whatever the base path.
fn is_server_path(path: &str) -> bool {
    path.starts_with("/api/")
        || path.starts_with("/.well-known/")
        || path == "/healthz"
        || path == "/readyz"
}

/// Puts the web app in front of `api`, the router `crate::router` builds. Fails when the web
/// app's folder has no `index.html`, so a wrong path is found at start, not by visitors.
pub fn with_site(
    api: Router,
    web: &WebSettings,
    data_folder: Option<&Path>,
    client_ids: &ClientIds,
) -> anyhow::Result<Router> {
    let root = PathBuf::from(&web.root);
    let index = root.join("index.html");
    if !index.is_file() {
        anyhow::bail!(
            "web.root: {} has no index.html; build the web app (npm run build) and point web.root at its dist folder",
            root.display()
        );
    }
    let data = data_folder.map(|folder| folder.join("current").join("site"));
    let folders = data
        .iter()
        .chain([&root])
        .cloned()
        .chain(web.fallback.iter().map(PathBuf::from))
        .collect();
    let mut fallback = Vec::with_capacity(web.fallback.len());
    for folder in &web.fallback {
        if !Path::new(folder).is_dir() {
            anyhow::bail!("web.fallback: {folder} is not a folder");
        }
        fallback.push(serve_dir(folder));
    }
    let base = web.base_path.clone();
    let files = serve_dir(&root).append_index_html_on_directories(true);
    let site = Site {
        files,
        fallback,
        data: data.map(serve_dir),
        streets: Arc::new(Streets::new(folders)),
        index: ServeFile::new(index),
        root,
        tags: client_ids.tags(),
    };
    // Text the build didn't compress ahead is compressed here; map archives are already
    // compressed and are read in ranges.
    let compression = CompressionLayer::new().compress_when(
        DefaultPredicate::new().and(NotForContentType::const_new("application/octet-stream")),
    );
    let site = ServiceBuilder::new()
        .layer(compression)
        .service_fn(move |request| {
            let site = site.clone();
            async move { Ok::<_, Infallible>(site.serve(request).await) }
        });

    Ok(Router::new().fallback(move |request: Request| {
        let api = api.clone();
        let site = site.clone();
        let base = base.clone();
        async move {
            let path = request.uri().path().to_owned();
            match route(&path, &base) {
                Route::Site(inside) => {
                    let request = with_path(request, &inside);
                    match site.oneshot(request).await {
                        Ok(response) => response.map(Body::new),
                        Err(never) => match never {},
                    }
                }
                Route::Api(inside) => {
                    let request = match inside {
                        Some(inside) => with_path(request, &inside),
                        None => request,
                    };
                    match api.oneshot(request).await {
                        Ok(response) => response,
                        Err(never) => match never {},
                    }
                }
            }
        }
    }))
}

/// Files from `folder`, sending the `.br` or `.gz` copy the web app's build wrote beside a file
/// when the visitor accepts it, so the server doesn't compress the same file for every visitor.
fn serve_dir(folder: impl AsRef<Path>) -> ServeDir {
    ServeDir::new(folder)
        .precompressed_br()
        .precompressed_gzip()
}

/// Where a request goes.
#[derive(Debug, PartialEq, Eq)]
enum Route {
    /// To the API, at the server path given when it differs from the request's.
    Api(Option<String>),
    /// To the web app, at this path inside it.
    Site(String),
}

/// Sends server paths to the API, both at the root and under the base path, since the web app
/// asks for `api/...` and `.well-known/...` next to its own page; everything else under the base
/// path to the web app, and the rest to the API, which answers what it knows.
fn route(path: &str, base: &str) -> Route {
    if is_server_path(path) {
        return Route::Api(None);
    }
    match site_path(path, base) {
        Some(inside) if is_server_path(&inside) => Route::Api(Some(inside)),
        Some(inside) => Route::Site(inside),
        None => Route::Api(None),
    }
}

/// The path inside the web app for a request path, when it is under the base path.
fn site_path(path: &str, base: &str) -> Option<String> {
    if base == "/" {
        return Some(path.to_owned());
    }
    if path == base.trim_end_matches('/') {
        return Some("/".to_owned());
    }
    path.strip_prefix(base.trim_end_matches('/'))
        .filter(|rest| rest.starts_with('/'))
        .map(str::to_owned)
}

/// The request with its path replaced, keeping the query.
fn with_path(mut request: Request, path: &str) -> Request {
    let target = match request.uri().query() {
        Some(query) => format!("{path}?{query}"),
        None => path.to_owned(),
    };
    if let Ok(uri) = target.parse::<Uri>() {
        *request.uri_mut() = uri;
    }
    request
}

#[derive(Debug, Clone)]
struct Site {
    files: ServeDir,
    /// The current data release's files for the web app, tried first.
    data: Option<ServeDir>,
    /// Streets worked out from those files.
    streets: Arc<Streets>,
    /// Folders tried, in order, when neither the release nor the web app has the file.
    fallback: Vec<ServeDir>,
    index: ServeFile,
    /// The web app's folder, to read the pages that get `tags`.
    root: PathBuf,
    /// What to add to those pages. Empty leaves them as they are.
    tags: String,
}

/// The page a path opens, when it is one that signs people in. Any other path without an
/// extension is a link into the app, once no file is found for it.
fn sign_in_page(path: &str) -> Option<&'static str> {
    match path {
        "/" | "/index.html" => Some("index.html"),
        "/osm-login.html" => Some("osm-login.html"),
        _ => None,
    }
}

/// Whether a browser is opening the address, rather than a script reading the file.
fn opens_page(method: &Method, headers: &HeaderMap) -> bool {
    (method == Method::GET || method == Method::HEAD)
        && headers
            .get(header::ACCEPT)
            .and_then(|accept| accept.to_str().ok())
            .is_some_and(|accept| accept.contains("text/html"))
}

/// A copy of a request with no body, which is all a file request needs.
fn copy_of(request: &Request) -> Request {
    let mut copy = Request::new(Body::empty());
    *copy.method_mut() = request.method().clone();
    *copy.uri_mut() = request.uri().clone();
    *copy.headers_mut() = request.headers().clone();
    copy
}

/// The answer from `folder`, unless it has no such file.
async fn found_in(folder: &ServeDir, request: Request) -> Option<Response> {
    let response = match folder.clone().oneshot(request).await {
        Ok(response) => response.map(Body::new),
        Err(never) => match never {},
    };
    (response.status() != StatusCode::NOT_FOUND).then_some(response)
}

/// The answer, telling browsers not to guess what a file is or say where a visitor came from.
fn safe(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response
}

impl Site {
    /// A page with the site's client ids in it, or nothing when it has none to add or the file
    /// can't be read.
    async fn page_with_ids(&self, page: &str, headers: &HeaderMap) -> Option<Response> {
        if self.tags.is_empty() {
            return None;
        }
        let html = tokio::fs::read_to_string(self.root.join(page)).await.ok()?;
        let html = html.replacen("</head>", &format!("{}</head>", self.tags), 1);
        let mut hash = DefaultHasher::new();
        html.hash(&mut hash);
        // Weak, since the page is compressed in more than one way after this.
        let etag = format!("W/\"{:016x}\"", hash.finish());
        let unchanged = headers
            .get(header::IF_NONE_MATCH)
            .and_then(|known| known.to_str().ok())
            .is_some_and(|known| known.split(',').any(|known| known.trim() == etag));
        let etag = [(header::ETAG, etag)];
        Some(if unchanged {
            (StatusCode::NOT_MODIFIED, etag).into_response()
        } else {
            (etag, Html(html)).into_response()
        })
    }

    async fn serve(&self, request: Request) -> Response {
        let path = request.uri().path().to_owned();
        let street_tile = self
            .streets
            .answer(&path, request.uri().query(), request.headers());
        if let Some(response) = street_tile.await {
            return safe(response);
        }
        if too_long_for_a_file(&path) {
            return safe((StatusCode::NOT_FOUND, "not found").into_response());
        }
        let headers =
            opens_page(request.method(), request.headers()).then(|| request.headers().clone());
        let versioned = request
            .uri()
            .query()
            .is_some_and(|query| query.split('&').any(|pair| pair.starts_with("v=")));
        let app_link = Path::new(&path).extension().is_none();
        let mut request = Some(request);
        let mut found = None;
        if let Some(page) = sign_in_page(&path)
            && let Some(headers) = &headers
        {
            found = self.page_with_ids(page, headers).await;
        }
        if found.is_none()
            && let Some(data) = &self.data
            && let Some(req) = request.as_ref()
        {
            found = found_in(data, copy_of(req)).await;
        }
        if found.is_none() {
            let files_request = if self.fallback.is_empty() && !app_link {
                request.take()
            } else {
                request.as_ref().map(copy_of)
            };
            if let Some(req) = files_request {
                found = found_in(&self.files, req).await;
            }
        }
        for folder in &self.fallback {
            if found.is_some() {
                break;
            }
            if let Some(req) = request.as_ref() {
                found = found_in(folder, copy_of(req)).await;
            }
        }
        let (mut response, page) = if found.is_none() && app_link {
            let page = match &headers {
                Some(headers) => self.page_with_ids("index.html", headers).await,
                None => None,
            };
            let page = match (page, request) {
                (Some(page), _) => page,
                (None, Some(req)) => match self.index.clone().oneshot(req).await {
                    Ok(response) => response.map(Body::new),
                    Err(never) => match never {},
                },
                (None, None) => (StatusCode::NOT_FOUND, "not found").into_response(),
            };
            (page, true)
        } else {
            let response = match found {
                Some(response) => response,
                None => (StatusCode::NOT_FOUND, "not found").into_response(),
            };
            (response, path.ends_with('/') || path.ends_with(".html"))
        };
        let status = response.status();
        let headers = response.headers_mut();
        if status.is_success() || status == StatusCode::NOT_MODIFIED {
            let cache = if !page && (versioned || hashed_name(&path)) {
                IMMUTABLE
            } else {
                REVALIDATE
            };
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
            // The same address answers in Brotli, gzip or plain, by the visitor's
            // Accept-Encoding, so a cache in between must keep them apart.
            let binary = headers
                .get(header::CONTENT_TYPE)
                .is_some_and(|kind| kind.as_bytes() == b"application/octet-stream");
            if page && !self.tags.is_empty() {
                // A browser opening the page and a script reading it get different answers.
                headers.insert(
                    header::VARY,
                    HeaderValue::from_static("accept, accept-encoding"),
                );
            } else if !binary && !headers.contains_key(header::VARY) {
                headers.insert(header::VARY, HeaderValue::from_static("accept-encoding"));
            }
        }
        safe(response)
    }
}

/// Whether no file could be at this path, because a name in it, or all of it, is longer than
/// file systems take. Looking one up fails with an error rather than finding nothing.
fn too_long_for_a_file(path: &str) -> bool {
    // A percent escape is three characters for one byte of the name.
    let bytes = |part: &str| part.len() - 2 * part.matches('%').count().min(part.len() / 3);
    // Room for the `.br` or `.gz` of a compressed copy, and for the folder before the path.
    path.split('/').any(|name| bytes(name) > 250) || bytes(path) > 3000
}

/// True for a file whose name changes with its contents: anything under `assets/`, where the
/// web app's build puts hashed files, or a name with a run of at least 8 hex digits or
/// letters-and-digits after a `-` or `.`, as in `index-B4x9kQ2a.js` or `region.3f2a…pmtiles`.
fn hashed_name(path: &str) -> bool {
    if path.starts_with("/assets/") {
        return true;
    }
    let name = path.rsplit('/').next().unwrap_or_default();
    let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
    stem.split(['-', '.']).skip(1).any(|part| {
        part.len() >= 8
            && part.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            && part.chars().any(|c| c.is_ascii_digit())
    })
}

#[cfg(test)]
mod tests {
    use wayline_kit::Settings;

    use super::{
        ClientIds, Route, hashed_name, is_server_path, route, site_path, too_long_for_a_file,
    };

    #[test]
    fn client_ids_come_from_the_modules_that_are_on() {
        let ids = |text: &str| {
            ClientIds::from_settings(&Settings::from_toml(text).expect("valid settings"))
        };
        let both = ids(
            "[modules.accounts]\nosm_client_id = \"a\\\"b\"\n[modules.context]\nwikimedia_client_id = \"c\"\n",
        );
        assert_eq!(
            both.tags(),
            "<meta name=\"wayline-osm-client-id\" content=\"a&quot;b\"><meta name=\"wayline-wikimedia-client-id\" content=\"c\">"
        );
        let off = ids("[modules.accounts]\nenabled = false\nosm_client_id = \"a\"\n");
        assert_eq!(off.tags(), "");
        assert_eq!(ids("").tags(), "");
    }

    #[test]
    fn a_name_no_file_system_takes_is_not_looked_up() {
        assert!(too_long_for_a_file(&format!(
            "/maps/{}.pmtiles",
            "a".repeat(300)
        )));
        assert!(too_long_for_a_file(&"/a".repeat(2000)));
        assert!(!too_long_for_a_file(&format!(
            "/maps/{}",
            "%C3%A9".repeat(100)
        )));
        assert!(!too_long_for_a_file("/assets/index-B4x9kQ2a.js"));
    }

    #[test]
    fn finds_names_that_carry_a_hash() {
        assert!(hashed_name("/assets/index.js"));
        assert!(hashed_name("/index-B4x9kQ2a.js"));
        assert!(hashed_name(
            "/maps/region.3f2a9c01d4e5f6a7b8c9d0e1f2a3b4c5.pmtiles"
        ));
        assert!(!hashed_name("/index.html"));
        assert!(!hashed_name("/maps/main-roads.pmtiles"));
        assert!(!hashed_name("/fonts/Noto-Sans-Regular.pbf"));
    }

    #[test]
    fn the_base_path_holds_the_site() {
        assert_eq!(site_path("/a.js", "/").as_deref(), Some("/a.js"));
        assert_eq!(site_path("/maps/a.js", "/maps/").as_deref(), Some("/a.js"));
        assert_eq!(site_path("/maps", "/maps/").as_deref(), Some("/"));
        assert_eq!(site_path("/mapsx/a.js", "/maps/"), None);
        assert_eq!(site_path("/a.js", "/maps/"), None);
        assert!(is_server_path("/api/wayline/v1/meta"));
        assert!(is_server_path("/api/account/me"));
        assert!(!is_server_path("/apiary.html"));
    }

    #[test]
    fn the_api_answers_under_the_base_path_too() {
        let api = |path: &str| Route::Api(Some(path.to_owned()));
        let site = |path: &str| Route::Site(path.to_owned());
        assert_eq!(route("/api/account/me", "/maps/"), Route::Api(None));
        assert_eq!(
            route("/maps/api/account/me", "/maps/"),
            api("/api/account/me")
        );
        assert_eq!(
            route("/maps/.well-known/wayline-server", "/maps/"),
            api("/.well-known/wayline-server")
        );
        assert_eq!(route("/maps/readyz", "/maps/"), api("/readyz"));
        assert_eq!(route("/maps/a.js", "/maps/"), site("/a.js"));
        assert_eq!(route("/maps/apiary.html", "/maps/"), site("/apiary.html"));
        assert_eq!(route("/elsewhere", "/maps/"), Route::Api(None));
        assert_eq!(route("/api/account/me", "/"), Route::Api(None));
        assert_eq!(route("/a.js", "/"), site("/a.js"));
    }
}
