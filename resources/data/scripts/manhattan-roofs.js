// Extracts the roof surfaces from manhattan-faces.json(.gz) into a compact binary
// for sketches that need building height at a point (top-down height function).
//
// usage: node --max-old-space-size=8192 resources/data/scripts/manhattan-roofs.js \
//          resources/data/nyc-buildings/manhattan-faces.json.gz \
//          resources/data/nyc-buildings/manhattan-roofs.bin
//
// Every non-vertical face above a building's base is kept as a "roof part": a plan
// polygon plus a plane giving its height (in feet above that building's base):
//   height(x, y) = a * (x - ox) + b * (y - oy) + c
// The building's height at a point is the max over the roof parts covering it.
//
// Output (little-endian Float32Array):
//   [MAGIC, VERSION, ox, oy, partCount]
//   then per part: [bin, vertexCount, a, b, c, x0, y0, x1, y1, ...]
// Coordinates are NY State Plane (Long Island) feet, relative to (ox, oy).

const fs = require('fs')
const zlib = require('zlib')

const [input, output] = process.argv.slice(2)
if (!input || !output) {
  console.error('usage: node manhattan-roofs.js <manhattan-faces.json[.gz]> <out.bin>')
  process.exit(1)
}

const MAGIC = 7243
const VERSION = 1
const MIN_HEIGHT = 0.5 // ignore faces this close to the building's base (ft)
const MIN_AREA = 4 // ignore faces smaller than this in plan (sq ft)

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
let parts = 0
let sloped = 0

for (const b of buildings) {
  const base = b.bbox[2]
  for (const f of b.faces) {
    let n = f.length / 3
    // drop a repeated closing vertex
    if (n > 1 && f[0] === f[(n - 1) * 3] && f[1] === f[(n - 1) * 3 + 1] && f[2] === f[(n - 1) * 3 + 2]) n -= 1
    if (n < 3) continue

    // Newell normal, centroid
    let nx = 0
    let ny = 0
    let nz = 0
    let cx = 0
    let cy = 0
    let cz = 0
    let zmin = Infinity
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const x0 = f[i * 3] - ox
      const y0 = f[i * 3 + 1] - oy
      const z0 = f[i * 3 + 2]
      const x1 = f[j * 3] - ox
      const y1 = f[j * 3 + 1] - oy
      const z1 = f[j * 3 + 2]
      nx += (y0 - y1) * (z0 + z1)
      ny += (z0 - z1) * (x0 + x1)
      nz += (x0 - x1) * (y0 + y1)
      cx += x0
      cy += y0
      cz += z0
      zmin = Math.min(zmin, z0)
    }
    cx /= n
    cy /= n
    cz /= n
    const planArea = Math.abs(nz) / 2
    if (planArea < MIN_AREA) continue // vertical (walls) or tiny
    if (cz - base < MIN_HEIGHT && zmin - base < MIN_HEIGHT) continue // the building's base slab

    // height plane relative to the building's base: h = a*x + b*y + c
    const a = -nx / nz
    const bb = -ny / nz
    const c = (cz - base) - a * cx - bb * cy
    if (Math.abs(a) > 1e-6 || Math.abs(bb) > 1e-6) sloped++

    out.push(b.bin, n, a, bb, c)
    for (let i = 0; i < n; i++) {
      out.push(f[i * 3] - ox, f[i * 3 + 1] - oy)
    }
    parts++
  }
}
out[4] = parts

const arr = new Float32Array(out)
fs.writeFileSync(output, Buffer.from(arr.buffer))
console.log(`${buildings.length} buildings -> ${parts} roof parts (${sloped} sloped), origin (${ox}, ${oy}), ${(arr.byteLength / 1e6).toFixed(1)} MB`)
