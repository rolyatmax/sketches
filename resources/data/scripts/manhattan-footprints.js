// Extracts building footprints (the base faces) from manhattan-faces.json(.gz)
// into a compact binary.
//
// usage: node --max-old-space-size=8192 resources/data/scripts/manhattan-footprints.js \
//          resources/data/nyc-buildings/manhattan-faces.json.gz \
//          resources/data/nyc-buildings/manhattan-footprints.bin
//
// Output (little-endian Float32Array):
//   [MAGIC, VERSION, ox, oy, polygonCount]
//   then per polygon: [bin, height, vertexCount, x0, y0, x1, y1, ...]
// height is the building's height above its base (feet). Coordinates are
// NY State Plane (Long Island) feet, relative to (ox, oy). Polygons are open
// rings (the first vertex isn't repeated at the end).

const fs = require('fs')
const zlib = require('zlib')

const [input, output] = process.argv.slice(2)
if (!input || !output) {
  console.error('usage: node manhattan-footprints.js <manhattan-faces.json[.gz]> <out.bin>')
  process.exit(1)
}

const MAGIC = 7244
const VERSION = 1
const BASE_TOLERANCE = 0.5 // a face is a base face if all its vertices are this close to the building's base (ft)
const MIN_AREA = 2 // ignore faces smaller than this in plan (sq ft)

let raw = fs.readFileSync(input)
if (input.endsWith('.gz')) raw = zlib.gunzipSync(raw)
const buildings = JSON.parse(raw.toString())

let ox = Infinity
let oy = Infinity
for (const b of buildings) {
  ox = Math.min(ox, b.bbox[0])
  oy = Math.min(oy, b.bbox[1])
}
ox = Math.floor(ox / 1000) * 1000
oy = Math.floor(oy / 1000) * 1000

const out = [MAGIC, VERSION, ox, oy, 0]
let polygons = 0

for (const b of buildings) {
  const base = b.bbox[2]
  const height = b.bbox[5] - b.bbox[2]
  for (const f of b.faces) {
    let n = f.length / 3
    // drop a repeated closing vertex
    if (n > 1 && f[0] === f[(n - 1) * 3] && f[1] === f[(n - 1) * 3 + 1]) n -= 1
    if (n < 3) continue

    let area = 0
    let flat = true
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      area += f[i * 3] * f[j * 3 + 1] - f[j * 3] * f[i * 3 + 1]
      if (Math.abs(f[i * 3 + 2] - base) > BASE_TOLERANCE) flat = false
    }
    if (!flat || Math.abs(area) / 2 < MIN_AREA) continue

    out.push(b.bin, height, n)
    for (let i = 0; i < n; i++) {
      out.push(f[i * 3] - ox, f[i * 3 + 1] - oy)
    }
    polygons++
  }
}
out[4] = polygons

const arr = new Float32Array(out)
fs.writeFileSync(output, Buffer.from(arr.buffer))
console.log(`${buildings.length} buildings -> ${polygons} footprint polygons, origin (${ox}, ${oy}), ${(arr.byteLength / 1e6).toFixed(1)} MB`)
