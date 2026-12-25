//! The `place-overviews` stage: short English descriptions from Wikivoyage, Wikipedia and
//! Wikidata for places and administrative areas that carry a Wikidata tag.
//!
//! Countries, regions, cities, neighbourhoods, islands, Indigenous lands and administrative
//! areas take their text from Wikipedia only, never from OpenStreetMap, Wikivoyage or Wikidata.
//! Other places without an OpenStreetMap `description` tag try Wikivoyage, then Wikipedia, then
//! the Wikidata description.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::{BufRead as _, BufReader},
    path::{Path, PathBuf},
};

use anyhow::Context as _;
use serde_json::{Map, Value, json};

use crate::{
    area::Area,
    fetch::download_small,
    place::Place,
    stage::{Context, Stage, write_atomically},
    stages::{AREAS_FILE, PLACES_FILE},
};

/// The file this stage writes, inside the work folder; served beside the web app at
/// `/maps/place-overviews.json`.
pub const PLACE_OVERVIEWS_FILE: &str = "site/maps/place-overviews.json";

/// Maximum entities requested per Wikidata API call.
const ENTITY_BATCH: usize = 40;
/// Maximum titles requested per Wikipedia / Wikivoyage API call.
const TITLE_BATCH: usize = 20;
/// Largest Wikimedia API response accepted.
const RESPONSE_BYTES: usize = 16 << 20;

/// Place kinds whose overview text comes from Wikipedia only (matching `src/place-description.ts`
/// and `scripts/prepare-overviews.mjs`).
const AREA_KINDS: &[&str] = &[
    "country",
    "region",
    "state",
    "province",
    "county",
    "macroregion",
    "district",
    "administrative",
    "locality",
    "city",
    "town",
    "village",
    "hamlet",
    "borough",
    "suburb",
    "neighbourhood",
    "quarter",
    "macrohood",
    "island",
    "islet",
    "aboriginal_lands",
];

/// Downloads short place descriptions from Wikimedia APIs.
#[derive(Debug, Clone, Copy)]
pub struct PlaceOverviews {
    /// Wikidata base URL (e.g. `https://www.wikidata.org`).
    pub wikidata: &'static str,
    /// Wikivoyage base URL (e.g. `https://en.wikivoyage.org`).
    pub wikivoyage: &'static str,
    /// Wikipedia base URL (e.g. `https://en.wikipedia.org`).
    pub wikipedia: &'static str,
}

impl PlaceOverviews {
    /// Public Wikimedia endpoints (English Wikivoyage, English Wikipedia, Wikidata).
    pub const WIKIMEDIA: Self = Self {
        wikidata: "https://www.wikidata.org",
        wikivoyage: "https://en.wikivoyage.org",
        wikipedia: "https://en.wikipedia.org",
    };
}

impl Stage for PlaceOverviews {
    fn name(&self) -> &'static str {
        "place-overviews"
    }

    fn version(&self) -> u32 {
        1
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![
            context.work_file(PLACES_FILE),
            context.work_file(AREAS_FILE),
        ]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(PLACE_OVERVIEWS_FILE)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let targets = collect_targets(
            &context.work_file(PLACES_FILE),
            &context.work_file(AREAS_FILE),
        )?;
        let output = context.work_file(PLACE_OVERVIEWS_FILE);
        let overviews = match self.fetch_all(&targets) {
            Ok(overviews) => overviews,
            Err(error) => {
                if output.exists() {
                    tracing::warn!(
                        error = format!("{error:#}"),
                        "couldn't refresh place overviews; keeping the earlier ones"
                    );
                    return Ok(());
                }
                tracing::warn!(
                    error = format!("{error:#}"),
                    "couldn't download place overviews; places show no imported blurbs until the next sync"
                );
                Map::new()
            }
        };
        let count = overviews.len();
        write_atomically(&output, |part| {
            if let Some(folder) = part.parent() {
                fs::create_dir_all(folder)?;
            }
            fs::write(
                part,
                serde_json::to_string(&Value::Object(overviews))? + "\n",
            )?;
            Ok(())
        })?;
        tracing::info!(overviews = count, "prepared place overviews");
        Ok(())
    }
}

/// Collected Wikidata items to look up and whether each item is restricted to Wikipedia only.
struct Targets {
    ids: Vec<String>,
    wikipedia_only: HashSet<String>,
}

