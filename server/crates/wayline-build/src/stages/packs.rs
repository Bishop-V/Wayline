//! The `packs` stage: areas people can keep on their device, each a map cut from the basemap and
//! a place database cut from the place store.
//!
//! It runs when `[data.packs]` names areas. Each pack's files are named after their contents, so
//! a file that comes out the same as last time keeps its name and nobody downloads it again. The
//! list of packs, `catalog.json`, holds everything the `packs` module answers with.
//!
//! The place database has the place store's own tables, with only the pack's rows, and an FTS5
//! index over their names. `README.md` describes it.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

use anyhow::Context as _;
use serde::{Deserialize, Serialize};
use sqlx::{
    Connection as _, Row as _,
    sqlite::{SqliteConnectOptions, SqliteConnection, SqliteJournalMode, SqliteSynchronous},
};
use wayline_model::{Coverage, CoverageType, PackManifest, PackPart, PackPartKind, PackSummary};
use wayline_packs::{CATALOG_FILE, Catalog, FILES_FOLDER, PACK_FORMAT, PACKS_FOLDER};
use wayline_places::tags::couriers;

use super::{
    BASEMAP_FOLDER, FONTS_FOLDER, PLACE_STORE_FILE, SPRITES_FOLDER,
    admin_areas::AREAS_FILE,
    area_set::Areas,
    basemap::{cut_archive, write_region},
    search_index::{address_name, area_importance, importance},
};
use crate::{
    geometry::{Point, Polygon, Ring, double_area},
    lookup::{AreaIndex, Bounds, bounds},
    osm::extract_date,
    stage::{Context, RemoveFileOnDrop, Stage, hash_file, write_atomically},
    tiles::{read_pmtiles_header, read_pmtiles_metadata, simplify},
};

/// The settings the packs were cut with, and the size of each font and icon file, in the work
/// folder.
const REQUEST_FILE: &str = "packs.json";
/// How far, in degrees, an area may reach past the pack and still keep its outline.
const EDGE: f64 = 0.01;
/// An outline in the list is drawn on a small map, so it keeps a point about every 500th of
/// the area's width.
const OUTLINE_STEPS: f64 = 500.0;

/// The packs to make, from the `[data.packs]` settings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PacksPlan {
    /// The basemap to cut from: the `basemap` stage's archive.
    pub archive: String,
    /// The packs, by id.
    pub packs: BTreeMap<String, PackPlan>,
}

/// One pack to make.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PackPlan {
    /// The area's name, for people.
    pub name: String,
    /// The administrative areas it covers, by id, such as `osm:relation:62422`.
    pub areas: Vec<String>,
    /// Or a box: west, south, east, north.
    pub bbox: Option<[f64; 4]>,
    /// The highest zoom to keep; the basemap's own without one.
    pub max_zoom: Option<u8>,
}

/// Cuts the packs.
#[derive(Debug, Clone)]
pub struct Packs {
    plan: PacksPlan,
}

impl Packs {
    /// A stage for these settings.
    pub fn new(plan: PacksPlan) -> Self {
        Self { plan }
    }

    fn basemap(&self, context: &Context) -> PathBuf {
        context.work_file(BASEMAP_FOLDER).join(&self.plan.archive)
    }
}

