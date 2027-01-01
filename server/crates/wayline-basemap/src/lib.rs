//! The named places in a basemap: the `pois` layer of a `PMTiles` archive such as Protomaps',
//! read a few tiles at a time, so that what the map shows can also be listed and searched
//! where the server's place data doesn't reach. See `README.md` beside this file.
//!
//! Layer 1.

mod archive;
#[cfg(feature = "fixture")]
pub mod fixture;
mod streets;
mod tile;

use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{
        Arc, LazyLock, Mutex, PoisonError, RwLock,
        atomic::{AtomicBool, Ordering},
    },
};

use anyhow::Context as _;
pub use archive::tile_id;
pub use streets::{Line, STREET_ZOOM, StreetTile, each_street_tile};

/// The zoom whose tiles say where a map is, when its box can't: columns under 6 degrees wide.
const REACH_ZOOM: u8 = 6;

/// The zoom places are read at: the highest the Protomaps basemap has, where every one is.
const PLACE_ZOOM: u8 = 15;
/// The most places kept from tiles already read.
const KEPT_PLACES: usize = 200_000;
/// Places listed by id, oldest first in the queue.
type Listed = (HashMap<String, Poi>, VecDeque<String>);

/// One memory for the whole server: a place `search` found is opened by `places`.
static LISTED: LazyLock<Mutex<Listed>> = LazyLock::new(Mutex::default);

fn listed() -> std::sync::MutexGuard<'static, Listed> {
    LISTED.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The most places remembered as listed, so one can be opened by its id.
const REMEMBERED: usize = 50_000;

/// A named place on the map.
#[derive(Debug, Clone, PartialEq)]
pub struct Poi {
    /// The same id the place data uses, such as `osm:node:123`.
    pub id: String,
    /// Its name.
    pub name: String,
    /// Its name in English, when the map has one that differs.
    pub english: Option<String>,
    /// Its kind, an OpenStreetMap value such as `cafe`.
    pub kind: String,
    /// Longitude.
    pub lon: f64,
    /// Latitude.
    pub lat: f64,
    /// Its cuisines, when the map has them.
    pub cuisine: Vec<String>,
}

/// What a read found.
#[derive(Debug, Clone, Default)]
pub struct Found {
    /// The places, those in tiles nearest the middle first.
    pub pois: Vec<Poi>,
    /// Whether the whole area was read; false when it held more tiles than were allowed.
    pub complete: bool,
}

/// An archive's tiles as they are, for what works more out of them than places.
#[derive(Debug)]
pub struct Tiles(archive::Archive);

impl Tiles {
    /// Opens the archive at `path`, whatever its layers.
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        archive::Archive::open_any(path)
            .map(Self)
            .with_context(|| format!("opening the basemap {}", path.display()))
    }

    /// The box the archive covers: west, south, east, north.
    pub fn bounds(&self) -> [f64; 4] {
        self.0.bounds
    }

    /// The closest zoom it has.
    pub fn max_zoom(&self) -> u8 {
        self.0.max_zoom
    }

    /// One tile, unpacked, or nothing where the archive has none. Reads from disk, so call it off
    /// the async threads.
    pub fn tile(&self, zoom: u8, x: u32, y: u32) -> anyhow::Result<Option<Vec<u8>>> {
        self.0.tile(tile_id(zoom, x, y))
    }
}

/// One open basemap archive.
#[derive(Debug)]
pub struct Basemap {
    archive: archive::Archive,
    kept: Mutex<Kept>,
    /// Set once a damaged tile has been logged: every look at that spot reads it again.
    damaged: AtomicBool,
}

#[derive(Debug, Default)]
struct Kept {
    tiles: HashMap<u64, Arc<Vec<Poi>>>,
    order: VecDeque<u64>,
    places: usize,
}

