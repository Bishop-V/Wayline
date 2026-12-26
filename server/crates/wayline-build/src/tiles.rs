//! Vector tiles and PMTiles archives, as small as the build's map stages need: lines in one
//! layer, gzip-compressed tiles, and a PMTiles v3 archive with leaf directories when the root
//! wouldn't fit. The format follows the Node scripts that wrote these archives before, so the
//! web app reads them the same way.

use std::{collections::HashMap, fs, io::Write as _, path::Path};

use anyhow::Context as _;

use crate::stage::write_atomically;

/// Tile units across a tile.
pub const EXTENT: i32 = 4096;

/// Web Mercator, with the world from 0 to 1 on both axes.
pub fn project(lon: f64, lat: f64) -> (f64, f64) {
    let sin = (lat.clamp(-85.051_128_779_8, 85.051_128_779_8) * std::f64::consts::PI / 180.0).sin();
    (
        lon / 360.0 + 0.5,
        0.5 - ((1.0 + sin) / (1.0 - sin)).ln() / (4.0 * std::f64::consts::PI),
    )
}

/// The longitude of a Web Mercator x.
pub fn lon_of(x: f64) -> f64 {
    (x - 0.5) * 360.0
}

/// The latitude of a Web Mercator y.
pub fn lat_of(y: f64) -> f64 {
    (std::f64::consts::PI * (1.0 - 2.0 * y)).sinh().atan() * 180.0 / std::f64::consts::PI
}

/// Rounds as JavaScript's `Math.round` does, halves towards positive infinity, so tiles match
/// the ones the Node scripts wrote.
pub fn js_round(value: f64) -> f64 {
    (value + 0.5).floor()
}

/// Douglas-Peucker on x, y pairs, keeping both ends.
pub fn simplify(points: &[f64], tolerance: f64) -> Vec<f64> {
    let count = points.len() / 2;
    if count <= 2 {
        return points.to_vec();
    }
    let mut keep = vec![false; count];
    keep[0] = true;
    keep[count - 1] = true;
    let mut stack = vec![(0, count - 1)];
    let squared = tolerance * tolerance;
    while let Some((first, last)) = stack.pop() {
        let (ax, ay) = (points[first * 2], points[first * 2 + 1]);
        let (dx, dy) = (points[last * 2] - ax, points[last * 2 + 1] - ay);
        let length = dx * dx + dy * dy;
        let mut farthest = None;
        let mut distance = squared;
        for index in first + 1..last {
            let (mut px, mut py) = (points[index * 2] - ax, points[index * 2 + 1] - ay);
            if length > 0.0 {
                let t = ((px * dx + py * dy) / length).clamp(0.0, 1.0);
                px -= t * dx;
                py -= t * dy;
            }
            let away = px * px + py * py;
            if away > distance {
                distance = away;
                farthest = Some(index);
            }
        }
        if let Some(index) = farthest {
            keep[index] = true;
            stack.push((first, index));
            stack.push((index, last));
        }
    }
    (0..count)
        .filter(|index| keep[*index])
        .flat_map(|index| [points[index * 2], points[index * 2 + 1]])
        .collect()
}

