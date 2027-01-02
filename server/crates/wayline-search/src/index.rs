//! The search index: one tantivy document for each place, administrative area and address.
//!
//! Names are split into words, lower-cased and folded to plain letters, so "Café" matches
//! "cafe" and "München" matches "munchen". Every word of a query has to match a name, a kind
//! or the name of an area the result is in, so "cafe berlin" finds cafés in Berlin. The last
//! word also matches as the start of a word, for results while someone is still typing, and
//! longer words forgive one wrong letter. The score is tantivy's text score, raised by the
//! result's importance and, when the query gives a position, by how close the result is.

use std::{
    fs,
    ops::Bound,
    path::{Path, PathBuf},
};

use anyhow::Context as _;
use serde::{Deserialize, Serialize};
use tantivy::{
    DocAddress, DocId, ReloadPolicy, Score, SegmentReader, TantivyDocument, Term,
    collector::TopDocs,
    query::{
        BooleanQuery, BoostQuery, ConstScoreQuery, FuzzyTermQuery, Occur, Query as TantivyQuery,
        RangeQuery, TermQuery,
    },
    schema::{
        FAST, Field, IndexRecordOption, STORED, STRING, Schema, TextFieldIndexing, TextOptions,
        Value as _,
    },
};

use wayline_model::{Courier, ReviewSnippet};

use crate::{
    abbreviations::also_written,
    near::NearPoint,
    read_only::ReadOnlyDirectory,
    words::{
        analyzer, can_be_misspelt, normalise, one_mistake, other_readings, whole_name,
        without_apostrophes,
    },
};

/// Bumped whenever the index's fields or the way text is split change. The server refuses an
/// index with another version, since its queries would quietly miss.
pub const INDEX_SCHEMA_VERSION: u32 = 1;

/// The file beside tantivy's own that records [`INDEX_SCHEMA_VERSION`].
const VERSION_FILE: &str = "wayline-index.json";

/// The name the word splitter is registered under.
const TOKENIZER: &str = "wayline";

/// Memory for the writer's buffers. Larger means fewer, bigger segments while building.
const WRITER_MEMORY: usize = 200_000_000;

/// What an entry stands for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Record {
    /// A place from the place store: a shop, a park, a station.
    Place,
    /// An administrative area: a country, a state, a city.
    Area,
    /// An address point.
    Address,
}

impl Record {
    /// The name used in the index and the API: `place`, `area` or `address`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Place => "place",
            Self::Area => "area",
            Self::Address => "address",
        }
    }

    fn parse(text: &str) -> Option<Self> {
        match text {
            "place" => Some(Self::Place),
            "area" => Some(Self::Area),
            "address" => Some(Self::Address),
            _ => None,
        }
    }
}

/// How the id of an address starts when OpenStreetMap doesn't have it and the data build worked
/// it out from the numbers beside it. Its place on the street is a good guess.
pub const ESTIMATED_ID: &str = "estimated:";

/// OpenStreetMap's words for a street or a path.
const STREET_KINDS: [&str; 17] = [
    "motorway",
    "trunk",
    "primary",
    "secondary",
    "tertiary",
    "unclassified",
    "residential",
    "living_street",
    "pedestrian",
    "road",
    "service",
    "track",
    "path",
    "footway",
    "cycleway",
    "bridleway",
    "steps",
];

/// Whether a kind is one of OpenStreetMap's words for a street or a path. The index has those as
/// places, each street once.
pub fn is_street(kind: &str) -> bool {
    STREET_KINDS.contains(&kind)
}

/// One thing to find, as the data build hands it to [`IndexWriter::add`].
#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    /// The id the place store and the API use, such as `osm:node:1`.
    pub id: String,
    /// What it is.
    pub record: Record,
    /// The name shown in results.
    pub name: String,
    /// Other names it's found by: other languages, old and short names.
    pub other_names: Vec<String>,
    /// Its kind, such as `cafe`, `city` or `house`, if it has one.
    pub kind: Option<String>,
    /// Where it is, as longitude and latitude.
    pub point: [f64; 2],
    /// The names of the areas it's in, smallest first, shown under the name in results.
    pub areas: Vec<String>,
    /// More words it's found by that aren't names: a street or a postcode.
    pub other_words: Vec<String>,
    /// The couriers and posts it handles parcels or letters for. They find it as
    /// `other_words` do, and a result carries them, since its name doesn't.
    pub couriers: Vec<Courier>,
    /// Positive or unrated review texts, ordered best-first (highest rating then newest).
    /// Searched with a lower weight than name, kind and area.
    pub reviews: Vec<String>,
    /// From 0 to 1: how much to favour it over others that match as well.
    pub importance: f64,
}