impl Basemap {
    /// Opens the archive at `path`.
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        Ok(Self {
            archive: archive::Archive::open(path)
                .with_context(|| format!("opening the basemap {}", path.display()))?,
            kept: Mutex::default(),
            damaged: AtomicBool::new(false),
        })
    }

    /// The box the archive covers: west, south, east, north.
    pub fn bounds(&self) -> [f64; 4] {
        self.archive.bounds
    }

    /// Boxes round where the map is: west, south, east, north. That is the box the archive
    /// states, but for one cut across the 180th meridian, whose box goes all the way round the
    /// world and so says nothing. Its columns of tiles at a far zoom say where it is instead.
    pub fn reach(&self) -> Vec<[f64; 4]> {
        let bounds = self.archive.bounds;
        if bounds[2] - bounds[0] < 359.0 {
            return vec![bounds];
        }
        match self.columns() {
            Ok(boxes) if !boxes.is_empty() => boxes,
            Ok(_) => vec![bounds],
            Err(error) => {
                tracing::warn!("couldn't read where the basemap is: {error:#}");
                vec![bounds]
            }
        }
    }

    /// A box for each run of columns whose tiles start and end in the same rows.
    fn columns(&self) -> anyhow::Result<Vec<[f64; 4]>> {
        let zoom = self.archive.max_zoom.min(REACH_ZOOM);
        let across = 1_u32 << zoom;
        let mut runs: Vec<(u32, u32, [u32; 2])> = Vec::new();
        for x in 0..across {
            let mut rows: Option<[u32; 2]> = None;
            for y in 0..across {
                if self.archive.holds(tile_id(zoom, x, y))? {
                    rows = Some([rows.map_or(y, |[first, _]| first), y]);
                }
            }
            let Some(rows) = rows else { continue };
            match runs.last_mut() {
                Some((_, end, same)) if *end == x && *same == rows => *end = x + 1,
                _ => runs.push((x, x + 1, rows)),
            }
        }
        let size = f64::from(across);
        let lon = |x: u32| f64::from(x) / size * 360.0 - 180.0;
        let lat = |y: u32| {
            let north = std::f64::consts::PI * (1.0 - 2.0 * f64::from(y) / size);
            north.sinh().atan().to_degrees()
        };
        let boxes = runs.into_iter();
        Ok(boxes
            .map(|(x, end, [top, bottom])| [lon(x), lat(bottom + 1), lon(end), lat(top)])
            .collect())
    }

    /// The places inside `bbox` that `keep` accepts, reading at most `most_tiles` tiles from
    /// the middle of the box outwards. Reads from disk, so call it off the async threads.
    pub fn pois(
        &self,
        bbox: [f64; 4],
        most_tiles: usize,
        mut keep: impl FnMut(&Poi) -> bool,
    ) -> anyhow::Result<Found> {
        let [west, south, east, north] = bbox;
        let [left, bottom, right, top] = self.archive.bounds;
        let (west, south) = (west.max(left), south.max(bottom));
        let (east, north) = (east.min(right), north.min(top));
        let mut found = Found {
            pois: Vec::new(),
            complete: true,
        };
        if west > east || south > north {
            return Ok(found);
        }
        let zoom = self.archive.max_zoom.min(PLACE_ZOOM);
        let (x0, y0) = tile_at(zoom, west, north);
        let (x1, y1) = tile_at(zoom, east, south);
        let middle = (i64::from(x0 + x1) / 2, i64::from(y0 + y1) / 2);
        let reach = (middle.0 - i64::from(x0))
            .max(i64::from(x1) - middle.0)
            .max(middle.1 - i64::from(y0))
            .max(i64::from(y1) - middle.1);
        let mut seen = HashSet::new();
        let (mut read, mut looked) = (0, 0);
        'rings: for ring in 0..=reach {
            for (x, y) in around(middle, ring) {
                if x < i64::from(x0) || x > i64::from(x1) || y < i64::from(y0) || y > i64::from(y1)
                {
                    continue;
                }
                // Empty sea has no tile and costs little, but not nothing.
                if read >= most_tiles || looked >= most_tiles.saturating_mul(4) {
                    found.complete = false;
                    break 'rings;
                }
                looked += 1;
                let (Ok(x), Ok(y)) = (u32::try_from(x), u32::try_from(y)) else {
                    continue;
                };
                let pois = match self.tile(zoom, x, y) {
                    Ok(Some(pois)) => pois,
                    Ok(None) => continue,
                    // A damaged tile leaves a hole, and the rest is still listed.
                    Err(error) => {
                        if !self.damaged.swap(true, Ordering::Relaxed) {
                            tracing::warn!(
                                %error,
                                "couldn't read a tile of the basemap; other damaged tiles in it aren't logged"
                            );
                        }
                        found.complete = false;
                        continue;
                    }
                };
                read += 1;
                for poi in pois.iter() {
                    if poi.lon >= bbox[0]
                        && poi.lon <= bbox[2]
                        && poi.lat >= bbox[1]
                        && poi.lat <= bbox[3]
                        && keep(poi)
                        && seen.insert(poi.id.clone())
                    {
                        found.pois.push(poi.clone());
                    }
                }
            }
        }
        Ok(found)
    }

    fn tile(&self, zoom: u8, x: u32, y: u32) -> anyhow::Result<Option<Arc<Vec<Poi>>>> {
        let id = tile_id(zoom, x, y);
        if let Some(pois) = self.kept().tiles.get(&id) {
            return Ok(Some(Arc::clone(pois)));
        }
        let Some(bytes) = self.archive.tile(id)? else {
            return Ok(None);
        };
        let pois = Arc::new(tile::pois(&bytes, zoom, x, y)?);
        let mut kept = self.kept();
        if kept.tiles.insert(id, Arc::clone(&pois)).is_none() {
            kept.order.push_back(id);
            kept.places += pois.len() + 1;
            while kept.places > KEPT_PLACES {
                let Some(oldest) = kept.order.pop_front() else {
                    break;
                };
                if let Some(gone) = kept.tiles.remove(&oldest) {
                    kept.places -= gone.len() + 1;
                }
            }
        }
        Ok(Some(pois))
    }

    fn kept(&self) -> std::sync::MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The tile a point is in.
