/**
 * Whole-table reads served from the data centre's cache.
 *
 * A Worker's own response is never cached at the edge just because it carries
 * a cache-control header: every request runs the Worker, and so every request
 * reran the query. For a read that scans a table (the stats, the exports) that
 * made the D1 bill scale with traffic, at thousands of rows a hit. Behind this,
 * a flood costs one query per data centre per max-age, however many requests
 * it sends.
 *
 * The response must carry `cache-control: public, max-age=N`; that is how long
 * the copy is kept. Only 200s are stored.
 */
const ORIGIN = 'https://cache.killslop.internal/';

export async function cached(ctx, key, build) {
  const cache = globalThis.caches?.default;
  const url = ORIGIN + key;
  const hit = cache && (await cache.match(url).catch(() => null));
  if (hit) return hit;

  const res = await build();
  if (cache && res.status === 200) {
    const put = cache.put(url, res.clone()).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(put);
    else await put;
  }
  return res;
}
