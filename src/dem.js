// Digital Elevation Models (port of R/dem.R and dem.py).
//
// A DEM is a plain Raster object: { values (row-major Float64Array, row 0 at
// the top), nrow, ncol, xmin, ymax, xres, yres, crs: "EPSG:xxxx" }. The
// extraction, refinement and aggregation arithmetic is written out so that it
// matches terra. GeoTIFF files are read with geotiff.js.
//
// ele_correction() without a DEM gives R's elevations: from the Copernicus DEM,
// smoothed and refined to cells of 1 m in UTM. get_dem() differs by design: R
// returns that grid of 1 m; here, where it may not fit in memory, the DEM comes
// smoothed on its own grid (EPSG:4326).

import * as rs from "./rstats.js";
import { asTable, checkColumns, isNA, numCol, project, segmentId, toLonlat, toMetric, utmEpsg } from "./utils.js";

export function makeRaster(values, nrow, ncol, xmin, ymax, xres, yres, crs) {
  return { values: Float64Array.from(values), nrow, ncol, xmin, ymax, xres, yres, crs,
    get xmax() { return this.xmin + this.ncol * this.xres; },
    get ymin() { return this.ymax - this.nrow * this.yres; } };
}

// Read the first band of a GeoTIFF from an ArrayBuffer (or a path in Node)
export async function read_raster(source) {
  const GeoTIFF = await import("geotiff");
  let buffer = source;
  if (typeof source === "string") {
    const fs = await import("node:fs");
    const b = fs.readFileSync(source);
    buffer = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  }
  const tiff = await GeoTIFF.fromArrayBuffer(buffer);
  const image = await tiff.getImage();
  const [band] = await image.readRasters();
  const [xmin, , , ymax] = image.getBoundingBox();
  const [xres, yres] = image.getResolution();
  const nodata = image.getGDALNoData();
  const keys = image.getGeoKeys() || {};
  const epsg = keys.ProjectedCSTypeGeoKey || keys.GeographicTypeGeoKey || 4326;
  const values = Float64Array.from(band, (v) => (nodata !== null && v === nodata ? NaN : v));
  return makeRaster(values, image.getHeight(), image.getWidth(), xmin, ymax, Math.abs(xres), Math.abs(yres), `EPSG:${epsg}`);
}

const isLonlat = (dem) => dem.crs === "EPSG:4326";

// ---- extraction ---------------------------------------------------------------------

export function extractSimple(dem, x, y) {
  return x.map((xi, k) => {
    const yi = y[k];
    let col = Math.floor((xi - dem.xmin) / dem.xres);
    let row = Math.floor((dem.ymax - yi) / dem.yres);
    if (xi === dem.xmax) col = dem.ncol - 1;
    if (yi === dem.ymin) row = dem.nrow - 1;
    if (!(col >= 0 && col < dem.ncol && row >= 0 && row < dem.nrow)) return NaN;
    return dem.values[row * dem.ncol + col];
  });
}

const lerp = (a, b, w) => (Number.isNaN(a) ? b : Number.isNaN(b) ? a : a + w * (b - a));

// Bilinear interpolation between the four nearest cell centres (terra 'bilinear')
export function extractBilinear(dem, x, y) {
  const { ncol, nrow, values: v } = dem;
  return x.map((xi, k) => {
    const yi = y[k];
    if (!(xi >= dem.xmin && xi <= dem.xmax && yi >= dem.ymin && yi <= dem.ymax)) return NaN;
    const cf = Math.min(Math.max((xi - dem.xmin) / dem.xres - 0.5, 0), ncol - 1);
    const rf = Math.min(Math.max((dem.ymax - yi) / dem.yres - 0.5, 0), nrow - 1);
    const c0 = Math.min(Math.floor(cf), Math.max(ncol - 2, 0));
    const r0 = Math.min(Math.floor(rf), Math.max(nrow - 2, 0));
    const c1 = Math.min(c0 + 1, ncol - 1);
    const r1 = Math.min(r0 + 1, nrow - 1);
    const top = lerp(v[r0 * ncol + c0], v[r0 * ncol + c1], cf - c0);
    const bottom = lerp(v[r1 * ncol + c0], v[r1 * ncol + c1], cf - c0);
    return lerp(top, bottom, rf - r0);
  });
}

// ---- resampling ------------------------------------------------------------------------

