//! Reading places out of an archive.

// Needs the fixture archives. The workspace's tests turn the feature on through the crates using them.
#![cfg(feature = "fixture")]

use wayline_basemap::{Basemap, Basemaps, fixture, fixture::Point};

fn point(node: u64, name: &'static str, lon: f64, lat: f64) -> Point<'static> {
    Point {
        node,
        name,
        kind: "cafe",
        lon,
        lat,
    }
}

fn release(name: &str, points: &[Point<'_>]) -> std::path::PathBuf {
    let folder =
        std::env::temp_dir().join(format!("wayline-basemap-{name}-{}", std::process::id()));
    let archive = folder.join("site/maps/basemap/test.pmtiles");
    fixture::write(&archive, [-10.0, -40.0, 30.0, 60.0], points).expect("an archive");
    folder
}

#[test]
fn places_are_read_from_the_middle_and_a_cut_area_says_so() {
    let folder = release(
        "read",
        &[
            point(1, "Far Café", 10.2, 50.0),
            point(2, "Near Café", 10.0, 50.0),
            point(3, "Elsewhere", 20.0, -30.0),
        ],
    );
    let map = Basemap::open(&folder.join("site/maps/basemap/test.pmtiles")).expect("opens");
    assert_eq!(map.bounds(), [-10.0, -40.0, 30.0, 60.0]);

    let all = map
        .pois([9.7, 49.9, 10.3, 50.1], 10_000, |_| true)
        .expect("reads");
    assert!(all.complete);
    assert_eq!(all.pois.len(), 2);
    let near = &all.pois[0];
    assert_eq!(
        (near.id.as_str(), near.name.as_str()),
        ("osm:node:2", "Near Café")
    );
    assert!((near.lon - 10.0).abs() < 1e-4 && (near.lat - 50.0).abs() < 1e-4);

    // One tile is the middle one only.
    let cut = map
        .pois([9.99, 49.99, 10.01, 50.01], 1, |_| true)
        .expect("reads");
    assert!(!cut.complete);

    let outside = map
        .pois([100.0, 10.0, 101.0, 11.0], 100, |_| true)
        .expect("reads");
    assert!(outside.complete && outside.pois.is_empty());
    let _ = std::fs::remove_dir_all(folder);
}

#[test]
fn the_release_beside_a_modules_data_is_used_unless_turned_off() {
    let folder = release("beside", &[point(1, "A", 0.0, 0.0)]);
    assert!(
        Basemaps::new("", Some(&folder))
            .expect("built")
            .get()
            .is_some()
    );
    assert!(
        Basemaps::new("off", Some(&folder))
            .expect("built")
            .get()
            .is_none()
    );
    assert!(Basemaps::new("", None).expect("built").get().is_none());
    assert!(Basemaps::new("/no/such.pmtiles", None).is_err());
    let _ = std::fs::remove_dir_all(folder);
}

#[test]
fn a_map_without_a_places_layer_is_not_read_for_places() {
    let folder =
        std::env::temp_dir().join(format!("wayline-basemap-layers-{}", std::process::id()));
    let path = folder.join("roads.pmtiles");
    fixture::write_layers(&path, [-180.0, -85.0, 180.0, 85.0], &["roads"]).expect("a basemap");
    assert!(Basemap::open(&path).is_err());
    fixture::write_layers(&path, [-180.0, -85.0, 180.0, 85.0], &["roads", "pois"])
        .expect("a basemap");
    assert!(Basemap::open(&path).is_ok());
    let _ = std::fs::remove_dir_all(folder);
}

#[test]
fn what_one_module_listed_another_can_open() {
    let search = Basemaps::new("off", None).expect("none");
    let places = Basemaps::new("off", None).expect("none");
    let found = wayline_basemap::Poi {
        id: "osm:node:4242424".to_owned(),
        name: "Lantern".to_owned(),
        english: None,
        kind: "cafe".to_owned(),
        lon: 1.0,
        lat: 2.0,
        cuisine: Vec::new(),
    };
    search.remember([&found]);
    assert_eq!(places.listed(&found.id), Some(found));
}

#[test]
fn a_damaged_map_is_logged_once_however_often_it_is_read() {
    let folder = release(
        "damaged",
        &[point(1, "One", 10.0, 50.0), point(2, "Two", 10.2, 50.0)],
    );
    let archive = folder.join("site/maps/basemap/test.pmtiles");
    let mut bytes = std::fs::read(&archive).expect("reads");
    // The header says where the tiles start; everything from there on is spoiled.
    let tiles = u64::from_le_bytes(bytes[56..64].try_into().expect("eight bytes"));
    let tiles = usize::try_from(tiles).expect("fits");
    bytes[tiles..].fill(0xff);
    std::fs::write(&archive, bytes).expect("writes");

    let log = folder.join("log");
    let file = std::sync::Arc::new(std::fs::File::create(&log).expect("a log"));
    let subscriber = tracing_subscriber::fmt().with_writer(file).finish();
    let map = Basemap::open(&archive).expect("opens");
    tracing::subscriber::with_default(subscriber, || {
        for _ in 0..3 {
            let found = map
                .pois([9.7, 49.9, 10.3, 50.1], 10_000, |_| true)
                .expect("the rest is still listed");
            assert!(!found.complete);
        }
    });
    let logged = std::fs::read_to_string(&log).expect("the log");
    assert_eq!(
        logged.matches("couldn't read a tile").count(),
        1,
        "{logged}"
    );
    let _ = std::fs::remove_dir_all(folder);
}

#[test]
fn concurrent_threads_read_distinct_tiles_without_corrupting_offsets() {
    let points = [
        point(1, "North Café", 10.0, 50.0),
        point(2, "East Café", 12.0, 50.0),
        point(3, "South Café", 10.0, 48.0),
        point(4, "West Café", 8.0, 50.0),
        point(5, "Far North Café", 10.0, 52.0),
        point(6, "Far East Café", 14.0, 50.0),
        point(7, "Far South Café", 10.0, 46.0),
        point(8, "Far West Café", 6.0, 50.0),
    ];
    let folder = release("concurrent", &points);
    let map = Basemap::open(&folder.join("site/maps/basemap/test.pmtiles")).expect("opens");
    let cases = [
        ([9.99, 49.99, 10.01, 50.01], "North Café"),
        ([11.99, 49.99, 12.01, 50.01], "East Café"),
        ([9.99, 47.99, 10.01, 48.01], "South Café"),
        ([7.99, 49.99, 8.01, 50.01], "West Café"),
        ([9.99, 51.99, 10.01, 52.01], "Far North Café"),
        ([13.99, 49.99, 14.01, 50.01], "Far East Café"),
        ([9.99, 45.99, 10.01, 46.01], "Far South Café"),
        ([5.99, 49.99, 6.01, 50.01], "Far West Café"),
    ];
    std::thread::scope(|scope| {
        for (bbox, expected) in cases {
            let map = &map;
            scope.spawn(move || {
                for _ in 0..8 {
                    let found = map.pois(bbox, 1_000, |_| true).expect("reads");
                    assert!(found.complete);
                    assert_eq!(found.pois.len(), 1);
                    assert_eq!(found.pois[0].name, expected);
                }
            });
        }
    });
    let _ = std::fs::remove_dir_all(folder);
}

#[test]
fn a_map_cut_across_the_180th_meridian_says_where_its_tiles_are() {
    let path = std::env::temp_dir().join(format!(
        "wayline-basemap-reach-{}.pmtiles",
        std::process::id()
    ));
    // Two columns side by side at the far west, and one at the far east, as an extract that runs
    // over the meridian has. Its box then goes all the way round.
    let cells = [(0, 20), (0, 21), (1, 20), (1, 21), (63, 20)];
    fixture::write_cells(&path, [-180.0, 3.0, 180.0, 85.0], 6, &cells).expect("an archive");
    let map = Basemap::open(&path).expect("opens");
    let boxes = map.reach();
    assert_eq!(boxes.len(), 2, "{boxes:?}");
    assert_eq!([boxes[0][0], boxes[0][2]], [-180.0, -168.75]);
    assert_eq!([boxes[1][0], boxes[1][2]], [174.375, 180.0]);
    assert!(boxes[0][1] > 48.9 && boxes[0][3] < 56.0, "{boxes:?}");
    // Paris is in neither.
    let inside = |[west, south, east, north]: &[f64; 4]| {
        (*west..*east).contains(&2.34) && (*south..*north).contains(&48.86)
    };
    assert!(!boxes.iter().any(inside));
    std::fs::remove_file(path).ok();

    // A map that doesn't run over it keeps the box it states.
    let folder = release("reach-plain", &[point(1, "Café", 10.0, 50.0)]);
    let map = Basemap::open(&folder.join("site/maps/basemap/test.pmtiles")).expect("opens");
    assert_eq!(map.reach(), vec![[-10.0, -40.0, 30.0, 60.0]]);
}
