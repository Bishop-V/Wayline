use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::Source;

/// Who provides the data behind an answer, credited as its licence asks. Apps show it beside
/// the data.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct Provider {
    /// The provider's name, for people: `MET Norway`.
    pub name: String,
    /// The provider's web page.
    pub url: String,
    /// The licence the data is under, as an SPDX id where there is one: `CC-BY-4.0`.
    pub licence: String,
}

/// The answer to `GET /api/wayline/v1/weather`: the forecast for the next hour near a place.
///
/// The position is rounded to a grid of 0.05 degrees (about 5 km) before the provider is asked,
/// and the answer is for that grid point, so nearby places share one answer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Weather {
    /// The server that answered.
    pub source: Source,
    /// Who made the forecast.
    pub provider: Provider,
    /// The grid point the forecast is for, latitude in degrees.
    pub lat: f64,
    /// The grid point the forecast is for, longitude in degrees.
    pub lon: f64,
    /// The time the forecast is for, in RFC 3339.
    pub time: String,
    /// The air temperature, in degrees Celsius.
    pub temperature_c: f64,
    /// The sky and precipitation for the next hours as a symbol code, such as `clearsky_day`,
    /// `partlycloudy_night` or `lightrain`. Missing when the provider gave none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub symbol: Option<String>,
}

/// The answer to `GET /api/wayline/v1/air-quality`: the current air quality index at each
/// position asked for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct AirQuality {
    /// The server that answered.
    pub source: Source,
    /// Who provided the readings.
    pub provider: Provider,
    /// One reading for each position asked for, in the same order.
    pub readings: Vec<AirReading>,
}

/// The air quality at one position, rounded to a grid of 0.05 degrees (about 5 km).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct AirReading {
    /// The grid point's latitude, in degrees.
    pub lat: f64,
    /// The grid point's longitude, in degrees.
    pub lon: f64,
    /// The European air quality index (0 and up; above 100 is extremely poor). Missing when
    /// the provider has no reading here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub european_aqi: Option<u32>,
    /// The United States air quality index (0 to 500). Missing when the provider has no
    /// reading here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub us_aqi: Option<u32>,
}

/// The answer to `POST /api/wayline/v1/oauth/wikimedia/token`: a Wikimedia access token for
/// the person signing in, to upload photos to Wikimedia Commons in their name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct WikimediaToken {
    /// The access token.
    pub access_token: String,
    /// The token type, `Bearer`.
    pub token_type: String,
    /// Seconds until the access token stops working.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_in: Option<u64>,
    /// A token that gets a new access token, when Wikimedia gave one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
}
