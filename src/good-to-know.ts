export type GoodToKnowKey =
  | 'parking'
  | 'wheelchair'
  | 'toilets'
  | 'reservation'
  | 'payment'
  | 'takeawayDelivery'
  | 'outdoorSeating'
  | 'wifi'
  | 'dogs'
  | 'smoking';

export type PracticalDetails = {
  parking?: string;
  toilets?: string;
  reservation?: string;
  payment?: string;
  takeawayDelivery?: string;
  outdoorSeating?: string;
  wifi?: string;
  dogs?: string;
  smoking?: string;
};

export type GoodToKnowFact = {
  key: GoodToKnowKey;
  icon: string;
  text: string;
};

const norm = (value?: string) => value?.trim().toLowerCase() ?? '';
const tokens = (value?: string) => norm(value).split(';').map((part) => part.trim()).filter(Boolean);

const parkingPriority: [string, string][] = [
  ['no', 'no'],
  ['private', 'private'],
  ['customers', 'customers'],
  ['free', 'free'],
  ['fee', 'paid'],
  ['underground', 'underground'],
  ['multi-storey', 'multi-storey'],
  ['rooftop', 'rooftop'],
  ['garage', 'garage'],
  ['garage_boxes', 'garage'],
  ['carports', 'covered'],
  ['sheds', 'covered'],
  ['surface', 'surface'],
  ['lot', 'lot'],
  ['street_side', 'street_side'],
  ['layby', 'layby'],
  ['lane', 'roadside'],
  ['on_kerb', 'roadside'],
  ['half_on_kerb', 'roadside'],
  ['shoulder', 'roadside'],
  ['yes', 'yes'],
];

const feeEligibleParking = new Set(['surface', 'underground', 'multi-storey', 'rooftop', 'lot', 'garage', 'covered']);

function extractParking(tags: Record<string, string>) {
  const values = new Set(tokens(tags.parking));
  const fee = norm(tags['parking:fee']);
  let kind: string | undefined;
  for (const [tagValue, normalized] of parkingPriority) {
    if (values.has(tagValue)) {
      kind = normalized;
      break;
    }
  }
  if (kind === 'no' || kind === 'private' || kind === 'customers' || kind === 'free' || kind === 'paid') return kind;
  if (kind === 'yes') {
    if (fee === 'no') return 'free';
    if (fee === 'yes') return 'paid';
    return 'yes';
  }
  if (kind) {
    if (feeEligibleParking.has(kind) && (fee === 'no' || fee === 'yes')) {
      return `${fee === 'no' ? 'free' : 'paid'}-${kind}`;
    }
    return kind;
  }
  if (fee === 'no') return 'free';
  if (fee === 'yes') return 'paid';
  return undefined;
}

function extractToilets(tags: Record<string, string>) {
  const toilets = norm(tags.toilets);
  const access = norm(tags['toilets:access']);
  const wheelchair = norm(tags['toilets:wheelchair']);
  if (toilets === 'no') return 'no';
  if (toilets === 'yes' || toilets === 'customers' || toilets === 'public' || toilets === 'permissive') {
    const scope = toilets === 'customers' || access === 'customers' ? 'customers'
      : toilets === 'public' || access === 'public' ? 'public'
      : '';
    if (wheelchair === 'yes' || wheelchair === 'designated') return scope ? `${scope}-accessible` : 'accessible';
    if (wheelchair === 'limited') return scope ? `${scope}-limited` : 'limited-wheelchair';
    if (wheelchair === 'no') return scope ? `${scope}-no-wheelchair` : 'no-wheelchair';
    return scope || 'yes';
  }
  if (!toilets) {
    if (wheelchair === 'yes' || wheelchair === 'designated') return 'accessible';
    if (wheelchair === 'limited') return 'limited-wheelchair';
    if (wheelchair === 'no') return 'wheelchair-only-no';
  }
  return undefined;
}

const reservationMap: Record<string, string> = {
  yes: 'yes',
  no: 'no',
  required: 'required',
  only: 'required',
  recommended: 'recommended',
  optional: 'optional',
  members: 'members',
};

