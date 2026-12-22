//! The place store: the read-only SQLite file the data build writes (`places.sqlite`) and this
//! module answers from. The format is defined here, beside its reader, and the build writes it
//! with [`STORE_SCHEMA`] and [`STORE_SCHEMA_VERSION`], so the two can't drift apart.

use std::{collections::BTreeMap, path::Path};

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

/// An open place store.
#[derive(Debug, Clone)]
pub struct PlaceStore {
    pool: SqlitePool,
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
        Ok(Self { pool })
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
        let tag = |keys: &[&str]| {
            keys.iter()
                .filter_map(|key| tags.get(*key))
                .map(|value| value.trim())
                .find(|value| !value.is_empty())
                .map(str::to_owned)
        };
        let contact = Contact {
            website: tag(&["website", "contact:website", "url"]),
            phones: list(tag(&["phone", "contact:phone"]).as_deref()),
            email: tag(&["email", "contact:email"]),
        };
        Ok(Some(StoredPlace {
            id: row.try_get("id")?,
            name: row.try_get("name")?,
            other_names: json(&row, "aliases")?,
            kind: row.try_get("kind")?,
            lat: row.try_get("lat")?,
            lon: row.try_get("lon")?,
            address: row.try_get("address")?,
            areas,
            contact,
            opening_hours: tag(&["opening_hours"]),
            time_zone: row.try_get("time_zone")?,
            wheelchair: tag(&["wheelchair"]),
            cuisine: list(tag(&["cuisine"]).as_deref()),
            religion: row.try_get("religion")?,
            check_date: row.try_get("check_date")?,
            last_edited: row.try_get("last_edited")?,
            wikidata: row.try_get("wikidata")?,
            tags,
        }))
    }

    /// Up to `limit` places inside `bounds` (west, south, east, north), of the given kinds or
    /// any kind, nearest the middle of the bounds first, and whether there were more.
    pub async fn places_in(
        &self,
        bounds: [f64; 4],
        kinds: &[String],
        limit: usize,
    ) -> anyhow::Result<(Vec<StoredSummary>, bool)> {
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
            "SELECT id, name, kind, lon, lat, wikidata, tags FROM places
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
        let rows = query
            .bind(lon)
            .bind(lon)
            .bind(scale)
            .bind(lat)
            .bind(lat)
            .bind(i64::try_from(limit + 1).unwrap_or(i64::MAX))
            .fetch_all(&self.pool)
            .await?;
        let more = rows.len() > limit;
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
        let mut places = Vec::with_capacity(rows.len().min(limit));
        for row in rows.iter().take(limit) {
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
            });
        }
        Ok((places, more))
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

/// An OpenStreetMap list value, such as `pizza;burger`, as its parts.
fn list(value: Option<&str>) -> Vec<String> {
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
