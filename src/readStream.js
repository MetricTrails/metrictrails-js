// Reading streams (port of R/read_stream.R): GPX, TCX, KML, KMZ and FIT.
// This module has no imports, so a page can load it alone:
//   const { readStreamBytes } = await import(".../src/readStream.js");
//   const stream = await readStreamBytes(await file.arrayBuffer(), { name: file.name });
// The R package reads GPX with GDAL; this port parses the text directly and
// returns what the GDAL GPX driver returns for track and route points. Point
// extensions use the same regular expressions as the R code.

// ---- Entry points --------------------------------------------------------------

function checkType(type) {
  if (!["auto", "track", "route"].includes(type)) throw new Error("'type' must be one of 'auto', 'track', 'route'");
}

// read_stream() on the content of a file (ArrayBuffer or Uint8Array); the
// format is taken from the extension of `name`. Works in the browser and in Node.
export async function readStreamBytes(content, { type = "auto", name = "input" } = {}) {
  checkType(type);
  const bytes = content instanceof Uint8Array ? content : new Uint8Array(content);
  const text = () => new TextDecoder().decode(bytes);
  switch (name.replace(/^[\s\S]*\./, "").toLowerCase()) {
    case "gpx": return readStreamText(text(), { type, name });
    case "tcx": return finishStream(tcxPoints(stripComments(text())), type, name);
    case "kml": return finishStream(kmlPoints(stripComments(text())), type, name);
    case "kmz": return finishStream(kmlPoints(stripComments(await kmzText(bytes, name))), type, name);
    case "fit": return finishStream(fitPoints(bytes, name), type, name);
    default: throw new Error("read_stream() reads GPX, TCX, KML, KMZ and FIT files.");
  }
}

// read a file (Node only)
export async function readStream(file, { type = "auto" } = {}) {
  const fs = await import("node:fs");
  const path = await import("node:path");
  if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
  return readStreamBytes(fs.readFileSync(file), { type, name: path.basename(file) });
}

// ---- GPX ---------------------------------------------------------------------

