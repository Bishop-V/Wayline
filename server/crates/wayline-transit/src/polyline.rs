//! Encoded polyline decoding (any precision) and re-encoding at precision 6.

const WAYLINE_PRECISION: u32 = 6;

/// Decodes an encoded polyline at `precision` into `[lon, lat]` pairs.
pub(crate) fn decode(encoded: &str, precision: u32) -> Result<Vec<[f64; 2]>, &'static str> {
    if encoded.is_empty() {
        return Ok(Vec::new());
    }
    let factor = 10_f64.powi(i32::try_from(precision).unwrap_or(6));
    let bytes = encoded.as_bytes();
    let mut index = 0;
    let mut lat: i64 = 0;
    let mut lon: i64 = 0;
    let mut points = Vec::new();

    while index < bytes.len() {
        lat = lat
            .checked_add(read_delta(bytes, &mut index)?)
            .ok_or("polyline coordinate overflow")?;
        lon = lon
            .checked_add(read_delta(bytes, &mut index)?)
            .ok_or("polyline coordinate overflow")?;
        points.push([lon as f64 / factor, lat as f64 / factor]);
    }
    Ok(points)
}

fn read_delta(bytes: &[u8], index: &mut usize) -> Result<i64, &'static str> {
    let mut result: u64 = 0;
    let mut shift: u32 = 0;
    loop {
        let byte = *bytes.get(*index).ok_or("truncated polyline")?;
        *index += 1;
        if byte < 63 {
            return Err("invalid polyline byte");
        }
        let chunk = u64::from(byte - 63);
        if shift >= 60 {
            return Err("polyline delta overflow");
        }
        result |= (chunk & 0x1f) << shift;
        shift += 5;
        if chunk < 0x20 {
            break;
        }
    }
    let signed = if result & 1 != 0 {
        !(result >> 1) as i64
    } else {
        (result >> 1) as i64
    };
    Ok(signed)
}

/// Encodes `[lon, lat]` points as an encoded polyline with precision 6.
pub(crate) fn encode_precision_6(points: &[[f64; 2]]) -> String {
    let factor = 10_f64.powi(WAYLINE_PRECISION as i32);
    let mut out = String::with_capacity(points.len() * 6);
    let mut prev_lat: i64 = 0;
    let mut prev_lon: i64 = 0;
    for &[lon, lat] in points {
        let lat_i = (lat * factor).round() as i64;
        let lon_i = (lon * factor).round() as i64;
        write_delta(&mut out, lat_i - prev_lat);
        write_delta(&mut out, lon_i - prev_lon);
        prev_lat = lat_i;
        prev_lon = lon_i;
    }
    out
}

fn write_delta(out: &mut String, delta: i64) {
    let mut value = if delta < 0 {
        !((delta as u64) << 1)
    } else {
        (delta as u64) << 1
    };
    while value >= 0x20 {
        let byte = ((0x20 | (value & 0x1f)) + 63) as u8;
        out.push(byte as char);
        value >>= 5;
    }
    out.push(((value + 63) as u8) as char);
}

/// Converts a MOTIS `legGeometry` polyline into precision 6.
pub(crate) fn to_precision_6(points: &str, precision: u32) -> String {
    if points.is_empty() || precision == WAYLINE_PRECISION {
        return points.to_owned();
    }
    match decode(points, precision) {
        Ok(coords) => encode_precision_6(&coords),
        Err(_) => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::{decode, encode_precision_6, to_precision_6};

    #[test]
    fn round_trips_precision_6() {
        let input = [[-123.120_738, 49.282_729], [-123.115_012, 49.285_114]];
        let encoded = encode_precision_6(&input);
        let decoded = decode(&encoded, 6).expect("decodes");
        for (a, b) in input.iter().zip(decoded.iter()) {
            assert!((a[0] - b[0]).abs() < 1e-6);
            assert!((a[1] - b[1]).abs() < 1e-6);
        }
    }

    #[test]
    fn converts_precision_7_to_6() {
        let factor = 1e7_f64;
        let p0 = [
            (-0.127_647_4 * factor).round() as i64,
            (51.507_321_9 * factor).round() as i64,
        ];
        let p1 = [
            (-0.124_000_0 * factor).round() as i64,
            (51.509_000_0 * factor).round() as i64,
        ];
        let mut enc7 = String::new();
        super::write_delta(&mut enc7, p0[1]);
        super::write_delta(&mut enc7, p0[0]);
        super::write_delta(&mut enc7, p1[1] - p0[1]);
        super::write_delta(&mut enc7, p1[0] - p0[0]);

        let enc6 = to_precision_6(&enc7, 7);
        let decoded = decode(&enc6, 6).expect("decodes");
        assert_eq!(decoded.len(), 2);
        assert!((decoded[0][0] - -0.127_647).abs() < 2e-6);
        assert!((decoded[0][1] - 51.507_322).abs() < 2e-6);
    }
}
