// The map's "Measure distance" tool, like Google Maps': a path of points added by clicking the map, shown with its
// total length, and with its area once the path is closed. Points can be dragged, removed or used to close the path.
import { formatMeasuredArea, formatMeasuredDistance, formatShortMeasuredDistance, pathLength, polygonArea } from './map-measure';
import type { MapView, MeasureEdit } from './map-renderer';
import type { Point } from './places';

export type MeasureHost = {
  /** The map, once it has loaded. */
  map: () => MapView | undefined;
  /** Runs before measuring starts, to clear whatever else the map is showing. */
  beforeStart: () => void;
  /** Gives the map keyboard focus back when the tool closes. */
  focusMap: () => void;
  /** True on a touch screen, where the hint says Tap rather than Click. */
  touch: () => boolean;
};

export type MeasureTool = {
  readonly active: boolean;
  start(point?: Point): void;
  /** Adds a point to the end of the path, opening it again if it was closed. */
  extend(point: Point): void;
  stop(restoreFocus?: boolean): void;
  /** Draws the path and totals again, as after a change of distance units. */
  redraw(): void;
};

/** Runs the tool in its panel (#measure-panel in index.html). */
export function createMeasureTool(panel: HTMLElement, host: MeasureHost): MeasureTool {
  const part = (id: string) => panel.querySelector<HTMLElement>('#' + id)!;
  const hint = part('measure-hint');
  const area = part('measure-area');
  const total = part('measure-total');
  let points: Point[] = [];
  let closed = false;

  const edit: MeasureEdit = {
    move(index, point) {
      points = points.map((current, i) => i === index ? point : current);
      draw();
    },
    remove(index) {
      points = points.filter((_, i) => i !== index);
      if (points.length < 3) closed = false;
      if (points.length) draw();
      else stop(true);
    },
    close() {
      if (points.length < 3) return;
      closed = true;
      draw();
    },
  };

  function draw() {
    const isClosed = closed && points.length >= 3;
    const length = pathLength(points, isClosed);
    const label = points.length > 1 ? formatShortMeasuredDistance(length) : undefined;
    host.map()?.setMeasure(points, edit, { closed: isClosed, label });
    if (isClosed) {
      area.textContent = 'Total area: ' + formatMeasuredArea(polygonArea(points));
      area.hidden = false;
    } else {
      area.textContent = '';
      area.hidden = true;
    }
    total.textContent = 'Total distance: ' + formatMeasuredDistance(length);
  }

  function start(point?: Point) {
    host.beforeStart();
    points = point ? [point] : [];
    closed = false;
    hint.textContent = (host.touch() ? 'Tap' : 'Click') + ' on the map to add to your path';
    panel.hidden = false;
    draw();
  }

  function stop(restoreFocus = false) {
    if (panel.hidden) return;
    const wasFocused = panel.contains(document.activeElement);
    panel.hidden = true;
    points = [];
    closed = false;
    area.hidden = true;
    host.map()?.setMeasure([]);
    if (restoreFocus || wasFocused) host.focusMap();
  }

  part('measure-close').addEventListener('click', () => stop(true));

  return {
    get active() { return !panel.hidden; },
    start,
    extend(point) {
      closed = false;
      points = [...points, point];
      draw();
    },
    stop,
    redraw: draw,
  };
}
