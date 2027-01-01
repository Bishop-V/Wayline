import type { GeoJSONSource, Map as MapLibreMap, PointLike, SymbolLayerSpecification } from 'maplibre-gl';
import type { Feature, FeatureCollection, Point as GeoJSONPoint } from 'geojson';
import type { IconNode } from 'lucide';
import { inUncoveredMap } from './map-renderer';
import {
  isResultPin, labelGap, pinHeadCenter, poiMarkerHeight, poiMarkerSize, poiPlaceKey, poiPlacement, resultDotDrop,
} from './pin-placement';
import type { MapClick, MapPlaceHover } from './map-renderer';
import type { PinFrame, PlacedPoi, PoiViewport } from './pin-placement';
import { labelGlow } from './map-palette';
import type { Theme } from './map-palette';
import {
  isBadgeKind, isRoundBadgeKind, pinOutlinePath, pinShadow, poiGlyph, poiSymbol, resultDot, resultPinColors, selectedPinColors, selectedPinDot, selectedPinPath, selectedPinSymbol,
} from './poi-symbols';
import { drawFacility, facilityBadgeSize } from './facility-icons';
import type { Place, Point } from './places';
import type { SavedMark } from './saved-lists';
import { motionAllowed, playPinMotion, selectionMotion } from './pin-animation';

// Place pins are drawn by the map itself as one symbol layer, so panning and zooming move them on the GPU
// instead of repositioning hundreds of page elements every frame. Which pins show, and where each label sits,
// comes from pin-placement.ts.

export const pinSourceId = 'place-pins';
const pinLayerId = 'place-pins';
const topPinLayerId = 'place-pins-top';
export const pinLayerIds = [topPinLayerId, pinLayerId];
const imagePrefix = 'wayline-pin:';
const labelLineHeight = 16;
/** Each pin is drawn once and read straight back, so its canvas stays off the GPU, where every read holds up the page. */
const readBack: CanvasRenderingContext2DSettings = { willReadFrequently: true };

type Glyph = Pick<Place, 'kind' | 'campus' | 'religion'>;
/** `dot` is a result's small red dot, `red` a result's red pin with its category's icon, `mark` a saved list's pin. */
type PinImage = { glyph: Glyph; theme: Theme; selected: boolean; dot?: boolean; red?: boolean; mark?: SavedMark; small?: boolean };
export type PinProperties = {
  icon: string;
  name: string;
  /** A newline and the smaller line under the name saying what kind of place it is, or nothing. */
  detail: string;
  /** The name's size against other place names: below 1 for an inner area's name, such as an off-leash area. */
  scale: number;
  anchor: 'left' | 'right' | 'top' | 'bottom' | 'center';
  offset: [number, number];
  /** Pixels the drawing moves down: a search result's small red dot is centred on the place, not standing on it. */
  iconOffset: [number, number];
  ink: string;
  dim: boolean;
  top: boolean;
  sort: number;
};

const themeColors = {
  light: { panel: '#ffffff', halo: '#ffffff', highlight: '#007687', selectedLabel: '#c5221f', shadow: 0.28 },
  dark: { panel: '#232323', halo: '#191a19', highlight: '#77d0dc', selectedLabel: '#f28b82', shadow: 0.45 },
} satisfies Record<Theme, Record<string, string | number>>;

/** Mixes two #rrggbb colours in sRGB, like CSS color-mix with `weight` of the first. */
export function mixColor(first: string, second: string, weight: number) {
  const channel = (hex: string, index: number) => Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16);
  return '#' + [0, 1, 2].map((index) => Math.round(channel(first, index) * weight + channel(second, index) * (1 - weight))
    .toString(16).padStart(2, '0')).join('');
}

/** Label colour for a pin, matching the page-element pins' label colours. */
export function pinInk(color: string, theme: Theme) {
  return theme === 'dark' ? mixColor(color, '#ffffff', 0.38) : mixColor(color, '#171717', 0.92);
}

function pinShape(glyph: Glyph, selected: boolean, dot = false, red = false, mark?: SavedMark) {
  if (selected) return 'selected';
  if (dot) return 'result';
  if (red) return 'result-pin';
  if (mark) return 'pin';
  if (isRoundBadgeKind(glyph.kind)) return 'round';
  return glyph.kind === 'parking' || glyph.kind === 'parking_entrance' ? 'parking' : isBadgeKind(glyph.kind) ? 'badge' : 'pin';
}

