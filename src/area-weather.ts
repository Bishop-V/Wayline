// The weather card under the search box, for the middle of the map.
import { creditButton } from './credit-button';
import type { Point } from './places';
import { byId, icon } from './ui';
import { areaForecast, weatherCell, weatherCreditLabel } from './weather';

/** About 600 km across on a laptop. Further out, the weather at the middle says little about the rest. */
const minZoom = 7;
const keepForecast = 15 * 60_000;
const retryAfter = 60_000;

type AreaWeatherHost = {
  /** The part of the map on screen, once there is a map. */
  viewport(): { center: Point; zoom: number } | undefined;
  /** Whether there is room for the card now. */
  wanted(): boolean;
};

export function createAreaWeather({ viewport, wanted }: AreaWeatherHost) {
  const card = byId('area-weather');
  const temperature = byId('area-weather-temperature');
  const condition = byId('area-weather-condition');
  const picture = byId('area-weather-icon');
  const credit = creditButton(byId('area-weather-credit'), weatherCreditLabel);
  let request: { cell: string; until: number } | undefined;
  credit.hidden = true;
  picture.parentElement?.append(credit);

  async function load(cell: string) {
    const current = { cell, until: Date.now() + retryAfter };
    request = current;
    temperature.textContent = '';
    condition.textContent = 'Loading weather…';
    credit.hidden = true;
    picture.replaceChildren(icon('cloud'));
    const forecast = await areaForecast(cell).catch(() => undefined);
    if (request !== current) return;
    if (!forecast) {
      condition.textContent = 'Weather unavailable';
      return;
    }
    current.until = Date.now() + keepForecast;
    temperature.textContent = forecast.temperature + '°C';
    condition.textContent = forecast.label;
    credit.hidden = false;
    picture.replaceChildren(icon(forecast.icon));
  }

  return {
    get shown() { return !card.hidden; },
    /** Shows the weather where the map is, once it's close enough for one forecast to fit all of it. */
    show() {
      const view = viewport();
      card.hidden = !view || !wanted() || view.zoom < minZoom;
      if (!view || card.hidden) return;
      const cell = weatherCell(view.center);
      if (request?.cell !== cell || request.until <= Date.now()) void load(cell);
    },
  };
}
