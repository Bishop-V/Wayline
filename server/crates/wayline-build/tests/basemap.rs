//! The `basemap` stage: its settings as its input, the outlines it reads, and what it needs.

use std::fs;

use wayline_build::{
    stage::{Context, Stage as _},
    stages::{Basemap, BasemapPlan, basemap::outline_polygons},
};

fn plan(max_zoom: Option<u8>) -> BasemapPlan {
    BasemapPlan {
        source: "https://build.example.org/20261201.pmtiles".into(),
        archive: "area-20261201.pmtiles".into(),
        boundaries: Vec::new(),
        outline: None,
        bbox: Some([-10.0, 40.0, 5.0, 52.0]),
        max_zoom,
    }
}

#[test]
fn its_settings_are_its_input() {
    let folder = std::env::temp_dir().join(format!("wayline-basemap-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    let context = Context {
        extract: folder.join("unused.osm.pbf"),
        work: folder.join("work"),
    };
    let stage = Basemap::new(plan(Some(15)));
    stage.prepare(&context).expect("prepared");
    let [input] = stage.inputs(&context).try_into().expect("one input");
    let first = fs::read(&input).expect("the settings file");
    let written = fs::metadata(&input)
        .and_then(|meta| meta.modified())
        .expect("a time");
    // The same settings leave the file alone, so its hash isn't read again.
    std::thread::sleep(std::time::Duration::from_millis(20));
    stage.prepare(&context).expect("prepared again");
    assert_eq!(
        fs::metadata(&input)
            .and_then(|meta| meta.modified())
            .expect("a time"),
        written
    );
    // Other settings change it, so the stage runs again.
    Basemap::new(plan(Some(14)))
        .prepare(&context)
        .expect("prepared");
    assert_ne!(fs::read(&input).expect("the settings file"), first);

    assert_eq!(stage.tools(), ["pmtiles"]);
    let [output] = stage.outputs(&context).try_into().expect("one output");
    assert!(output.ends_with("site/maps/basemap/area-20261201.pmtiles"));
    assert_eq!(stage.release_files(&context), vec![output]);
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn reads_outlines_in_any_geojson_form() {
    let square = "[[[0,0],[1,0],[1,1],[0,1],[0,0]]]";
    let polygon = format!(r#"{{"type":"Polygon","coordinates":{square}}}"#);
    let multi = format!(r#"{{"type":"MultiPolygon","coordinates":[{square},{square}]}}"#);
    let feature = format!(r#"{{"type":"Feature","properties":{{}},"geometry":{multi}}}"#);
    let collection = format!(
        r#"{{"type":"FeatureCollection","features":[{feature},{{"type":"Feature","geometry":{polygon}}}]}}"#
    );
    for (text, count) in [(&polygon, 1), (&multi, 2), (&feature, 2), (&collection, 3)] {
        assert_eq!(
            outline_polygons(text.as_bytes()).expect("outlines").len(),
            count,
            "{text}"
        );
    }
    assert!(outline_polygons(br#"{"type":"Point","coordinates":[0,0]}"#).is_err());
    assert!(outline_polygons(b"not json").is_err());
}

fn write_test_pmtiles(path: &std::path::Path, min_zoom: u8, max_zoom: u8, bounds: [f64; 4]) {
    use wayline_build::tiles::{ArchiveInfo, Tile, write_pmtiles};

    write_pmtiles(
        path,
        vec![Tile {
            z: min_zoom,
            x: 0,
            y: 0,
            data: b"tile".to_vec(),
        }],
        &ArchiveInfo {
            min_zoom,
            max_zoom,
            bounds,
            metadata: serde_json::json!({ "name": "test-basemap" }),
        },
    )
    .expect("write test pmtiles");
}

#[test]
fn local_basemap_is_linked_when_it_already_fits() {
    let folder = std::env::temp_dir().join(format!("wayline-basemap-local-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("folder");
    let source = folder.join("region.pmtiles");
    write_test_pmtiles(&source, 0, 12, [-10.0, 40.0, 5.0, 52.0]);

    let context = Context {
        extract: folder.join("unused.osm.pbf"),
        work: folder.join("work"),
    };

    // No bbox/boundaries/max_zoom: no pmtiles tool needed, linked directly.
    let plain = Basemap::new(BasemapPlan {
        source: source.display().to_string(),
        archive: "region.pmtiles".into(),
        boundaries: Vec::new(),
        outline: None,
        bbox: None,
        max_zoom: None,
    });
    assert!(plain.tools().is_empty());
    assert_eq!(plain.inputs(&context).len(), 2);
    plain.run(&context).expect("link local basemap");
    let output = context.work_file("site/maps/basemap/region.pmtiles");
    assert!(output.is_file());
    assert_eq!(
        fs::metadata(&output).expect("out").len(),
        fs::metadata(&source).expect("src").len()
    );

    // Fits inside bbox and max_zoom: also linked directly without calling pmtiles.
    let fitting = Basemap::new(BasemapPlan {
        source: source.display().to_string(),
        archive: "fitting.pmtiles".into(),
        boundaries: Vec::new(),
        outline: None,
        bbox: Some([-12.0, 38.0, 8.0, 54.0]),
        max_zoom: Some(15),
    });
    assert!(fitting.tools().is_empty());
    fitting.run(&context).expect("link fitting basemap");
    assert!(
        context
            .work_file("site/maps/basemap/fitting.pmtiles")
            .is_file()
    );

    // Covers requested bbox (e.g., world or continent header bounds): linked directly without calling pmtiles.
    let wide_source = folder.join("continent.pmtiles");
    write_test_pmtiles(&wide_source, 0, 15, [-180.0, -85.0, 180.0, 85.0]);
    let covering = Basemap::new(BasemapPlan {
        source: wide_source.display().to_string(),
        archive: "covering.pmtiles".into(),
        boundaries: Vec::new(),
        outline: None,
        bbox: Some([-120.0, 45.0, -100.0, 60.0]),
        max_zoom: Some(15),
    });
    assert!(covering.tools().is_empty());
    covering.run(&context).expect("link covering basemap");
    assert!(
        context
            .work_file("site/maps/basemap/covering.pmtiles")
            .is_file()
    );

    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn local_basemap_that_is_cut_short_is_refused() {
    let folder = std::env::temp_dir().join(format!("wayline-basemap-short-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("folder");
    let source = folder.join("region.pmtiles");
    write_test_pmtiles(&source, 0, 12, [-10.0, 40.0, 5.0, 52.0]);
    let whole = fs::read(&source).expect("the archive");
    let context = Context {
        extract: folder.join("unused.osm.pbf"),
        work: folder.join("work"),
    };
    let stage = Basemap::new(BasemapPlan {
        source: source.display().to_string(),
        archive: "region.pmtiles".into(),
        boundaries: Vec::new(),
        outline: None,
        bbox: None,
        max_zoom: None,
    });

    // Without its last byte, and with its header alone.
    for length in [whole.len() - 1, 127] {
        fs::write(&source, &whole[..length]).expect("cut short");
        let error = stage.run(&context).expect_err("a cut archive");
        assert!(format!("{error:#}").contains("cut short"), "{error:#}");
        assert!(
            !context
                .work_file("site/maps/basemap/region.pmtiles")
                .exists()
        );
    }
    let _ = fs::remove_dir_all(&folder);
}

#[cfg(unix)]
#[test]
fn failed_extract_cleans_up_part_and_oversized_local_calls_pmtiles() {
    use std::os::unix::fs::PermissionsExt as _;

    if std::env::var_os("WAYLINE_BASEMAP_TEST_CHILD").is_none() {
        let folder =
            std::env::temp_dir().join(format!("wayline-basemap-stub-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        let bin = folder.join("bin");
        fs::create_dir_all(&bin).expect("bin");
        let marker = folder.join("pmtiles-called");
        let stub = bin.join("pmtiles");
        let script = format!(
            "#!/bin/sh\necho \"$@\" > \"{}\"\nif [ \"$1\" = \"extract\" ]; then\n  echo partial > \"$3\"\n  exit 1\nfi\nexit 0\n",
            marker.display()
        );
        fs::write(&stub, script).expect("write stub");
        fs::set_permissions(&stub, fs::Permissions::from_mode(0o755)).expect("chmod stub");

        let old_path = std::env::var_os("PATH").unwrap_or_default();
        let new_path = std::env::join_paths(
            std::iter::once(bin.clone()).chain(std::env::split_paths(&old_path)),
        )
        .expect("join PATH");
        let status = std::process::Command::new(std::env::current_exe().expect("current_exe"))
            .arg("--exact")
            .arg("failed_extract_cleans_up_part_and_oversized_local_calls_pmtiles")
            .arg("--nocapture")
            .env("PATH", new_path)
            .env("WAYLINE_BASEMAP_TEST_CHILD", &folder)
            .status()
            .expect("run child test");
        assert!(status.success(), "child test failed: {status}");
        let _ = fs::remove_dir_all(&folder);
        return;
    }

    let folder = std::path::PathBuf::from(
        std::env::var_os("WAYLINE_BASEMAP_TEST_CHILD").expect("child folder"),
    );
    let marker = folder.join("pmtiles-called");
    let source = folder.join("wide.pmtiles");
    write_test_pmtiles(&source, 0, 14, [-120.0, 20.0, -50.0, 65.0]);
    let context = Context {
        extract: folder.join("unused.osm.pbf"),
        work: folder.join("work"),
    };
    let stage = Basemap::new(BasemapPlan {
        source: source.display().to_string(),
        archive: "cut.pmtiles".into(),
        boundaries: Vec::new(),
        outline: None,
        bbox: Some([-10.0, 40.0, 5.0, 52.0]),
        max_zoom: Some(12),
    });

    let err = stage.run(&context).expect_err("stub extract should fail");
    assert!(err.to_string().contains("pmtiles extract failed"), "{err}");
    assert!(
        marker.is_file(),
        "expected oversized local source to invoke pmtiles"
    );
    let part = context.work_file("site/maps/basemap/cut.pmtiles.part");
    assert!(!part.exists(), "partial file should be removed on failure");
}
