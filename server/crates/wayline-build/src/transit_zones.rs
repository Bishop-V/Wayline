//! MOTIS carries its own copy of the time zone rules, which falls behind when a government changes
//! the clocks, and it reads no other. It turns a timetable's local times into instants as it
//! imports them, so a zone it has wrong puts every trip there an hour out.
//!
//! So the `transit` stage asks MOTIS what it makes of noon in each zone the timetables name, and
//! compares that with the system's rules. Where they differ, and the zone's offset stays the same
//! for as long as the data is built for, the copy of the timetable that MOTIS gets names a
//! fixed-offset zone instead, which every version of the rules agrees on. Once MOTIS has the new
//! rules the two agree, and nothing is changed.

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt::Write as _,
    fs::{self, File},
    io::{Read as _, Write as _},
    path::Path,
    process::Command,
};

use anyhow::{Context as _, bail};
use jiff::{Timestamp, ToSpan as _, civil::Date, tz::TimeZone};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

/// How many days of timetable MOTIS is asked to build.
pub const DAYS: i32 = 90;
/// The columns that name a time zone, by file.
const ZONE_FILES: [(&str, &str); 2] = [
    ("agency.txt", "agency_timezone"),
    ("stops.txt", "stop_timezone"),
];
/// The largest GTFS file read for its zones.
const TABLE_BYTES: u64 = 1 << 29;

/// A CSV field without its quotes or surrounding space.
fn bare(field: &str) -> &str {
    field.trim().trim_matches('"').trim()
}

fn table(archive: &mut ZipArchive<File>, name: &str) -> anyhow::Result<Option<String>> {
    let Some(index) = archive.index_for_name(name) else {
        return Ok(None);
    };
    let mut text = String::new();
    archive
        .by_index(index)?
        .take(TABLE_BYTES)
        .read_to_string(&mut text)
        .with_context(|| format!("reading {name}"))?;
    Ok(Some(text))
}

/// The time zones a GTFS timetable names.
pub fn feed_zones(feed: &Path) -> anyhow::Result<BTreeSet<String>> {
    let mut archive = ZipArchive::new(File::open(feed)?)?;
    let mut zones = BTreeSet::new();
    for (file, column) in ZONE_FILES {
        let Some(text) = table(&mut archive, file)? else {
            continue;
        };
        let mut lines = text.trim_start_matches('\u{feff}').lines();
        // Quoted fields with commas come before the zone in stops.txt, so the zone is found by
        // being a zone, once the file is known to have the column.
        if !lines
            .next()
            .is_some_and(|header| header.split(',').any(|name| bare(name) == column))
        {
            continue;
        }
        for field in lines.flat_map(|line| line.split(',')).map(bare) {
            if field.contains('/') && !zones.contains(field) && TimeZone::get(field).is_ok() {
                zones.insert(field.to_owned());
            }
        }
    }
    Ok(zones)
}

/// A copy of a timetable that names each zone in `replace` by its stand-in.
pub fn rewrite_feed(
    feed: &Path,
    target: &Path,
    replace: &BTreeMap<String, String>,
) -> anyhow::Result<()> {
    let mut archive = ZipArchive::new(File::open(feed)?)?;
    let mut writer = ZipWriter::new(File::create(target)?);
    for index in 0..archive.len() {
        let name = archive.by_index_raw(index)?.name()?.into_owned();
        if ZONE_FILES.iter().any(|(file, _)| *file == name) {
            let text = table(&mut archive, &name)?.unwrap_or_default();
            writer.start_file(&name, SimpleFileOptions::default())?;
            for line in text.split_inclusive('\n') {
                let body = line.trim_end_matches(['\r', '\n']);
                let fields: Vec<&str> = body
                    .split(',')
                    .map(|field| replace.get(bare(field)).map_or(field, String::as_str))
                    .collect();
                writer.write_all(fields.join(",").as_bytes())?;
                writer.write_all(&line.as_bytes()[body.len()..])?;
            }
        } else {
            writer.raw_copy_file(archive.by_index_raw(index)?)?;
        }
    }
    writer.finish()?;
    Ok(())
}

/// The fixed-offset zone that says the same as `zone` on every day from `from` for [`DAYS`], if
/// its offset is one whole number of hours throughout.
pub fn stand_in(zone: &str, from: Date) -> Option<String> {
    let rules = TimeZone::get(zone).ok()?;
    let mut offsets = BTreeSet::new();
    for day in 0..=DAYS {
        let noon = from.checked_add(day.days()).ok()?.at(12, 0, 0, 0);
        offsets.insert(
            noon.to_zoned_datetime(rules.clone())
                .ok()?
                .offset()
                .seconds(),
        );
    }
    let seconds = *offsets.first()?;
    if offsets.len() != 1 || seconds % 3600 != 0 {
        return None;
    }
    // The names count hours west of Greenwich, so their sign is the other way round.
    Some(match seconds / 3600 {
        0 => "Etc/UTC".to_owned(),
        hours => format!("Etc/GMT{:+}", -hours),
    })
}

