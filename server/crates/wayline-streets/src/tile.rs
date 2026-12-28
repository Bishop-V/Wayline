//! Reads the streets out of the basemap's vector tiles and writes the shapes as one.

use std::collections::HashMap;

use anyhow::Context as _;

use crate::{
    Crossing, Line, Path, Point, Shape, Shapes, Street, Ways,
    plane::{intersection, ring_area},
};

/// The basemap's closest zoom, which the streets are read from.
pub const BASEMAP_ZOOM: u8 = 15;
/// The zoom of the tiles written: fine enough that a unit is a pixel at the closest zoom.
pub const ZOOM: u8 = 16;
/// Units across a written tile.
const EXTENT: f64 = 8192.0;
/// How far, in metres, a tile's shapes depend on what is around it.
pub const MARGIN: f64 = 60.0;
const CIRCUMFERENCE: f64 = 40_075_016.686;
/// `roadWidth` of `src/map-detail.ts`, in pixels at zoom 18.
const PIXELS: [(&str, f64); 4] = [
    ("local", 36.0),
    ("major", 60.0),
    ("highway", 62.0),
    ("service", 24.0),
];

/// Where a written tile is, and how to turn places on the map into metres around its middle.
#[derive(Debug, Clone, Copy)]
pub struct Frame {
    x: u32,
    y: u32,
    /// Metres on the ground across the tile.
    size: f64,
}

impl Frame {
    /// The tile at zoom [`ZOOM`].
    pub fn new(x: u32, y: u32) -> Self {
        let across = f64::from(1_u32 << ZOOM);
        let north = std::f64::consts::PI * (1.0 - 2.0 * (f64::from(y) + 0.5) / across);
        let cos = 1.0 / north.cosh();
        Self {
            x,
            y,
            size: CIRCUMFERENCE * cos / across,
        }
    }
    /// Metres from the middle of the tile, for a place in fractions of the world.
    pub fn metres(self, [x, y]: Point) -> Point {
        let across = f64::from(1_u32 << ZOOM);
        [
            (x * across - f64::from(self.x) - 0.5) * self.size,
            -(y * across - f64::from(self.y) - 0.5) * self.size,
        ]
    }
    fn pixels(self, name: &str) -> f64 {
        let pixels = PIXELS
            .iter()
            .find(|(n, _)| *n == name)
            .map_or(0.0, |(_, p)| *p);
        // A tile of this zoom is 512 pixels across, and four times that at 18.
        pixels * self.size / (512.0 * 4.0)
    }
    /// The basemap tiles whose streets reach this one.
    pub fn sources(self) -> Vec<(u32, u32)> {
        let reach = (MARGIN + 10.0) / self.size;
        let (x, y) = (f64::from(self.x), f64::from(self.y));
        let mut out = Vec::new();
        #[allow(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "tile numbers"
        )]
        for tx in ((x - reach) / 2.0) as u32..=((x + 1.0 + reach) / 2.0) as u32 {
            for ty in ((y - reach) / 2.0) as u32..=((y + 1.0 + reach) / 2.0) as u32 {
                out.push((tx, ty));
            }
        }
        out
    }
    fn reaches(self, line: &Line) -> bool {
        let far = self.size / 2.0 + MARGIN;
        let bound = |axis: usize| {
            let low = line.iter().map(|p| p[axis]).fold(f64::MAX, f64::min);
            let high = line.iter().map(|p| p[axis]).fold(f64::MIN, f64::max);
            low <= far && high >= -far
        };
        bound(0) && bound(1)
    }
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}
enum Value<'a> {
    Number(u64),
    Bytes(&'a [u8]),
}
impl<'a> Reader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, at: 0 }
    }
    fn varint(&mut self) -> anyhow::Result<u64> {
        let mut value = 0;
        for shift in (0..64).step_by(7) {
            let byte = *self.bytes.get(self.at).context("the tile ends early")?;
            self.at += 1;
            value |= u64::from(byte & 0x7f) << shift;
            if byte < 0x80 {
                return Ok(value);
            }
        }
        anyhow::bail!("a number in the tile is too long")
    }
    fn take(&mut self, size: usize) -> anyhow::Result<&'a [u8]> {
        let part = self
            .bytes
            .get(self.at..self.at + size)
            .context("the tile ends early")?;
        self.at += size;
        Ok(part)
    }
    fn field(&mut self) -> anyhow::Result<Option<(u64, Value<'a>)>> {
        if self.at >= self.bytes.len() {
            return Ok(None);
        }
        let key = self.varint()?;
        let value = match key & 7 {
            0 => Value::Number(self.varint()?),
            1 => Value::Bytes(self.take(8)?),
            2 => {
                let size = usize::try_from(self.varint()?)?;
                Value::Bytes(self.take(size)?)
            }
            5 => Value::Bytes(self.take(4)?),
            _ => anyhow::bail!("the tile has an unknown field"),
        };
        Ok(Some((key >> 3, value)))
    }
}

