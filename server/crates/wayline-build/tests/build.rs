//! Builds a small extract from places on several continents and checks what each stage wrote.

mod support;

use std::{collections::BTreeMap, fs, path::Path};

use sqlx::{Connection as _, Row as _, sqlite::SqliteConnection};
use support::{node, relation, way};
use wayline_build::{
    address::Address,
    area::Area,
    place::Place,
    stage::{Context, Outcome, Stage as _, run_all},
    stages::{
        self, ADDRESSES_FILE, AREAS_FILE, PLACE_STORE_FILE, PLACE_STORE_SCHEMA_VERSION,
        PLACES_FILE, SEARCH_INDEX_FOLDER,
    },
};
use wayline_search::{Query, Record, SearchIndex};

fn test_extract(path: &Path) {
    let mut objects = vec![
        // Berlin: a café on a node, with other names and an address.
        node(
            1,
            13.404_954_4,
            52.520_008_1,
            &[
                ("name", "Café Morgen"),
                ("alt_name", "Morgen"),
                ("amenity", "cafe"),
                ("addr:housenumber", "12"),
                ("addr:street", "Lindenstraße"),
                ("addr:city", "Berlin"),
            ],
        ),
        // A node with no name is never a place.
        node(2, 13.4, 52.5, &[("amenity", "bench")]),
        // A named node that isn't a place: a street name sign.
        node(
            3,
            13.41,
            52.51,
            &[("name", "Lindenstraße"), ("highway", "street_lamp")],
        ),
    ];
    // Tokyo: a park drawn as a closed way, named in Japanese with an English name.
    objects.extend([
        node(10, 139.700, 35.670, &[]),
        node(11, 139.710, 35.670, &[]),
        node(12, 139.710, 35.680, &[]),
        node(13, 139.700, 35.680, &[]),
        way(
            100,
            &[10, 11, 12, 13, 10],
            &[
                ("name", "代々木公園"),
                ("name:en", "Yoyogi Park"),
                ("leisure", "park"),
            ],
        ),
    ]);
    // Nairobi: a university drawn as a relation whose outline is split over two open ways,
    // with a hole, and a building inside it.
    objects.extend([
        node(20, 36.800, -1.290, &[]),
        node(21, 36.820, -1.290, &[]),
        node(22, 36.820, -1.270, &[]),
        node(23, 36.800, -1.270, &[]),
        node(24, 36.801, -1.289, &[]),
        node(25, 36.803, -1.289, &[]),
        node(26, 36.803, -1.287, &[]),
        node(27, 36.801, -1.287, &[]),
        node(30, 36.815, -1.275, &[]),
        node(31, 36.816, -1.275, &[]),
        node(32, 36.816, -1.274, &[]),
        node(33, 36.815, -1.274, &[]),
        way(200, &[20, 21, 22], &[]),
        way(201, &[20, 23, 22], &[]),
        way(202, &[24, 25, 26, 27, 24], &[]),
        relation(
            300,
            &[(200, "outer"), (201, "outer"), (202, "inner")],
            &[
                ("type", "multipolygon"),
                ("name", "University of Example"),
                ("amenity", "university"),
            ],
        ),
        way(
            203,
            &[30, 31, 32, 33, 30],
            &[("name", "Library"), ("building", "yes")],
        ),
    ]);
    // A relation whose outline isn't in the extract, and an open way: neither has a shape.
    objects.extend([
        relation(
            301,
            &[(999, "outer")],
            &[
                ("type", "multipolygon"),
                ("name", "Cut off"),
                ("leisure", "park"),
            ],
        ),
        node(40, -58.38, -34.60, &[]),
        node(41, -58.37, -34.61, &[]),
        way(
            204,
            &[40, 41],
            &[("name", "Avenida de Mayo"), ("highway", "primary")],
        ),
    ]);
    // Administrative areas: a country drawn as a closed way and a county inside it drawn as a
    // relation, both around Nairobi, and a city around the Berlin café.
    objects.extend([
        node(50, 33.0, -5.0, &[]),
        node(51, 42.0, -5.0, &[]),
        node(52, 42.0, 5.0, &[]),
        node(53, 33.0, 5.0, &[]),
        way(
            205,
            &[50, 51, 52, 53, 50],
            &[
                ("name", "Example Country"),
                ("boundary", "administrative"),
                ("admin_level", "2"),
                ("wikidata", "Q1"),
            ],
        ),
        node(54, 36.7, -1.4, &[]),
        node(55, 36.9, -1.4, &[]),
        node(56, 36.9, -1.2, &[]),
        node(57, 36.7, -1.2, &[]),
        way(206, &[54, 55, 56, 57, 54], &[]),
        relation(
            400,
            &[(206, "outer")],
            &[
                ("type", "boundary"),
                ("name", "Example County"),
                ("boundary", "administrative"),
                ("admin_level", "4"),
            ],
        ),
        node(60, 13.3, 52.4, &[]),
        node(61, 13.5, 52.4, &[]),
        node(62, 13.5, 52.6, &[]),
        node(63, 13.3, 52.6, &[]),
        way(207, &[60, 61, 62, 63, 60], &[]),
        relation(
            401,
            &[(207, "outer")],
            &[
                ("type", "boundary"),
                ("name", "Berlin"),
                ("boundary", "administrative"),
                ("admin_level", "4"),
            ],
        ),
        // Addresses: an unnamed house in the county, a building outline in Berlin, a house
        // numbered by its hamlet in Japan, and a house number with no street, which isn't one.
        node(
            70,
            36.75,
            -1.35,
            &[
                ("addr:housenumber", "4B"),
                ("addr:street", "Moi Avenue;Station Road"),
            ],
        ),
        node(71, 13.40, 52.50, &[]),
        node(72, 13.401, 52.50, &[]),
        node(73, 13.401, 52.501, &[]),
        node(74, 13.40, 52.501, &[]),
        way(
            209,
            &[71, 72, 73, 74, 71],
            &[
                ("building", "house"),
                ("addr:housenumber", "7"),
                ("addr:street", "Gartenweg"),
                ("addr:postcode", "10115"),
            ],
        ),
        node(
            75,
            139.69,
            35.66,
            &[("addr:housenumber", "3-1"), ("addr:place", "Kamiyama")],
        ),
        node(76, 139.69, 35.661, &[("addr:housenumber", "9")]),
        // A boundary with no level isn't an administrative area.
        way(
            208,
            &[60, 61, 62, 60],
            &[("name", "Unlevelled"), ("boundary", "administrative")],
        ),
    ]);
    support::write(path, &objects);
}

