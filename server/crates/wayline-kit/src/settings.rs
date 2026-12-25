use std::{collections::BTreeMap, fmt, net::SocketAddr, path::Path};

use serde::{Deserialize, de::DeserializeOwned};
use wayline_model::{ServerKind, is_server_id};

/// A settings section that can check itself once it is read.
pub trait Validate {
    /// Fails with a message naming the setting when a value is out of range.
    fn validate(&self) -> Result<(), String>;
}

/// The whole `wayline.toml`. Every setting has a default; the example file lists them all.
///
/// Reading refuses unknown keys and invalid values, naming the setting, so a typo never
/// silently falls back to a default.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    /// Settings for the server itself.
    #[serde(default)]
    pub server: ServerSettings,
    /// One section per module, by module name. Each module reads and removes its own; any left
    /// over is an unknown module and refused.
    #[serde(default)]
    pub modules: BTreeMap<String, toml::Table>,
    /// Where `wayline data sync` reads its map extract and writes the data it builds.
    #[serde(default)]
    pub data: DataSettings,
    /// The built web app, when this server serves it too.
    #[serde(default)]
    pub web: WebSettings,
    /// Where `wayline update` installs new releases, and what it restarts.
    #[serde(default)]
    pub update: UpdateSettings,
}

/// The `[update]` section: where `wayline update` installs releases of the program and the web
/// app, and which service it restarts. Nothing updates unless someone runs the command.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct UpdateSettings {
    /// The folder releases are installed in: `releases/<version>/` holds the program (`wayline`)
    /// and the web app (`web/`), and `current` points at the one in use. Run the server from
    /// `current/wayline` and set `web.root` to `current/web` for updates to take effect.
    pub folder: String,
    /// The basemap whose build of the web app to install, a name from the release's
    /// `wayline-web-<version>-<basemap>.tar.gz` files, such as `north-america`. Empty installs
    /// only the program.
    pub web: String,
    /// The systemd service to restart after installing. Empty restarts nothing.
    pub service: String,
    /// How many releases to keep installed, the current one included.
    pub keep: u32,
}

impl Default for UpdateSettings {
    fn default() -> Self {
        Self {
            folder: "/opt/wayline".to_owned(),
            web: String::new(),
            service: "wayline".to_owned(),
            keep: 3,
        }
    }
}

impl Validate for UpdateSettings {
    fn validate(&self) -> Result<(), String> {
        if !self.folder.is_empty() && !self.folder.starts_with('/') {
            return Err(format!(
                "update.folder: {} must be a full path, starting with /",
                self.folder
            ));
        }
        let plain = |text: &str| {
            text.bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
                && !text.starts_with('.')
        };
        if !plain(&self.web) {
            return Err(format!(
                "update.web: {} must be a basemap name such as north-america",
                self.web
            ));
        }
        if !plain(&self.service) {
            return Err(format!(
                "update.service: {} must be a systemd service name such as wayline",
                self.service
            ));
        }
        if self.keep < 2 {
            return Err(
                "update.keep must be at least 2, so the last release can be put back".to_owned(),
            );
        }
        Ok(())
    }
}

/// The `[data]` section: what `wayline data sync` builds from, and where it writes.
///
/// Sync never runs inside the server. It is its own run of the `wayline` program, which builds
/// a new release folder and then points `current` at it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct DataSettings {
    /// The folder sync writes into: `current`, a link to the newest release, the releases
    /// themselves, and the work the build keeps between runs. Empty means sync can't run.
    pub folder: String,
    /// The provinces, territories or cities to build, by name, such as `["alberta",
    /// "british columbia"]`. Sync downloads and joins them. Set this, `extract` or
    /// `extract_url`.
    pub areas: Vec<String>,
    /// An OpenStreetMap extract on this machine, a `.osm.pbf` file. Set this or `extract_url`.
    pub extract: String,
    /// Where to download the extract from, an `https://` address. Sync downloads it again only
    /// when the server says it changed. Set this or `extract`.
    pub extract_url: String,
    /// Where to download a pre-built data release from, an `https://` address holding
    /// `release.json` and the release's files. Empty builds locally from `areas`, `extract`, or
    /// `extract_url`.
    pub release_url: String,
    /// How many releases to keep, the current one included, so an older one can be put back.
    pub keep_releases: u32,
    /// Build only these stages. Empty means every stage.
    pub stages: Vec<String>,
    /// The basemap the web app draws, cut from a larger archive. Off unless `source` is set.
    pub basemap: BasemapSettings,
    /// Areas people can keep on their device, by id. They need the basemap.
    pub packs: BTreeMap<String, PackSettings>,
    /// Optional separate source (`.osm.pbf` or `.pmtiles`, local file or `https://`) for the
    /// `main-roads` stage. Empty reads `data.extract`.
    pub main_roads: MainRoadsSettings,
    /// Valhalla's road graph, for street routes and travel time areas. Off unless switched on.
    pub routing: RoutingDataSettings,
    /// MOTIS's data, for transit trips. Off unless switched on.
    pub transit: TransitDataSettings,
    /// systemd units `wayline data sync` restarts after it publishes a new release, such as the
    /// services that serve the routing and transit data from `current`.
    pub restart: Vec<String>,
}