// GDAL-style warp (bilinear or nearest) of a raster to a grid in the same CRS
function warpSameCrs(dem, xmin, ymax, res, nrow, ncol, method) {
  const out = new Float64Array(nrow * ncol).fill(NaN);
  const v = dem.values;
  const xscale = Math.min(dem.xres / res, 1);
  const yscale = Math.min(dem.yres / res, 1);
  const rx = 1 / xscale;
  const ry = 1 / yscale;
  const nx = Math.ceil(2 * rx) + 1;
  const ny = Math.ceil(2 * ry) + 1;
  for (let r = 0; r < nrow; r++) {
    const py = (dem.ymax - (ymax - (r + 0.5) * res)) / dem.yres;
    for (let c = 0; c < ncol; c++) {
      const px = (xmin + (c + 0.5) * res - dem.xmin) / dem.xres;
      if (!(px >= 0 && px < dem.ncol && py >= 0 && py < dem.nrow)) continue;
      if (method === "near") {
        const ix = Math.floor(px + 1e-10);
        const iy = Math.floor(py + 1e-10);
        if (ix >= 0 && ix < dem.ncol && iy >= 0 && iy < dem.nrow) out[r * ncol + c] = v[iy * dem.ncol + ix];
        continue;
      }
      const x0 = Math.floor(px - 0.5 - rx + 1);
      const y0 = Math.floor(py - 0.5 - ry + 1);
      let acc = 0;
      let wsum = 0;
      for (let dy = 0; dy < ny; dy++) {
        const iy = y0 + dy;
        const wy = 1 - Math.abs((iy + 0.5 - py) * yscale);
        if (wy <= 0 || iy < 0 || iy >= dem.nrow) continue;
        for (let dx = 0; dx < nx; dx++) {
          const ix = x0 + dx;
          const wx = 1 - Math.abs((ix + 0.5 - px) * xscale);
          if (wx <= 0 || ix < 0 || ix >= dem.ncol) continue;
          const val = v[iy * dem.ncol + ix];
          if (Number.isNaN(val)) continue;
          acc += wx * wy * val;
          wsum += wx * wy;
        }
      }
      if (wsum >= 1e-6) out[r * ncol + c] = acc / wsum;
    }
  }
  return out;
}

function aggregate(dem, fact, fun) {
  const nr = Math.ceil(dem.nrow / fact);
  const nc = Math.ceil(dem.ncol / fact);
  const f = { mean: rs.rMean, median: rs.rMedian, min: (a) => Math.min(...a), max: (a) => Math.max(...a) }[fun];
  const out = new Float64Array(nr * nc).fill(NaN);
  for (let i = 0; i < nr; i++) {
    for (let j = 0; j < nc; j++) {
      const block = [];
      for (let r = i * fact; r < Math.min((i + 1) * fact, dem.nrow); r++) {
        for (let c = j * fact; c < Math.min((j + 1) * fact, dem.ncol); c++) {
          const val = dem.values[r * dem.ncol + c];
          if (!Number.isNaN(val)) block.push(val);
        }
      }
      if (block.length) out[i * nc + j] = f(block);
    }
  }
  return makeRaster(out, nr, nc, dem.xmin, dem.ymax, dem.xres * fact, dem.yres * fact, dem.crs);
}

// Refine (bilinear, near) or coarsen (mean, median, min, max) a DEM in a metric CRS
export function resample_dem(dem, res, { method = "bilinear" } = {}) {
  if (!["bilinear", "near", "mean", "median", "min", "max"].includes(method)) {
    throw new Error("'method' must be one of bilinear, near, mean, median, min, max");
  }
  if (isLonlat(dem)) throw new Error("The DEM must be in a metric CRS; project it first.");
  if (method === "bilinear" || method === "near") {
    const nc = Math.ceil((dem.xmax - dem.xmin) / res);
    const nr = Math.ceil((dem.ymax - dem.ymin) / res);
    return makeRaster(warpSameCrs(dem, dem.xmin, dem.ymax, res, nr, nc, method), nr, nc, dem.xmin, dem.ymax, res, res, dem.crs);
  }
  const fact = Math.round(res / dem.xres);
  if (fact < 2) {
    throw new Error(`Aggregation needs 'res' to be at least twice the current resolution (${Number(dem.xres.toPrecision(3))} m).`);
  }
  return aggregate(dem, fact, method);
}

