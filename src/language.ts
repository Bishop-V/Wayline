// The visitor's language, for text Wayline asks other services for: area descriptions, Wikipedia summaries, country
// names and the photo viewer's map labels. Wayline's own words stay English.

/** A two- or three-letter language code, so it can go into a Wikipedia address safely. */
const languageCode = /^[a-z]{2,3}$/;

/** The visitor's first language as a short code such as fr, from the browser's setting, or en when it can't tell. */
export function visitorLanguage(languages: readonly string[] = browserLanguages()) {
  for (const tag of languages) {
    const code = tag.split(/[-_]/)[0]?.toLowerCase();
    if (code && languageCode.test(code)) return code;
  }
  return 'en';
}

/** The visitor's language and English after it, as an Accept-Language value such as "fr,en". */
export function acceptLanguage(language = visitorLanguage()) {
  return language === 'en' ? 'en' : `${language},en`;
}

function browserLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  return navigator.languages?.length ? navigator.languages : navigator.language ? [navigator.language] : [];
}