impl Stage for Packs {
    fn name(&self) -> &'static str {
        "packs"
    }

    fn version(&self) -> u32 {
        // 2: places found by the couriers they handle.
        2
    }

    fn prepare(&self, context: &Context) -> anyhow::Result<()> {
        let path = context.work_file(REQUEST_FILE);
        // The fonts and icons are hundreds of small files that change only together, so their
        // names and sizes stand in for them here.
        let assets: BTreeMap<String, u64> = asset_files(context)?
            .into_iter()
            .map(|(name, path)| Ok((name, fs::metadata(path)?.len())))
            .collect::<anyhow::Result<_>>()?;
        let text = serde_json::to_vec_pretty(&serde_json::json!({
            "plan": self.plan,
            "assets": assets,
        }))?;
        // Written only when it changes, so its hash is read again only then.
        if fs::read(&path).ok().as_deref() != Some(text.as_slice()) {
            fs::create_dir_all(&context.work)?;
            write_atomically(&path, |part| {
                fs::write(part, &text)?;
                Ok(())
            })?;
        }
        Ok(())
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![
            context.work_file(REQUEST_FILE),
            context.extract.clone(),
            context.work_file(AREAS_FILE),
            context.work_file(PLACE_STORE_FILE),
            self.basemap(context),
        ]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(PACKS_FOLDER)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn tools(&self) -> &'static [&'static str] {
        &["pmtiles"]
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let areas = Areas::read(&context.work_file(AREAS_FILE))?;
        let assets = asset_files(context)?;
        if assets.is_empty() {
            tracing::warn!(
                "the map's fonts aren't in the data folder, so the packs' maps have no labels; let the map-assets stage run"
            );
        }
        let sources = Sources {
            assets,
            store: context.work_file(PLACE_STORE_FILE),
            basemap: self.basemap(context),
            places_date: extract_date(&context.extract)?,
            map_date: map_date(&self.basemap(context)),
        };
        let folder = context.work_file(PACKS_FOLDER);
        let mut part = folder.as_os_str().to_owned();
        part.push(".part");
        let part = PathBuf::from(part);
        if part.exists() {
            fs::remove_dir_all(&part).with_context(|| format!("removing {}", part.display()))?;
        }
        let files = part.join(FILES_FOLDER);
        fs::create_dir_all(&files).with_context(|| format!("creating {}", files.display()))?;

        let mut packs = Vec::with_capacity(self.plan.packs.len());
        for (id, plan) in &self.plan.packs {
            let pack = make_pack(id, plan, &areas, &sources, &files)
                .with_context(|| format!("the pack {id}"))?;
            tracing::info!(
                pack = id,
                bytes = pack.pack.size_bytes,
                version = pack.pack.version,
                "cut a pack"
            );
            packs.push(pack);
        }
        packs.sort_by(|a, b| a.pack.name.cmp(&b.pack.name));
        let catalog = Catalog {
            format: PACK_FORMAT,
            packs,
        };
        fs::write(
            part.join(CATALOG_FILE),
            serde_json::to_vec_pretty(&catalog)?,
        )?;
        // A release keeps its own links to the files here, so the folder can be replaced whole.
        if folder.exists() {
            fs::remove_dir_all(&folder)
                .with_context(|| format!("removing {}", folder.display()))?;
        }
        fs::rename(&part, &folder)
            .with_context(|| format!("moving {} into place", folder.display()))
    }
}

/// What every pack is cut from.
struct Sources {
    /// The fonts and icons, by their name inside the archive.
    assets: BTreeMap<String, PathBuf>,
    store: PathBuf,
    basemap: PathBuf,
    places_date: Option<String>,
    map_date: Option<String>,
}

/// Where a pack is.
struct Outline {
    polygons: Vec<Polygon>,
    bounds: Bounds,
    /// True for a box, which needs no test beyond its edges.
    is_box: bool,
}

impl Outline {
    fn of(plan: &PackPlan, areas: &Areas) -> anyhow::Result<Self> {
        if let Some([west, south, east, north]) = plan.bbox {
            return Ok(Self {
                polygons: vec![vec![vec![
                    [west, south],
                    [east, south],
                    [east, north],
                    [west, north],
                    [west, south],
                ]]],
                bounds: [west, south, east, north],
                is_box: true,
            });
        }
        let mut polygons = Vec::new();
        for id in &plan.areas {
            let area = areas
                .all()
                .iter()
                .find(|area| area.id == *id)
                .with_context(|| {
                    format!("the extract has no administrative area {id} with an outline")
                })?;
            polygons.extend(area.polygons.iter().cloned());
        }
        anyhow::ensure!(!polygons.is_empty(), "it names no area");
        Ok(Self {
            bounds: bounds(&polygons),
            polygons,
            is_box: false,
        })
    }

