# Changelog

## Development version

* From R metrictrails 1.0.0.9000 (`dev`, commit e839683), not yet on CRAN: `read_stream()` also reads TCX, KML, KMZ and FIT. New `read_stream_bytes()`, for the content of a file. Checked against R on every format (`test/readers.mjs`).
* `get_dem()`: a void of a terrain tile that the file does not declare (-32768) is missing, and no longer mixes with its neighbours as a spike.
* `summarise_stream()` gains `sinuosity_local` (arguments `window` and `closed_tol`), and `sinuosity` is missing for closed paths. With this, the port has everything in the R `dev` branch.

## 1.0.0

* First port, from R metrictrails 1.0.0 (CRAN, commit ac1c9ee). Parity with R on 57 golden cases.
