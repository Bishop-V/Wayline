// Saving a route as a GPX track, as Google Maps' directions offer no such file but route planners commonly do.
import { decodeLine } from './motis';
import type { Journey } from './motis';
import { element } from './ui';

/** The route as a GPX file's text, one track segment per leg, or undefined when it has no line to save. */
export function journeyGpx(journey: Pick<Journey, 'legs'>, transitCredit?: string) {
  const segments = journey.legs.map((leg) => decodeLine(leg.legGeometry))
    .filter((line) => line.length > 1)
    .map((line) => '<trkseg>' + line.map(([lon, lat]) => '<trkpt lat="' + lat + '" lon="' + lon + '"/>').join('') + '</trkseg>');
  if (!segments.length) return undefined;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Wayline" xmlns="http://www.topografix.com/GPX/1/1">',
    '<metadata><name>Wayline route</name><desc>Map data from OpenStreetMap contributors.'
      + (transitCredit ? ' ' + transitCredit.replace(/[<>&]/g, '') : '') + '</desc></metadata>',
    '<trk><name>Wayline route</name>' + segments.join('') + '</trk></gpx>',
  ].join('');
}

/** Downloads the route as wayline-<mode>.gpx. A transit route credits the timetable's publisher. */
export function saveJourney(journey: Journey, mode: string, transitCredit?: string) {
  const text = journeyGpx(journey, mode === 'TRANSIT' ? transitCredit : undefined);
  if (!text) return;
  const url = URL.createObjectURL(new Blob([text], { type: 'application/gpx+xml' }));
  const link = element('a');
  link.download = 'wayline-' + mode.toLowerCase() + '.gpx';
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