    /// The outline for the list, with only as many points as show at the size it is drawn.
    fn coverage(&self) -> Coverage {
        let [west, south, east, north] = self.bounds;
        let tolerance = (east - west).max(north - south) / OUTLINE_STEPS;
        let coordinates = self
            .polygons
            .iter()
            .filter_map(|polygon| {
                let rings: Vec<Ring> = polygon
                    .iter()
                    .enumerate()
                    // Islands and holes too small to see are left out, but never the only ring.
                    .filter(|(_, ring)| {
                        self.polygons.len() == 1 && polygon.len() == 1
                            || double_area(ring).abs() / 2.0 > tolerance * tolerance
                    })
                    .map(|(number, ring)| (number, simple_ring(ring, tolerance)))
                    .filter(|(_, ring)| ring.len() >= 4)
                    // A polygon without its outer ring is only holes.
                    .scan(false, |started, (number, ring)| {
                        *started |= number == 0;
                        started.then_some(ring)
                    })
                    .collect();
                (!rings.is_empty()).then_some(rings)
            })
            .collect();
        Coverage {
            kind: CoverageType::MultiPolygon,
            coordinates,
        }
    }
}

/// A closed ring with fewer points, rounded to about a metre. It is simplified as two halves,
/// because the two ends of a closed ring are the same point.
fn simple_ring(ring: &[Point], tolerance: f64) -> Ring {
    let half = ring.len() / 2;
    let flat = |points: &[Point]| -> Vec<f64> { points.iter().flatten().copied().collect() };
    let mut points = simplify(&flat(&ring[..=half.min(ring.len() - 1)]), tolerance);
    points.extend(
        simplify(&flat(&ring[half..]), tolerance)
            .into_iter()
            .skip(2),
    );
    let round = |value: f64| (value * 1e5).round() / 1e5;
    points
        .chunks_exact(2)
        .map(|point| [round(point[0]), round(point[1])])
        .collect()
}

fn make_pack(
    id: &str,
    plan: &PackPlan,
    areas: &Areas,
    sources: &Sources,
    files: &Path,
) -> anyhow::Result<PackManifest> {
    let outline = Outline::of(plan, areas)?;
    let mut parts = vec![map_part(plan, &outline, sources, files)?];
    if !sources.assets.is_empty() {
        parts.push(assets_part(sources, files)?);
    }
    parts.push(places_part(&outline, sources, files)?);
    let mut names = String::new();
    for part in &parts {
        names.push_str(&part.sha256);
    }
    Ok(PackManifest {
        format: PACK_FORMAT,
        pack: PackSummary {
            id: id.to_owned(),
            name: plan.name.clone(),
            version: crate::stage::hash_text(&names)[..12].to_owned(),
            bounds: outline.bounds,
            offers: parts.iter().map(|part| part.kind).collect(),
            size_bytes: parts.iter().map(|part| part.size_bytes).sum(),
            data_date: sources.places_date.clone(),
        },
        coverage: outline.coverage(),
        parts,
        attribution: vec![wayline_model::Provider {
            name: "OpenStreetMap contributors".to_owned(),
            url: "https://www.openstreetmap.org/copyright".to_owned(),
            licence: "ODbL-1.0".to_owned(),
        }],
    })
}

/// Moves a finished file to its name, made of its contents' hash and `extension`.
fn name_by_contents(
    kind: PackPartKind,
    file: &Path,
    files: &Path,
    extension: &str,
) -> anyhow::Result<PackPart> {
    let sha256 = hash_file(file)?;
    let name = format!("{sha256}.{extension}");
    let size_bytes = fs::metadata(file)?.len();
    fs::rename(file, files.join(&name))
        .with_context(|| format!("moving {} into place", file.display()))?;
    Ok(PackPart {
        kind,
        file: name,
        sha256,
        size_bytes,
        unpacked_bytes: None,
        data_date: None,
    })
}

