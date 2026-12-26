// The reviews on a place's page, and the form for writing one (Mangrove, see reviews.ts and mangrove.ts).
import { osmFeature } from './places';
import type { Place } from './places';
import { noteReviewChange, placeReviews, reviewPlaceUrl, reviewSummary, sortReviews, withRecentChanges } from './reviews';
import type { Review } from './reviews';
import { ratingStars, reviewItem } from './review-item';
import { maximumOpinion, newReview, placeSubject, reviewDeletion, reviewEdit, signPayload, submitReview } from './mangrove';
import type { ReviewDraft } from './mangrove';
import { accountReviewKeys, forgetReviewKeys, ownReviewers, signingKey } from './review-key';
import { reviewerPictureAddress, serverReviewerPictures, thisSite } from './server-api';
import type { AccountReviewKey, WaylineAccount } from './account-api';
import { accountName } from './account-picture-rules';
import type { ReviewSort } from './reviews';
import { element, externalLink, icon, message } from './ui';

type ReviewsHost = {
  /** Opens the account panel, for someone who isn't signed in yet. */
  openAccount(): void;
  accountDialog: HTMLDialogElement;
};

export function createPlaceReviews({ openAccount, accountDialog }: ReviewsHost) {
  /** The signed-in Wayline account: null when signed out, undefined when this server has no accounts. */
  let reviewAccount: WaylineAccount | null | undefined;
  /** Opens the review form that sent someone to sign in, once they have. */
  let reviewAfterSignIn: (() => void) | undefined;

  /**
   * The form for writing a review of a place, or changing one of the account's own. It signs the review in this browser
   * with the account's review key and sends it straight to Mangrove.
   */
  function reviewForm(place: Place, account: WaylineAccount, done: (posted: boolean) => void,
    existing?: { review: Review; key: AccountReviewKey; nickname?: string }) {
    // A review brought from elsewhere keeps the name it was signed with, if any.
    const nickname = existing ? existing.nickname : accountName(account);
    const form = element('form', 'detail-review-form');
    const stars = element('fieldset', 'detail-review-form-stars');
    stars.append(element('legend', '', existing ? 'Your rating' : 'Rate ' + place.name));
    const current = existing?.review.rating === undefined ? 0 : Math.min(5, Math.max(1, Math.round(existing.review.rating / 20)));
    for (let value = 1; value <= 5; value++) {
      const label = element('label');
      const input = element('input');
      input.type = 'radio';
      input.name = 'stars';
      input.value = String(value);
      input.required = true;
      input.checked = value === current;
      input.setAttribute('aria-label', `${value} ${value === 1 ? 'star' : 'stars'}`);
      label.append(input, icon('star'));
      stars.append(label);
    }
    const opinionLabel = element('label', 'detail-review-form-opinion', 'Your review (optional)');
    const opinion = element('textarea');
    opinion.name = 'opinion';
    opinion.maxLength = maximumOpinion;
    opinion.rows = 4;
    opinion.value = existing?.review.opinion ?? '';
    opinionLabel.append(opinion);
    const note = element('p', 'muted', `Your rating and review will be public on Mangrove, the open review site, ${nickname ? `under the name ${nickname}` : 'without a name'}. `
      + 'Wayline shows your profile picture with your reviews.');
    const status = element('p', 'detail-review-form-status');
    status.setAttribute('role', 'status');
    const buttons = element('div', 'detail-review-form-buttons');
    const send = element('button', 'primary-button', existing ? 'Save changes' : 'Post review');
    send.type = 'submit';
    const cancel = element('button', 'text-button', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', () => done(false));
    buttons.append(send, cancel);
    form.append(stars, opinionLabel, note, buttons, status);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const chosen = Number(new FormData(form).get('stars'));
      if (!(chosen >= 1 && chosen <= 5)) return;
      const draft: ReviewDraft = { stars: chosen as ReviewDraft['stars'], opinion: opinion.value };
      form.inert = true;
      status.textContent = '';
      void (async () => {
        const key = existing?.key ?? await signingKey(account.id);
        const payload = existing ? reviewEdit(existing.review.signature, draft, nickname)
          : newReview(placeSubject(place.name, place.point), draft, accountName(account), osmFeature(place));
        const signature = await submitReview(await signPayload(key.key, payload));
        noteReviewChange(place, {
          removed: existing?.review.signature,
          added: {
            signature, rating: draft.stars * 20, nickname, issued: payload.iat, license: 'CC-BY-4.0', kid: key.publicKey,
            ...(payload.opinion ? { opinion: payload.opinion } : {}),
          },
        });
        done(true);
      })().catch((error: unknown) => {
        form.inert = false;
        status.textContent = message(error);
      });
    });
    return form;
  }

  /** Takes one of the account's own reviews down from Mangrove, once the person confirms. */
  async function deleteOwnReview(place: Place, review: Review, key: AccountReviewKey) {
    if (!window.confirm(`Delete your review of ${place.name}? It comes off Mangrove too.`)) return false;
    await submitReview(await signPayload(key.key, reviewDeletion(review.signature)));
    noteReviewChange(place, { removed: review.signature });
    return true;
  }

  /** Draws the open place's reviews again, as when someone signs in or out. */
  let redrawReviews: (() => void) | undefined;
  let reviewsDrawing = 0;

  async function render(panel: HTMLElement, place: Place) {
    const drawing = ++reviewsDrawing;
    const again = () => {
      panel.querySelector('.detail-reviews')?.remove();
      void render(panel, place);
    };
    redrawReviews = () => { if (panel.isConnected) again(); };
    const url = reviewPlaceUrl(place);
    const account = reviewAccount;
    const [found, own] = await Promise.all([
      url ? placeReviews(place).catch(() => undefined) : Promise.resolve([]),
      account ? ownReviewers(account.id).catch(() => new Map<string, AccountReviewKey>()) : Promise.resolve(new Map<string, AccountReviewKey>()),
    ]);
    const reviews = withRecentChanges(place, found ?? []);
    // Reviewers who are accounts on this server show their picture, once they've been told it will. The server also
    // says which reviewers are this account by way of a linked Mangrove identity.
    const kids = [...new Set(reviews.flatMap((review) => (review.kid ? [review.kid] : [])))].slice(0, 50);
    const answer = kids.length
      ? await serverReviewerPictures(thisSite(), kids, { signal: AbortSignal.timeout(5000), session: !!account }).catch(() => undefined)
      : undefined;
    const pictures = new Map(answer?.pictures.map((picture) => [picture.kid, picture.version]));
    const linked = new Set(answer?.own);
    const current = account && linked.size
      ? await accountReviewKeys(account.id).then((known) => known.current, () => undefined)
      : undefined;
    // A newer drawing, begun while this one waited, takes its place.
    if (!panel.isConnected || drawing !== reviewsDrawing) return;
    const section = element('section', 'detail-reviews');
    const heading = element('div', 'detail-reviews-heading');
    heading.append(element('h3', '', 'Reviews'));
    const formSlot = element('div');
    if (url && account === undefined) heading.append(externalLink('Add a review on Mangrove', url));
    else if (url) {
      const write = element('button', 'text-button', 'Write a review');
      write.type = 'button';
      write.addEventListener('click', () => {
        // Read now, since the person may have signed in after the reviews were drawn.
        const writer = reviewAccount;
        if (!writer) {
          // Once they've signed in, the form opens without a second press.
          reviewAfterSignIn = () => { if (write.isConnected && !write.hidden) write.click(); };
          openAccount();
          return;
        }
        write.hidden = true;
        formSlot.replaceChildren(reviewForm(place, writer, (posted) => {
          // Someone who signed in to write has reviews on screen that were drawn without them.
          if (posted || writer.id !== account?.id) again();
          else {
            formSlot.replaceChildren();
            write.hidden = false;
            write.focus();
          }
        }));
        formSlot.querySelector<HTMLInputElement>('input')?.focus();
      });
      heading.append(write);
    }
    section.append(heading, formSlot);
    if (!reviews.length) {
      section.append(element('p', 'muted', found ? 'No reviews available.' : 'Reviews could not be loaded.'));
      panel.append(section);
      return;
    }
    const summary = reviewSummary(reviews);
    if (summary.count >= 1 && summary.average !== undefined) {
      const summaryBlock = element('div', 'detail-review-summary');
      const score = element('div', 'detail-review-score');
      const average = element('strong', 'detail-review-average', new Intl.NumberFormat(undefined, {
        minimumFractionDigits: 1, maximumFractionDigits: 1,
      }).format(summary.average));
      const totalLabel = `(${summary.count.toLocaleString()} ${summary.count === 1 ? 'review' : 'reviews'})`;
      score.append(average, ratingStars(summary.average), element('span', 'detail-review-count', totalLabel));
      const bars = element('ol', 'detail-review-bars');
      bars.setAttribute('aria-label', 'Rating breakdown');
      for (const bucket of summary.buckets) {
        const row = element('li', 'detail-review-bar-row');
        row.setAttribute(
          'aria-label',
          `${bucket.stars} ${bucket.stars === 1 ? 'star' : 'stars'}: ${bucket.count} ${bucket.count === 1 ? 'review' : 'reviews'}`,
        );
        const label = element('span', 'detail-review-bar-label', String(bucket.stars));
        label.setAttribute('aria-hidden', 'true');
        const track = element('span', 'detail-review-bar-track');
        track.setAttribute('aria-hidden', 'true');
        const fill = element('span', 'detail-review-bar-fill');
        fill.style.width = `${(bucket.share * 100).toFixed(1)}%`;
        track.append(fill);
        row.append(label, track);
        bars.append(row);
      }
      summaryBlock.append(score, bars);
      section.append(summaryBlock);
    }
    const list = element('ul', 'detail-review-list');
    let currentOrder: ReviewSort = 'newest';
    const renderItems = (order: ReviewSort) => {
      currentOrder = order;
      list.replaceChildren(...sortReviews(reviews, order).map((review) => {
        const version = review.kid ? pictures.get(review.kid) : undefined;
        const item = reviewItem(review, review.kid && version !== undefined
          ? reviewerPictureAddress(thisSite(), review.kid, version) : undefined);
        // A review by a linked key is changed with the current one, which Mangrove takes from the same identity.
        const exact = review.kid ? own.get(review.kid) : undefined;
        const key = exact ?? (review.kid && linked.has(review.kid) ? current : undefined);
        if (account && key) {
          const mine = element('div', 'detail-review-own');
          const edit = element('button', 'text-button', 'Edit');
          edit.type = 'button';
          edit.addEventListener('click', () => {
            item.replaceChildren(reviewForm(place, account, (posted) => (posted ? again() : renderItems(currentOrder)),
              { review, key, nickname: exact ? accountName(account) : review.nickname }));
            item.querySelector<HTMLInputElement>('input:checked, input')?.focus();
          });
          const remove = element('button', 'text-button', 'Delete');
          remove.type = 'button';
          remove.addEventListener('click', () => {
            deleteOwnReview(place, review, key).then((deleted) => { if (deleted) again(); },
              (error: unknown) => window.alert(message(error)));
          });
          mine.append(edit, remove);
          item.append(mine);
        }
        return item;
      }));
    };
    if (reviews.length >= 2) {
      const sortLabel = element('label', 'detail-reviews-sort');
      const select = element('select');
      select.setAttribute('aria-label', 'Sort reviews');
      select.append(
        new Option('Newest', 'newest'),
        new Option('Highest rating', 'highest'),
        new Option('Lowest rating', 'lowest'),
      );
      select.addEventListener('change', () => renderItems(select.value as ReviewSort));
      sortLabel.append('Sort by', select);
      section.append(sortLabel);
    }
    renderItems('newest');
    section.append(list);
    panel.append(section);
  }

  /** Takes in who is signed in now, and opens the review form that was waiting for them. */
  function accountChanged(account: WaylineAccount | null | undefined) {
    if (account?.id !== reviewAccount?.id) forgetReviewKeys();
    // Undefined is a server without accounts, or one not heard from yet; null is signed out.
    const changed = account === null || reviewAccount === null ? account !== reviewAccount : account?.id !== reviewAccount?.id;
    reviewAccount = account;
    const writeReview = account ? reviewAfterSignIn : undefined;
    if (!writeReview) {
      if (changed) redrawReviews?.();
      return;
    }
    reviewAfterSignIn = undefined;
    // Close the account panel first, so the form opens in view and keeps the focus.
    if (accountDialog.open) {
      accountDialog.addEventListener('close', writeReview, { once: true });
      accountDialog.close();
    } else writeReview();
  }

  /** Closing the account panel without signing in drops the review that sent them there. */
  function signInClosed() {
    if (!reviewAccount) reviewAfterSignIn = undefined;
  }

  return { render, accountChanged, signInClosed };
}
