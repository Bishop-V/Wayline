import { asset } from './region';
import { osmFeature, placeReference } from './places';
import type { Place } from './places';

export const reviewLicenses = {
  'CC-BY-4.0': { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
  'CC-BY-SA-4.0': { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
  'CC-BY-SA-3.0': { name: 'CC BY-SA 3.0', url: 'https://creativecommons.org/licenses/by-sa/3.0/' },
};

type Review = {
  signature: string;
  rating?: number;
  opinion?: string;
  nickname?: string;
  issued?: number;
  license: keyof typeof reviewLicenses;
};
type ReviewIndex = Record<string, Review[]>;
let index: Promise<ReviewIndex> | undefined;

function loadReviews() {
  index ??= fetch(asset('place-reviews.json')).then(async (response) => {
    if (!response.ok) throw new Error('Local review data is unavailable.');
    return await response.json() as ReviewIndex;
  }).catch((error) => {
    index = undefined;
    throw error;
  });
  return index;
}

function reviewsFor(reviews: ReviewIndex, place: Place) {
  const osm = osmFeature(place);
  return (osm ? reviews[osm] : undefined) ?? reviews[place.id] ?? [];
}

export async function placeReviews(place: Place) {
  return reviewsFor(await loadReviews(), place);
}

export async function placeRatings() {
  const reviews = await loadReviews().catch(() => ({}));
  return (place: Place) => {
    const scores = reviewsFor(reviews, place).flatMap(({ rating }) =>
      typeof rating === 'number' && rating >= 0 && rating <= 100 ? [rating] : []);
    if (scores.length) return {
      score: Number((scores.reduce((total, rating) => total + rating, 0) / scores.length / 20).toFixed(1)),
      count: scores.length,
    };
  };
}

export function reviewPlaceUrl(place: Place) {
  if (!placeReference(place) && place.source !== 'map') return;
  const [lon, lat] = place.point;
  const subject = `geo:${lat},${lon}?q=${encodeURIComponent(place.name)}&u=30`;
  const url = new URL('https://mangrove.reviews/search');
  url.searchParams.set('sub', subject);
  return url.href;
}

export function originalReviewUrl(signature: string) {
  const url = new URL('https://mangrove.reviews/list');
  url.searchParams.set('signature', signature);
  return url.href;
}
