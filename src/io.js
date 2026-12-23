// Writing GPX, TCX and KML (port of R/write_stream.R). Reading is in readStream.js.
// writeStreamText works on text so it runs in the browser; writeStream adds
// file access in Node.

import { attrs, checkColumns, diffBySegment, numCol, segmentId, isNA, toMetric, uniqueInOrder, utmEpsg } from "./utils.js";

// C printf("%.*f"): round the exact binary value, ties to even
export function formatFixed(x, digits) {
  if (Number.isNaN(x)) return "NA";
  const neg = x < 0 || Object.is(x, -0);
  const exact = Math.abs(x).toFixed(100);
  const [ip, fp] = exact.split(".");
  const keep = fp.slice(0, digits);
  const rest = fp.slice(digits);
  let digitsStr = ip + keep;
  const firstRest = rest.charCodeAt(0) - 48;
  const tail = rest.slice(1).replace(/0+$/, "");
  const last = digitsStr.charCodeAt(digitsStr.length - 1) - 48;
  const roundUp = firstRest > 5 || (firstRest === 5 && (tail.length > 0 || last % 2 === 1));
  if (roundUp) {
    const arr = digitsStr.split("").map(Number);
    let i = arr.length - 1;
    while (i >= 0) {
      if (arr[i] === 9) { arr[i] = 0; i--; } else { arr[i]++; break; }
    }
    if (i < 0) arr.unshift(1);
    digitsStr = arr.join("");
  }
  const intPart = digitsStr.slice(0, digitsStr.length - digits) || "0";
  const out = digits > 0 ? `${intPart}.${digitsStr.slice(digitsStr.length - digits)}` : intPart;
  const isZero = /^[0.]+$/.test(out);
  return (neg && !(isZero && x === 0) ? "-" : "") + out;
}

// text that write_stream() writes; `format` is "gpx", "tcx" or "kml"
export function writeStreamText(data, { name = null, desc = null, format = "gpx" } = {}) {
  checkColumns(data, ["lon", "lat"], "write_stream");
  const lines = { gpx: gpxLines, tcx: tcxLines, kml: kmlLines }[format];
  if (!lines) throw new Error("write_stream() writes GPX, TCX and KML files.");
  return `${lines(data, name, desc).join("\n")}\n`;
}

// the format is the extension of `file` (Node only)
export async function writeStream(data, file, { name = null, desc = null } = {}) {
  const text = writeStreamText(data, { name, desc, format: file.replace(/^[\s\S]*\./, "").toLowerCase() });
  const fs = await import("node:fs");
  fs.writeFileSync(file, text, "utf8");
  return file;
}

// ---- Shared by the formats ---------------------------------------------------

// decimals of every sensor that is written
const SENSOR_DIGITS = { hr: 0, cad: 0, atemp: 1, power: 0 };

const xmlEscape = (x) => String(x).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// <tag>value</tag>, and nothing where the value is missing (null)
const element = (tag, value) => (value === null ? "" : `<${tag}>${value}</${tag}>`);

// a numeric column as text; null where missing or when the stream does not have it
function columnText(data, column, digits) {
  if (!(column in data)) return data.lon.map(() => null);
  return numCol(data[column]).map((v) => (Number.isNaN(v) ? null : formatFixed(v, digits)));
}

const sensorText = (data, column) => columnText(data, column, SENSOR_DIGITS[column]);

// ISO 8601 times in UTC, with milliseconds only when they are not zero
function timeText(data) {
  if (!("timestamp" in data)) return data.lon.map(() => null);
  return data.timestamp.map((d) => (isNA(d) ? null : d.toISOString().replace(".000Z", "Z")));
}

// the lines of every segment, between an opening and a closing one
function bySegment(seg, lines, open, close) {
  const parts = new Map(uniqueInOrder(seg).map((s) => [s, []]));
  lines.forEach((l, i) => parts.get(seg[i]).push(l));
  return [...parts.values()].flatMap((p) => [open, ...p, close]);
}

// ---- GPX ---------------------------------------------------------------------

function gpxLines(data, name, desc) {
  const lat = numCol(data.lat);
  const lon = numCol(data.lon);
  const ele = columnText(data, "ele", 2);
  const time = timeText(data);
  const [hr, cad, atemp, power] = ["hr", "cad", "atemp", "power"].map((c) => sensorText(data, c));
  let hasGarmin = false;
  const pts = lat.map((_, i) => {
    const garmin = element("gpxtpx:atemp", atemp[i]) + element("gpxtpx:hr", hr[i]) + element("gpxtpx:cad", cad[i]);
    if (garmin) hasGarmin = true;
    const extensions = element("power", power[i]) + element("gpxtpx:TrackPointExtension", garmin || null);
    return `      <trkpt lat="${formatFixed(lat[i], 8)}" lon="${formatFixed(lon[i], 8)}">${element("ele", ele[i])
    }${element("time", time[i])}${element("extensions", extensions || null)}</trkpt>`;
  });
  const garminNs = hasGarmin ? ' xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"' : "";
  const out = ['<?xml version="1.0" encoding="UTF-8"?>',
    `<gpx version="1.1" creator="metrictrails" xmlns="http://www.topografix.com/GPX/1/1"${garminNs}>`, "  <trk>"];
  if (name !== null) out.push(`    <name>${xmlEscape(name)}</name>`);
  if (desc !== null) out.push(`    <desc>${xmlEscape(desc)}</desc>`);
  return [...out, ...bySegment(segmentId(data), pts, "    <trkseg>", "    </trkseg>"), "  </trk>", "</gpx>"];
}