const cardBrandKeys = new Set([
  'cards', 'visa', 'mastercard', 'american_express', 'discover_card', 'maestro',
  'girocard', 'v_pay', 'unionpay', 'jcb', 'diners_club', 'visa_debit', 'visa_electron', 'dkv', 'uta',
]);
const contactlessKeys = new Set(['contactless', 'mastercard_contactless', 'apple_pay', 'google_pay']);
const mobilePayKeys = new Set(['app', 'paypal', 'alipay', 'wechat', 'upi', 'blik']);
const cryptoKeys = new Set(['cryptocurrencies', 'bitcoin']);
const storedValueKeys = new Set(['electronic_purses', 'prepaid_ticket', 'account_cards', 'clipper', 'ep_easycard', 'ep_ipass']);

function extractPayment(tags: Record<string, string>) {
  let cash = norm(tags['payment:cash']);
  if (!cash && (norm(tags['payment:coins']) === 'yes' || norm(tags['payment:notes']) === 'yes')) cash = 'yes';
  const cardsExplicit = norm(tags['payment:cards']);
  const creditCards = norm(tags['payment:credit_cards']);
  const debitCards = norm(tags['payment:debit_cards']);
  let brandCardYes = false;
  let contactlessYes = false;
  let mobileYes = false;
  let cryptoYes = false;
  let chequeYes = false;
  let storedValueYes = false;

  for (const [key, raw] of Object.entries(tags)) {
    if (!key.startsWith('payment:')) continue;
    const value = norm(raw);
    if (value !== 'yes') continue;
    const method = key.slice('payment:'.length);
    if (cardBrandKeys.has(method)) brandCardYes = true;
    else if (contactlessKeys.has(method)) contactlessYes = true;
    else if (mobilePayKeys.has(method)) mobileYes = true;
    else if (cryptoKeys.has(method)) cryptoYes = true;
    else if (method === 'cheque') chequeYes = true;
    else if (storedValueKeys.has(method)) storedValueYes = true;
  }

  const anyCardYes = brandCardYes || creditCards === 'yes' || debitCards === 'yes';
  const noCards = cardsExplicit === 'no' || (!anyCardYes && creditCards === 'no' && debitCards === 'no');
  const accepted: string[] = [];
  if (cash === 'yes') accepted.push('cash');
  if (cardsExplicit === 'yes' || brandCardYes || (creditCards === 'yes' && debitCards === 'yes')) {
    accepted.push('cards');
  } else if (creditCards === 'yes') {
    accepted.push('credit-cards');
  } else if (debitCards === 'yes') {
    accepted.push('debit-cards');
  }
  if (contactlessYes) accepted.push('contactless');
  if (mobileYes) accepted.push('mobile');
  if (cryptoYes) accepted.push('crypto');
  if (chequeYes && accepted.length === 0) accepted.push('cheque');
  if (storedValueYes && accepted.length === 0) accepted.push('stored-value');

  if (cash === 'only' || (cash === 'yes' && noCards && accepted.length === 1)) {
    return 'cash-only';
  }
  const parts = [...accepted];
  if (cash === 'no') parts.push('!cash');
  if (noCards && !anyCardYes) parts.push('!cards');
  return parts.length ? parts.join(',') : undefined;
}

function extractTakeawayDelivery(tags: Record<string, string>) {
  const takeaway = norm(tags.takeaway);
  const delivery = norm(tags.delivery);
  const tValid = takeaway === 'yes' || takeaway === 'no' || takeaway === 'only' ? takeaway : '';
  const dValid = delivery === 'yes' || delivery === 'no' || delivery === 'only' ? delivery : '';
  if (!tValid && !dValid) return undefined;
  if (tValid === 'only' && dValid === 'yes') return 'takeaway-only+delivery';
  if (tValid === 'only') return 'takeaway-only';
  if (dValid === 'only') return 'delivery-only';
  if (tValid === 'yes' && dValid === 'yes') return 'both';
  if (tValid === 'yes' && dValid === 'no') return 'takeaway,!delivery';
  if (tValid === 'yes') return 'takeaway';
  if (dValid === 'yes' && tValid === 'no') return 'delivery,!takeaway';
  if (dValid === 'yes') return 'delivery';
  if (tValid === 'no' && dValid === 'no') return 'none';
  if (tValid === 'no') return '!takeaway';
  if (dValid === 'no') return '!delivery';
  return undefined;
}

