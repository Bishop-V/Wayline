//! MOTIS with old time zone rules, and the timetables corrected for it.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{Read as _, Write as _},
    path::{Path, PathBuf},
};

use wayline_build::transit_zones::{differs, feed_zones, rewrite_feed, stand_in};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

fn folder(name: &str) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("wayline-zones-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    folder
}

fn write_feed(path: &Path, files: &[(&str, &str)]) {
    let mut writer = ZipWriter::new(File::create(path).expect("a file"));
    for (name, text) in files {
        writer
            .start_file(*name, SimpleFileOptions::default())
            .expect("an entry");
        writer.write_all(text.as_bytes()).expect("written");
    }
    writer.finish().expect("a zip");
}

fn entry(path: &Path, name: &str) -> String {
    let mut archive = ZipArchive::new(File::open(path).expect("the zip")).expect("a zip");
    let mut text = String::new();
    archive
        .by_name(name)
        .expect("the entry")
        .read_to_string(&mut text)
        .expect("text");
    text
}

#[test]
fn a_timetable_s_zones_are_found_and_renamed() {
    let folder = folder("rename");
    let feed = folder.join("feed.zip");
    write_feed(
        &feed,
        &[
            (
                "agency.txt",
                "\u{feff}agency_id,agency_name,agency_timezone\r\n1,\"Buses, Inc\",\"America/Edmonton\"\r\n",
            ),
            (
                "stops.txt",
                "stop_id,stop_name,stop_timezone\na,King/Queen,America/Edmonton\nb,B,America/Toronto\nc,C,\n",
            ),
            (
                "routes.txt",
                "route_id,route_long_name\nr,America/Edmonton\n",
            ),
        ],
    );
    assert_eq!(
        feed_zones(&feed).expect("zones"),
        BTreeSet::from(["America/Edmonton".to_owned(), "America/Toronto".to_owned()])
    );
    let renamed = folder.join("renamed.zip");
    let replace = BTreeMap::from([("America/Edmonton".to_owned(), "Etc/GMT+6".to_owned())]);
    rewrite_feed(&feed, &renamed, &replace).expect("rewritten");
    assert_eq!(
        entry(&renamed, "agency.txt"),
        "\u{feff}agency_id,agency_name,agency_timezone\r\n1,\"Buses, Inc\",Etc/GMT+6\r\n"
    );
    assert_eq!(
        entry(&renamed, "stops.txt"),
        "stop_id,stop_name,stop_timezone\na,King/Queen,Etc/GMT+6\nb,B,America/Toronto\nc,C,\n"
    );
    // Other tables are copied as they are, whatever they say.
    assert_eq!(
        entry(&renamed, "routes.txt"),
        "route_id,route_long_name\nr,America/Edmonton\n"
    );
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn only_a_zone_with_one_whole_offset_has_a_stand_in() {
    let winter = "2026-12-01".parse().expect("a date");
    assert_eq!(
        stand_in("America/Edmonton", winter).as_deref(),
        Some("Etc/GMT+6")
    );
    assert_eq!(
        stand_in("America/Vancouver", winter).as_deref(),
        Some("Etc/GMT+7")
    );
    assert_eq!(stand_in("Asia/Tokyo", winter).as_deref(), Some("Etc/GMT-9"));
    assert_eq!(
        stand_in("Africa/Abidjan", winter).as_deref(),
        Some("Etc/UTC")
    );
    // Toronto and London still change their clocks, in March; India is half an hour off.
    let spring = "2027-02-01".parse().expect("a date");
    assert_eq!(stand_in("America/Toronto", spring), None);
    assert_eq!(stand_in("Europe/London", spring), None);
    assert_eq!(stand_in("Asia/Kolkata", winter), None);
}

#[test]
fn noon_an_hour_out_is_noticed() {
    let at = |text: &str| text.parse().expect("an instant");
    assert!(!differs("America/Edmonton", at("2026-12-26T18:00:00Z")).expect("a zone"));
    assert!(differs("America/Edmonton", at("2026-12-26T19:00:00Z")).expect("a zone"));
    assert!(!differs("America/Toronto", at("2026-12-26T17:00:00Z")).expect("a zone"));
    assert!(!differs("America/Toronto", at("2027-07-10T16:00:00Z")).expect("a zone"));
}
