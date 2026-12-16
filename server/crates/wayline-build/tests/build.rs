//! Builds a small extract from places on several continents and checks what each stage wrote.

mod support;

use std::{collections::BTreeMap, fs, path::Path};

use sqlx::{Connection as _, Row as _, sqlite::SqliteConnection};
use support::{node, relation, way};
use wayline_build::{
    place::Place,
    stage::{Context, Outcome, run_all},
    stages::{self, PLACE_STORE_FILE, PLACE_STORE_SCHEMA_VERSION, PLACES_FILE},
};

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
        vec![("places", Outcome::Ran), ("place-store", Outcome::Ran)]
    );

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
            ("place-store", Outcome::Skipped)
        ]
    );

    // A missing output reruns its stage, and only its stage.
    fs::remove_file(context.work.join(PLACE_STORE_FILE)).expect("removing the store");
    let after = run_all(&stages::all(), &context, false).expect("the third build");
    assert_eq!(
        after,
        vec![("places", Outcome::Skipped), ("place-store", Outcome::Ran)]
    );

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
        vec![("places", Outcome::Ran), ("place-store", Outcome::Ran)]
    );
    assert_eq!(read_places(&context.work).len(), 1);

    // A stage record that can't be read means every stage runs again.
    fs::write(context.work.join("stages.json"), "not json").expect("spoiling the record");
    let spoiled = run_all(&stages::all(), &context, false).expect("the fifth build");
    assert_eq!(
        spoiled,
        vec![("places", Outcome::Ran), ("place-store", Outcome::Ran)]
    );
}

fn tempfolder(name: &str) -> std::path::PathBuf {
    let folder = std::env::temp_dir().join(format!("wayline-build-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a test folder");
    folder
}