fn tile_at(zoom: u8, lon: f64, lat: f64) -> (u32, u32) {
    let size = f64::from(1_u32 << zoom);
    let sin = lat.clamp(-85.051_128, 85.051_128).to_radians().sin();
    let x = (lon / 360.0 + 0.5) * size;
    let y = (0.5 - ((1.0 + sin) / (1.0 - sin)).ln() / (4.0 * std::f64::consts::PI)) * size;
    let tile = |value: f64| {
        #[allow(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "clamped to the zoom's tiles"
        )]
        let tile = value.floor().clamp(0.0, size - 1.0) as u32;
        tile
    };
    (tile(x), tile(y))
}

/// The tiles `ring` steps out from the middle one, as a square.
fn around((x, y): (i64, i64), ring: i64) -> Box<dyn Iterator<Item = (i64, i64)>> {
    if ring == 0 {
        return Box::new(std::iter::once((x, y)));
    }
    let across = (-ring..=ring).flat_map(move |d| [(x + d, y - ring), (x + d, y + ring)]);
    let down = (1 - ring..ring).flat_map(move |d| [(x - ring, y + d), (x + ring, y + d)]);
    Box::new(across.chain(down))
}

/// The basemap a module reads, following the data releases.
#[derive(Debug, Default)]
pub struct Basemaps {
    /// Set when the settings name one archive, or turn the basemap off.
    fixed: bool,
    current: RwLock<Option<Arc<Basemap>>>,
}

impl Basemaps {
    /// From a module's `basemap` setting. A path names the archive; `off` reads none; empty
    /// takes the one the data build put beside the module's own data, in `release`.
    pub fn new(setting: &str, release: Option<&Path>) -> anyhow::Result<Self> {
        let (fixed, current) = match setting {
            "off" => (true, None),
            "" => (false, release.and_then(open_in)),
            path => (true, Some(Arc::new(Basemap::open(Path::new(path))?))),
        };
        Ok(Self {
            fixed,
            current: RwLock::new(current),
        })
    }

    /// Takes the basemap of a new data release.
    pub fn on_release(&self, release: &Path) {
        if !self.fixed {
            *self.current.write().unwrap_or_else(PoisonError::into_inner) = open_in(release);
        }
    }

    /// The basemap in use, when there is one.
    pub fn get(&self) -> Option<Arc<Basemap>> {
        self.current
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// Remembers places that were listed, so [`Basemaps::listed`] can give one by its id.
    pub fn remember<'a>(&self, pois: impl IntoIterator<Item = &'a Poi>) {
        let mut listed = listed();
        let (by_id, order) = &mut *listed;
        for poi in pois {
            if by_id.insert(poi.id.clone(), poi.clone()).is_none() {
                order.push_back(poi.id.clone());
                if order.len() > REMEMBERED
                    && let Some(oldest) = order.pop_front()
                {
                    by_id.remove(&oldest);
                }
            }
        }
    }

    /// A place listed since the server started.
    pub fn listed(&self, id: &str) -> Option<Poi> {
        listed().0.get(id).cloned()
    }
}

/// The archive in a folder of basemaps, the last by name when it has several.
pub fn archive_in(folder: &Path) -> Option<PathBuf> {
    let mut archives: Vec<PathBuf> = std::fs::read_dir(folder)
        .ok()?
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.extension().is_some_and(|ext| ext == "pmtiles"))
        .collect();
    archives.sort();
    archives.pop()
}

/// The release's basemap, when it has one that can be read. One that can't is left out rather
/// than stopping the server: the place data still answers.
fn open_in(release: &Path) -> Option<Arc<Basemap>> {
    // Where `wayline data sync` puts it.
    let folder = release.join("site").join("maps").join("basemap");
    match Basemap::open(&archive_in(&folder)?) {
        Ok(basemap) => Some(Arc::new(basemap)),
        Err(error) => {
            tracing::warn!(%error, "couldn't read the release's basemap");
            None
        }
    }
}