/// The `[data.routing]` section: the `routing` stage builds Valhalla's graph from the extract, or
/// from `source`, with `valhalla_build_config`, `valhalla_build_tiles` and
/// `valhalla_build_extract` from `PATH`, or serves a `graph` built elsewhere.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct RoutingDataSettings {
    /// Build the graph.
    pub enabled: bool,
    /// Where `valhalla_service` listens, written into its settings.
    pub listen: String,
    /// A wider extract to build the graph from, a `.osm.pbf` file or `https://` address, so
    /// routes reach past `data.extract`. Empty builds from `data.extract`.
    pub source: String,
    /// A graph built elsewhere, a tile extract (`.tar`) or tile folder given by its full path, to
    /// serve as it is instead of building one. It must be readable by every user.
    pub graph: String,
}

impl Default for RoutingDataSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            listen: "127.0.0.1:8002".to_owned(),
            source: String::new(),
            graph: String::new(),
        }
    }
}

/// The `[data.transit]` section: the `transit` stage builds MOTIS's data from the extract and
/// GTFS timetables with `motis import`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct TransitDataSettings {
    /// Build the data.
    pub enabled: bool,
    /// The `motis` program: a full path, or a name found on `PATH`.
    pub motis: String,
    /// Where MOTIS listens, written into its settings.
    pub listen: String,
    /// GTFS timetables by name (letters, digits, `-` and `_`), each an `https://` address or a
    /// file. Without any, MOTIS routes on streets only.
    pub feeds: BTreeMap<String, String>,
    /// A wider extract for MOTIS's walks and transfers, a `.osm.pbf` file or `https://` address.
    /// Empty uses `data.extract`.
    pub source: String,
}

impl Default for TransitDataSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            motis: "motis".to_owned(),
            listen: "127.0.0.1:8097".to_owned(),
            feeds: BTreeMap::new(),
            source: String::new(),
        }
    }
}

fn plain_unit(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'@'))
        && !name.starts_with('-')
}

/// The `[data.main_roads]` section: lets the `main-roads` stage read a wider-area `.osm.pbf`
/// extract or copy a pre-built `.pmtiles` archive instead of using `data.extract`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct MainRoadsSettings {
    /// A local file path or `https://` address ending in `.pmtiles` or `.osm.pbf`.
    /// Empty uses `data.extract`.
    pub source: String,
}

impl Validate for MainRoadsSettings {
    fn validate(&self) -> Result<(), String> {
        if self.source.starts_with("http://") {
            return Err("data.main_roads.source must be an https:// address or a file".into());
        }
        Ok(())
    }
}

/// The `[data.basemap]` section: the `basemap` stage cuts an area out of a large PMTiles
/// archive, such as Protomaps' daily world build, with the `pmtiles` program.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct BasemapSettings {
    /// The archive to cut from, an `https://` address or a file. Empty switches the stage off.
    pub source: String,
    /// The file name the web app asks for under `maps/`, ending in `.pmtiles`: the `archive` of
    /// the basemap it was built with (`config/basemaps/<name>.json`).
    pub archive: String,
    /// GeoJSON outlines (`https://` addresses of a Polygon or MultiPolygon) of the area to keep.
    /// With neither these nor `bbox`, the whole archive is kept.
    pub boundaries: Vec<String>,
    /// The area to keep as west, south, east, north, when there are no boundaries.
    pub bbox: Option<[f64; 4]>,
    /// The highest zoom to keep.
    pub max_zoom: Option<u8>,
}

impl Validate for BasemapSettings {
    fn validate(&self) -> Result<(), String> {
        if self.source.is_empty() {
            return Ok(());
        }
        if self.source.starts_with("http://") {
            return Err("data.basemap.source must be an https:// address or a file".into());
        }
        let plain_name = !self.archive.is_empty()
            && self.archive.ends_with(".pmtiles")
            && self
                .archive
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
            && !self.archive.starts_with('.');
        if !plain_name {
            return Err(
                "data.basemap.archive must be a plain file name ending in .pmtiles, like north-america-20261201.pmtiles"
                    .into(),
            );
        }
        if let Some(url) = self
            .boundaries
            .iter()
            .find(|url| !url.starts_with("https://"))
        {
            return Err(format!(
                "data.basemap.boundaries: {url} must start with https://"
            ));
        }
        if self.bbox.is_some_and(|bbox| !is_box(bbox)) {
            return Err("data.basemap.bbox must be [west, south, east, north] in degrees".into());
        }
        if self.max_zoom.is_some_and(|zoom| zoom > 20) {
            return Err("data.basemap.max_zoom must be 20 or less".into());
        }
        Ok(())
    }
}

