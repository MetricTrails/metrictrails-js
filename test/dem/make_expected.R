# Expected values for the Copernicus DEM reader of the ports, made with the R
# package on a made-up terrain. Run from the root of this repository:
#   Rscript test/dem/make_expected.R <path to the R package>
# The Python port keeps a copy of expected.json in tests/dem/.

pkgload::load_all(commandArgs(TRUE)[1], quiet = TRUE)

# Hills, a deterministic noise, an empty block of cells and a file that does not exist
fake = function(south, west, rows, cols) {
  if (south == -34 && west == -73) return(NULL)
  width = if (south >= 50 || south < -50) 2400 else 3600
  col0 = min(floor(cols[1] * width), width - 1)
  col1 = min(ceiling(cols[2] * width), width - 1)
  i = rows[1]:rows[2]
  j = col0:col1
  lat = south + 1 - i / 3600
  lon = west + j / width
  v = outer(sin(lat * 300), cos(lon * 250)) * 200 + 500 + outer(i, j, function(i, j) (i * 7919 + j * 104729) %% 17) / 4
  if (south == -34) v[i >= 1000 & i < 1010, ] = NA
  list(values = v, width = width, col0 = col0)
}
line = function(lon, lat) data.frame(lon = seq(lon[1], lon[2], length.out = 40), lat = seq(lat[1], lat[2], length.out = 40))
streams = list(
  santiago = line(c(-70.58, -70.55), c(-33.36, -33.34)),
  wider_files = line(c(13.98, 14.03), c(49.98, 50.02)), # from 3600 to 2400 columns
  origin = line(c(-0.01, 0.01), c(0.01, -0.01)),
  gap = line(c(-70.5, -70.49), c(-33.27, -33.285)),
  sea = line(c(-72.01, -71.99), c(-33.5, -33.51))
)
out = lapply(streams, function(s) {
  ele = lapply(c(raw = 0, smooth = 30), function(w) {
    suppressWarnings(ele_correction(s, dem = copernicus_dem(s, buffer = 100, smooth = w, read = fake)))$ele
  })
  c(as.list(s), ele)
})
# without a DEM: read by squares, for streams of any extent
far = rbind(streams$santiago, streams$wider_files, streams$gap, streams$origin, data.frame(lon = c(150.1, -70.75, NA), lat = c(-33.9, -33.25, 1)))
assignInNamespace("read_copernicus", fake, "metrictrails")
far$segment = rep(seq_len(5), c(40, 40, 40, 40, 3))
out$far = c(as.list(far), fitted = list(suppressWarnings(ele_correction(far))$ele),
            direct = list(suppressWarnings(ele_correction(far, pos_error = 0))$ele),
            nearest = list(suppressWarnings(ele_correction(far, extract = "simple", pos_error = 0))$ele))
writeLines(jsonlite::toJSON(out, digits = NA, na = "null", pretty = FALSE), "test/dem/expected.json")
