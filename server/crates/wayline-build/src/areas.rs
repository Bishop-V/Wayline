//! Makes one extract out of the areas `[data] areas` names: downloads each province's extract,
//! cuts cities out of theirs, joins the parts with `osmium`, and writes the outline of the
//! whole as GeoJSON.

use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::OsStr,
    fs,
    path::{Path, PathBuf},
    process::Command,
};

use anyhow::Context as _;

use crate::{
    fetch::{content_length, download_cached, download_small},
    geometry::{Point, Shape, double_area},
    osm::read_where,
    stage::write_atomically,
};

/// Where the extracts are downloaded from.
const SOURCE: &str = "https://download.geofabrik.de";
/// The folder in the data folder's `inputs/` that holds the areas' files.
pub const AREAS_FOLDER: &str = "areas";
/// The outline of everything the areas cover, in [`AREAS_FOLDER`].
pub const OUTLINE_FILE: &str = "coverage.json";
/// The joined extract, in [`AREAS_FOLDER`].
const JOINED_FILE: &str = "joined.osm.pbf";
/// The largest `.poly` file accepted.
const POLY_LIMIT: usize = 64 << 20;
/// How far, in degrees, a simplified outline may stray. About a kilometre.
const TOLERANCE: f64 = 0.01;

/// One area to build.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wanted {
    /// Its name, for messages.
    pub name: String,
    /// The path of its province's extract on the download server.
    pub path: String,
    /// The city's name in OpenStreetMap; none for a whole province.
    pub city: Option<String>,
}