/// Reads `places.jsonl` and `areas.jsonl` and returns the deduplicated Wikidata IDs to query.
fn collect_targets(places_path: &Path, areas_path: &Path) -> anyhow::Result<Targets> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut wikipedia_only: HashSet<String> = HashSet::new();

    if places_path.is_file() {
        let file = fs::File::open(places_path)
            .with_context(|| format!("opening {}", places_path.display()))?;
        for line in BufReader::new(file).lines() {
            let line = line?;
            if line.is_empty() {
                continue;
            }
            let place: Place = serde_json::from_str(&line)
                .with_context(|| format!("reading {}", places_path.display()))?;
            let Some(id) = place.wikidata.filter(|id| is_wikidata_id(id)) else {
                continue;
            };
            let is_area = AREA_KINDS.contains(&place.kind.as_str());
            let has_osm_desc = place
                .tags
                .get("description")
                .is_some_and(|text| !text.trim().is_empty());
            if !is_area && has_osm_desc {
                continue;
            }
            if is_area {
                wikipedia_only.insert(id.clone());
            }
            seen.insert(id);
        }
    }

    if areas_path.is_file() {
        let file = fs::File::open(areas_path)
            .with_context(|| format!("opening {}", areas_path.display()))?;
        for line in BufReader::new(file).lines() {
            let line = line?;
            if line.is_empty() {
                continue;
            }
            let area: Area = serde_json::from_str(&line)
                .with_context(|| format!("reading {}", areas_path.display()))?;
            let Some(id) = area.wikidata.filter(|id| is_wikidata_id(id)) else {
                continue;
            };
            wikipedia_only.insert(id.clone());
            seen.insert(id);
        }
    }

    let mut ids: Vec<String> = seen.into_iter().collect();
    ids.sort();
    Ok(Targets {
        ids,
        wikipedia_only,
    })
}

fn is_wikidata_id(id: &str) -> bool {
    id.strip_prefix('Q')
        .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()))
}

struct EntityInfo {
    description: Option<String>,
    sitelinks: HashMap<String, String>,
}

