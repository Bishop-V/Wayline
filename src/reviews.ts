import { asset } from './region';
import { osmFeature, placeReference, serverPlaceId } from './places';
import type { Place } from './places';
import { serverHolds } from './server-area';
import { ServerProblem, serverPlaceReviews, thisSite } from './server-api';
import type { PlaceReviews } from './server-api';

export const reviewLicenses = {
  'CC-BY-4.0': { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
  'CC-BY-SA-4.0': { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
  'CC-BY-SA-3.0': { name: 'CC BY-SA 3.0', url: 'https://creativecommons.org/licenses/by-sa/3.0/' },
};

export type Review = {
  signature: string;
  rating?: number;
  opinion?: string;
  nickname?: string;
  issued?: number;
  license: keyof typeof reviewLicenses;
  /** The reviewer's public key, which names the reviewer on Mangrove. */
  kid?: string;
};
type ReviewIndex = Record<string, Review[]>;
let index: Promise<ReviewIndex> | undefined;

export type ReviewBucket = { stars: 1 | 2 | 3 | 4 | 5; count: number; share: number };
export type ReviewSummary = { average: number | undefined; count: number; buckets: ReviewBucket[] };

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

/** Summarizes numeric Mangrove ratings (0–100) into a 0–5 average and 5-to-1 star buckets. */
export function reviewSummary(reviews: readonly Review[]): ReviewSummary {
  const counts = new Map<1 | 2 | 3 | 4 | 5, number>([[5, 0], [4, 0], [3, 0], [2, 0], [1, 0]]);
  let sum = 0;
  let total = 0;
  for (const review of reviews) {
    const rating = review.rating;
    if (typeof rating !== 'number' || !Number.isFinite(rating) || rating < 0 || rating > 100) continue;
    total++;
    sum += rating;
    const stars = Math.min(5, Math.max(1, Math.round(rating / 20))) as 1 | 2 | 3 | 4 | 5;
    counts.set(stars, (counts.get(stars) ?? 0) + 1);
  }
  const starOrder: readonly (1 | 2 | 3 | 4 | 5)[] = [5, 4, 3, 2, 1];
  return {
    average: total ? Number((sum / total / 20).toFixed(1)) : undefined,
    count: total,
    buckets: starOrder.map((stars) => {
      const count = counts.get(stars) ?? 0;
      return { stars, count, share: total ? count / total : 0 };
    }),
  };
}

export type ReviewSort = 'newest' | 'highest' | 'lowest';

/** Sorts Mangrove reviews by newest date, highest rating, or lowest rating without mutating the input array. */
export function sortReviews(reviews: readonly Review[], order: ReviewSort): Review[] {
  const indexed = reviews.map((review, index) => ({ review, index }));
  const ratingOf = (review: Review) => (typeof review.rating === 'number' && Number.isFinite(review.rating) ? review.rating : undefined);
  indexed.sort((a, b) => {
    if (order === 'highest' || order === 'lowest') {
      const ra = ratingOf(a.review);
      const rb = ratingOf(b.review);
      if (ra !== undefined && rb !== undefined && ra !== rb) {
        return order === 'highest' ? rb - ra : ra - rb;
      }
      if (ra !== undefined && rb === undefined) return -1;
      if (ra === undefined && rb !== undefined) return 1;
    }
    const ta = a.review.issued ?? 0;
    const tb = b.review.issued ?? 0;
    if (ta !== tb) return tb - ta;
    return a.index - b.index;
  });
  return indexed.map(({ review }) => review);
}

/** The reviews in a Wayline server's answer, in the form the place page shows. */
export function reviewsFromServer(answer: PlaceReviews): Review[] {
  return answer.reviews.flatMap((review) => {
    if (!Object.hasOwn(reviewLicenses, review.license)) return [];
    const shown: Review = { signature: review.signature, license: review.license as Review['license'] };
    if (typeof review.rating === 'number') shown.rating = review.rating;
    if (review.opinion) shown.opinion = review.opinion;
    if (review.nickname) shown.nickname = review.nickname;
    if (review.kid) shown.kid = review.kid;
    const issued = review.issued ? Date.parse(review.issued) : NaN;
    if (Number.isFinite(issued)) shown.issued = Math.floor(issued / 1000);
    return [shown];
  });
}

/**
 * A place's reviews: from this site's Wayline server, which asks Mangrove as the page opens,
 * and otherwise from the reviews prepared with the site's data. Fails when the server couldn't say and neither can those.
 */
export async function placeReviews(place: Place, options: { fetch?: typeof fetch } = {}) {
  const id = serverPlaceId(place);
  let unanswered: unknown;
  if (id && await serverHolds(place.point, options.fetch)) {
    try {
      const answer = await serverPlaceReviews(thisSite(), id, { signal: AbortSignal.timeout(8000), fetch: options.fetch });
      return reviewsFromServer(answer);
    } catch (error) {
      // A server without the places module, or without this place, leaves it to the prepared reviews.
      if (!(error instanceof ServerProblem && ['not-found', 'module-disabled'].includes(error.slug))) unanswered = error;
    }
  }
  const prepared = reviewsFor(await loadReviews().catch(() => ({})), place);
  if (unanswered && !prepared.length) throw unanswered;
  return prepared;
}

/** How long this page shows its own review changes over the server's list, which takes up to 15 minutes to show them. */
const showChangesFor = 20 * 60 * 1000;
const recentChanges = new Map<string, { added: Review[]; removed: Set<string>; until: number }>();
const changeKey = (place: Place) => serverPlaceId(place) ?? place.id;

/** Records a review this page just wrote, changed or took down, so the place shows it straight away. */
export function noteReviewChange(place: Place, change: { added?: Review; removed?: string }) {
  const key = changeKey(place);
  const known = recentChanges.get(key);
  const changes = known && known.until > Date.now() ? known : { added: [], removed: new Set<string>(), until: 0 };
  changes.until = Date.now() + showChangesFor;
  if (change.removed) {
    changes.removed.add(change.removed);
    changes.added = changes.added.filter((review) => review.signature !== change.removed);
  }
  if (change.added) changes.added.push(change.added);
  recentChanges.set(key, changes);
}

/** A place's reviews with this page's own recent changes applied. */
export function withRecentChanges(place: Place, reviews: readonly Review[]): Review[] {
  const changes = recentChanges.get(changeKey(place));
  if (!changes || changes.until <= Date.now()) return [...reviews];
  const kept = reviews.filter((review) => !changes.removed.has(review.signature));
  const known = new Set(kept.map((review) => review.signature));
  return [...changes.added.filter((review) => !known.has(review.signature)), ...kept];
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