fn slug(text: &str) -> String {
    text.chars()
        .map(|c| {
            if c.is_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect()
}

fn mib(bytes: u64) -> u64 {
    bytes.div_ceil(1 << 20)
}

/// Stops when `folder`'s disk can't hold what a sync of `wanted` needs.
fn check_space(wanted: &[Wanted], folder: &Path) -> anyhow::Result<()> {
    crate::progress::emit(crate::progress::Event::StepStart {
        label: "Checking extract sizes and disk space",
        detail: None,
    });
    let mut sizes = BTreeMap::new();
    for area in wanted {
        if sizes.contains_key(&area.path) {
            continue;
        }
        crate::progress::emit(crate::progress::Event::StepUpdate { detail: &area.name });
        let url = format!("{SOURCE}/{}-latest.osm.pbf", area.path);
        let size = content_length(&url).unwrap_or_else(|error| {
            // A copy on disk may do; without one the download says what's wrong.
            tracing::warn!(%error, url, "couldn't ask for the download's size");
            None
        });
        if let Some(size) = size {
            tracing::info!(url, mib = mib(size), "extract");
        }
        sizes.insert(area.path.clone(), size);
    }
    let room = room_needed(wanted, folder, &sizes);
    let free = fs4::available_space(folder)
        .with_context(|| format!("asking how much room {} has", folder.display()))?;
    tracing::info!(
        download_mib = mib(room.download),
        needed_mib = mib(room.total),
        free_mib = mib(free),
        "the areas' downloads"
    );
    let summary = format!(
        "{} MiB to download, {} MiB free",
        mib(room.download),
        mib(free)
    );
    crate::progress::emit(crate::progress::Event::StepDone {
        label: "Checked extract sizes and disk space",
        detail: Some(&summary),
    });
    anyhow::ensure!(
        room.total <= free,
        "not enough room in {}: the areas need at least {} MiB ({} MiB of it to download) and {} MiB \
         is free. Free some space or name fewer areas",
        folder.display(),
        mib(room.total),
        mib(room.download),
        mib(free)
    );
    Ok(())
}

/// The disk space a sync of the areas needs before its stages, in bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Room {
    /// What is still to download.
    pub download: u64,
    /// That, and the room for cutting and joining when either has to be done.
    pub total: u64,
}

/// What a sync of `wanted` needs in `folder`, given each province's download size where its
/// server says. A cut or a join takes two more copies of the downloads, and counts only when a
/// download is new or changed, or what was made before is missing or out of date.
pub fn room_needed(
    wanted: &[Wanted],
    folder: &Path,
    sizes: &BTreeMap<String, Option<u64>>,
) -> Room {
    let (mut all, mut download) = (0, 0);
    for (path, size) in sizes {
        let have = fs::metadata(extract_file(folder, path))
            .map(|meta| meta.len())
            .ok();
        let size = size.or(have).unwrap_or(0);
        all += size;
        if have != Some(size) {
            download += size;
        }
    }
    let (whole, cities) = chosen(wanted);
    let makes_something = !cities.is_empty() || whole.len() > 1;
    let to_make = makes_something && (download > 0 || !is_made(wanted, folder));
    Room {
        download,
        total: download + if to_make { all * 2 } else { 0 },
    }
}

/// Where a city's cut, its boundary and what they were made from are kept.
struct CityFiles {
    extract: PathBuf,
    rings: PathBuf,
    from: PathBuf,
    province: PathBuf,
}

impl CityFiles {
    fn of(area: &Wanted, folder: &Path) -> Self {
        let name = slug(&format!("{}-{}", area.path, area.name));
        Self {
            extract: folder.join(format!("{name}.osm.pbf")),
            rings: folder.join(format!("{name}.rings.json")),
            from: folder.join(format!("{name}.from")),
            province: extract_file(folder, &area.path),
        }
    }

    fn is_current(&self) -> bool {
        self.extract.is_file()
            && self.rings.is_file()
            && made_from(&self.from, std::slice::from_ref(&self.province))
    }
}

/// Whether `record` says that what it stands beside was made from `files` as they are now.
fn made_from(record: &Path, files: &[PathBuf]) -> bool {
    stamp(files).is_ok_and(|now| fs::read_to_string(record).is_ok_and(|then| then == now))
}

fn join_is_current(folder: &Path, parts: &[PathBuf]) -> bool {
    folder.join(JOINED_FILE).is_file()
        && made_from(&folder.join(format!("{JOINED_FILE}.from")), parts)
}

/// Whether the cuts and the join made before still hold.
fn is_made(wanted: &[Wanted], folder: &Path) -> bool {
    let (whole, cities) = chosen(wanted);
    let mut parts: Vec<PathBuf> = whole
        .iter()
        .map(|path| extract_file(folder, path))
        .collect();
    for area in cities {
        let files = CityFiles::of(area, folder);
        if !files.is_current() {
            return false;
        }
        parts.push(files.extract);
    }
    parts.len() < 2 || join_is_current(folder, &parts)
}

/// The provinces built whole, and the cities cut out of the others.
fn chosen(wanted: &[Wanted]) -> (BTreeSet<&str>, Vec<&Wanted>) {
    let whole: BTreeSet<&str> = wanted
        .iter()
        .filter(|area| area.city.is_none())
        .map(|area| area.path.as_str())
        .collect();
    // A city that is in a province built whole is in it already.
    let cities = wanted
        .iter()
        .filter(|area| area.city.is_some() && !whole.contains(area.path.as_str()))
        .collect();
    (whole, cities)
}

fn extract_file(folder: &Path, path: &str) -> PathBuf {
    folder.join(format!("{}.osm.pbf", slug(path)))
}

/// Downloads and joins `wanted` inside `inputs`, and gives the extract to build from.
pub fn prepare(wanted: &[Wanted], inputs: &Path) -> anyhow::Result<PathBuf> {
    anyhow::ensure!(!wanted.is_empty(), "no areas to build");
    let folder = inputs.join(AREAS_FOLDER);
    fs::create_dir_all(&folder).with_context(|| format!("creating {}", folder.display()))?;
    download(wanted, &folder)?;
    assemble(wanted, &folder)
}

/// Downloads each province's extract, again only when it changed, and the outline of each one
/// built whole.
fn download(wanted: &[Wanted], folder: &Path) -> anyhow::Result<()> {
    let (whole, _) = chosen(wanted);
    let paths: BTreeSet<&str> = wanted.iter().map(|area| area.path.as_str()).collect();
    check_space(wanted, folder)?;

    for path in paths {
        let url = format!("{SOURCE}/{path}-latest.osm.pbf");
        let name = |ending| format!("{}{ending}", slug(path));
        download_cached(&url, folder, &name(".osm.pbf"), &name(".json"))?;
    }
    for path in whole {
        let url = format!("{SOURCE}/{path}.poly");
        let saved = folder.join(format!("{}.poly", slug(path)));
        match download_small(&url, POLY_LIMIT) {
            Ok(body) => write_atomically(&saved, |part| Ok(fs::write(part, &body)?))?,
            Err(error) if saved.is_file() => {
                tracing::warn!(%error, "using the outline downloaded before");
            }
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

/// Makes the extract to build from out of the files downloaded into `folder`: cuts the cities
/// out, joins the parts, writes the outline, and removes what other areas left there.
pub fn assemble(wanted: &[Wanted], folder: &Path) -> anyhow::Result<PathBuf> {
    let (whole, cities) = chosen(wanted);
    let mut keep = BTreeSet::from([OUTLINE_FILE.to_owned()]);
    for area in wanted {
        let name = slug(&area.path);
        keep.extend([".osm.pbf", ".json", ".poly"].map(|end| format!("{name}{end}")));
    }
    let mut parts = Vec::new();
    let mut outline = Vec::new();
    for path in &whole {
        parts.push(extract_file(folder, path));
        let saved = folder.join(format!("{}.poly", slug(path)));
        let text =
            fs::read_to_string(&saved).with_context(|| format!("reading {}", saved.display()))?;
        outline.extend(poly_rings(&text).with_context(|| format!("reading {}", saved.display()))?);
    }
    for area in cities {
        let city = area.city.as_deref().unwrap_or_default();
        let files = CityFiles::of(area, folder);
        let name = slug(&format!("{}-{}", area.path, area.name));
        keep.extend([".osm.pbf", ".rings.json", ".from"].map(|end| format!("{name}{end}")));
        if !files.is_current() {
            tracing::info!(city = area.name, "cutting the city out of its province");
            crate::progress::emit(crate::progress::Event::StepStart {
                label: "Cutting city extract",
                detail: Some(&area.name),
            });
            let found = cut_city(&files.province, city, &files.extract)
                .with_context(|| format!("cutting out {}", area.name))?;
            write_atomically(&files.rings, |part| {
                Ok(fs::write(part, serde_json::to_vec(&found)?)?)
            })?;
            fs::write(&files.from, stamp(std::slice::from_ref(&files.province))?)?;
            crate::progress::emit(crate::progress::Event::StepDone {
                label: "Cut city extract",
                detail: Some(&area.name),
            });
        }
        outline.extend(serde_json::from_slice::<Vec<Vec<Point>>>(&fs::read(
            &files.rings,
        )?)?);
        parts.push(files.extract);
    }

    let extract = match parts.as_slice() {
        [] => anyhow::bail!("no areas to build"),
        [one] => one.clone(),
        several => {
            let joined = folder.join(JOINED_FILE);
            let stamped = folder.join(format!("{JOINED_FILE}.from"));
            keep.extend([JOINED_FILE.to_owned(), format!("{JOINED_FILE}.from")]);
            if !join_is_current(folder, several) {
                tracing::info!(parts = several.len(), "joining the areas");
                let detail = format!("{} parts", several.len());
                crate::progress::emit(crate::progress::Event::StepStart {
                    label: "Joining area extracts",
                    detail: Some(&detail),
                });
                join(several, &joined)?;
                fs::write(&stamped, stamp(several)?)?;
                crate::progress::emit(crate::progress::Event::StepDone {
                    label: "Joined area extracts",
                    detail: Some(&detail),
                });
            }
            joined
        }
    };
    write_outline(&folder.join(OUTLINE_FILE), outline)?;

    // What the areas before these left behind. Releases keep their own files.
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        if entry
            .file_name()
            .to_str()
            .is_none_or(|name| !keep.contains(name))
        {
            fs::remove_file(entry.path())
                .with_context(|| format!("removing {}", entry.path().display()))?;
        }
    }
    Ok(extract)
}

/// What the files are now, to tell whether something made from them still holds.
fn stamp(files: &[PathBuf]) -> anyhow::Result<String> {
    let mut stamp = String::new();
    for file in files {
        let meta = fs::metadata(file).with_context(|| format!("reading {}", file.display()))?;
        stamp.push_str(&format!(
            "{} {} {:?}\n",
            file.display(),
            meta.len(),
            meta.modified()?
        ));
    }
    Ok(stamp)
}

fn osmium<I: AsRef<OsStr>>(args: impl IntoIterator<Item = I>) -> anyhow::Result<()> {
    let status = Command::new("osmium")
        .args(args)
        .arg("--overwrite")
        .status()
        .context("running osmium (from osmium-tool), which joins and cuts extracts")?;
    anyhow::ensure!(status.success(), "osmium failed: {status}");
    Ok(())
}

fn beside(path: &Path, ending: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(ending);
    PathBuf::from(name)
}

/// Joins extracts into `out`. An object in more than one of them is kept once, as its newest
/// version, so roads that cross from one to the next stay connected.
pub fn join(parts: &[PathBuf], out: &Path) -> anyhow::Result<()> {
    let merged = beside(out, ".merged.osm.pbf");
    let newest = beside(out, ".part.osm.pbf");
    let mut args: Vec<&OsStr> = vec!["merge".as_ref()];
    args.extend(parts.iter().map(|part| part.as_os_str()));
    args.extend(["-o".as_ref(), merged.as_os_str()]);
    let result = osmium(args)
        // Two downloads made on different days can hold two versions of a border object, and
        // `merge` keeps both. `time-filter` keeps the newest.
        .and_then(|()| {
            osmium([
                "time-filter".as_ref(),
                merged.as_os_str(),
                "-o".as_ref(),
                newest.as_os_str(),
            ])
        });
    let _ = fs::remove_file(&merged);
    if result.is_err() {
        let _ = fs::remove_file(&newest);
    }
    result?;
    fs::rename(&newest, out).with_context(|| format!("moving {} into place", out.display()))
}

/// Cuts the city called `name` out of `province` by its boundary, and gives the boundary's
/// outer rings.
pub fn cut_city(province: &Path, name: &str, out: &Path) -> anyhow::Result<Vec<Vec<Point>>> {
    let boundaries = beside(out, ".boundaries.osm.pbf");
    osmium([
        "tags-filter".as_ref(),
        province.as_os_str(),
        "r/boundary=administrative".as_ref(),
        "-o".as_ref(),
        boundaries.as_os_str(),
    ])?;
    // A municipality is at level 8 in most provinces and at 6 where it is its own county, as
    // Toronto is. The smallest unit of the name is the city; of two as small, the larger.
    let mut best: Option<(u8, f64, Vec<Vec<Point>>)> = None;
    let read = read_where(
        &boundaries,
        |tags| {
            tags.get("boundary").map(String::as_str) == Some("administrative")
                && [tags.get("name"), tags.get("name:en")]
                    .iter()
                    .any(|value| value.map(String::as_str) == Some(name))
        },
        |feature| {
            let level = feature
                .tags
                .get("admin_level")
                .and_then(|level| level.parse::<u8>().ok());
            let (Some(level @ 6..=8), Shape::Polygons(polygons)) = (level, feature.shape) else {
                return;
            };
            let rings: Vec<Vec<Point>> = polygons
                .into_iter()
                .filter_map(|polygon| polygon.into_iter().next())
                .collect();
            let area: f64 = rings.iter().map(|ring| double_area(ring)).sum();
            if best
                .as_ref()
                .is_none_or(|(l, a, _)| (level, area) > (*l, *a))
            {
                best = Some((level, area, rings));
            }
        },
    );
    let _ = fs::remove_file(&boundaries);
    read?;
    let (_, _, rings) = best.with_context(|| {
        format!(
            "the extract has no municipal boundary called {name}; name its province or territory instead"
        )
    })?;
    let polygon = beside(out, ".geojson");
    // `osmium` takes a polygon only as a Feature.
    let feature = serde_json::json!({ "type": "Feature", "geometry": geojson(&rings) });
    fs::write(&polygon, serde_json::to_vec(&feature)?)?;
    let part = beside(out, ".part.osm.pbf");
    let cut = osmium([
        "extract".as_ref(),
        "--strategy".as_ref(),
        "smart".as_ref(),
        "--polygon".as_ref(),
        polygon.as_os_str(),
        province.as_os_str(),
        "-o".as_ref(),
        part.as_os_str(),
    ]);
    let _ = fs::remove_file(&polygon);
    cut?;
    fs::rename(&part, out).with_context(|| format!("moving {} into place", out.display()))?;
    Ok(rings)
}

/// The outer rings of a `.poly` file, the outline format the extracts are cut with. Holes,
/// whose names start with `!`, don't change what is covered enough to matter.
pub fn poly_rings(text: &str) -> anyhow::Result<Vec<Vec<Point>>> {
    let mut lines = text.lines().map(str::trim).filter(|line| !line.is_empty());
    lines.next().context("an empty .poly file")?;
    let mut rings = Vec::new();
    while let Some(name) = lines.next() {
        if name == "END" {
            break;
        }
        let mut ring: Vec<Point> = Vec::new();
        loop {
            let line = lines.next().context("a ring without an END")?;
            if line == "END" {
                break;
            }
            let mut numbers = line.split_whitespace().map(str::parse::<f64>);
            let (Some(Ok(lon)), Some(Ok(lat))) = (numbers.next(), numbers.next()) else {
                anyhow::bail!("not a point: {line}");
            };
            ring.push([lon, lat]);
        }
        if ring.first() != ring.last() {
            ring.extend(ring.first().copied());
        }
        if !name.starts_with('!') && ring.len() >= 4 {
            rings.push(ring);
        }
    }
    anyhow::ensure!(!rings.is_empty(), "no outline in the .poly file");
    Ok(rings)
}

/// How far `point` is from the line through `a` and `b`, in degrees.
fn off_line([x, y]: Point, [ax, ay]: Point, [bx, by]: Point) -> f64 {
    let (dx, dy) = (bx - ax, by - ay);
    let length = dx.hypot(dy);
    if length == 0.0 {
        return (x - ax).hypot(y - ay);
    }
    ((x - ax) * dy - (y - ay) * dx).abs() / length
}

/// A ring with the points that add less than [`TOLERANCE`] left out (Douglas and Peucker).
fn simplify(ring: &[Point]) -> Vec<Point> {
    let mut keep = vec![false; ring.len()];
    let mut spans = vec![(0, ring.len().saturating_sub(1))];
    while let Some((from, to)) = spans.pop() {
        keep[from] = true;
        keep[to] = true;
        let farthest = (from + 1..to)
            .map(|i| (off_line(ring[i], ring[from], ring[to]), i))
            .max_by(|a, b| a.0.total_cmp(&b.0));
        if let Some((off, at)) = farthest
            && off > TOLERANCE
        {
            spans.push((from, at));
            spans.push((at, to));
        }
    }
    ring.iter()
        .zip(keep)
        .filter_map(|(point, kept)| kept.then_some(*point))
        .collect()
}

fn geojson(rings: &[Vec<Point>]) -> serde_json::Value {
    let polygons: Vec<[&Vec<Point>; 1]> = rings.iter().map(|ring| [ring]).collect();
    serde_json::json!({ "type": "MultiPolygon", "coordinates": polygons })
}

fn write_outline(path: &Path, rings: Vec<Vec<Point>>) -> anyhow::Result<()> {
    let rings: Vec<Vec<Point>> = rings
        .into_iter()
        .map(|ring| {
            let simple = simplify(&ring);
            // A ring smaller than the tolerance keeps its shape.
            if simple.len() >= 4 { simple } else { ring }
        })
        .collect();
    let text = serde_json::to_vec(&geojson(&rings))?;
    if fs::read(path).ok().as_deref() != Some(text.as_slice()) {
        write_atomically(path, |part| Ok(fs::write(part, &text)?))?;
    }
    Ok(())
}

/// The outer rings of an outline file as sync writes it.
pub fn outline_rings(path: &Path) -> anyhow::Result<Vec<Vec<Point>>> {
    #[derive(serde::Deserialize)]
    struct Outline {
        coordinates: Vec<Vec<Vec<Point>>>,
    }
    let bytes = fs::read(path).with_context(|| format!("reading {}", path.display()))?;
    let outline: Outline =
        serde_json::from_slice(&bytes).with_context(|| format!("reading {}", path.display()))?;
    Ok(outline
        .coordinates
        .into_iter()
        .filter_map(|polygon| polygon.into_iter().next())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_poly_file_gives_its_outer_rings_closed() {
        let text = "name\n1\n 0 0\n 2 0\n 2 2\n 0 2\nEND\n!2\n 1 1\n 1.5 1\n 1.5 1.5\nEND\nEND\n";
        let rings = poly_rings(text).expect("rings");
        assert_eq!(
            rings,
            vec![vec![
                [0.0, 0.0],
                [2.0, 0.0],
                [2.0, 2.0],
                [0.0, 2.0],
                [0.0, 0.0]
            ]]
        );
        assert!(poly_rings("name\n1\n 0 0\n").is_err());
    }

    #[test]
    fn simplifying_drops_points_on_a_straight_edge_only() {
        let ring = [
            [0.0, 0.0],
            [1.0, 0.001],
            [2.0, 0.0],
            [2.0, 2.0],
            [0.0, 2.0],
            [0.0, 0.0],
        ];
        assert_eq!(
            simplify(&ring),
            [[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]]
        );
    }
}