/// A search.
#[derive(Debug, Clone, PartialEq)]
pub struct Query {
    /// What the person typed.
    pub text: String,
    /// A position to favour results near, such as the middle of the map.
    pub near: Option<[f64; 2]>,
    /// The most results to return.
    pub limit: usize,
    /// Whether the last word may be the start of a longer word, as while typing.
    pub prefix: bool,
    /// Only entries of these kinds, such as `cafe` and `coffee_shop`. Empty means any kind.
    /// With kinds and no words, every entry of those kinds matches, ranked by importance and
    /// distance alone: "coffee near me".
    pub kinds: Vec<String>,
}

/// One result.
#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    /// The id in the place store.
    pub id: String,
    /// What it is.
    pub record: Record,
    /// The name to show.
    pub name: String,
    /// Its kind, if it has one.
    pub kind: Option<String>,
    /// Where it is.
    pub point: [f64; 2],
    /// The areas it's in, smallest first.
    pub areas: Vec<String>,
    /// The couriers and posts it handles parcels or letters for.
    pub couriers: Vec<Courier>,
    /// A short quote from a matching review when query words weren't all in the place's own text.
    pub review_snippet: Option<ReviewSnippet>,
    /// How well it matched. Only the order means anything.
    pub score: f32,
}

#[derive(Debug, Clone, Copy)]
struct Fields {
    id: Field,
    record: Field,
    name: Field,
    names: Field,
    kind: Field,
    kind_words: Field,
    areas: Field,
    area_words: Field,
    /// Missing from an index built before it, which still opens.
    couriers: Option<Field>,
    /// Missing from an index built before review search, which still opens.
    review_words: Option<Field>,
    /// Stored review texts for snippet extraction; missing from older indexes.
    reviews: Option<Field>,
    lon: Field,
    lat: Field,
    importance: Field,
}

impl Fields {
    fn schema() -> (Schema, Self) {
        let mut builder = Schema::builder();
        let words = TextOptions::default().set_indexing_options(
            TextFieldIndexing::default()
                .set_tokenizer(TOKENIZER)
                .set_index_option(IndexRecordOption::WithFreqsAndPositions),
        );
        let fields = Self {
            id: builder.add_text_field("id", STRING | STORED),
            record: builder.add_text_field("record", STRING | STORED),
            name: builder.add_text_field("name", STORED),
            // Kept as written too, to see whether what was typed is a whole name. An index from
            // before has only the first name to compare.
            names: builder.add_text_field("names", words.clone().set_stored()),
            kind: builder.add_text_field("kind", STRING | STORED),
            kind_words: builder.add_text_field("kind_words", words.clone()),
            areas: builder.add_text_field("areas", STORED),
            area_words: builder.add_text_field("area_words", words.clone()),
            couriers: Some(builder.add_text_field("couriers", STORED)),
            review_words: Some(builder.add_text_field("review_words", words)),
            reviews: Some(builder.add_text_field("reviews", STORED)),
            lon: builder.add_f64_field("lon", FAST | STORED),
            lat: builder.add_f64_field("lat", FAST | STORED),
            importance: builder.add_f64_field("importance", FAST),
        };
        (builder.build(), fields)
    }

    fn from_schema(schema: &Schema) -> anyhow::Result<Self> {
        let field = |name: &str| {
            schema
                .get_field(name)
                .with_context(|| format!("the search index has no {name} field"))
        };
        Ok(Self {
            id: field("id")?,
            record: field("record")?,
            name: field("name")?,
            names: field("names")?,
            kind: field("kind")?,
            kind_words: field("kind_words")?,
            areas: field("areas")?,
            area_words: field("area_words")?,
            couriers: schema.get_field("couriers").ok(),
            review_words: schema.get_field("review_words").ok(),
            reviews: schema.get_field("reviews").ok(),
            lon: field("lon")?,
            lat: field("lat")?,
            importance: field("importance")?,
        })
    }
}

