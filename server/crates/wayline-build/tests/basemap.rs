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
