// The voids of the terrain tiles, declared by the file or not.
// Run: node test/dem.mjs

import assert from "node:assert/strict";
import { writeArrayBuffer } from "geotiff";
import * as mt from "../src/index.js";

// a synthetic tile of 5 m with a void 40 cells wide, declared by the file or not
const [z, tx, ty] = [14, 15155, 9493];
const half = 20037508.342789244;
const side = (2 * half) / 2 ** z;
const values = Float32Array.from({ length: 512 * 512 }, (_, i) => (i % 512 >= 236 && i % 512 < 276 ? -32768 : 5));
const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + 0.5)) / 2 ** z))) * 180) / Math.PI;
const over = { lon: Array.from({ length: 205 }, (_, i) => ((tx + 0.3 + (0.4 * i) / 204) / 2 ** z) * 360 - 180), lat: new Array(205).fill(lat) };
console.warn = () => {};
for (const declared of [true, false]) {
  const file = await writeArrayBuffer(values, { width: 512, height: 512, ModelPixelScale: [side / 512, side / 512, 0],
    ModelTiepoint: [0, 0, 0, -half + tx * side, half - ty * side, 0], ProjectedCSTypeGeoKey: 3857, GTModelTypeGeoKey: 1,
    ...(declared ? { GDAL_NODATA: "-32768" } : {}) });
  const dem = await mt.get_dem(over, { buffer: 50, fetchFn: async () => ({ ok: true, arrayBuffer: async () => file }) });
  const { ele } = await mt.ele_correction(over, { dem });
  const missing = ele.filter(Number.isNaN).length;
  assert.ok(missing >= 37 && missing <= 41, `${missing} missing`);
  assert.ok(ele.every((v) => Number.isNaN(v) || Math.abs(v - 5) < 1e-6));
  console.log(`PASS  void ${declared ? "declared" : "not declared"}`);
}
