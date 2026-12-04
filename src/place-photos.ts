import type { PlacePhoto } from './places';
import { externalLink, websiteUrl } from './ui';

export function setPlacePhoto(image: HTMLImageElement, photo: PlacePhoto) {
  image.referrerPolicy = 'no-referrer';
  image.src = photo.url;
}

export function photoAttribution(photo: PlacePhoto) {
  const license = websiteUrl(photo.licenseUrl);
  const attribution = [
    photo.author,
    license?.origin === 'https://creativecommons.org' ? externalLink(photo.license, license.href) : photo.license,
    externalLink('Wikimedia Commons', photo.source),
  ].filter(Boolean);
  return attribution.flatMap((part, position) => position ? [' · ', part] : [part]);
}
