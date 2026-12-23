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
