import region from '../config/region.json';

const fixedTimeStarts = Date.parse(region.fixedTimeZone.from);

export function regionalDateFormat(locale: string, options: Omit<Intl.DateTimeFormatOptions, 'timeZone'>) {
  const historical = new Intl.DateTimeFormat(locale, { ...options, timeZone: region.timeZone });
  // Use permanent Alberta Time even where the device still has older timezone rules.
  const current = new Intl.DateTimeFormat(locale, { ...options, timeZone: region.fixedTimeZone.id });
  const formatter = (timestamp: number) => timestamp >= fixedTimeStarts ? current : historical;
  return {
    format: (timestamp: number) => formatter(timestamp).format(timestamp),
    formatToParts: (timestamp: number) => formatter(timestamp).formatToParts(timestamp),
  };
}
