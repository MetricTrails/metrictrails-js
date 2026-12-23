// Writing GPX (port of R/write_stream.R). Reading is in readStream.js.
// writeStreamText works on text so it runs in the browser; writeStream adds
// file access in Node.

import { attrs, checkColumns, numCol, segmentId, isNA } from "./utils.js";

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

function formatTime(d) {
  const p = (v, n = 2) => String(v).padStart(n, "0");
  const t = new Date(Math.floor(d.getTime() / 1000) * 1000);
  return `${p(t.getUTCFullYear(), 4)}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}T${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:${p(t.getUTCSeconds())}Z`;
}

// GPX text that write_stream() writes
export function writeStreamText(data, { name = null } = {}) {
  checkColumns(data, ["lon", "lat"], "write_stream");
  const seg = segmentId(data);
  const lat = numCol(data.lat);
  const lon = numCol(data.lon);
  const hasEle = "ele" in data;
  const hasTime = "timestamp" in data;
  const ele = hasEle ? numCol(data.ele) : null;
  const pts = lat.map((_, i) => {
    let p = `<trkpt lat="${formatFixed(lat[i], 8)}" lon="${formatFixed(lon[i], 8)}">`;
    if (hasEle && !Number.isNaN(ele[i])) p += `<ele>${formatFixed(ele[i], 2)}</ele>`;
    if (hasTime && !isNA(data.timestamp[i])) p += `<time>${formatTime(data.timestamp[i])}</time>`;
    return `      ${p}</trkpt>`;
  });
  const out = ['<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="metrictrails" xmlns="http://www.topografix.com/GPX/1/1">', "  <trk>"];
  if (name !== null) out.push(`    <name>${name}</name>`);
  for (const s of [...new Set(seg)]) {
    out.push("    <trkseg>");
    pts.forEach((p, i) => { if (seg[i] === s) out.push(p); });
    out.push("    </trkseg>");
  }
  out.push("  </trk>", "</gpx>");
  return `${out.join("\n")}\n`;
}

export async function writeStream(data, file, { name = null } = {}) {
  const fs = await import("node:fs");
  fs.writeFileSync(file, writeStreamText(data, { name }), "utf8");
  return file;
}

export { attrs };