/// Adds the streets of one unpacked basemap tile to what is around `frame`.
pub fn read(ways: &mut Ways, frame: Frame, bytes: &[u8], x: u32, y: u32) -> anyhow::Result<()> {
    let mut tile = Reader::new(bytes);
    while let Some((number, value)) = tile.field()? {
        let (3, Value::Bytes(layer)) = (number, value) else {
            continue;
        };
        let mut reader = Reader::new(layer);
        let (mut name, mut extent): (&[u8], u64) = (b"", 4096);
        let (mut features, mut keys, mut values) = (Vec::new(), Vec::new(), Vec::new());
        while let Some(field) = reader.field()? {
            match field {
                (1, Value::Bytes(bytes)) => name = bytes,
                (2, Value::Bytes(bytes)) => features.push(bytes),
                (3, Value::Bytes(bytes)) => keys.push(bytes),
                (4, Value::Bytes(bytes)) => {
                    let mut inside = Reader::new(bytes);
                    let mut text: &[u8] = b"";
                    while let Some(field) = inside.field()? {
                        if let (1, Value::Bytes(string)) = field {
                            text = string;
                        }
                    }
                    values.push(text);
                }
                (5, Value::Number(number)) => extent = number.max(1),
                _ => {}
            }
        }
        if name != b"roads" {
            continue;
        }
        for feature in features {
            let mut reader = Reader::new(feature);
            let (mut tags, mut geometry): (&[u8], &[u8]) = (b"", b"");
            while let Some(field) = reader.field()? {
                match field {
                    (2, Value::Bytes(bytes)) => tags = bytes,
                    (4, Value::Bytes(bytes)) => geometry = bytes,
                    _ => {}
                }
            }
            let mut said: HashMap<&str, &str> = HashMap::new();
            let mut pairs = Reader::new(tags);
            while pairs.at < tags.len() {
                let key = usize::try_from(pairs.varint()?)?;
                let value = usize::try_from(pairs.varint()?)?;
                if let (Some(key), Some(value)) = (keys.get(key), values.get(value)) {
                    said.insert(
                        std::str::from_utf8(key).unwrap_or_default(),
                        std::str::from_utf8(value).unwrap_or_default(),
                    );
                }
            }
            if said.contains_key("is_bridge") || said.contains_key("is_tunnel") {
                continue;
            }
            for line in lines(geometry, extent, x, y)? {
                let line: Line = line.into_iter().map(|p| frame.metres(p)).collect();
                if frame.reaches(&line) {
                    file(ways, frame, &said, line);
                }
            }
        }
    }
    Ok(())
}

