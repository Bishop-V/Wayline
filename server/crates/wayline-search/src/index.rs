//! The search index: one tantivy document for each place, administrative area and address.
//!
//! Names are split into words, lower-cased and folded to plain letters, so "Café" matches
//! "cafe" and "München" matches "munchen". Every word of a query has to match a name, a kind
//! or the name of an area the result is in, so "cafe berlin" finds cafés in Berlin. The last
//! word also matches as the start of a word, for results while someone is still typing, and
//! longer words forgive one wrong letter. The score is tantivy's text score, raised by the
//! result's importance and, when the query gives a position, by how close the result is.

use std::{
    cell::RefCell,
    fs,
    ops::Bound,
    path::{Path, PathBuf},
};

use crate::abbreviations::{also_written, same_word};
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
    tokenizer::{AsciiFoldingFilter, LowerCaser, RemoveLongFilter, SimpleTokenizer, TextAnalyzer},
};

use wayline_model::Courier;

use crate::read_only::ReadOnlyDirectory;

/// Bumped whenever the index's fields or the way text is split change. The server refuses an
/// index with another version, since its queries would quietly miss.
pub const INDEX_SCHEMA_VERSION: u32 = 1;

/// The file beside tantivy's own that records [`INDEX_SCHEMA_VERSION`].
const VERSION_FILE: &str = "wayline-index.json";

/// The name the word splitter is registered under.
const TOKENIZER: &str = "wayline";

/// Words longer than this are dropped, so a stray long string can't bloat the index.
const LONGEST_WORD: usize = 40;

/// Words at least this long match with one letter wrong, added, missing or swapped, unless
/// they are all digits: a postcode or house number one digit off is another place.
const FUZZY_FROM: usize = 5;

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
            area_words: builder.add_text_field("area_words", words),
            couriers: Some(builder.add_text_field("couriers", STORED)),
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
            lon: field("lon")?,
            lat: field("lat")?,
            importance: field("importance")?,
        })
    }
}

/// How text is split into words, for names in the index and for queries alike.
fn analyzer() -> TextAnalyzer {
    TextAnalyzer::builder(SimpleTokenizer::default())
        .filter(RemoveLongFilter::limit(LONGEST_WORD))
        .filter(LowerCaser)
        .filter(AsciiFoldingFilter)
        .build()
}

/// Adds `text` to a field searched by its words, and once more without any apostrophes.
fn add_words(document: &mut TantivyDocument, field: Field, text: &str) {
    document.add_text(field, text);
    if let Some(joined) = without_apostrophes(text) {
        document.add_text(field, joined);
    }
}

/// `text` with its apostrophes closed up, so that "Joe's" is also the word "joes". `None` when
/// it has none.
pub(crate) fn without_apostrophes(text: &str) -> Option<String> {
    const APOSTROPHES: [char; 4] = ['\'', '\u{2019}', '\u{2018}', '\u{2bc}'];
    text.contains(APOSTROPHES)
        .then(|| text.replace(APOSTROPHES, ""))
}

/// The other ways to split typed text into words: with its apostrophes closed up, and with a
/// postcode's halves apart or together, so that "t2p1j9" also looks for "T2P 1J9".
pub(crate) fn other_readings(text: &str) -> Vec<Vec<String>> {
    let mut readings: Vec<Vec<String>> = without_apostrophes(text)
        .map(|joined| normalise(&joined))
        .into_iter()
        .collect();
    let typed = normalise(text);
    readings.extend(split_postcode(&typed));
    readings.extend(joined_postcode(&typed));
    readings
}

/// The words with a postcode that was typed as one word cut in two, or `None` without one.
fn split_postcode(words: &[String]) -> Option<Vec<String>> {
    let at = words.iter().position(|word| second_half(word).is_some())?;
    let (first, second) = words[at].split_at(second_half(&words[at])?);
    let mut split = words.to_vec();
    split.splice(at..=at, [first.to_owned(), second.to_owned()]);
    Some(split)
}

/// The words with a postcode that was typed as two words made one, or `None` without one.
fn joined_postcode(words: &[String]) -> Option<Vec<String>> {
    let (at, whole) = words.windows(2).enumerate().find_map(|(at, pair)| {
        let whole = pair.concat();
        (second_half(&whole) == Some(pair[0].len())).then_some((at, whole))
    })?;
    let mut joined = words.to_vec();
    joined.splice(at..at + 2, [whole]);
    Some(joined)
}

