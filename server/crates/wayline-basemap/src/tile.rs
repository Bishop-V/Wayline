//! The parts of a Mapbox Vector Tile read here: the points of the `pois` layer, and lines.

use crate::Poi;

/// Protocol buffer fields, one after another.
pub(crate) struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

enum Value<'a> {
    Number(u64),
    Bytes(&'a [u8]),
    Other,
}

impl<'a> Reader<'a> {
    pub(crate) fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, at: 0 }
    }

    pub(crate) fn varint(&mut self) -> anyhow::Result<u64> {
        let mut value = 0_u64;
        for shift in (0..64).step_by(7) {
            let Some(&byte) = self.bytes.get(self.at) else {
                anyhow::bail!("cut short");
            };
            self.at += 1;
            value |= u64::from(byte & 0x7f) << shift;
            if byte < 0x80 {
                return Ok(value);
            }
        }
        anyhow::bail!("a number is too long")
    }

    fn take(&mut self, length: usize) -> anyhow::Result<&'a [u8]> {
        let end = self.at.checked_add(length);
        let Some(bytes) = end.and_then(|end| self.bytes.get(self.at..end)) else {
            anyhow::bail!("cut short");
        };
        self.at += length;
        Ok(bytes)
    }

    fn field(&mut self) -> anyhow::Result<Option<(u64, Value<'a>)>> {
        if self.at >= self.bytes.len() {
            return Ok(None);
        }
        let key = self.varint()?;
        let value = match key & 7 {
            0 => Value::Number(self.varint()?),
            2 => {
                let length = usize::try_from(self.varint()?)?;
                Value::Bytes(self.take(length)?)
            }
            1 => {
                self.take(8)?;
                Value::Other
            }
            5 => {
                self.take(4)?;
                Value::Other
            }
            wire => anyhow::bail!("unknown wire type {wire}"),
        };
        Ok(Some((key >> 3, value)))
    }
}

/// The named places of one tile.
pub(crate) fn pois(bytes: &[u8], zoom: u8, x: u32, y: u32) -> anyhow::Result<Vec<Poi>> {
    let mut tile = Reader::new(bytes);
    while let Some((number, value)) = tile.field()? {
        if let (3, Value::Bytes(layer)) = (number, value)
            && named(layer)? == b"pois"
        {
            return layer_pois(layer, zoom, x, y);
        }
    }
    Ok(Vec::new())
}

fn named(layer: &[u8]) -> anyhow::Result<&[u8]> {
    let mut reader = Reader::new(layer);
    while let Some(field) = reader.field()? {
        if let (1, Value::Bytes(name)) = field {
            return Ok(name);
        }
    }
    Ok(&[])
}

fn layer_pois(layer: &[u8], zoom: u8, x: u32, y: u32) -> anyhow::Result<Vec<Poi>> {
    let mut reader = Reader::new(layer);
    let (mut features, mut keys, mut values) = (Vec::new(), Vec::new(), Vec::new());
    let mut extent = 4096_u64;
    while let Some((number, value)) = reader.field()? {
        match (number, value) {
            (2, Value::Bytes(feature)) => features.push(feature),
            (3, Value::Bytes(key)) => keys.push(key),
            (4, Value::Bytes(value)) => {
                let mut inside = Reader::new(value);
                // Only text is read; a number or flag stays empty.
                let mut text: &[u8] = &[];
                while let Some(field) = inside.field()? {
                    if let (1, Value::Bytes(string)) = field {
                        text = string;
                    }
                }
                values.push(text);
            }
            (5, Value::Number(number)) if number > 0 => extent = number,
            _ => {}
        }
    }
    let mut pois = Vec::new();
    for feature in features {
        if let Some(poi) = poi(feature, &keys, &values, extent, (zoom, x, y))? {
            pois.push(poi);
        }
    }
    Ok(pois)
}

fn poi(
    feature: &[u8],
    keys: &[&[u8]],
    values: &[&[u8]],
    extent: u64,
    (zoom, x, y): (u8, u32, u32),
) -> anyhow::Result<Option<Poi>> {
    let mut reader = Reader::new(feature);
    let (mut id, mut kind_of_geometry) = (0, 0);
    let (mut tags, mut geometry): (&[u8], &[u8]) = (&[], &[]);
    while let Some(field) = reader.field()? {
        match field {
            (1, Value::Number(number)) => id = number,
            (2, Value::Bytes(bytes)) => tags = bytes,
            (3, Value::Number(number)) => kind_of_geometry = number,
            (4, Value::Bytes(bytes)) => geometry = bytes,
            _ => {}
        }
    }
    // Points only, and only ids that name an OpenStreetMap object, as the web app reads them.
    let object = match id >> 44 {
        1 => "node",
        2 => "way",
        3 => "relation",
        _ => return Ok(None),
    };
    if kind_of_geometry != 1 {
        return Ok(None);
    }
    let (mut name, mut english, mut kind, mut old_kind, mut cuisine) = ("", "", "", "", "");
    let mut pairs = Reader::new(tags);
    while pairs.at < tags.len() {
        let key = usize::try_from(pairs.varint()?)?;
        let value = usize::try_from(pairs.varint()?)?;
        let (Some(&key), Some(&value)) = (keys.get(key), values.get(value)) else {
            continue;
        };
        let Ok(value) = std::str::from_utf8(value) else {
            continue;
        };
        match key {
            b"name" => name = value,
            b"name:en" => english = value,
            b"kind" => kind = value,
            b"pmap:kind" => old_kind = value,
            b"cuisine" => cuisine = value,
            _ => {}
        }
    }
    let kind = if kind.is_empty() { old_kind } else { kind };
    if name.is_empty() || kind.is_empty() {
        return Ok(None);
    }
    let mut commands = Reader::new(geometry);
    let command = commands.varint()?;
    if command & 7 != 1 || command >> 3 == 0 {
        return Ok(None);
    }
    let mut offset = || -> anyhow::Result<i64> {
        let value = commands.varint()?;
        Ok(i64::try_from(value >> 1)? ^ -i64::try_from(value & 1)?)
    };
    let (px, py) = (offset()?, offset()?);
    // A tile repeats what lies just past its edges; the tile it is in gives it.
    let extent = i64::try_from(extent)?;
    if !(0..extent).contains(&px) || !(0..extent).contains(&py) {
        return Ok(None);
    }
    let size = f64::from(1_u32 << zoom);
    #[allow(clippy::cast_precision_loss, reason = "tile units are small")]
    let (fx, fy, extent) = (px as f64, py as f64, extent as f64);
    let lon = ((f64::from(x) + fx / extent) / size - 0.5) * 360.0;
    let lat = (std::f64::consts::PI * (1.0 - 2.0 * (f64::from(y) + fy / extent) / size))
        .sinh()
        .atan()
        .to_degrees();
    let round = |value: f64| (value * 1e6).round() / 1e6;
    Ok(Some(Poi {
        id: format!("osm:{object}:{}", id & ((1 << 44) - 1)),
        name: name.to_owned(),
        english: (!english.is_empty() && english != name).then(|| english.to_owned()),
        kind: kind.to_owned(),
        lon: round(lon),
        lat: round(lat),
        cuisine: cuisine
            .split(';')
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
            .collect(),
    }))
}

