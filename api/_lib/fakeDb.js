// In-memory db for tests. Same interface as makeDb() in data.js:
//   kvState(key) → value | null
//   kvRecords(domain) → value[]
//   rows(table, { eq, gte, lte, in, order, limit, offset, count }) → { rows, count }
import { readFileSync } from "node:fs";

export function fakeDb(path = new URL("./fixtures/kv.json", import.meta.url)) {
  const fx = JSON.parse(readFileSync(path, "utf8"));
  return {
    async kvState(key) { return fx.kv_state[key] ?? null; },
    async kvRecords(domain) { return fx.kv_records[domain] ?? []; },
    async rows(table, o = {}) {
      let r = (fx.tables[table] ?? []).slice();
      for (const [c, v] of Object.entries(o.eq ?? {})) r = r.filter((x) => x[c] === v);
      for (const [c, v] of Object.entries(o.gte ?? {})) r = r.filter((x) => x[c] >= v);
      for (const [c, v] of Object.entries(o.lte ?? {})) r = r.filter((x) => x[c] <= v);
      for (const [c, v] of Object.entries(o.in ?? {})) r = r.filter((x) => v.includes(x[c]));
      if (o.order) { const [c, asc = true] = o.order; r.sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (asc ? 1 : -1)); }
      const count = r.length;
      if (o.offset) r = r.slice(o.offset);
      if (o.limit) r = r.slice(0, o.limit);
      return { rows: r, count };
    },
  };
}