/// Whether the numbers are a box's west, south, east and north edges in degrees.
fn is_box([west, south, east, north]: [f64; 4]) -> bool {
    (-180.0..=180.0).contains(&west)
        && (-180.0..=180.0).contains(&east)
        && (-90.0..=90.0).contains(&south)
        && (-90.0..=90.0).contains(&north)
        && west < east
        && south < north
}

/// A `[data.packs.<id>]` section: an area people can keep on their device. The `packs` stage
/// cuts its map out of the basemap and its places out of the place store.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct PackSettings {
    /// The area's name, for people.
    pub name: String,
    /// The administrative areas it covers, by OpenStreetMap id, such as `osm:relation:62422`.
    pub areas: Vec<String>,
    /// The area as west, south, east, north, when it names no `areas`.
    pub bbox: Option<[f64; 4]>,
    /// The highest zoom of its map; the basemap's own when unset.
    pub max_zoom: Option<u8>,
}

impl PackSettings {
    fn validate(&self, id: &str) -> Result<(), String> {
        // `/packs/files/` holds the packs' files.
        let plain = !id.is_empty()
            && id != "files"
            && id
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
        if !plain {
            return Err(format!(
                "data.packs: {id} must be lower-case letters, digits and - only, and not \"files\""
            ));
        }
        if self.name.trim().is_empty() {
            return Err(format!("data.packs.{id}.name must be the area's name"));
        }
        if self.areas.is_empty() == self.bbox.is_none() {
            return Err(format!(
                "data.packs.{id}: set areas or bbox, one of the two"
            ));
        }
        if let Some(area) = self.areas.iter().find(|area| {
            !["osm:relation:", "osm:way:"].iter().any(|kind| {
                area.strip_prefix(kind).is_some_and(|number| {
                    !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit())
                })
            })
        }) {
            return Err(format!(
                "data.packs.{id}.areas: {area} must be an OpenStreetMap id, like osm:relation:62422"
            ));
        }
        if self.bbox.is_some_and(|bbox| !is_box(bbox)) {
            return Err(format!(
                "data.packs.{id}.bbox must be [west, south, east, north] in degrees"
            ));
        }
        if self.max_zoom.is_some_and(|zoom| zoom > 20) {
            return Err(format!("data.packs.{id}.max_zoom must be 20 or less"));
        }
        Ok(())
    }
}

impl Default for DataSettings {
    fn default() -> Self {
        Self {
            folder: String::new(),
            areas: Vec::new(),
            extract: String::new(),
            extract_url: String::new(),
            release_url: String::new(),
            keep_releases: 2,
            stages: Vec::new(),
            basemap: BasemapSettings::default(),
            packs: BTreeMap::new(),
            main_roads: MainRoadsSettings::default(),
            routing: RoutingDataSettings::default(),
            transit: TransitDataSettings::default(),
            restart: Vec::new(),
        }
    }
}

/// The `[web]` section: the built web app (`dist/`), served beside the API on the same port so
/// a host needs no other web server for it. The server only reads the files; CI or Nix builds
/// them.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct WebSettings {
    /// The folder of the built web app, holding `index.html`. Empty means the server serves
    /// only the API.
    pub root: String,
    /// The path the web app is served under, starting and ending with `/`. The API keeps its
    /// own paths.
    pub base_path: String,
    /// Folders tried after the data release and the web app, in order, for files neither has:
    /// map files that `wayline data sync` doesn't build yet, kept from an older build of the
    /// web app.
    pub fallback: Vec<String>,
}

impl Default for WebSettings {
    fn default() -> Self {
        Self {
            root: String::new(),
            base_path: "/".to_owned(),
            fallback: Vec::new(),
        }
    }
}