export function pinImageId(
  { kind, campus, religion }: Glyph, theme: Theme, selected: boolean, dot = false, red = false, mark?: SavedMark, small = false,
) {
  if (dot && !selected) return `${imagePrefix}${theme}:result`;
  if (mark && !selected) return `${imagePrefix}${theme}:saved:${mark.key}`;
  const faith = kind === 'place_of_worship' ? religion ?? '' : '';
  return `${imagePrefix}${theme}:${pinShape({ kind }, selected, false, red)}:${kind}:${campus ? 'campus' : ''}:${faith}${small && isBadgeKind(kind) ? ':small' : ''}`;
}

/** Turns one layout into map features: each pin's icon, label text and where the label sits. */
export function pinFeatures(frame: PinFrame, theme: Theme, featureId: (key: string) => number, small = false) {
  const size = labelSize(frame.rem);
  const em = (pixels: number) => Math.round(pixels / size * 1000) / 1000;
  const head = pinHeadCenter - poiMarkerHeight;
  const features: Feature<GeoJSONPoint, PinProperties>[] = [];
  for (const { id, place, label } of frame.pins) {
    const selected = id === frame.selectedKey;
    const result = frame.resultKeys.has(id);
    const dot = frame.dotKeys.has(id) && !selected;
    const red = isResultPin(id, frame);
    const mark = selected || dot || red ? undefined : frame.savedMarks.get(id);
    const drop = dot ? resultDotDrop : 0;
    const title = label.side === 'center' && !selected;
    const shrunk = small && !selected && !dot && !red && !mark && isBadgeKind(place.kind);
    const side = poiMarkerSize * (shrunk ? smallBadge : 1) / 2 + labelGap;
    const where = label.side === 'center' && selected ? 'right' : label.side;
    const [anchor, offset]: [PinProperties['anchor'], [number, number]] =
      where === 'left' ? ['right', [-em(side), em(head + drop)]]
        : where === 'below' ? ['top', [0, em(labelGap + drop)]]
          : where === 'above' ? ['bottom', [0, em(-poiMarkerHeight - labelGap + drop)]]
            : where === 'center' ? ['center', [0, 0]]
              : ['left', [em(side), em(head + drop)]];
    features.push({
      type: 'Feature',
      id: featureId(id),
      geometry: { type: 'Point', coordinates: [...place.point] },
      properties: {
        icon: title && !mark ? '' : pinImageId(place, theme, selected, dot, red, mark, small),
        name: label.side ? label.text : '',
        detail: label.side && label.text && label.detail ? '\n' + label.detail : '',
        scale: title ? label.scale ?? 1 : 1,
        // The pin layer hangs icons above the point, so a round badge is moved down to sit centred on it.
        anchor, offset, iconOffset: [0, !selected && !dot && !red && !mark && isRoundBadgeKind(place.kind) ? facilityBadgeSize / 2 : drop],
        ink: selected || red ? themeColors[theme].selectedLabel : pinInk(mark?.color ?? poiSymbol(place.kind, place.campus).color, theme),
        dim: frame.emphasize && !result && !selected,
        top: result || selected,
        sort: selected ? 1 : 0,
      },
    });
  }
  return { type: 'FeatureCollection', features } satisfies FeatureCollection<GeoJSONPoint, PinProperties>;
}

export const labelSize = (rem: number) => Math.round(rem * 0.8125 * 100) / 100;
const detailScale = 0.85;

