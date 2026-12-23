// The Copernicus DEM reader against R, on a made-up terrain (test/dem/make_expected.R).
// Run: node test/dem.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import * as mt from "../src/index.js";

const mod = (a, b) => ((a % b) + b) % b;
async function fake(south, west, rows, cols) {
  if (south === -34 && west === -73) return null;
  const width = south >= 50 || south < -50 ? 2400 : 3600;
  const col0 = Math.min(Math.floor(cols[0] * width), width - 1);
  const col1 = Math.min(Math.ceil(cols[1] * width), width - 1);
  const values = [];
  for (let i = rows[0]; i <= rows[1]; i++) {
    for (let j = col0; j <= col1; j++) {
      const v = Math.sin((south + 1 - i / 3600) * 300) * Math.cos((west + j / width) * 250) * 200 + 500 + mod(i * 7919 + j * 104729, 17) / 4;
      values.push(south === -34 && i >= 1000 && i < 1010 ? NaN : v);
    }
  }
  return { values, width, col0 };
}

console.warn = () => {};
const expected = JSON.parse(fs.readFileSync(new URL("dem/expected.json", import.meta.url)));
const { far, ...streams } = expected;
for (const [kind, extract, pos_error] of [["fitted", "bilinear"], ["direct", "bilinear", 0], ["nearest", "simple", 0]]) {
  const { ele } = await mt.ele_correction({ lon: far.lon.map((v) => v ?? NaN), lat: far.lat, segment: far.segment }, { extract, pos_error, read: fake });
  ele.forEach((v, i) => assert.ok(far[kind][i] === null ? Number.isNaN(v) : Math.abs(v - far[kind][i]) < 1e-6, `far ${kind} ${i}: ${v}, ${far[kind][i]}`));
}
console.log(`PASS  far apart: ${far.direct.length} readings`);
for (const [name, s] of Object.entries(streams)) {
  for (const [kind, smooth] of [["raw", 0], ["smooth", 30]]) {
    const { ele } = await mt.ele_correction(s, { dem: await mt.get_dem(s, { buffer: 100, smooth, read: fake }) });
    ele.forEach((v, i) => assert.ok(s[kind][i] === null ? Number.isNaN(v) : Math.abs(v - s[kind][i]) < 1e-6, `${name} ${kind} ${i}: ${v}, ${s[kind][i]}`));
  }
  console.log(`PASS  ${name}: ${s.smooth.filter((v) => v === null).length} of ${s.smooth.length} missing`);
}
await assert.rejects(mt.get_dem({ lon: [0, 5], lat: [0, 0] }, { max_tiles: 1, read: fake }), /max_tiles/);
await assert.rejects(mt.get_dem({ lon: [0.5], lat: [0.5] }, { read: async () => { throw new Error("down"); } }), /down/);
console.log("PASS  limits and errors");
