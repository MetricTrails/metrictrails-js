# metrictrails (JavaScript)

JavaScript port of the R package [metrictrails](https://github.com/raimun2/metrictrails) (CRAN), from the [Metric Trails](https://metrictrails.com) lab: tools to read, clean and standardise GNSS streams recorded by sports watches, with a focus on trail and mountain running. It runs in Node and in the browser (everything works on GPX text; file access is optional).

The R package is the source of truth. This port follows its CRAN releases (`R_VERSION`) and is tested against R on every function: the parity workflow runs the CRAN release on golden cases and requires this port to reproduce them (57 cases; differences are at floating-point level, see below).

```js
import * as mt from "metrictrails";

let stream = mt.uniform_stream(mt.read_stream_text(gpxText));
stream = mt.sanitize_stream(stream, { method: "kalman" });
stream = mt.resample_stream(stream);
mt.attrs(stream).res;           // resolution used, as attr(x, "res") in R
mt.summarise_stream(stream);
```

Function and argument names are those of the R package; optional arguments go in a final options object. A stream is a plain object of equal-length column arrays (numbers with `NaN` for NA, `Date` for `timestamp`); what R stores with `attr()` is under the non-enumerable `attrs` property. Row numbers returned by `detect_stream()` and `match_stream()` are 1-based, as in R.

## Differences with R

* Results match R within 1e-6 (coordinates, distances, speeds) and usually within 1e-12. Timestamps have millisecond resolution (`Date`).
* `resample_dem(method = "bilinear")`: terra computes in 32-bit floats; differences up to 0.1 mm.
* `read_stream_bytes(content, { name })` reads the content of a GPX, TCX, KML, KMZ or FIT file (the format is the extension of `name`) and returns a promise. A page that only loads files can import `src/readStream.js` alone: it has no dependencies.
* `read_stream_text()` parses GPX directly instead of going through GDAL; it has been checked on the package's example files only.
* `ele_correction()` without a DEM gives R's elevations, from cells of 1 m in UTM. `get_dem()` differs by design: R returns that grid; here, where it may not fit in memory, the DEM comes smoothed on its own grid (EPSG:4326).
* Projections use proj4js, which agrees with PROJ to about 1e-10 m in UTM.

## Rules for this port

This code is a translation of the R package, not a reimplementation.

- Translate the R code line by line. Same function names, same argument names
  and defaults, same column names and column order in the outputs, same error
  and warning messages. Do not "improve" methods here: improvements go to R first.
- Reproduce R's numerics, not the closest library function. R's quantile type 7,
  approx() tie rules, findInterval(), stats::filter(), loess(surface = "direct"),
  optimize() and optim("Nelder-Mead") are reimplemented in the stats module for
  that reason; reuse them.
- sf::st_nearest_feature breaks exact ties through the GEOS STRtree. The strtree
  module reproduces GEOS 3.12 packing (libstdc++ std::sort, node capacity 10) and
  its priority queue. Use it for every 2D nearest point or nearest segment search.
- A change is done when the parity workflow passes: every golden case made by
  parity/make_golden.R (R repo) from the CRAN release matches this port. When R
  adds a function or an argument, also add golden cases to make_golden.R in the
  R repo.
- `main` follows CRAN releases only. R_VERSION holds the R version this port
  reproduces; the port's own version is the same number.
- `dev` may carry a function already in the R `dev` branch, before its CRAN
  release (decision of 23 Dec 2026, for the multi-format reader). It is merged
  into `main` when R reaches CRAN. CHANGELOG.md says what it carries.
- Australian English in documentation and comments.

Test: node test/parity.mjs golden

Readers and writers (no golden cases needed): node test/readers.mjs, node test/write.mjs
