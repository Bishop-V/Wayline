// How one review looks on a place page: the reviewer's picture and name, the rating as stars with the date, the text,
// and where the review comes from behind an info button.
import { firstLetter, letterColour } from './account-picture-rules';
import { creditButton } from './credit-button';
import { reviewerPage } from './mangrove';
import { originalReviewUrl, reviewLicenses, type Review } from './reviews';
import { element, externalLink, icon } from './ui';

/** Five stars, as many of them filled as the rating rounds to. `label` says the exact rating to screen readers. */
export function ratingStars(rating: number, label?: string) {
  const stars = element('span', 'detail-review-stars');
  if (label) {
    stars.setAttribute('role', 'img');
    stars.setAttribute('aria-label', label);
  } else stars.setAttribute('aria-hidden', 'true');
  for (let value = 1; value <= 5; value++) {
    const star = icon('star');
    if (value <= Math.round(rating)) star.classList.add('is-filled');
    stars.append(star);
  }
  return stars;
}

/** A number that stays the same for one reviewer, to pick their letter's colour. */
function reviewerNumber(text: string) {
  let number = 0;
  for (const character of text) number = (number * 31 + character.codePointAt(0)!) % 1_000_003;
  return number;
}

/** The reviewer's picture when there is one, and until it loads their first letter, or a person when they gave no name. */
function reviewerPicture(review: Review, address?: string) {
  const picture = element('span', 'account-picture detail-review-picture');
  picture.setAttribute('aria-hidden', 'true');
  if (review.nickname?.trim()) {
    picture.textContent = firstLetter(review.nickname);
    picture.style.setProperty('--letter-colour', letterColour(reviewerNumber(review.kid ?? review.nickname)));
  } else {
    picture.classList.add('is-unnamed');
    picture.append(icon('user'));
  }
  if (address) {
    const image = element('img');
    image.alt = '';
    image.decoding = 'async';
    image.addEventListener('load', () => picture.replaceChildren(image), { once: true });
    image.src = address;
  }
  return picture;
}

/** A review as the place page's list shows it. */
export function reviewItem(review: Review, pictureAddress?: string) {
  const item = element('li');
  const head = element('div', 'detail-review-head');
  const byline = element('div', 'detail-review-byline');
  const name = review.nickname?.trim() || 'Mangrove reviewer';
  const author = element('strong');
  // Names link to the reviewer's page on Mangrove, which lists everything the same key signed.
  author.append(review.kid ? externalLink(name, reviewerPage(review.kid)) : name);
  byline.append(author);
  const facts = element('div', 'detail-review-facts');
  if (review.rating !== undefined) {
    const rating = review.rating / 20;
    facts.append(ratingStars(rating,
      `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(rating)} out of 5 stars`));
  }
  if (review.issued) {
    const date = new Date(review.issued * 1000);
    const stamp = element('time', '', date.toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' }));
    stamp.dateTime = date.toISOString();
    facts.append(stamp);
  }
  if (facts.childElementCount) byline.append(facts);
  const credit = element('p', 'detail-review-credit');
  const license = reviewLicenses[review.license];
  credit.append(externalLink('Original on Mangrove', originalReviewUrl(review.signature)), ' · ', externalLink(license.name, license.url));
  head.append(reviewerPicture(review, pictureAddress), byline, creditButton(credit, `Source and licence of the review by ${name}`));
  item.append(head);
  if (review.opinion) item.append(element('p', 'detail-review-opinion', review.opinion));
  item.append(credit);
  return item;
}
