//! The `routing` and `transit` stages: Valhalla's and MOTIS's data, built with their own programs.

mod support;

use std::{collections::BTreeMap, fs, os::unix::fs::PermissionsExt as _, path::Path};

use support::node;
use wayline_build::{
    stage::{Context, Stage as _},
    stages::{
        TRANSIT_FOLDER, Transit, TransitPlan,
        routing::serve_config,
        transit::{motis_config, plain_feed_name},
    },
};

#[test]
fn valhalla_reads_the_graph_through_current() {
    let built = br#"{"mjolnir":{"tile_dir":"/tmp/x/tiles","tile_extract":"/tmp/x/tiles.tar","concurrency":2},"httpd":{}}"#;
    let config = serve_config(built, Path::new("/srv/data/current")).expect("settings");
    assert_eq!(
        config["mjolnir"]["tile_extract"],
        "/srv/data/current/routing/tiles.tar"
    );
    assert_eq!(
        config["mjolnir"]["tile_dir"],
        "/srv/data/current/routing/tiles"
    );
    assert_eq!(config["mjolnir"]["concurrency"], 2);
    assert!(serve_config(b"{}", Path::new("/x")).is_err());
}

#[test]
fn motis_settings_name_each_timetable() {
    let feeds = BTreeMap::from([(
        "city-bus".to_owned(),
        "https://example.org/gtfs.zip".to_owned(),
    )]);
    let config = motis_config("127.0.0.1:8097", &feeds);
    assert!(
        config.starts_with("server:\n  host: 127.0.0.1\n  port: 8097\nosm: osm.pbf\n"),
        "{config}"
    );
    assert!(
        config.contains("  datasets:\n    city-bus:\n      path: city-bus.zip\n"),
        "{config}"
    );
    let streets = motis_config("[::1]:9000", &BTreeMap::new());
    assert!(streets.contains("host: ::1\n  port: 9000"), "{streets}");
    assert!(!streets.contains("timetable"), "{streets}");
    assert!(plain_feed_name("calgary_transit-1"));
    assert!(!plain_feed_name("../etc"));
}

#[test]
fn the_transit_stage_runs_motis_import_on_the_inputs() {
    let folder = std::env::temp_dir().join(format!("wayline-transit-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("area.osm.pbf");
    support::write(&extract, &[node(1, 10.0, 50.0, &[])]);
    let feed = folder.join("feed.zip");
    fs::write(&feed, b"timetable").expect("a timetable");
    // A stand-in for motis: it checks its inputs are beside it and makes a data folder.
    let motis = folder.join("motis");
    fs::write(
        &motis,
        "#!/bin/sh\nset -e\n[ \"$1\" = import ]\ntest -s osm.pbf && test -s bus.zip && grep -q 'path: bus.zip' config.yml\nmkdir data && echo ok > data/done\n",
    )
    .expect("a program");
    fs::set_permissions(&motis, fs::Permissions::from_mode(0o755)).expect("executable");
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    let stage = Transit::new(TransitPlan {
        motis: motis.display().to_string(),
        listen: "127.0.0.1:8097".to_owned(),
        feeds: BTreeMap::from([("bus".to_owned(), feed.display().to_string())]),
    });
    stage.prepare(&context).expect("the timetables are fetched");
    stage.run(&context).expect("the stage runs");
    let transit = context.work_file(TRANSIT_FOLDER);
    assert_eq!(
        fs::read_to_string(transit.join("data/done")).expect("data"),
        "ok\n"
    );
    assert!(transit.join("config.yml").is_file());
    assert!(!context.work_file("transit.part").exists());
    let _ = fs::remove_dir_all(&folder);
}
