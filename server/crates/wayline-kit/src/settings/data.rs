//! The `[data]` section and the sections inside it: what `wayline data sync` builds.

use std::collections::BTreeMap;

use super::Validate;
use serde::Deserialize;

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
    /// Whether to build the basemap's side streets for city zoom, the `side-streets` stage.
    /// Needs the basemap. Switch it off on a server short of disk.
    pub side_streets: bool,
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
            side_streets: true,
            packs: BTreeMap::new(),
            main_roads: MainRoadsSettings::default(),
            routing: RoutingDataSettings::default(),
            transit: TransitDataSettings::default(),
            restart: Vec::new(),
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
