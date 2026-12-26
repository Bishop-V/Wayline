// The small badges for things inside buildings: stairs, escalators, lifts, information, telephones, restrooms and
// baby changing. Drawn here, not copied from any map's icons.

import type { Theme } from './map-palette';

export const facilityBadgeSize = 22;

export const facilityBadges = ['stairs', 'escalator', 'elevator', 'information', 'phone', 'restroom', 'men', 'women', 'changing'] as const;
export type FacilityBadge = typeof facilityBadges[number];
export const facilityImage = (badge: FacilityBadge) => `wayline-facility-${badge}`;

export type Facility = { facility: string; levels: number[]; osm: string; male?: boolean; female?: boolean };

/** The badge for a facility. Restrooms for one sex say so; any other shows both figures. Nothing for unknown kinds. */
export function facilityBadge({ facility, male, female }: { facility: string; male?: boolean; female?: boolean }): FacilityBadge | undefined {
  if (facility === 'toilets') return male && !female ? 'men' : female && !male ? 'women' : 'restroom';
  return (facilityBadges as readonly string[]).includes(facility) ? facility as FacilityBadge : undefined;
}

/** The name under a restroom badge, close in. Other badges say what they are by themselves. */
export function facilityName(badge: FacilityBadge) {
  return badge === 'men' ? "Men's restroom" : badge === 'women' ? "Women's restroom" : badge === 'restroom' ? 'Restroom' : undefined;
}

export function facilityColors(badge: FacilityBadge, theme: Theme) {
  const restroom = badge === 'restroom' || badge === 'men' || badge === 'women' || badge === 'changing';
  if (theme === 'dark') return restroom ? { fill: '#262b40', edge: '#4a5382', glyph: '#aab6ff' } : { fill: '#252e35', edge: '#48606e', glyph: '#9cc4dc' };
  return restroom ? { fill: '#f9faff', edge: '#c3c9ee', glyph: '#5064cb' } : { fill: '#ffffff', edge: '#a7bfcb', glyph: '#588ba7' };
}

type Drawing = Pick<CanvasRenderingContext2D,
  'beginPath' | 'moveTo' | 'lineTo' | 'arc' | 'closePath' | 'fill' | 'stroke' | 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'lineCap'>;

/** Draws one badge in CSS pixels, {@link facilityBadgeSize} square. */
export function drawFacility(context: Drawing, badge: FacilityBadge, theme: Theme) {
  const colors = facilityColors(badge, theme);
  const circle = (x: number, y: number, radius: number) => {
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  };
  const path = (points: number[][]) => {
    context.beginPath();
    points.forEach(([x, y], i) => i ? context.lineTo(x, y) : context.moveTo(x, y));
  };
  const shape = (points: number[][]) => { path(points); context.closePath(); context.fill(); };
  const line = (points: number[][]) => { path(points); context.stroke(); };
  context.fillStyle = colors.edge;
  circle(11, 11, 11);
  context.fillStyle = colors.fill;
  circle(11, 11, 10);
  context.fillStyle = context.strokeStyle = colors.glyph;
  context.lineWidth = 1.6;
  context.lineCap = 'round';
  const man = (x: number) => {
    circle(x, 6.2, 1.6);
    shape([[x - 2, 8.6], [x + 2, 8.6], [x + 2, 12.5], [x + 1.2, 12.5], [x + 1.2, 16.5], [x - 1.2, 16.5], [x - 1.2, 12.5], [x - 2, 12.5]]);
  };
  const woman = (x: number) => {
    circle(x, 6.2, 1.6);
    shape([[x - 1.2, 8.6], [x + 1.2, 8.6], [x + 2.8, 13.6], [x + 1.1, 13.6], [x + 1.1, 16.5], [x - 1.1, 16.5], [x - 1.1, 13.6], [x - 2.8, 13.6]]);
  };
  switch (badge) {
    case 'men': man(11); break;
    case 'women': woman(11); break;
    case 'restroom': woman(7.6); man(14.6); break;
    case 'stairs': line([[5.5, 16], [8.5, 16], [8.5, 13], [11.5, 13], [11.5, 10], [14.5, 10], [14.5, 7], [17, 7]]); break;
    case 'escalator':
      line([[5, 15.5], [8, 15.5], [14, 8], [17, 8]]);
      circle(8, 8.5, 1.5);
      line([[8, 11], [8, 12.5]]);
      break;
    case 'elevator':
      line([[6, 6], [16, 6], [16, 16], [6, 16], [6, 6]]);
      shape([[11, 7.8], [13.2, 10.2], [8.8, 10.2]]);
      shape([[11, 14.2], [13.2, 11.8], [8.8, 11.8]]);
      break;
    case 'information':
      circle(11, 6.8, 1.6);
      shape([[9.8, 9.6], [12.2, 9.6], [12.2, 16.5], [9.8, 16.5]]);
      break;
    case 'phone':
      context.lineWidth = 2.4;
      context.beginPath();
      context.arc(15, 7, 8, Math.PI * 0.55, Math.PI * 0.95);
      context.stroke();
      line([[7.3, 7], [8.8, 9]]);
      line([[13, 13.3], [15, 14.7]]);
      break;
    case 'changing':
      circle(11, 7, 2.4);
      shape([[8.6, 10.4], [13.4, 10.4], [12.6, 14], [9.4, 14]]);
      line([[8.8, 11], [6.4, 9.4]]);
      line([[13.2, 11], [15.6, 9.4]]);
      line([[9.8, 14], [7.8, 16.4]]);
      line([[12.2, 14], [14.2, 16.4]]);
      break;
  }
}
