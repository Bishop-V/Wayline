//! Positions rounded to a grid before any provider sees them.

use wayline_kit::ApiProblem;
use wayline_model::{Problem, ProblemKind};

/// Grid points per degree: 20, so 0.05 degrees (about 5 km) apart.
const PER_DEGREE: f64 = 20.0;

/// A position on the grid, in whole steps of 0.05 degrees. Comparing and hashing whole numbers
/// keeps cache keys exact.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct Cell {
    lat: i32,
    lon: i32,
}

impl Cell {
    /// The grid point nearest a position. Longitudes are wrapped into -180 to 180.
    pub(crate) fn of(lat: f64, lon: f64) -> Self {
        let lon = (lon + 540.0).rem_euclid(360.0) - 180.0;
        // In range by construction: |lat| <= 90 and |lon| <= 180, times 20.
        #[allow(clippy::cast_possible_truncation, reason = "values are within ±3600")]
        Self {
            lat: (lat * PER_DEGREE).round() as i32,
            lon: (lon * PER_DEGREE).round() as i32,
        }
    }

    pub(crate) fn lat(self) -> f64 {
        f64::from(self.lat) / PER_DEGREE
    }

    pub(crate) fn lon(self) -> f64 {
        f64::from(self.lon) / PER_DEGREE
    }

    /// The latitude as the provider is asked for it, with two decimals.
    pub(crate) fn lat_text(self) -> String {
        format!("{:.2}", self.lat())
    }

    /// The longitude as the provider is asked for it, with two decimals.
    pub(crate) fn lon_text(self) -> String {
        format!("{:.2}", self.lon())
    }
}

/// Reads one coordinate from a query value, refusing what isn't a number in range.
pub(crate) fn coordinate(name: &str, value: Option<&str>, max: f64) -> Result<f64, ApiProblem> {
    let parsed = value
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .and_then(|text| text.parse::<f64>().ok())
        .filter(|number| number.is_finite() && number.abs() <= max);
    parsed.ok_or_else(|| {
        ApiProblem(
            Problem::of(ProblemKind::InvalidRequest)
                .with_detail(format!("`{name}` must be a number from -{max} to {max}")),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::Cell;

    #[test]
    fn rounds_to_the_nearest_twentieth_of_a_degree() {
        let cell = Cell::of(-33.8688, 151.2093);
        assert_eq!(
            (cell.lat_text(), cell.lon_text()),
            ("-33.85".into(), "151.20".into())
        );
        let cell = Cell::of(64.1466, -21.9426);
        assert_eq!(
            (cell.lat_text(), cell.lon_text()),
            ("64.15".into(), "-21.95".into())
        );
    }

    #[test]
    fn nearby_places_share_a_cell_and_longitudes_wrap() {
        assert_eq!(Cell::of(-1.2921, 36.8219), Cell::of(-1.30, 36.81));
        assert_eq!(Cell::of(10.0, 190.0), Cell::of(10.0, -170.0));
        assert_eq!(Cell::of(0.001, -0.001).lat_text(), "0.00");
    }
}