/// Puts a line where its kind belongs.
fn file(ways: &mut Ways, frame: Frame, said: &HashMap<&str, &str>, line: Line) {
    let get = |key: &str| said.get(key).copied().unwrap_or_default();
    let (kind, detail) = (get("kind"), get("kind_detail"));
    let link = said.contains_key("is_link");
    let class = match (kind, detail) {
        ("other", _) | ("minor_road", "service") => "service",
        ("path", "sidewalk") => return ways.sidewalks.push(line),
        ("path", "crossing") => return ways.crossings.push(Crossing { line, style: None }),
        ("path", "footway" | "pedestrian" | "steps") => {
            let steps = detail == "steps";
            return ways.paths.push(Path { line, steps });
        }
        ("highway" | "major_road" | "minor_road", _) if link => "local",
        ("minor_road", _) => "local",
        ("major_road", detail) if detail != "trunk" => "major",
        ("highway" | "major_road", _) => "highway",
        _ => return,
    };
    let street = Street {
        line,
        width: frame.pixels(class),
    };
    if class == "service" {
        ways.lanes.push(street);
    } else {
        ways.streets.push(street);
    }
}

/// A feature's lines, in fractions of the world.
#[allow(clippy::cast_precision_loss, reason = "units of a tile")]
fn lines(geometry: &[u8], extent: u64, tx: u32, ty: u32) -> anyhow::Result<Vec<Line>> {
    let mut commands = Reader::new(geometry);
    let (mut x, mut y) = (0_i64, 0_i64);
    let across = f64::from(1_u32 << BASEMAP_ZOOM);
    let (mut out, mut line): (Vec<Line>, Line) = (Vec::new(), Vec::new());
    while commands.at < geometry.len() {
        let command = commands.varint()?;
        if command & 7 == 7 {
            continue;
        }
        for _ in 0..command >> 3 {
            let mut offset = || -> anyhow::Result<i64> {
                let value = commands.varint()?;
                Ok(i64::try_from(value >> 1)? ^ -i64::try_from(value & 1)?)
            };
            x += offset()?;
            y += offset()?;
            if command & 7 == 1 && !line.is_empty() {
                out.push(std::mem::take(&mut line));
            }
            line.push([
                (f64::from(tx) + x as f64 / extent as f64) / across,
                (f64::from(ty) + y as f64 / extent as f64) / across,
            ]);
        }
    }
    out.push(line);
    out.retain(|line| line.len() >= 2);
    Ok(out)
}

fn varint(out: &mut Vec<u8>, mut value: u64) {
    while value >= 0x80 {
        out.push(u8::try_from(value & 0x7f).unwrap_or_default() | 0x80);
        value >>= 7;
    }
    out.push(u8::try_from(value).unwrap_or_default());
}
fn bytes(out: &mut Vec<u8>, number: u64, value: &[u8]) {
    varint(out, number << 3 | 2);
    varint(out, value.len() as u64);
    out.extend(value);
}

/// One layer of a tile, a feature at a time.
struct Layer {
    name: &'static str,
    features: Vec<u8>,
    values: Vec<String>,
}

impl Layer {
    fn new(name: &'static str) -> Self {
        Self {
            name,
            features: Vec::new(),
            values: Vec::new(),
        }
    }
    /// `kind` is the feature's one property, `style`.
    fn add(&mut self, polygon: bool, parts: &[Vec<[i64; 2]>], style: Option<&str>) {
        let mut geometry = Vec::new();
        let (mut x, mut y) = (0, 0);
        for part in parts {
            let mut go = |out: &mut Vec<u8>, [px, py]: [i64; 2]| {
                for step in [px - x, py - y] {
                    varint(out, (step << 1 ^ step >> 63).cast_unsigned());
                }
                (x, y) = (px, py);
            };
            varint(&mut geometry, 9);
            go(&mut geometry, part[0]);
            varint(&mut geometry, (part.len() as u64 - 1) << 3 | 2);
            for p in &part[1..] {
                go(&mut geometry, *p);
            }
            if polygon {
                varint(&mut geometry, 15);
            }
        }
        if parts.is_empty() {
            return;
        }
        let mut feature = Vec::new();
        if let Some(style) = style {
            let at = self.values.iter().position(|v| v == style);
            let at = at.unwrap_or_else(|| {
                self.values.push(style.to_owned());
                self.values.len() - 1
            });
            let mut tags = vec![0];
            varint(&mut tags, at as u64);
            bytes(&mut feature, 2, &tags);
        }
        varint(&mut feature, 3 << 3);
        varint(&mut feature, if polygon { 3 } else { 2 });
        bytes(&mut feature, 4, &geometry);
        bytes(&mut self.features, 2, &feature);
    }
    fn finish(self, out: &mut Vec<u8>) {
        if self.features.is_empty() {
            return;
        }
        let mut layer = Vec::new();
        bytes(&mut layer, 1, self.name.as_bytes());
        layer.extend(self.features);
        bytes(&mut layer, 3, b"style");
        for value in &self.values {
            let mut inside = Vec::new();
            bytes(&mut inside, 1, value.as_bytes());
            bytes(&mut layer, 4, &inside);
        }
        varint(&mut layer, 5 << 3);
        varint(&mut layer, 8192);
        varint(&mut layer, 15 << 3);
        varint(&mut layer, 2);
        bytes(out, 3, &layer);
    }
}

