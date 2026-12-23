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

/**
 * The language map labels are drawn in: the visitor's, where the basemap has names in it, else English. Chinese
 * picks traditional or simplified characters from the rest of the browser's tag.
 */
export function mapLabelLanguage(supported: readonly string[], languages: readonly string[] = browserLanguages()) {
  for (const tag of languages) {
    const code = tag.split(/[-_]/)[0]?.toLowerCase() ?? '';
    if (!languageCode.test(code)) continue;
    if (code === 'zh') {
      const traditional = /[-_](hant|tw|hk|mo)\b/i.test(tag);
      const variant = traditional ? 'zh-Hant' : 'zh-Hans';
      if (supported.includes(variant)) return variant;
      continue;
    }
    if (supported.includes(code)) return code;
  }
  return 'en';
}

/** A map feature's name as its label draws it: in the label language, else English, else as mapped. */
export function featureName(properties: Record<string, unknown> | null | undefined, language: string) {
  for (const key of [`name:${language}`, 'name:en', 'name']) {
    const value = properties?.[key];
    if (typeof value === 'string' && value) return value;
  }
}

function browserLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  return navigator.languages?.length ? navigator.languages : navigator.language ? [navigator.language] : [];
}