impl PlaceOverviews {
    fn fetch_all(&self, targets: &Targets) -> anyhow::Result<Map<String, Value>> {
        if targets.ids.is_empty() {
            return Ok(Map::new());
        }

        let mut entities: BTreeMap<String, EntityInfo> = BTreeMap::new();
        for batch in targets.ids.chunks(ENTITY_BATCH) {
            let url = format!(
                "{}/w/api.php?action=wbgetentities&ids={}&props=descriptions|sitelinks&languages=en&sitefilter=enwikivoyage|enwiki&format=json&formatversion=2",
                self.wikidata.trim_end_matches('/'),
                url_encode(&batch.join("|"))
            );
            let bytes = download_small(&url, RESPONSE_BYTES)
                .with_context(|| format!("fetching Wikidata entities from {}", self.wikidata))?;
            let body: Value = serde_json::from_slice(&bytes).context("parsing Wikidata reply")?;
            if let Some(map) = body.get("entities").and_then(Value::as_object) {
                for (id, entity) in map {
                    let description = entity
                        .get("descriptions")
                        .and_then(|d| d.get("en"))
                        .and_then(|en| en.get("value"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned);
                    let mut sitelinks = HashMap::new();
                    if let Some(links) = entity.get("sitelinks").and_then(Value::as_object) {
                        for (site, link) in links {
                            if let Some(title) = link.get("title").and_then(Value::as_str) {
                                sitelinks.insert(site.clone(), title.to_owned());
                            }
                        }
                    }
                    entities.insert(
                        id.clone(),
                        EntityInfo {
                            description,
                            sitelinks,
                        },
                    );
                }
            }
        }

        let mut overviews: BTreeMap<String, Value> = BTreeMap::new();
        let sources = [
            ("enwikivoyage", "Wikivoyage", self.wikivoyage),
            ("enwiki", "Wikipedia", self.wikipedia),
        ];

        for (site, project, host) in sources {
            let base = host.trim_end_matches('/');
            let mut titles: Vec<String> = entities
                .iter()
                .filter(|(id, _)| {
                    !overviews.contains_key(*id)
                        && (project == "Wikipedia" || !targets.wikipedia_only.contains(*id))
                })
                .filter_map(|(_, info)| info.sitelinks.get(site))
                .filter(|title| !title.contains('#') && !title.contains('|'))
                .cloned()
                .collect();
            titles.sort();
            titles.dedup();

            for batch in titles.chunks(TITLE_BATCH) {
                let url = format!(
                    "{base}/w/api.php?action=query&titles={}&prop=extracts|pageprops&exintro=1&explaintext=1&exchars=1200&exlimit=max&ppprop=wikibase_item|disambiguation&format=json&formatversion=2",
                    url_encode(&batch.join("|"))
                );
                let bytes = download_small(&url, RESPONSE_BYTES)
                    .with_context(|| format!("fetching {project} leads from {base}"))?;
                let body: Value = serde_json::from_slice(&bytes)
                    .with_context(|| format!("parsing {project} reply"))?;
                let Some(pages) = body
                    .get("query")
                    .and_then(|q| q.get("pages"))
                    .and_then(Value::as_array)
                else {
                    continue;
                };
                for page in pages {
                    if page.get("ns").and_then(Value::as_i64) != Some(0) {
                        continue;
                    }
                    let Some(pageprops) = page.get("pageprops").and_then(Value::as_object) else {
                        continue;
                    };
                    if pageprops.contains_key("disambiguation") {
                        continue;
                    }
                    let Some(id) = pageprops.get("wikibase_item").and_then(Value::as_str) else {
                        continue;
                    };
                    if !entities.contains_key(id)
                        || overviews.contains_key(id)
                        || (project != "Wikipedia" && targets.wikipedia_only.contains(id))
                    {
                        continue;
                    }
                    let Some(text) = page
                        .get("extract")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    else {
                        continue;
                    };
                    let Some(title) = page.get("title").and_then(Value::as_str) else {
                        continue;
                    };
                    let page_url = format!("{base}/wiki/{}", encode_wiki_title(title));
                    overviews.insert(
                        id.to_owned(),
                        json!({
                            "text": text,
                            "project": project,
                            "url": page_url,
                        }),
                    );
                }
            }
        }

        // Non-area places that still lack an article excerpt fall back to the Wikidata description.
        for (id, info) in &entities {
            if overviews.contains_key(id) || targets.wikipedia_only.contains(id) {
                continue;
            }
            if let Some(description) = &info.description {
                let text = capitalize_first(description);
                let page_url = format!("https://www.wikidata.org/wiki/{id}");
                overviews.insert(
                    id.clone(),
                    json!({
                        "text": text,
                        "project": "Wikidata",
                        "url": page_url,
                    }),
                );
            }
        }

        Ok(overviews.into_iter().collect())
    }
}

fn capitalize_first(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

fn encode_wiki_title(title: &str) -> String {
    url_encode(&title.replace(' ', "_"))
}

fn url_encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push(hex_digit(byte >> 4));
            out.push(hex_digit(byte & 0x0f));
        }
    }
    out
}

fn hex_digit(value: u8) -> char {
    match value {
        0..=9 => (b'0' + value) as char,
        _ => (b'A' + (value - 10)) as char,
    }
}

#[cfg(test)]
mod tests {
    use std::{
        io::{Read as _, Write as _},
        net::{TcpListener, TcpStream},
        thread,
    };

    use super::*;

    fn write_jsonl(path: &Path, lines: &[Value]) {
        let mut content = String::new();
        for value in lines {
            content.push_str(&serde_json::to_string(value).expect("json"));
            content.push('\n');
        }
        fs::write(path, content).expect("write jsonl");
    }