const outdoorYes = new Set(['yes', 'sidewalk', 'terrace', 'patio', 'garden', 'street', 'pedestrian_zone']);

function extractOutdoorSeating(tags: Record<string, string>) {
  const value = norm(tags.outdoor_seating);
  if (outdoorYes.has(value)) return 'yes';
  if (value === 'no') return 'no';
  return undefined;
}

function extractWifi(tags: Record<string, string>) {
  const values = tokens(tags.internet_access);
  const fee = norm(tags['internet_access:fee']);
  const wifi = norm(tags.wifi);
  const feeSuffix = fee === 'no' || wifi === 'free' ? '-free'
    : fee === 'yes' ? '-paid'
    : fee === 'customers' ? '-customers'
    : '';
  if (values.includes('wlan') || (!values.length && (wifi === 'yes' || wifi === 'free'))) {
    return 'wlan' + feeSuffix;
  }
  if (values.includes('yes')) return 'yes' + feeSuffix;
  if (values.includes('wired')) return 'wired';
  if (values.includes('terminal')) return 'terminal';
  if (values.includes('no') || (!values.length && wifi === 'no')) return 'no';
  return undefined;
}

const dogMap: Record<string, string> = {
  yes: 'yes',
  leashed: 'leashed',
  unleashed: 'unleashed',
  outside: 'outside',
  no: 'no',
};

const smokingMap: Record<string, string> = {
  no: 'no',
  outside: 'outside',
  separated: 'area',
  isolated: 'area',
  yes: 'yes',
  dedicated: 'dedicated',
};

/**
 * Extracts practical visitor facts from OpenStreetMap tags, returning undefined
 * when none of the covered tags carry a recognized value.
 */
export function extractPracticalDetails(tags: Record<string, string>): PracticalDetails | undefined {
  const details: PracticalDetails = {};
  const set = <K extends keyof PracticalDetails>(key: K, value: PracticalDetails[K] | undefined) => {
    if (value) details[key] = value;
  };
  set('parking', extractParking(tags));
  set('toilets', extractToilets(tags));
  set('reservation', reservationMap[norm(tags.reservation)]);
  set('payment', extractPayment(tags));
  set('takeawayDelivery', extractTakeawayDelivery(tags));
  set('outdoorSeating', extractOutdoorSeating(tags));
  set('wifi', extractWifi(tags));
  set('dogs', dogMap[norm(tags.dog) || norm(tags.dogs)]);
  set('smoking', smokingMap[norm(tags.smoking)]);
  return Object.keys(details).length ? details : undefined;
}

const parkingLabels: Record<string, string> = {
  yes: 'Parking available',
  free: 'Free parking',
  paid: 'Paid parking',
  no: 'No parking',
  customers: 'Customer parking',
  private: 'Private parking',
  surface: 'Surface parking',
  'free-surface': 'Free surface parking',
  'paid-surface': 'Paid surface parking',
  underground: 'Underground parking',
  'free-underground': 'Free underground parking',
  'paid-underground': 'Paid underground parking',
  'multi-storey': 'Multi-level parking',
  'free-multi-storey': 'Free multi-level parking',
  'paid-multi-storey': 'Paid multi-level parking',
  rooftop: 'Rooftop parking',
  'free-rooftop': 'Free rooftop parking',
  'paid-rooftop': 'Paid rooftop parking',
  lot: 'Parking lot',
  'free-lot': 'Free parking lot',
  'paid-lot': 'Paid parking lot',
  garage: 'Parking garage',
  'free-garage': 'Free parking garage',
  'paid-garage': 'Paid parking garage',
  covered: 'Covered parking',
  'free-covered': 'Free covered parking',
  'paid-covered': 'Paid covered parking',
  street_side: 'Street-side parking',
  roadside: 'Roadside parking',
  layby: 'Lay-by parking',
};

const wheelchairLabels: Record<string, string> = {
  yes: 'Wheelchair accessible',
  designated: 'Wheelchair accessible',
  limited: 'Limited wheelchair access',
  no: 'No wheelchair access',
};

