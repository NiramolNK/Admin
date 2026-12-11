import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDb } from "./data.js";

// Stub of the supabase-js builder that behaves like PostgREST with max-rows=1000.
function stubClient(total) {
  const calls = [];
  const all = Array.from({ length: total }, (_, i) => ({ id: i }));
  const builder = () => {
    const st = { from: 0, to: null };
    const b = {
      select() { return b; }, eq() { return b; }, gte() { return b; }, lte() { return b; }, in() { return b; }, is() { return b; }, order() { return b; }, maybeSingle() { return b; },
      range(f, t) { st.from = f; st.to = t; return b; },
      then(res) { calls.push([st.from, st.to]); const end = Math.min(st.to ?? st.from + 999, st.from + 999); res({ data: all.slice(st.from, end + 1), error: null, count: total }); },
    };
    return b;
  };
  return { client: { from: () => builder() }, calls };
}

test("rows() pages past the 1000-row PostgREST cap", async () => {
  const { client, calls } = stubClient(2500);
  const db = makeDb("https://x.supabase.co", "k", { client });
  const r = await db.rows("daily_tally", { limit: 50000 });
  assert.equal(r.rows.length, 2500);
  assert.equal(r.count, 2500);
  assert.deepEqual(calls, [[0, 999], [1000, 1999], [2000, 2999]]);
});

test("rows() with a small limit makes one request", async () => {
  const { client, calls } = stubClient(2500);
  const db = makeDb("https://x.supabase.co", "k", { client });
  const r = await db.rows("tickets", { limit: 200, offset: 10 });
  assert.equal(r.rows.length, 200);
  assert.deepEqual(calls, [[10, 209]]);
});