// ---- download -----------------------------------------------------------------------------

// Gaussian mean of every cell and its neighbours, up to 3 standard deviations
// (`rows`, `cols`: in cells). Missing cells have no weight and stay missing.
function gaussianDem(v, nrow, ncol, rows, cols) {
  const kernel = (s) => { const r = Math.ceil(3 * s); return Float64Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * s * s))); };
  const along = (m, w, step, n, starts) => {
    const r = (w.length - 1) / 2;
    const out = new Float64Array(m.length);
    for (const s of starts) {
      for (let i = 0; i < n; i++) {
        let acc = 0;
        for (let k = Math.max(-r, -i); k <= Math.min(r, n - 1 - i); k++) acc += w[k + r] * m[s + (i + k) * step];
        out[s + i * step] = acc;
      }
    }
    return out;
  };
  const top = Array.from({ length: ncol }, (_, i) => i);
  const left = Array.from({ length: nrow }, (_, i) => i * ncol);
  const both = (m) => along(along(m, kernel(rows), ncol, nrow, top), kernel(cols), 1, ncol, left);
  const num = both(v.map((x) => (Number.isNaN(x) ? 0 : x)));
  const den = both(v.map((x) => (Number.isNaN(x) ? 0 : 1)));
  return v.map((x, i) => (Number.isNaN(x) ? NaN : num[i] / den[i]));
}

// The Copernicus DEM GLO-30 around a stream, smoothed, on its own grid (EPSG:4326).
// The files hold 1 by 1 degree: 3600 rows and, by latitude, 3600 to 360 columns; the
// centre of their first cell is their north-west corner. Where a stream crosses
// files of different width, all take the finest one.
export async function get_dem(data, { buffer = 500, max_tiles = Infinity, smooth = 30, read = readCopernicus } = {}) {
  checkColumns(data, ["lon", "lat"], "get_dem");
  const lon0 = numCol(data.lon);
  const lat0 = numCol(data.lat);
  const ok = lon0.map((v, i) => !isNA(v) && !isNA(lat0[i]));
  const lon = lon0.filter((_, i) => ok[i]);
  const lat = lat0.filter((_, i) => ok[i]);
  const range = (v) => v.reduce(([a, b], x) => [Math.min(a, x), Math.max(b, x)], [Infinity, -Infinity]);
  const [latMin, latMax] = range(lat);
  const [lonMin, lonMax] = range(lon);
  const margin = buffer + 3 * smooth + 70; // 70 m: the two cells of the interpolation
  const dlat = margin / 110574;
  const dlon = margin / (111320 * Math.cos((Math.min(Math.max(Math.abs(latMin), Math.abs(latMax)) + dlat, 89) * Math.PI) / 180));
  const tiles = new Map();
  lon.forEach((x, i) => {
    for (const dy of [-1, 0, 1]) {
      for (const dx of [-1, 0, 1]) {
        const t = [Math.ceil(lat[i] + dy * dlat) - 1, Math.floor(x + dx * dlon)];
        tiles.set(t.join(), t);
      }
    }
  });
  if (tiles.size > max_tiles) throw new Error(`${tiles.size} tiles needed, more than 'max_tiles'.`);

  // the part of every file under the stream
  const parts = (await Promise.all([...tiles.values()].map(async ([south, west]) => {
    const near = lat.map((y, i) => y + dlat > south && y - dlat <= south + 1 && lon[i] + dlon >= west && lon[i] - dlon < west + 1);
    if (!near.includes(true)) return null;
    const [y0, y1] = range(lat.filter((_, i) => near[i]));
    const [x0, x1] = range(lon.filter((_, i) => near[i]));
    const rows = [Math.max(Math.floor((south + 1 - y1 - dlat) * 3600), 0), Math.min(Math.ceil((south + 1 - y0 + dlat) * 3600), 3599)];
    const cols = [Math.max(x0 - dlon - west, 0), Math.min(x1 + dlon - west, 1)];
    const part = await read(south, west, rows, cols);
    return part && { ...part, south, west, row0: rows[0], nrow: rows[1] - rows[0] + 1 };
  }))).filter(Boolean);
  const n = parts.length ? Math.max(...parts.map((p) => p.width)) : 3600;
  const r0 = Math.floor((90 - latMax - dlat) * 3600);
  const r1 = Math.ceil((90 - latMin + dlat) * 3600);
  const c0 = Math.floor((lonMin - dlon) * n);
  const c1 = Math.ceil((lonMax + dlon) * n);
  const nrow = r1 - r0 + 1;
  const ncol = c1 - c0 + 1;
  let dem = new Float64Array(nrow * ncol).fill(NaN);
  for (const p of parts) {
    const w = p.values.length / p.nrow;
    for (let c = Math.max(c0, p.west * n); c <= Math.min(c1, p.west * n + n - 1); c++) {
      const x = ((c - p.west * n) * p.width) / n - p.col0;
      if (x < 0 || x > w - 1) continue;
      const j = Math.floor(x);
      const k = Math.min(j + 1, w - 1);
      for (let i = 0; i < p.nrow; i++) {
        const r = (89 - p.south) * 3600 + p.row0 + i;
        if (r >= r0 && r <= r1) dem[(r - r0) * ncol + c - c0] = (1 - x + j) * p.values[i * w + j] + (x - j) * p.values[i * w + k];
      }
    }
  }
  if (smooth > 0) {
    const phi = (((Math.floor((latMax + latMin) * 2) + 0.5) / 4) * Math.PI) / 180; // of the quarter of a degree: the same for any stream there
    dem = gaussianDem(dem, nrow, ncol, smooth / ((111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi)) / 3600),
      smooth / ((111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi)) / n));
  }
  return makeRaster(dem, nrow, ncol, (c0 - 0.5) / n, 90 - (r0 - 0.5) / 3600, 1 / n, 1 / 3600, "EPSG:4326");
}