fn read_places(work: &Path) -> BTreeMap<String, Place> {
    fs::read_to_string(work.join(PLACES_FILE))
        .expect("places file")
        .lines()
        .map(|line| serde_json::from_str::<Place>(line).expect("a place"))
        .map(|place| (place.id.clone(), place))
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn an_extract_becomes_places_and_a_place_store() {
    let folder = tempfolder("build");
    let extract = folder.join("test.osm.pbf");
    test_extract(&extract);
    let context = Context {
        extract,
        work: folder.join("work"),
    };

    let ran = tokio::task::spawn_blocking({
        let context = context.clone();
        move || run_all(&stages::all(), &context, false)
    })
    .await
    .expect("the build thread")
    .expect("the build");
    assert_eq!(
        ran,
        vec![
            ("places", Outcome::Ran),
            ("admin-areas", Outcome::Ran),
            ("addresses", Outcome::Ran),
            ("streets", Outcome::Ran),
            ("search-index", Outcome::Ran),
            ("place-store", Outcome::Ran),
            ("main-roads", Outcome::Ran),
            ("street-markings", Outcome::Ran),
            ("map-details", Outcome::Ran),
            ("micro-details", Outcome::Ran),
            ("road-alerts", Outcome::Ran),
            ("indoor", Outcome::Ran),
            ("rail-lines", Outcome::Ran),
            ("area-outlines", Outcome::Ran),
        ]
    );

    let areas: Vec<Area> = fs::read_to_string(context.work.join(AREAS_FILE))
        .expect("areas file")
        .lines()
        .map(|line| serde_json::from_str(line).expect("an area"))
        .collect();
    let listed: Vec<(&str, u8)> = areas
        .iter()
        .map(|area| (area.id.as_str(), area.level))
        .collect();
    assert_eq!(
        listed,
        [
            ("osm:way:205", 2),
            ("osm:relation:400", 4),
            ("osm:relation:401", 4)
        ],
        "largest first, and only boundaries with a level"
    );
    assert_eq!(areas[0].wikidata.as_deref(), Some("Q1"));
    assert_eq!(areas[1].bounds, [36.7, -1.4, 36.9, -1.2]);
    let [lon, lat] = areas[1].point;
    assert!((lon - 36.8).abs() < 0.001 && (lat + 1.3).abs() < 0.001);

    let addresses: Vec<Address> = fs::read_to_string(context.work.join(ADDRESSES_FILE))
        .expect("addresses file")
        .lines()
        .map(|line| serde_json::from_str(line).expect("an address"))
        .collect();
    let found: Vec<(&str, &str, &str)> = addresses
        .iter()
        .map(|address| {
            (
                address.id.as_str(),
                address.house_number.as_str(),
                address.street.as_str(),
            )
        })
        .collect();
    assert_eq!(
        found,
        [
            ("osm:node:1", "12", "Lindenstraße"),
            ("osm:node:70", "4B", "Moi Avenue"),
            ("osm:node:75", "3-1", ""),
            ("osm:way:209", "7", "Gartenweg"),
        ],
        "nodes first, then ways, and never a number with no street or place"
    );
    assert_eq!(addresses[2].place.as_deref(), Some("Kamiyama"));
    assert_eq!(addresses[3].postcode.as_deref(), Some("10115"));
    let [lon, lat] = addresses[3].point;
    assert!((lon - 13.4005).abs() < 0.0001 && (lat - 52.5005).abs() < 0.0001);

    let places = read_places(&context.work);
    let ids: Vec<&str> = places.keys().map(String::as_str).collect();
    assert_eq!(
        ids,
        [
            "osm:node:1",
            "osm:relation:300",
            "osm:way:100",
            "osm:way:203"
        ]
    );

    let cafe = &places["osm:node:1"];
    assert_eq!(cafe.kind, "cafe");
    assert_eq!(cafe.point, [13.404_954, 52.520_008]);
    assert_eq!(cafe.aliases, ["Morgen"]);
    assert_eq!(cafe.address.as_deref(), Some("12 Lindenstraße, Berlin"));
    assert_eq!(cafe.last_edited.as_deref(), Some("2025-12-16"));

    let park = &places["osm:way:100"];
    assert_eq!(park.name, "Yoyogi Park");
    assert_eq!(park.aliases, ["代々木公園"]);
    let [lon, lat] = park.point;
    assert!(
        (lon - 139.705).abs() < 0.000_01 && (lat - 35.675).abs() < 0.000_01,
        "{lon} {lat}"
    );
    // About 900 by 1110 metres.
    let area = park.area_m2.expect("an area");
    assert!((900_000..=1_100_000).contains(&area), "{area}");

    let university = &places["osm:relation:300"];
    assert_eq!(university.kind, "university");
    assert!(university.area_m2.is_some_and(|area| area > 4_000_000));
    assert!(places["osm:way:203"].campus, "the library is on the campus");

    let mut store = SqliteConnection::connect(&format!(
        "sqlite://{}?mode=ro",
        context.work.join(PLACE_STORE_FILE).display()
    ))
    .await
    .expect("the place store");
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&mut store)
        .await
        .expect("its version");
    assert_eq!(version, PLACE_STORE_SCHEMA_VERSION);
    let row = sqlx::query("SELECT name, kind, aliases, tags FROM places WHERE id = 'osm:way:100'")
        .fetch_one(&mut store)
        .await
        .expect("the park");
    assert_eq!(row.get::<String, _>("name"), "Yoyogi Park");
    assert_eq!(row.get::<String, _>("aliases"), r#"["代々木公園"]"#);
    assert!(row.get::<String, _>("tags").contains(r#""leisure":"park""#));
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM places")
        .fetch_one(&mut store)
        .await
        .expect("a count");
    assert_eq!(count, 4);

    // Each place knows the areas it is in, smallest first.
    for (place, expected) in [
        ("osm:relation:300", r#"["osm:relation:400","osm:way:205"]"#),
        ("osm:node:1", r#"["osm:relation:401"]"#),
        ("osm:way:100", "[]"),
    ] {
        let found: String = sqlx::query_scalar("SELECT areas FROM places WHERE id = ?")
            .bind(place)
            .fetch_one(&mut store)
            .await
            .expect("a place's areas");
        assert_eq!(found, expected, "{place}");
    }
    let house_areas: String =
        sqlx::query_scalar("SELECT areas FROM addresses WHERE id = 'osm:node:70'")
            .fetch_one(&mut store)
            .await
            .expect("the house's areas");
    assert_eq!(house_areas, r#"["osm:relation:400","osm:way:205"]"#);
    let addresses_stored: i64 = sqlx::query_scalar("SELECT count(*) FROM addresses")
        .fetch_one(&mut store)
        .await
        .expect("an address count");
    assert_eq!(addresses_stored, 4);

    let parents: String =
        sqlx::query_scalar("SELECT parents FROM areas WHERE id = 'osm:relation:400'")
            .fetch_one(&mut store)
            .await
            .expect("the county's parents");
    assert_eq!(parents, r#"["osm:way:205"]"#);

    // Reverse lookup: the bounds index narrows the areas down, then the outline decides.
    let near_nairobi: Vec<String> = sqlx::query_scalar(
        "SELECT areas.id FROM areas_by_bounds JOIN areas ON areas.rowid = areas_by_bounds.area
         WHERE west <= ?1 AND east >= ?1 AND south <= ?2 AND north >= ?2
         ORDER BY areas.level DESC",
    )
    .bind(36.82)
    .bind(-1.28)
    .fetch_all(&mut store)
    .await
    .expect("areas near Nairobi");
    assert_eq!(near_nairobi, ["osm:relation:400", "osm:way:205"]);

    // The server's reader answers from what the build wrote.
    let reader = wayline_places::PlaceStore::open(&context.work.join(PLACE_STORE_FILE))
        .await
        .expect("the server opens the store");
    let cafe = reader
        .place("osm:node:1")
        .await
        .expect("a read")
        .expect("the café");
    assert_eq!(cafe.name, "Café Morgen");
    assert_eq!(cafe.other_names, ["Morgen"]);
    assert_eq!(
        cafe.areas
            .iter()
            .map(|area| area.name.as_str())
            .collect::<Vec<_>>(),
        ["Berlin"]
    );
    let county = reader
        .area("osm:relation:400", true)
        .await
        .expect("a read")
        .expect("the county");
    assert_eq!(county.name, "Example County");
    assert_eq!(
        county
            .parents
            .iter()
            .map(|area| area.id.as_str())
            .collect::<Vec<_>>(),
        ["osm:way:205"]
    );
    assert!(
        county
            .outline
            .is_some_and(|outline| !outline.coordinates.is_empty())
    );

    // The search index finds places, areas and addresses, each with the areas it's in.
    let index = SearchIndex::open(&context.work.join(SEARCH_INDEX_FOLDER)).expect("the index");
    let search = |text: &str| {
        index
            .search(&Query {
                text: text.to_owned(),
                near: None,
                limit: 10,
                prefix: true,
                kinds: Vec::new(),
            })
            .expect("a search")
    };
    let cafe = search("cafe morgen");
    assert_eq!(cafe[0].id, "osm:node:1");
    assert_eq!(cafe[0].areas, ["Berlin"]);
    assert_eq!(search("yoyogi")[0].id, "osm:way:100");
    assert_eq!(search("代々木公園")[0].id, "osm:way:100");
    // Both fit what has been typed so far, and a country matters more than a county.
    let typed = search("example cou");
    assert_eq!(typed[0].id, "osm:way:205");
    assert_eq!(typed[1].id, "osm:relation:400");
    let county = search("example county");
    assert_eq!(county[0].id, "osm:relation:400");
    assert_eq!(county[0].record, Record::Area);
    assert_eq!(county[0].kind.as_deref(), Some("administrative"));
    assert_eq!(county[0].areas, ["Example Country"]);
    let house = search("4b moi avenue");
    assert_eq!(house[0].id, "osm:node:70");
    assert_eq!(house[0].name, "4B Moi Avenue");
    // Its street has a second name, which finds it too.
    let house = search("4b station road");
    assert_eq!(house[0].id, "osm:node:70");
    assert_eq!(house[0].name, "4B Moi Avenue");
    assert_eq!(house[0].areas, ["Example County", "Example Country"]);
    assert_eq!(search("3-1 kamiyama")[0].name, "3-1 Kamiyama");
    assert_eq!(search("gartenweg 10115")[0].id, "osm:way:209");
}

#[test]
fn stages_rerun_only_when_their_inputs_change() {
    let folder = tempfolder("rerun");
    let extract = folder.join("test.osm.pbf");
    test_extract(&extract);
    let context = Context {
        extract: extract.clone(),
        work: folder.join("work"),
    };

    run_all(&stages::all(), &context, false).expect("the first build");
    let again = run_all(&stages::all(), &context, false).expect("the second build");
    assert_eq!(
        again,
        vec![
            ("places", Outcome::Skipped),
            ("admin-areas", Outcome::Skipped),
            ("addresses", Outcome::Skipped),
            ("streets", Outcome::Skipped),
            ("search-index", Outcome::Skipped),
            ("place-store", Outcome::Skipped),
            ("main-roads", Outcome::Skipped),
            ("street-markings", Outcome::Skipped),
            ("map-details", Outcome::Skipped),
            ("micro-details", Outcome::Skipped),
            ("road-alerts", Outcome::Skipped),
            ("indoor", Outcome::Skipped),
            ("rail-lines", Outcome::Skipped),
            ("area-outlines", Outcome::Skipped),
        ]
    );

    // A missing output reruns its stage, and only its stage.
    fs::remove_file(context.work.join(PLACE_STORE_FILE)).expect("removing the store");
    let after = run_all(&stages::all(), &context, false).expect("the third build");
    assert_eq!(
        after,
        vec![
            ("places", Outcome::Skipped),
            ("admin-areas", Outcome::Skipped),
            ("addresses", Outcome::Skipped),
            ("streets", Outcome::Skipped),
            ("search-index", Outcome::Skipped),
            ("place-store", Outcome::Ran),
            ("main-roads", Outcome::Skipped),
            ("street-markings", Outcome::Skipped),
            ("map-details", Outcome::Skipped),
            ("micro-details", Outcome::Skipped),
            ("road-alerts", Outcome::Skipped),
            ("indoor", Outcome::Skipped),
            ("rail-lines", Outcome::Skipped),
            ("area-outlines", Outcome::Skipped),
        ]
    );

    // The search index is a folder, and a missing one reruns its stage too.
    fs::remove_dir_all(context.work.join(SEARCH_INDEX_FOLDER)).expect("removing the index");
    let rebuilt = run_all(&stages::all(), &context, false).expect("rebuilding the index");
    assert_eq!(
        rebuilt,
        vec![
            ("places", Outcome::Skipped),
            ("admin-areas", Outcome::Skipped),
            ("addresses", Outcome::Skipped),
            ("streets", Outcome::Skipped),
            ("search-index", Outcome::Ran),
            ("place-store", Outcome::Skipped),
            ("main-roads", Outcome::Skipped),
            ("street-markings", Outcome::Skipped),
            ("map-details", Outcome::Skipped),
            ("micro-details", Outcome::Skipped),
            ("road-alerts", Outcome::Skipped),
            ("indoor", Outcome::Skipped),
            ("rail-lines", Outcome::Skipped),
            ("area-outlines", Outcome::Skipped),
        ]
    );
    assert!(!context.work.join("search.part").exists());

    // A new extract reruns everything after it.
    support::write(
        &extract,
        &[node(
            1,
            0.0,
            0.0,
            &[("name", "Somewhere"), ("tourism", "viewpoint")],
        )],
    );
    let changed = run_all(&stages::all(), &context, false).expect("the fourth build");
    assert_eq!(
        changed,
        vec![
            ("places", Outcome::Ran),
            ("admin-areas", Outcome::Ran),
            ("addresses", Outcome::Ran),
            ("streets", Outcome::Ran),
            ("search-index", Outcome::Ran),
            ("place-store", Outcome::Ran),
            ("main-roads", Outcome::Ran),
            ("street-markings", Outcome::Ran),
            ("map-details", Outcome::Ran),
            ("micro-details", Outcome::Ran),
            ("road-alerts", Outcome::Ran),
            ("indoor", Outcome::Ran),
            ("rail-lines", Outcome::Ran),
            ("area-outlines", Outcome::Ran),
        ]
    );
    assert_eq!(read_places(&context.work).len(), 1);

    // A stage reruns when any file it reads changes, so each stage lists every file it reads.
    let store_inputs = stages::PlaceStore.inputs(&context);
    let index_inputs = stages::SearchIndex.inputs(&context);
    for file in [PLACES_FILE, AREAS_FILE, ADDRESSES_FILE] {
        assert!(
            store_inputs.contains(&context.work.join(file)),
            "the place store reads {file}"
        );
        assert!(
            index_inputs.contains(&context.work.join(file)),
            "the search index reads {file}"
        );
    }

    // A stage record that can't be read means every stage runs again.
    fs::write(context.work.join("stages.json"), "not json").expect("spoiling the record");
    let spoiled = run_all(&stages::all(), &context, false).expect("the fifth build");
    assert_eq!(
        spoiled,
        vec![
            ("places", Outcome::Ran),
            ("admin-areas", Outcome::Ran),
            ("addresses", Outcome::Ran),
            ("streets", Outcome::Ran),
            ("search-index", Outcome::Ran),
            ("place-store", Outcome::Ran),
            ("main-roads", Outcome::Ran),
            ("street-markings", Outcome::Ran),
            ("map-details", Outcome::Ran),
            ("micro-details", Outcome::Ran),
            ("road-alerts", Outcome::Ran),
            ("indoor", Outcome::Ran),
            ("rail-lines", Outcome::Ran),
            ("area-outlines", Outcome::Ran),
        ]
    );
}

fn tempfolder(name: &str) -> std::path::PathBuf {
    let folder = std::env::temp_dir().join(format!("wayline-build-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a test folder");
    folder
}

#[test]
fn missing_house_numbers_are_worked_out_from_the_houses_that_are_mapped() {
    let folder = tempfolder("house-numbers");
    let extract = folder.join("test.osm.pbf");
    let step = 0.0002;
    let mut objects = Vec::new();
    // Santiago: a line of even numbers between two houses, one of them already mapped beside it.
    for (id, along, number) in [(1, 0.0, "2"), (2, 4.0, "10")] {
        objects.push(node(
            id,
            -70.65 + along * step,
            -33.45,
            &[
                ("addr:housenumber", number),
                ("addr:street", "Calle Larga"),
                ("addr:city", "Santiago"),
            ],
        ));
    }
    objects.push(node(
        3,
        -70.65 + 2.0 * step,
        -33.4501,
        &[("addr:housenumber", "6"), ("addr:street", "Calle Larga")],
    ));
    // Berlin: a plain gap on a street with houses at an even step.
    for (id, along, number) in [(10, 0.0, "11"), (11, 1.0, "13"), (12, 3.0, "17")] {
        objects.push(node(
            id,
            13.4 + along * step,
            52.5,
            &[
                ("addr:housenumber", number),
                ("addr:street", "Lindenstraße"),
            ],
        ));
    }
    objects.push(way(100, &[1, 2], &[("addr:interpolation", "even")]));
    support::write(&extract, &objects);
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    run_all(&[&stages::Addresses], &context, false).expect("the addresses");

    let found: Vec<Address> = fs::read_to_string(context.work.join(ADDRESSES_FILE))
        .expect("the addresses")
        .lines()
        .map(|line| serde_json::from_str(line).expect("an address"))
        .collect();
    let estimated: Vec<(&str, &str, Option<&str>, [f64; 2])> = found
        .iter()
        .filter(|address| address.id.starts_with(wayline_search::ESTIMATED_ID))
        .map(|address| {
            (
                address.house_number.as_str(),
                address.street.as_str(),
                address.city.as_deref(),
                address.point,
            )
        })
        .collect();
    assert_eq!(
        estimated,
        [
            ("4", "Calle Larga", Some("Santiago"), [-70.6498, -33.45]),
            ("8", "Calle Larga", Some("Santiago"), [-70.6494, -33.45]),
            ("15", "Lindenstraße", None, [13.4004, 52.5]),
        ]
    );
    assert_eq!(found.len(), 6 + 3, "every mapped house is still there");
    fs::remove_dir_all(folder).expect("cleaning up");
}
