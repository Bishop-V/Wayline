// Phone numbers for OpenStreetMap. People can type a number any normal way ("(403) 555-0123", "1 855 326 1314",
// "030 1234567"); what is saved follows OpenStreetMap's convention for the place's country: the full international
// number, starting with + and the country code (https://wiki.openstreetmap.org/wiki/Key:phone). The digits are
// grouped the way that country writes them, and the separator follows the local OSM community: hyphens in North
// America ("+1-403-555-0123", as the wiki asks for the US and Canada), Japan, Korea, Egypt and India, spaces
// elsewhere ("+33 1 23 45 67 89"), the same as iD's phone formats. Several numbers are separated by ";".
// The country comes from where the place is, so this works in any city.
import { iso1A2Code } from '@rapideditor/country-coder';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import type { CountryCode, PhoneNumber } from 'libphonenumber-js/max';

export type Point = readonly [lon: number, lat: number];

/** The tags that hold phone numbers. Keys for one country only, like phone:FR, hold national numbers and are left alone. */
export function isPhoneKey(key: string) {
  return /^(?:contact:)?(?:phone|fax|mobile)$/.test(key);
}

/** The two-letter country code for a point, or undefined at sea or where no country is known. */
export function countryAt(point: Point | undefined): string | undefined {
  if (!point || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) return;
  return iso1A2Code([point[0], point[1]]) ?? undefined;
}

// Where the local OpenStreetMap convention puts hyphens between the groups, after iD's phone formats.
const hyphenCountries = new Set(['JP', 'KR', 'KP', 'EG', 'IN']);
// DIN 5008, which the wiki prefers for extensions in Germany and Austria: +49 30 1234567-89.
const dinExtensionCountries = new Set(['DE', 'AT']);

const keypad: Record<string, string> = {};
for (const [digit, letters] of Object.entries({ 2: 'ABC', 3: 'DEF', 4: 'GHI', 5: 'JKL', 6: 'MNO', 7: 'PQRS', 8: 'TUV', 9: 'WXYZ' })) {
  for (const letter of letters) keypad[letter] = digit;
}

/**
 * Splits an extension off the end, like "x123", "ext. 123" or "extension 123". The marker can't follow a letter, so the
 * X in a phoneword such as 1-800-BOX1234 stays part of the number.
 */