// Elevation at lon/lat from the standard grid, cells of 1 m in UTM with their edges on
// whole metres, refined from `dem` (EPSG:4326). Only the cells used are computed.
function extract1m(dem, lon, lat, extract) {
  const epsg = utmEpsg(lon, lat);
  const [px, py] = toMetric(lon, lat, epsg);
  const cell = (xs, ys) => extractBilinear(dem, ...toLonlat(xs, ys, epsg));
  if (extract === "simple") return cell(px.map((v) => Math.floor(v) + 0.5), py.map((v) => Math.floor(v) + 0.5));
  const x = px.map((v) => Math.floor(v - 0.5) + 0.5);
  const y = py.map((v) => Math.floor(v - 0.5) + 0.5);
  const x1 = x.map((v) => v + 1);
  const y1 = y.map((v) => v + 1);
  const [a, b, c, d] = [cell(x, y), cell(x1, y), cell(x, y1), cell(x1, y1)];
  return a.map((_, i) => {
    const f = px[i] - x[i];
    const g = py[i] - y[i];
    return ((1 - f) * a[i] + f * b[i]) * (1 - g) + ((1 - f) * c[i] + f * d[i]) * g;
  });
}

// Slope of the ground (rise over run) to the east and to the north, over two cells.
function slopeDem(dem, lon, lat) {
  const { xres: dx, yres: dy } = dem;
  const at = (ox, oy) => extractBilinear(dem, lon.map((v) => v + ox), lat.map((v) => v + oy));
  const [e, w, n, s] = [at(dx, 0), at(-dx, 0), at(0, dy), at(0, -dy)];
  return [e.map((v, i) => (v - w[i]) / (2 * dx * 111320 * Math.cos((lat[i] * Math.PI) / 180))),
    n.map((v, i) => (v - s[i]) / (2 * dy * 111132))];
}

