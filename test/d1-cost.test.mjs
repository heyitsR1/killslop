/**
 * D1 bills by rows read, and the public API is unauthenticated, so no route
 * may let a flood of requests turn into a flood of table scans.
 *
 * - /api/v1/stats and the exports read whole tables: they must come from the
 *   edge cache (src/edgecache.js) after the first request.
 * - The writing check's daily budget must cost one row, not a count of the
 *   day's texts, because once the budget is spent every request still asks.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/src/index.js';

const ORIGIN = 'https://api.killslop.example';

/** An edge cache that keeps bodies, so every hit is a fresh Response. */
const store = new Map();
globalThis.caches = {
  default: {
    match: async (key) => {
      const hit = store.get(String(key));
      return hit ? new Response(hit.body, { headers: hit.headers }) : undefined;
    },
    put: async (key, res) => {
      store.set(String(key), { body: await res.text(), headers: [...res.headers] });
    },
  },
};
// x-spam's upstream list, which /stats reads for its X counts.
globalThis.fetch = async () => Response.json({ accounts: [] });

function fakeDb({ meterCalls = 0 } = {}) {
  const sql = [];
  const stmt = (text, args = []) => ({
    bind: (...a) => stmt(text, a),
    first: async () => {
      sql.push(text);
      if (/FROM writing_meter/.test(text)) return meterCalls ? { calls: meterCalls } : null;
      return null;
    },
    all: async () => {
      sql.push(text);
      return { results: [] };
    },
    run: async () => {
      sql.push(text);
      return { success: true };
    },
  });
  return { sql, prepare: (text) => stmt(text) };
}

/** A request, then whatever it left running (the cache write), as the runtime would. */
async function get(path, env) {
  const pending = [];
  const res = await worker.fetch(new Request(ORIGIN + path), env, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);
  return res;
}

test('a flood of /stats requests reads the entries table once', async () => {
  store.clear();
  const DB = fakeDb();
  for (let i = 0; i < 50; i++) assert.equal((await get('/api/v1/stats', { DB })).status, 200);
  assert.equal(DB.sql.filter((s) => /FROM entries\s*$/.test(s.trim())).length, 1);
});

test('a flood of export requests reads each platform once', async () => {
  store.clear();
  const DB = fakeDb();
  for (let i = 0; i < 20; i++) {
    for (const p of ['youtube-channels', 'x-accounts', 'linkedin-authors']) {
      const res = await get(`/api/v1/export/${p}.json`, { DB });
      assert.equal(res.status, 200);
      assert.ok((await res.json()).license, 'the cached copy is the full export');
    }
  }
  assert.equal(DB.sql.filter((s) => /kind = 'channel' AND platform = \?1/.test(s)).length, 3);
});

const writing = (env) =>
  worker.fetch(
    new Request(`${ORIGIN}/api/v1/writing`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Great insight! Thanks for sharing.', platform: 'x' }),
    }),
    env,
    { waitUntil: () => {} }
  );

test('a spent writing budget is read from the meter, never by counting texts', async () => {
  const DB = fakeDb({ meterCalls: 100 });
  const res = await writing({ DB, TYPESAFE_API_KEY: 'k', WRITING_BUDGET_PER_DAY: '100' });
  assert.equal(res.status, 429);
  assert.ok(DB.sql.some((s) => /FROM writing_meter WHERE day = \?1/.test(s)));
  assert.ok(!DB.sql.some((s) => /COUNT\(\*\)/.test(s)), 'no count over the texts table');
});

test('every model call is metered, answered or not', async () => {
  const DB = fakeDb({ meterCalls: 3 });
  // The model is down: askJev answers null and the route says 502.
  globalThis.fetch = async () => new Response('down', { status: 500 });
  const res = await writing({ DB, TYPESAFE_API_KEY: 'k', WRITING_BUDGET_PER_DAY: '100' });
  assert.equal(res.status, 502);
  assert.ok(DB.sql.some((s) => /INSERT INTO writing_meter/.test(s)));
});