/// Cuts a line in tile units (x, y pairs) to the square from `min` to `max`, giving the
/// pieces inside.
pub fn clip_line(points: &[f64], min: f64, max: f64) -> Vec<Vec<[f64; 2]>> {
    let mut pieces = Vec::new();
    let mut current: Vec<[f64; 2]> = Vec::new();
    let mut index = 0;
    while index + 3 < points.len() {
        let (x0, y0, x1, y1) = (
            points[index],
            points[index + 1],
            points[index + 2],
            points[index + 3],
        );
        index += 2;
        // Liang-Barsky.
        let (mut t0, mut t1) = (0.0_f64, 1.0_f64);
        let (dx, dy) = (x1 - x0, y1 - y0);
        let mut inside = true;
        for (p, q) in [
            (-dx, x0 - min),
            (dx, max - x0),
            (-dy, y0 - min),
            (dy, max - y0),
        ] {
            if p == 0.0 {
                if q < 0.0 {
                    inside = false;
                }
            } else {
                let r = q / p;
                if p < 0.0 {
                    if r > t1 {
                        inside = false;
                    } else if r > t0 {
                        t0 = r;
                    }
                } else if r < t0 {
                    inside = false;
                } else if r < t1 {
                    t1 = r;
                }
            }
            if !inside {
                break;
            }
        }
        if !inside {
            if !current.is_empty() {
                pieces.push(std::mem::take(&mut current));
            }
            continue;
        }
        if current.is_empty() {
            current.push([x0 + t0 * dx, y0 + t0 * dy]);
        }
        current.push([x0 + t1 * dx, y0 + t1 * dy]);
        if t1 < 1.0 {
            pieces.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        pieces.push(current);
    }
    pieces
}

/// One feature of a line layer: its property values by key index, and its lines in tile units.
#[derive(Debug, Clone)]
pub struct LineFeature {
    /// Values for the layer's keys, in the same order.
    pub values: Vec<String>,
    /// The lines, each at least two points.
    pub lines: Vec<Vec<[i32; 2]>>,
}

fn zigzag(value: i32) -> u32 {
    #[allow(clippy::cast_sign_loss, reason = "zigzag encoding")]
    let encoded = ((value << 1) ^ (value >> 31)) as u32;
    encoded
}

fn varint(out: &mut Vec<u8>, mut value: u64) {
    while value >= 0x80 {
        #[allow(clippy::cast_possible_truncation, reason = "the low seven bits")]
        out.push((value as u8 & 0x7f) | 0x80);
        value >>= 7;
    }
    #[allow(clippy::cast_possible_truncation, reason = "below 0x80")]
    out.push(value as u8);
}

fn field(out: &mut Vec<u8>, number: u64, wire: u64) {
    varint(out, (number << 3) | wire);
}

fn bytes_field(out: &mut Vec<u8>, number: u64, bytes: &[u8]) {
    field(out, number, 2);
    varint(out, bytes.len() as u64);
    out.extend_from_slice(bytes);
}

fn packed(out: &mut Vec<u8>, number: u64, values: &[u32]) {
    let mut body = Vec::new();
    for value in values {
        varint(&mut body, u64::from(*value));
    }
    bytes_field(out, number, &body);
}

/// One Mapbox Vector Tile with a single layer of line features, values shared between them.
pub fn encode_line_tile(layer: &str, keys: &[&str], features: &[LineFeature]) -> Vec<u8> {
    let mut values: Vec<&str> = Vec::new();
    let mut encoded = Vec::new();
    for feature in features {
        let mut tags = Vec::new();
        for (key, value) in feature.values.iter().enumerate() {
            let index = values
                .iter()
                .position(|known| *known == value)
                .unwrap_or_else(|| {
                    values.push(value);
                    values.len() - 1
                });
            #[allow(
                clippy::cast_possible_truncation,
                reason = "a handful of keys and values"
            )]
            tags.extend([key as u32, index as u32]);
        }
        let mut geometry = Vec::new();
        let (mut x, mut y) = (0, 0);
        for line in &feature.lines {
            geometry.extend([1 | (1 << 3), zigzag(line[0][0] - x), zigzag(line[0][1] - y)]);
            [x, y] = line[0];
            #[allow(clippy::cast_possible_truncation, reason = "tile lines are short")]
            geometry.push(2 | (((line.len() - 1) as u32) << 3));
            for point in &line[1..] {
                geometry.extend([zigzag(point[0] - x), zigzag(point[1] - y)]);
                [x, y] = *point;
            }
        }
        let mut message = Vec::new();
        packed(&mut message, 2, &tags);
        field(&mut message, 3, 0);
        varint(&mut message, 2);
        packed(&mut message, 4, &geometry);
        encoded.push(message);
    }
    let mut body = Vec::new();
    field(&mut body, 15, 0);
    varint(&mut body, 2);
    bytes_field(&mut body, 1, layer.as_bytes());
    for message in &encoded {
        bytes_field(&mut body, 2, message);
    }
    for key in keys {
        bytes_field(&mut body, 3, key.as_bytes());
    }
    for value in values {
        let mut message = Vec::new();
        bytes_field(&mut message, 1, value.as_bytes());
        bytes_field(&mut body, 4, &message);
    }
    field(&mut body, 5, 0);
    #[allow(clippy::cast_sign_loss, reason = "a positive constant")]
    varint(&mut body, EXTENT as u64);
    let mut tile = Vec::new();
    bytes_field(&mut tile, 3, &body);
    tile
}