const toiletsLabels: Record<string, string> = {
  yes: 'Toilets available',
  no: 'No toilets',
  customers: 'Toilets for customers',
  public: 'Public toilets',
  accessible: 'Wheelchair-accessible toilets',
  'customers-accessible': 'Accessible toilets for customers',
  'public-accessible': 'Accessible public toilets',
  'limited-wheelchair': 'Toilets (limited wheelchair access)',
  'customers-limited': 'Customer toilets (limited wheelchair access)',
  'public-limited': 'Public toilets (limited wheelchair access)',
  'no-wheelchair': 'Toilets (not wheelchair accessible)',
  'customers-no-wheelchair': 'Customer toilets (not wheelchair accessible)',
  'public-no-wheelchair': 'Public toilets (not wheelchair accessible)',
  'wheelchair-only-no': 'Toilets not wheelchair accessible',
};

const reservationLabels: Record<string, string> = {
  yes: 'Reservations accepted',
  no: 'Reservations not accepted',
  required: 'Reservations required',
  recommended: 'Reservations recommended',
  optional: 'Reservations optional',
  members: 'Reservations for members',
};

const paymentItemLabels: Record<string, string> = {
  cash: 'cash',
  cards: 'cards',
  'credit-cards': 'credit cards',
  'debit-cards': 'debit cards',
  contactless: 'contactless',
  mobile: 'mobile pay',
  crypto: 'crypto',
  cheque: 'checks',
  'stored-value': 'prepaid cards',
};