fn map_part(
    plan: &PackPlan,
    outline: &Outline,
    sources: &Sources,
    files: &Path,
) -> anyhow::Result<PackPart> {
    let part = files.join("map.part");
    let _cleanup = RemoveFileOnDrop::new(part.clone());
    let header = read_pmtiles_header(&sources.basemap)?;
    let [west, south, east, north] = outline.bounds;
    let whole = outline.is_box
        && plan.max_zoom.is_none_or(|zoom| header.max_zoom <= zoom)
        && header.bounds[0] >= west
        && header.bounds[1] >= south
        && header.bounds[2] <= east
        && header.bounds[3] <= north;
    if whole {
        fs::hard_link(&sources.basemap, &part)
            .or_else(|_| fs::copy(&sources.basemap, &part).map(|_| ()))
            .with_context(|| format!("copying {}", sources.basemap.display()))?;
    } else if outline.is_box {
        cut_archive(
            &sources.basemap.display().to_string(),
            &part,
            &format!("--bbox={west},{south},{east},{north}"),
            plan.max_zoom,
        )?;
    } else {
        let region = files.join("region.part.geojson");
        let _cleanup = RemoveFileOnDrop::new(region.clone());
        let option = write_region(&region, &serde_json::to_value(&outline.polygons)?)?;
        cut_archive(
            &sources.basemap.display().to_string(),
            &part,
            &option,
            plan.max_zoom,
        )?;
    }
    let mut made = name_by_contents(PackPartKind::Map, &part, files, "pmtiles")?;
    made.data_date.clone_from(&sources.map_date);
    Ok(made)
}

/// The map's fonts and icons, by the name each has in a pack: `fonts/<stack>/<range>.pbf` and
/// `sprites/<name>`, as the web app's map files are laid out.
fn asset_files(context: &Context) -> anyhow::Result<BTreeMap<String, PathBuf>> {
    fn add(folder: &Path, name: &str, files: &mut BTreeMap<String, PathBuf>) -> anyhow::Result<()> {
        if !folder.is_dir() {
            return Ok(());
        }
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            let inside = format!("{name}/{}", entry.file_name().to_string_lossy());
            if entry.file_type()?.is_dir() {
                add(&entry.path(), &inside, files)?;
            } else {
                files.insert(inside, entry.path());
            }
        }
        Ok(())
    }
    let mut files = BTreeMap::new();
    add(&context.work_file(FONTS_FOLDER), "fonts", &mut files)?;
    add(&context.work_file(SPRITES_FOLDER), "sprites", &mut files)?;
    Ok(files)
}

/// Every pack has the same fonts and icons, so they are the same file, downloaded once.
fn assets_part(sources: &Sources, files: &Path) -> anyhow::Result<PackPart> {
    let packed = files.join("assets.part.gz");
    let _cleanup = RemoveFileOnDrop::new(packed.clone());
    let encoder =
        flate2::write::GzEncoder::new(fs::File::create(&packed)?, flate2::Compression::best());
    let mut archive = tar::Builder::new(encoder);
    let mut unpacked = 0;
    for (name, path) in &sources.assets {
        let contents = fs::read(path).with_context(|| format!("reading {}", path.display()))?;
        unpacked += contents.len() as u64;
        // No times or owners, so the same files always make the same archive.
        let mut header = tar::Header::new_ustar();
        header.set_size(contents.len() as u64);
        header.set_mode(0o644);
        header.set_mtime(0);
        archive.append_data(&mut header, name, contents.as_slice())?;
    }
    archive.into_inner()?.finish()?.sync_all()?;
    let mut made = name_by_contents(PackPartKind::MapAssets, &packed, files, "tar.gz")?;
    made.unpacked_bytes = Some(unpacked);
    Ok(made)
}

