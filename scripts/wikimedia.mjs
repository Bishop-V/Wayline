import { setTimeout } from 'node:timers/promises';

const agent = process.env.WIKIMEDIA_USER_AGENT || 'Wayline/0.1 (https://github.com/Bishop-V/Wayline)';

export async function downloadWikimedia(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(url, { headers: { 'User-Agent': agent }, signal: AbortSignal.timeout(20000), redirect: 'error' });
    if (response.ok) return response;
    if (![429, 503].includes(response.status) || attempt === 2) throw new Error('Wikimedia returned HTTP ' + response.status);
    await response.body?.cancel();
    const retryAfter = response.headers.get('retry-after');
    const wait = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
    await setTimeout(Number.isFinite(wait) ? Math.max(0, wait) : 5000 * 2 ** attempt);
  }
}

export async function queryWikimedia(host, parameters) {
  const url = new URL('/w/api.php', host);
  url.search = new URLSearchParams({ format: 'json', formatversion: '2', ...parameters });
  const result = await (await downloadWikimedia(url)).json();
  if (result.error) throw new Error(result.error.info);
  return result;
}
