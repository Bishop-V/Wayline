//! Joining and cutting areas, on two small neighbouring extracts. Needs `osmium`.

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    process::Command,
};

use osmpbf::{Element, ElementReader};
use wayline_build::areas::{OUTLINE_FILE, Room, Wanted, assemble, outline_rings, room_needed};

/// Whether `osmium` is here. CI installs it; elsewhere the tests that need it pass untried.
fn osmium() -> bool {
    let found = Command::new("osmium").arg("--version").output().is_ok();
    assert!(
        found || std::env::var_os("CI").is_none(),
        "CI must install osmium-tool"
    );
    found
}

fn node(id: i64, version: u32, lon: f64, lat: f64) -> String {
    format!(
        r#"<node id="{id}" version="{version}" timestamp="2026-01-0{version}T00:00:00Z" lat="{lat}" lon="{lon}"/>"#
    )
}

fn way(id: i64, refs: &[i64], tags: &[(&str, &str)]) -> String {
    let refs: String = refs.iter().map(|r| format!(r#"<nd ref="{r}"/>"#)).collect();
    let tags: String = tags
        .iter()
        .map(|(k, v)| format!(r#"<tag k="{k}" v="{v}"/>"#))
        .collect();
    format!(r#"<way id="{id}" version="1" timestamp="2026-01-01T00:00:00Z">{refs}{tags}</way>"#)
}

fn extract(path: &Path, objects: &[String]) {
    let xml = path.with_extension("osm");
    fs::write(
        &xml,
        format!(
            r#"<?xml version="1.0"?><osm version="0.6">{}</osm>"#,
            objects.concat()
        ),
    )
    .expect("write");
    let done = Command::new("osmium")
        .arg("cat")
        .arg(&xml)
        .arg("--overwrite")
        .arg("-o")
        .arg(path)
        .status()
        .expect("osmium");
    assert!(done.success());
    fs::remove_file(xml).expect("remove");
}

/// The ids and versions of the nodes, and the ids of the ways.
fn read(path: &Path) -> (BTreeMap<i64, i32>, Vec<i64>) {
    let mut nodes = BTreeMap::new();
    let mut ways = Vec::new();
    ElementReader::from_path(path)
        .expect("open")
        .for_each(|element| match element {
            Element::DenseNode(node) => {
                let version = node.info().map_or(0, |info| info.version());
                assert!(
                    nodes.insert(node.id(), version).is_none(),
                    "node {} twice",
                    node.id()
                );
            }
            Element::Node(node) => {
                let version = node.info().version().unwrap_or(0);
                assert!(
                    nodes.insert(node.id(), version).is_none(),
                    "node {} twice",
                    node.id()
                );
            }
            Element::Way(way) => ways.push(way.id()),
            Element::Relation(_) => {}
        })
        .expect("read");
    (nodes, ways)
}

fn wanted(name: &str, path: &str, city: Option<&str>) -> Wanted {
    Wanted {
        name: name.into(),
        path: path.into(),
        city: city.map(str::to_owned),
    }
}

fn square(west: f64, east: f64) -> String {
    format!("x\n1\n {west} 0\n {east} 0\n {east} 1\n {west} 1\nEND\nEND\n")
}

/// Two provinces that share a border at longitude 1, as two downloads from different days:
/// the road across it is in both, and one of its nodes has moved on in the second. The west
/// one has a town with a boundary.
fn neighbours(folder: &Path) {
    let road = way(10, &[2, 3], &[("highway", "primary")]);
    let boundary = way(11, &[5, 6, 7, 8, 5], &[]);
    let town = r#"<relation id="20" version="1" timestamp="2026-01-01T00:00:00Z"><member type="way" ref="11" role="outer"/><tag k="type" v="boundary"/><tag k="boundary" v="administrative"/><tag k="admin_level" v="8"/><tag k="name" v="Testville"/></relation>"#;
    let shop = |id, lon| {
        format!(
            r#"<node id="{id}" version="1" timestamp="2026-01-01T00:00:00Z" lat="0.5" lon="{lon}"><tag k="name" v="Shop {id}"/></node>"#
        )
    };
    extract(
        &folder.join("north-west.osm.pbf"),
        &[
            node(1, 1, 0.1, 0.5),
            node(2, 1, 0.9, 0.5),
            node(3, 1, 1.1, 0.5),
            node(5, 1, 0.2, 0.2),
            node(6, 1, 0.4, 0.2),
            node(7, 1, 0.4, 0.8),
            node(8, 1, 0.2, 0.8),
            shop(30, 0.3),
            shop(31, 0.7),
            road.clone(),
            boundary,
            town.to_owned(),
        ],
    );
    extract(
        &folder.join("north-east.osm.pbf"),
        &[
            node(2, 1, 0.9, 0.5),
            node(3, 2, 1.1, 0.6),
            node(4, 1, 1.9, 0.5),
            road,
            way(12, &[3, 4], &[("highway", "primary")]),
        ],
    );
    fs::write(folder.join("north-west.poly"), square(0.0, 1.0)).expect("write");
    fs::write(folder.join("north-east.poly"), square(1.0, 2.0)).expect("write");
}

fn files(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(folder)
        .expect("list")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    names.sort();
    names
}

#[test]
fn two_neighbours_join_into_one_with_the_border_once() {
    if !osmium() {
        return;
    }
    let folder = tempfolder("join");
    neighbours(&folder);
    let both = [
        wanted("West", "north/west", None),
        wanted("East", "north/east", None),
    ];
    let out = assemble(&both, &folder).expect("assembled");
    let (nodes, ways) = read(&out);
    assert_eq!(ways, [10, 11, 12]);
    assert_eq!(
        nodes[&3], 2,
        "the newer version of a border node is the one kept"
    );
    assert_eq!(nodes.len(), 10);
    assert_eq!(
        outline_rings(&folder.join(OUTLINE_FILE))
            .expect("outline")
            .len(),
        2
    );

    // Nothing changed, so the join is kept as it is.
    let made = fs::metadata(&out)
        .and_then(|meta| meta.modified())
        .expect("time");
    assemble(&both, &folder).expect("again");
    assert_eq!(
        fs::metadata(&out)
            .and_then(|meta| meta.modified())
            .expect("time"),
        made
    );

    // Down to one area: its own extract, and the join is gone.
    let one = assemble(&both[..1], &folder).expect("one");
    assert_eq!(one, folder.join("north-west.osm.pbf"));
    assert!(
        !files(&folder)
            .iter()
            .any(|name| name.starts_with("joined") || name.contains("east"))
    );
    fs::remove_dir_all(folder).expect("clean up");
}

#[test]
fn a_city_is_cut_out_of_its_province_and_joins_a_neighbour() {
    if !osmium() {
        return;
    }
    let folder = tempfolder("city");
    neighbours(&folder);
    let town = [wanted("Testville", "north/west", Some("Testville"))];
    let out = assemble(&town, &folder).expect("assembled");
    let (nodes, ways) = read(&out);
    assert!(
        nodes.contains_key(&30) && !nodes.contains_key(&31),
        "{nodes:?}"
    );
    assert_eq!(ways, [11]);
    assert_eq!(
        outline_rings(&folder.join(OUTLINE_FILE)).expect("outline")[0].len(),
        5
    );

    // Assembling the town alone removed the eastern files, so they are fetched again.
    neighbours(&folder);
    let with_east = [town[0].clone(), wanted("East", "north/east", None)];
    let (nodes, _) = read(&assemble(&with_east, &folder).expect("joined"));
    assert!(nodes.contains_key(&30) && nodes.contains_key(&4));

    // The province named whole has the city in it, so nothing is cut.
    let whole = [town[0].clone(), wanted("West", "north/west", None)];
    assert_eq!(
        assemble(&whole, &folder).expect("whole"),
        folder.join("north-west.osm.pbf")
    );

    let unknown = [wanted("Nowhere", "north/west", Some("Nowhere"))];
    neighbours(&folder);
    let error = format!(
        "{:#}",
        assemble(&unknown, &folder).expect_err("no boundary")
    );
    assert!(
        error.contains("no municipal boundary called Nowhere"),
        "{error}"
    );
    fs::remove_dir_all(folder).expect("clean up");
}

#[test]
fn room_for_the_join_is_asked_only_when_there_is_one_to_make() {
    if !osmium() {
        return;
    }
    let folder = tempfolder("room");
    neighbours(&folder);
    let both = [
        wanted("Testville", "north/west", Some("Testville")),
        wanted("East", "north/east", None),
    ];
    let size = |name: &str| fs::metadata(folder.join(name)).expect("size").len();
    let (west, east) = (size("north-west.osm.pbf"), size("north-east.osm.pbf"));
    let sizes = BTreeMap::from([
        ("north/west".to_owned(), Some(west)),
        ("north/east".to_owned(), Some(east)),
    ]);
    let join = 2 * (west + east);
    let only_join = Room {
        download: 0,
        total: join,
    };
    let nothing = Room {
        download: 0,
        total: 0,
    };

    // Downloaded, but neither cut nor joined yet.
    assert_eq!(room_needed(&both, &folder, &sizes), only_join);
    assemble(&both, &folder).expect("assembled");
    // As a scheduled sync finds it: nothing new, so no room is asked for.
    assert_eq!(room_needed(&both, &folder, &sizes), nothing);
    assert_eq!(
        room_needed(
            &both,
            &folder,
            &BTreeMap::from([("north/east".to_owned(), None)])
        ),
        nothing,
        "a server that doesn't say its size"
    );

    let changed = BTreeMap::from([
        ("north/west".to_owned(), Some(west)),
        ("north/east".to_owned(), Some(east + 1)),
    ]);
    assert_eq!(
        room_needed(&both, &folder, &changed),
        Room {
            download: east + 1,
            total: east + 1 + join + 2,
        }
    );

    for missing in ["joined.osm.pbf", "north-west-testville.osm.pbf"] {
        let kept = fs::read(folder.join(missing)).expect("read");
        fs::remove_file(folder.join(missing)).expect("remove");
        assert_eq!(room_needed(&both, &folder, &sizes), only_join, "{missing}");
        fs::write(folder.join(missing), kept).expect("put back");
        assemble(&both, &folder).expect("made again");
    }

    // A new copy of a province, the same size, makes the cut out of date.
    neighbours(&folder);
    assert_eq!(room_needed(&both, &folder, &sizes), only_join);
    fs::remove_dir_all(folder).expect("clean up");
}

fn tempfolder(name: &str) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("wayline-areas-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("create");
    folder
}