/// Gzip, as the archive's tiles and directories are compressed.
pub fn gzip(bytes: &[u8]) -> anyhow::Result<Vec<u8>> {
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    encoder.write_all(bytes)?;
    Ok(encoder.finish()?)
}

/// A tile's id in a PMTiles archive: tiles of lower zooms first, then along a Hilbert curve.
pub fn tile_id(z: u8, x: u32, y: u32) -> u64 {
    let mut id: u64 = ((1_u64 << z) * (1_u64 << z) - 1) / 3;
    let (mut tx, mut ty) = (u64::from(x), u64::from(y));
    let mut step = if z == 0 { 0 } else { 1_u64 << (z - 1) };
    while step > 0 {
        let rx = tx & step;
        let ry = ty & step;
        id += ((3 * rx) ^ ry) * step;
        if ry == 0 {
            if rx != 0 {
                tx = step - 1 - (tx & (step - 1));
                ty = step - 1 - (ty & (step - 1));
            }
            std::mem::swap(&mut tx, &mut ty);
        }
        step >>= 1;
    }
    id
}

/// One tile for an archive: its place and its gzip-compressed vector tile.
#[derive(Debug, Clone)]
pub struct Tile {
    /// Zoom.
    pub z: u8,
    /// Column.
    pub x: u32,
    /// Row, from the top.
    pub y: u32,
    /// The compressed tile.
    pub data: Vec<u8>,
}

/// What goes in an archive's header beside the tiles.
#[derive(Debug, Clone)]
pub struct ArchiveInfo {
    /// Lowest zoom.
    pub min_zoom: u8,
    /// Highest zoom.
    pub max_zoom: u8,
    /// West, south, east, north, in degrees.
    pub bounds: [f64; 4],
    /// The archive's JSON metadata.
    pub metadata: serde_json::Value,
}

#[derive(Debug, Clone, Copy)]
struct Entry {
    tile_id: u64,
    offset: u64,
    length: u64,
    run_length: u64,
}

fn directory(entries: &[Entry]) -> anyhow::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    varint(&mut bytes, entries.len() as u64);
    let mut last = 0;
    for entry in entries {
        varint(&mut bytes, entry.tile_id - last);
        last = entry.tile_id;
    }
    for entry in entries {
        varint(&mut bytes, entry.run_length);
    }
    for entry in entries {
        varint(&mut bytes, entry.length);
    }
    for (index, entry) in entries.iter().enumerate() {
        let follows = index
            .checked_sub(1)
            .is_some_and(|before| entry.offset == entries[before].offset + entries[before].length);
        varint(&mut bytes, if follows { 0 } else { entry.offset + 1 });
    }
    gzip(&bytes)
}

/// The root directory, and leaf directories when the root alone would not fit in the first
/// 16 KiB.
fn directories(entries: &[Entry]) -> anyhow::Result<(Vec<u8>, Vec<u8>)> {
    let root = directory(entries)?;
    if root.len() <= 16384 - 127 {
        return Ok((root, Vec::new()));
    }
    let mut size = 4096;
    loop {
        let mut leaf_entries = Vec::new();
        let mut leaves = Vec::new();
        for chunk in entries.chunks(size) {
            let leaf = directory(chunk)?;
            leaf_entries.push(Entry {
                tile_id: chunk[0].tile_id,
                offset: leaves.len() as u64,
                length: leaf.len() as u64,
                run_length: 0,
            });
            leaves.extend(leaf);
        }
        let top = directory(&leaf_entries)?;
        if top.len() <= 16384 - 127 {
            return Ok((top, leaves));
        }
        size *= 2;
    }
}

