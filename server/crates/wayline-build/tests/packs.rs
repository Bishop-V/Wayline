//! Cuts packs for two cities in different countries and looks inside them.
#![cfg(unix)]

mod support;

use std::{collections::BTreeSet, fs, io::Read as _, path::Path};

use sqlx::{Connection as _, Row as _, sqlite::SqliteConnection};
use support::{Object, node, way};
use wayline_build::{
    stage::{Context, Outcome, Stage, run_all},
    stages::{self, PackPlan, Packs, PacksPlan},
    tiles::{ArchiveInfo, Tile, write_pmtiles},
};
use wayline_model::PackPartKind;
use wayline_packs::Catalog;

/// Runs the test again as a program of its own with a `pmtiles` on PATH that copies the whole
/// archive, since only a program of its own can have another PATH.
fn with_pmtiles(test: &str) -> Option<std::path::PathBuf> {
    use std::os::unix::fs::PermissionsExt as _;

    if let Some(folder) = std::env::var_os("WAYLINE_PACKS_TEST_CHILD") {
        return Some(folder.into());
    }
    let folder = std::env::temp_dir().join(format!("wayline-packs-{test}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    let bin = folder.join("bin");
    fs::create_dir_all(&bin).expect("bin");
    let stub = bin.join("pmtiles");
    fs::write(
        &stub,
        format!(
            "#!/bin/sh\necho \"$@\" >> \"{}\"\nif [ \"$1\" = extract ]; then cp \"$2\" \"$3\"; fi\n",
            folder.join("asked").display()
        ),
    )
    .expect("a stub");
    fs::set_permissions(&stub, fs::Permissions::from_mode(0o755)).expect("a program");
    let old = std::env::var_os("PATH").unwrap_or_default();
    let path = std::env::join_paths(std::iter::once(bin).chain(std::env::split_paths(&old)))
        .expect("a PATH");
    let status = std::process::Command::new(std::env::current_exe().expect("this test"))
        .args(["--exact", test, "--nocapture"])
        .env("PATH", path)
        .env("WAYLINE_PACKS_TEST_CHILD", &folder)
        .status()
        .expect("the test runs");
    assert!(status.success(), "the test failed: {status}");
    let _ = fs::remove_dir_all(&folder);
    None
}

/// A square around a point, drawn as a closed way of nodes numbered from `first`.
fn square(
    objects: &mut Vec<Object>,
    id: i64,
    [lon, lat]: [f64; 2],
    reach: f64,
    tags: &[(&str, &str)],
) {
    let first = id * 10;
    for (number, [x, y]) in [[-1.0, -1.0], [1.0, -1.0], [1.0, 1.0], [-1.0, 1.0]]
        .into_iter()
        .enumerate()
    {
        let id = first + i64::try_from(number).expect("a small number");
        objects.push(node(id, lon + x * reach, lat + y * reach, &[]));
    }
    objects.push(way(
        id,
        &[first, first + 1, first + 2, first + 3, first],
        tags,
    ));
}

const NAIROBI: [f64; 2] = [36.82, -1.29];
const BERN: [f64; 2] = [7.44, 46.95];

fn extract(path: &Path, cafe: &str) {
    let mut objects = Vec::new();
    for (number, [lon, lat], country, city, cafe) in [
        (1, NAIROBI, "Kenya", "Nairobi", "Java Corner"),
        (2, BERN, "Switzerland", "Bern", cafe),
    ] {
        let area = |level| [("boundary", "administrative"), ("admin_level", level)];
        let [boundary, level] = area("2");
        square(
            &mut objects,
            number * 1000,
            [lon, lat],
            3.0,
            &[("name", country), boundary, level],
        );
        let [boundary, level] = area("8");
        square(
            &mut objects,
            number * 1000 + 1,
            [lon, lat],
            0.1,
            &[
                ("name", city),
                boundary,
                level,
                ("wikidata", if number == 1 { "Q3870" } else { "Q70" }),
            ],
        );
        objects.extend([
            node(
                number,
                lon + 0.01,
                lat,
                &[
                    ("name", cafe),
                    ("amenity", "cafe"),
                    ("addr:housenumber", "12"),
                    ("addr:street", "Main Road"),
                    ("opening_hours", "Mo-Fr 08:00-18:00"),
                    ("post_office:parcel_from", "DHL;yes"),
                ],
            ),
            // The city's own label, the same thing as its area.
            node(
                number + 10,
                lon,
                lat,
                &[
                    ("name", city),
                    ("place", "city"),
                    ("wikidata", if number == 1 { "Q3870" } else { "Q70" }),
                ],
            ),
            // In the country but outside the city.
            node(
                number + 20,
                lon + 1.0,
                lat,
                &[("name", "Far Café"), ("amenity", "cafe")],
            ),
            node(
                number + 30,
                lon + 0.02,
                lat,
                &[
                    ("addr:housenumber", "7"),
                    ("addr:street", "Müller Street"),
                    ("addr:city", city),
                ],
            ),
        ]);
    }
    support::write(path, &objects);
}

fn plan(packs: &[(&str, &str, PackPlan)]) -> PacksPlan {
    PacksPlan {
        archive: "world.pmtiles".into(),
        packs: packs
            .iter()
            .map(|(id, name, plan)| {
                (
                    (*id).to_owned(),
                    PackPlan {
                        name: (*name).to_owned(),
                        ..plan.clone()
                    },
                )
            })
            .collect(),
    }
}

fn area(id: &str) -> PackPlan {
    PackPlan {
        name: String::new(),
        areas: vec![id.to_owned()],
        bbox: None,
        max_zoom: Some(14),
    }
}

fn catalog(work: &Path) -> Catalog {
    let text = fs::read(work.join("packs/catalog.json")).expect("the list of packs");
    serde_json::from_slice(&text).expect("a list of packs")
}

/// Unpacks a pack's place database beside the packs and opens it.
async fn places_of(work: &Path, catalog: &Catalog, id: &str) -> SqliteConnection {
    let pack = catalog
        .packs
        .iter()
        .find(|pack| pack.pack.id == id)
        .expect("the pack");
    let part = pack
        .parts
        .iter()
        .find(|part| part.kind == PackPartKind::Places)
        .expect("places");
    let file = fs::File::open(work.join("packs/files").join(&part.file)).expect("the file");
    assert_eq!(part.size_bytes, file.metadata().expect("its size").len());
    let mut bytes = Vec::new();
    flate2::read::GzDecoder::new(file)
        .read_to_end(&mut bytes)
        .expect("it unpacks");
    assert_eq!(part.unpacked_bytes, Some(bytes.len() as u64));
    let path = work.join(format!("{id}.sqlite"));
    fs::write(&path, bytes).expect("unpacked");
    SqliteConnection::connect(&format!("sqlite://{}", path.display()))
        .await
        .expect("a database")
}

/// The names found for some words, best first.
async fn find(database: &mut SqliteConnection, words: &str) -> Vec<String> {
    sqlx::query(
        "SELECT coalesce(places.name, areas.name, addresses.house_number || ' ' || addresses.street)
         FROM search_text
         JOIN search_items ON search_items.id = search_text.rowid
         LEFT JOIN places ON search_items.kind = 'place' AND places.rowid = item
         LEFT JOIN areas ON search_items.kind = 'area' AND areas.rowid = item
         LEFT JOIN addresses ON search_items.kind = 'address' AND addresses.rowid = item
         WHERE search_text MATCH ? ORDER BY importance DESC, search_items.id",
    )
    .bind(words)
    .fetch_all(database)
    .await
    .expect("a search")
    .iter()
    .map(|row| row.get(0))
    .collect()
}

#[test]
fn packs_hold_their_own_area_and_keep_files_that_did_not_change() {
    let Some(folder) = with_pmtiles("packs_hold_their_own_area_and_keep_files_that_did_not_change")
    else {
        return;
    };
    let context = Context {
        extract: folder.join("test.osm.pbf"),
        work: folder.join("work"),
    };
    extract(&context.extract, "Café Bärengraben");
    write_pmtiles(
        &context.work_file("site/maps/basemap/world.pmtiles"),
        vec![Tile {
            z: 0,
            x: 0,
            y: 0,
            data: b"tile".to_vec(),
        }],
        &ArchiveInfo {
            min_zoom: 0,
            max_zoom: 15,
            bounds: [-180.0, -85.0, 180.0, 85.0],
            metadata: serde_json::json!({
                "planetiler:osm:osmosisreplicationtime": "2026-12-01T00:00:00Z"
            }),
        },
    )
    .expect("a basemap");
    for (name, contents) in [
        ("site/maps/fonts/Noto Sans Regular/0-255.pbf", "letters"),
        ("site/maps/sprites/light.png", "icons"),
    ] {
        let path = context.work_file(name);
        fs::create_dir_all(path.parent().expect("a folder")).expect("the folder");
        fs::write(path, contents).expect("a font or icon");
    }
    let packs = Packs::new(plan(&[
        ("nairobi", "Nairobi", area("osm:way:1001")),
        ("bern", "Bern", area("osm:way:2001")),
    ]));
    let run = |force| {
        let stages: [&dyn Stage; 5] = [
            &stages::Places,
            &stages::AdminAreas,
            &stages::Addresses,
            &stages::PlaceStore,
            &packs,
        ];
        run_all(&stages, &context, force).expect("the stages run")
    };
    run(false);
    let first = catalog(&context.work);
    let names: Vec<_> = first.packs.iter().map(|pack| &pack.pack.name).collect();
    assert_eq!(names, ["Bern", "Nairobi"]);
    let bern = &first.packs[0];
    assert_eq!(
        bern.pack.offers,
        [
            PackPartKind::Map,
            PackPartKind::MapAssets,
            PackPartKind::Places
        ]
    );
    let assets = &bern.parts[1];
    assert_eq!(assets, &first.packs[1].parts[1], "one file for every pack");
    let file = fs::File::open(context.work_file("packs/files").join(&assets.file)).expect("it");
    let names: Vec<String> = tar::Archive::new(flate2::read::GzDecoder::new(file))
        .entries()
        .expect("an archive")
        .map(|entry| {
            let entry = entry.expect("a file");
            entry.path().expect("a name").display().to_string()
        })
        .collect();
    assert_eq!(
        names,
        ["fonts/Noto Sans Regular/0-255.pbf", "sprites/light.png"]
    );
    assert_eq!(bern.coverage.coordinates[0][0].len(), 5, "a closed square");
    assert_eq!(bern.parts[0].data_date.as_deref(), Some("2026-12-01"));
    assert_eq!(
        bern.pack.size_bytes,
        bern.parts.iter().map(|part| part.size_bytes).sum::<u64>()
    );
    let asked = fs::read_to_string(folder.join("asked")).expect("pmtiles ran");
    assert!(asked.contains("--region="), "{asked}");
    assert!(asked.contains("--maxzoom=14"), "{asked}");

    let runtime = tokio::runtime::Runtime::new().expect("a runtime");
    runtime.block_on(async {
        for (id, city, country, cafe, other) in [
            ("bern", "Bern", "Switzerland", "Café Bärengraben", "java"),
            ("nairobi", "Nairobi", "Kenya", "Java Corner", "barengraben"),
        ] {
            let mut database = places_of(&context.work, &first, id).await;
            assert_eq!(find(&mut database, "cafe OR java").await, [cafe]);
            assert_eq!(find(&mut database, "dhl").await, [cafe], "by a courier");
            assert!(find(&mut database, "yes").await.is_empty());
            assert_eq!(
                find(&mut database, "main road").await,
                [cafe, "12 Main Road"]
            );
            assert!(find(&mut database, other).await.is_empty());
            assert_eq!(find(&mut database, "cafe").await.len(), 1, "by what it is");
            // The city is found once, as its area and not also as its label.
            assert_eq!(find(&mut database, "name : (ber* OR nai*)").await, [city]);
            assert_eq!(
                find(&mut database, "7 muller").await,
                ["7 Müller Street"],
                "an address, without its accent"
            );
            // A country keeps its name and not its outline, which reaches past the pack.
            let areas: Vec<(String, bool)> =
                sqlx::query_as("SELECT name, polygons <> '[]' FROM areas ORDER BY level")
                    .fetch_all(&mut database)
                    .await
                    .expect("areas");
            assert_eq!(
                areas,
                [(country.to_owned(), false), (city.to_owned(), true)]
            );
            database.close().await.expect("closed");

            // The server's own reader opens it.
            let store =
                wayline_places::PlaceStore::open(&context.work.join(format!("{id}.sqlite")))
                    .await
                    .expect("a place store");
            assert!(store.ping().await);
        }
    });

    // The web app's tests search these same files. WAYLINE_PACK_FIXTURES=<repository>/tests/fixtures
    // writes them again after a change to what a pack holds.
    if let Some(to) = std::env::var_os("WAYLINE_PACK_FIXTURES") {
        for pack in &first.packs {
            let part = pack
                .parts
                .iter()
                .find(|part| part.kind == PackPartKind::Places)
                .expect("places");
            fs::copy(
                context.work_file("packs/files").join(&part.file),
                Path::new(&to).join(format!("{}.sqlite.gz", pack.pack.id)),
            )
            .expect("a fixture");
        }
    }

    // Nothing changed, so even a forced run gives the same files.
    assert_eq!(run(true)[4], ("packs", Outcome::Ran));
    assert_eq!(catalog(&context.work), first);

    // One city's café gets a new name. The other city keeps its files, and both keep their maps.
    extract(&context.extract, "Café Aare");
    run(false);
    let second = catalog(&context.work);
    assert_eq!(second.packs[1].parts, first.packs[1].parts);
    assert_eq!(second.packs[1].pack.version, first.packs[1].pack.version);
    assert_eq!(second.packs[0].parts[..2], first.packs[0].parts[..2]);
    assert_ne!(second.packs[0].parts[2].file, first.packs[0].parts[2].file);
    assert_ne!(second.packs[0].pack.version, first.packs[0].pack.version);

    // Only the files the packs name are kept, with nothing left over from making them.
    let kept: BTreeSet<String> = fs::read_dir(context.work_file("packs/files"))
        .expect("the files")
        .map(|entry| {
            let name = entry.expect("a file").file_name();
            name.into_string().expect("a name")
        })
        .collect();
    let named: BTreeSet<String> = second
        .packs
        .iter()
        .flat_map(|pack| &pack.parts)
        .map(|part| part.file.clone())
        .collect();
    assert_eq!(kept, named);

    let missing = Packs::new(plan(&[("nowhere", "Nowhere", area("osm:relation:1"))]));
    let error = missing.run(&context).expect_err("no such area");
    assert!(format!("{error:#}").contains("osm:relation:1"), "{error:#}");
    assert_eq!(catalog(&context.work), second, "the last packs are kept");
}