    fn start_mock_server() -> (String, thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
        let addr = listener.local_addr().expect("addr");
        let url = format!("http://{addr}");
        let handle = thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut buf = [0_u8; 4096];
                let Ok(read) = stream.read(&mut buf) else {
                    continue;
                };
                if read == 0 {
                    continue;
                }
                let req = String::from_utf8_lossy(&buf[..read]);
                let target = req
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("/");
                if target == "/__stop" {
                    break;
                }
                let body = if target.starts_with("/wikidata/") {
                    json!({
                        "entities": {
                            "Q1": {
                                "descriptions": { "en": { "value": "capital city description" } },
                                "sitelinks": {
                                    "enwikivoyage": { "title": "CityVoyage" },
                                    "enwiki": { "title": "CityWiki" }
                                }
                            },
                            "Q2": {
                                "descriptions": { "en": { "value": "landmark wikidata desc" } },
                                "sitelinks": {
                                    "enwikivoyage": { "title": "LandmarkVoyage" }
                                }
                            },
                            "Q3": {
                                "descriptions": { "en": { "value": "village without wiki" } },
                                "sitelinks": {
                                    "enwikivoyage": { "title": "VillageVoyage" }
                                }
                            },
                            "Q4": {
                                "descriptions": { "en": { "value": "small cafe desc" } },
                                "sitelinks": {}
                            }
                        }
                    })
                } else if target.starts_with("/wikivoyage/") {
                    json!({
                        "query": {
                            "pages": [
                                {
                                    "ns": 0,
                                    "title": "LandmarkVoyage",
                                    "extract": "A famous landmark.",
                                    "pageprops": { "wikibase_item": "Q2" }
                                },
                                {
                                    "ns": 0,
                                    "title": "CityVoyage",
                                    "extract": "Should not be used for cities.",
                                    "pageprops": { "wikibase_item": "Q1" }
                                }
                            ]
                        }
                    })
                } else {
                    json!({
                        "query": {
                            "pages": [
                                {
                                    "ns": 0,
                                    "title": "CityWiki",
                                    "extract": "City article from Wikipedia.",
                                    "pageprops": { "wikibase_item": "Q1" }
                                }
                            ]
                        }
                    })
                };
                let data = serde_json::to_vec(&body).expect("json");
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    data.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(&data);
            }
        });
        (url, handle)
    }

    #[test]
    fn enforces_wikipedia_only_for_areas_and_fallbacks_for_landmarks() {
        let dir = std::env::temp_dir().join(format!("wayline-overviews-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create dir");

        write_jsonl(
            &dir.join(PLACES_FILE),
            &[
                json!({
                    "id": "node/1",
                    "name": "Example City",
                    "kind": "city",
                    "point": [0.0, 0.0],
                    "wikidata": "Q1",
                    "aliases": [],
                    "tags": { "description": "OSM desc ignored for city" }
                }),
                json!({
                    "id": "node/2",
                    "name": "Grand Tower",
                    "kind": "attraction",
                    "point": [0.1, 0.1],
                    "wikidata": "Q2",
                    "aliases": [],
                    "tags": {}
                }),
                json!({
                    "id": "node/3",
                    "name": "Quiet Village",
                    "kind": "village",
                    "point": [0.2, 0.2],
                    "wikidata": "Q3",
                    "aliases": [],
                    "tags": {}
                }),
                json!({
                    "id": "node/4",
                    "name": "Corner Cafe",
                    "kind": "cafe",
                    "point": [0.3, 0.3],
                    "wikidata": "Q4",
                    "aliases": [],
                    "tags": {}
                }),
                json!({
                    "id": "node/5",
                    "name": "Described Park",
                    "kind": "park",
                    "point": [0.4, 0.4],
                    "wikidata": "Q5",
                    "aliases": [],
                    "tags": { "description": "Has OSM description" }
                }),
            ],
        );
        write_jsonl(&dir.join(AREAS_FILE), &[]);

        let (base, handle) = start_mock_server();
        let stage = PlaceOverviews {
            wikidata: Box::leak(format!("{base}/wikidata").into_boxed_str()),
            wikivoyage: Box::leak(format!("{base}/wikivoyage").into_boxed_str()),
            wikipedia: Box::leak(format!("{base}/wikipedia").into_boxed_str()),
        };
        let context = Context {
            extract: PathBuf::new(),
            work: dir.clone(),
        };
        stage.run(&context).expect("run place-overviews");

        let output: Value =
            serde_json::from_slice(&fs::read(dir.join(PLACE_OVERVIEWS_FILE)).expect("read"))
                .expect("parse");

        // City uses Wikipedia only (ignores Wikivoyage and OSM description).
        assert_eq!(output["Q1"]["project"], "Wikipedia");
        assert_eq!(output["Q1"]["text"], "City article from Wikipedia.");
        // Landmark prefers Wikivoyage.
        assert_eq!(output["Q2"]["project"], "Wikivoyage");
        // Village without Wikipedia article gets none (never Wikivoyage or Wikidata).
        assert!(output.get("Q3").is_none());
        // Cafe without articles falls back to capitalized Wikidata description.
        assert_eq!(output["Q4"]["project"], "Wikidata");
        assert_eq!(output["Q4"]["text"], "Small cafe desc");
        // Park with an OSM description is skipped.
        assert!(output.get("Q5").is_none());

        if let Some(addr) = base.strip_prefix("http://")
            && let Ok(mut stream) = TcpStream::connect(addr)
        {
            let _ = stream
                .write_all(b"GET /__stop HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
        }
        let _ = handle.join();
        let _ = fs::remove_dir_all(&dir);
    }
}