/// Writes tiles as a PMTiles v3 archive, under a temporary name until it's whole. Identical
/// tiles share their bytes. Gives the number of tiles and the archive's size.
pub fn write_pmtiles(
    path: &Path,
    tiles: Vec<Tile>,
    info: &ArchiveInfo,
) -> anyhow::Result<(usize, u64)> {
    let mut sorted: Vec<(u64, Vec<u8>)> = tiles
        .into_iter()
        .map(|tile| (tile_id(tile.z, tile.x, tile.y), tile.data))
        .collect();
    sorted.sort_by_key(|(id, _)| *id);
    let mut entries: Vec<Entry> = Vec::new();
    let mut contents: HashMap<Vec<u8>, u64> = HashMap::new();
    let mut chunks: Vec<Vec<u8>> = Vec::new();
    let mut data_length = 0_u64;
    let addressed = sorted.len();
    for (id, data) in sorted {
        let length = data.len() as u64;
        let offset = match contents.get(&data) {
            Some(offset) => *offset,
            None => {
                let offset = data_length;
                data_length += length;
                contents.insert(data.clone(), offset);
                chunks.push(data);
                offset
            }
        };
        match entries.last_mut() {
            Some(last) if last.tile_id + last.run_length == id && last.offset == offset => {
                last.run_length += 1;
            }
            _ => entries.push(Entry {
                tile_id: id,
                offset,
                length,
                run_length: 1,
            }),
        }
    }
    let counts = [addressed as u64, entries.len() as u64, chunks.len() as u64];
    let size = assemble(path, &entries, counts, data_length, info, |file| {
        for chunk in &chunks {
            file.write_all(chunk)?;
        }
        Ok(())
    })?;
    Ok((addressed, size))
}

/// Writes the header and directories of an archive, then its tile data as `data` writes it.
/// Gives the archive's size.
fn assemble(
    path: &Path,
    entries: &[Entry],
    counts: [u64; 3],
    data_length: u64,
    info: &ArchiveInfo,
    data: impl FnOnce(&mut std::io::BufWriter<fs::File>) -> anyhow::Result<()>,
) -> anyhow::Result<u64> {
    let (root, leaves) = directories(entries)?;
    let meta = gzip(&serde_json::to_vec(&info.metadata)?)?;
    let root_offset = 127_u64;
    let meta_offset = root_offset + root.len() as u64;
    let leaf_offset = meta_offset + meta.len() as u64;
    let data_offset = leaf_offset + leaves.len() as u64;

    let mut header = Vec::with_capacity(127);
    header.extend_from_slice(b"PMTiles");
    header.push(3);
    for (offset, length) in [
        (root_offset, root.len() as u64),
        (meta_offset, meta.len() as u64),
        (leaf_offset, leaves.len() as u64),
        (data_offset, data_length),
    ] {
        header.extend_from_slice(&offset.to_le_bytes());
        header.extend_from_slice(&length.to_le_bytes());
    }
    for count in counts {
        header.extend_from_slice(&count.to_le_bytes());
    }
    // Clustered, gzip directories, gzip tiles, vector tiles.
    header.extend_from_slice(&[1, 2, 2, 1, info.min_zoom, info.max_zoom]);
    let e7 = |value: f64| {
        #[allow(
            clippy::cast_possible_truncation,
            reason = "degrees times 1e7 fit in i32"
        )]
        let scaled = js_round(value * 1e7) as i32;
        scaled.to_le_bytes()
    };
    let [west, south, east, north] = info.bounds;
    for value in [west, south, east, north] {
        header.extend_from_slice(&e7(value));
    }
    header.push(info.min_zoom);
    header.extend_from_slice(&e7(f64::midpoint(west, east)));
    header.extend_from_slice(&e7(f64::midpoint(south, north)));
    debug_assert_eq!(header.len(), 127);

    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder).with_context(|| format!("creating {}", folder.display()))?;
    }
    write_atomically(path, |part| {
        let mut file = std::io::BufWriter::new(fs::File::create(part)?);
        for piece in [&header, &root, &meta, &leaves] {
            file.write_all(piece)?;
        }
        data(&mut file)?;
        file.flush()?;
        Ok(())
    })?;
    Ok(data_offset + data_length)
}

/// Writes an archive a tile at a time, for one too large to hold in memory. Tiles come in order
/// of their ids; their data waits in a file beside the archive until the directories are known.
#[derive(Debug)]
pub struct TileWriter {
    path: std::path::PathBuf,
    spool: std::io::BufWriter<fs::File>,
    entries: Vec<Entry>,
    length: u64,
}