function joinEnglish(items: string[]) {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

const capitalize = (text: string) => text ? text[0].toUpperCase() + text.slice(1) : '';

function formatPayment(value: string): { icon: string; text: string } | undefined {
  if (value === 'cash-only') return { icon: 'banknote', text: 'Cash only' };
  const parts = value.split(',').filter(Boolean);
  if (!parts.length) return undefined;
  const noCash = parts.includes('!cash');
  const noCards = parts.includes('!cards');
  const positive = parts.filter((part) => !part.startsWith('!'));
  if (!positive.length) {
    if (noCash && noCards) return { icon: 'credit-card', text: 'No cash or cards' };
    if (noCash) return { icon: 'credit-card', text: 'Cash not accepted' };
    if (noCards) return { icon: 'banknote', text: 'No payment cards' };
    return undefined;
  }
  const cashOnlyIcon = positive.length === 1 && positive[0] === 'cash';
  const glyph = cashOnlyIcon ? 'banknote' : 'credit-card';
  const words = positive.map((item) => paymentItemLabels[item]).filter(Boolean);
  if (!words.length) return undefined;
  let text: string;
  if (words.length === 1 && !noCash && !noCards) {
    const single = positive[0];
    text = single === 'contactless' ? 'Contactless payment'
      : single === 'mobile' ? 'Mobile payment'
      : single === 'crypto' ? 'Cryptocurrency accepted'
      : `${capitalize(words[0])} accepted`;
  } else {
    const joined = capitalize(joinEnglish(words));
    text = words.length <= 2 ? `${joined} accepted` : joined;
    if (noCash && words.length > 2) text = joined;
  }
  if (noCash) text += ' (no cash)';
  else if (noCards) text += ' (no cards)';
  return { icon: glyph, text };
}

const takeawayDeliveryFacts: Record<string, { icon: string; text: string }> = {
  both: { icon: 'shopping-bag', text: 'Takeaway and delivery' },
  'takeaway-only+delivery': { icon: 'shopping-bag', text: 'Takeaway and delivery (no dine-in)' },
  'takeaway-only': { icon: 'shopping-bag', text: 'Takeaway only' },
  'delivery-only': { icon: 'package', text: 'Delivery only' },
  takeaway: { icon: 'shopping-bag', text: 'Takeaway available' },
  'takeaway,!delivery': { icon: 'shopping-bag', text: 'Takeaway · no delivery' },
  delivery: { icon: 'package', text: 'Delivery available' },
  'delivery,!takeaway': { icon: 'package', text: 'Delivery · no takeaway' },
  none: { icon: 'shopping-bag', text: 'No takeaway or delivery' },
  '!takeaway': { icon: 'shopping-bag', text: 'No takeaway' },
  '!delivery': { icon: 'package', text: 'No delivery' },
};

const outdoorSeatingLabels: Record<string, string> = {
  yes: 'Outdoor seating',
  no: 'No outdoor seating',
};

const wifiFacts: Record<string, { icon: string; text: string }> = {
  'wlan-free': { icon: 'wifi', text: 'Free Wi-Fi' },
  'wlan-paid': { icon: 'wifi', text: 'Paid Wi-Fi' },
  'wlan-customers': { icon: 'wifi', text: 'Wi-Fi for customers' },
  wlan: { icon: 'wifi', text: 'Wi-Fi available' },
  'yes-free': { icon: 'wifi', text: 'Free internet access' },
  'yes-paid': { icon: 'wifi', text: 'Paid internet access' },
  'yes-customers': { icon: 'wifi', text: 'Internet for customers' },
  yes: { icon: 'wifi', text: 'Internet access' },
  wired: { icon: 'wifi', text: 'Wired internet' },
  terminal: { icon: 'wifi', text: 'Computer terminals' },
  no: { icon: 'wifi-off', text: 'No Wi-Fi' },
};

const dogLabels: Record<string, string> = {
  yes: 'Dogs allowed',
  leashed: 'Dogs allowed on leash',
  unleashed: 'Dogs allowed off leash',
  outside: 'Dogs allowed outside',
  no: 'No dogs allowed',
};

const smokingFacts: Record<string, { icon: string; text: string }> = {
  no: { icon: 'cigarette-off', text: 'No smoking' },
  outside: { icon: 'cigarette', text: 'Smoking outside only' },
  area: { icon: 'cigarette', text: 'Designated smoking area' },
  yes: { icon: 'cigarette', text: 'Smoking allowed' },
  dedicated: { icon: 'cigarette', text: 'Smoking venue' },
};

/** Returns all recognized practical facts on a place, regardless of the section threshold. */
export function allPracticalFacts(place: { wheelchair?: string; practicalDetails?: PracticalDetails }): GoodToKnowFact[] {
  const details = place.practicalDetails;
  const facts: GoodToKnowFact[] = [];
  const push = (key: GoodToKnowKey, icon: string, text?: string) => {
    if (text) facts.push({ key, icon, text });
  };

  if (details?.parking) push('parking', 'circle-parking', parkingLabels[details.parking]);
  const wheelchair = wheelchairLabels[norm(place.wheelchair)];
  if (wheelchair) push('wheelchair', 'accessibility', wheelchair);
  if (details?.toilets) push('toilets', 'toilet', toiletsLabels[details.toilets]);
  if (details?.reservation) push('reservation', 'calendar-check', reservationLabels[details.reservation]);
  if (details?.payment) {
    const payment = formatPayment(details.payment);
    if (payment) push('payment', payment.icon, payment.text);
  }
  if (details?.takeawayDelivery) {
    const takeaway = takeawayDeliveryFacts[details.takeawayDelivery];
    if (takeaway) push('takeawayDelivery', takeaway.icon, takeaway.text);
  }
  if (details?.outdoorSeating) push('outdoorSeating', 'umbrella', outdoorSeatingLabels[details.outdoorSeating]);
  if (details?.wifi) {
    const wifi = wifiFacts[details.wifi];
    if (wifi) push('wifi', wifi.icon, wifi.text);
  }
  if (details?.dogs) push('dogs', 'paw-print', dogLabels[details.dogs]);
  if (details?.smoking) {
    const smoking = smokingFacts[details.smoking];
    if (smoking) push('smoking', smoking.icon, smoking.text);
  }
  return facts;
}

/** Returns practical facts for the "Good to know" section only when at least two exist. */
export function goodToKnowFacts(place: { wheelchair?: string; practicalDetails?: PracticalDetails }): GoodToKnowFact[] {
  const facts = allPracticalFacts(place);
  return facts.length >= 2 ? facts : [];
}

/** Convenience helper for checking raw OpenStreetMap tags directly. */
export function goodToKnowFromTags(tags: Record<string, string>): GoodToKnowFact[] {
  return goodToKnowFacts({ wheelchair: tags.wheelchair, practicalDetails: extractPracticalDetails(tags) });
}
