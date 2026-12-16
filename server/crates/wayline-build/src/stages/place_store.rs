//! The `place-store` stage: the read-only SQLite place store the server answers from.

use std::{
    collections::HashMap,
    fs::File,
    io::{BufRead as _, BufReader},
    path::{Path, PathBuf},
};

use anyhow::Context as _;
use sqlx::{
    Connection as _,
    sqlite::{SqliteConnectOptions, SqliteConnection, SqliteJournalMode, SqliteSynchronous},
};

use super::{addresses::ADDRESSES_FILE, admin_areas::AREAS_FILE, places::PLACES_FILE};
use crate::{
    address::Address,
    area::Area,
    geometry::Point,
    lookup::{AreaIndex, bounds_contain},
    place::Place,
    stage::{Context, Stage, write_atomically},
};

/// The file this stage writes in the work folder.
pub const PLACE_STORE_FILE: &str = "places.sqlite";

/// Stored as SQLite's `user_version`, so a reader can refuse a store it doesn't understand.
pub const PLACE_STORE_SCHEMA_VERSION: i64 = 3;

/// Sets `user_version` to [`PLACE_STORE_SCHEMA_VERSION`]; a test checks the two agree.
const SET_SCHEMA_VERSION: &str = "PRAGMA user_version = 3";

const SCHEMA: &[&str] = &[
    "CREATE TABLE places (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        lon REAL NOT NULL,
        lat REAL NOT NULL,
        area_m2 INTEGER,
        address TEXT,
        street TEXT,
        house_number TEXT,
        religion TEXT,
        is_shop INTEGER NOT NULL,
        campus INTEGER NOT NULL,
        check_date TEXT,
        last_edited TEXT,
        wikidata TEXT,
        aliases TEXT NOT NULL,
        tags TEXT NOT NULL,
        areas TEXT NOT NULL
    )",
    "CREATE INDEX places_by_kind ON places(kind)",
    "CREATE INDEX places_by_position ON places(lat, lon)",
    "CREATE INDEX places_by_wikidata ON places(wikidata) WHERE wikidata IS NOT NULL",
    "CREATE TABLE areas (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        level INTEGER NOT NULL,
        lon REAL NOT NULL,
        lat REAL NOT NULL,
        wikidata TEXT,
        aliases TEXT NOT NULL,
        parents TEXT NOT NULL,
        polygons TEXT NOT NULL
    )",
    "CREATE VIRTUAL TABLE areas_by_bounds USING rtree(area, west, east, south, north)",
    "CREATE TABLE addresses (
        id TEXT PRIMARY KEY,
        house_number TEXT NOT NULL,
        street TEXT NOT NULL,
        place TEXT,
        unit TEXT,
        postcode TEXT,
        city TEXT,
        lon REAL NOT NULL,
        lat REAL NOT NULL,
        areas TEXT NOT NULL
    )",
    "CREATE INDEX addresses_by_position ON addresses(lat, lon)",
    "CREATE INDEX addresses_by_street ON addresses(street, house_number)",
];

/// Reads `places.jsonl` and writes `places.sqlite`.
#[derive(Debug, Clone, Copy)]
pub struct PlaceStore;

impl Stage for PlaceStore {
    fn name(&self) -> &'static str {
        "place-store"
    }

    fn version(&self) -> u32 {
        3
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![
            context.work_file(PLACES_FILE),
            context.work_file(AREAS_FILE),
            context.work_file(ADDRESSES_FILE),
        ]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(PLACE_STORE_FILE)]
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let places = context.work_file(PLACES_FILE);
        let addresses = context.work_file(ADDRESSES_FILE);
        let areas = Areas::read(&context.work_file(AREAS_FILE))?;
        write_atomically(&context.work_file(PLACE_STORE_FILE), |path| {
            tokio::runtime::Builder::new_current_thread()
                .build()?
                .block_on(write_store(&places, &addresses, &areas, path))
        })
    }
}