impl TileWriter {
    /// Starts the archive that will be written at `path`.
    pub fn create(path: &Path) -> anyhow::Result<Self> {
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder).with_context(|| format!("creating {}", folder.display()))?;
        }
        let spool = Self::spool_path(path);
        let file =
            fs::File::create(&spool).with_context(|| format!("creating {}", spool.display()))?;
        Ok(Self {
            path: path.to_owned(),
            spool: std::io::BufWriter::new(file),
            entries: Vec::new(),
            length: 0,
        })
    }

    fn spool_path(path: &Path) -> std::path::PathBuf {
        let mut spool = path.as_os_str().to_owned();
        spool.push(".tiles");
        spool.into()
    }

    /// Adds one gzip-compressed tile, whose id must be higher than the one before.
    pub fn add(&mut self, id: u64, data: &[u8]) -> anyhow::Result<()> {
        anyhow::ensure!(
            self.entries.last().is_none_or(|last| last.tile_id < id),
            "tiles are out of order"
        );
        self.spool.write_all(data)?;
        self.entries.push(Entry {
            tile_id: id,
            offset: self.length,
            length: data.len() as u64,
            run_length: 1,
        });
        self.length += data.len() as u64;
        Ok(())
    }

    /// Writes the archive. Gives the number of tiles and its size.
    pub fn finish(mut self, info: &ArchiveInfo) -> anyhow::Result<(usize, u64)> {
        self.spool.flush()?;
        let spool = Self::spool_path(&self.path);
        let count = self.entries.len() as u64;
        let size = assemble(
            &self.path,
            &self.entries,
            [count; 3],
            self.length,
            info,
            |file| {
                std::io::copy(&mut fs::File::open(&spool)?, file)?;
                Ok(())
            },
        )?;
        fs::remove_file(&spool).with_context(|| format!("removing {}", spool.display()))?;
        Ok((self.entries.len(), size))
    }
}

/// Zoom range and geographic bounds read from a PMTiles v3 header.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PmtilesHeader {
    /// Lowest zoom level in the archive.
    pub min_zoom: u8,
    /// Highest zoom level in the archive.
    pub max_zoom: u8,
    /// Bounds as `[west, south, east, north]` in degrees.
    pub bounds: [f64; 4],
}

/// Reads the 127-byte header of a PMTiles v3 archive without reading the rest of the file.
pub fn read_pmtiles_header(path: &Path) -> anyhow::Result<PmtilesHeader> {
    use std::io::Read as _;

    let mut file = fs::File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let mut header = [0_u8; 127];
    file.read_exact(&mut header)
        .with_context(|| format!("reading PMTiles header from {}", path.display()))?;
    anyhow::ensure!(
        &header[0..7] == b"PMTiles" && header[7] == 3,
        "{} is not a PMTiles v3 archive",
        path.display()
    );
    let e7 = |start: usize| {
        let bytes: [u8; 4] = header[start..start + 4].try_into().expect("4 bytes");
        f64::from(i32::from_le_bytes(bytes)) / 1e7
    };
    Ok(PmtilesHeader {
        min_zoom: header[100],
        max_zoom: header[101],
        bounds: [e7(102), e7(106), e7(110), e7(114)],
    })
}

/// Checks that every section a PMTiles v3 archive's header lists is inside the file, so a
/// half-copied archive isn't taken for a whole one. The tiles themselves aren't read.
pub fn check_pmtiles_complete(path: &Path) -> anyhow::Result<()> {
    use std::io::Read as _;

    read_pmtiles_header(path)?;
    let mut file = fs::File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let size = file.metadata()?.len();
    let mut header = [0_u8; 127];
    file.read_exact(&mut header)?;
    let number = |start: usize| {
        let bytes: [u8; 8] = header[start..start + 8].try_into().expect("8 bytes");
        u64::from_le_bytes(bytes)
    };
    // The root directory, the metadata, the leaf directories and the tiles: offset, then length.
    let end = [8, 24, 40, 56]
        .into_iter()
        .map(|at| number(at).saturating_add(number(at + 8)))
        .max()
        .unwrap_or(0);
    anyhow::ensure!(
        end <= size,
        "{} is cut short: its header lists {end} bytes and the file has {size}",
        path.display()
    );
    Ok(())
}

