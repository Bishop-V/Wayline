//! The place store: the read-only SQLite file the data build writes (`places.sqlite`) and this
//! module answers from. The format is defined here, beside its reader, and the build writes it
//! with [`STORE_SCHEMA`] and [`STORE_SCHEMA_VERSION`], so the two can't drift apart.

use std::{
    collections::{BTreeMap, HashMap},
    path::Path,
};

use anyhow::Context as _;
use sqlx::{
    Row as _, SqlitePool,
    sqlite::{SqliteConnectOptions, SqlitePoolOptions, SqliteRow},
};
use wayline_model::{AreaName, Contact, Coverage, CoverageType};

/// Stored as SQLite's `user_version`. A reader refuses a store with any other version.
pub const STORE_SCHEMA_VERSION: i64 = 4;

/// The statements that make an empty store. Lists of names and ids, tags and outlines are
/// JSON text.
pub const STORE_SCHEMA: &[&str] = &[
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
        time_zone TEXT,
        aliases TEXT NOT NULL,
        tags TEXT NOT NULL,
        areas TEXT NOT NULL
    )",
    "CREATE INDEX places_by_kind ON places(kind)",
    "CREATE INDEX places_by_position ON places(lat, lon)",
    "CREATE INDEX places_by_wikidata ON places(wikidata) WHERE wikidata IS NOT NULL",
    // Each place's position in an R*Tree, by the places table's rowid, so a box finds its places
    // without reading a whole band of latitude. The build fills it with [`STORE_FILL_RTREE`].
    "CREATE VIRTUAL TABLE places_rtree USING rtree(id, west, east, south, north)",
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

/// The first window `places_in` looks in, in degrees of latitude from the view's middle.
const START_REACH: f64 = 0.002;

/// Whether a view is small enough to read through the plain index: a few times `START_REACH`
/// across, about a kilometre.
fn small([west, south, east, north]: [f64; 4]) -> bool {
    let squeeze = ((south + north) / 2.0).to_radians().cos().abs();
    (north - south).max((east - west) * squeeze) <= 8.0 * START_REACH
}

/// Fills `places_rtree` from `places`, once every place is in.
pub const STORE_FILL_RTREE: &str = "INSERT INTO places_rtree (id, west, east, south, north) SELECT rowid, lon, lon, lat, lat FROM places";

/// Ids are `osm:` and a type and number; anything much longer is not an id.
const LONGEST_ID: usize = 64;

/// A place as the store holds it, before the server adds who answered.
#[derive(Debug, Clone, PartialEq)]
pub struct StoredPlace {
    pub id: String,
    pub name: String,
    pub other_names: Vec<String>,
    pub kind: String,
    pub lat: f64,
    pub lon: f64,
    pub address: Option<String>,
    pub areas: Vec<AreaName>,
    pub contact: Contact,
    pub opening_hours: Option<String>,
    pub time_zone: Option<String>,
    pub wheelchair: Option<String>,
    pub cuisine: Vec<String>,
    pub religion: Option<String>,
    pub check_date: Option<String>,
    pub last_edited: Option<String>,
    pub wikidata: Option<String>,
    pub tags: BTreeMap<String, String>,
}

impl StoredPlace {
    /// Fills in what is read straight from the tags: how to reach it, its hours and the like.
    pub(crate) fn read_tags(&mut self) {
        let tag = |keys: &[&str]| tag(&self.tags, keys);
        self.contact = Contact {
            website: tag(&["website", "contact:website", "url"]),
            phones: list(tag(&["phone", "contact:phone"]).as_deref()),
            email: tag(&["email", "contact:email"]),
        };
        self.opening_hours = tag(&["opening_hours"]);
        self.wheelchair = tag(&["wheelchair"]);
        self.cuisine = list(tag(&["cuisine"]).as_deref());
    }
}

/// A place in a list, as the store holds it.
#[derive(Debug, Clone, PartialEq)]
pub struct StoredSummary {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub lat: f64,
    pub lon: f64,
    pub opening_hours: Option<String>,
    pub cuisine: Vec<String>,
    pub wikidata: Option<String>,
    pub last_edited: Option<String>,
}

