// read_stream() on every format, and summarise_stream(), against the R package
// (test/readers/*.json, made by make_expected.R). Run: node test/readers.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as mt from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const expected = JSON.parse(fs.readFileSync(path.join(here, "readers", "expected.json"), "utf8"));
console.warn = () => {};
let failures = 0;
const fail = (msg) => { failures++; console.log(`FAIL  ${msg}`); };

for (const [file, want] of Object.entries(expected)) {
  const own = path.join(here, "readers", file);
  const s = await mt.read_stream(fs.existsSync(own) ? own : path.join(here, "..", "extdata", file));
  const before = failures;
  if (Object.keys(s).join() !== Object.keys(want).join()) fail(`${file}: columns ${Object.keys(s)}, R has ${Object.keys(want)}`);
  for (const [column, w] of Object.entries(want)) {
    const v = (s[column] || []).map((x) => (x === null ? NaN : x instanceof Date ? x.getTime() / 1000 : x));
    const origin = v.find((x) => !Number.isNaN(x));
    const got = { n: v.length, missing: v.filter(Number.isNaN).length, first: v[0], last: v[v.length - 1],
      sum: v.reduce((a, x) => (Number.isNaN(x) ? a : a + (x - origin)), 0) };
    for (const k of Object.keys(w)) {
      const g = Number.isNaN(got[k]) ? null : got[k];
      if (g === null || w[k] === null ? g !== w[k] : Math.abs(g - w[k]) > 1e-6 + 1e-9 * Math.abs(w[k])) fail(`${file} ${column} ${k}: ${g}, R has ${w[k]}`);
    }
  }
  if (failures === before) console.log(`PASS  ${file}`);
}

const summaries = JSON.parse(fs.readFileSync(path.join(here, "readers", "expected_summary.json"), "utf8"));
for (const [file, cases] of Object.entries(summaries)) {
  const own = path.join(here, "readers", file);
  const s = mt.uniform_stream(await mt.read_stream(fs.existsSync(own) ? own : path.join(here, "..", "extdata", file)));
  const rows = (k) => Object.fromEntries(Object.entries(s).map(([c, v]) => [c, v.slice(0, k)]));
  const n = s.lon.length;
  const got = {
    whole: mt.summarise_stream(s), half: mt.summarise_stream(rows(Math.ceil(n / 2))),
    parts: mt.summarise_stream({ ...s, segment: s.lon.map((_, i) => Math.floor(i / Math.max(2, Math.floor(n / 3)))) }),
    arguments: mt.summarise_stream(s, { window: 30, closed_tol: 0 }), short: mt.summarise_stream(rows(2)),
  };
  const before = failures;
  for (const [name, want] of Object.entries(cases)) {
    if (Object.keys(got[name]).join() !== Object.keys(want).join()) fail(`${file} ${name}: columns ${Object.keys(got[name])}`);
    for (const [k, w] of Object.entries(want)) {
      const g = got[name][k]?.[0];
      if (w === null ? !Number.isNaN(g) : !(Math.abs(g - w) <= 1e-6 + 1e-9 * Math.abs(w))) fail(`${file} ${name} ${k}: ${g}, R has ${w}`);
    }
  }
  if (failures === before) console.log(`PASS  summary ${file}`);
}

const rejects = async (what, promise, pattern) => {
  try { await promise; fail(`${what}: no error`); } catch (e) { if (pattern.test(e.message)) console.log(`PASS  ${what}`); else fail(`${what}: ${e.message}`); }
};
await rejects("other formats", mt.read_stream_bytes(new Uint8Array(), { name: "a.csv" }), /GPX, TCX, KML, KMZ and FIT/);
await rejects("not a FIT file", mt.read_stream_bytes(new TextEncoder().encode("text, not FIT"), { name: "a.fit" }), /not a valid FIT/);
await rejects("no track", mt.read_stream(path.join(here, "..", "extdata", "kml_route.kml"), { type: "track" }), /No track points/);

console.log(`${failures} failures`);
process.exit(failures ? 1 : 0);