fn places_part(outline: &Outline, sources: &Sources, files: &Path) -> anyhow::Result<PackPart> {
    let database = files.join("places.part.sqlite");
    let _ = fs::remove_file(&database);
    let _cleanup = RemoveFileOnDrop::new(database.clone());
    tokio::runtime::Builder::new_current_thread()
        .build()?
        .block_on(write_places(outline, &sources.store, &database))?;
    let packed = files.join("places.part.gz");
    let _cleanup = RemoveFileOnDrop::new(packed.clone());
    {
        let mut from = fs::File::open(&database)?;
        let mut to =
            flate2::write::GzEncoder::new(fs::File::create(&packed)?, flate2::Compression::best());
        std::io::copy(&mut from, &mut to)?;
        to.finish()?.sync_all()?;
    }
    let mut made = name_by_contents(PackPartKind::Places, &packed, files, "sqlite.gz")?;
    made.unpacked_bytes = Some(fs::metadata(&database)?.len());
    made.data_date.clone_from(&sources.places_date);
    Ok(made)
}

/// The tables a pack adds to the place store's. `search_text` holds the words of each name, and
/// a row of `search_items` with the same number says what it belongs to.
const SEARCH_TABLES: [&str; 2] = [
    "CREATE TABLE search_items (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL,
        item INTEGER NOT NULL,
        importance REAL NOT NULL
    )",
    // The words only, not the text they came from: that is in the other tables.
    "CREATE VIRTUAL TABLE search_text USING fts5(
        name, other_names, other_words, areas,
        content = '', prefix = '2 3', tokenize = 'unicode61 remove_diacritics 2'
    )",
];

// `PACK_FORMAT` tells an app which tables a pack has, so it goes up with the place store's.
const _: () = assert!(
    PACK_FORMAT == 1 && wayline_places::STORE_SCHEMA_VERSION == 4,
    "the place store's tables changed: raise PACK_FORMAT, then this check"
);

async fn write_places(outline: &Outline, store: &Path, path: &Path) -> anyhow::Result<()> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        // One writer and nobody reading until the file is finished, so no journal.
        .journal_mode(SqliteJournalMode::Off)
        .synchronous(SqliteSynchronous::Off);
    let mut connection = SqliteConnection::connect_with(&options).await?;
    let (indexes, tables): (Vec<&str>, Vec<&str>) = wayline_places::STORE_SCHEMA
        .iter()
        .partition(|statement| statement.starts_with("CREATE INDEX"));
    for statement in tables.into_iter().chain(SEARCH_TABLES) {
        sqlx::query(statement).execute(&mut connection).await?;
    }
    let store = store
        .to_str()
        .context("the place store's path isn't text")?;
    sqlx::query("ATTACH DATABASE ? AS store")
        .bind(store)
        .execute(&mut connection)
        .await?;
    sqlx::query("CREATE TEMP TABLE kept (row INTEGER PRIMARY KEY)")
        .execute(&mut connection)
        .await?;

    let index = AreaIndex::new(&outline.polygons);
    let [west, south, east, north] = outline.bounds;
    // A row goes in as it is in the store, in the store's order, so the same places always make
    // the same file.
    for (find, copy) in [
        (
            "SELECT rowid, lon, lat FROM store.places
             WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?",
            "INSERT INTO places SELECT * FROM store.places
             WHERE rowid IN (SELECT row FROM kept) ORDER BY rowid",
        ),
        (
            "SELECT rowid, lon, lat FROM store.addresses
             WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?",
            "INSERT INTO addresses SELECT * FROM store.addresses
             WHERE rowid IN (SELECT row FROM kept) ORDER BY rowid",
        ),
    ] {
        let rows: Vec<i64> = sqlx::query(find)
            .bind(south)
            .bind(north)
            .bind(west)
            .bind(east)
            .fetch_all(&mut connection)
            .await?
            .iter()
            .filter(|row| outline.is_box || index.contains([row.get(1), row.get(2)]))
            .map(|row| row.get(0))
            .collect();
        let mut transaction = connection.begin().await?;
        sqlx::query("DELETE FROM kept")
            .execute(&mut *transaction)
            .await?;
        for row in rows {
            sqlx::query("INSERT INTO kept VALUES (?)")
                .bind(row)
                .execute(&mut *transaction)
                .await?;
        }
        sqlx::query(copy).execute(&mut *transaction).await?;
        transaction.commit().await?;
    }

    // Every area something in the pack is in, whose names its pages show. A province or a
    // country reaches far past the pack, so it comes without its outline, which can be larger
    // than everything else together.
    sqlx::query(
        "INSERT INTO areas
         SELECT area.id, area.name, area.level, area.lon, area.lat, area.wikidata, area.aliases,
             area.parents,
             CASE WHEN box.west >= ? AND box.south >= ? AND box.east <= ? AND box.north <= ?
                 THEN area.polygons ELSE '[]' END
         FROM store.areas AS area JOIN store.areas_by_bounds AS box ON box.area = area.rowid
         WHERE area.id IN (
             SELECT value FROM main.places, json_each(main.places.areas)
             UNION SELECT value FROM main.addresses, json_each(main.addresses.areas)
         )
         ORDER BY area.rowid",
    )
    .bind(west - EDGE)
    .bind(south - EDGE)
    .bind(east + EDGE)
    .bind(north + EDGE)
    .execute(&mut connection)
    .await?;
    sqlx::query(
        "INSERT INTO areas_by_bounds
         SELECT kept.rowid, box.west, box.east, box.south, box.north
         FROM main.areas AS kept
         JOIN store.areas AS area ON area.id = kept.id
         JOIN store.areas_by_bounds AS box ON box.area = area.rowid
         ORDER BY kept.rowid",
    )
    .execute(&mut connection)
    .await?;
    sqlx::query("DROP TABLE kept")
        .execute(&mut connection)
        .await?;
    sqlx::query("DETACH DATABASE store")
        .execute(&mut connection)
        .await?;

    for statement in indexes {
        sqlx::query(statement).execute(&mut connection).await?;
    }
    sqlx::query(wayline_places::STORE_FILL_RTREE)
        .execute(&mut connection)
        .await?;
    write_search(&mut connection).await?;
    // A number from the places module, not outside text, so it is safe in the statement.
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "PRAGMA user_version = {}",
        wayline_places::STORE_SCHEMA_VERSION
    )))
    .execute(&mut connection)
    .await?;
    sqlx::query("ANALYZE").execute(&mut connection).await?;
    sqlx::query("VACUUM").execute(&mut connection).await?;
    connection.close().await?;
    Ok(())
}

