// Live vehicles drawn as seen from above, nose up, so turning one to its bearing points it along the road.

export type VehicleShape = 'bus' | 'train';

/** Nearer than this, vehicles are drawn and asked for. Further out they would only crowd the map. */
export const vehicleMinZoom: Record<VehicleShape, number> = { bus: 13, train: 12.5 };

/** How much larger a drawing is at street level than its own measure. */
export const vehicleLargest = 1.6;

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
  const [width, height] = shape === 'bus' ? [14, 28] : [12, 34];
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
    // Mirrors, then the body with its windscreen, rear window and two roof hatches.
    box(0, 5, 3, 2, 1, body);
    box(width - 3, 5, 3, 2, 1, body);
    box(1, 0, width - 2, height, 4, edge);
    box(2.5, 1.5, width - 5, height - 3, 3, body);
    box(3.5, 3, width - 7, 4, [2, 2, 1, 1], glass);
    box(4, height - 5, width - 8, 2, 1, glass);
    box(5, 11, width - 10, 4, 1, glass);
    box(5, 18, width - 10, 4, 1, glass);
  } else {
    // Two coupled cars with a rounded nose and tail.
    const car = height / 2 - 0.5;
    box(0, 0, width, car, [6, 6, 2, 2], edge);
    box(0, height - car, width, car, [2, 2, 6, 6], edge);
    box(width / 2 - 2, car - 1, 4, 3, 0, body);
    box(1.5, 1.5, width - 3, car - 3, [5, 5, 1, 1], body);
    box(1.5, height - car + 1.5, width - 3, car - 3, [1, 1, 5, 5], body);
    box(3, 3, width - 6, 4, [3, 3, 1, 1], glass);
    box(3, height - 7, width - 6, 4, [1, 1, 3, 3], glass);
    for (const y of [10, height - 12]) box(width / 2 - 1.5, y, 3, 3, 1, glass);
  }
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}