const ATTR = /([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
const RESERVED = new Set(["lon", "lat", "ele", "timestamp", "time", "segment", "lng", "longitude",
  "latitude", "elevation", "altitude", "alt", "datetime"]);

const local = (tag) => tag.split(":").pop();

function parseAttrs(startTag) {
  const out = {};
  for (const m of startTag.matchAll(ATTR)) out[local(m[1])] = m[3] !== undefined ? m[3] : m[4];
  return out;
}

function childText(block, name) {
  const re = new RegExp(`<(?:[A-Za-z0-9_]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_]+:)?${name}\\s*>`);
  const m = re.exec(block);
  return m ? m[1].trim() : null;
}

function num(s) {
  if (s === null || s === undefined) return NaN;
  const t = String(s).trim();
  if (t === "") return NaN;
  const x = Number(t);
  return Number.isNaN(x) ? NaN : x;
}

// ISO 8601 date-time to seconds since the epoch (UTC); null if invalid
export function parseIsoTime(text) {
  if (text === null || text === undefined || text === "") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/.exec(text.trim());
  if (!m) return null;
  let secs = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000 + (m[7] ? Number(m[7]) : 0);
  const tz = m[8];
  if (tz && tz !== "Z") {
    const sign = tz[0] === "+" ? 1 : -1;
    const d = tz.slice(1).replace(":", "");
    secs -= sign * (Number(d.slice(0, 2)) * 3600 + Number(d.slice(2)) * 60);
  }
  return secs;
}

function points(text, container, segTag, pointTag) {
  const rows = [];
  const contRe = new RegExp(`<(?:[A-Za-z0-9_]+:)?${container}[\\s>][\\s\\S]*?</(?:[A-Za-z0-9_]+:)?${container}\\s*>`, "g");
  const ptRe = new RegExp(`<(?:[A-Za-z0-9_]+:)?${pointTag}(\\s[^>]*?)?(/>|>([\\s\\S]*?)</(?:[A-Za-z0-9_]+:)?${pointTag}\\s*>)`, "g");
  let fid = 0;
  for (const cm of text.matchAll(contRe)) {
    const block = cm[0];
    let groups;
    if (segTag === null) groups = [block];
    else {
      const segRe = new RegExp(`<(?:[A-Za-z0-9_]+:)?${segTag}[\\s>][\\s\\S]*?</(?:[A-Za-z0-9_]+:)?${segTag}\\s*>`, "g");
      groups = [...block.matchAll(segRe)].map((m) => m[0]);
    }
    groups.forEach((g, sid) => {
      for (const pm of g.matchAll(ptRe)) {
        const a = parseAttrs(pm[1] || "");
        const core = (pm[3] || "").replace(/<extensions>[\s\S]*?<\/extensions>/g, "");
        rows.push({ lon: num(a.lon), lat: num(a.lat), ele: num(childText(core, "ele")),
          time: parseIsoTime(childText(core, "time")), key: `${fid} ${sid}` });
      }
    });
    fid++;
  }
  return rows;
}

// read_stream() on the text of a GPX file
export function readStreamText(raw, { type = "auto", name = "input" } = {}) {
  checkType(type);
  const text = raw.split(/\r\n|\r|\n/).join("\n");
  const clean = text.replace(/<!--[\s\S]*?-->/g, "");
  const track = points(clean, "trk", "trkseg", "trkpt");
  const route = points(clean, "rte", null, "rtept");
  const layer = type === "auto" ? (track.length > 0 ? "track" : "route") : type;
  const rows = layer === "track" ? track : route;
  if (rows.length === 0) throw new Error(`No ${layer} points found in ${name} (waypoint-only files are not streams).`);

  const stream = { lon: rows.map((r) => r.lon), lat: rows.map((r) => r.lat) };
  if (rows.some((r) => !Number.isNaN(r.ele))) stream.ele = rows.map((r) => r.ele);
  if (rows.some((r) => r.time !== null)) stream.timestamp = rows.map((r) => (r.time === null ? null : new Date(Math.round(r.time * 1000))));
  const keys = new Map();
  stream.segment = rows.map((r) => {
    if (!keys.has(r.key)) keys.set(r.key, keys.size + 1);
    return keys.get(r.key);
  });

  if (text.includes("<extensions>")) {
    const tag = layer === "track" ? "trkpt" : "rtept";
    const blocks = [...text.matchAll(new RegExp(`<${tag}[ >][\\s\\S]*?(?:</${tag}>|/>)`, "g"))].map((m) => m[0]);
    if (blocks.length === rows.length) {
      const ext = blocks.map((b) => (b.includes("<extensions>") ? b.replace(/^[\s\S]*?<extensions>([\s\S]*)<\/extensions>[\s\S]*$/, "$1") : ""));
      const leafRe = /<([A-Za-z0-9_]+:)?[A-Za-z0-9_]+>[^<]*<\//g;
      const leafNames = [];
      for (const e of ext) {
        for (const m of e.matchAll(leafRe)) {
          const leaf = m[0].replace(/^<([A-Za-z0-9_]+:)?([A-Za-z0-9_]+)>[\s\S]*$/, "$2");
          if (!leafNames.includes(leaf)) leafNames.push(leaf);
        }
      }
      for (const leaf of leafNames) {
        const re = new RegExp(`<([A-Za-z0-9_]+:)?${leaf}>([^<]*)</`);
        const value = ext.map((e) => {
          const m = re.exec(e);
          return m ? num(m[2]) : NaN;
        });
        let col = leaf;
        if (RESERVED.has(col.toLowerCase()) || col in stream) col = `ext_${leaf}`;
        if (value.some((v) => !Number.isNaN(v)) && !(col in stream)) stream[col] = value;
      }
    } else {
      console.warn("Point extensions could not be aligned with the points and were skipped.");
    }
  }
  return stream;
}

// ---- Shared by the other formats ---------------------------------------------

// Every reader returns an array of points with `layer` ("track" or "route"),
// `key` (one value per segment) and these values; NaN is missing.
const SENSORS = ["hr", "cad", "atemp", "power", "speed", "distance"];

// from the points of a file to the stream of read_stream()
function finishStream(all, type, name) {
  let points = all.filter((p) => !Number.isNaN(p.lon) && !Number.isNaN(p.lat));
  const layer = type !== "auto" ? type : points.some((p) => p.layer === "track") ? "track" : "route";
  points = points.filter((p) => p.layer === layer);
  if (points.length === 0) throw new Error(`No ${layer} points found in ${name} (waypoint-only files are not streams).`);
  const has = (c) => points.some((p) => !Number.isNaN(p[c] ?? NaN));
  const col = (c) => points.map((p) => p[c] ?? NaN);
  const stream = { lon: col("lon"), lat: col("lat") };
  if (has("ele")) stream.ele = col("ele");
  if (has("timestamp")) stream.timestamp = col("timestamp").map((s) => (Number.isNaN(s) ? null : new Date(Math.round(s * 1000))));
  const keys = new Map();
  stream.segment = points.map((p) => {
    if (!keys.has(p.key)) keys.set(p.key, keys.size + 1);
    return keys.get(p.key);
  });
  for (const c of SENSORS) if (has(c)) stream[c] = col(c);
  return stream;
}

const stripComments = (text) => text.replace(/<!--[\s\S]*?-->/g, "");

const isoSeconds = (text) => parseIsoTime(text) ?? NaN;

// opening tags with the given names: name, start and end (exclusive) of each one
function xmlTags(text, names) {
  const re = new RegExp(`<(?:[A-Za-z0-9_]+:)?(${names.join("|")})(?=[\\s/>])[^>]*>`, "g");
  return [...text.matchAll(re)].map((m) => ({ name: m[1], start: m.index, end: m.index + m[0].length }));
}

// text of the first <name> of a block; null when it is not there
const VALUE_RE = {};
function xmlValue(block, name) {
  const re = VALUE_RE[name] ||= new RegExp(`<(?:[A-Za-z0-9_]+:)?${name}(?:\\s[^>]*)?>\\s*([^<]*)</`);
  const m = re.exec(block);
  return m ? m[1] : null;
}

// ---- TCX ---------------------------------------------------------------------

function tcxPoints(text) {
  const tags = xmlTags(text, ["Activity", "Course", "Lap", "Track", "Trackpoint"]);
  // a Track starts a segment, unless it is the first one of a lap that follows
  // another lap: laps are marks on a continuous recording, not gaps
  let layer = null;
  let key = 0;
  let newPart = false;
  let newLap = false;
  const points = [];
  tags.forEach((tag, i) => {
    if (tag.name === "Activity" || tag.name === "Course") {
      layer = tag.name === "Activity" ? "track" : "route";
      newPart = true;
      newLap = false;
    } else if (tag.name === "Lap") newLap = true;
    else if (tag.name === "Track") {
      if (newPart || !newLap) key++;
      newPart = false;
      newLap = false;
    } else if (layer !== null) {
      const block = text.slice(tag.start, i + 1 < tags.length ? tags[i + 1].start : text.length)
        .replace(/<\/(?:[A-Za-z0-9_]+:)?Trackpoint\s*>[\s\S]*$/, "");
      const heart = block.search(/<(?:[A-Za-z0-9_]+:)?HeartRateBpm/);
      const cadence = num(xmlValue(block, "Cadence"));
      points.push({
        layer, key,
        lon: num(xmlValue(block, "LongitudeDegrees")),
        lat: num(xmlValue(block, "LatitudeDegrees")),
        ele: num(xmlValue(block, "AltitudeMeters")),
        timestamp: isoSeconds(xmlValue(block, "Time")),
        hr: heart < 0 ? NaN : num(xmlValue(block.slice(heart), "Value")),
        cad: Number.isNaN(cadence) ? num(xmlValue(block, "RunCadence")) : cadence,
        power: num(xmlValue(block, "Watts")),
        speed: num(xmlValue(block, "Speed")),
        distance: num(xmlValue(block, "DistanceMeters")),
      });
    }
  });
  return points;
}

// ---- KML and KMZ -------------------------------------------------------------

// the first KML document of a zip file
async function kmzText(bytes, name) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end >= 0) {
    let at = view.getUint32(end + 16, true);
    for (let k = view.getUint16(end + 10, true); k > 0; k--) {
      const nameLength = view.getUint16(at + 28, true);
      const entry = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
      if (/\.kml$/i.test(entry)) {
        const local = view.getUint32(at + 42, true);
        const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        const data = bytes.subarray(from, from + view.getUint32(at + 20, true));
        if (view.getUint16(at + 10, true) === 0) return new TextDecoder().decode(data);
        return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
      }
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
  }
  throw new Error(`No KML document found in ${name}.`);
}

// the values of one SimpleArrayData of a track; NaN when it is not there or
// does not have one value per reading
function kmlArray(block, name, n) {
  const array = new RegExp(`<(?:[A-Za-z0-9_]+:)?SimpleArrayData[^>]*\\sname="${name}"[^>]*>([\\s\\S]*?)(?:</(?:[A-Za-z0-9_]+:)?SimpleArrayData|$)`).exec(block);
  const value = array ? array[1].match(/<(?:[A-Za-z0-9_]+:)?value(?:\s*\/>|>[^<]*)/g) || [] : [];
  return value.length === n ? value.map((v) => num(v.replace(/^[^>]*>/, ""))) : new Array(n).fill(NaN);
}

function kmlPoints(raw) {
  const text = raw.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");
  const tags = xmlTags(text, ["Track", "when", "coord", "LineString", "LinearRing", "Point", "coordinates"]);
  // text of every tag, up to the next one
  const value = (i) => text.slice(tags[i].end, i + 1 < tags.length ? tags[i + 1].start : text.length)
    .replace(/<[\s\S]*$/, "").trim();
  const shapes = [];
  tags.forEach((tag, i) => {
    if (["Track", "LineString", "LinearRing", "Point"].includes(tag.name)) shapes.push({ name: tag.name, start: tag.start, when: [], coord: [], coordinates: [] });
    else if (shapes.length) shapes[shapes.length - 1][tag.name].push(value(i));
  });
  const points = [];
  shapes.forEach((shape, key) => {
    let xyz;
    let time = null;
    let sensors = [];
    if (shape.name === "Track") {
      xyz = shape.coord.map((v) => v.split(/\s+/));
      const block = text.slice(shape.start, shapes[key + 1]?.start);
      sensors = SENSORS.map((c) => [c, kmlArray(block, c, xyz.length)]);
      if (shape.when.length === xyz.length) time = shape.when.map(isoSeconds);
    } else if (shape.name === "LineString") {
      xyz = shape.coordinates.flatMap((v) => v.split(/\s+/)).filter((v) => v !== "").map((v) => v.split(","));
    } else return;
    xyz.forEach((v, i) => points.push({ layer: shape.name === "Track" ? "track" : "route", key,
      lon: num(v[0]), lat: num(v[1]), ele: num(v[2]), timestamp: time ? time[i] : NaN,
      ...Object.fromEntries(sensors.map(([c, v]) => [c, v[i]])) }));
  });
  return points;
}

// ---- FIT ---------------------------------------------------------------------

// size, sign and invalid value of the FIT base types that hold one number
const FIT_TYPES = new Map([[0, [1, false, 255]], [1, [1, true, 127]], [2, [1, false, 255]], [3, [2, true, 32767]],
  [4, [2, false, 65535]], [5, [4, true, 2147483647]], [6, [4, false, 4294967295]], [10, [1, false, 0]],
  [11, [2, false, 0]], [12, [4, false, 0]]]);

const FIT_EPOCH = 631065600; // 1989-12-31T00:00:00Z

// number of `size` bytes at the position `at`
function fitNumber(bytes, at, size, bigEndian) {
  let value = 0;
  for (let k = 0; k < size; k++) value += bytes[at + k] * 256 ** (bigEndian ? size - 1 - k : k);
  return value;
}

// one field of the message at `at`; NaN when it is absent or invalid
function fitField(bytes, at, definition, field) {
  const f = definition.fields.get(field);
  if (!f) return NaN;
  const type = FIT_TYPES.get(f.type & 31);
  if (!type || type[0] !== f.size) return NaN;
  const [size, signed, invalid] = type;
  let value = fitNumber(bytes, at + f.offset, size, definition.bigEndian);
  if (signed && value >= 2 ** (8 * size - 1)) value -= 2 ** (8 * size);
  return value === invalid ? NaN : value;
}

function fitPoints(bytes, name) {
  const isHeader = (at) => at + 12 <= bytes.length && bytes[at] >= 12 && bytes[at + 8] === 46 && bytes[at + 9] === 70
    && bytes[at + 10] === 73 && bytes[at + 11] === 84; // ".FIT"
  if (!isHeader(0)) throw new Error(`${name} is not a valid FIT file.`);
  const points = [];
  let damaged = false;
  let start = 0;
  let key = 0;
  while (isHeader(start)) {
    key++;
    const first = start + bytes[start];
    const end = first + fitNumber(bytes, start + 4, 4, false);
    const messages = fitMessages(bytes, first, Math.min(end, bytes.length));
    damaged ||= messages.damaged || end > bytes.length;
    const layer = messages.course ? "route" : "track";
    for (const { at, definition, time } of messages.records) {
      const value = (field, scale = 1, offset = 0) => fitField(bytes, at, definition, field) / scale - offset;
      const either = (a, b) => (Number.isNaN(a) ? b : a);
      let seconds = either(time, value(253));
      if (seconds < 268435456) seconds = NaN; // seconds since power-up, not a date
      points.push({
        layer, key,
        lon: value(1) * 180 / 2147483648, lat: value(0) * 180 / 2147483648,
        ele: either(value(78, 5, 500), value(2, 5, 500)), timestamp: seconds + FIT_EPOCH,
        hr: value(3), cad: value(4), atemp: value(13), power: value(7),
        speed: either(value(73, 1000), value(6, 1000)), distance: value(5, 100),
      });
    }
    start = end + 2; // two bytes of checksum
  }
  if (damaged) console.warn(`${name} is damaged or truncated; the readings before that point are kept.`);
  return points;
}

// Walks the messages of a FIT file: the position and definition of every record
// message, and its time when the header carries a compressed one.
function fitMessages(bytes, first, end) {
  const current = new Array(16).fill(null); // definition in use by local message type
  const records = [];
  let course = false;
  let clock = NaN; // last timestamp, base of the compressed ones
  let i = first;
  while (i < end) {
    const header = bytes[i];
    const compressed = header >= 128;
    if (!compressed && (header & 64) > 0) {
      // definition message
      if (i + 5 >= end) return { records, course, damaged: true };
      const bigEndian = bytes[i + 2] === 1;
      const nFields = bytes[i + 5];
      let next = i + 6 + 3 * nFields;
      let nDeveloper = 0;
      if ((header & 32) > 0) {
        if (next >= end) return { records, course, damaged: true };
        nDeveloper = bytes[next];
        next += 1 + 3 * nDeveloper;
      }
      if (next > end) return { records, course, damaged: true };
      const fields = new Map();
      let length = 0;
      for (let k = 0; k < nFields; k++) {
        const w = i + 6 + 3 * k;
        if (!fields.has(bytes[w])) fields.set(bytes[w], { size: bytes[w + 1], type: bytes[w + 2], offset: length });
        length += bytes[w + 1];
      }
      for (let k = 0; k < nDeveloper; k++) length += bytes[i + 7 + 3 * nFields + 3 * k + 1];
      current[header & 15] = { global: fitNumber(bytes, i + 3, 2, bigEndian), bigEndian, fields, length };
      i = next;
      continue;
    }
    const definition = current[compressed ? (header & 96) / 32 : header & 15];
    const at = i + 1;
    if (!definition || at + definition.length > end) return { records, course, damaged: true };
    let time = NaN;
    if (compressed) {
      if (!Number.isNaN(clock)) {
        clock += ((header & 31) - (clock % 32) + 32) % 32;
        time = clock;
      }
    } else if (definition.fields.has(253)) {
      const value = fitField(bytes, at, definition, 253);
      if (!Number.isNaN(value)) clock = value;
    }
    if (definition.global === 0) course ||= fitField(bytes, at, definition, 0) === 6;
    if (definition.global === 20) records.push({ at, definition, time });
    i = at + definition.length;
  }
  return { records, course, damaged: false };
}