// Elevation fitted along the track: the smoothest profile that agrees with the DEM
// within its error. That error is 0.3 m on the flat, and grows with the slope across the
// track, where a few metres aside (`posError`) is another elevation. Climbing straight
// up, the slope across is zero and the DEM is followed closely.
function fitTrack(lon, lat, ele, east, north, segment, posError) {
  const out = ele.slice();
  const kx = lat.map((v) => 111320 * Math.cos((v * Math.PI) / 180));
  const segments = new Map();
  segment.forEach((g, i) => {
    if (isNA(lon[i]) || isNA(lat[i])) return;
    if (segments.has(g)) segments.get(g).push(i);
    else segments.set(g, [i]);
  });
  for (const rows of segments.values()) {
    const n = rows.length;
    if (n < 4) continue;
    const s = [0];
    for (let i = 1; i < n; i++) {
      const [a, b] = [rows[i - 1], rows[i]];
      const dx = (lon[b] - lon[a]) * kx[b];
      const dy = (lat[b] - lat[a]) * 111132;
      s.push(s[i - 1] + Math.sqrt(dx * dx + dy * dy));
    }

    // the slope across the track, from its direction over the 15 m before and after
    // (apart, so that turning back does not cancel them)
    const across = [];
    let from = 0;
    let to = 0;
    for (let i = 0; i < n; i++) {
      while (from + 1 < n && s[from + 1] <= s[i] - 15) from++;
      while (to < n - 1 && s[to] < s[i] + 15) to++;
      const r = rows[i];
      let sum = 0;
      let chord = 0;
      for (const o of [rows[from], rows[to]]) {
        const dx = (lon[o] - lon[r]) * kx[r];
        const dy = (lat[o] - lat[r]) * 111132;
        sum += Math.abs(dx * north[r] - dy * east[r]);
        chord += Math.sqrt(dx * dx + dy * dy);
      }
      const v = chord < 1 ? Math.sqrt(east[r] ** 2 + north[r] ** 2) : sum / chord;
      across.push(Number.isNaN(v) ? 0 : v);
    }

    // readings closer than half a metre are one knot
    const first = [0];
    const knot = [];
    for (let i = 0; i < n; i++) {
      if (s[i] - s[first.at(-1)] >= 0.5) first.push(i);
      knot.push(first.length - 1);
    }
    const k = first.length;
    if (first.filter((i) => !Number.isNaN(ele[rows[i]])).length < 4) continue;
    const h = first.slice(1).map((i, j) => s[i] - s[first[j]]);
    const y = first.map((i) => (Number.isNaN(ele[rows[i]]) ? 0 : ele[rows[i]]));
    const w = first.map((i, j) => (Number.isNaN(ele[rows[i]]) ? 0
      : Math.min((h[Math.max(j - 1, 0)] + h[Math.min(j, k - 2)]) / 2, 30) / 10 / ((across[i] * posError) ** 2 + 0.3 ** 2)));
    const z = smoothProfile(y, w, h, 3000);
    rows.forEach((r, i) => { if (!Number.isNaN(ele[r])) out[r] = z[knot[i]]; });
  }
  return out;
}

// The profile that minimises sum(w * (z - y)^2) + lambda * (integral of the squared
// second derivative), at knots `h` metres apart: a system of five diagonals.
function smoothProfile(y, w, h, lambda) {
  const n = y.length;
  const a = Float64Array.from(w); // the diagonal, and the first and second ones above it
  const b = new Float64Array(n);
  const d = new Float64Array(n);
  for (let i = 1; i < n - 1; i++) {
    const p = 1 / h[i - 1];
    const q = 1 / h[i];
    const m = -(p + q);
    const l = (lambda * 2) / (h[i - 1] + h[i]);
    a[i - 1] += l * p * p;
    a[i] += l * m * m;
    a[i + 1] += l * q * q;
    b[i - 1] += l * p * m;
    b[i] += l * m * q;
    d[i - 1] += l * p * q;
  }
  const z = Float64Array.from(y, (v, i) => v * w[i]);
  for (let i = 0; i < n; i++) { // LDL' factors, in place
    if (i > 0) {
      a[i] -= b[i - 1] ** 2 * a[i - 1];
      z[i] -= b[i - 1] * z[i - 1];
      b[i] -= b[i - 1] * d[i - 1] * a[i - 1];
    }
    if (i > 1) {
      a[i] -= d[i - 2] ** 2 * a[i - 2];
      z[i] -= d[i - 2] * z[i - 2];
    }
    b[i] /= a[i];
    d[i] /= a[i];
  }
  for (let i = 0; i < n; i++) z[i] /= a[i];
  for (let i = n - 2; i >= 0; i--) z[i] -= b[i] * z[i + 1] + (i < n - 2 ? d[i] * z[i + 2] : 0);
  return z;
}