/// Whether an instant that MOTIS says is noon in `zone` isn't noon there.
pub fn differs(zone: &str, noon: Timestamp) -> anyhow::Result<bool> {
    let local = noon.to_zoned_datetime(TimeZone::get(zone)?);
    Ok((local.hour(), local.minute()) != (12, 0))
}

fn motis_run(motis: &Path, folder: &Path, arguments: &[&str]) -> anyhow::Result<()> {
    let output = Command::new(motis)
        .args(arguments)
        .current_dir(folder)
        .output()
        .with_context(|| format!("running motis {}", arguments[0]))?;
    if !output.status.success() {
        bail!("motis {} failed: {}", arguments[0], output.status);
    }
    Ok(())
}

/// A timetable in `zone` with one departure at noon every day, from the stop `a`.
fn write_probe(target: &Path, zone: &str, index: usize, from: Date) -> anyhow::Result<()> {
    // Far enough apart that no two feeds' stops are joined.
    let lat = f64::from(u16::try_from(index % 100)?) / 2.0;
    let lon = f64::from(u16::try_from(index / 100)?);
    let tables = [
        (
            "agency.txt",
            format!("agency_id,agency_name,agency_url,agency_timezone\nz,Zone,https://example.org,{zone}\n"),
        ),
        (
            "stops.txt",
            format!("stop_id,stop_name,stop_lat,stop_lon\na,A,{lat},{lon}\nb,B,{lat},{}\n", lon + 0.01),
        ),
        (
            "routes.txt",
            "route_id,agency_id,route_short_name,route_type\nr,z,1,3\n".to_owned(),
        ),
        ("trips.txt", "route_id,service_id,trip_id\nr,all,t\n".to_owned()),
        (
            "stop_times.txt",
            "trip_id,arrival_time,departure_time,stop_id,stop_sequence\nt,12:00:00,12:00:00,a,1\nt,12:10:00,12:10:00,b,2\n"
                .to_owned(),
        ),
        (
            "calendar.txt",
            format!(
                "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nall,1,1,1,1,1,1,1,{},{}\n",
                from.checked_sub(1.day())?.strftime("%Y%m%d"),
                from.checked_add((DAYS + 1).days())?.strftime("%Y%m%d"),
            ),
        ),
    ];
    let mut writer = ZipWriter::new(File::create(target)?);
    for (name, text) in tables {
        writer.start_file(name, SimpleFileOptions::default())?;
        writer.write_all(text.as_bytes())?;
    }
    writer.finish()?;
    Ok(())
}

/// The zones MOTIS has wrong on any week of the data from `from`, asked in the folder `work`.
pub fn wrong_in_motis(
    motis: &Path,
    zones: &BTreeSet<String>,
    from: Date,
    work: &Path,
) -> anyhow::Result<BTreeSet<String>> {
    if zones.is_empty() {
        return Ok(BTreeSet::new());
    }
    let zones: Vec<&String> = zones.iter().collect();
    let _ = fs::remove_dir_all(work);
    fs::create_dir_all(work)?;
    // MOTIS takes one zone for a whole timetable, so each zone gets its own.
    let mut config = format!("timetable:\n  first_day: {from}\n  num_days: {DAYS}\n  datasets:\n");
    for (index, zone) in zones.iter().enumerate() {
        write_probe(&work.join(format!("p{index}.zip")), zone, index, from)?;
        let _ = write!(config, "    p{index}:\n      path: p{index}.zip\n");
    }
    fs::write(work.join("config.yml"), config)?;
    let mut queries = String::new();
    let mut asked = 0;
    for week in (1..DAYS - 1).step_by(7) {
        let day = from.checked_add(week.days())?;
        for index in 0..zones.len() {
            let _ = writeln!(
                queries,
                "/api/v5/stoptimes?stopId=p{index}_a&time={day}T00:00:00Z&n=1"
            );
            asked += 1;
        }
    }
    fs::write(work.join("queries.txt"), queries)?;
    motis_run(motis, work, &["import"])?;
    motis_run(
        motis,
        work,
        &[
            "batch",
            "-d",
            "data",
            "-q",
            "queries.txt",
            "-r",
            "responses.txt",
        ],
    )?;

    let mut wrong = BTreeSet::new();
    let mut answered = 0;
    for line in fs::read_to_string(work.join("responses.txt"))?.lines() {
        let answer: serde_json::Value = serde_json::from_str(line)?;
        let place = &answer["stopTimes"][0]["place"];
        let index = place["stopId"]
            .as_str()
            .and_then(|id| id.strip_prefix('p')?.strip_suffix("_a"))
            .and_then(|index| index.parse::<usize>().ok());
        let (Some(zone), Some(noon)) = (
            index.and_then(|index| zones.get(index)),
            place["scheduledDeparture"].as_str(),
        ) else {
            continue;
        };
        answered += 1;
        if differs(zone, noon.parse()?)? {
            wrong.insert((*zone).clone());
        }
    }
    let _ = fs::remove_dir_all(work);
    if answered != asked {
        bail!("motis batch answered {answered} of {asked} questions");
    }
    Ok(wrong)
}
