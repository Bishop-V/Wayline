import type { Point } from './places';
import { serverWeather, thisSite } from './server-api';

type Forecast = {
  time: string;
  data: {
    instant?: { details?: { air_temperature?: number } };
    next_1_hours?: { summary?: { symbol_code?: string } };
    next_6_hours?: { summary?: { symbol_code?: string } };
  };
};

/** What the info button beside a forecast is called. */
export const weatherCreditLabel = 'Forecast source and licence';

export function weatherCell([lon, lat]: Point) {
  const round = (value: number) => (Math.round(value * 20) / 20).toFixed(2);
  return new URLSearchParams({ lat: round(lat), lon: round(lon) }).toString();
}

/** The forecast for a cell from `weatherCell`: this site's Wayline server first, then the older forecast path. */
export async function areaForecast(cell: string) {
  const params = new URLSearchParams(cell);
  const point: Point = [Number(params.get('lon')), Number(params.get('lat'))];
  try {
    const answer = await serverWeather(thisSite(), point, { signal: AbortSignal.timeout(8000) });
    return { temperature: Math.round(answer.temperature_c), ...summarize(answer.symbol ?? '') };
  } catch {
    // Until every Wayline site runs the server's context module.
    return legacyForecast(cell);
  }
}

async function legacyForecast(cell: string) {
  const url = new URL(import.meta.env.BASE_URL + 'api/weather', document.baseURI);
  url.search = cell;
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error('Forecast unavailable');
  const data = await response.json() as { properties?: { timeseries?: Forecast[] } };
  const forecast = data.properties?.timeseries?.[0];
  const temperature = forecast?.data.instant?.details?.air_temperature;
  if (typeof temperature !== 'number' || !Number.isFinite(temperature)) throw new Error('Temperature unavailable');
  const symbol = forecast?.data.next_1_hours?.summary?.symbol_code
    ?? forecast?.data.next_6_hours?.summary?.symbol_code ?? '';
  return { temperature: Math.round(temperature), ...summarize(symbol) };
}

function summarize(symbol: string) {
  const code = symbol.replace(/_(day|night|polartwilight)$/, '');
  if (code.includes('thunder')) return { label: 'Thunderstorms', icon: 'cloud-lightning' };
  if (code.includes('snow')) return { label: 'Snow', icon: 'cloud-snow' };
  if (code.includes('sleet')) return { label: 'Sleet', icon: 'cloud-snow' };
  if (code.includes('rain')) return { label: 'Rain', icon: 'cloud-rain' };
  if (code === 'fog') return { label: 'Fog', icon: 'cloud-fog' };
  if (code === 'cloudy') return { label: 'Cloudy', icon: 'cloud' };
  if (code === 'partlycloudy' || code === 'fair') return { label: 'Partly cloudy', icon: symbol.endsWith('_night') ? 'cloud-moon' : 'cloud-sun' };
  if (code === 'clearsky') return { label: 'Clear skies', icon: symbol.endsWith('_night') ? 'moon' : 'sun' };
  return { label: 'Current forecast', icon: 'cloud' };
}