/// Reads the description a PMTiles v3 archive carries, such as who made it and when.
pub fn read_pmtiles_metadata(path: &Path) -> anyhow::Result<serde_json::Value> {
    use std::io::{Read as _, Seek as _, SeekFrom};

    /// Far more than any archive's description takes.
    const LIMIT: u64 = 16 << 20;
    read_pmtiles_header(path)?;
    let mut file = fs::File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let mut header = [0_u8; 127];
    file.read_exact(&mut header)?;
    let number = |start: usize| {
        let bytes: [u8; 8] = header[start..start + 8].try_into().expect("8 bytes");
        u64::from_le_bytes(bytes)
    };
    file.seek(SeekFrom::Start(number(24)))?;
    let stored = file.take(number(32).min(LIMIT));
    let mut text = Vec::new();
    // Compressed as the directories are: 1 is not at all, 2 is gzip.
    match header[97] {
        1 => stored.take(LIMIT).read_to_end(&mut text)?,
        2 => flate2::read::GzDecoder::new(stored)
            .take(LIMIT)
            .read_to_end(&mut text)?,
        other => anyhow::bail!("{}: compression {other} isn't read", path.display()),
    };
    serde_json::from_slice(&text).with_context(|| format!("the metadata of {}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::{
        ArchiveInfo, Tile, clip_line, js_round, read_pmtiles_header, read_pmtiles_metadata,
        simplify, tile_id, write_pmtiles,
    };

    #[test]
    fn tile_ids_follow_the_pmtiles_curve() {
        // Values from the PMTiles specification's examples.
        assert_eq!(tile_id(0, 0, 0), 0);
        assert_eq!(tile_id(1, 0, 0), 1);
        assert_eq!(tile_id(1, 0, 1), 2);
        assert_eq!(tile_id(1, 1, 1), 3);
        assert_eq!(tile_id(1, 1, 0), 4);
        assert_eq!(tile_id(2, 0, 0), 5);
        assert_eq!(tile_id(12, 3423, 1763), 19_078_479);
        // Checked against the pmtiles JavaScript library.
        assert_eq!(tile_id(3, 5, 2), 76);
        assert_eq!(tile_id(8, 200, 77), 73_582);
    }

    #[test]
    fn simplifies_and_clips_lines() {
        let line = [0.0, 0.0, 1.0, 0.01, 2.0, 0.0];
        assert_eq!(simplify(&line, 0.1), vec![0.0, 0.0, 2.0, 0.0]);
        assert_eq!(simplify(&line, 0.001), line.to_vec());
        let pieces = clip_line(&[-10.0, 5.0, 20.0, 5.0], 0.0, 10.0);
        assert_eq!(pieces, vec![vec![[0.0, 5.0], [10.0, 5.0]]]);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(2.5), 3.0);
    }

    #[test]
    fn pmtiles_header_round_trips() {
        let path = std::env::temp_dir().join(format!(
            "wayline-pmtiles-header-{}.pmtiles",
            std::process::id()
        ));
        let info = ArchiveInfo {
            min_zoom: 2,
            max_zoom: 11,
            bounds: [-12.5, 41.25, 4.75, 55.5],
            metadata: serde_json::json!({ "name": "test" }),
        };
        write_pmtiles(
            &path,
            vec![Tile {
                z: 2,
                x: 1,
                y: 1,
                data: b"tile".to_vec(),
            }],
            &info,
        )
        .expect("write pmtiles");
        assert_eq!(
            read_pmtiles_metadata(&path).expect("read metadata"),
            info.metadata
        );
        let header = read_pmtiles_header(&path).expect("read header");
        assert_eq!(header.min_zoom, 2);
        assert_eq!(header.max_zoom, 11);
        for (got, want) in header.bounds.iter().zip(info.bounds.iter()) {
            assert!((got - want).abs() < 1e-6, "got {got}, want {want}");
        }
        let _ = std::fs::remove_file(&path);
    }
}