// Rows `rows` (from 0) and the fraction `cols` of the columns of a file, from the
// Microsoft Planetary Computer: { values, width, col0 }, or null for a file that
// does not exist (sea).
async function readCopernicus(south, west, rows, cols) {
  const lon = ((((west + 180) % 360) + 360) % 360) - 180;
  const name = `Copernicus_DSM_COG_10_${south < 0 ? "S" : "N"}${String(Math.abs(south)).padStart(2, "0")}_00_${lon < 0 ? "W" : "E"}${String(Math.abs(lon)).padStart(3, "0")}_00_DEM`;
  let error;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const image = await openCopernicus(name);
      if (!image) return null;
      const width = image.getWidth();
      const col0 = Math.min(Math.floor(cols[0] * width), width - 1);
      const col1 = Math.min(Math.ceil(cols[1] * width), width - 1);
      const [values] = await image.readRasters({ window: [col0, rows[0], col1 + 1, rows[1] + 1] });
      return { values, width, col0 };
    } catch (e) {
      files.delete(name);
      error = e;
    }
  }
  throw new Error(`Could not read the Copernicus DEM (${name}): ${error.message}`);
}

// The last files opened, which keep the blocks already read: nearby streams, or a
// route being drawn, do not download them again.
const files = new Map();
function openCopernicus(name) {
  const file = files.get(name) ?? (async () => {
    const url = `https://elevationeuwest.blob.core.windows.net/copernicus-dem/COP30_hh/${name}.tif?${await copernicusToken()}`;
    const { status } = await fetch(url, { method: "HEAD" });
    if (status === 404) return null;
    if (status !== 200) throw new Error(`status ${status}`);
    const { fromUrl } = await import("geotiff");
    return (await fromUrl(url, { cache: true })).getImage();
  })();
  files.delete(name);
  files.set(name, file);
  if (files.size > 4) files.delete(files.keys().next().value);
  return file;
}

// The anonymous pass of the Planetary Computer, good for some 45 minutes
let pass = null;
function copernicusToken() {
  if (!pass || Date.now() - pass.time > 30 * 60000) {
    const token = fetch("https://planetarycomputer.microsoft.com/api/sas/v1/token/cop-dem-glo-30").then(async (r) => {
      if (!r.ok) throw new Error(`token: status ${r.status}`);
      return (await r.json()).token;
    });
    token.catch(() => { pass = null; });
    pass = { time: Date.now(), token };
  }
  return pass.token;
}

// Replace ele with DEM values (or add them as ele_dem)
export async function ele_correction(data, { dem = null, extract = "bilinear", replace = true, pos_error = 10, read } = {}) {
  if (!["bilinear", "simple"].includes(extract)) throw new Error("'extract' must be 'bilinear' or 'simple'");
  checkColumns(data, ["lon", "lat"], "ele_correction");
  if (typeof dem === "string" || dem instanceof ArrayBuffer) dem = await read_raster(dem);
  const lon = numCol(data.lon);
  const lat = numCol(data.lat);
  let ele;
  if (dem === null) {
    // by squares of a quarter of a degree, each in its UTM zone: long streams, and
    // stray readings, need no larger grid
    ele = lon.map(() => NaN);
    const east = lon.map(() => NaN);
    const north = lon.map(() => NaN);
    const squares = new Map();
    lon.forEach((x, i) => {
      if (isNA(x) || isNA(lat[i])) return;
      const k = `${Math.floor(x * 4)} ${Math.floor(lat[i] * 4)}`;
      if (squares.has(k)) squares.get(k).push(i);
      else squares.set(k, [i]);
    });
    for (const at of squares.values()) {
      const s = { lon: at.map((i) => lon[i]), lat: at.map((i) => lat[i]) };
      const grid = await get_dem(s, { buffer: 0, read });
      const e = extract1m(grid, s.lon, s.lat, extract);
      const [sx, sy] = slopeDem(grid, s.lon, s.lat);
      at.forEach((i, k) => { ele[i] = e[k]; east[i] = sx[k]; north[i] = sy[k]; });
    }
    if (pos_error > 0) ele = fitTrack(lon, lat, ele, east, north, segmentId(asTable(data)), pos_error);
  } else ele = (extract === "bilinear" ? extractBilinear : extractSimple)(dem, ...project(lon, lat, "EPSG:4326", dem.crs));
  const nNA = ele.filter((v) => Number.isNaN(v)).length;
  if (nNA) console.warn(`${nNA} readings fall outside the DEM or in its empty cells and get NA elevation.`);
  const t = asTable(data);
  if (replace) t.ele = ele;
  else t.ele_dem = ele;
  return t;
}
