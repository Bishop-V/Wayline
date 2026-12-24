/** A plain notice in the map's place when the map can't start. Search, place pages and directions carry on. */
export function showNoMap(container: HTMLElement) {
  const notice = document.createElement('p');
  notice.className = 'no-map';
  notice.setAttribute('role', 'status');
  // MapLibre draws with WebGL 2. With it, the failure was something else, such as a file that didn't download.
  notice.textContent = document.createElement('canvas').getContext('webgl2')
    ? 'The map couldn’t load, so reload the page to try again.'
    : 'This browser can’t show the map because WebGL is turned off or not supported.';
  container.replaceChildren(notice);
  container.dataset.renderer = 'none';
}
