//! How far a result is from where the search is, and how much that counts.

/// A query origin with its latitude trigonometry precomputed once instead of per scored hit.
#[derive(Clone, Copy)]
pub(crate) struct NearPoint {
    lon: f64,
    lat_rad: f64,
    cos_lat: f64,
}

impl NearPoint {
    pub(crate) fn new([lon, lat]: [f64; 2]) -> Self {
        let lat_rad = lat.to_radians();
        Self {
            lon,
            lat_rad,
            cos_lat: lat_rad.cos(),
        }
    }

    /// The squared half-chord term `a` of the haversine formula, strictly monotonic in distance.
    pub(crate) fn haversine_a(self, [lon, lat]: [f64; 2]) -> f64 {
        let lat2 = lat.to_radians();
        let half_lat = (lat2 - self.lat_rad) * 0.5;
        let half_lon = (lon - self.lon).to_radians() * 0.5;
        let sin_lat = half_lat.sin();
        let sin_lon = half_lon.sin();
        sin_lat * sin_lat + self.cos_lat * lat2.cos() * sin_lon * sin_lon
    }

    /// The great-circle distance to `point` in kilometres.
    pub(crate) fn kilometres(self, point: [f64; 2]) -> f64 {
        const EARTH_RADIUS_KM: f64 = 6371.0;
        2.0 * EARTH_RADIUS_KM * self.haversine_a(point).sqrt().min(1.0).asin()
    }

    /// From 1.5 at the query's position down towards 0.5 far away: 1.0 at 10 km.
    pub(crate) fn closeness(self, point: [f64; 2]) -> f64 {
        0.5 + 1.0 / (1.0 + self.kilometres(point) / 10.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closer_results_count_for_more() {
        let here = NearPoint::new([13.4, 52.5]);
        assert!((here.closeness([13.4, 52.5]) - 1.5).abs() < 1e-9);
        assert!(here.closeness([13.5, 52.5]) > here.closeness([14.4, 52.5]));
        assert!(here.closeness([-120.0, 50.0]) > 0.5);
        assert!(here.haversine_a([13.4, 52.5]) < here.haversine_a([13.5, 52.5]));
        assert!(here.haversine_a([13.5, 52.5]) < here.haversine_a([14.4, 52.5]));
    }

    #[test]
    fn distances_are_great_circle() {
        let berlin = NearPoint::new([13.405, 52.52]);
        let paris = [2.352, 48.857];
        assert!(berlin.kilometres([13.405, 52.52]) < 1e-9);
        let km = berlin.kilometres(paris);
        assert!((870.0..890.0).contains(&km), "{km}");
        let one_degree = NearPoint::new([0.0, 0.0]).kilometres([0.0, 1.0]);
        assert!((one_degree - 111.195).abs() < 0.01, "{one_degree}");
    }
}