impl Validate for DataSettings {
    fn validate(&self) -> Result<(), String> {
        if !self.extract.is_empty() && !self.extract_url.is_empty() {
            return Err("data: set extract or extract_url, not both".into());
        }
        if !self.areas.is_empty() {
            for (key, value) in [
                ("extract", &self.extract),
                ("extract_url", &self.extract_url),
            ] {
                if !value.is_empty() {
                    return Err(format!(
                        "data: areas and {key} are both set; remove {key} to build the areas, or areas to keep it"
                    ));
                }
            }
            for name in &self.areas {
                crate::find_area(name).map_err(|error| format!("data.areas: {error}"))?;
            }
        }
        if !self.extract_url.is_empty() && !self.extract_url.starts_with("https://") {
            return Err("data.extract_url must start with https://".into());
        }
        if !self.release_url.is_empty() && !self.release_url.starts_with("https://") {
            return Err("data.release_url must start with https://".into());
        }
        if self.keep_releases == 0 {
            return Err("data.keep_releases must be at least 1".into());
        }
        self.basemap.validate()?;
        for (id, pack) in &self.packs {
            pack.validate(id)?;
        }
        if !self.packs.is_empty() && self.basemap.source.is_empty() {
            return Err(
                "data.packs needs data.basemap.source, the map the packs are cut from".into(),
            );
        }
        self.main_roads.validate()?;
        let address = |listen: &str, key: &str| {
            listen
                .parse::<std::net::SocketAddr>()
                .map(|_| ())
                .map_err(|_| {
                    format!("{key}: {listen} must be an address and port, like 127.0.0.1:8002")
                })
        };
        address(&self.routing.listen, "data.routing.listen")?;
        address(&self.transit.listen, "data.transit.listen")?;
        for (name, source) in &self.transit.feeds {
            let plain = !name.is_empty()
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
            if !plain {
                return Err(format!(
                    "data.transit.feeds: {name} must be letters, digits, - and _ only"
                ));
            }
            if source.starts_with("http://") {
                return Err(format!(
                    "data.transit.feeds.{name} must be an https:// address or a file"
                ));
            }
        }
        for (source, key) in [
            (&self.routing.source, "data.routing.source"),
            (&self.transit.source, "data.transit.source"),
        ] {
            if source.starts_with("http://") {
                return Err(format!("{key} must be an https:// address or a file"));
            }
        }
        if !self.routing.graph.is_empty() {
            if !self.routing.source.is_empty() {
                return Err("data.routing: set source or graph, not both".into());
            }
            if !self.routing.graph.starts_with('/') {
                return Err("data.routing.graph must be a full path".into());
            }
        }
        if self.transit.enabled && self.transit.motis.is_empty() {
            return Err("data.transit.motis must name the motis program".into());
        }
        if let Some(unit) = self.restart.iter().find(|unit| !plain_unit(unit)) {
            return Err(format!("data.restart: {unit} must be a systemd unit name"));
        }
        Ok(())
    }
}

impl Validate for WebSettings {
    fn validate(&self) -> Result<(), String> {
        let path = &self.base_path;
        let plain = path.starts_with('/')
            && path.ends_with('/')
            && !path.contains(['?', '#', ' ', '\\', '%'])
            && !path.split('/').any(|part| part == "." || part == "..")
            && !path.contains("//");
        if !plain {
            return Err(format!(
                "web.base_path: {path} must be a path that starts and ends with /, like /maps/"
            ));
        }
        if path.starts_with("/api/") || path.starts_with("/.well-known/") {
            return Err(format!(
                "web.base_path: {path} is used by the API; pick another path"
            ));
        }
        Ok(())
    }
}

/// The `[server]` section.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ServerSettings {
    /// Where the API listens. Keep it on a local or private address behind Caddy.
    pub listen: SocketAddr,
    /// Where Prometheus metrics are served. Never expose this publicly.
    pub metrics_listen: SocketAddr,
    /// How long one request may take before the server gives up, in milliseconds.
    pub request_timeout_ms: u64,
    /// The largest request body accepted, in bytes.
    pub body_limit_bytes: u64,
    /// When true and a request comes from a loopback address (Caddy on the same host), the
    /// visitor's address is the last entry of `X-Forwarded-For`.
    pub behind_proxy: bool,
    /// Per-visitor limits.
    pub rate_limit: RateLimitSettings,
    /// Which other web origins may call the API from a browser.
    pub cors: CorsSettings,
    /// What the server says about itself to apps and registries.
    pub identity: IdentitySettings,
}

impl Default for ServerSettings {
    fn default() -> Self {
        Self {
            listen: SocketAddr::from(([127, 0, 0, 1], 8100)),
            metrics_listen: SocketAddr::from(([127, 0, 0, 1], 8101)),
            request_timeout_ms: 10_000,
            body_limit_bytes: 256 * 1024,
            behind_proxy: true,
            rate_limit: RateLimitSettings::default(),
            cors: CorsSettings::default(),
            identity: IdentitySettings::default(),
        }
    }
}

/// The `[server.rate_limit]` section.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct RateLimitSettings {
    /// Requests one visitor may make in a minute, across the whole API.
    pub requests_per_minute: u32,
}

impl Default for RateLimitSettings {
    fn default() -> Self {
        Self {
            requests_per_minute: 600,
        }
    }
}

/// The `[server.cors]` section.
///
/// Public reads answer any origin, with no cookies or credentials, so a web app on any site
/// can use this server. This list was meant for endpoints that need a sign-in, but it has no
/// effect: those answer only the site that serves the API. It's still read, and checked, so
/// that settings files naming it keep working.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct CorsSettings {
    /// Origins such as `https://maps.example.org`. Not used.
    pub allowed_origins: Vec<String>,
}