/// An area as the store holds it, before the server adds who answered.
#[derive(Debug, Clone, PartialEq)]
pub struct StoredArea {
    pub id: String,
    pub name: String,
    pub other_names: Vec<String>,
    pub level: i64,
    pub lat: f64,
    pub lon: f64,
    pub wikidata: Option<String>,
    pub parents: Vec<AreaName>,
    pub outline: Option<Coverage>,
}

/// A place found near the middle of a view: its row in `places` and its position.
#[derive(Debug, Clone, Copy)]
struct Near {
    row: i64,
    lon: f64,
    lat: f64,
}

/// An open place store.
#[derive(Debug, Clone)]
pub struct PlaceStore {
    pool: SqlitePool,
    /// Whether the store has `places_rtree`. Stores built before it answer boxes without it.
    rtree: bool,
}

impl PlaceStore {
    /// Opens the store at `path` for reading, refusing a missing file or another version.
    pub async fn open(path: &Path) -> anyhow::Result<Self> {
        if !path.is_file() {
            anyhow::bail!(
                "there's no place store at {}; the data build writes it as places.sqlite in its work folder",
                path.display()
            );
        }
        let options = SqliteConnectOptions::new()
            .filename(path)
            .read_only(true)
            .pragma("query_only", "ON")
            .pragma("temp_store", "MEMORY")
            .pragma("mmap_size", "67108864");
        let pool = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(options)
            .await
            .with_context(|| format!("opening the place store at {}", path.display()))?;
        let version: i64 = sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&pool)
            .await
            .context("reading the place store's version")?;
        if version != STORE_SCHEMA_VERSION {
            anyhow::bail!(
                "the place store at {} has version {version}, and this server reads version {STORE_SCHEMA_VERSION}; run the data build again",
                path.display()
            );
        }
        let rtree = sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'places_rtree'",
        )
        .fetch_one(&pool)
        .await
        .context("reading the place store's tables")?
            > 0;
        Ok(Self { pool, rtree })
    }

    /// Whether the store still answers.
    pub async fn ping(&self) -> bool {
        sqlx::query_scalar::<_, i64>("SELECT 1")
            .fetch_one(&self.pool)
            .await
            .is_ok()
    }

    /// The place with this id, or `None` when the store has none.
    pub async fn place(&self, id: &str) -> anyhow::Result<Option<StoredPlace>> {
        if id.len() > LONGEST_ID {
            return Ok(None);
        }
        let Some(row) = sqlx::query(
            "SELECT id, name, kind, lon, lat, address, religion, check_date, last_edited,
                wikidata, time_zone, aliases, tags, areas
             FROM places WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        else {
            return Ok(None);
        };
        let tags: BTreeMap<String, String> = json(&row, "tags")?;
        let area_ids: String = row.try_get("areas")?;
        let areas = self.area_names(&area_ids).await?;
        let mut place = StoredPlace {
            id: row.try_get("id")?,
            name: row.try_get("name")?,
            other_names: json(&row, "aliases")?,
            kind: row.try_get("kind")?,
            lat: row.try_get("lat")?,
            lon: row.try_get("lon")?,
            address: row.try_get("address")?,
            areas,
            contact: Contact::default(),
            opening_hours: None,
            time_zone: row.try_get("time_zone")?,
            wheelchair: None,
            cuisine: Vec::new(),
            religion: row.try_get("religion")?,
            check_date: row.try_get("check_date")?,
            last_edited: row.try_get("last_edited")?,
            wikidata: row.try_get("wikidata")?,
            tags,
        };
        place.read_tags();
        Ok(Some(place))
    }

    /// Which of these ids the store has a place for.
    pub async fn known(&self, ids: &[String]) -> anyhow::Result<std::collections::HashSet<String>> {
        let mut known = std::collections::HashSet::with_capacity(ids.len());
        // SQLite takes only so many values in one statement.
        for some in ids.chunks(500) {
            let mut query = sqlx::QueryBuilder::new("SELECT id FROM places WHERE id IN (");
            let mut list = query.separated(", ");
            for id in some {
                list.push_bind(id);
            }
            query.push(")");
            for row in query.build().fetch_all(&self.pool).await? {
                known.insert(row.try_get("id")?);
            }
        }
        Ok(known)
    }

    /// Up to `limit` places inside `bounds` (west, south, east, north), of the given kinds or
    /// any kind, nearest the middle of the bounds first, and whether there were more.
    pub async fn places_in(
        &self,
        bounds: [f64; 4],
        kinds: &[String],
        limit: usize,
    ) -> anyhow::Result<(Vec<StoredSummary>, bool)> {
        let nearest = if self.rtree && !small(bounds) {
            self.nearest_rows(bounds, kinds, limit).await?
        } else {
            None
        };
        let (rows, more) = if let Some(nearest) = nearest {
            let more = nearest.len() > limit;
            let rows = self
                .summary_rows(nearest.iter().take(limit).map(|near| near.row))
                .await?;
            (rows, more)
        } else {
            // A small view's band of latitude holds few places, so the plain index is quicker;
            // so it is when the nearest places reach across most of the view, and a store
            // built before `places_rtree` has only that.
            let mut rows = self.summary_rows_in(bounds, kinds, limit).await?;
            let more = rows.len() > limit;
            rows.truncate(limit);
            (rows, more)
        };
        #[derive(serde::Deserialize)]
        struct SummaryTags {
            opening_hours: Option<String>,
            cuisine: Option<String>,
        }
        let non_empty = |value: Option<String>| {
            value
                .map(|text| text.trim().to_owned())
                .filter(|text| !text.is_empty())
        };
        let mut places = Vec::with_capacity(rows.len());
        for row in &rows {
            let tags: SummaryTags = json(row, "tags")?;
            let opening_hours = non_empty(tags.opening_hours);
            let cuisine = non_empty(tags.cuisine);
            places.push(StoredSummary {
                id: row.try_get("id")?,
                name: row.try_get("name")?,
                kind: row.try_get("kind")?,
                lat: row.try_get("lat")?,
                lon: row.try_get("lon")?,
                opening_hours,
                cuisine: list(cuisine.as_deref()),
                wikidata: row.try_get("wikidata")?,
                last_edited: row.try_get("last_edited")?,
            });
        }
        Ok((places, more))
    }

    /// The `limit + 1` places in `bounds` nearest its middle, found through `places_rtree`:
    /// it looks in a small window around the middle first and widens it until the places it
    /// found are certain to be the nearest, so a large view reads only the places near its
    /// middle instead of every place in it. `None` when the window would have to cover a
    /// quarter of the view or more, where reading the whole view is quicker.
    async fn nearest_rows(
        &self,
        bounds: [f64; 4],
        kinds: &[String],
        limit: usize,
    ) -> anyhow::Result<Option<Vec<Near>>> {
        let [west, south, east, north] = bounds;
        let (lon, lat) = ((west + east) / 2.0, (south + north) / 2.0);
        // Distances are in degrees of latitude, with longitude scaled as `places_in` sorts.
        let squeeze = lat.to_radians().cos().abs().max(1e-6);
        // About 200 m: in a dense town that already holds a page of places.
        let mut reach = START_REACH;
        loop {
            let window = [
                west.max(lon - reach / squeeze),
                south.max(lat - reach),
                east.min(lon + reach / squeeze),
                north.min(lat + reach),
            ];
            let area = |[w, s, e, n]: [f64; 4]| (e - w) * (n - s);
            if area(window) * 4.0 >= area(bounds) {
                return Ok(None);
            }
            let rows = self.rows_in(bounds, window, kinds, limit).await?;
            match rows.get(limit) {
                // Every place nearer than the one past the limit is within `reach` of the
                // middle, so inside the window: these are the nearest.
                Some(last) => {
                    let distance = ((last.lon - lon) * squeeze).hypot(last.lat - lat);
                    if distance <= reach {
                        return Ok(Some(rows));
                    }
                    reach = distance.max(reach * 2.0);
                }
                // Too few: widen as far as their density says a page needs, and a bit more.
                None => {
                    let found = u32::try_from(rows.len()).unwrap_or(u32::MAX).max(1);
                    let wanted = u32::try_from(limit + 1).unwrap_or(u32::MAX);
                    let grow = (f64::from(wanted) / f64::from(found)).sqrt() * 1.25;
                    reach *= grow.clamp(2.0, 16.0);
                }
            }
        }
    }

    /// Up to `limit + 1` places in `window` (inside `bounds`) of the given kinds, nearest the
    /// middle of `bounds` first, as their row and position, found through `places_rtree`.
    async fn rows_in(
        &self,
        bounds: [f64; 4],
        window: [f64; 4],
        kinds: &[String],
        limit: usize,
    ) -> anyhow::Result<Vec<Near>> {
        let [west, south, east, north] = bounds;
        let (lon, lat) = ((west + east) / 2.0, (south + north) / 2.0);
        // Degrees of longitude shrink toward the poles; weigh them so "nearest" means metres.
        let scale = lat.to_radians().cos().powi(2);
        let kind_filter = if kinds.is_empty() {
            String::new()
        } else {
            format!(" AND kind IN ({})", vec!["?"; kinds.len()].join(", "))
        };
        let [window_west, window_south, window_east, window_north] = window;
        // The R*Tree narrows the box; it rounds positions outward, so the exact test follows.
        // Only placeholders are put into the text; every value is bound.
        let text = format!(
            "SELECT places.rowid AS row, lon, lat
             FROM places_rtree JOIN places ON places.rowid = places_rtree.id
             WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?
               AND places_rtree.west <= ? AND places_rtree.east >= ?
               AND places_rtree.south <= ? AND places_rtree.north >= ?{kind_filter}
             ORDER BY (lon - ?) * (lon - ?) * ? + (lat - ?) * (lat - ?), places.id
             LIMIT ?"
        );
        let mut query = sqlx::query(sqlx::AssertSqlSafe(text))
            .bind(window_south)
            .bind(window_north)
            .bind(window_west)
            .bind(window_east)
            .bind(window_east)
            .bind(window_west)
            .bind(window_north)
            .bind(window_south);
        for kind in kinds {
            query = query.bind(kind);
        }
        let rows = query
            .bind(lon)
            .bind(lon)
            .bind(scale)
            .bind(lat)
            .bind(lat)
            .bind(i64::try_from(limit + 1).unwrap_or(i64::MAX))
            .fetch_all(&self.pool)
            .await?;
        rows.iter()
            .map(|row| {
                Ok(Near {
                    row: row.try_get("row")?,
                    lon: row.try_get("lon")?,
                    lat: row.try_get("lat")?,
                })
            })
            .collect()
    }

    /// The columns a summary needs for up to `limit + 1` places in `bounds`, nearest its middle
    /// first, read through the index on latitude and longitude.
    async fn summary_rows_in(
        &self,
        bounds: [f64; 4],
        kinds: &[String],
        limit: usize,
    ) -> anyhow::Result<Vec<SqliteRow>> {
        let [west, south, east, north] = bounds;
        let (lon, lat) = ((west + east) / 2.0, (south + north) / 2.0);
        // Degrees of longitude shrink toward the poles; weigh them so "nearest" means metres.
        let scale = lat.to_radians().cos().powi(2);
        let kind_filter = if kinds.is_empty() {
            String::new()
        } else {
            format!(" AND kind IN ({})", vec!["?"; kinds.len()].join(", "))
        };
        // Only placeholders are put into the text; every value is bound.
        let text = format!(
            "SELECT id, name, kind, lon, lat, wikidata, last_edited, tags FROM places
             WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?{kind_filter}
             ORDER BY (lon - ?) * (lon - ?) * ? + (lat - ?) * (lat - ?), id
             LIMIT ?"
        );
        let mut query = sqlx::query(sqlx::AssertSqlSafe(text))
            .bind(south)
            .bind(north)
            .bind(west)
            .bind(east);
        for kind in kinds {
            query = query.bind(kind);
        }
        Ok(query
            .bind(lon)
            .bind(lon)
            .bind(scale)
            .bind(lat)
            .bind(lat)
            .bind(i64::try_from(limit + 1).unwrap_or(i64::MAX))
            .fetch_all(&self.pool)
            .await?)
    }

    /// The columns a summary needs for these rows, in the order given.
    async fn summary_rows(
        &self,
        rows: impl Iterator<Item = i64>,
    ) -> anyhow::Result<Vec<SqliteRow>> {
        let order: Vec<i64> = rows.collect();
        if order.is_empty() {
            return Ok(Vec::new());
        }
        // Only placeholders are put into the text; every value is bound.
        let text = format!(
            "SELECT rowid AS row, id, name, kind, lon, lat, wikidata, last_edited, tags FROM places
             WHERE rowid IN ({})",
            vec!["?"; order.len()].join(", ")
        );
        let mut query = sqlx::query(sqlx::AssertSqlSafe(text));
        for row in &order {
            query = query.bind(row);
        }
        let mut found: HashMap<i64, SqliteRow> = HashMap::new();
        for row in query.fetch_all(&self.pool).await? {
            found.insert(row.try_get("row")?, row);
        }
        Ok(order.iter().filter_map(|row| found.remove(row)).collect())
    }

    /// The area with this id, with its outline unless `outline` is false, or `None` when the
    /// store has none.
    pub async fn area(&self, id: &str, outline: bool) -> anyhow::Result<Option<StoredArea>> {
        if id.len() > LONGEST_ID {
            return Ok(None);
        }
        let Some(row) = sqlx::query(
            "SELECT id, name, level, lon, lat, wikidata, aliases, parents,
                CASE WHEN ? THEN polygons END AS polygons
             FROM areas WHERE id = ?",
        )
        .bind(outline)
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        else {
            return Ok(None);
        };
        let parent_ids: String = row.try_get("parents")?;
        let parents = self.area_names(&parent_ids).await?;
        let polygons: Option<String> = row.try_get("polygons")?;
        let outline = match polygons {
            Some(text) => {
                let coordinates: Vec<Vec<Vec<[f64; 2]>>> =
                    serde_json::from_str(&text).context("an area's outline")?;
                (!coordinates.is_empty()).then_some(Coverage {
                    kind: CoverageType::MultiPolygon,
                    coordinates,
                })
            }
            None => None,
        };
        Ok(Some(StoredArea {
            id: row.try_get("id")?,
            name: row.try_get("name")?,
            other_names: json(&row, "aliases")?,
            level: row.try_get("level")?,
            lat: row.try_get("lat")?,
            lon: row.try_get("lon")?,
            wikidata: row.try_get("wikidata")?,
            parents,
            outline,
        }))
    }

    /// The names of the areas in a JSON list of ids, in the list's order. Ids the store
    /// doesn't have are left out.
    async fn area_names(&self, ids: &str) -> anyhow::Result<Vec<AreaName>> {
        let rows = sqlx::query(
            "SELECT areas.id, areas.name, areas.level
             FROM json_each(?) AS ids JOIN areas ON areas.id = ids.value
             ORDER BY ids.key",
        )
        .bind(ids)
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|row| {
                Ok(AreaName {
                    id: row.try_get("id")?,
                    name: row.try_get("name")?,
                    level: row.try_get("level")?,
                })
            })
            .collect()
    }
}

/// A JSON column, read into `T`.
fn json<T: serde::de::DeserializeOwned>(row: &SqliteRow, column: &str) -> anyhow::Result<T> {
    let text: String = row.try_get(column)?;
    serde_json::from_str(&text).with_context(|| format!("the `{column}` column"))
}

/// The first of these tags with a value.
pub(crate) fn tag(tags: &BTreeMap<String, String>, keys: &[&str]) -> Option<String> {
    keys.iter()
        .filter_map(|key| tags.get(*key))
        .map(|value| value.trim())
        .find(|value| !value.is_empty())
        .map(str::to_owned)
}

/// An OpenStreetMap list value, such as `pizza;burger`, as its parts.
pub(crate) fn list(value: Option<&str>) -> Vec<String> {
    value
        .unwrap_or_default()
        .split(';')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(str::to_owned)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::list;

    #[test]
    fn lists_are_split_on_semicolons_and_blanks_dropped() {
        assert_eq!(list(Some("pizza; burger;;")), ["pizza", "burger"]);
        assert!(list(None).is_empty());
    }
}