/// Adds `text` to a field searched by its words, and once more without any apostrophes.
fn add_words(document: &mut TantivyDocument, field: Field, text: &str) {
    document.add_text(field, text);
    if let Some(joined) = without_apostrophes(text) {
        document.add_text(field, joined);
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct VersionRecord {
    schema: u32,
}

/// Writes a new index into an empty folder.
#[allow(missing_debug_implementations)]
pub struct IndexWriter {
    folder: PathBuf,
    writer: tantivy::IndexWriter,
    fields: Fields,
    count: u64,
}

impl IndexWriter {
    /// Starts an index in `folder`, which must be empty or not exist yet.
    pub fn create(folder: &Path) -> anyhow::Result<Self> {
        fs::create_dir_all(folder).with_context(|| format!("creating {}", folder.display()))?;
        let (schema, fields) = Fields::schema();
        let index = tantivy::Index::create_in_dir(folder, schema)
            .with_context(|| format!("starting a search index in {}", folder.display()))?;
        index.tokenizers().register(TOKENIZER, analyzer());
        let writer = index.writer(WRITER_MEMORY)?;
        Ok(Self {
            folder: folder.to_owned(),
            writer,
            fields,
            count: 0,
        })
    }

    /// Adds one entry.
    pub fn add(&mut self, entry: &Entry) -> anyhow::Result<()> {
        let fields = self.fields;
        let mut document = TantivyDocument::default();
        document.add_text(fields.id, &entry.id);
        document.add_text(fields.record, entry.record.as_str());
        document.add_text(fields.name, &entry.name);
        for name in std::iter::once(&entry.name).chain(&entry.other_names) {
            add_words(&mut document, fields.names, name);
        }
        if let Some(kind) = &entry.kind {
            document.add_text(fields.kind, kind);
        }
        // `fast_food` is found by "fast food". Nobody calls a street by the map's word for its
        // class, and "primary school" isn't a primary road.
        if let Some(kind) = entry.kind.as_deref().filter(|kind| !is_street(kind)) {
            document.add_text(fields.kind_words, kind.replace('_', " "));
        }
        for area in &entry.areas {
            document.add_text(fields.areas, area);
            add_words(&mut document, fields.area_words, area);
        }
        for word in &entry.other_words {
            document.add_text(fields.area_words, word);
        }
        for courier in &entry.couriers {
            document.add_text(fields.area_words, &courier.name);
            if let Some(field) = fields.couriers {
                document.add_text(field, serde_json::to_string(courier)?);
            }
        }
        for review in entry.reviews.iter().take(MAX_REVIEWS) {
            let trimmed = review.trim();
            if trimmed.is_empty() {
                continue;
            }
            let capped = cap_chars(trimmed, MAX_REVIEW_CHARS);
            if let Some(field) = fields.review_words {
                add_words(&mut document, field, capped);
            }
            if let Some(field) = fields.reviews {
                document.add_text(field, capped);
            }
        }
        document.add_f64(fields.lon, entry.point[0]);
        document.add_f64(fields.lat, entry.point[1]);
        document.add_f64(fields.importance, entry.importance.clamp(0.0, 1.0));
        self.writer.add_document(document)?;
        self.count += 1;
        Ok(())
    }

    /// Writes everything to disk, merges what can be merged, and records the schema version.
    /// Returns how many entries the index holds.
    pub fn finish(mut self) -> anyhow::Result<u64> {
        self.writer.commit()?;
        self.writer.wait_merging_threads()?;
        fs::write(
            self.folder.join(VERSION_FILE),
            serde_json::to_vec(&VersionRecord {
                schema: INDEX_SCHEMA_VERSION,
            })?,
        )?;
        ensure_readable(&self.folder)?;
        Ok(self.count)
    }
}

/// Makes the finished index readable by a server running as another user (tantivy writes some
/// metadata files with mode `0600`).
#[cfg(unix)]
fn ensure_readable(path: &Path) -> anyhow::Result<()> {
    use std::os::unix::fs::PermissionsExt as _;

    let metadata = fs::metadata(path).with_context(|| format!("reading {}", path.display()))?;
    let mut permissions = metadata.permissions();
    let mode = permissions.mode();
    if metadata.is_dir() {
        let wanted = mode | 0o555;
        if mode != wanted {
            permissions.set_mode(wanted);
            fs::set_permissions(path, permissions)
                .with_context(|| format!("setting permissions on {}", path.display()))?;
        }
        for entry in fs::read_dir(path).with_context(|| format!("reading {}", path.display()))? {
            let entry = entry?;
            ensure_readable(&entry.path())?;
        }
    } else {
        let wanted = mode | 0o444;
        if mode != wanted {
            permissions.set_mode(wanted);
            fs::set_permissions(path, permissions)
                .with_context(|| format!("setting permissions on {}", path.display()))?;
        }
    }
    Ok(())
}

#[cfg(not(unix))]
fn ensure_readable(_path: &Path) -> anyhow::Result<()> {
    Ok(())
}

/// An index opened for searching. Cheap to share between requests.
#[allow(missing_debug_implementations)]
pub struct SearchIndex {
    index: tantivy::Index,
    reader: tantivy::IndexReader,
    fields: Fields,
}

impl SearchIndex {
    /// Opens the index in `folder` for reading, refusing one written with another schema
    /// version. Nothing is written to the folder, so it may be read-only.
    pub fn open(folder: &Path) -> anyhow::Result<Self> {
        let version_path = folder.join(VERSION_FILE);
        anyhow::ensure!(
            version_path.exists(),
            "there's no search index in {}; `wayline data sync` builds it",
            folder.display()
        );
        let version: VersionRecord = serde_json::from_slice(
            &fs::read(&version_path)
                .with_context(|| format!("reading {}", version_path.display()))?,
        )
        .with_context(|| format!("reading {}", version_path.display()))?;
        anyhow::ensure!(
            version.schema == INDEX_SCHEMA_VERSION,
            "the search index in {} has schema version {}, and this server reads version {}; \
             build the index again",
            folder.display(),
            version.schema,
            INDEX_SCHEMA_VERSION
        );
        let directory = ReadOnlyDirectory::open(folder)
            .with_context(|| format!("opening the search index in {}", folder.display()))?;
        let index = tantivy::Index::open(directory)
            .with_context(|| format!("opening the search index in {}", folder.display()))?;
        index.tokenizers().register(TOKENIZER, analyzer());
        let fields = Fields::from_schema(&index.schema())?;
        // The index never changes while it is served, so it is read once.
        let reader = index
            .reader_builder()
            .reload_policy(ReloadPolicy::Manual)
            .try_into()?;
        Ok(Self {
            index,
            reader,
            fields,
        })
    }

    /// How many entries the index holds.
    pub fn len(&self) -> u64 {
        self.reader.searcher().num_docs()
    }

    /// Whether the index holds nothing.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// The best matches for a query, best first.
    pub fn search(&self, query: &Query) -> anyhow::Result<Vec<Hit>> {
        let typed = normalise(&query.text);
        if (typed.is_empty() && query.kinds.is_empty()) || query.limit == 0 {
            return Ok(Vec::new());
        }
        let kinds = (!query.kinds.is_empty()).then(|| {
            let any: Vec<(Occur, Box<dyn TantivyQuery>)> = query
                .kinds
                .iter()
                .map(|kind| {
                    (
                        Occur::Should,
                        Box::new(TermQuery::new(
                            Term::from_field_text(self.fields.kind, kind),
                            IndexRecordOption::Basic,
                        )) as Box<dyn TantivyQuery>,
                    )
                })
                .collect();
            // Every entry of a wanted kind counts the same; importance and distance rank them.
            Box::new(ConstScoreQuery::new(Box::new(BooleanQuery::new(any)), 1.0))
                as Box<dyn TantivyQuery>
        });
        // "joe's" is looked for as the two words the name splits into, and as "joes".
        let others = other_readings(&query.text);
        let words_query = || -> Box<dyn TantivyQuery> {
            let split = Box::new(self.text_query(&typed, query.prefix)) as Box<dyn TantivyQuery>;
            if others.is_empty() {
                return split;
            }
            let mut any = vec![(Occur::Should, split)];
            any.extend(others.iter().map(|words| {
                let query = self.text_query(words, query.prefix);
                (Occur::Should, Box::new(query) as Box<dyn TantivyQuery>)
            }));
            Box::new(BooleanQuery::new(any))
        };
        let text_query: Box<dyn TantivyQuery> = match (typed.is_empty(), kinds) {
            (true, Some(kinds)) => kinds,
            (false, Some(kinds)) => Box::new(BooleanQuery::new(vec![
                (Occur::Must, words_query()),
                (Occur::Must, kinds),
            ])),
            (_, None) => words_query(),
        };
        let near = query.near.map(NearPoint::new);
        let searcher = self.reader.searcher();
        let mut found = self.matches(
            &searcher,
            text_query.as_ref(),
            &typed,
            query.prefix,
            near,
            Order::Score,
            query.limit + SPARE,
        )?;
        let streets = if query.kinds.is_empty() {
            self.streets_called(&searcher, words_query(), &typed, query)?
        } else {
            Vec::new()
        };
        let ids: Vec<String> = streets.iter().map(|street| street.hit.id.clone()).collect();
        for street in streets {
            if found.iter().all(|other| other.hit.id != street.hit.id) {
                found.push(street);
            }
        }
        even_out_whole_names(&mut found);
        streets_first(&mut found, &ids);
        Ok(found
            .into_iter()
            .take(query.limit)
            .map(|found| found.hit)
            .collect())
    }

    /// The entries a query matches, the first `limit` in the order asked for.
    #[expect(
        clippy::too_many_arguments,
        reason = "one caller's query, passed through"
    )]
    fn matches(
        &self,
        searcher: &tantivy::Searcher,
        query: &dyn TantivyQuery,
        typed: &[String],
        prefix: bool,
        near: Option<NearPoint>,
        order: Order,
        limit: usize,
    ) -> anyhow::Result<Vec<Found>> {
        let collector = TopDocs::with_limit(limit).tweak_score(move |segment: &SegmentReader| {
            let columns = segment.fast_fields();
            let importance = columns
                .f64("importance")
                .map(|column| column.first_or_default_col(0.0));
            let lon = columns
                .f64("lon")
                .map(|column| column.first_or_default_col(0.0));
            let lat = columns
                .f64("lat")
                .map(|column| column.first_or_default_col(0.0));
            move |doc: DocId, words: Score| {
                let importance = importance.as_ref().map_or(0.0, |c| c.get_val(doc));
                let mut score = f64::from(words) * (1.0 + importance);
                let mut away = None;
                if let (Some(near), Ok(lon), Ok(lat)) = (near, lon.as_ref(), lat.as_ref()) {
                    let point = [lon.get_val(doc), lat.get_val(doc)];
                    score *= near.closeness(point);
                    away = Some(near.haversine_a(point));
                }
                let key = match (order, away) {
                    (Order::Nearest, Some(away)) => -away,
                    _ => score,
                };
                (key, score as f32, words)
            }
        });
        let found: Vec<((f64, Score, Score), DocAddress)> = searcher.search(query, &collector)?;
        found
            .into_iter()
            .map(|((_, score, words), address)| {
                let document: TantivyDocument = searcher.doc(address)?;
                let mut hit = self.hit(&document, score)?;
                if !typed.is_empty() {
                    hit.review_snippet = self.review_snippet(&document, &hit, typed, prefix);
                }
                let mistakes = document
                    .get_all(self.fields.names)
                    .filter_map(|name| name.as_str())
                    .chain([hit.name.as_str()])
                    .filter_map(|name| whole_name(typed, prefix, &normalise(name)))
                    .min();
                Ok(Found {
                    hit,
                    words,
                    mistakes,
                })
            })
            .collect()
    }

    /// The streets with a name that is the whole of what was typed, nearest first, or the
    /// best first without a position. They are looked for on their own: among everything else
    /// that has the words, a street can score too low to be compared at all, since the shops
    /// and addresses named after it are often nearer than its one point, in its middle.
    fn streets_called(
        &self,
        searcher: &tantivy::Searcher,
        words: Box<dyn TantivyQuery>,
        typed: &[String],
        query: &Query,
    ) -> anyhow::Result<Vec<Found>> {
        if typed.is_empty() {
            return Ok(Vec::new());
        }
        // One word that may be unfinished is the start of too many names to be a whole one.
        let prefix = query.prefix && typed.len() > 1;
        let in_name = |word: &String, last: bool| {
            let mut any = vec![word.clone()];
            any.extend(also_written(word));
            let mut any: Vec<(Occur, Box<dyn TantivyQuery>)> = any
                .into_iter()
                .map(|word| {
                    let term = Term::from_field_text(self.fields.names, &word);
                    let term = TermQuery::new(term, IndexRecordOption::Basic);
                    (Occur::Should, Box::new(term) as Box<dyn TantivyQuery>)
                })
                .collect();
            let term = Term::from_field_text(self.fields.names, word);
            if last && prefix {
                let start = FuzzyTermQuery::new_prefix(term.clone(), 0, true);
                any.push((Occur::Should, Box::new(start)));
            }
            if can_be_misspelt(word) {
                let near = FuzzyTermQuery::new(term, 1, true);
                any.push((Occur::Should, Box::new(near)));
            }
            Box::new(BooleanQuery::new(any)) as Box<dyn TantivyQuery>
        };
        let mut filter: Vec<(Occur, Box<dyn TantivyQuery>)> = typed
            .iter()
            .enumerate()
            .map(|(at, word)| (Occur::Must, in_name(word, at + 1 == typed.len())))
            .collect();
        let kinds: Vec<(Occur, Box<dyn TantivyQuery>)> = STREET_KINDS
            .iter()
            .map(|kind| {
                let term = Term::from_field_text(self.fields.kind, kind);
                let term = TermQuery::new(term, IndexRecordOption::Basic);
                (Occur::Should, Box::new(term) as Box<dyn TantivyQuery>)
            })
            .collect();
        filter.push((Occur::Must, Box::new(BooleanQuery::new(kinds))));
        // The filter adds nothing to the score, so these compare with everything else found.
        let filter = ConstScoreQuery::new(Box::new(BooleanQuery::new(filter)), 0.0);
        let streets =
            BooleanQuery::new(vec![(Occur::Must, words), (Occur::Must, Box::new(filter))]);
        let mut found = self.matches(
            searcher,
            &streets,
            typed,
            prefix,
            query.near.map(NearPoint::new),
            Order::Nearest,
            STREETS_COMPARED,
        )?;
        let fewest = found.iter().filter_map(|found| found.mistakes).min();
        found.retain(|found| found.mistakes.is_some() && found.mistakes == fewest);
        found.truncate(MOST_STREETS);
        Ok(found)
    }

    /// The entries of the given kinds within `within_m` metres of a point, nearest first, each
    /// with its distance in metres.
    pub fn nearest(
        &self,
        point: [f64; 2],
        within_m: f64,
        records: &[Record],
        limit: usize,
    ) -> anyhow::Result<Vec<(Hit, f64)>> {
        if records.is_empty() || limit == 0 || within_m.is_nan() || within_m <= 0.0 {
            return Ok(Vec::new());
        }
        let [lon, lat] = point;
        // A box around the point, a little larger than the circle, then exact distances.
        let lat_span = within_m / METRES_PER_DEGREE;
        let lon_span = lat_span / lat.to_radians().cos().max(0.01);
        let range = |field: Field, middle: f64, span: f64| -> Box<dyn TantivyQuery> {
            Box::new(RangeQuery::new(
                Bound::Included(Term::from_field_f64(field, middle - span)),
                Bound::Included(Term::from_field_f64(field, middle + span)),
            ))
        };
        let kinds: Vec<(Occur, Box<dyn TantivyQuery>)> = records
            .iter()
            .map(|record| {
                (
                    Occur::Should,
                    Box::new(TermQuery::new(
                        Term::from_field_text(self.fields.record, record.as_str()),
                        IndexRecordOption::Basic,
                    )) as Box<dyn TantivyQuery>,
                )
            })
            .collect();
        let query = BooleanQuery::new(vec![
            (Occur::Must, range(self.fields.lat, lat, lat_span)),
            (Occur::Must, range(self.fields.lon, lon, lon_span)),
            (Occur::Must, Box::new(BooleanQuery::new(kinds))),
        ]);
        let origin = NearPoint::new(point);
        let collector = TopDocs::with_limit(limit).tweak_score(move |segment: &SegmentReader| {
            let columns = segment.fast_fields();
            let lons = columns
                .f64("lon")
                .map(|column| column.first_or_default_col(0.0));
            let lats = columns
                .f64("lat")
                .map(|column| column.first_or_default_col(0.0));
            move |doc: DocId, _score: Score| match (lons.as_ref(), lats.as_ref()) {
                // Nearest first: haversine_a grows strictly with great-circle distance, so
                // negating it ranks identically without sqrt() or asin() per candidate.
                (Ok(lons), Ok(lats)) => -origin.haversine_a([lons.get_val(doc), lats.get_val(doc)]),
                _ => f64::NEG_INFINITY,
            }
        });
        let searcher = self.reader.searcher();
        let found: Vec<(f64, DocAddress)> = searcher.search(&query, &collector)?;
        let mut nearest = Vec::with_capacity(found.len());
        for (_, address) in found {
            let document: TantivyDocument = searcher.doc(address)?;
            let hit = self.hit(&document, 0.0)?;
            let metres = origin.kilometres(hit.point) * 1000.0;
            if metres <= within_m {
                nearest.push((hit, metres));
            }
        }
        Ok(nearest)
    }

    /// Every word must match a name, a kind, an area or a review. A short form such as "rd" also
    /// matches the word written out, the last word may also be the start of a word, and longer
    /// words may have one letter wrong.
    fn text_query(&self, words: &[String], prefix: bool) -> BooleanQuery {
        let fields = self.fields;
        let mut weighted = vec![
            (fields.names, 3.0),
            (fields.kind_words, 1.5),
            (fields.area_words, 1.0),
        ];
        if let Some(review_words) = fields.review_words {
            weighted.push((review_words, 0.4));
        }
        let mut all = Vec::with_capacity(words.len());
        for (position, word) in words.iter().enumerate() {
            let last = position + 1 == words.len();
            let mut any: Vec<(Occur, Box<dyn TantivyQuery>)> =
                Vec::with_capacity(weighted.len() * 3);
            for &(field, weight) in &weighted {
                let term = Term::from_field_text(field, word);
                any.push((
                    Occur::Should,
                    Box::new(BoostQuery::new(
                        Box::new(TermQuery::new(term.clone(), IndexRecordOption::WithFreqs)),
                        weight,
                    )),
                ));
                for long in also_written(word) {
                    let term = Term::from_field_text(field, &long);
                    any.push((
                        Occur::Should,
                        Box::new(BoostQuery::new(
                            Box::new(TermQuery::new(term, IndexRecordOption::WithFreqs)),
                            weight,
                        )),
                    ));
                }
                if last && prefix {
                    any.push((
                        Occur::Should,
                        Box::new(BoostQuery::new(
                            Box::new(FuzzyTermQuery::new_prefix(term.clone(), 0, true)),
                            weight * 0.5,
                        )),
                    ));
                }
                if can_be_misspelt(word) {
                    any.push((
                        Occur::Should,
                        Box::new(BoostQuery::new(
                            Box::new(FuzzyTermQuery::new(term, 1, true)),
                            weight * 0.3,
                        )),
                    ));
                }
            }
            all.push((
                Occur::Must,
                Box::new(BooleanQuery::new(any)) as Box<dyn TantivyQuery>,
            ));
        }
        BooleanQuery::new(all)
    }

    fn review_snippet(
        &self,
        document: &TantivyDocument,
        hit: &Hit,
        typed: &[String],
        prefix: bool,
    ) -> Option<ReviewSnippet> {
        let reviews_field = self.fields.reviews?;
        let reviews: Vec<&str> = document
            .get_all(reviews_field)
            .filter_map(|value| value.as_str())
            .collect();
        if reviews.is_empty() {
            return None;
        }
        // Collect normalized words from the place's own non-review text.
        let mut own_words: Vec<String> = Vec::new();
        own_words.extend(normalise(&hit.name));
        for name in document
            .get_all(self.fields.names)
            .filter_map(|value| value.as_str())
        {
            own_words.extend(normalise(name));
        }
        if let Some(kind) = hit.kind.as_deref().filter(|kind| !is_street(kind)) {
            own_words.extend(normalise(&kind.replace('_', " ")));
        }
        for area in &hit.areas {
            own_words.extend(normalise(area));
        }
        for courier in &hit.couriers {
            own_words.extend(normalise(&courier.name));
        }

        let last_index = typed.len().saturating_sub(1);
        let review_only: Vec<(usize, &str)> = typed
            .iter()
            .enumerate()
            .filter(|(index, word)| {
                let allow_prefix = prefix && *index == last_index;
                !own_words
                    .iter()
                    .any(|token| token_matches(token, word, allow_prefix))
            })
            .map(|(index, word)| (index, word.as_str()))
            .collect();

        if review_only.is_empty() {
            return None;
        }

        let mut mentions = 0_u32;
        let mut best: Option<(usize, &str)> = None;
        for review in reviews {
            let tokens = normalise(review);
            let matched_count = review_only
                .iter()
                .filter(|&&(index, word)| {
                    let allow_prefix = prefix && index == last_index;
                    tokens
                        .iter()
                        .any(|token| token_matches(token, word, allow_prefix))
                })
                .count();
            if matched_count == 0 {
                continue;
            }
            mentions += 1;
            if best.is_none_or(|(best_count, _)| matched_count > best_count) {
                best = Some((matched_count, review));
            }
        }
        let (_, chosen) = best?;
        let text = excerpt_around(chosen, &review_only, last_index, prefix, SNIPPET_CHARS);
        Some(ReviewSnippet { text, mentions })
    }

    fn hit(&self, document: &TantivyDocument, score: Score) -> anyhow::Result<Hit> {
        let fields = self.fields;
        let text = |field: Field| {
            document
                .get_first(field)
                .and_then(|value| value.as_str())
                .map(str::to_owned)
        };
        let number = |field: Field| {
            document
                .get_first(field)
                .and_then(|value| value.as_f64())
                .unwrap_or_default()
        };
        let record = text(fields.record)
            .as_deref()
            .and_then(Record::parse)
            .context("a search entry with no record type")?;
        Ok(Hit {
            id: text(fields.id).context("a search entry with no id")?,
            record,
            name: text(fields.name).unwrap_or_default(),
            kind: text(fields.kind),
            point: [number(fields.lon), number(fields.lat)],
            areas: document
                .get_all(fields.areas)
                .filter_map(|value| value.as_str().map(str::to_owned))
                .collect(),
            couriers: fields.couriers.map_or_else(Vec::new, |field| {
                document
                    .get_all(field)
                    .filter_map(|value| serde_json::from_str(value.as_str()?).ok())
                    .collect()
            }),
            review_snippet: None,
            score,
        })
    }

    /// The tantivy index, for tools that inspect it.
    pub fn tantivy(&self) -> &tantivy::Index {
        &self.index
    }
}