/// The shapes that fall on the tile, as a vector tile, or nothing when none do.
pub fn write(shapes: &Shapes, frame: Frame) -> Vec<u8> {
    let half = frame.size / 2.0 * (1.0 + 2.0 * 128.0 / EXTENT);
    let tile = vec![vec![vec![
        [-half, -half],
        [half, -half],
        [half, half],
        [-half, half],
    ]]];
    #[allow(clippy::cast_possible_truncation, reason = "units of a tile")]
    let units = |line: &Line| {
        let mut out: Vec<[i64; 2]> = line
            .iter()
            .map(|[x, y]| {
                [
                    ((x / frame.size + 0.5) * EXTENT).round() as i64,
                    ((0.5 - y / frame.size) * EXTENT).round() as i64,
                ]
            })
            .collect();
        out.dedup();
        out
    };
    let mut out = Vec::new();
    let mut areas = |name: &'static str, shapes: &Vec<Shape>| {
        let mut layer = Layer::new(name);
        for shape in intersection(shapes, &tile) {
            let rings: Vec<Vec<[i64; 2]>> = shape
                .iter()
                .filter(|ring| ring_area(ring).abs() > 0.02)
                .map(units)
                .filter(|ring| ring.len() >= 3)
                .collect();
            layer.add(true, &rings, None);
        }
        layer.finish(&mut out);
    };
    areas("road", &shapes.road);
    areas("sidewalk", &shapes.sidewalk);
    areas("kerb", &shapes.kerb);
    areas("slope", &shapes.slope);
    let box_of = crate::plane::Cutter::new(&tile);
    let mut lines = |name: &'static str, all: &mut dyn Iterator<Item = (&Line, Option<&str>)>| {
        let mut layer = Layer::new(name);
        for (line, style) in all {
            for part in box_of.clip(line, true) {
                let part = units(&part);
                if part.len() >= 2 {
                    layer.add(false, &[part], style);
                }
            }
        }
        layer.finish(&mut out);
    };
    lines("edge", &mut shapes.edge.iter().map(|line| (line, None)));
    lines("joint", &mut shapes.joint.iter().map(|line| (line, None)));
    lines(
        "path",
        &mut shapes
            .path
            .iter()
            .map(|path| (&path.line, path.steps.then_some("steps"))),
    );
    // Whole, so a crosswalk's stripes start from its curb in every tile that holds it.
    let mut layer = Layer::new("crossing");
    for crossing in &shapes.crossing {
        if !box_of.clip(&crossing.line, true).is_empty() {
            layer.add(
                false,
                &[units(&crossing.line)],
                // One whose paint nobody has mapped is most likely striped.
                Some(
                    crossing
                        .style
                        .as_deref()
                        .filter(|style| *style != "unknown")
                        .unwrap_or("zebra"),
                ),
            );
        }
    }
    layer.finish(&mut out);
    out
}
