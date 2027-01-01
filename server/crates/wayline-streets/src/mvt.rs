//! The parts of the Mapbox Vector Tile format that streets need, read and written.

use std::collections::HashMap;

use anyhow::Context as _;

use crate::plane::{Line, Point};

/// Protocol buffer fields, one after another.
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
        let end = self.at.checked_add(size);
        let part = end.and_then(|end| self.bytes.get(self.at..end));
        let part = part.context("the tile ends early")?;
        self.at += size;
        Ok(part)
    }
    /// A signed number, as geometries have them.
    fn offset(&mut self) -> anyhow::Result<i64> {
        let value = self.varint()?;
        Ok(i64::try_from(value >> 1)? ^ -i64::try_from(value & 1)?)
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

/// A layer of a tile that was read.
pub(crate) struct LayerIn<'a> {
    pub(crate) name: &'a [u8],
    extent: u64,
    keys: Vec<&'a [u8]>,
    values: Vec<&'a [u8]>,
    features: Vec<&'a [u8]>,
}
/// One feature: what it says of itself, and its geometry as written.
pub(crate) struct FeatureIn<'a> {
    said: HashMap<&'a str, &'a [u8]>,
    pub(crate) geometry: &'a [u8],
}

/// The layers of an unpacked tile.
pub(crate) fn layers(tile: &[u8]) -> anyhow::Result<Vec<LayerIn<'_>>> {
    let mut reader = Reader::new(tile);
    let mut out = Vec::new();
    while let Some((number, value)) = reader.field()? {
        if let (3, Value::Bytes(bytes)) = (number, value) {
            out.push(LayerIn::new(bytes)?);
        }
    }
    Ok(out)
}

impl<'a> LayerIn<'a> {
    fn new(bytes: &'a [u8]) -> anyhow::Result<Self> {
        let mut layer = Self {
            name: b"",
            extent: 4096,
            keys: Vec::new(),
            values: Vec::new(),
            features: Vec::new(),
        };
        let mut reader = Reader::new(bytes);
        while let Some(field) = reader.field()? {
            match field {
                (1, Value::Bytes(bytes)) => layer.name = bytes,
                (2, Value::Bytes(bytes)) => layer.features.push(bytes),
                (3, Value::Bytes(bytes)) => layer.keys.push(bytes),
                (4, Value::Bytes(bytes)) => layer.values.push(bytes),
                (5, Value::Number(number)) => layer.extent = number.max(1),
                _ => {}
            }
        }
        Ok(layer)
    }
    pub(crate) fn features(&self) -> impl Iterator<Item = anyhow::Result<FeatureIn<'a>>> + '_ {
        self.features.iter().map(|bytes| self.feature(bytes))
    }
    fn feature(&self, bytes: &'a [u8]) -> anyhow::Result<FeatureIn<'a>> {
        let mut reader = Reader::new(bytes);
        let mut feature = FeatureIn {
            said: HashMap::new(),
            geometry: b"",
        };
        let mut tags: &[u8] = b"";
        while let Some(field) = reader.field()? {
            match field {
                (2, Value::Bytes(bytes)) => tags = bytes,
                (4, Value::Bytes(bytes)) => feature.geometry = bytes,
                _ => {}
            }
        }
        let mut pairs = Reader::new(tags);
        while pairs.at < tags.len() {
            let key = usize::try_from(pairs.varint()?)?;
            let value = usize::try_from(pairs.varint()?)?;
            if let (Some(key), Some(value)) = (self.keys.get(key), self.values.get(value)) {
                let key = std::str::from_utf8(key).unwrap_or_default();
                feature.said.insert(key, value);
            }
        }
        Ok(feature)
    }
    /// Where a point feature is, in fractions of the world.
    #[allow(clippy::cast_precision_loss, reason = "units of a tile")]
    pub(crate) fn point(
        &self,
        geometry: &[u8],
        x: u32,
        y: u32,
        across: f64,
    ) -> anyhow::Result<Option<Point>> {
        let mut commands = Reader::new(geometry);
        if geometry.is_empty() || commands.varint()? & 7 != 1 {
            return Ok(None);
        }
        let place =
            |tile: u32, at: i64| (f64::from(tile) + at as f64 / self.extent as f64) / across;
        let (px, py) = (commands.offset()?, commands.offset()?);
        Ok(Some([place(x, px), place(y, py)]))
    }
    /// A feature's lines or rings, in fractions of the world, for the tile at `x`, `y` of a zoom
    /// with `across` tiles.
    #[allow(clippy::cast_precision_loss, reason = "units of a tile")]
    pub(crate) fn lines(
        &self,
        geometry: &[u8],
        x: u32,
        y: u32,
        across: f64,
    ) -> anyhow::Result<Vec<Line>> {
        let place =
            |tile: u32, at: i64| (f64::from(tile) + at as f64 / self.extent as f64) / across;
        let mut commands = Reader::new(geometry);
        let (mut px, mut py) = (0_i64, 0_i64);
        let (mut out, mut line): (Vec<Line>, Line) = (Vec::new(), Vec::new());
        while commands.at < geometry.len() {
            let command = commands.varint()?;
            if command & 7 == 7 {
                continue;
            }
            for _ in 0..command >> 3 {
                px += commands.offset()?;
                py += commands.offset()?;
                if command & 7 == 1 && !line.is_empty() {
                    out.push(std::mem::take(&mut line));
                }
                let point: Point = [place(x, px), place(y, py)];
                line.push(point);
            }
        }
        out.push(line);
        out.retain(|line| line.len() >= 2);
        Ok(out)
    }
}

impl<'a> FeatureIn<'a> {
    pub(crate) fn has(&self, key: &str) -> bool {
        self.said.contains_key(key)
    }
    fn field(&self, key: &str) -> Option<(u64, Value<'a>)> {
        Reader::new(self.said.get(key)?).field().ok()?
    }
    /// Whether a property is a number under zero, as `layer` is for what runs below the ground.
    pub(crate) fn negative(&self, key: &str) -> bool {
        match self.field(key) {
            Some((1, Value::Bytes(text))) => text.starts_with(b"-"),
            Some((4, Value::Number(value))) => value >> 63 == 1,
            Some((6, Value::Number(value))) => value & 1 == 1,
            _ => false,
        }
    }
    /// Every property that is text.
    pub(crate) fn texts(&self) -> impl Iterator<Item = (&'a str, &'a str)> + '_ {
        let keys = self.said.keys().map(|key| (*key, self.text(key)));
        keys.filter(|(_, value)| !value.is_empty())
    }
    /// A property that is text, or nothing.
    pub(crate) fn text(&self, key: &str) -> &'a str {
        match self.field(key) {
            Some((1, Value::Bytes(text))) => std::str::from_utf8(text).unwrap_or_default(),
            _ => "",
        }
    }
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
/// Where `value` is in `list`, adding it when it isn't there yet.
fn place<T: PartialEq + Clone>(list: &mut Vec<T>, value: &T) -> u64 {
    let known = list.iter().position(|v| v == value);
    known.unwrap_or_else(|| {
        list.push(value.clone());
        list.len() - 1
    }) as u64
}