/** The two pin layers: every placed pin, then results and the selected place drawn above them. */
export function pinLayers(theme: Theme, rem: number): SymbolLayerSpecification[] {
  const colors = themeColors[theme];
  const size = labelSize(rem);
  const layer = (id: string, top: boolean): SymbolLayerSpecification => ({
    id, type: 'symbol', source: pinSourceId,
    filter: top ? ['get', 'top'] : ['!', ['get', 'top']],
    layout: {
      'icon-image': ['get', 'icon'],
      'icon-anchor': 'bottom',
      'icon-offset': ['array', 'number', 2, ['get', 'iconOffset']],
      // Pins always show, and the map's own names make way for them rather than the other way round.
      // That keeps a pin and its name where they are while street and area names come and go.
      'icon-allow-overlap': true,
      'text-field': ['format', ['get', 'name'], { 'font-scale': ['get', 'scale'] }, ['get', 'detail'], { 'font-scale': detailScale }],
      'text-font': ['Noto Sans Regular'],
      'text-size': size,
      'text-line-height': labelLineHeight / size,
      'text-max-width': 100,
      'text-anchor': ['get', 'anchor'],
      'text-offset': ['array', 'number', 2, ['get', 'offset']],
      'text-justify': 'auto',
      'text-allow-overlap': true,
      // Placement already kept pins apart, so draw them in screen order like map pins usually stack.
      ...(top ? { 'symbol-sort-key': ['get', 'sort'] } : { 'symbol-z-order': 'viewport-y' }),
    },
    paint: {
      // The selected place keeps its red name; any other name turns the highlight colour under the pointer.
      'text-color': ['case', ['all', ['!=', ['get', 'sort'], 1], ['boolean', ['feature-state', 'hover'], false]], colors.highlight, ['get', 'ink']],
      'text-halo-color': colors.halo,
      'text-halo-width': labelGlow.width,
      'text-halo-blur': labelGlow.blur,
      // While the selected pin grows in, a copy on the page plays the animation and the map's own pin waits unseen.
      'icon-opacity': ['case', ['boolean', ['feature-state', 'growing'], false], 0, ['boolean', ['feature-state', 'hover'], false], 1, ['get', 'dim'], 0.45, 1],
      'text-opacity': ['case', ['boolean', ['feature-state', 'hover'], false], 1, ['get', 'dim'], 0.45, 1],
    },
  });
  return [layer(pinLayerId, false), layer(topPinLayerId, true)];
}

let scratchCanvas: HTMLCanvasElement | undefined;
let scratchContext: CanvasRenderingContext2D | undefined;
let cachedSelectedPinPath: Path2D | undefined;
let cachedPinOutlinePath: Path2D | undefined;
let cachedBadgePath: Path2D | undefined;
const glyphPathCache = new WeakMap<IconNode, Path2D>();

function getScratchCanvas(width: number, height: number) {
  if (!scratchCanvas || !scratchContext) {
    scratchCanvas = document.createElement('canvas');
    scratchContext = scratchCanvas.getContext('2d', readBack)!;
  }
  scratchCanvas.width = width;
  scratchCanvas.height = height;
  return { canvas: scratchCanvas, context: scratchContext };
}

function glyphPath(icon: IconNode) {
  const cached = glyphPathCache.get(icon);
  if (cached) return cached;
  const path = new Path2D();
  for (const [tag, attributes] of icon) {
    const value = (name: string) => Number(attributes[name] ?? 0);
    if (tag === 'path') path.addPath(new Path2D(String(attributes.d)));
    else if (tag === 'circle' || tag === 'ellipse') {
      const rx = tag === 'circle' ? value('r') : value('rx');
      const ry = tag === 'circle' ? value('r') : value('ry');
      path.moveTo(value('cx') + rx, value('cy'));
      path.ellipse(value('cx'), value('cy'), rx, ry, 0, 0, Math.PI * 2);
    } else if (tag === 'rect') {
      const radius = value('rx') || value('ry');
      if (radius && path.roundRect) path.roundRect(value('x'), value('y'), value('width'), value('height'), radius);
      else path.rect(value('x'), value('y'), value('width'), value('height'));
    } else if (tag === 'line') {
      path.moveTo(value('x1'), value('y1'));
      path.lineTo(value('x2'), value('y2'));
    } else if (tag === 'polyline' || tag === 'polygon') {
      const points = String(attributes.points).trim().split(/[\s,]+/).map(Number);
      for (let index = 0; index + 1 < points.length; index += 2) {
        if (index) path.lineTo(points[index], points[index + 1]);
        else path.moveTo(points[index], points[index + 1]);
      }
      if (tag === 'polygon') path.closePath();
    }
  }
  glyphPathCache.set(icon, path);
  return path;
}

/**
 * Draws a pin in the same 30 by 36 frame as the page-element pins, at the map's own pixel density. An image at
 * another density is resampled when drawn, which blurs it on 1.25x and 1.5x screens.
 */