/// The `[server.identity]` section: the server document's own fields. The rest of the
/// document (modules, API versions, data date) comes from the running server.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct IdentitySettings {
    /// A domain name with at least one dot, such as `maps.example.org`. The default, under
    /// the reserved `.test` domain, is for development only.
    pub id: String,
    /// The server's name, shown to people as the source of answers.
    pub name: String,
    /// Who runs the server.
    pub operator: String,
    /// An email address or web page for reaching the operator.
    pub contact: String,
    /// `region` or `overlay`.
    pub kind: ServerKind,
    /// The area the server has data for: polygons, each a closed list of
    /// `[longitude, latitude]` points with no holes. Empty means not stated.
    pub coverage: Vec<Vec<[f64; 2]>>,
    /// The credit the timetables this server plans trips with ask to be shown, as plain text.
    /// Empty when they ask for none.
    pub transit_credit: String,
    /// For an overlay inside a building, the lowest and highest floor, like `[-1, 4]`.
    pub floors: Option<[i32; 2]>,
    /// Where people sign in, for a server that only signed-in people may use. Absent means
    /// anyone may use it.
    pub sign_in_url: Option<String>,
    /// A link to the operator's privacy policy.
    pub privacy_policy_url: Option<String>,
    /// True when the operator promises to follow Wayline's privacy rules.
    pub follows_wayline_privacy_rules: bool,
}

impl Default for IdentitySettings {
    fn default() -> Self {
        Self {
            id: "wayline.test".to_owned(),
            name: "Wayline".to_owned(),
            operator: String::new(),
            contact: String::new(),
            kind: ServerKind::Region,
            coverage: Vec::new(),
            transit_credit: String::new(),
            floors: None,
            sign_in_url: None,
            privacy_policy_url: None,
            follows_wayline_privacy_rules: false,
        }
    }
}

impl Validate for IdentitySettings {
    fn validate(&self) -> Result<(), String> {
        if !is_server_id(&self.id) {
            return Err(format!(
                "server.identity.id: {} must be a lower-case domain name with a dot, like maps.example.org",
                self.id
            ));
        }
        if self.name.trim().is_empty() {
            return Err("server.identity.name must not be empty".into());
        }
        check_rings("server.identity.coverage", &self.coverage)?;
        if self.kind == ServerKind::Overlay && self.coverage.is_empty() {
            return Err(
                "server.identity.coverage must be set for an overlay, so apps only ask it about its own area"
                    .into(),
            );
        }
        if let Some([lowest, highest]) = self.floors
            && lowest > highest
        {
            return Err("server.identity.floors must be [lowest, highest]".into());
        }
        for (key, url) in [
            ("sign_in_url", &self.sign_in_url),
            ("privacy_policy_url", &self.privacy_policy_url),
        ] {
            if url
                .as_deref()
                .is_some_and(|url| !url.starts_with("https://"))
            {
                return Err(format!("server.identity.{key} must start with https://"));
            }
        }
        Ok(())
    }
}

impl Validate for ServerSettings {
    fn validate(&self) -> Result<(), String> {
        if self.request_timeout_ms == 0 {
            return Err("server.request_timeout_ms must be more than 0".into());
        }
        if self.body_limit_bytes < 1024 {
            return Err("server.body_limit_bytes must be at least 1024".into());
        }
        if self.rate_limit.requests_per_minute == 0 {
            return Err("server.rate_limit.requests_per_minute must be more than 0".into());
        }
        self.identity.validate()?;
        if self.listen == self.metrics_listen {
            return Err("server.metrics_listen must differ from server.listen".into());
        }
        for origin in &self.cors.allowed_origins {
            let host = origin
                .strip_prefix("https://")
                .or_else(|| origin.strip_prefix("http://"));
            let plain = host
                .is_some_and(|host| !host.is_empty() && !host.contains(['/', '?', '#', ' ', '*']));
            if !plain {
                return Err(format!(
                    "server.cors.allowed_origins: {origin} must be an origin like https://maps.example.org"
                ));
            }
        }
        Ok(())
    }
}

/// Checks polygon rings given as `[longitude, latitude]` points: each closed, with at least
/// four points, inside the valid ranges. `key` names the setting in the message.
pub fn check_rings(key: &str, rings: &[Vec<[f64; 2]>]) -> Result<(), String> {
    for (index, ring) in rings.iter().enumerate() {
        let closed = ring.first() == ring.last();
        if ring.len() < 4 || !closed {
            return Err(format!(
                "{key}[{index}] must be a closed ring of at least 4 points, ending where it starts"
            ));
        }
        let in_range = ring
            .iter()
            .all(|[lon, lat]| (-180.0..=180.0).contains(lon) && (-90.0..=90.0).contains(lat));
        if !in_range {
            return Err(format!(
                "{key}[{index}] has a point outside longitude -180 to 180 or latitude -90 to 90"
            ));
        }
    }
    Ok(())
}

/// Why the settings couldn't be used.
#[derive(Debug)]
pub enum SettingsError {
    /// The file couldn't be read.
    Read(String),
    /// The file isn't valid, or has an unknown key or invalid value.
    Invalid(String),
}