/// The most reviews indexed and stored for a single place.
const MAX_REVIEWS: usize = 20;

/// Maximum length in characters of each stored review text.
const MAX_REVIEW_CHARS: usize = 500;

/// Target maximum length in characters of a returned review snippet.
const SNIPPET_CHARS: usize = 120;

/// Truncates `text` to at most `max_chars` Unicode scalar values on a char boundary.
fn cap_chars(text: &str, max_chars: usize) -> &str {
    match text.char_indices().nth(max_chars) {
        Some((byte_index, _)) => &text[..byte_index],
        None => text,
    }
}

fn token_matches(token: &str, query_word: &str, allow_prefix: bool) -> bool {
    if token == query_word {
        return true;
    }
    if allow_prefix && token.starts_with(query_word) {
        return true;
    }
    if can_be_misspelt(query_word) && one_mistake(query_word, token) {
        return true;
    }
    also_written(query_word)
        .iter()
        .any(|long| token == long.as_str())
}

/// Extracts a concise excerpt around the first matched word in `review`, trimmed cleanly to word
/// boundaries with `…` when shortened.
fn excerpt_around(
    review: &str,
    query_words: &[(usize, &str)],
    last_index: usize,
    prefix: bool,
    max_chars: usize,
) -> String {
    let flat: String = review.split_whitespace().collect::<Vec<_>>().join(" ");
    let total_chars = flat.chars().count();
    if total_chars <= max_chars {
        return flat;
    }
    // Find the character index of the first word matching any query term.
    let mut char_pos = 0_usize;
    let mut match_char = 0_usize;
    for part in flat.split(' ') {
        let matched = normalise(part).iter().any(|token| {
            query_words.iter().any(|&(index, word)| {
                let allow_prefix = prefix && index == last_index;
                token_matches(token, word, allow_prefix)
            })
        });
        if matched {
            match_char = char_pos;
            break;
        }
        char_pos += part.chars().count() + 1;
    }
    let chars: Vec<char> = flat.chars().collect();
    let half = max_chars / 2;
    let mut start = match_char.saturating_sub(half);
    if start + max_chars > total_chars {
        start = total_chars.saturating_sub(max_chars);
    }
    let mut end = (start + max_chars).min(total_chars);
    // Trim cleanly to word boundaries.
    if start > 0 {
        while start < match_char && !chars[start].is_whitespace() {
            start += 1;
        }
        while start < end && chars[start].is_whitespace() {
            start += 1;
        }
    }
    if end < total_chars {
        while end > start && !chars[end - 1].is_whitespace() {
            end -= 1;
        }
        while end > start && chars[end - 1].is_whitespace() {
            end -= 1;
        }
    }
    let slice: String = chars[start..end].iter().collect();
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.push_str(slice.trim());
    if end < total_chars {
        out.push('…');
    }
    out
}

