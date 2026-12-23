// write_stream() against the files that R writes (test/readers/written.*, made
// by make_expected.R) and its round trip.
// Run: node test/write.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as mt from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const whole = await mt.read_stream(path.join(here, "..", "extdata", "gpx_activity.gpx"));
const s = Object.fromEntries(Object.entries(whole).map(([c, v]) => [c, v.slice(0, 60)]));
s.segment = s.lon.map((_, i) => (i < 30 ? 1 : 2));
s.timestamp = s.timestamp.map((d) => new Date(d.getTime() + 250));
s.power = s.lon.map((_, i) => 201 + i);
s.hr[4] = NaN;
s.ele[6] = NaN;

const sensors = { gpx: ["atemp", "hr", "cad", "power"], tcx: ["hr", "cad", "power"], kml: ["hr", "cad", "atemp", "power"] };
for (const [format, columns] of Object.entries(sensors)) {
  const text = mt.write_stream_text(s, { name: "Loop <1> & back", desc: "MT-5", format });
  assert.equal(text, fs.readFileSync(path.join(here, "readers", `written.${format}`), "utf8"), `${format}: not R's text`);
  const back = await mt.read_stream_bytes(new TextEncoder().encode(text), { name: `x.${format}`, type: "track" });
  assert.deepEqual(Object.keys(back).sort(), ["lon", "lat", "ele", "timestamp", "segment", ...columns].sort());
  for (const c of Object.keys(back)) {
    const tol = { lon: 1e-8, lat: 1e-8, ele: 0.0051 }[c] ?? 1e-9;
    back[c].forEach((v, i) => assert.ok((Number.isNaN(v) && Number.isNaN(s[c][i])) || Math.abs(v - s[c][i]) <= tol, `${format} ${c} ${i}: ${v}, ${s[c][i]}`));
  }
  console.log(`PASS  ${format}`);
}
const { timestamp, ...route } = s;
const line = await mt.read_stream_bytes(new TextEncoder().encode(mt.write_stream_text(route, { format: "kml" })), { name: "x.kml" });
assert.deepEqual([line.lon.length, "timestamp" in line, "hr" in line], [60, false, false]);
assert.throws(() => mt.write_stream_text(route, { format: "tcx" }), /TCX needs a time/);
assert.throws(() => mt.write_stream_text(s, { format: "fit" }), /GPX, TCX and KML/);
console.log("PASS  without time");