/// Where the second half of a postcode starts, in a word shaped like one that is written with a
/// space: "t2p1j9" in Canada, "sw1a1aa" in the United Kingdom or "1012ab" in the Netherlands.
fn second_half(word: &str) -> Option<usize> {
    let shape: String = word
        .chars()
        .map(|c| match c {
            '0'..='9' => '9',
            'a'..='z' => 'a',
            _ => '-',
        })
        .collect();
    match shape.as_str() {
        "a9a9a9" | "a9a9aa" => Some(3),
        "9999aa" => Some(4),
        "a99aa" | "a999aa" | "aa99aa" | "aa999aa" | "aa9a9aa" => Some(shape.len() - 3),
        _ => None,
    }
}

/// The words the index would find `text` by: split, lower-cased and folded to plain letters.
pub fn normalise(text: &str) -> Vec<String> {
    thread_local! {
        static NORMALISER: RefCell<TextAnalyzer> = RefCell::new(analyzer());
    }
    NORMALISER.with(|cell| {
        let mut analyzer = cell.borrow_mut();
        let mut stream = analyzer.token_stream(text);
        let mut words = Vec::new();
        while stream.advance() {
            words.push(stream.token().text.clone());
        }
        words
    })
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
            // `fast_food` is found by "fast food".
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
        let collector =
            TopDocs::with_limit(query.limit + SPARE).tweak_score(move |segment: &SegmentReader| {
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
                move |doc: DocId, score: Score| {
                    let importance = importance.as_ref().map_or(0.0, |c| c.get_val(doc));
                    let words = score;
                    let mut score = f64::from(score) * (1.0 + importance);
                    if let (Some(near), Ok(lon), Ok(lat)) = (near, lon.as_ref(), lat.as_ref()) {
                        score *= near.closeness([lon.get_val(doc), lat.get_val(doc)]);
                    }
                    (score as f32, words)
                }
            });
        let searcher = self.reader.searcher();
        let found: Vec<((Score, Score), DocAddress)> =
            searcher.search(text_query.as_ref(), &collector)?;
        let mut found = found
            .into_iter()
            .map(|((score, words), address)| {
                let document: TantivyDocument = searcher.doc(address)?;
                let hit = self.hit(&document, score)?;
                let mistakes = document
                    .get_all(self.fields.names)
                    .filter_map(|name| name.as_str())
                    .chain([hit.name.as_str()])
                    .filter_map(|name| whole_name(&typed, query.prefix, &normalise(name)))
                    .min();
                Ok(Found {
                    hit,
                    words,
                    mistakes,
                })
            })
            .collect::<anyhow::Result<Vec<Found>>>()?;
        even_out_whole_names(&mut found);
        Ok(found
            .into_iter()
            .take(query.limit)
            .map(|found| found.hit)
            .collect())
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

    /// Every word must match a name, a kind or an area. A short form such as "rd" also matches
    /// the word written out, the last word may also be the start of a word, and longer words
    /// may have one letter wrong.
    fn text_query(&self, words: &[String], prefix: bool) -> BooleanQuery {
        let fields = self.fields;
        let weighted = [
            (fields.names, 3.0),
            (fields.kind_words, 1.5),
            (fields.area_words, 1.0),
        ];
        let mut all = Vec::with_capacity(words.len());
        for (position, word) in words.iter().enumerate() {
            let last = position + 1 == words.len();
            let mut any: Vec<(Occur, Box<dyn TantivyQuery>)> =
                Vec::with_capacity(weighted.len() * 3);
            for (field, weight) in weighted {
                let term = Term::from_field_text(field, word);
                any.push((
                    Occur::Should,
                    Box::new(BoostQuery::new(
                        Box::new(TermQuery::new(term.clone(), IndexRecordOption::WithFreqs)),
                        weight,
                    )),
                ));
                for long in also_written(word) {
                    let term = Term::from_field_text(field, long);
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
            score,
        })
    }

    /// The tantivy index, for tools that inspect it.
    pub fn tantivy(&self) -> &tantivy::Index {
        &self.index
    }
}

/// How many more results than asked for are compared by their whole names.
const SPARE: usize = 20;

/// A result while the results are put in order.
struct Found {
    hit: Hit,
    /// How well its words matched, before importance and distance.
    words: Score,
    /// How many words are misspelt, where what was typed is the whole of one of its names.
    mistakes: Option<usize>,
}

/// Makes the words count the same for every result with a name that is exactly what was typed,
/// so that importance and distance decide between them. The text score alone would put a
/// well-known place last, since it counts every other name a place has as more words that
/// weren't typed. Only the names with the fewest mistakes count, so that a name spelt right
/// isn't passed by a better-known one that differs by a letter.
fn even_out_whole_names(found: &mut [Found]) {
    let Some(fewest) = found.iter().filter_map(|found| found.mistakes).min() else {
        return;
    };
    let whole = |found: &Found| found.mistakes == Some(fewest);
    let best = found
        .iter()
        .filter(|found| whole(found))
        .map(|found| found.words)
        .fold(0.0, f32::max);
    for Found { hit, words, .. } in found.iter_mut().filter(|found| whole(found)) {
        if *words > 0.0 {
            hit.score *= best / *words;
        }
    }
    // Stable, so equal scores keep the order the index gave them.
    found.sort_by(|a, b| b.hit.score.total_cmp(&a.hit.score));
}

/// How many of the words typed are misspelt, if they are the whole of a name, allowing for the
/// mistakes the search allows.
fn whole_name(typed: &[String], prefix: bool, name: &[String]) -> Option<usize> {
    if typed.is_empty() || typed.len() != name.len() {
        return None;
    }
    let mut mistakes = 0;
    for (index, (word, meant)) in typed.iter().zip(name).enumerate() {
        let unfinished = prefix && index + 1 == typed.len();
        if same_word(word, meant) || (unfinished && meant.starts_with(word.as_str())) {
            continue;
        }
        if !can_be_misspelt(word) || !one_mistake(word, meant) {
            return None;
        }
        mistakes += 1;
    }
    Some(mistakes)
}

/// Whether a word is long enough for one wrong letter to leave it recognisable. A number with a
/// wrong digit is another number, and a postcode with a wrong letter is somewhere else.
fn can_be_misspelt(word: &str) -> bool {
    word.chars().count() >= FUZZY_FROM
        && !word.chars().all(|c| c.is_ascii_digit())
        && second_half(word).is_none()
}

/// Whether one letter was missed, added or changed, or two neighbours swapped.
pub(crate) fn one_mistake(typed: &str, meant: &str) -> bool {
    let mut t_start = 0;
    let mut m_start = 0;
    for (a, b) in typed.chars().zip(meant.chars()) {
        if a != b {
            break;
        }
        t_start += a.len_utf8();
        m_start += b.len_utf8();
    }
    let mut t_end = typed.len();
    let mut m_end = meant.len();
    for (a, b) in typed[t_start..]
        .chars()
        .rev()
        .zip(meant[m_start..].chars().rev())
    {
        if a != b {
            break;
        }
        t_end -= a.len_utf8();
        m_end -= b.len_utf8();
    }
    let mut t_rem = typed[t_start..t_end].chars();
    let mut m_rem = meant[m_start..m_end].chars();
    match (
        (t_rem.next(), t_rem.next(), t_rem.next()),
        (m_rem.next(), m_rem.next(), m_rem.next()),
    ) {
        ((_, _, Some(_)), _) | (_, (_, _, Some(_))) => false,
        ((Some(a), Some(b), None), (Some(c), Some(d), None)) => a == d && b == c,
        ((Some(_), Some(_), None), _) | (_, (Some(_), Some(_), None)) => false,
        _ => true,
    }
}

/// Metres in a degree of latitude, near enough everywhere.
const METRES_PER_DEGREE: f64 = 111_320.0;

/// A query origin with its latitude trigonometry precomputed once instead of per scored hit.
#[derive(Clone, Copy)]
struct NearPoint {
    lon: f64,
    lat_rad: f64,
    cos_lat: f64,
}

impl NearPoint {
    fn new([lon, lat]: [f64; 2]) -> Self {
        let lat_rad = lat.to_radians();
        Self {
            lon,
            lat_rad,
            cos_lat: lat_rad.cos(),
        }
    }

    /// The squared half-chord term `a` of the haversine formula, strictly monotonic in distance.
    fn haversine_a(self, [lon, lat]: [f64; 2]) -> f64 {
        let lat2 = lat.to_radians();
        let half_lat = (lat2 - self.lat_rad) * 0.5;
        let half_lon = (lon - self.lon).to_radians() * 0.5;
        let sin_lat = half_lat.sin();
        let sin_lon = half_lon.sin();
        sin_lat * sin_lat + self.cos_lat * lat2.cos() * sin_lon * sin_lon
    }

    /// The great-circle distance to `point` in kilometres.
    fn kilometres(self, point: [f64; 2]) -> f64 {
        const EARTH_RADIUS_KM: f64 = 6371.0;
        2.0 * EARTH_RADIUS_KM * self.haversine_a(point).sqrt().min(1.0).asin()
    }

    /// From 1.5 at the query's position down towards 0.5 far away: 1.0 at 10 km.
    fn closeness(self, point: [f64; 2]) -> f64 {
        0.5 + 1.0 / (1.0 + self.kilometres(point) / 10.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_are_lower_cased_and_folded() {
        assert_eq!(
            normalise("Café Müller-Straße 4B"),
            ["cafe", "muller", "strasse", "4b"]
        );
        assert_eq!(normalise("  "), Vec::<String>::new());
    }

    #[test]
    fn one_wrong_letter_is_still_the_whole_name() {
        let mistakes = |typed: &str, prefix: bool, name: &str| {
            whole_name(&normalise(typed), prefix, &normalise(name))
        };
        for (typed, name, expected) in [
            ("museo del oro", "Museo del Oro", 0),
            ("muzeo del oro", "Museo del Oro", 1),
            ("pasteis de belem", "Pastéis de Belém", 0),
            ("osaka caslte", "Osaka Castle", 1),
            ("osaka castl", "Osaka Castle", 1),
            ("osaka casttle", "Osaka Castle", 1),
        ] {
            assert_eq!(mistakes(typed, false, name), Some(expected), "{typed}");
        }
        for (typed, name) in [
            ("museo", "Museo del Oro"),
            ("museo del oro", "Museo del Oro Precolombino"),
            ("museo dal oro", "Museo del Oro"),
            ("osaka cattel", "Osaka Castle"),
            ("route 10001", "Route 10002"),
        ] {
            assert_eq!(mistakes(typed, false, name), None, "{typed}");
        }
        assert_eq!(mistakes("museo del or", true, "Museo del Oro"), Some(0));
        assert_eq!(mistakes("museo del or", false, "Museo del Oro"), None);
    }

    #[test]
    fn one_mistake_handles_edits_swaps_and_multibyte_utf8() {
        for (typed, meant) in [
            ("castle", "castle"),
            ("castel", "castle"),
            ("castl", "castle"),
            ("casttle", "castle"),
            ("cattle", "castle"),
            ("café", "caff"),
            ("café", "caéf"),
        ] {
            assert!(one_mistake(typed, meant), "{typed} vs {meant}");
        }
        for (typed, meant) in [
            ("cattel", "castle"),
            ("cast", "castle"),
            ("castless", "castle"),
            ("café", "cbff"),
            ("café", "cféa"),
        ] {
            assert!(!one_mistake(typed, meant), "{typed} vs {meant}");
        }
    }

    #[test]
    fn closer_results_count_for_more() {
        let here = NearPoint::new([13.4, 52.5]);
        assert!((here.closeness([13.4, 52.5]) - 1.5).abs() < 1e-9);
        assert!(here.closeness([13.5, 52.5]) > here.closeness([14.4, 52.5]));
        assert!(here.closeness([-120.0, 50.0]) > 0.5);
        assert!(here.haversine_a([13.4, 52.5]) < here.haversine_a([13.5, 52.5]));
        assert!(here.haversine_a([13.5, 52.5]) < here.haversine_a([14.4, 52.5]));
    }

    #[test]
    fn distances_are_great_circle() {
        let berlin = NearPoint::new([13.405, 52.52]);
        let paris = [2.352, 48.857];
        assert!(berlin.kilometres([13.405, 52.52]) < 1e-9);
        let km = berlin.kilometres(paris);
        assert!((870.0..890.0).contains(&km), "{km}");
        let one_degree = NearPoint::new([0.0, 0.0]).kilometres([0.0, 1.0]);
        assert!((one_degree - 111.195).abs() < 0.01, "{one_degree}");
    }
}