/// How many more results than asked for are compared by their whole names.
const SPARE: usize = 20;

/// How many streets with every word typed in their names are read to find those called just
/// that, such as "Main Street" among the "Old Main Street"s.
const STREETS_COMPARED: usize = 100;

/// The most streets called what was typed that are moved to the top.
const MOST_STREETS: usize = 3;

/// The kinds of the stops and car parks named after the street they are on.
const NAMED_AFTER_STREETS: [&str; 5] = ["bus_stop", "platform", "stop", "stop_position", "parking"];

/// Which of the matching entries are wanted first.
#[derive(Debug, Clone, Copy)]
enum Order {
    Score,
    /// By distance from the query's position, and by score without one.
    Nearest,
}

/// A result while the results are put in order.
struct Found {
    hit: Hit,
    /// How well its words matched, before importance and distance.
    words: Score,
    /// How many words are misspelt, where what was typed is the whole of one of its names.
    mistakes: Option<usize>,
}

/// Makes the words of every result with a name that is exactly what was typed count as much as
/// the best of all, so that importance and distance decide between them. The text score alone would put a
/// street below a shop named after it that is written the way it was typed, and a well-known place last, since it counts every other name a place has as more words that
/// weren't typed. Only the names with the fewest mistakes count, so that a name spelt right
/// isn't passed by a better-known one that differs by a letter.
fn even_out_whole_names(found: &mut [Found]) {
    let Some(fewest) = found.iter().filter_map(|found| found.mistakes).min() else {
        return;
    };
    let whole = |found: &Found| found.mistakes == Some(fewest);
    let best = found.iter().map(|found| found.words).fold(0.0, f32::max);
    for Found { hit, words, .. } in found.iter_mut().filter(|found| whole(found)) {
        if *words > 0.0 {
            hit.score *= best / *words;
        }
    }
    // Stable, so equal scores keep the order the index gave them.
    found.sort_by(|a, b| b.hit.score.total_cmp(&a.hit.score));
}

