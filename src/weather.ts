import type { Point } from './places';
import { serverWeather, thisSite } from './server-api';

/** What the info button beside a forecast is called. */
export const weatherCreditLabel = 'Forecast source and licence';

export function weatherCell([lon, lat]: Point) {
  const round = (value: number) => (Math.round(value * 20) / 20).toFixed(2);
  return new URLSearchParams({ lat: round(lat), lon: round(lon) }).toString();
}

/** The forecast for a cell from `weatherCell`, from this site's Wayline server. */
export async function areaForecast(cell: string) {
  const params = new URLSearchParams(cell);
  const point: Point = [Number(params.get('lon')), Number(params.get('lat'))];
  const answer = await serverWeather(thisSite(), point, { signal: AbortSignal.timeout(8000) });
  return { temperature: Math.round(answer.temperature_c), ...summarize(answer.symbol ?? '') };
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
