//! Street tiles worked out when they are asked for, from the map files a server already has.
//!
//! A tile needs the four basemap tiles around it at most, so nothing is prepared ahead: a server
//! that has the basemap has the streets, with nothing to build, download or keep in step.

use std::{
    collections::{HashMap, VecDeque},
    hash::{DefaultHasher, Hash, Hasher as _},
    io::Write as _,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, PoisonError},
    time::UNIX_EPOCH,
};

use anyhow::Context as _;
use wayline_basemap::Tiles;

use crate::{
    Ways,
    markings::Markings,
    shapes,
    tile::{BASEMAP_ZOOM, Frame, read, write},
};

/// Packed tiles kept, in bytes: some four thousand, so a busy city stays ready.
const KEPT_TILES: usize = 32 << 20;
/// Cells of street markings kept: a view needs one to four.
const KEPT_CELLS: usize = 12;
/// `CELL_SIZE` of the street markings when their list of cells doesn't say.
const CELL_SIZE: f64 = 0.05;

/// What decides a tile's shapes besides the map. A change to any of it gives tiles a new version,
/// so nobody keeps drawing the shapes of an older server.
pub(crate) const HOW: [&str; 27] = [
    include_str!("lib.rs"),
    include_str!("bends.rs"),
    include_str!("bike.rs"),
    include_str!("bumps.rs"),
    include_str!("roadbed.rs"),
    include_str!("curb.rs"),
    include_str!("shade.rs"),
    include_str!("slab.rs"),
    include_str!("kerb.rs"),
    include_str!("crossing.rs"),
    include_str!("deck.rs"),
    include_str!("joint.rs"),
    include_str!("passage.rs"),
    include_str!("garage.rs"),
    include_str!("junction.rs"),
    include_str!("rooftop.rs"),
    include_str!("under.rs"),
    include_str!("walkway.rs"),
    include_str!("over.rs"),
    include_str!("plaza.rs"),
    include_str!("rail.rs"),
    include_str!("plane.rs"),
    include_str!("tile.rs"),
    include_str!("mvt.rs"),
    include_str!("markings.rs"),
    include_str!("mend.rs"),
    include_str!("source.rs"),
];

/// The newest of what was read, dropping the oldest once it weighs more than `most`.
#[derive(Debug)]
struct Recent<K, V> {
    held: HashMap<K, (V, usize)>,
    order: VecDeque<K>,
    weight: usize,
    most: usize,
}

impl<K: Copy + Eq + Hash, V: Clone> Recent<K, V> {
    fn new(most: usize) -> Mutex<Self> {
        Mutex::new(Self {
            held: HashMap::new(),
            order: VecDeque::new(),
            weight: 0,
            most,
        })
    }
    fn get(this: &Mutex<Self>, key: K) -> Option<V> {
        let recent = this.lock().unwrap_or_else(PoisonError::into_inner);
        recent.held.get(&key).map(|(value, _)| value.clone())
    }
    fn keep(this: &Mutex<Self>, key: K, value: V, weight: usize) {
        let mut recent = this.lock().unwrap_or_else(PoisonError::into_inner);
        if recent.held.insert(key, (value, weight)).is_some() {
            return;
        }
        recent.order.push_back(key);
        recent.weight += weight;
        while recent.weight > recent.most {
            let Some(oldest) = recent.order.pop_front() else {
                break;
            };
            if let Some((_, gone)) = recent.held.remove(&oldest) {
                recent.weight -= gone;
            }
        }
    }
}

/// The street markings' folder and how it is cut into cells.
#[derive(Debug)]
struct Cells {
    folder: PathBuf,
    size: f64,
    recent: Mutex<Recent<(i64, i64), Arc<Markings>>>,
}

impl Cells {
    /// The cells in `folder`, or nothing when it has none.
    fn open(folder: &Path) -> Option<Self> {
        let list = std::fs::read(folder.join("cells.json")).ok()?;
        let list: serde_json::Value = serde_json::from_slice(&list).ok()?;
        Some(Self {
            folder: folder.to_owned(),
            size: list["size"]
                .as_f64()
                .filter(|size| *size > 0.0)
                .unwrap_or(CELL_SIZE),
            recent: Recent::new(KEPT_CELLS),
        })
    }