impl fmt::Display for SettingsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Read(message) | Self::Invalid(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for SettingsError {}

impl Settings {
    /// Reads and checks settings from TOML text.
    pub fn from_toml(text: &str) -> Result<Self, SettingsError> {
        let settings: Self =
            toml::from_str(text).map_err(|error| SettingsError::Invalid(error.to_string()))?;
        settings.server.validate().map_err(SettingsError::Invalid)?;
        settings.data.validate().map_err(SettingsError::Invalid)?;
        settings.web.validate().map_err(SettingsError::Invalid)?;
        settings.update.validate().map_err(SettingsError::Invalid)?;
        Ok(settings)
    }

    /// Reads and checks a settings file.
    pub fn from_path(path: &Path) -> Result<Self, SettingsError> {
        let text = std::fs::read_to_string(path)
            .map_err(|error| SettingsError::Read(format!("{}: {error}", path.display())))?;
        Self::from_toml(&text)
            .map_err(|error| SettingsError::Invalid(format!("{}: {error}", path.display())))
    }

    /// Takes one module's section out of the settings, so that what's left at the end is
    /// unknown. Gives `None` when the section is missing or says `enabled = false`.
    ///
    /// Two keys are the server's, not the module's: `enabled`, and `coverage`, the area this
    /// module has data for when it is smaller than the server's.
    pub fn take_module<C: DeserializeOwned + Validate>(
        &mut self,
        name: &str,
    ) -> Result<Option<ModuleSection<C>>, SettingsError> {
        let Some(mut table) = self.modules.remove(name) else {
            return Ok(None);
        };
        let enabled = match table.remove("enabled") {
            None => true,
            Some(toml::Value::Boolean(enabled)) => enabled,
            Some(_) => {
                return Err(SettingsError::Invalid(format!(
                    "modules.{name}.enabled must be true or false"
                )));
            }
        };
        if !enabled {
            return Ok(None);
        }
        let coverage = match table.remove("coverage") {
            None => Vec::new(),
            Some(value) => value.try_into().map_err(|error| {
                SettingsError::Invalid(format!(
                    "modules.{name}.coverage must be a list of [longitude, latitude] rings: {error}"
                ))
            })?,
        };
        check_rings(&format!("modules.{name}.coverage"), &coverage)
            .map_err(SettingsError::Invalid)?;
        let config: C = toml::Value::Table(table)
            .try_into()
            .map_err(|error| SettingsError::Invalid(format!("modules.{name}: {error}")))?;
        config
            .validate()
            .map_err(|message| SettingsError::Invalid(format!("modules.{name}: {message}")))?;
        Ok(Some(ModuleSection { config, coverage }))
    }

    /// Fails if any module section is left that no module took.
    pub fn refuse_unknown_modules(&self) -> Result<(), SettingsError> {
        match self.modules.keys().next() {
            None => Ok(()),
            Some(name) => Err(SettingsError::Invalid(format!(
                "modules.{name}: there is no module by that name"
            ))),
        }
    }
}

/// A module's checked settings.
#[derive(Debug, Clone)]
pub struct ModuleSection<C> {
    /// The module's own settings.
    pub config: C,
    /// The area this module has data for, when smaller than the server's. Empty means the
    /// server's coverage.
    pub coverage: Vec<Vec<[f64; 2]>>,
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::{Settings, Validate};

    #[derive(Debug, Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Example {
        limit: u32,
    }

    impl Validate for Example {
        fn validate(&self) -> Result<(), String> {
            if self.limit == 0 {
                Err("limit must be more than 0".into())
            } else {
                Ok(())
            }
        }
    }

    #[test]
    fn empty_settings_use_defaults() {
        let settings = Settings::from_toml("").expect("empty settings are valid");
        assert_eq!(settings.server.listen.port(), 8100);
        assert!(settings.server.listen.ip().is_loopback());
    }

    #[test]
    fn refuses_unknown_keys_naming_them() {
        let error = Settings::from_toml("[server]\nlisten_on = \"127.0.0.1:1\"\n")
            .expect_err("unknown key is refused");
        assert!(error.to_string().contains("listen_on"), "{error}");
    }

    #[test]
    fn refuses_invalid_values() {
        assert!(Settings::from_toml("[server]\nrequest_timeout_ms = 0\n").is_err());
        assert!(
            Settings::from_toml("[server.cors]\nallowed_origins = [\"maps.example.org\"]\n")
                .is_err()
        );
        assert!(
            Settings::from_toml("[server.cors]\nallowed_origins = [\"https://a.org/x\"]\n")
                .is_err()
        );
        assert!(
            Settings::from_toml("[server.cors]\nallowed_origins = [\"https://a.org\"]\n").is_ok()
        );
    }

    #[test]
    fn checks_the_server_identity() {
        assert!(Settings::from_toml("[server.identity]\nid = \"maps.example.org\"\n").is_ok());
        for bad in [
            "id = \"osm\"",
            "id = \"Maps.example.org\"",
            "name = \" \"",
            "coverage = [[[0.0, 0.0], [1.0, 0.0], [0.0, 0.0]]]",
            "coverage = [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]]",
            "coverage = [[[0.0, 0.0], [200.0, 0.0], [1.0, 1.0], [0.0, 0.0]]]",
            "floors = [3, 1]",
            "kind = \"overlay\"",
            "sign_in_url = \"http://example.org\"",
        ] {
            let text = format!("[server.identity]\n{bad}\n");
            assert!(
                Settings::from_toml(&text).is_err(),
                "{bad} should be refused"
            );
        }
    }

    #[test]
    fn areas_stand_alone_and_are_known_names() {
        let load = |data: &str| Settings::from_toml(&format!("[data]\n{data}\n"));
        assert!(load(r#"areas = ["alberta", "British Columbia"]"#).is_ok());
        for (data, say) in [
            (
                "areas = [\"alberta\"]\nextract = \"a.osm.pbf\"",
                "remove extract to",
            ),
            (
                "areas = [\"alberta\"]\nextract_url = \"https://example.org/a.osm.pbf\"",
                "remove extract_url",
            ),
            ("areas = [\"Albreta\"]", "closest are Alberta"),
        ] {
            let error = load(data).expect_err(data).to_string();
            assert!(error.contains(say), "{error}");
        }
    }

    #[test]
    fn checks_the_data_section() {
        let settings = Settings::from_toml(
            "[data]\nfolder = \"/var/lib/wayline/data\"\nextract_url = \"https://example.org/a.osm.pbf\"\n",
        )
        .expect("valid data section");
        assert_eq!(settings.data.keep_releases, 2);
        assert!(settings.data.stages.is_empty());
        for bad in [
            "extract = \"a.osm.pbf\"\nextract_url = \"https://example.org/a.osm.pbf\"",
            "extract_url = \"http://example.org/a.osm.pbf\"",
            "keep_releases = 0",
            "folders = \"/tmp\"",
        ] {
            let text = format!("[data]\n{bad}\n");
            assert!(
                Settings::from_toml(&text).is_err(),
                "{bad} should be refused"
            );
        }
    }

    #[test]
    fn checks_the_packs_sections() {
        let basemap = "[data.basemap]\nsource = \"world.pmtiles\"\narchive = \"world.pmtiles\"\n";
        let settings = Settings::from_toml(&format!(
            "{basemap}[data.packs.berlin]\nname = \"Berlin\"\nareas = [\"osm:relation:62422\"]\n\
             [data.packs.nairobi]\nname = \"Nairobi\"\nbbox = [36.6, -1.5, 37.1, -1.1]\n"
        ))
        .expect("two valid packs");
        assert_eq!(settings.data.packs.len(), 2);
        assert!(
            Settings::from_toml("[data.packs.a]\nname = \"A\"\nbbox = [1.0, 1.0, 2.0, 2.0]\n")
                .is_err(),
            "packs need the basemap"
        );
        for bad in [
            "[data.packs.berlin]\nname = \"Berlin\"",
            "[data.packs.berlin]\nbbox = [1.0, 1.0, 2.0, 2.0]",
            "[data.packs.berlin]\nname = \"Berlin\"\nareas = [\"62422\"]",
            "[data.packs.berlin]\nname = \"Berlin\"\nbbox = [2.0, 1.0, 1.0, 2.0]",
            "[data.packs.berlin]\nname = \"B\"\nareas = [\"osm:way:1\"]\nbbox = [1.0, 1.0, 2.0, 2.0]",
            "[data.packs.files]\nname = \"Files\"\nbbox = [1.0, 1.0, 2.0, 2.0]",
            "[data.packs.\"New York\"]\nname = \"New York\"\nbbox = [1.0, 1.0, 2.0, 2.0]",
        ] {
            assert!(
                Settings::from_toml(&format!("{basemap}{bad}\n")).is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn checks_the_basemap_section() {
        let good = "[data.basemap]\nsource = \"https://build.example.org/20261201.pmtiles\"\narchive = \"area-20261201.pmtiles\"\nbbox = [-10.0, 40.0, 5.0, 52.0]\nmax_zoom = 15\n";
        let settings = Settings::from_toml(good).expect("a valid basemap");
        assert_eq!(settings.data.basemap.max_zoom, Some(15));
        assert!(
            Settings::from_toml("")
                .expect("no basemap")
                .data
                .basemap
                .source
                .is_empty()
        );
        for bad in [
            "source = \"http://example.org/a.pmtiles\"\narchive = \"a.pmtiles\"",
            "source = \"a.pmtiles\"",
            "source = \"a.pmtiles\"\narchive = \"../a.pmtiles\"",
            "source = \"a.pmtiles\"\narchive = \"a.pmtiles\"\nboundaries = [\"http://example.org/a.geojson\"]",
            "source = \"a.pmtiles\"\narchive = \"a.pmtiles\"\nbbox = [5.0, 40.0, -10.0, 52.0]",
            "source = \"a.pmtiles\"\narchive = \"a.pmtiles\"\nmax_zoom = 30",
        ] {
            let text = format!("[data.basemap]\n{bad}\n");
            assert!(
                Settings::from_toml(&text).is_err(),
                "{bad} should be refused"
            );
        }
    }

    #[test]
    fn checks_the_main_roads_section() {
        assert!(
            Settings::from_toml("")
                .expect("default")
                .data
                .main_roads
                .source
                .is_empty()
        );
        for good in [
            "source = \"/srv/data/main-roads.pmtiles\"",
            "source = \"https://example.org/continent.osm.pbf\"",
            "source = \"\"",
        ] {
            let text = format!("[data.main_roads]\n{good}\n");
            assert!(Settings::from_toml(&text).is_ok(), "{good} should be valid");
        }
        let bad = "[data.main_roads]\nsource = \"http://example.org/main-roads.pmtiles\"\n";
        assert!(Settings::from_toml(bad).is_err());
    }

    #[test]
    fn checks_the_routing_and_transit_sources() {
        for good in [
            "[data.routing]\nsource = \"https://example.org/continent.osm.pbf\"",
            "[data.routing]\ngraph = \"/srv/data/valhalla/tiles.tar\"",
            "[data.transit]\nsource = \"/srv/data/province.osm.pbf\"",
        ] {
            assert!(Settings::from_toml(good).is_ok(), "{good} should be valid");
        }
        for bad in [
            "[data.routing]\nsource = \"http://example.org/continent.osm.pbf\"",
            "[data.routing]\ngraph = \"tiles.tar\"",
            "[data.routing]\nsource = \"/a.osm.pbf\"\ngraph = \"/b/tiles.tar\"",
            "[data.transit]\nsource = \"http://example.org/a.osm.pbf\"",
        ] {
            assert!(Settings::from_toml(bad).is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn checks_the_web_section() {
        let settings = Settings::from_toml("").expect("no web section");
        assert!(settings.web.root.is_empty());
        assert_eq!(settings.web.base_path, "/");
        for good in ["/", "/maps/", "/a/b/"] {
            let text = format!("[web]\nroot = \"dist\"\nbase_path = \"{good}\"\n");
            assert!(Settings::from_toml(&text).is_ok(), "{good} should be valid");
        }
        for bad in [
            "maps/", "/maps", "/a//b/", "/../", "/api/", "/a b/", "/x?y/",
        ] {
            let text = format!("[web]\nbase_path = \"{bad}\"\n");
            assert!(
                Settings::from_toml(&text).is_err(),
                "{bad} should be refused"
            );
        }
        assert!(Settings::from_toml("[web]\nfolder = \"dist\"\n").is_err());
    }

    #[test]
    fn modules_are_taken_by_name_and_leftovers_refused() {
        let mut settings = Settings::from_toml(
            "[modules.example]\nlimit = 3\n[modules.off]\nenabled = false\n[modules.typo]\n",
        )
        .expect("valid settings");
        let example = settings
            .take_module::<Example>("example")
            .expect("valid section")
            .expect("enabled by default");
        assert_eq!(example.config.limit, 3);
        assert!(
            settings
                .take_module::<Example>("off")
                .expect("valid")
                .is_none()
        );
        let error = settings
            .refuse_unknown_modules()
            .expect_err("typo is unknown");
        assert!(error.to_string().contains("typo"));
    }

    #[test]
    fn module_sections_are_checked() {
        let mut settings =
            Settings::from_toml("[modules.example]\nlimit = 0\n").expect("valid file");
        assert!(settings.take_module::<Example>("example").is_err());
        let mut settings =
            Settings::from_toml("[modules.example]\nlimit = 1\nextra = 2\n").expect("valid file");
        assert!(settings.take_module::<Example>("example").is_err());
    }

    #[test]
    fn a_module_may_state_its_own_area() {
        let mut settings = Settings::from_toml(
            "[modules.example]\nlimit = 1\ncoverage = [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 0.0]]]\n",
        )
        .expect("valid file");
        let section = settings
            .take_module::<Example>("example")
            .expect("a valid section")
            .expect("switched on");
        assert_eq!(section.config.limit, 1);
        assert_eq!(section.coverage.len(), 1);

        let mut settings = Settings::from_toml(
            "[modules.example]\nlimit = 1\ncoverage = [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0]]]\n",
        )
        .expect("valid file");
        let error = settings
            .take_module::<Example>("example")
            .expect_err("an open ring");
        assert!(
            error.to_string().contains("modules.example.coverage"),
            "{error}"
        );
    }
}
