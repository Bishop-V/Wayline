//! Builds a small index and searches it the way the server will.

use std::{fs, path::PathBuf};

use wayline_model::Courier;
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
        couriers: Vec::new(),
        reviews: Vec::new(),
        importance: 0.1,
    }
}

fn courier(name: &str) -> Courier {
    Courier {
        name: name.to_owned(),
        drop_off: true,
        pickup: false,
    }
}

fn tempfolder(name: &str) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("wayline-search-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    folder
}

/// Writes the test index into a new folder and gives the folder.
fn write(name: &str) -> PathBuf {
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
            couriers: Vec::new(),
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
    folder
}

fn build(name: &str) -> SearchIndex {
    SearchIndex::open(&write(name)).expect("opening the index")
}

/// Sets every file in `folder`, and the folder, to `mode`'s permissions.
#[cfg(unix)]
fn set_modes(folder: &std::path::Path, files: u32, folder_mode: u32) {
    use std::os::unix::fs::PermissionsExt as _;
    for file in fs::read_dir(folder).expect("the index folder") {
        let path = file.expect("a file").path();
        fs::set_permissions(&path, fs::Permissions::from_mode(files)).expect("a file's mode");
    }
    fs::set_permissions(folder, fs::Permissions::from_mode(folder_mode))
        .expect("the folder's mode");
}

/// The server may run as a user that can't write to the index, as a NixOS service does. Run as
/// root, this passes either way, since root may write anywhere.
#[cfg(unix)]
#[test]
fn opens_an_index_it_cannot_write_to() {
    let folder = write("read-only");
    let before: Vec<_> = fs::read_dir(&folder)
        .expect("the index folder")
        .map(|file| file.expect("a file").file_name())
        .collect();
    set_modes(&folder, 0o444, 0o555);

    let opened = SearchIndex::open(&folder);
    let after: Vec<_> = fs::read_dir(&folder)
        .expect("the index folder")
        .map(|file| file.expect("a file").file_name())
        .collect();
    set_modes(&folder, 0o644, 0o755);

    let index = opened.expect("opening a read-only index");
    assert_eq!(index.len(), 6);
    assert_eq!(
        ids(&search(&index, "burger eck", false, None)),
        ["osm:node:3"]
    );
    // Opening wrote nothing, not even a lock file, so a read-only mount works too.
    assert_eq!(
        before.len(),
        after.len(),
        "files before: {before:?}, after: {after:?}"
    );
    let _ = fs::remove_dir_all(&folder);
}