    fn cell(&self, at: (i64, i64)) -> anyhow::Result<Arc<Markings>> {
        if let Some(markings) = Recent::get(&self.recent, at) {
            return Ok(markings);
        }
        let path = self.folder.join(format!("{}_{}.json", at.0, at.1));
        // Most cells of a continent have no streets with markings, and so no file.
        let markings = Arc::new(if path.is_file() {
            Markings::read(&path)?
        } else {
            Markings::default()
        });
        Recent::keep(&self.recent, at, Arc::clone(&markings), 1);
        Ok(markings)
    }

    fn add(&self, ways: &mut Ways, frame: Frame) -> anyhow::Result<()> {
        let [west, south, east, north] = frame.degrees();
        #[allow(clippy::cast_possible_truncation, reason = "grid cells")]
        let cells = |low: f64, high: f64| {
            (low / self.size).floor() as i64..=(high / self.size).floor() as i64
        };
        for x in cells(west, east) {
            for y in cells(south, north) {
                self.cell((x, y))?.add(ways, frame);
            }
        }
        Ok(())
    }
}

/// A tile, packed with gzip.
type Packed = Arc<[u8]>;

/// The streets of one basemap, a tile at a time.
#[derive(Debug)]
pub struct StreetTiles {
    basemap: Tiles,
    cells: Option<Cells>,
    version: String,
    recent: Mutex<Recent<(u32, u32), Packed>>,
}

/// When a file was last changed and how long it is, which tells one release's from the next's.
fn stamp(path: &Path) -> Option<(u64, u128)> {
    let about = path.metadata().ok()?;
    let changed = about.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    Some((about.len(), changed.as_nanos()))
}

impl StreetTiles {
    /// The streets of the basemap archive at `basemap`, with the street markings in `markings`
    /// when that folder has any. Refuses a basemap that stops short of the zoom streets are read
    /// from.
    pub fn open(basemap: &Path, markings: Option<&Path>) -> anyhow::Result<Self> {
        let tiles = Tiles::open(basemap)?;
        anyhow::ensure!(
            tiles.max_zoom() >= BASEMAP_ZOOM,
            "{} has no tiles at zoom {BASEMAP_ZOOM}",
            basemap.display()
        );
        let mut hash = DefaultHasher::new();
        HOW.hash(&mut hash);
        // Its name and not its folder: the next data release often keeps the same basemap.
        (basemap.file_name(), stamp(basemap)).hash(&mut hash);
        markings
            .map(|folder| stamp(&folder.join("cells.json")))
            .hash(&mut hash);
        Ok(Self {
            basemap: tiles,
            cells: markings.and_then(Cells::open),
            version: format!("{:016x}", hash.finish()),
            recent: Recent::new(KEPT_TILES),
        })
    }

    /// Changes whenever the tiles may, so a tile asked for with it can be kept for good.
    pub fn version(&self) -> &str {
        &self.version
    }

    /// The box the streets cover: west, south, east, north.
    pub fn bounds(&self) -> [f64; 4] {
        self.basemap.bounds()
    }

    /// A tile worked out before and still kept.
    pub fn kept(&self, x: u32, y: u32) -> Option<Packed> {
        Recent::get(&self.recent, (x, y))
    }

    /// The tile at zoom [`crate::tile::ZOOM`], packed with gzip. One with no streets is empty.
    /// Takes a tenth of a second or so of work, so call it off the async threads.
    pub fn tile(&self, x: u32, y: u32) -> anyhow::Result<Packed> {
        if let Some(tile) = self.kept(x, y) {
            return Ok(tile);
        }
        let mut packed = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        packed.write_all(&self.work_out(x, y)?)?;
        let tile: Packed = packed.finish()?.into();
        // An empty tile still takes some room to remember.
        Recent::keep(&self.recent, (x, y), Arc::clone(&tile), tile.len() + 100);
        Ok(tile)
    }

    fn work_out(&self, x: u32, y: u32) -> anyhow::Result<Vec<u8>> {
        let frame = Frame::new(x, y);
        let mut ways = Ways::default();
        for (tx, ty) in frame.sources() {
            let Some(tile) = self.basemap.tile(BASEMAP_ZOOM, tx, ty)? else {
                continue;
            };
            read(&mut ways, frame, &tile, tx, ty)
                .with_context(|| format!("reading the basemap's tile {BASEMAP_ZOOM}/{tx}/{ty}"))?;
        }
        if let Some(cells) = &self.cells {
            cells.add(&mut ways, frame)?;
        }
        Ok(write(&shapes(&ways), frame))
    }
}