/// Moves the streets in `ids`, in that order, ahead of everything that only has the words in a
/// longer name, such as the shops and addresses named after them, and ahead of the stops. An
/// area or another place called exactly what was typed stays ahead where it scores higher.
/// Nothing moves when a name is spelt closer to what was typed than the streets'.
fn streets_first(found: &mut Vec<Found>, ids: &[String]) {
    let fewest = found.iter().filter_map(|found| found.mistakes).min();
    let mut streets = Vec::with_capacity(ids.len());
    for id in ids {
        if let Some(at) = found
            .iter()
            .position(|found| found.hit.id == *id && found.mistakes == fewest)
        {
            streets.push(found.remove(at));
        }
    }
    if streets.is_empty() {
        return;
    }
    let best = streets.iter().map(|s| s.hit.score).fold(0.0, f32::max);
    let stays_ahead = |found: &Found| {
        let kind = found.hit.kind.as_deref().unwrap_or_default();
        found.mistakes == fewest
            && !is_street(kind)
            && !NAMED_AFTER_STREETS.contains(&kind)
            && found.hit.score > best
    };
    let (mut order, rest): (Vec<_>, Vec<_>) =
        std::mem::take(found).into_iter().partition(stays_ahead);
    order.extend(streets);
    order.extend(rest);
    *found = order;
}

/// Metres in a degree of latitude, near enough everywhere.
const METRES_PER_DEGREE: f64 = 111_320.0;
