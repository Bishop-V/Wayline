//! The `routing` and `transit` stages: Valhalla's and MOTIS's data, built with their own programs.

mod support;

use std::{collections::BTreeMap, fs, os::unix::fs::PermissionsExt as _, path::Path};

use support::node;
use wayline_build::{
    stage::{Context, Stage as _},
    stages::{
        ROUTING_CONFIG_FILE, Routing, RoutingPlan, TRANSIT_FOLDER, Transit, TransitPlan,
        routing::{existing_config, serve_config},
        transit::{ZONES_FILE, ZoneReport, motis_config, plain_feed_name},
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
fn valhalla_serves_a_graph_built_elsewhere_where_it_is() {
    let built = br#"{"mjolnir":{"tile_dir":"/data/valhalla","tile_extract":"/data/valhalla/tiles.tar"},"httpd":{}}"#;
    let config = existing_config(
        built,
        Path::new("/srv/valhalla/tiles.tar"),
        Path::new("/srv/valhalla/tiles"),
    )
    .expect("settings");
    assert_eq!(config["mjolnir"]["tile_extract"], "/srv/valhalla/tiles.tar");
    assert_eq!(config["mjolnir"]["tile_dir"], "/srv/valhalla/tiles");
}

#[test]
fn a_graph_built_elsewhere_reruns_the_stage_only_when_it_changes() {
    let folder = std::env::temp_dir().join(format!("wayline-graph-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let graph = folder.join("tiles.tar");
    fs::write(&graph, b"graph").expect("a graph");
    let context = Context {
        extract: folder.join("area.osm.pbf"),
        work: folder.join("work"),
    };
    let stage = Routing::new(RoutingPlan {
        listen: "127.0.0.1:8002".to_owned(),
        source: String::new(),
        graph: graph.display().to_string(),
    });
    assert_eq!(stage.tools(), ["valhalla_build_config"]);
    assert_eq!(
        stage.outputs(&context),
        [context.work_file(ROUTING_CONFIG_FILE)]
    );
    // The extract isn't read, and the large graph isn't hashed: only the request is.
    assert_eq!(
        stage.inputs(&context),
        [context.work_file("routing-request.json")]
    );
    stage.prepare(&context).expect("the request is written");
    let first = fs::read(context.work_file("routing-request.json")).expect("a request");
    stage.prepare(&context).expect("the request is written");
    let same = fs::read(context.work_file("routing-request.json")).expect("a request");
    assert_eq!(first, same);
    fs::write(&graph, b"a larger graph").expect("a new graph");
    stage.prepare(&context).expect("the request is written");
    let changed = fs::read(context.work_file("routing-request.json")).expect("a request");
    assert_ne!(first, changed);

    let missing = Routing::new(RoutingPlan {
        graph: folder.join("none.tar").display().to_string(),
        ..RoutingPlan::default()
    });
    assert!(missing.prepare(&context).is_err());
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn routing_and_transit_read_a_source_of_their_own() {
    let context = Context {
        extract: "/srv/area.osm.pbf".into(),
        work: "/srv/work".into(),
    };
    let routing = Routing::new(RoutingPlan {
        source: "/srv/continent.osm.pbf".to_owned(),
        ..RoutingPlan::default()
    });
    assert_eq!(
        routing.inputs(&context)[0],
        Path::new("/srv/continent.osm.pbf")
    );
    let downloaded = Routing::new(RoutingPlan {
        source: "https://example.org/continent.osm.pbf".to_owned(),
        ..RoutingPlan::default()
    });
    assert_eq!(
        downloaded.inputs(&context)[0],
        Path::new("/srv/work/routing-source/extract.osm.pbf")
    );
    let plain = Routing::new(RoutingPlan::default());
    assert_eq!(plain.inputs(&context)[0], Path::new("/srv/area.osm.pbf"));
    let transit = Transit::new(TransitPlan {
        motis: "motis".to_owned(),
        listen: "127.0.0.1:8097".to_owned(),
        feeds: BTreeMap::new(),
        source: "/srv/province.osm.pbf".to_owned(),
    });
    assert_eq!(
        transit.inputs(&context)[0],
        Path::new("/srv/province.osm.pbf")
    );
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
        source: String::new(),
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

#[test]
fn a_motis_with_old_zone_rules_gets_corrected_timetables() {
    use std::io::{Read as _, Write as _};
    use std::os::unix::fs::PermissionsExt as _;

    let folder = std::env::temp_dir().join(format!("wayline-oldzones-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("area.osm.pbf");
    support::write(&extract, &[node(1, 10.0, 50.0, &[])]);
    let feed = folder.join("feed.zip");
    let mut writer = zip::ZipWriter::new(fs::File::create(&feed).expect("a file"));
    writer
        .start_file("agency.txt", zip::write::SimpleFileOptions::default())
        .expect("an entry");
    writer
        .write_all(b"agency_id,agency_timezone\n1,America/Edmonton\n")
        .expect("written");
    writer.finish().expect("a zip");
    // A stand-in for motis that answers noon in Edmonton an hour late, as an old one does.
    let motis = folder.join("motis");
    fs::write(
        &motis,
        r#"#!/bin/sh
set -e
if [ "$1" = import ]; then mkdir data; exit; fi
while read -r _; do
  echo '{"stopTimes":[{"place":{"stopId":"p0_a","scheduledDeparture":"2026-12-26T19:00:00Z"}}]}'
done < queries.txt > responses.txt
"#,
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
        source: String::new(),
    });
    stage.prepare(&context).expect("the timetables are fetched");
    stage.run(&context).expect("the stage runs");
    let transit = context.work_file(TRANSIT_FOLDER);
    let report: ZoneReport =
        serde_json::from_slice(&fs::read(transit.join(ZONES_FILE)).expect("a report"))
            .expect("json");
    assert_eq!(report.corrected["America/Edmonton"], "Etc/GMT+6");
    assert!(report.uncorrected.is_empty());
    let zone_of = |path: &std::path::Path| {
        let mut archive =
            zip::ZipArchive::new(fs::File::open(path).expect("the zip")).expect("a zip");
        let mut text = String::new();
        archive
            .by_name("agency.txt")
            .expect("the entry")
            .read_to_string(&mut text)
            .expect("text");
        text
    };
    assert!(zone_of(&transit.join("bus.zip")).contains("Etc/GMT+6"));
    // The timetable as downloaded stays as it was, for the day MOTIS has the new rules.
    let kept = context.work_file("transit-feeds").join("bus.zip");
    assert!(zone_of(&kept).contains("America/Edmonton"));
    let _ = fs::remove_dir_all(&folder);
}
