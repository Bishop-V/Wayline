//! Builds a small index and searches it the way the server will.

use std::{fs, path::PathBuf};

use wayline_search::{Entry, Hit, INDEX_SCHEMA_VERSION, IndexWriter, Query, Record, SearchIndex};

fn entry(id: &str, record: Record, name: &str, kind: &str, point: [f64; 2]) -> Entry {
    Entry {
        id: id.to_owned(),
        record,
        name: name.to_owned(),
        other_names: Vec::new(),
        kind: Some(kind.to_owned()),
        point,
        areas: Vec::new(),
        other_words: Vec::new(),
        importance: 0.1,
    }
}

fn tempfolder(name: &str) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("wayline-search-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    folder
}

fn build(name: &str) -> SearchIndex {
    let folder = tempfolder(name);
    let mut writer = IndexWriter::create(&folder).expect("a new index");
    let berlin = [13.405, 52.52];
    let entries = [
        Entry {
            other_names: vec!["Morgen".to_owned()],
            areas: vec!["Berlin".to_owned(), "Example Country".to_owned()],
            other_words: vec!["Lindenstraße".to_owned()],
            ..entry("osm:node:1", Record::Place, "Café Morgen", "cafe", berlin)
        },
        Entry {
            areas: vec!["Munich".to_owned()],
            ..entry(
                "osm:node:2",
                Record::Place,
                "Café Morgen",
                "cafe",
                [11.58, 48.14],
            )
        },
        Entry {
            areas: vec!["Berlin".to_owned()],
            ..entry(
                "osm:node:3",
                Record::Place,
                "Burger Eck",
                "fast_food",
                berlin,
            )
        },
        Entry {
            importance: 0.6,
            areas: vec!["Example Country".to_owned()],
            ..entry("osm:relation:401", Record::Area, "Berlin", "area", berlin)
        },
        Entry {
            other_names: vec!["代々木公園".to_owned()],
            ..entry(
                "osm:way:100",
                Record::Place,
                "Yoyogi Park",
                "park",
                [139.69, 35.67],
            )
        },
        Entry {
            areas: vec!["Berlin".to_owned()],
            other_words: vec!["10115".to_owned()],
            kind: None,
            ..entry(
                "osm:way:209",
                Record::Address,
                "7 Gartenweg",
                "",
                [13.4005, 52.5005],
            )
        },
    ];
    for entry in &entries {
        writer.add(entry).expect("adding an entry");
    }
    assert_eq!(writer.finish().expect("finishing"), entries.len() as u64);
    SearchIndex::open(&folder).expect("opening the index")
}

fn search(index: &SearchIndex, text: &str, prefix: bool, near: Option<[f64; 2]>) -> Vec<Hit> {
    index
        .search(&Query {
            text: text.to_owned(),
            near,
            limit: 10,
            prefix,
        })
        .expect("a search")
}

fn ids(hits: &[Hit]) -> Vec<&str> {
    hits.iter().map(|hit| hit.id.as_str()).collect()
}

#[test]
fn finds_places_by_name_kind_and_area() {
    let index = build("find");
    assert_eq!(index.len(), 6);

    // Accents and case don't matter.
    let hits = search(&index, "cafe morgen", false, None);
    assert_eq!(hits.len(), 2);
    assert_eq!(hits[0].name, "Café Morgen");
    assert_eq!(hits[0].kind.as_deref(), Some("cafe"));

    // Naming the area picks the one in it.
    assert_eq!(
        ids(&search(&index, "morgen berlin", false, None)),
        ["osm:node:1"]
    );

    // Other names and words count, but every word must match something.
    assert_eq!(
        ids(&search(&index, "morgen lindenstrasse", false, None)),
        ["osm:node:1"]
    );
    assert!(search(&index, "morgen hamburg", false, None).is_empty());

    // Kinds are found by their words.
    assert_eq!(
        ids(&search(&index, "fast food berlin", false, None)),
        ["osm:node:3"]
    );

    // A name in another script.
    assert_eq!(
        ids(&search(&index, "代々木公園", false, None)),
        ["osm:way:100"]
    );

    // Addresses, by house number, street and postcode.
    let hits = search(&index, "7 gartenweg 10115", false, None);
    assert_eq!(ids(&hits), ["osm:way:209"]);
    assert_eq!(hits[0].record, Record::Address);
    assert_eq!(hits[0].kind, None);
    assert_eq!(hits[0].areas, ["Berlin"]);
    assert_eq!(hits[0].point, [13.4005, 52.5005]);
}

#[test]
fn typing_and_typos_still_find_things() {
    let index = build("typing");
    // The last word can be cut short while typing, but only then.
    assert_eq!(ids(&search(&index, "burger e", true, None)), ["osm:node:3"]);
    assert!(search(&index, "burger e", false, None).is_empty());
    // One letter wrong in a longer word.
    assert_eq!(
        ids(&search(&index, "yogogi park", true, None)),
        ["osm:way:100"]
    );
    assert_eq!(
        ids(&search(&index, "yoyoig park", false, None)),
        ["osm:way:100"]
    );
    // Numbers are exact: a postcode one digit off is somewhere else.
    assert!(search(&index, "gartenweg 10116", false, None).is_empty());
    // Nothing to search for.
    assert!(search(&index, " -- ", true, None).is_empty());
}

#[test]
fn closer_and_more_important_results_come_first() {
    let index = build("order");
    let munich = [11.58, 48.14];
    let hits = search(&index, "cafe morgen", false, Some(munich));
    assert_eq!(ids(&hits), ["osm:node:2", "osm:node:1"]);
    let hits = search(&index, "cafe morgen", false, Some([13.4, 52.5]));
    assert_eq!(ids(&hits), ["osm:node:1", "osm:node:2"]);

    // "Berlin" matches the city by name and the places in it by area. The city wins.
    let hits = search(&index, "berlin", false, None);
    assert_eq!(hits[0].id, "osm:relation:401");
    assert_eq!(hits[0].record, Record::Area);
}

#[test]
fn an_index_from_another_schema_is_refused() {
    let folder = tempfolder("version");
    let writer = IndexWriter::create(&folder).expect("a new index");
    writer.finish().expect("finishing");
    fs::write(
        folder.join("wayline-index.json"),
        format!(r#"{{"schema":{}}}"#, INDEX_SCHEMA_VERSION + 1),
    )
    .expect("changing the version");
    let error = SearchIndex::open(&folder).err().expect("a refusal");
    assert!(error.to_string().contains("schema version"), "{error}");
}
