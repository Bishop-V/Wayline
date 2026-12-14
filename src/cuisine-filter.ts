// Dynamic cuisine extraction and formatting for adaptive search filter chips, built strictly from the city's OSM data.

export type CuisineOption = { value: string; label: string; count: number };

/** Formats an OpenStreetMap cuisine token (e.g. "ice_cream", "middle_eastern") for display. */
export function formatCuisineLabel(raw: string): string {
  const cleaned = raw.trim().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!cleaned) return '';
  return cleaned.replace(/^./, (first) => first.toUpperCase());
}

/** Splits a place's semicolon-separated OpenStreetMap cuisine tag into unique lowercase tokens. */
export function placeCuisines(raw?: string): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  for (const part of raw.split(/[;,]/)) {
    const token = part.trim().toLowerCase().replace(/\s+/g, '_');
    if (token && token !== 'yes' && token !== 'various') seen.add(token);
  }
  return [...seen];
}

/** Extracts the most common cuisines from a list of places, sorted by count descending then alphabetically. */
export function extractCuisineOptions(places: readonly { cuisine?: string }[], limit = 16): CuisineOption[] {
  const counts = new Map<string, number>();
  for (const place of places) {
    for (const token of placeCuisines(place.cuisine)) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, label: formatCuisineLabel(value), count }))
    .filter((option) => option.label.length > 0)
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, limit);
}