function drawPin({ glyph, theme, selected, dot, red, mark, small }: PinImage, pixelRatio: number) {
  const colors = themeColors[theme];
  const shape = pinShape(glyph, selected, dot, red, mark);
  if (shape === 'round') {
    // The same badge as an information desk inside a building.
    const side = Math.ceil(facilityBadgeSize * pixelRatio);
    const { canvas, context } = getScratchCanvas(side, side);
    context.scale(pixelRatio, pixelRatio);
    drawFacility(context, 'information', theme);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  }
  const color = shape === 'result-pin' ? resultPinColors.fill : mark?.color ?? poiSymbol(glyph.kind, glyph.campus).color;
  // Every pin, the selected one included, is drawn at one size.
  const scale = poiMarkerSize / 30 * pixelRatio;
  // A selected stop keeps its square, with the red pin standing on top of it.
  const stacked = shape === 'selected' && isBadgeKind(glyph.kind);
  const badgeSize = small ? smallBadge : 1;
  const lift = stacked ? pinTip - (badgeMiddle - (badgeMiddle - badgeTop) * badgeSize) : 0;
  const { canvas, context } = getScratchCanvas(Math.ceil(30 * scale), Math.ceil((36 + lift) * scale));
  context.scale(scale, scale);
  context.lineJoin = 'round';
  if (shape === 'pin' || shape === 'result-pin' || shape === 'selected') {
    // A soft, blurred shadow, as under Google's pins. The ellipse is drawn off the canvas and only its blurred
    // shadow lands on it, which works in every browser; shadow sizes ignore the canvas scale, so they are scaled here.
    const away = 100;
    context.save();
    context.shadowColor = `rgba(0, 0, 0, ${colors.shadow})`;
    context.shadowBlur = pinShadow.blur * 2 * scale;
    context.shadowOffsetX = away * scale;
    context.beginPath();
    context.ellipse(pinShadow.cx - away, pinShadow.cy, pinShadow.rx, pinShadow.ry, 0, 0, Math.PI * 2);
    context.fillStyle = '#000';
    context.fill();
    context.restore();
  }
  if (shape === 'selected') {
    // A red map pin with a dark red dot and no icon, as Google Maps marks the place you picked.
    const marker = (cachedSelectedPinPath ??= new Path2D(selectedPinPath));
    context.fillStyle = selectedPinColors.fill;
    context.fill(marker);
    context.strokeStyle = selectedPinColors.edge;
    context.lineWidth = 1;
    context.stroke(marker);
    context.beginPath();
    context.arc(selectedPinDot.cx, selectedPinDot.cy, selectedPinDot.r, 0, Math.PI * 2);
    context.fillStyle = selectedPinColors.dot;
    context.fill();
    if (stacked) {
      context.translate(0, lift);
      drawBadge(context, poiSymbol(glyph.kind, glyph.campus).color, poiGlyph(glyph), theme, scale, badgeSize);
    }
    return context.getImageData(0, 0, canvas.width, canvas.height);
  }
  if (shape === 'result') {
    // A lower-ranked result with no room for a pin: a small red dot, the same for every kind of place.
    const disc = (radius: number, fill: string) => {
      context.beginPath();
      context.arc(resultDot.cx, resultDot.cy, radius, 0, Math.PI * 2);
      context.fillStyle = fill;
      context.fill();
    };
    context.save();
    context.shadowColor = `rgba(0, 0, 0, ${colors.shadow})`;
    context.shadowBlur = 2 * scale;
    context.shadowOffsetY = 0.5 * scale;
    disc(resultDot.r, resultDot.fill);
    context.restore();
    context.strokeStyle = resultDot.edgeColor;
    context.lineWidth = resultDot.edge;
    context.stroke();
    disc(resultDot.dotR, resultDot.dot);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  }
  if (shape === 'pin' || shape === 'result-pin') {
    // A result's pin is Wayline's pin in red, keeping its category's icon, as Google Maps shows search results.
    const outline = (cachedPinOutlinePath ??= new Path2D(pinOutlinePath));
    context.fillStyle = color;
    context.fill(outline);
    context.strokeStyle = shape === 'result-pin' ? resultPinColors.edge : '#ffffff';
    context.lineWidth = 2;
    context.stroke(outline);
  } else if (shape === 'badge') {
    drawBadge(context, color, poiGlyph(glyph), theme, scale, badgeSize);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  } else {
    context.beginPath();
    context.arc(15, 14.5, 10, 0, Math.PI * 2);
    context.fillStyle = colors.panel;
    context.fill();
    context.strokeStyle = color;
    context.lineWidth = 1.3;
    context.stroke();
  }
  const ink = shape !== 'parking' ? '#ffffff'
    : theme === 'dark' ? mixColor(color, '#ffffff', 0.45) : color;
  drawGlyph(context, mark?.glyph ?? poiGlyph(glyph), ink, 16);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

/** Where the selected pin's tip is, and the square badge's top edge, in the 30 by 36 frame. */
const pinTip = 34.5;
const badgeTop = 2;
const badgeMiddle = 14.5;
/** Stops and stations are this much smaller while the map isn't showing transit, as on Google Maps. */
const smallBadge = 0.72;

/** A glyph `size` units across, centred on the pin's head. */
function drawGlyph(context: CanvasRenderingContext2D, symbol: ReturnType<typeof poiGlyph>, ink: string, size: number) {
  context.save();
  context.translate(15 - size / 2, 14.5 - size / 2);
  context.scale(size / 24, size / 24);
  if ('icon' in symbol) {
    context.strokeStyle = ink;
    context.lineWidth = 2.25;
    context.lineCap = 'round';
    context.stroke(glyphPath(symbol.icon));
  } else {
    context.fillStyle = ink;
    context.font = '21px sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(symbol.character, 12, 12);
  }
  context.restore();
}

/** A rounded square with no pointer, a thin light edge and a soft shadow. */
function drawBadge(context: CanvasRenderingContext2D, color: string, symbol: ReturnType<typeof poiGlyph>,
  theme: Theme, scale: number, size: number) {
  context.save();
  context.translate(15 * (1 - size), badgeMiddle * (1 - size));
  context.scale(size, size);
  const badge = (cachedBadgePath ??= (() => {
    const path = new Path2D();
    if (path.roundRect) path.roundRect(2.5, badgeTop, 25, 25, 6);
    else path.rect(2.5, badgeTop, 25, 25);
    return path;
  })());
  context.save();
  context.shadowColor = `rgba(0, 0, 0, ${themeColors[theme].shadow})`;
  context.shadowBlur = 2 * scale;
  context.shadowOffsetY = 0.5 * scale;
  // Lifted a little in the dark theme, where the slate would sink into the land.
  context.fillStyle = theme === 'dark' ? mixColor(color, '#ffffff', 0.85) : color;
  context.fill(badge);
  context.restore();
  context.strokeStyle = theme === 'dark' ? '#dfe7ee' : '#ffffff';
  context.lineWidth = 1.8;
  context.stroke(badge);
  drawGlyph(context, symbol, '#ffffff', 17);
  context.restore();
}

/** Native map pins, with the same hover previews, clicks and keyboard access as before. */
export function mapPinLayer(
  map: MapLibreMap,
  viewport: () => PoiViewport,
  click: MapClick,
  hover: MapPlaceHover,
  onReady?: (fromServer?: boolean) => void,
) {
  let theme: Theme = 'light';
  let frame: PinFrame | undefined;
  let drawn = '';
  /** Whether the map shows transit, where stops and stations have their full size. */
  let transit = false;
  let layersRem = 0;
  let placesById = new Map<number, PlacedPoi>();
  const ids = new Map<string, number>();
  const images = new Map<string, PinImage>();
  let hovered: number | undefined;
  let focused: number | undefined;
  let externalHighlight: number | undefined;
  let highlighted: number | undefined;
  const featureId = (key: string) => {
    let id = ids.get(key);
    if (id === undefined) ids.set(key, id = ids.size + 1);
    return id;
  };

  // Each visible pin also has a transparent button, so the pins can be reached with Tab and opened with Enter.
  const keys = document.createElement('div');
  keys.className = 'map-pin-keys';
  map.getCanvasContainer().after(keys);
  const buttons = new Map<number, {
    button: HTMLButtonElement;
    pin: PlacedPoi;
    transform?: string;
    width?: string;
    height?: string;
    ariaCurrent?: boolean;
  }>();
  let wantedNow = new Set<number>();

  // The map can't scale one pin smoothly without laying out every pin again, so the selected pin's grow and shrink
  // play on a copy of the red pin on the page, over the map, for the fraction of a second they last.
  const motionLayer = document.createElement('div');
  motionLayer.className = 'map-pin-motion';
  keys.after(motionLayer);
  const moving = new Set<{ element: HTMLElement; point: Point; key: string }>();
  const motion = selectionMotion();
  let growing: number | undefined;

  function placeMoving({ element, point }: { element: HTMLElement; point: Point }) {
    const { x, y } = map.project(point);
    element.style.transform = `translate(${x - poiMarkerSize / 2}px, ${y - poiMarkerSize * 36 / 30}px)`;
  }

  function setGrowing(id: number | undefined) {
    const source = map.getSource(pinSourceId) ? pinSourceId : undefined;
    if (source && growing !== undefined) map.setFeatureState({ source, id: growing }, { growing: false });
    if (source && id !== undefined) map.setFeatureState({ source, id }, { growing: true });
    growing = source ? id : undefined;
  }

  function playMotion(kind: 'enter' | 'leave', key: string, point: Point) {
    if (!motionAllowed()) return;
    const element = document.createElement('span');
    element.className = 'selected-map-pin';
    element.style.width = poiMarkerSize + 'px';
    element.style.height = poiMarkerSize * 36 / 30 + 'px';
    // Growing in replaces the map's pin, shadow and all; shrinking away sits over the place's own pin coming back.
    element.append(selectedPinSymbol(kind === 'enter'));
    const id = featureId(key);
    // A pin let go before it finished growing goes straight to shrinking, so it never shows twice.
    for (const other of moving) {
      if (other.key !== key) continue;
      other.element.remove();
      moving.delete(other);
    }
    if (growing === id) setGrowing(undefined);
    const entry = { element, point, key };
    placeMoving(entry);
    motionLayer.append(element);
    moving.add(entry);
    if (kind === 'enter') setGrowing(id);
    playPinMotion(element, kind, () => {
      moving.delete(entry);
      if (kind === 'enter' && growing === id) {
        setGrowing(undefined);
        // Keep the copy until the map has drawn its own pin again, so there is no frame with neither.
        map.once('render', () => element.remove());
        map.triggerRepaint();
      } else {
        element.remove();
      }
    });
  }

  function setHighlight() {
    const next = focused ?? hovered ?? externalHighlight;
    if (next === highlighted) return;
    const source = map.getSource(pinSourceId) ? pinSourceId : undefined;
    if (source && highlighted !== undefined) map.setFeatureState({ source, id: highlighted }, { hover: false });
    if (source && next !== undefined) map.setFeatureState({ source, id: next }, { hover: true });
    highlighted = source ? next : undefined;
  }

  function pinRect({ id, place, label }: PlacedPoi, selected: boolean, projected?: { x: number; y: number }) {
    const { x, y } = projected ?? map.project(place.point);
    if (!selected && frame?.dotKeys.has(id)) {
      // A small dot is centred on the place; keep its target big enough to point at.
      const half = Math.max(resultDot.r + resultDot.edge, 8);
      return { left: x - half, top: y - half, width: half * 2, height: half * 2 };
    }
    if (label.side === 'center' && !selected && label.bounds) {
      const { left, top, right, bottom } = label.bounds;
      return { left: x + left, top: y + top, width: right - left, height: bottom - top };
    }
    if (!selected && isRoundBadgeKind(place.kind) && !frame?.savedMarks.has(id) && !(frame && isResultPin(id, frame))) {
      return { left: x - facilityBadgeSize / 2, top: y - facilityBadgeSize / 2, width: facilityBadgeSize, height: facilityBadgeSize };
    }
    return { left: x - poiMarkerSize / 2, top: y - poiMarkerHeight, width: poiMarkerSize, height: poiMarkerHeight };
  }

  function placeButton(entry: {
    button: HTMLButtonElement;
    pin: PlacedPoi;
    transform?: string;
    width?: string;
    height?: string;
  }, projected?: { x: number; y: number }) {
    const { button, pin } = entry;
    const { left, top, width, height } = pinRect(pin, pin.id === frame?.selectedKey, projected);
    const transform = `translate(${left}px, ${top}px)`;
    const widthPx = width + 'px';
    const heightPx = height + 'px';
    if (entry.transform !== transform) {
      entry.transform = transform;
      button.style.transform = transform;
    }
    if (entry.width !== widthPx) {
      entry.width = widthPx;
      button.style.width = widthPx;
    }
    if (entry.height !== heightPx) {
      entry.height = heightPx;
      button.style.height = heightPx;
    }
  }

  function updateKeys({ pins, width, height, selectedKey }: PinFrame) {
    const inView = pins.filter(({ x, y }) => x >= 0 && x <= width && y >= 0 && y <= height)
      .sort((a, b) => Math.round(a.y / 40) - Math.round(b.y / 40) || a.x - b.x);
    const wanted = new Set(inView.map(({ id }) => featureId(id)));
    for (const [id, { button }] of buttons) {
      if (wanted.has(id) || button === document.activeElement) continue;
      button.remove();
      buttons.delete(id);
    }
    inView.forEach((pin, index) => {
      const id = featureId(pin.id);
      let entry = buttons.get(id);
      if (!entry) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'map-pin-key';
        button.addEventListener('click', (event) => {
          const current = buttons.get(id)?.pin.place;
          if (!current) return;
          hover.hide();
          click(current.point, current, event.detail === 0);
        });
        button.addEventListener('focus', () => {
          focused = id;
          setHighlight();
        });
        button.addEventListener('blur', () => {
          if (focused !== id) return;
          focused = undefined;
          setHighlight();
          if (!wantedNow.has(id)) {
            button.remove();
            buttons.delete(id);
          }
        });
        entry = { button, pin };
        buttons.set(id, entry);
      }
      entry.pin = pin;
      const { button } = entry;
      if (button.getAttribute('aria-label') !== pin.place.name) button.setAttribute('aria-label', pin.place.name);
      const current = pin.id === selectedKey;
      if (entry.ariaCurrent !== current) {
        entry.ariaCurrent = current;
        if (current) button.setAttribute('aria-current', 'true');
        else button.removeAttribute('aria-current');
      }
      placeButton(entry, pin);
      // Keep Tab order top to bottom, left to right, without moving the focused button.
      const slot = keys.children[index];
      if (slot !== button && button !== document.activeElement) keys.insertBefore(button, slot ?? null);
    });
    wantedNow = wanted;
  }

  function ensureImage(id: string, image?: PinImage) {
    const spec = image ?? images.get(id);
    if (!spec || map.hasImage(id)) return;
    images.set(id, spec);
    const pixelRatio = map.getPixelRatio();
    map.addImage(id, drawPin(spec, pixelRatio), { pixelRatio });
  }

  function frameSignature(next: PinFrame, small: boolean) {
    const lines = new Array<string>(next.pins.length);
    for (let i = 0; i < next.pins.length; i++) {
      const { id, place, label } = next.pins[i];
      const selected = id === next.selectedKey;
      const result = next.resultKeys.has(id);
      const dot = next.dotKeys.has(id) && !selected;
      const red = isResultPin(id, next);
      const mark = selected || dot || red ? undefined : next.savedMarks.get(id);
      const title = label.side === 'center' && !selected;
      const icon = title && !mark ? '' : pinImageId(place, theme, selected, dot, red, mark, small);
      const name = label.side ? label.text : '';
      const detail = label.side && label.detail ? label.detail : '';
      const scale = title ? label.scale ?? 1 : 1;
      const anchor = label.side === 'center' && selected ? 'right' : label.side;
      const dim = next.emphasize && !result && !selected;
      const top = result || selected;
      lines[i] = `${featureId(id)}|${icon}|${name}|${detail}|${anchor}|${scale}|${dim}|${top}|${selected}`;
    }
    return theme + next.rem + small + '\n' + lines.join('\n');
  }

  function draw(next: PinFrame, force = false) {
    frame = next;
    updateKeys(next);
    const { enter, leave } = motion(next);
    // A square badge stays put under the red pin, so there is nothing to grow from or shrink back to.
    const squared = (key: string) => next.pins.some(({ id, place }) => id === key && isBadgeKind(place.kind));
    if (leave && !squared(leave.key)) playMotion('leave', leave.key, leave.point);
    if (enter && !squared(enter.key)) playMotion('enter', enter.key, enter.point);
    const source = map.getSource(pinSourceId) as GeoJSONSource | undefined;
    if (!source) return;
    if (layersRem !== next.rem) {
      layersRem = next.rem;
      for (const layer of pinLayers(theme, next.rem)) {
        map.setLayoutProperty(layer.id, 'text-size', layer.layout!['text-size']);
        map.setLayoutProperty(layer.id, 'text-line-height', layer.layout!['text-line-height']);
      }
    }
    const small = !transit;
    // Panning re-runs the layout often; only build and send new GeoJSON when something visible changed.
    const signature = frameSignature(next, small);
    if (!force && signature === drawn) return;
    drawn = signature;
    const data = pinFeatures(next, theme, featureId, small);
    placesById = new Map(next.pins.map((pin) => [featureId(pin.id), pin]));
    for (let i = 0; i < next.pins.length; i++) {
      const { id, place } = next.pins[i];
      const icon = data.features[i].properties.icon;
      if (!icon) continue;
      const selected = id === next.selectedKey;
      const dot = next.dotKeys.has(id) && !selected;
      const red = isResultPin(id, next);
      const mark = selected || dot || red ? undefined : next.savedMarks.get(id);
      ensureImage(icon, { glyph: place, theme, selected, dot, red, mark, small });
    }
    source.setData(data);
  }

  const placement = poiPlacement(viewport, draw, onReady);

  function pinAt(point: PointLike) {
    if (!map.getLayer(topPinLayerId)) return;
    const [x, y] = Array.isArray(point) ? point : [point.x, point.y];
    const hit = map.queryRenderedFeatures([[x - 2, y - 2], [x + 2, y + 2]], { layers: pinLayerIds })
      .find(({ id }) => typeof id === 'number' && placesById.has(id));
    return hit && { id: hit.id as number, pin: placesById.get(hit.id as number)! };
  }

  map.on('styleimagemissing', ({ id }) => {
    if (id.startsWith(imagePrefix)) ensureImage(id);
  });
  map.on('move', () => {
    const entry = focused === undefined ? undefined : buttons.get(focused);
    if (entry) placeButton(entry);
    for (const pin of moving) placeMoving(pin);
  });

  return {
    layerIds: pinLayerIds,
    scheduleLayout: placement.scheduleLayout,
    schedulePan: placement.schedulePan,
    setIndoorRooms: placement.setIndoorRooms,
    setStopNames: placement.setStopNames,
    setResults: placement.setResults,
    select: placement.select,
    setSaved: placement.setSaved,
    setTransit(on: boolean) {
      if (transit === on) return;
      transit = on;
      if (frame) draw(frame);
    },
    /** Adds the pin source and layers on top of the current style; call after every style load. */
    addLayers(next: Theme) {
      theme = next;
      hovered = focused = externalHighlight = highlighted = growing = undefined;
      const rem = frame?.rem ?? 16;
      layersRem = rem;
      map.addSource(pinSourceId, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      for (const layer of pinLayers(theme, rem)) map.addLayer(layer);
      if (frame) draw(frame, true);
    },
    /** The place whose pin or label is under a screen point, if any. */
    placeAt(point: PointLike) {
      return pinAt(point)?.pin.place;
    },
    /** Highlights a place's pin from an external list row, or clears that highlight. */
    highlightPlace(place?: Place) {
      externalHighlight = place ? ids.get(poiPlaceKey(place)) : undefined;
      setHighlight();
    },
    /** Where a place's pin is on the page, when it is drawn and in view. */
    pinAnchor(place: Place) {
      const key = poiPlaceKey(place);
      const id = ids.get(key);
      const pin = (id !== undefined ? placesById.get(id) : undefined)
        ?? (placesById.size === 0 ? frame?.pins.find((candidate) => candidate.id === key) : undefined);
      if (!pin) return;
      const rect = pinRect(pin, pin.id === frame?.selectedKey);
      const canvas = map.getCanvas().getBoundingClientRect();
      const anchor = new DOMRect(canvas.left + rect.left, canvas.top + rect.top, rect.width, rect.height);
      return inUncoveredMap(anchor) ? anchor : undefined;
    },
    /** Highlights the pin under the pointer and returns what a hover preview should anchor to. */
    hoverAt(point?: PointLike) {
      const hit = point === undefined ? undefined : pinAt(point);
      hovered = hit ? hit.id : undefined;
      setHighlight();
      if (!hit) return;
      const rect = pinRect(hit.pin, hit.pin.id === frame?.selectedKey);
      const canvas = map.getCanvas().getBoundingClientRect();
      return { place: hit.pin.place, anchor: new DOMRect(canvas.left + rect.left, canvas.top + rect.top, rect.width, rect.height) };
    },
  };
}
