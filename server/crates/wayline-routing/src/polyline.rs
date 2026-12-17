//! Encoded polylines with precision 6, the line format of Valhalla, OSRM and the Wayline API.

const FACTOR: f64 = 1e6;

/// Decodes a polyline into `[longitude, latitude]` points. Stops at the first malformed value,
/// keeping the points before it.
pub(crate) fn decode(line: &str) -> Vec<[f64; 2]> {
    let mut points = Vec::new();
    let mut bytes = line.bytes();
    let (mut lat, mut lon) = (0_i64, 0_i64);
    while let Some(dlat) = next_value(&mut bytes) {
        let Some(dlon) = next_value(&mut bytes) else {
            break;
        };
        lat += dlat;
        lon += dlon;
        #[expect(clippy::cast_precision_loss, reason = "coordinates are far below 2^52")]
        points.push([lon as f64 / FACTOR, lat as f64 / FACTOR]);
    }
    points
}

fn next_value(bytes: &mut impl Iterator<Item = u8>) -> Option<i64> {
    let (mut result, mut shift) = (0_i64, 0_u32);
    loop {
        let byte = bytes.next()?;
        let chunk = i64::from(byte.checked_sub(63)?);
        if shift > 60 {
            return None;
        }
        result |= (chunk & 0x1f) << shift;
        shift += 5;
        if chunk < 0x20 {
            break;
        }
    }
    Some(if result & 1 == 1 {
        !(result >> 1)
    } else {
        result >> 1
    })
}

/// Encodes `[longitude, latitude]` points as a polyline.
pub(crate) fn encode(points: &[[f64; 2]]) -> String {
    let mut line = String::new();
    let (mut last_lat, mut last_lon) = (0_i64, 0_i64);
    for [lon, lat] in points {
        #[expect(
            clippy::cast_possible_truncation,
            reason = "checked coordinates fit in i64"
        )]
        let (lat, lon) = ((lat * FACTOR).round() as i64, (lon * FACTOR).round() as i64);
        push_value(&mut line, lat - last_lat);
        push_value(&mut line, lon - last_lon);
        (last_lat, last_lon) = (lat, lon);
    }
    line
}

fn push_value(line: &mut String, value: i64) {
    let mut value = if value < 0 { !(value << 1) } else { value << 1 };
    while value >= 0x20 {
        line.push(char::from(
            u8::try_from((value & 0x1f) | 0x20).unwrap_or(0) + 63,
        ));
        value >>= 5;
    }
    line.push(char::from(u8::try_from(value).unwrap_or(0) + 63));
}

/// Joins lines end to end, leaving out a point that repeats the one before it.
pub(crate) fn join<'a>(lines: impl IntoIterator<Item = &'a str>) -> String {
    let mut points: Vec<[f64; 2]> = Vec::new();
    for line in lines {
        for point in decode(line) {
            if points.last() != Some(&point) {
                points.push(point);
            }
        }
    }
    encode(&points)
}

#[cfg(test)]
mod tests {
    use super::{decode, encode, join};

    #[test]
    fn round_trips_points_anywhere() {
        // Lisbon, Wellington and Anchorage.
        let points = [
            [-9.139_37, 38.722_252],
            [174.776_236, -41.286_46],
            [-149.900_28, 61.218_056],
        ];
        let line = encode(&points);
        assert_eq!(decode(&line), points);
    }

    #[test]
    fn decodes_a_known_line() {
        // The precision-6 encoding of (38.5, -120.2), (40.7, -120.95), (43.252, -126.453).
        let line = "_izlhA~rlgdF_{geC~ywl@_kwzCn`{nI";
        assert_eq!(
            decode(line),
            [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]]
        );
    }

    #[test]
    fn joins_lines_without_repeating_the_shared_point() {
        let a = encode(&[[0.0, 0.0], [0.001, 0.0]]);
        let b = encode(&[[0.001, 0.0], [0.001, 0.001]]);
        assert_eq!(decode(&join([a.as_str(), b.as_str()])).len(), 3);
    }

    #[test]
    fn malformed_input_keeps_what_came_before() {
        let line = encode(&[[1.0, 2.0]]) + "\u{1}";
        assert_eq!(decode(&line), [[1.0, 2.0]]);
    }
}
