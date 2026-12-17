//! Every administrative area read back from `areas.jsonl`, for finding the areas a point is in.

use std::{
    collections::HashMap,
    fs::File,
    io::{BufRead as _, BufReader},
    path::Path,
};

use anyhow::Context as _;

use super::admin_areas::AREAS_FILE;
use crate::{
    area::Area,
    geometry::Point,
    lookup::{AreaIndex, bounds_contain},
};

/// Grid cells of one degree, for finding which areas could hold a point.
fn coarse_cell([lon, lat]: Point) -> (i32, i32) {
    (lon.floor() as i32, lat.floor() as i32)
}

/// Every administrative area, indexed for point lookups.
pub(crate) struct Areas {
    /// Largest first, as `areas.jsonl` lists them.
    areas: Vec<Area>,
    indexes: Vec<AreaIndex>,
    cells: HashMap<(i32, i32), Vec<usize>>,
}

impl Areas {
    pub(crate) fn read(path: &Path) -> anyhow::Result<Self> {
        let mut areas = Vec::new();
        for (number, line) in BufReader::new(File::open(path)?).lines().enumerate() {
            let line = line?;
            if line.is_empty() {
                continue;
            }
            areas.push(
                serde_json::from_str::<Area>(&line)
                    .with_context(|| format!("{AREAS_FILE}, line {}", number + 1))?,
            );
        }
        let indexes: Vec<AreaIndex> = areas
            .iter()
            .map(|area| AreaIndex::new(&area.polygons))
            .collect();
        let mut cells: HashMap<(i32, i32), Vec<usize>> = HashMap::new();
        for (number, area) in areas.iter().enumerate() {
            let [west, south, east, north] = area.bounds;
            let (first_column, first_row) = coarse_cell([west, south]);
            let (last_column, last_row) = coarse_cell([east, north]);
            for column in first_column..=last_column {
                for row in first_row..=last_row {
                    cells.entry((column, row)).or_default().push(number);
                }
            }
        }
        Ok(Self {
            areas,
            indexes,
            cells,
        })
    }

    /// Every area, largest first.
    pub(crate) fn all(&self) -> &[Area] {
        &self.areas
    }

    /// The areas that hold the point, smallest level first: a city, then its county, state
    /// and country.
    pub(crate) fn containing(&self, point: Point) -> impl Iterator<Item = &Area> {
        let mut found: Vec<usize> = self
            .cells
            .get(&coarse_cell(point))
            .into_iter()
            .flatten()
            .copied()
            .filter(|&number| {
                bounds_contain(self.areas[number].bounds, point)
                    && self.indexes[number].contains(point)
            })
            .collect();
        // The file lists the largest areas first, so going backwards gives the smallest first.
        found.reverse();
        found.into_iter().map(|number| &self.areas[number])
    }
}