async fn write_store(
    source: &Path,
    addresses: &Path,
    areas: &Areas,
    path: &Path,
) -> anyhow::Result<()> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        // One writer and nobody reading until the file is renamed into place, so no journal.
        .journal_mode(SqliteJournalMode::Off)
        .synchronous(SqliteSynchronous::Off);
    let mut connection = SqliteConnection::connect_with(&options).await?;
    for statement in SCHEMA {
        sqlx::query(*statement).execute(&mut connection).await?;
    }

    let mut transaction = connection.begin().await?;
    for (row, area) in areas.areas.iter().enumerate() {
        let parents: Vec<&str> = areas
            .containing(area.point)
            .filter(|parent| parent.level < area.level)
            .map(|parent| parent.id.as_str())
            .collect();
        sqlx::query(
            "INSERT INTO areas (rowid, id, name, level, lon, lat, wikidata, aliases, parents,
                polygons)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(i64::try_from(row)? + 1)
        .bind(&area.id)
        .bind(&area.name)
        .bind(area.level)
        .bind(area.point[0])
        .bind(area.point[1])
        .bind(&area.wikidata)
        .bind(serde_json::to_string(&area.aliases)?)
        .bind(serde_json::to_string(&parents)?)
        .bind(serde_json::to_string(&area.polygons)?)
        .execute(&mut *transaction)
        .await?;
        let [west, south, east, north] = area.bounds;
        sqlx::query("INSERT INTO areas_by_bounds VALUES (?, ?, ?, ?, ?)")
            .bind(i64::try_from(row)? + 1)
            .bind(west)
            .bind(east)
            .bind(south)
            .bind(north)
            .execute(&mut *transaction)
            .await?;
    }

    let mut count = 0_u64;
    for line in BufReader::new(File::open(source)?).lines() {
        let line = line?;
        if line.is_empty() {
            continue;
        }
        let place: Place = serde_json::from_str(&line)
            .with_context(|| format!("{PLACES_FILE}, line {}", count + 1))?;
        sqlx::query(
            "INSERT INTO places (id, name, kind, lon, lat, area_m2, address, street,
                house_number, religion, is_shop, campus, check_date, last_edited, wikidata,
                aliases, tags, areas)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&place.id)
        .bind(&place.name)
        .bind(&place.kind)
        .bind(place.point[0])
        .bind(place.point[1])
        .bind(place.area_m2)
        .bind(&place.address)
        .bind(&place.street)
        .bind(&place.house_number)
        .bind(&place.religion)
        .bind(place.is_shop)
        .bind(place.campus)
        .bind(&place.check_date)
        .bind(&place.last_edited)
        .bind(&place.wikidata)
        .bind(serde_json::to_string(&place.aliases)?)
        .bind(serde_json::to_string(&place.tags)?)
        .bind(serde_json::to_string(
            &areas
                .containing(place.point)
                .map(|area| area.id.as_str())
                .collect::<Vec<_>>(),
        )?)
        .execute(&mut *transaction)
        .await?;
        count += 1;
    }

    let mut address_count = 0_u64;
    for line in BufReader::new(File::open(addresses)?).lines() {
        let line = line?;
        if line.is_empty() {
            continue;
        }
        let address: Address = serde_json::from_str(&line)
            .with_context(|| format!("{ADDRESSES_FILE}, line {}", address_count + 1))?;
        sqlx::query(
            "INSERT INTO addresses (id, house_number, street, place, unit, postcode, city, lon,
                lat, areas)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&address.id)
        .bind(&address.house_number)
        .bind(&address.street)
        .bind(&address.place)
        .bind(&address.unit)
        .bind(&address.postcode)
        .bind(&address.city)
        .bind(address.point[0])
        .bind(address.point[1])
        .bind(serde_json::to_string(
            &areas
                .containing(address.point)
                .map(|area| area.id.as_str())
                .collect::<Vec<_>>(),
        )?)
        .execute(&mut *transaction)
        .await?;
        address_count += 1;
    }
    transaction.commit().await?;

    sqlx::query(SET_SCHEMA_VERSION)
        .execute(&mut connection)
        .await?;
    sqlx::query("ANALYZE").execute(&mut connection).await?;
    sqlx::query("VACUUM").execute(&mut connection).await?;
    connection.close().await?;
    tracing::info!(
        places = count,
        areas = areas.areas.len(),
        "place store written"
    );
    Ok(())
}

/// Grid cells of one degree, for finding which areas could hold a point.
fn coarse_cell([lon, lat]: Point) -> (i32, i32) {
    (lon.floor() as i32, lat.floor() as i32)
}

/// Every administrative area, indexed for point lookups.
struct Areas {
    /// Largest first, as `areas.jsonl` lists them.
    areas: Vec<Area>,
    indexes: Vec<AreaIndex>,
    cells: HashMap<(i32, i32), Vec<usize>>,
}

impl Areas {
    fn read(path: &Path) -> anyhow::Result<Self> {
        let mut areas = Vec::new();
        for (number, line) in BufReader::new(File::open(path)?).lines().enumerate() {
            let line = line?;
            if line.is_empty() {
                continue;
            }
            areas.push(
                serde_json::from_str::<Area>(&line)
                    .with_context(|| format!("{AREAS_FILE}, line {}", number + 1))?,
            );
        }
        let indexes: Vec<AreaIndex> = areas
            .iter()
            .map(|area| AreaIndex::new(&area.polygons))
            .collect();
        let mut cells: HashMap<(i32, i32), Vec<usize>> = HashMap::new();
        for (number, area) in areas.iter().enumerate() {
            let [west, south, east, north] = area.bounds;
            let (first_column, first_row) = coarse_cell([west, south]);
            let (last_column, last_row) = coarse_cell([east, north]);
            for column in first_column..=last_column {
                for row in first_row..=last_row {
                    cells.entry((column, row)).or_default().push(number);
                }
            }
        }
        Ok(Self {
            areas,
            indexes,
            cells,
        })
    }

    /// The areas that hold the point, smallest level first: a city, then its county, state
    /// and country.
    fn containing(&self, point: Point) -> impl Iterator<Item = &Area> {
        let mut found: Vec<usize> = self
            .cells
            .get(&coarse_cell(point))
            .into_iter()
            .flatten()
            .copied()
            .filter(|&number| {
                bounds_contain(self.areas[number].bounds, point)
                    && self.indexes[number].contains(point)
            })
            .collect();
        // The file lists the largest areas first, so going backwards gives the smallest first.
        found.reverse();
        found.into_iter().map(|number| &self.areas[number])
    }
}
