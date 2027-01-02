/** The middle value of a list of times. */
export function median(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

/** Whether zooming got slower by more than the noise: a quarter longer, and by at least a third of a second. */
export const slower = (before, after) => after > before * 1.25 && after - before > 330;