/// The units of a written tile, from its top left corner.
pub(crate) type Units = Vec<[i64; 2]>;

/// What a written feature says of itself.
pub(crate) type Said<'a> = [(&'a str, &'a str)];

/// One layer of a tile, written a feature at a time.
pub(crate) struct LayerOut {
    name: &'static str,
    features: Vec<u8>,
    keys: Vec<String>,
    values: Vec<String>,
}

fn geometry(parts: &[Units], polygon: bool) -> Vec<u8> {
    let mut out = Vec::new();
    let mut last = [0, 0];
    let mut go = |out: &mut Vec<u8>, p: [i64; 2]| {
        for step in [p[0] - last[0], p[1] - last[1]] {
            varint(out, (step << 1 ^ step >> 63).cast_unsigned());
        }
        last = p;
    };
    for part in parts {
        varint(&mut out, 9);
        go(&mut out, part[0]);
        varint(&mut out, (part.len() as u64 - 1) << 3 | 2);
        part[1..].iter().for_each(|p| go(&mut out, *p));
        if polygon {
            varint(&mut out, 15);
        }
    }
    out
}

impl LayerOut {
    pub(crate) fn new(name: &'static str) -> Self {
        Self {
            name,
            features: Vec::new(),
            keys: Vec::new(),
            values: Vec::new(),
        }
    }
    /// Adds a polygon with its rings, or else a line with its parts.
    pub(crate) fn add(&mut self, polygon: bool, parts: &[Units], said: &Said<'_>) {
        if parts.is_empty() {
            return;
        }
        let mut tags = Vec::new();
        for (key, value) in said {
            varint(&mut tags, place(&mut self.keys, &(*key).to_owned()));
            varint(&mut tags, place(&mut self.values, &(*value).to_owned()));
        }
        let mut feature = Vec::new();
        if !tags.is_empty() {
            bytes(&mut feature, 2, &tags);
        }
        varint(&mut feature, 3 << 3);
        varint(&mut feature, if polygon { 3 } else { 2 });
        bytes(&mut feature, 4, &geometry(parts, polygon));
        bytes(&mut self.features, 2, &feature);
    }
    /// Ends the layer and puts it in the tile, unless there is nothing in it.
    pub(crate) fn finish(self, extent: u64, tile: &mut Vec<u8>) {
        if self.features.is_empty() {
            return;
        }
        let mut layer = Vec::new();
        bytes(&mut layer, 1, self.name.as_bytes());
        layer.extend(self.features);
        for key in &self.keys {
            bytes(&mut layer, 3, key.as_bytes());
        }
        for value in &self.values {
            let mut inside = Vec::new();
            bytes(&mut inside, 1, value.as_bytes());
            bytes(&mut layer, 4, &inside);
        }
        varint(&mut layer, 5 << 3);
        varint(&mut layer, extent);
        varint(&mut layer, 15 << 3);
        varint(&mut layer, 2);
        bytes(tile, 3, &layer);
    }
}