function splitExtension(text: string): [number: string, extension?: string] {
  const match = /^(.*?\d.*?)[\s,]*(?<![a-z])(?:x|ext\.?|extension|#)\s*(\d{1,7})$/i.exec(text);
  return match ? [match[1], match[2]] : [text];
}

function countryName(country: string | undefined) {
  if (!country) return undefined;
  // In the visitor's language, as the browser lists them, then English.
  const languages = typeof navigator === 'undefined' ? [] : [...(navigator.languages ?? [])];
  for (const locales of [[...languages, 'en'], ['en']]) {
    try { return new Intl.DisplayNames(locales, { type: 'region' }).of(country) ?? country; } catch { /* a tag the browser can't read */ }
  }
  return country;
}

/** One number in the OSM format for its country. */
export function formatNumber(number: PhoneNumber) {
  const region = number.country;
  // formatInternational groups the digits as the country does, like "+1 403 555 0123". The extension is added below.
  const plain = parsePhoneNumberFromString(number.number);
  let text = (plain ?? number).formatInternational();
  if (number.countryCallingCode === '1' || (region && hyphenCountries.has(region))) {
    const [code, ...groups] = text.split(' ');
    text = [code, ...groups].join('-');
  }
  if (number.ext) text += region && dinExtensionCountries.has(region) ? '-' + number.ext : ' ext. ' + number.ext;
  return text;
}

export type PhoneResult = { value: string; problem?: undefined } | { value?: undefined; problem: string };

/** The entries of a tag value: semicolons separate numbers in OSM, and people often type commas or new lines too. */
export function phoneEntries(value: string) {
  return value.split(/[;\n]|,(?!\s*(?:x|ext))/i).map((entry) => entry.trim()).filter(Boolean);
}

/**
 * Turns what someone typed into the OSM value for a place in `country`. Numbers that were already in the tag
 * (`original`) are kept exactly as they were, so touching one number never rewrites the others.
 * Returns a problem in plain words instead of guessing when a number can't be right.
 */
export function normalizePhone(typed: string, country: string | undefined, original = ''): PhoneResult {
  const kept = new Set(phoneEntries(original));
  const out: string[] = [];
  const where = countryName(country);
  for (const entry of phoneEntries(typed)) {
    if (kept.has(entry)) {
      out.push(entry);
      continue;
    }
    const [main, extension] = splitExtension(entry);
    // Phonewords like 1-800-FLOWERS are saved as the digits they dial, as the wiki asks.
    if ((main.match(/\d/g) ?? []).length < 3) return { problem: `“${entry}” isn’t a phone number. Enter the number in digits.` };
    const digits = main.replace(/[A-Za-z]/g, (letter) => keypad[letter.toUpperCase()] ?? letter);
    const parsed = parsePhoneNumberFromString(digits + (extension ? ' ext. ' + extension : ''), (country as CountryCode | undefined) ?? undefined);
    if (!parsed || !parsed.isValid()) {
      const short = digits.replace(/\D/g, '').length < 7;
      if (!country && !digits.trim().startsWith('+')) {
        return { problem: `Enter “${entry}” with its country code, starting with +.` };
      }
      if (short) {
        return { problem: `“${entry}” is too short to be a full phone number${where ? ' in ' + where : ''}. Short numbers can’t be saved here; enter the full number with its area code.` };
      }
      return { problem: `“${entry}” isn’t a valid phone number${where ? ' in ' + where : ''}. Check the digits and the area code${country ? '' : ', and start with + and the country code'}.` };
    }
    out.push(formatNumber(parsed));
  }
  return { value: [...new Set(out)].join(';') };
}

/**
 * Formats every phone tag that differs from `before`, for a place at `point`. Tags that didn't change stay
 * exactly as they were. Returns the new tags and any problems, keyed by tag.
 */
export function normalizePhoneTags<T extends Record<string, string | null | undefined>>(tags: T, before: Record<string, string>, point: Point | undefined) {
  const next: Record<string, string | null | undefined> = { ...tags };
  const problems: Record<string, string> = {};
  let country: string | undefined | null = null;
  for (const [key, value] of Object.entries(tags)) {
    if (!isPhoneKey(key) || typeof value !== 'string' || !value.trim() || value === before[key]) continue;
    if (country === null) country = countryAt(point);
    const result = normalizePhone(value, country, before[key] ?? '');
    if (result.problem !== undefined) problems[key] = result.problem;
    else next[key] = result.value;
  }
  return { tags: next as T, problems };
}

/** How a phone field shows what will be saved, under the box. */
export function savedAsHint(typed: string, saved: string) {
  return typed.trim() && saved && saved !== typed.trim() ? 'Saved to OpenStreetMap as ' + saved.split(';').join(', ') : '';
}

/**
 * Makes a phone box tidy what was typed when the person leaves it: the number turns into the saved format right
 * there, so they see it before saving, or a message says what's wrong. Returns a check to run before saving.
 */
export function phoneBox(input: HTMLInputElement, country: string | undefined, original = '') {
  const message = document.createElement('small');
  message.className = 'phone-problem';
  message.setAttribute('role', 'alert');
  message.hidden = true;
  input.autocomplete = 'off';
  input.inputMode = 'tel';
  if (!input.placeholder) input.placeholder = examplePlaceholder(country);
  const check = () => {
    const typed = input.value;
    if (!typed.trim() || typed === original) {
      message.hidden = true;
      input.setCustomValidity('');
      return { value: typed === original ? original : '' };
    }
    const result = normalizePhone(typed, country, original);
    if (result.problem !== undefined) {
      message.textContent = result.problem;
      message.hidden = false;
      input.setCustomValidity(result.problem);
      return result;
    }
    message.hidden = true;
    input.setCustomValidity('');
    if (input.value !== result.value) input.value = result.value;
    return result;
  };
  input.addEventListener('change', check);
  input.addEventListener('input', () => {
    if (!message.hidden) { message.hidden = true; input.setCustomValidity(''); }
  });
  return { message, check };
}

/** A sample in the country's saved format, as a hint in an empty box. */
export function examplePlaceholder(country: string | undefined) {
  if (!country) return '+ country code and number';
  const sample = examples[country];
  return sample ? 'For example ' + sample : '+ country code and number';
}

// iD's samples for each country, which show the OpenStreetMap format there.
const examples: Record<string, string> = {
  US: '+1-202-555-1234', CA: '+1-226-555-1234', GB: '+44 1632 961234', IE: '+353 20 912 3456', AU: '+61 2 3456 7890',
  NZ: '+64 9 123 4567', DE: '+49 89 1234567', AT: '+43 1 123 45 67', FR: '+33 1 23 45 67 89', ES: '+34 989 12 34 56',
  IT: '+39 02 123 4567', NL: '+31 42 123 4567', PL: '+48 42 123 4567', PT: '+351 211 123456', SE: '+46 31 123 4567',
  NO: '+47 22 12 34 56', FI: '+358 40 123 4567', JP: '+81-3-1234-5678', KR: '+82-2-123-4567', IN: '+91-11-2345-6789',
  BR: '+55 11 2345 6789', ZA: '+27 11 907 1111', MX: '+52 55 1234 5678',
};
