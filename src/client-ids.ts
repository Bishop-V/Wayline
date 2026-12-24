// This site's own apps at the services people sign in to. The Wayline server that serves the page adds their client
// ids to it from its settings, so the ready-made web app works on any site. They are not secret.

/** The site's client id for a service, when its server gives one. Otherwise the app uses the one it was built with. */
export function siteClientId(service: 'osm' | 'wikimedia', page: Pick<Document, 'querySelector'> = document) {
  // Tests load this without a whole page.
  return page.querySelector?.<HTMLMetaElement>(`meta[name="wayline-${service}-client-id"]`)?.content.trim() || undefined;
}
