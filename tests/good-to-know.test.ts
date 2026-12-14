import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allPracticalFacts, extractPracticalDetails, goodToKnowFacts, goodToKnowFromTags } from '../src/good-to-know.ts';

test('a café with outdoor seating, Wi-Fi and no reservations shows three lines', () => {
  const facts = goodToKnowFromTags({
    amenity: 'cafe',
    outdoor_seating: 'yes',
    internet_access: 'wlan',
    reservation: 'no',
  });
  assert.equal(facts.length, 3);
  assert.deepEqual(facts, [
    { key: 'reservation', icon: 'calendar-check', text: 'Reservations not accepted' },
    { key: 'outdoorSeating', icon: 'umbrella', text: 'Outdoor seating' },
    { key: 'wifi', icon: 'wifi', text: 'Wi-Fi available' },
  ]);
});

test('a place with zero or one fact shows no Good to know section', () => {
  assert.deepEqual(goodToKnowFromTags({}), []);
  assert.deepEqual(goodToKnowFromTags({ outdoor_seating: 'yes' }), []);
  assert.deepEqual(goodToKnowFromTags({ wheelchair: 'yes' }), []);
  assert.deepEqual(goodToKnowFromTags({ internet_access: 'unknown', smoking: 'unknown', parking: 'separate' }), []);
  // Takeaway and delivery together count as one combined practical fact.
  assert.equal(allPracticalFacts({ practicalDetails: extractPracticalDetails({ takeaway: 'yes', delivery: 'yes' }) }).length, 1);
  assert.deepEqual(goodToKnowFromTags({ takeaway: 'yes', delivery: 'yes' }), []);
});

test('extracts and formats all ten practical detail types cleanly without "unknown"', () => {
  const tags = {
    parking: 'underground',
    'parking:fee': 'no',
    wheelchair: 'yes',
    toilets: 'yes',
    'toilets:access': 'customers',
    'toilets:wheelchair': 'yes',
    reservation: 'recommended',
    'payment:cash': 'yes',
    'payment:cards': 'yes',
    'payment:contactless': 'yes',
    takeaway: 'yes',
    delivery: 'yes',
    outdoor_seating: 'terrace',
    internet_access: 'wlan;wired',
    'internet_access:fee': 'no',
    dog: 'leashed',
    smoking: 'outside',
  };
  const facts = goodToKnowFromTags(tags);
  assert.deepEqual(facts, [
    { key: 'parking', icon: 'circle-parking', text: 'Free underground parking' },
    { key: 'wheelchair', icon: 'accessibility', text: 'Wheelchair accessible' },
    { key: 'toilets', icon: 'toilet', text: 'Accessible toilets for customers' },
    { key: 'reservation', icon: 'calendar-check', text: 'Reservations recommended' },
    { key: 'payment', icon: 'credit-card', text: 'Cash, cards and contactless' },
    { key: 'takeawayDelivery', icon: 'shopping-bag', text: 'Takeaway and delivery' },
    { key: 'outdoorSeating', icon: 'umbrella', text: 'Outdoor seating' },
    { key: 'wifi', icon: 'wifi', text: 'Free Wi-Fi' },
    { key: 'dogs', icon: 'paw-print', text: 'Dogs allowed on leash' },
    { key: 'smoking', icon: 'cigarette', text: 'Smoking outside only' },
  ]);
  for (const fact of facts) {
    assert.ok(!/unknown/i.test(fact.text));
    assert.ok(!/know before you go/i.test(fact.text));
  }
});

test('handles negative, fee, payment, and icon variants accurately', () => {
  assert.deepEqual(
    allPracticalFacts({
      wheelchair: 'limited',
      practicalDetails: extractPracticalDetails({
        parking: 'no',
        toilets: 'no',
        'payment:cash': 'no',
        'payment:visa': 'yes',
        'payment:mastercard': 'yes',
        internet_access: 'no',
        smoking: 'no',
        dog: 'no',
        takeaway: 'only',
      }),
    }),
    [
      { key: 'parking', icon: 'circle-parking', text: 'No parking' },
      { key: 'wheelchair', icon: 'accessibility', text: 'Limited wheelchair access' },
      { key: 'toilets', icon: 'toilet', text: 'No toilets' },
      { key: 'payment', icon: 'credit-card', text: 'Cards accepted (no cash)' },
      { key: 'takeawayDelivery', icon: 'shopping-bag', text: 'Takeaway only' },
      { key: 'wifi', icon: 'wifi-off', text: 'No Wi-Fi' },
      { key: 'dogs', icon: 'paw-print', text: 'No dogs allowed' },
      { key: 'smoking', icon: 'cigarette-off', text: 'No smoking' },
    ],
  );

  assert.deepEqual(
    goodToKnowFromTags({
      'payment:cash': 'yes',
      'payment:credit_cards': 'no',
      'payment:debit_cards': 'no',
      delivery: 'only',
    }),
    [
      { key: 'payment', icon: 'banknote', text: 'Cash only' },
      { key: 'takeawayDelivery', icon: 'package', text: 'Delivery only' },
    ],
  );

  assert.equal(goodToKnowFacts({ wheelchair: 'designated', practicalDetails: { smoking: 'area' } }).length, 2);
});

test('returns undefined practicalDetails when no recognized practical tags are present', () => {
  assert.equal(extractPracticalDetails({ name: 'Plain Shop', shop: 'books', wheelchair: 'yes' }), undefined);
  assert.equal(extractPracticalDetails({ internet_access: 'unknown', parking: 'separate' }), undefined);
});
