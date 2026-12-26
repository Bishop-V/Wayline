//! The side streets of a basemap: the `minor_road` lines of its `roads` layer, gathered from
//! the zoom they start at into the tiles one zoom out, for a map that shows them there.

use std::path::Path;

use anyhow::Context as _;

use crate::{archive::Archive, tile, tile_id};

/// The zoom the streets are read at: the lowest at which Protomaps' basemap has them.
pub const STREET_ZOOM: u8 = 12;
/// A tile's size in its own units.
const EXTENT: i32 = 4096;

/// A line as points in tile units.
pub type Line = Vec<[i32; 2]>;

/// The streets of one tile at `STREET_ZOOM - 1`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreetTile {
    /// Column.
    pub x: u32,
    /// Row, from the top.
    pub y: u32,
    /// Its streets, in units of this tile, 4096 across. They can reach a little past its edges.
    pub lines: Vec<Line>,
}

/// Reads the archive at `path` and calls `visit` for each tile one zoom above `STREET_ZOOM`
/// that has streets, in the archive's order. Only one tile's streets are held at a time.
/// Service roads, driveways and parking aisles are left out, as they aren't streets.
pub fn each_street_tile(
    path: &Path,
    mut visit: impl FnMut(StreetTile) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    let archive = Archive::open_any(path)
        .with_context(|| format!("opening the basemap {}", path.display()))?;
    anyhow::ensure!(
        archive.max_zoom >= STREET_ZOOM,
        "the basemap stops at zoom {}, before it has any streets",
        archive.max_zoom
    );
    let first = tile_id(STREET_ZOOM, 0, 0);
    let end = tile_id(STREET_ZOOM + 1, 0, 0);
    // Four tiles that share a parent are next to one another along the archive's curve.
    let mut current: Option<(u64, StreetTile)> = None;
    archive.each(first..end, &mut |id, bytes| {
        let (x, y) = position(STREET_ZOOM, id - first);
        let parent = (id - first) / 4;
        if current.as_ref().is_some_and(|(known, _)| *known != parent)
            && let Some((_, done)) = current.take()
            && !done.lines.is_empty()
        {
            visit(done)?;
        }
        let (_, gathered) = current.get_or_insert_with(|| {
            let tile = StreetTile {
                x: x / 2,
                y: y / 2,
                lines: Vec::new(),
            };
            (parent, tile)
        });
        let corner = [x % 2, y % 2].map(|half| i32::from(half == 1) * EXTENT / 2);
        for line in tile::lines(bytes, b"roads", is_street)? {
            gathered.lines.push(
                line.iter()
                    .map(|point| [point[0] / 2 + corner[0], point[1] / 2 + corner[1]])
                    .collect(),
            );
        }
        Ok(())
    })?;
    match current {
        Some((_, last)) if !last.lines.is_empty() => visit(last),
        _ => Ok(()),
    }
}

fn is_street(kind: &str, detail: &str) -> bool {
    kind == "minor_road"
        && !matches!(
            detail,
            "service"
                | "driveway"
                | "parking_aisle"
                | "alley"
                | "drive-through"
                | "emergency_access"
                | "raceway"
        )
}

/// The column and row of the tile `index` places along zoom `z`'s Hilbert curve.
fn position(z: u8, index: u64) -> (u32, u32) {
    let (mut x, mut y, mut rest) = (0_u64, 0_u64, index);
    let mut step = 1_u64;
    while step < 1 << z {
        let rx = (rest / 2) & 1;
        let ry = (rest ^ rx) & 1;
        if ry == 0 {
            if rx == 1 {
                x = step - 1 - x;
                y = step - 1 - y;
            }
            std::mem::swap(&mut x, &mut y);
        }
        x += step * rx;
        y += step * ry;
        rest /= 4;
        step *= 2;
    }
    (
        u32::try_from(x).unwrap_or_default(),
        u32::try_from(y).unwrap_or_default(),
    )
}

#[cfg(test)]
mod tests {
    use super::{position, tile_id};

    #[test]
    fn a_place_along_the_curve_gives_back_its_tile() {
        for (x, y) in [(0, 0), (1, 0), (3, 2), (740, 1370), (4095, 4095)] {
            let index = tile_id(12, x, y) - tile_id(12, 0, 0);
            assert_eq!(position(12, index), (x, y));
        }
    }
}