fn search(index: &SearchIndex, text: &str, prefix: bool, near: Option<[f64; 2]>) -> Vec<Hit> {
    index
        .search(&Query {
            text: text.to_owned(),
            near,
            limit: 10,
            prefix,
            kinds: Vec::new(),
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

#[test]
fn finds_what_is_nearest_a_point() {
    let index = build("nearest");
    // A point about 13 metres from the address, and 2 km from the cafés in Berlin.
    let found = index
        .nearest([13.4006, 52.5006], 100.0, &[Record::Address], 5)
        .expect("a lookup");
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].0.id, "osm:way:209");
    assert!((5.0..20.0).contains(&found[0].1), "{}", found[0].1);

    // Only the kinds asked for, nearest first, and nothing past the distance.
    let found = index
        .nearest(
            [13.4006, 52.5005],
            3_000.0,
            &[Record::Place, Record::Address],
            5,
        )
        .expect("a lookup");
    let ids: Vec<&str> = found.iter().map(|(hit, _)| hit.id.as_str()).collect();
    assert_eq!(ids[0], "osm:way:209");
    assert!(ids.contains(&"osm:node:1") && ids.contains(&"osm:node:3"));
    assert!(!ids.contains(&"osm:relation:401"));
    assert!(found.windows(2).all(|pair| pair[0].1 <= pair[1].1));
    assert!(
        index
            .nearest([13.6, 52.6], 100.0, &[Record::Place, Record::Address], 5)
            .expect("a lookup")
            .is_empty()
    );
}

#[test]
fn kinds_alone_or_with_words_narrow_the_results() {
    let index = build("kinds");
    let by_kind = |text: &str, kinds: &[&str], near| {
        index
            .search(&Query {
                text: text.to_owned(),
                near,
                limit: 10,
                prefix: false,
                kinds: kinds.iter().map(|&kind| kind.to_owned()).collect(),
            })
            .expect("a search")
    };
    // Every café, nearest first, with no words at all.
    let munich = [11.58, 48.14];
    assert_eq!(
        ids(&by_kind("", &["cafe", "coffee_shop"], Some(munich))),
        ["osm:node:2", "osm:node:1"]
    );
    // Words narrow them, and a kind no entry has finds nothing.
    assert_eq!(ids(&by_kind("berlin", &["cafe"], None)), ["osm:node:1"]);
    assert!(by_kind("", &["fuel"], None).is_empty());
    assert!(by_kind("burger", &["cafe"], None).is_empty());
}

#[cfg(unix)]
#[test]
fn written_index_is_world_readable() {
    use std::os::unix::fs::PermissionsExt as _;

    let folder = write("world-readable");
    let mut saw_meta = false;
    let mut saw_managed = false;
    let mut saw_version = false;
    let dir_mode = fs::metadata(&folder)
        .expect("folder metadata")
        .permissions()
        .mode();
    assert_eq!(dir_mode & 0o555, 0o555, "index folder mode: {dir_mode:o}");
    for entry in fs::read_dir(&folder).expect("reading index folder") {
        let entry = entry.expect("entry");
        let name = entry.file_name();
        if name == "meta.json" {
            saw_meta = true;
        } else if name == ".managed.json" {
            saw_managed = true;
        } else if name == "wayline-index.json" {
            saw_version = true;
        }
        let meta = entry.metadata().expect("metadata");
        let mode = meta.permissions().mode();
        if meta.is_file() {
            assert_eq!(
                mode & 0o444,
                0o444,
                "{} mode was {mode:o}",
                entry.path().display()
            );
        }
    }
    assert!(saw_meta, "missing meta.json");
    assert!(saw_managed, "missing .managed.json");
    assert!(saw_version, "missing wayline-index.json");
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn finds_a_place_by_the_couriers_it_handles() {
    let folder = tempfolder("couriers");
    let mut writer = IndexWriter::create(&folder).expect("a new index");
    let wellington = [174.776, -41.29];
    let partner = Entry {
        couriers: vec![courier("FedEx"), courier("DHL")],
        areas: vec!["Wellington".to_owned()],
        ..entry(
            "osm:node:1",
            Record::Place,
            "Corner Mail Shop",
            "post_office",
            wellington,
        )
    };
    let own = entry(
        "osm:node:2",
        Record::Place,
        "FedEx",
        "post_office",
        [174.78, -41.29],
    );
    let shop = Entry {
        couriers: vec![courier("FedEx")],
        areas: vec!["Port Chalmers".to_owned()],
        ..entry(
            "osm:node:3",
            Record::Place,
            "Corner Market",
            "convenience",
            [170.62, -45.82],
        )
    };
    for entry in [partner, own, shop] {
        writer.add(&entry).expect("an entry");
    }
    writer.finish().expect("a finished index");
    let index = SearchIndex::open(&folder).expect("opening the index");
    let ids = |text: &str| -> Vec<String> {
        search(&index, text, false, Some(wellington))
            .into_iter()
            .map(|hit| hit.id)
            .collect()
    };
    assert_eq!(ids("fedex"), ["osm:node:2", "osm:node:1", "osm:node:3"]);
    assert_eq!(ids("fedex port chalmers"), ["osm:node:3"]);
    assert_eq!(ids("dhl"), ["osm:node:1"]);
    assert_eq!(ids("fedex wellington"), ["osm:node:1"]);
    let found = search(&index, "dhl", false, None);
    assert_eq!(found[0].couriers, [courier("FedEx"), courier("DHL")]);
    assert_eq!(found[0].name, "Corner Mail Shop");
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn short_forms_find_the_words_written_out() {
    let folder = tempfolder("short-forms");
    let mut writer = IndexWriter::create(&folder).expect("a new index");
    let point = [-72.6, 44.3];
    for (id, record, name) in [
        ("osm:way:1", Record::Address, "40 Main Street"),
        ("osm:way:2", Record::Address, "40 North Birch Avenue"),
        ("osm:node:3", Record::Place, "St. Ann Library"),
        ("osm:node:4", Record::Place, "Saint Mary Hall"),
    ] {
        writer
            .add(&entry(id, record, name, "", point))
            .expect("an entry");
    }
    writer.finish().expect("a finished index");
    let index = SearchIndex::open(&folder).expect("opening the index");
    for (typed, expected) in [
        ("40 main st", "osm:way:1"),
        ("40 n birch ave", "osm:way:2"),
        ("st ann library", "osm:node:3"),
        ("saint ann library", "osm:node:3"),
        ("st mary hall", "osm:node:4"),
    ] {
        for prefix in [false, true] {
            assert_eq!(
                ids(&search(&index, typed, prefix, None)),
                [expected],
                "{typed}"
            );
        }
    }
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn an_apostrophe_may_be_left_out_or_added() {
    let folder = tempfolder("apostrophes");
    let mut writer = IndexWriter::create(&folder).expect("a new index");
    let point = [174.776, -41.29];
    for (id, name) in [
        ("osm:node:1", "Joe's Diner"),
        ("osm:node:2", "Al\u{2019}s Bakery"),
        ("osm:node:3", "Sams Club"),
        ("osm:node:4", "O'Brien Park"),
    ] {
        writer
            .add(&entry(id, Record::Place, name, "", point))
            .expect("an entry");
    }
    writer.finish().expect("a finished index");
    let index = SearchIndex::open(&folder).expect("opening the index");
    for (typed, expected) in [
        ("joes diner", "osm:node:1"),
        ("joe's diner", "osm:node:1"),
        ("joe diner", "osm:node:1"),
        ("als bakery", "osm:node:2"),
        ("al's bakery", "osm:node:2"),
        ("sam's club", "osm:node:3"),
        ("obrien park", "osm:node:4"),
        ("brien park", "osm:node:4"),
    ] {
        for prefix in [false, true] {
            assert_eq!(
                ids(&search(&index, typed, prefix, None)),
                [expected],
                "{typed}"
            );
        }
    }
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn a_postcode_is_found_with_or_without_its_space() {
    let folder = tempfolder("postcodes");
    let mut writer = IndexWriter::create(&folder).expect("a new index");
    let point = [-63.57, 44.65];
    for (id, name, postcode) in [
        ("osm:way:1", "12 Harbour Road", "B3J 1P7"),
        ("osm:way:2", "14 Harbour Road", "B3J1P8"),
        ("osm:way:3", "3 Mill Lane", "SW1A 1AA"),
        ("osm:way:4", "9 Kade", "1012 AB"),
    ] {
        let mut address = entry(id, Record::Address, name, "", point);
        address.other_words = vec![postcode.to_owned()];
        writer.add(&address).expect("an entry");
    }
    writer.finish().expect("a finished index");
    let index = SearchIndex::open(&folder).expect("opening the index");
    for (typed, expected) in [
        ("b3j1p7", "osm:way:1"),
        ("B3J 1P7", "osm:way:1"),
        ("12 harbour road b3j1p7", "osm:way:1"),
        ("b3j 1p8", "osm:way:2"),
        ("sw1a1aa", "osm:way:3"),
        ("1012ab", "osm:way:4"),
    ] {
        for prefix in [false, true] {
            assert_eq!(
                ids(&search(&index, typed, prefix, None)),
                [expected],
                "{typed}"
            );
        }
    }
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn a_numbered_street_is_found_however_its_number_is_written() {
    let folder = tempfolder("ordinals");
    let mut writer = IndexWriter::create(&folder).expect("a new index");
    let point = [-96.8, 46.9];
    for (id, name) in [
        ("osm:way:1", "17 Avenue"),
        ("osm:way:2", "5th Street"),
        ("osm:way:3", "Second Lane"),
        ("osm:way:4", "21st Road"),
    ] {
        writer
            .add(&entry(id, Record::Address, name, "", point))
            .expect("an entry");
    }
    writer.finish().expect("a finished index");
    let index = SearchIndex::open(&folder).expect("opening the index");
    for (typed, expected) in [
        ("17th ave", "osm:way:1"),
        ("17 avenue", "osm:way:1"),
        ("5 st", "osm:way:2"),
        ("fifth street", "osm:way:2"),
        ("2nd ln", "osm:way:3"),
        ("21 rd", "osm:way:4"),
    ] {
        for prefix in [false, true] {
            assert_eq!(
                ids(&search(&index, typed, prefix, None)),
                [expected],
                "{typed}"
            );
        }
    }
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn finds_a_place_by_its_reviews_and_extracts_snippets() {
    let folder = tempfolder("reviews");
    let mut writer = IndexWriter::create(&folder).expect("a new index");
    let point = [10.0, 50.0];
    let patio_cafe = Entry {
        reviews: vec![
            "Sunny backyard patio with great pour-over coffee and fast wifi.".to_owned(),
            "The quiet patio in the back is lovely on summer mornings.".to_owned(),
        ],
        ..entry("osm:node:1", Record::Place, "North Bean", "cafe", point)
    };
    let named_patio = Entry {
        reviews: vec!["Good espresso.".to_owned()],
        ..entry(
            "osm:node:2",
            Record::Place,
            "Patio Bistro",
            "restaurant",
            point,
        )
    };
    let long_review_place = Entry {
        reviews: vec![
            "We stopped by on a rainy afternoon after walking through the entire botanical \
             garden and the nearby market. They had the most wonderful handmade sourdough toast \
             with avocado and herbs served warm at the counter."
                .to_owned(),
        ],
        ..entry("osm:node:3", Record::Place, "Oven House", "bakery", point)
    };
    for e in [patio_cafe, named_patio, long_review_place] {
        writer.add(&e).expect("an entry");
    }
    writer.finish().expect("a finished index");
    let index = SearchIndex::open(&folder).expect("opening the index");

    // Name match outranks review-only match, and name match carries no review_snippet.
    let found = search(&index, "patio", false, None);
    assert_eq!(ids(&found), ["osm:node:2", "osm:node:1"]);
    assert_eq!(found[0].review_snippet, None);
    let snippet = found[1].review_snippet.as_ref().expect("review snippet");
    assert_eq!(snippet.mentions, 2);
    assert!(snippet.text.contains("patio"));

    // Combining kind + review word finds the cafe and reports the snippet.
    let found = search(&index, "quiet cafe", false, None);
    assert_eq!(ids(&found), ["osm:node:1"]);
    let snippet = found[0].review_snippet.as_ref().expect("review snippet");
    assert_eq!(snippet.mentions, 1);
    assert!(snippet.text.contains("quiet patio"));

    // Searching by the place's own name returns no review snippet.
    let found = search(&index, "north bean", false, None);
    assert_eq!(found[0].review_snippet, None);

    // Long reviews are trimmed cleanly with ellipses around the matched term.
    let found = search(&index, "sourdough", false, None);
    assert_eq!(ids(&found), ["osm:node:3"]);
    let snippet = found[0].review_snippet.as_ref().expect("review snippet");
    assert!(snippet.text.contains("sourdough"));
    assert!(snippet.text.starts_with('…') || snippet.text.ends_with('…'));
    assert!(snippet.text.chars().count() <= 125);

    let _ = fs::remove_dir_all(&folder);
}