/// One thing to find, as [`Finder::add`] takes it.
struct Found<'a> {
    kind: &'static str,
    item: i64,
    importance: f64,
    name: &'a str,
    other_names: String,
    other_words: String,
    areas: String,
}

struct Finder<'a> {
    transaction: &'a mut SqliteConnection,
    next: i64,
}

impl Finder<'_> {
    async fn add(&mut self, found: Found<'_>) -> anyhow::Result<()> {
        self.next += 1;
        sqlx::query("INSERT INTO search_items VALUES (?, ?, ?, ?)")
            .bind(self.next)
            .bind(found.kind)
            .bind(found.item)
            .bind(found.importance)
            .execute(&mut *self.transaction)
            .await?;
        sqlx::query(
            "INSERT INTO search_text (rowid, name, other_names, other_words, areas)
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(self.next)
        .bind(found.name)
        .bind(found.other_names)
        .bind(found.other_words)
        .bind(found.areas)
        .execute(&mut *self.transaction)
        .await?;
        Ok(())
    }
}

/// The JSON list of texts in a column.
fn texts(row: &sqlx::sqlite::SqliteRow, column: &str) -> anyhow::Result<Vec<String>> {
    Ok(serde_json::from_str(row.try_get(column)?)?)
}

/// Fills the text index with the same words, and the same importance, as the server's own.
async fn write_search(connection: &mut SqliteConnection) -> anyhow::Result<()> {
    let areas = sqlx::query(
        "SELECT rowid AS item, id, name, level, wikidata, aliases, parents FROM areas ORDER BY rowid",
    )
    .fetch_all(&mut *connection)
    .await?;
    let mut names: HashMap<String, String> = HashMap::new();
    // An area and the place node for the same town are one thing to the person searching. The
    // area is kept, since it has an outline to show.
    let mut wikidata: HashSet<String> = HashSet::new();
    for area in &areas {
        names.insert(area.try_get("id")?, area.try_get("name")?);
        wikidata.extend(area.try_get::<Option<String>, _>("wikidata")?);
    }
    let names_of = |ids: Vec<String>| -> String {
        ids.iter()
            .filter_map(|id| names.get(id).map(String::as_str))
            .collect::<Vec<_>>()
            .join(" ")
    };

    let places = sqlx::query(
        "SELECT rowid AS item, name, kind, area_m2, street, wikidata, aliases, areas, tags
         FROM places ORDER BY rowid",
    )
    .fetch_all(&mut *connection)
    .await?;
    let addresses = sqlx::query(
        "SELECT rowid AS item, house_number, street, place, unit, postcode, city, areas
         FROM addresses ORDER BY rowid",
    )
    .fetch_all(&mut *connection)
    .await?;

    let mut transaction = connection.begin().await?;
    let mut finder = Finder {
        transaction: &mut transaction,
        next: 0,
    };
    for area in &areas {
        let known = area.try_get::<Option<&str>, _>("wikidata")?.is_some();
        finder
            .add(Found {
                kind: "area",
                item: area.try_get("item")?,
                importance: area_importance(area.try_get("level")?, known),
                name: area.try_get("name")?,
                other_names: texts(area, "aliases")?.join(" "),
                other_words: String::new(),
                areas: names_of(texts(area, "parents")?),
            })
            .await?;
    }
    for place in &places {
        let id: Option<&str> = place.try_get("wikidata")?;
        if id.is_some_and(|id| wikidata.contains(id)) {
            continue;
        }
        let kind: &str = place.try_get("kind")?;
        let street: Option<&str> = place.try_get("street")?;
        let tags = serde_json::from_str(place.try_get("tags")?)?;
        finder
            .add(Found {
                kind: "place",
                item: place.try_get("item")?,
                importance: importance(kind, place.try_get("area_m2")?, id.is_some()),
                name: place.try_get("name")?,
                other_names: texts(place, "aliases")?.join(" "),
                // What it is, so "cafe" finds every café.
                other_words: format!(
                    "{kind} {} {}",
                    street.unwrap_or_default(),
                    couriers(&tags)
                        .iter()
                        .map(|courier| courier.name.as_str())
                        .collect::<Vec<_>>()
                        .join(" ")
                ),
                areas: names_of(texts(place, "areas")?),
            })
            .await?;
    }
    for address in &addresses {
        let text = |column: &str| -> anyhow::Result<Option<String>> {
            Ok(address
                .try_get::<Option<String>, _>(column)?
                .filter(|text| !text.is_empty()))
        };
        let (street, place) = (text("street")?, text("place")?);
        let mut words: Vec<String> = Vec::new();
        words.extend(text("postcode")?);
        words.extend(text("city")?);
        if street.is_some() {
            words.extend(place.clone());
        }
        finder
            .add(Found {
                kind: "address",
                item: address.try_get("item")?,
                importance: 0.0,
                name: &address_name(
                    address.try_get("house_number")?,
                    street.or(place).as_deref().unwrap_or_default(),
                    text("unit")?.as_deref(),
                ),
                other_names: String::new(),
                other_words: words.join(" "),
                areas: names_of(texts(address, "areas")?),
            })
            .await?;
    }
    sqlx::query("INSERT INTO search_text(search_text) VALUES ('optimize')")
        .execute(&mut *transaction)
        .await?;
    transaction.commit().await?;
    Ok(())
}

/// The day of the OpenStreetMap data a basemap was made from, where the program that made it
/// wrote that down.
fn map_date(basemap: &Path) -> Option<String> {
    let metadata = read_pmtiles_metadata(basemap).ok()?;
    let time = metadata
        .get("planetiler:osm:osmosisreplicationtime")?
        .as_str()?;
    let day = time.get(..10)?;
    chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d")
        .is_ok()
        .then(|| day.to_owned())
}
