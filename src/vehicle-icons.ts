// Live vehicles drawn as seen from above, nose up, so turning one to its bearing points it along the road.

export type VehicleShape = 'bus' | 'train';

/** Nearer than this, vehicles are drawn and asked for. Further out they would only crowd the map. */
export const vehicleMinZoom: Record<VehicleShape, number> = { bus: 13, train: 12.5 };

/** How much larger a drawing is close to the street than its own measure. */
export const vehicleLargest = 1.6;

/**
 * The size drawings are shown at by zoom, growing with the streets so a bus stays about as wide as the one it is on
 * and two on a block don't cover each other.
 */
export const vehicleSizes: [zoom: number, size: number][] = [[13, 0.7], [15, 0.9], [16, 1.05], [18, vehicleLargest]];

export const vehicleImage = (shape: VehicleShape) => 'wayline-vehicle-' + shape;

/**
 * What a vehicle of a feed's kind is drawn as: a bus unless the kind says otherwise. Nothing for a kind that is
 * neither, such as a ferry, which stays a dot.
 */
export function vehicleShape(kind?: string | null): VehicleShape | undefined {
  if (!kind || /bus|coach/i.test(kind)) return 'bus';
  if (/tram|train|rail|subway|metro|streetcar|funicular/i.test(kind)) return 'train';
}

/** How a vehicle is drawn: its image, or none for a dot, and the way it points. */
export function vehicleDrawing({ mode, bearing }: { mode?: string | null; bearing?: number | null }) {
  const shape = typeof bearing === 'number' ? vehicleShape(mode) : undefined;
  return { icon: shape ? vehicleImage(shape) : '', bearing: bearing ?? 0 };
}

const body = '#245a8d', glass = '#cfe6f8', edge = '#ffffff';

export function drawVehicle(shape: VehicleShape, pixelRatio: number) {
  // Each is three to four times as long as it is wide, as the real ones are from above.
  const [width, height] = shape === 'bus' ? [12, 32] : [10, 42];
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * pixelRatio);
  canvas.height = Math.ceil(height * pixelRatio);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(pixelRatio, pixelRatio);
  const box = (x: number, y: number, w: number, h: number, radius: number | number[], fill: string) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fillStyle = fill;
    ctx.fill();
  };
  if (shape === 'bus') {
    // A long box with a flat front: mirrors, the windscreen across it, two roof units and the rear window.
    box(0, 2.5, 2, 3, 0.5, body);
    box(width - 2, 2.5, 2, 3, 0.5, body);
    box(1, 0, width - 2, height, 2, edge);
    box(2, 1, width - 4, height - 2, 1.5, body);
    box(3, 2, width - 6, 3.5, 0.5, glass);
    box(3.5, 9, width - 7, 7, 1, glass);
    box(3.5, 19, width - 7, 7, 1, glass);
    box(3, height - 3.5, width - 6, 1.5, 0.5, glass);
  } else {
    // Two coupled cars with a rounded nose and tail.
    const car = height / 2 - 0.5;
    box(0, 0, width, car, [5, 5, 1.5, 1.5], edge);
    box(0, height - car, width, car, [1.5, 1.5, 5, 5], edge);
    box(width / 2 - 1.5, car - 1, 3, 3, 0, body);
    box(1, 1, width - 2, car - 2, [4, 4, 1, 1], body);
    box(1, height - car + 1, width - 2, car - 2, [1, 1, 4, 4], body);
    box(2.5, 3, width - 5, 4, [2.5, 2.5, 0.5, 0.5], glass);
    box(2.5, height - 7, width - 5, 4, [0.5, 0.5, 2.5, 2.5], glass);
    for (const y of [11, height - 14]) box(width / 2 - 1.5, y, 3, 3, 0.5, glass);
  }
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}