/// The lines of one layer's features whose `kind` and `kind_detail` `keep` accepts, in units of
/// a tile 4096 across.
pub(crate) fn lines(
    bytes: &[u8],
    layer_name: &[u8],
    keep: impl Fn(&str, &str) -> bool,
) -> anyhow::Result<Vec<crate::Line>> {
    let mut tile = Reader::new(bytes);
    while let Some((number, value)) = tile.field()? {
        if let (3, Value::Bytes(layer)) = (number, value)
            && named(layer)? == layer_name
        {
            return layer_lines(layer, keep);
        }
    }
    Ok(Vec::new())
}

fn layer_lines(
    layer: &[u8],
    keep: impl Fn(&str, &str) -> bool,
) -> anyhow::Result<Vec<crate::Line>> {
    let mut reader = Reader::new(layer);
    let (mut features, mut keys, mut values) = (Vec::new(), Vec::new(), Vec::new());
    let mut extent = 4096_u64;
    while let Some((number, value)) = reader.field()? {
        match (number, value) {
            (2, Value::Bytes(feature)) => features.push(feature),
            (3, Value::Bytes(key)) => keys.push(key),
            (4, Value::Bytes(value)) => {
                let mut inside = Reader::new(value);
                let mut text: &[u8] = &[];
                while let Some(field) = inside.field()? {
                    if let (1, Value::Bytes(string)) = field {
                        text = string;
                    }
                }
                values.push(text);
            }
            (5, Value::Number(number)) if number > 0 => extent = number,
            _ => {}
        }
    }
    let extent = i64::try_from(extent)?;
    let mut lines = Vec::new();
    for feature in features {
        let mut reader = Reader::new(feature);
        let mut geometry_type = 0;
        let (mut tags, mut geometry): (&[u8], &[u8]) = (&[], &[]);
        while let Some(field) = reader.field()? {
            match field {
                (2, Value::Bytes(bytes)) => tags = bytes,
                (3, Value::Number(number)) => geometry_type = number,
                (4, Value::Bytes(bytes)) => geometry = bytes,
                _ => {}
            }
        }
        if geometry_type != 2 {
            continue;
        }
        let (mut kind, mut detail) = ("", "");
        let mut pairs = Reader::new(tags);
        while pairs.at < tags.len() {
            let key = usize::try_from(pairs.varint()?)?;
            let value = usize::try_from(pairs.varint()?)?;
            let (Some(&key), Some(&value)) = (keys.get(key), values.get(value)) else {
                continue;
            };
            match key {
                b"kind" => kind = std::str::from_utf8(value).unwrap_or_default(),
                b"kind_detail" => detail = std::str::from_utf8(value).unwrap_or_default(),
                _ => {}
            }
        }
        if keep(kind, detail) {
            line_geometry(geometry, extent, &mut lines)?;
        }
    }
    Ok(lines)
}

/// Reads a line feature's drawing commands: move to a start, then lines from it.
fn line_geometry(geometry: &[u8], extent: i64, lines: &mut Vec<crate::Line>) -> anyhow::Result<()> {
    let mut commands = Reader::new(geometry);
    let (mut x, mut y) = (0_i64, 0_i64);
    let mut line: crate::Line = Vec::new();
    while commands.at < geometry.len() {
        let command = commands.varint()?;
        let (action, count) = (command & 7, command >> 3);
        anyhow::ensure!(matches!(action, 1 | 2), "a line has an unknown command");
        for _ in 0..count {
            let mut offset = || -> anyhow::Result<i64> {
                let value = commands.varint()?;
                Ok(i64::try_from(value >> 1)? ^ -i64::try_from(value & 1)?)
            };
            x = x.saturating_add(offset()?);
            y = y.saturating_add(offset()?);
            if action == 1 {
                if line.len() >= 2 {
                    lines.push(std::mem::take(&mut line));
                }
                line.clear();
            }
            let unit =
                |value: i64| i32::try_from(value.saturating_mul(4096) / extent).unwrap_or_default();
            line.push([unit(x), unit(y)]);
        }
    }
    if line.len() >= 2 {
        lines.push(line);
    }
    Ok(())
}