// ---- TCX ---------------------------------------------------------------------

function tcxLines(data, name, desc) {
  const time = timeText(data);
  if (time.includes(null)) throw new Error("TCX needs a time in every reading; write the stream as GPX or KML.");
  const lat = numCol(data.lat);
  const lon = numCol(data.lon);
  const seg = segmentId(data);
  const [x, y] = toMetric(lon, lat, utmEpsg(lon, lat));
  const dx = diffBySegment(x, seg);
  const dy = diffBySegment(y, seg);
  const metres = dx.reduce((sum, d, i) => sum + Math.sqrt(d * d + dy[i] * dy[i]), 0);
  const seconds = (data.timestamp[lat.length - 1] - data.timestamp[0]) / 1000;
  const ele = columnText(data, "ele", 2);
  const [hr, cad, power] = ["hr", "cad", "power"].map((c) => sensorText(data, c));
  const pts = lat.map((_, i) => {
    const watts = power[i] === null ? null : `<ns3:TPX>${element("ns3:Watts", power[i])}</ns3:TPX>`;
    return `          <Trackpoint><Time>${time[i]}</Time><Position><LatitudeDegrees>${formatFixed(lat[i], 8)
    }</LatitudeDegrees><LongitudeDegrees>${formatFixed(lon[i], 8)}</LongitudeDegrees></Position>${
      element("AltitudeMeters", ele[i])}${element("HeartRateBpm", hr[i] === null ? null : element("Value", hr[i]))}${
      element("Cadence", cad[i])}${element("Extensions", watts)}</Trackpoint>`;
  });
  const out = ['<?xml version="1.0" encoding="UTF-8"?>',
    '<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"'
      + ' xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2">',
    "  <Activities>", '    <Activity Sport="Other">', `      <Id>${time[0]}</Id>`,
    `      <Lap StartTime="${time[0]}">`,
    `        <TotalTimeSeconds>${formatFixed(seconds, 3)}</TotalTimeSeconds>`,
    `        <DistanceMeters>${formatFixed(metres, 2)}</DistanceMeters>`,
    "        <Calories>0</Calories>", "        <Intensity>Active</Intensity>",
    "        <TriggerMethod>Manual</TriggerMethod>",
    ...bySegment(seg, pts, "        <Track>", "        </Track>"), "      </Lap>"];
  const notes = [name, desc].filter((v) => v !== null);
  if (notes.length) out.push(`      <Notes>${xmlEscape(notes.join(". "))}</Notes>`);
  return [...out, "    </Activity>", "  </Activities>", "</TrainingCenterDatabase>"];
}

// ---- KML ---------------------------------------------------------------------

function kmlLines(data, name, desc) {
  const seg = segmentId(data);
  const time = timeText(data);
  const hasTime = time.some((t) => t !== null);
  const sensors = Object.keys(SENSOR_DIGITS).map((c) => [c, sensorText(data, c)])
    .filter(([, v]) => hasTime && v.some((x) => x !== null));
  const lat = numCol(data.lat);
  const lon = numCol(data.lon);
  const ele = columnText(data, "ele", 2);
  const xyz = (i, sep) => [formatFixed(lon[i], 8), formatFixed(lat[i], 8), ...(ele[i] === null ? [] : [ele[i]])].join(sep);

  const out = ['<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">', "  <Document>"];
  if (sensors.length) {
    out.push('    <Schema id="sensors">', ...sensors.map(([c]) => `      <gx:SimpleArrayField name="${c}" type="float"/>`), "    </Schema>");
  }
  out.push("    <Placemark>");
  if (name !== null) out.push(`      <name>${xmlEscape(name)}</name>`);
  if (desc !== null) out.push(`      <description>${xmlEscape(desc)}</description>`);
  out.push(hasTime ? "      <gx:MultiTrack>" : "      <MultiGeometry>");
  for (const s of uniqueInOrder(seg)) {
    const rows = [];
    seg.forEach((v, i) => { if (v === s) rows.push(i); });
    const add = (line) => { for (const i of rows) out.push(line(i)); };
    if (hasTime) {
      // an empty <when/> or <gx:value/> keeps the place of a missing value
      out.push("        <gx:Track>");
      add((i) => (time[i] === null ? "          <when/>" : `          <when>${time[i]}</when>`));
      add((i) => `          <gx:coord>${xyz(i, " ")}</gx:coord>`);
      if (sensors.length) {
        out.push('          <ExtendedData><SchemaData schemaUrl="#sensors">');
        for (const [c, v] of sensors) {
          out.push(`            <gx:SimpleArrayData name="${c}">`);
          add((i) => (v[i] === null ? "              <gx:value/>" : `              <gx:value>${v[i]}</gx:value>`));
          out.push("            </gx:SimpleArrayData>");
        }
        out.push("          </SchemaData></ExtendedData>");
      }
      out.push("        </gx:Track>");
    } else {
      out.push("        <LineString><coordinates>");
      add((i) => `          ${xyz(i, ",")}`);
      out.push("        </coordinates></LineString>");
    }
  }
  return [...out, hasTime ? "      </gx:MultiTrack>" : "      </MultiGeometry>", "    </Placemark>", "  </Document>", "</kml>"];
}

export { attrs };
