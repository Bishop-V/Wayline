//! The `place-store` stage: the read-only SQLite place store the server answers from. Its
//! tables and version are defined in the `places` module, beside the reader.

use std::{
    fs::File,
    io::{BufRead as _, BufReader},
    path::{Path, PathBuf},
};

use anyhow::Context as _;
use sqlx::{
    Connection as _,
    sqlite::{SqliteConnectOptions, SqliteConnection, SqliteJournalMode, SqliteSynchronous},
};

use super::{
    addresses::ADDRESSES_FILE, admin_areas::AREAS_FILE, area_set::Areas, places::PLACES_FILE,
};
use crate::{
    address::Address,
    place::Place,
    stage::{Context, Stage, write_atomically},
};

/// The file this stage writes in the work folder.
pub const PLACE_STORE_FILE: &str = "places.sqlite";

/// The place store's version, defined by its reader in the `places` module.
pub use wayline_places::STORE_SCHEMA_VERSION as PLACE_STORE_SCHEMA_VERSION;

/// Reads `places.jsonl` and writes `places.sqlite`.
#[derive(Debug, Clone, Copy)]
pub struct PlaceStore;

impl Stage for PlaceStore {
    fn name(&self) -> &'static str {
        "place-store"
    }

    fn version(&self) -> u32 {
        // 5: positions in an R*Tree too, so places in a view are found quickly.
        5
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

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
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
    // The tables are defined beside their reader, so the server and the build agree. Their
    // indexes are made once the rows are in, which is quicker than keeping them up row by row.
    let (indexes, tables): (Vec<&str>, Vec<&str>) = wayline_places::STORE_SCHEMA
        .iter()
        .partition(|statement| statement.starts_with("CREATE INDEX"));
    for statement in tables {
        sqlx::query(statement).execute(&mut connection).await?;
    }

    let mut transaction = connection.begin().await?;
    for (row, area) in areas.all().iter().enumerate() {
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

    // The time zone at each place, so the server can read its opening hours. The boundaries
    // come with the build program, made from OpenStreetMap by timezone-boundary-builder.
    let zones = tzf_rs::DefaultFinder::new();
    let mut count = 0_u64;
    let mut batch: Vec<PlaceRow> = Vec::with_capacity(BATCH);
    for line in BufReader::new(File::open(source)?).lines() {
        let line = line?;
        if line.is_empty() {
            continue;
        }
        let place: Place = serde_json::from_str(&line)
            .with_context(|| format!("{PLACES_FILE}, line {}", count + 1))?;
        batch.push(PlaceRow {
            time_zone: time_zone(&zones, place.point),
            aliases: serde_json::to_string(&place.aliases)?,
            tags: serde_json::to_string(&place.tags)?,
            areas: area_ids(areas, place.point)?,
            place,
        });
        count += 1;
        if batch.len() == BATCH {
            insert_places(&mut transaction, &batch).await?;
            batch.clear();
        }
    }
    insert_places(&mut transaction, &batch).await?;

    let mut address_count = 0_u64;
    let mut batch: Vec<(Address, String)> = Vec::with_capacity(BATCH);
    for line in BufReader::new(File::open(addresses)?).lines() {
        let line = line?;
        if line.is_empty() {
            continue;
        }
        let address: Address = serde_json::from_str(&line)
            .with_context(|| format!("{ADDRESSES_FILE}, line {}", address_count + 1))?;
        let in_areas = area_ids(areas, address.point)?;
        batch.push((address, in_areas));
        address_count += 1;
        if batch.len() == BATCH {
            insert_addresses(&mut transaction, &batch).await?;
            batch.clear();
        }
    }
    insert_addresses(&mut transaction, &batch).await?;
    transaction.commit().await?;
    for statement in indexes {
        sqlx::query(statement).execute(&mut connection).await?;
    }
    sqlx::query(wayline_places::STORE_FILL_RTREE)
        .execute(&mut connection)
        .await?;

    // A number from the places module, not outside text, so it is safe in the statement.
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "PRAGMA user_version = {PLACE_STORE_SCHEMA_VERSION}"
    )))
    .execute(&mut connection)
    .await?;
    sqlx::query("ANALYZE").execute(&mut connection).await?;
    sqlx::query("VACUUM").execute(&mut connection).await?;
    connection.close().await?;
    tracing::info!(
        places = count,
        areas = areas.all().len(),
        "place store written"
    );
    Ok(())
}

/// Rows written in one statement: few enough to stay under SQLite's limit on bound values (19
/// for each place), many enough that the cost of each statement no longer counts.
const BATCH: usize = 500;

/// A place as its row is written, with the values worked out for it.
struct PlaceRow {
    place: Place,
    time_zone: Option<String>,
    aliases: String,
    tags: String,
    areas: String,
}

/// The ids of the areas around a point, as the JSON list the store keeps.
fn area_ids(areas: &Areas, point: [f64; 2]) -> anyhow::Result<String> {
    Ok(serde_json::to_string(
        &areas
            .containing(point)
            .map(|area| area.id.as_str())
            .collect::<Vec<_>>(),
    )?)
}

async fn insert_places(
    transaction: &mut sqlx::SqliteConnection,
    rows: &[PlaceRow],
) -> anyhow::Result<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let mut query = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
        "INSERT INTO places (id, name, kind, lon, lat, area_m2, address, street, house_number,
            religion, is_shop, campus, check_date, last_edited, wikidata, time_zone, aliases,
            tags, areas) ",
    );
    query.push_values(rows, |mut values, row| {
        let place = &row.place;
        values
            .push_bind(&place.id)
            .push_bind(&place.name)
            .push_bind(&place.kind)
            .push_bind(place.point[0])
            .push_bind(place.point[1])
            .push_bind(place.area_m2)
            .push_bind(&place.address)
            .push_bind(&place.street)
            .push_bind(&place.house_number)
            .push_bind(&place.religion)
            .push_bind(place.is_shop)
            .push_bind(place.campus)
            .push_bind(&place.check_date)
            .push_bind(&place.last_edited)
            .push_bind(&place.wikidata)
            .push_bind(&row.time_zone)
            .push_bind(&row.aliases)
            .push_bind(&row.tags)
            .push_bind(&row.areas);
    });
    query.build().execute(&mut *transaction).await?;
    Ok(())
}

async fn insert_addresses(
    transaction: &mut sqlx::SqliteConnection,
    rows: &[(Address, String)],
) -> anyhow::Result<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let mut query = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
        "INSERT INTO addresses (id, house_number, street, place, unit, postcode, city, lon, lat,
            areas) ",
    );
    query.push_values(rows, |mut values, (address, areas)| {
        values
            .push_bind(&address.id)
            .push_bind(&address.house_number)
            .push_bind(&address.street)
            .push_bind(&address.place)
            .push_bind(&address.unit)
            .push_bind(&address.postcode)
            .push_bind(&address.city)
            .push_bind(address.point[0])
            .push_bind(address.point[1])
            .push_bind(areas);
    });
    query.build().execute(&mut *transaction).await?;
    Ok(())
}

/// The IANA time zone at a point, or `None` out at sea.
fn time_zone(zones: &tzf_rs::DefaultFinder, [lon, lat]: [f64; 2]) -> Option<String> {
    let name = zones.get_tz_name(lon, lat);
    (!name.is_empty()).then(|| name.to_owned())
}
