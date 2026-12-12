// Hatched footprints study for ptpx 2026
import * as optimizePathOrder from '../plots/optimize-path-order'
import { textLines } from '../plots/stroke-font'
import * as canvasSketch from 'canvas-sketch'
import * as random from 'canvas-sketch-util/random'
import { GUI } from 'dat-gui'
import { vec2 } from 'gl-matrix'

/**
 * A top-down plan of the building footprints around a Manhattan intersection,
 * turned so the street grid lines up with the card, clipped to the margin, and
 * captioned with the intersection's name. The intersections are the Citi Bike
 * stations named after one ("W 21 St & 6 Ave"), so their names come for free.
 *
 * Walls shared by neighboring buildings are drawn once, and the outlines are
 * stitched into long paths so the plotter lifts the pen less.
 *
 * Shadows: every building casts a shadow for the sun's position, hatched with
 * lines that run the way the light does. Along each line a running "shadow
 * height" sweeps away from the sun - it drops by tan(elevation) per unit of
 * travel and jumps up to each roof it passes - so the street is in shadow
 * wherever that height is above the ground, and a roof wherever it's above the roof.
 *
 * Optionally, the tallest buildings on the card are hatched too, more densely
 * the taller they are.
 *
 * Data: resources/data/nyc-buildings/manhattan-footprints.bin, made from
 * manhattan-faces.json.gz by resources/data/scripts/manhattan-footprints.js,
 * and resources/data/citibike/citibike-stations-202005.csv
 *
 * Possible next steps:
 * - cross-hatch the very tallest buildings
 * - pick the hatched buildings some other way (at random, by age, by use)
 */

const PLOTNAME = '2026.12.11-19.06.53'

const MM_PER_INCH = 25.4
const PIXELS_PER_INCH = 200
const WIDTH = 6 * PIXELS_PER_INCH
const HEIGHT = 4 * PIXELS_PER_INCH
const PIXELS_PER_MM = PIXELS_PER_INCH / MM_PER_INCH
const PIXELS_PER_CM = PIXELS_PER_MM * 10

const FOOTPRINTS_URL = 'resources/data/nyc-buildings/manhattan-footprints.bin'
const FOOTPRINTS_MAGIC = 7244
const FOOTPRINTS_VERSION = 1

const STATIONS_URL = 'resources/data/citibike/citibike-stations-202005.csv'

// Manhattan's street grid is rotated about 29 degrees clockwise from true north
// (state plane coordinates: x is east, y is north, in feet)
const GRID_ROTATION = 29

// footprint vertices closer than this (in feet) count as the same point when
// finding shared walls and stitching outlines together
const SNAP_FT = 0.1

// buildings further than this (or than the tallest building's shadow) from the
// card can't throw a shadow onto it (in feet)
const TALLEST_FT = 1800
const MAX_SHADOW_FT = 5000

// points closer than this to the line through their neighbors are dropped
const SIMPLIFY_MM = 0.01

// AxiDraw timing model for the plot-time estimate. It mirrors the motion
// planner in the AxiDraw CLI (3.9.6: axidrawinternal/motion.py, pen_handling.py,
// axidraw_conf.py), using the flags from plots/README.md: -d 30 -u 60 -a 18 -z 20.
// Check it against: axicli <file>.svg -d 30 -u 60 -a 18 -z 20 --preview --report_time
const AXIDRAW = {
  // CLI flags
  speedPenDown: 30, // -d
  speedPenUp: 60, // -u
  accel: 18, // -a
  penDelayDownMS: 20, // -z
  penDelayUpMS: 0, // -Z
  penPosUp: 60, // -U (default)
  penPosDown: 30, // -D (default)
  penRateRaise: 75, // -R (default)
  penRateLower: 50, // -r (default)

  // constants from axidraw_conf.py
  speedLimitInPerS: 8.6979, // speed_lim_xy_hr (speed % is scaled by 1/110)
  accelRateInPerS2: 40, // accel_rate (pen down)
  accelRatePenUpInPerS2: 60, // accel_rate_pu
  cornering: 10, // cornering speed factor
  minGapIn: 0.006, // paths closer than this get joined without a pen lift
  servoMoveMinMS: 45,
  servoMoveSlopeMS: 2.69,
  servoSweepTimeMS: 200
}

const settings = {
  seed: 2026,
  randomize: true, // each seed draws the settings in VARIATION from their ranges
  margin: 0.75, // margin around the canvas (in inches)
  lineWidthMM: 0.1,

  // where
  site: 0, // which intersection to center on (an index into the sites, sorted by name)
  angle: 0, // rotation of the map (in degrees) from the street grid lined up with the card (streets across, avenues up)
  patchWidth: 2000, // how much of the city (in feet) fits across the card

  // shadows
  shadows: true,
  sunAzimuth: 225, // compass direction of the sun (in degrees: 90 = east, 180 = south, 270 = west)
  sunElevation: 50, // height of the sun above the horizon (in degrees)
  shadowOnRoofs: false, // shade lower roofs that are in a taller building's shadow too
  shadowSpacingMM: 0.5,
  shadowLinkMM: 3, // join neighboring shadow lines into zigzags when their ends are this close; 0 = off

  // hatching the tallest buildings
  hatch: false,
  hatchTop: 0.25, // the fraction of the buildings on the card that get hatched (the tallest ones)
  hatchSpacingMin: 0.6, // line spacing for the tallest building (in mm)
  hatchSpacingMax: 1.6, // line spacing for the shortest hatched building (in mm)
  hatchAngle: 45, // in degrees, on the card
  hatchLinkMM: 3, // join neighboring hatch lines into zigzags along the outline (fewer pen lifts); 0 = off

  // the caption: the intersection's name under the map
  caption: true,
  captionSizeMM: 1.4, // cap height
  captionGapMM: 3, // from the bottom of the map to the top of the caption

  // the lines
  minPathMM: 0.5, // drop fragments shorter than this
  showFrame: true
}

type SettingName = keyof typeof settings

// When `randomize` is on, changing the seed draws each of these settings from
// [min, max] (rounded to step). The sliders then show the drawn values and can
// still be tweaked. Each setting gets its own random stream, so editing one
// range doesn't reshuffle the others. (`site` is drawn too, from all the intersections.)
const VARIATION: Partial<Record<SettingName, [number, number, number]>> = {
  patchWidth: [1400, 2600, 100],
  sunAzimuth: [100, 260, 1],
  sunElevation: [40, 60, 1],
  shadowSpacingMM: [0.35, 0.7, 0.05],
  hatchTop: [0.12, 0.3, 0.01],
  hatchAngle: [25, 65, 1]
}

function applyVariation (seed: number) {
  const draw = (name: string, [min, max, step]: [number, number, number]) => {
    const rand = random.createRandom(`${seed}-${name}`)
    const steps = Math.round((max - min) / step)
    return Number((min + rand.rangeFloor(0, steps + 1) * step).toFixed(4))
  }
  for (const name of Object.keys(VARIATION) as SettingName[]) {
    (settings as any)[name] = draw(name, VARIATION[name]!)
  }
  settings.site = pickSite(seed)
}

// Sites are drawn from all the intersections, skipping ones where the card
// would be mostly river or park: at least this
// much of the card (at the widest patch, split into cells) has to have buildings
const MIN_COVERAGE = 0.85
const COVERAGE_CELLS = [15, 9]
const SITE_TRIES = 40

function pickSite (seed: number): number {
  const rand = random.createRandom(`${seed}-site`)
  let best = 0
  let bestCoverage = -1
  for (let k = 0; k < SITE_TRIES; k++) {
    const site = rand.rangeFloor(0, sites.length)
    const coverage = siteCoverage(site)
    if (coverage >= MIN_COVERAGE) return site
    if (coverage > bestCoverage) {
      best = site
      bestCoverage = coverage
    }
  }
  return best
}

// the fraction of the card's cells with a footprint in them, for the widest patch in VARIATION
function siteCoverage (site: number): number {
  const margin = settings.margin * PIXELS_PER_INCH
  const boxW = WIDTH - margin * 2
  const boxH = HEIGHT - margin * 2
  const halfW = (VARIATION.patchWidth ? VARIATION.patchWidth[1] : settings.patchWidth) / 2
  const halfH = halfW * boxH / boxW
  const reach = Math.hypot(halfW, halfH)
  const siteX = sites[site].x
  const siteY = sites[site].y
  const theta = GRID_ROTATION * Math.PI / 180
  const cos = Math.cos(theta)
  const sin = Math.sin(theta)
  const [cols, rows] = COVERAGE_CELLS
  const filled = new Uint8Array(cols * rows)
  for (let i = 0; i < footprints.count; i++) {
    const dx = (footprints.minX[i] + footprints.maxX[i]) / 2 - siteX
    const dy = (footprints.minY[i] + footprints.maxY[i]) / 2 - siteY
    if (Math.abs(dx) > reach || Math.abs(dy) > reach) continue
    const u = (dx * cos - dy * sin + halfW) / (2 * halfW)
    const v = (dx * sin + dy * cos + halfH) / (2 * halfH)
    if (u < 0 || u >= 1 || v < 0 || v >= 1) continue
    filled[Math.floor(v * rows) * cols + Math.floor(u * cols)] = 1
  }
  let count = 0
  for (let i = 0; i < filled.length; i++) count += filled[i]
  return count / filled.length
}

type Line2D = vec2[]

// footprint polygons (open rings, in feet relative to the data's origin, ox, oy)
type Footprints = {
  ox: number
  oy: number
  count: number
  bin: Float32Array
  height: Float32Array // feet above the building's base
  start: Uint32Array // index in `data` of the polygon's first x
  size: Uint32Array // vertex count
  minX: Float32Array
  minY: Float32Array
  maxX: Float32Array
  maxY: Float32Array
  data: Float32Array
}

// an intersection, in the footprints' coordinates
type Site = { name: string, x: number, y: number }

type SketchArgs = { context: CanvasRenderingContext2D, viewportWidth: number, viewportHeight: number }

let footprints: Footprints
let sites: Site[] = []
let lines: Line2D[] = []

// read-only readout in the GUI
const plotStats = {
  place: '',
  estimate: '',
  penLifts: '',
  drawn: '',
  travel: ''
}

;(async function main () {
  footprints = await loadFootprints()
  sites = await loadSites()

  canvasSketch(({ render }) => {
    if (settings.randomize) applyVariation(settings.seed)

    const gui = new GUI()
    const refreshGui = (g: any) => {
      g.__controllers.forEach((c: any) => c.updateDisplay())
      Object.keys(g.__folders).forEach(name => refreshGui(g.__folders[name]))
    }
    const reroll = () => {
      if (settings.randomize) {
        applyVariation(settings.seed)
        refreshGui(gui)
      }
      render()
    }
    gui.add(settings, 'seed', 0, 9999).step(1).onChange(reroll)
    gui.add(settings, 'randomize').onChange(reroll)
    gui.add(settings, 'margin', 0, 2).step(0.01).onChange(render)
    gui.add(settings, 'lineWidthMM', 0.05, 2).step(0.01).onChange(render)

    const where = gui.addFolder('where')
    where.add(settings, 'site', 0, sites.length - 1).step(1).onChange(render)
    where.add(settings, 'angle', -180, 180).step(1).onChange(render)
    where.add(settings, 'patchWidth', 200, 20000).step(100).onChange(render)
    where.add(plotStats, 'place').listen()
    where.open()

    const shadows = gui.addFolder('shadows')
    shadows.add(settings, 'shadows').onChange(render)
    shadows.add(settings, 'sunAzimuth', 0, 360).step(1).onChange(render)
    shadows.add(settings, 'sunElevation', 5, 89).step(1).onChange(render)
    shadows.add(settings, 'shadowOnRoofs').onChange(render)
    shadows.add(settings, 'shadowSpacingMM', 0.2, 5).step(0.05).onChange(render)
    shadows.add(settings, 'shadowLinkMM', 0, 10).step(0.1).onChange(render)
    shadows.open()

    const hatching = gui.addFolder('hatching')
    hatching.add(settings, 'hatch').onChange(render)
    hatching.add(settings, 'hatchTop', 0, 1).step(0.01).onChange(render)
    hatching.add(settings, 'hatchSpacingMin', 0.2, 5).step(0.05).onChange(render)
    hatching.add(settings, 'hatchSpacingMax', 0.2, 5).step(0.05).onChange(render)
    hatching.add(settings, 'hatchAngle', 0, 180).step(1).onChange(render)
    hatching.add(settings, 'hatchLinkMM', 0, 10).step(0.1).onChange(render)
    hatching.open()

    const caption = gui.addFolder('caption')
    caption.add(settings, 'caption').onChange(render)
    caption.add(settings, 'captionSizeMM', 1, 10).step(0.1).onChange(render)
    caption.add(settings, 'captionGapMM', 0, 10).step(0.1).onChange(render)
    caption.open()

    const lineFolder = gui.addFolder('lines')
    lineFolder.add(settings, 'minPathMM', 0, 20).step(0.1).onChange(render)
    lineFolder.add(settings, 'showFrame').onChange(render)
    lineFolder.open()

    const plot = gui.addFolder('plot estimate')
    plot.add(plotStats, 'estimate').listen()
    plot.add(plotStats, 'penLifts').listen()
    plot.add(plotStats, 'drawn').listen()
    plot.add(plotStats, 'travel').listen()
    plot.open()

    return (args: SketchArgs) => {
      const { context, viewportWidth, viewportHeight } = args
      const { stats } = getPlot()

      plotStats.place = sites[settings.site] ? sites[settings.site].name : ''
      const totalSeconds = Math.round(stats.seconds)
      const minutes = Math.floor(totalSeconds / 60)
      const seconds = totalSeconds % 60
      plotStats.estimate = `~${minutes}m ${seconds < 10 ? '0' : ''}${seconds}s`
      plotStats.penLifts = `${stats.lifts}`
      plotStats.drawn = `${stats.penDownM.toFixed(2)}m`
      plotStats.travel = `${stats.penUpM.toFixed(2)}m`
      console.log(`seed ${settings.seed}: ${plotStats.place}, ${stats.lifts} paths, ${plotStats.drawn} drawn, ${plotStats.travel} pen-up travel, ${plotStats.estimate}`)

      context.fillStyle = 'white'
      context.fillRect(0, 0, viewportWidth, viewportHeight)

      context.strokeStyle = 'black'
      context.lineWidth = Math.max(1, settings.lineWidthMM * PIXELS_PER_MM)
      context.lineJoin = 'round'
      context.lineCap = 'round'
      context.beginPath()
      for (const pts of lines) {
        context.moveTo(pts[0][0], pts[0][1])
        for (let i = 1; i < pts.length; i++) {
          context.lineTo(pts[i][0], pts[i][1])
        }
      }
      context.stroke()
    }
  }, {
    dimensions: [WIDTH, HEIGHT],
    animate: false
  })
})()

// ---------------------------------------------------------------------------
// The data

async function loadFootprints (): Promise<Footprints> {
  const res = await fetch(FOOTPRINTS_URL)
  if (!res.ok) throw new Error(`couldn't load ${FOOTPRINTS_URL} - make it with resources/data/scripts/manhattan-footprints.js`)
  const data = new Float32Array(await res.arrayBuffer())
  if (data[0] !== FOOTPRINTS_MAGIC || data[1] !== FOOTPRINTS_VERSION) throw new Error(`unexpected format in ${FOOTPRINTS_URL}`)

  const count = data[4]
  const f: Footprints = {
    ox: data[2],
    oy: data[3],
    count,
    bin: new Float32Array(count),
    height: new Float32Array(count),
    start: new Uint32Array(count),
    size: new Uint32Array(count),
    minX: new Float32Array(count),
    minY: new Float32Array(count),
    maxX: new Float32Array(count),
    maxY: new Float32Array(count),
    data
  }
  let p = 5
  for (let i = 0; i < count; i++) {
    const n = data[p + 2]
    f.bin[i] = data[p]
    f.height[i] = data[p + 1]
    f.size[i] = n
    f.start[i] = p + 3
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (let j = 0; j < n; j++) {
      const x = data[p + 3 + j * 2]
      const y = data[p + 3 + j * 2 + 1]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    f.minX[i] = minX
    f.minY[i] = minY
    f.maxX[i] = maxX
    f.maxY[i] = maxY
    p += 3 + n * 2
  }
  console.log(`loaded ${count} footprints`)
  return f
}

// The Citi Bike stations named after an intersection ("W 21 St & 6 Ave") that
// are in Manhattan (near a footprint), sorted by name
async function loadSites (): Promise<Site[]> {
  const res = await fetch(STATIONS_URL)
  if (!res.ok) throw new Error(`couldn't load ${STATIONS_URL}`)
  const rows = (await res.text()).trim().split('\n').slice(1)

  // cells with a footprint corner in them, to tell Manhattan's stations from the rest
  const CELL = 300
  const cellKey = (x: number, y: number) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`
  const land = new Set<string>()
  for (let i = 0; i < footprints.count; i++) {
    for (let j = 0; j < footprints.size[i]; j++) {
      land.add(cellKey(footprints.data[footprints.start[i] + j * 2], footprints.data[footprints.start[i] + j * 2 + 1]))
    }
  }

  const out: Site[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const match = row.match(/^\d+,"(.*)",([-\d.]+),([-\d.]+)\s*$/)
    if (!match) continue
    // drop notes like "[temporarily removed]"
    const name = match[1].replace(/\[.*?\]/g, '').replace(/\s+/g, ' ').trim()
    if (name.indexOf('&') < 0 || seen.has(name)) continue
    const [x, y] = toStatePlane(Number(match[2]), Number(match[3]))
    const site = { name, x: x - footprints.ox, y: y - footprints.oy }
    if (!land.has(cellKey(site.x, site.y))) continue
    seen.add(name)
    out.push(site)
  }
  out.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  console.log(`loaded ${out.length} intersections`)
  return out
}

// longitude, latitude (NAD83 degrees) -> New York State Plane, Long Island zone
// (EPSG:2263, US survey feet): a Lambert conformal conic projection (Snyder, eqs 15-1 to 15-10)
function toStatePlane (lon: number, lat: number): [number, number] {
  const rad = (d: number) => d * Math.PI / 180
  const a = 6378137 // GRS80
  const flattening = 1 / 298.257222101
  const e = Math.sqrt(2 * flattening - flattening * flattening)
  const m = (phi: number) => Math.cos(phi) / Math.sqrt(1 - e * e * Math.sin(phi) * Math.sin(phi))
  const t = (phi: number) => Math.tan(Math.PI / 4 - phi / 2) / Math.pow((1 - e * Math.sin(phi)) / (1 + e * Math.sin(phi)), e / 2)
  const phi1 = rad(41 + 2 / 60) // standard parallels
  const phi2 = rad(40 + 40 / 60)
  const phi0 = rad(40 + 10 / 60) // latitude of origin
  const lambda0 = rad(-74) // central meridian
  const n = (Math.log(m(phi1)) - Math.log(m(phi2))) / (Math.log(t(phi1)) - Math.log(t(phi2)))
  const F = m(phi1) / (n * Math.pow(t(phi1), n))
  const rho0 = a * F * Math.pow(t(phi0), n)
  const rho = a * F * Math.pow(t(rad(lat)), n)
  const theta = n * (rad(lon) - lambda0)
  const US_FOOT = 1200 / 3937 // meters
  const FALSE_EASTING = 300000 // meters
  return [(FALSE_EASTING + rho * Math.sin(theta)) / US_FOOT, (rho0 - rho * Math.cos(theta)) / US_FOOT]
}

// ---------------------------------------------------------------------------
// Building the plot

type PlotStats = ReturnType<typeof estimatePlot>

// building is the slow part, so cache the result for the settings that produced it
let builtKey = ''
let builtStats: PlotStats | null = null

function getPlot (): { lines: Line2D[], stats: PlotStats } {
  const key = JSON.stringify(settings)
  if (key !== builtKey || !builtStats) {
    lines = buildPlot()
    builtStats = estimatePlot(lines)
    builtKey = key
  }
  return { lines, stats: builtStats }
}

// the plot's paths, in canvas pixels and plotting order
function buildPlot (): Line2D[] {
  const margin = settings.margin * PIXELS_PER_INCH
  const boxW = WIDTH - margin * 2
  const boxH = HEIGHT - margin * 2
  const out: Line2D[] = []

  const site = sites[Math.min(Math.max(0, Math.round(settings.site)), sites.length - 1)]
  const siteX = site.x
  const siteY = site.y

  // plan (feet) -> card (pixels): center the site, turn the grid square to the card, flip y
  const scale = boxW / settings.patchWidth // pixels per foot
  const theta = (GRID_ROTATION + settings.angle) * Math.PI / 180
  const cos = Math.cos(theta)
  const sin = Math.sin(theta)
  const cx = margin + boxW / 2
  const cy = margin + boxH / 2
  const toCard = (x: number, y: number): vec2 => {
    const dx = x - siteX
    const dy = y - siteY
    return [cx + scale * (dx * cos - dy * sin), cy - scale * (dx * sin + dy * cos)]
  }

  // the footprints that might land on the card, and (further out) the ones
  // that might throw a shadow onto it
  const reach = Math.hypot(boxW, boxH) / 2 / scale
  const tanElevation = Math.tan(Math.max(1, settings.sunElevation) * Math.PI / 180)
  const shadowReach = reach + (settings.shadows ? Math.min(MAX_SHADOW_FT, TALLEST_FT / tanElevation) : 0)
  const polys: number[] = []
  const casters: number[] = []
  for (let i = 0; i < footprints.count; i++) {
    if (footprints.maxX[i] < siteX - shadowReach || footprints.minX[i] > siteX + shadowReach) continue
    if (footprints.maxY[i] < siteY - shadowReach || footprints.minY[i] > siteY + shadowReach) continue
    casters.push(i)
    if (footprints.maxX[i] < siteX - reach || footprints.minX[i] > siteX + reach) continue
    if (footprints.maxY[i] < siteY - reach || footprints.minY[i] > siteY + reach) continue
    polys.push(i)
  }
  const ringOf = (i: number): Line2D => {
    const ring: Line2D = []
    for (let j = 0; j < footprints.size[i]; j++) {
      ring.push(toCard(footprints.data[footprints.start[i] + j * 2], footprints.data[footprints.start[i] + j * 2 + 1]))
    }
    return ring
  }

  // 1. outlines, with shared walls drawn once, stitched into long paths
  const cardLines: Line2D[] = stitchOutlines(polys).map(line => line.map(p => toCard(p[0], p[1])))

  // 2. hatching in the tallest buildings on the card
  if (settings.hatch && settings.hatchTop > 0) {
    // footprints grouped into buildings (some have more than one ring)
    const rings = new Map<number, Line2D[]>()
    const heights = new Map<number, number>()
    for (const i of polys) {
      const bin = footprints.bin[i]
      if (!rings.has(bin)) rings.set(bin, [])
      rings.get(bin)!.push(ringOf(i))
      heights.set(bin, Math.max(heights.get(bin) || 0, footprints.height[i]))
    }
    // the ones on the card, tallest first
    const onCard: number[] = []
    rings.forEach((rs, bin) => {
      let x = 0
      let y = 0
      let n = 0
      for (const r of rs) for (const p of r) { x += p[0]; y += p[1]; n++ }
      x /= n
      y /= n
      if (x >= margin && x <= margin + boxW && y >= margin && y <= margin + boxH) onCard.push(bin)
    })
    onCard.sort((a, b) => heights.get(b)! - heights.get(a)!)
    const count = Math.round(onCard.length * Math.min(1, settings.hatchTop))
    for (let k = 0; k < count; k++) {
      // spacing goes from hatchSpacingMin (tallest) to hatchSpacingMax, by rank
      const t = count > 1 ? k / (count - 1) : 0
      const spacing = (settings.hatchSpacingMin + (settings.hatchSpacingMax - settings.hatchSpacingMin) * t) * PIXELS_PER_MM
      cardLines.push(...hatchRings(rings.get(onCard[k])!, spacing))
    }
  }

  // 3. shadows: hatch lines running the way the light goes (away from the sun), on the card
  if (settings.shadows) {
    const azimuth = settings.sunAzimuth * Math.PI / 180
    // plan direction of the shadows (away from the sun), then onto the card like toCard does
    const sx = -Math.sin(azimuth)
    const sy = -Math.cos(azimuth)
    const dir: vec2 = [sx * cos - sy * sin, -(sx * sin + sy * cos)]
    const shapes = casters.map(i => ({ ring: ringOf(i), height: footprints.height[i] * scale }))
    cardLines.push(...shadowLines(shapes, dir, tanElevation, margin, boxW, boxH))
  }

  // 4. clip to the box, simplify
  const minPathLength = settings.minPathMM * PIXELS_PER_MM
  for (const cardLine of cardLines) {
    for (const clipped of clipToBox(cardLine, margin, margin, boxW, boxH)) {
      const simplified = simplifyLine(clipped, SIMPLIFY_MM * PIXELS_PER_MM)
      if (getLineLength(simplified) >= minPathLength) out.push(simplified)
    }
  }

  // 5. the caption, in the margin under the map
  if (settings.caption) {
    const capHeight = settings.captionSizeMM * PIXELS_PER_MM
    const baseline = margin + boxH + settings.captionGapMM * PIXELS_PER_MM + capHeight
    for (const stroke of textLines(site.name, margin, baseline, capHeight)) out.push(stroke as Line2D)
  }

  if (settings.showFrame) {
    out.push([
      [margin, margin],
      [margin + boxW, margin],
      [margin + boxW, margin + boxH],
      [margin, margin + boxH],
      [margin, margin]
    ])
  }

  // put the paths in plotting order so the estimate (and the export) use it
  return optimizePathOrder(out, false) as Line2D[]
}

// Hatching for the shadows the given footprints (rings on the card, heights in
// card pixels) throw away from the sun. dir is the direction the shadows fall,
// on the card; the hatch lines run that way, spaced shadowSpacingMM apart
function shadowLines (
  shapes: { ring: Line2D, height: number }[], dir: vec2, tanElevation: number,
  margin: number, boxW: number, boxH: number
): Line2D[] {
  const len = Math.hypot(dir[0], dir[1])
  const dx = dir[0] / len
  const dy = dir[1] / len
  // u runs along the light, v across it, from the middle of the card
  const nx = -dy
  const ny = dx
  const cx = margin + boxW / 2
  const cy = margin + boxH / 2
  const toUV = (p: vec2): vec2 => [(p[0] - cx) * dx + (p[1] - cy) * dy, (p[0] - cx) * nx + (p[1] - cy) * ny]
  const fromUV = (u: number, v: number): vec2 => [cx + u * dx + v * nx, cy + u * dy + v * ny]

  // the box's extent across the light
  let boxVMin = Infinity
  let boxVMax = -Infinity
  for (const corner of [[margin, margin], [margin + boxW, margin], [margin, margin + boxH], [margin + boxW, margin + boxH]] as vec2[]) {
    const v = toUV(corner)[1]
    boxVMin = Math.min(boxVMin, v)
    boxVMax = Math.max(boxVMax, v)
  }

  const polys = shapes.map(({ ring, height }) => {
    const pts = ring.map(toUV)
    let vMin = Infinity
    let vMax = -Infinity
    for (const p of pts) {
      vMin = Math.min(vMin, p[1])
      vMax = Math.max(vMax, p[1])
    }
    return { pts, height, vMin, vMax }
  }).filter(p => p.vMax >= boxVMin && p.vMin <= boxVMax)

  const spacing = settings.shadowSpacingMM * PIXELS_PER_MM
  const link = settings.shadowLinkMM * PIXELS_PER_MM
  type Chain = { pts: vec2[], line: number, endU: number, lo: number, hi: number }
  const chains: Chain[] = []
  let line = 0
  for (let v = Math.ceil(boxVMin / spacing) * spacing; v <= boxVMax; v += spacing, line++) {
    // where this line crosses each footprint: [u0, u1, height]
    const intervals: [number, number, number][] = []
    for (const poly of polys) {
      if (v < poly.vMin || v > poly.vMax) continue
      const crossings: number[] = []
      const pts = poly.pts
      for (let j = 0, k = pts.length - 1; j < pts.length; k = j++) {
        if ((pts[j][1] > v) !== (pts[k][1] > v)) {
          crossings.push(pts[k][0] + (v - pts[k][1]) * (pts[j][0] - pts[k][0]) / (pts[j][1] - pts[k][1]))
        }
      }
      crossings.sort((a, b) => a - b)
      for (let j = 0; j + 1 < crossings.length; j += 2) intervals.push([crossings[j], crossings[j + 1], poly.height])
    }
    if (intervals.length === 0) continue

    // sweep away from the sun with the running shadow height
    const breaks = Array.from(new Set(flatten(intervals.map(iv => [iv[0], iv[1]])))).sort((a, b) => a - b)
    const shaded: [number, number][] = []
    const shade = (a: number, b: number) => {
      if (b - a < 1e-6) return
      const last = shaded[shaded.length - 1]
      if (last && a - last[1] < 1e-6) last[1] = b
      else shaded.push([a, b])
    }
    let shadowHeight = 0
    for (let j = 0; j + 1 < breaks.length; j++) {
      const a = breaks[j]
      const b = breaks[j + 1]
      const mid = (a + b) / 2
      let h = 0
      for (const iv of intervals) if (iv[0] <= mid && mid <= iv[1] && iv[2] > h) h = iv[2]
      if (shadowHeight > h && (h === 0 || settings.shadowOnRoofs)) shade(a, Math.min(b, a + (shadowHeight - h) / tanElevation))
      shadowHeight = Math.max(shadowHeight - (b - a) * tanElevation, h)
    }
    const end = breaks[breaks.length - 1]
    if (shadowHeight > 0) shade(end, end + shadowHeight / tanElevation)

    // zigzag: alternate directions, joining each piece to the closest chain
    // from the line before whose last piece overlaps it
    const forward = line % 2 === 0
    if (!forward) shaded.reverse()
    for (const [a, b] of shaded) {
      const startU = forward ? a : b
      const endU = forward ? b : a
      let best: Chain | null = null
      let bestDist = Infinity
      if (link > 0) {
        for (const c of chains) {
          if (c.line !== line - 1 || c.hi < a || c.lo > b) continue
          const d = Math.hypot(c.endU - startU, spacing)
          if (d <= link && d < bestDist) {
            best = c
            bestDist = d
          }
        }
      }
      if (best) {
        best.pts.push(fromUV(startU, v), fromUV(endU, v))
        best.line = line
        best.endU = endU
        best.lo = a
        best.hi = b
      } else {
        chains.push({ pts: [fromUV(startU, v), fromUV(endU, v)], line, endU, lo: a, hi: b })
      }
    }
  }
  return chains.map(c => c.pts)
}

function flatten<T> (arr: T[][]): T[] {
  const out: T[] = []
  for (const sub of arr) out.push(...sub)
  return out
}

// Parallel lines across a building's rings (even-odd, so courtyards stay
// empty), at hatchAngle, on a lattice shared by every building so neighbors
// with the same spacing line up. Consecutive lines get joined into zigzags by
// connectors that run along the outline (so they're drawn over it), when the
// way round is no longer than hatchLinkMM.
function hatchRings (rings: Line2D[], spacing: number): Line2D[] {
  const a = settings.hatchAngle * Math.PI / 180
  const cos = Math.cos(a)
  const sin = Math.sin(a)
  // into a frame where the hatch lines run along x
  const toFrame = (p: vec2): vec2 => [p[0] * cos + p[1] * sin, -p[0] * sin + p[1] * cos]
  const fromFrame = (p: vec2): vec2 => [p[0] * cos - p[1] * sin, p[0] * sin + p[1] * cos]

  // edge `index` of ring `ring` runs from framed[ring][index] to the ring's next point
  const framed = rings.map(r => r.map(toFrame))
  const edges: { ring: number, index: number, p: vec2, q: vec2 }[] = []
  let minY = Infinity
  let maxY = -Infinity
  framed.forEach((pts, ring) => {
    for (let index = 0; index < pts.length; index++) {
      edges.push({ ring, index, p: pts[index], q: pts[(index + 1) % pts.length] })
      minY = Math.min(minY, pts[index][1])
      maxY = Math.max(maxY, pts[index][1])
    }
  })

  const link = settings.hatchLinkMM * PIXELS_PER_MM

  // the corners along the outline from point `from` (on edge ef) to point `to`
  // (on edge et), the shorter way round, if that's no longer than `link`
  const outlinePath = (ef: number, from: vec2, et: number, to: vec2): { pts: vec2[], length: number } | null => {
    const A = edges[ef]
    const B = edges[et]
    if (A.ring !== B.ring) return null
    if (ef === et) {
      const length = vec2.distance(from, to)
      return length <= link ? { pts: [], length } : null
    }
    const ring = framed[A.ring]
    const n = ring.length
    const walk = (step: 1 | -1) => {
      const pts: vec2[] = []
      let length = 0
      let prev = from
      // forward: through the end of edge A up to the start of edge B; backward: the reverse
      let k = step === 1 ? (A.index + 1) % n : A.index
      const last = step === 1 ? B.index : (B.index + 1) % n
      for (let guard = 0; guard <= n; guard++) {
        length += vec2.distance(prev, ring[k])
        if (length > link) return null
        pts.push(ring[k])
        prev = ring[k]
        if (k === last) break
        k = (k + step + n) % n
      }
      length += vec2.distance(prev, to)
      return length <= link ? { pts, length } : null
    }
    const forward = walk(1)
    const backward = walk(-1)
    if (forward && backward) return forward.length <= backward.length ? forward : backward
    return forward || backward
  }

  type Chain = { pts: vec2[], endEdge: number, line: number }
  const chains: Chain[] = []
  let line = 0
  for (let y = Math.ceil(minY / spacing) * spacing; y < maxY; y += spacing, line++) {
    const crossings: [number, number][] = [] // [x, edge id]
    edges.forEach((edge, id) => {
      const { p, q } = edge
      if ((p[1] > y) !== (q[1] > y)) crossings.push([p[0] + (y - p[1]) * (q[0] - p[0]) / (q[1] - p[1]), id])
    })
    crossings.sort((m, n) => m[0] - n[0])
    // alternate directions so each line starts near where the last one ended
    const forward = line % 2 === 0
    const segments: [number, number][][] = []
    for (let j = 0; j + 1 < crossings.length; j += 2) {
      segments.push(forward ? [crossings[j], crossings[j + 1]] : [crossings[j + 1], crossings[j]])
    }
    if (!forward) segments.reverse()
    for (const [start, end] of segments) {
      const s: vec2 = [start[0], y]
      const e: vec2 = [end[0], y]
      // join the chain from the previous line with the shortest way round to this one
      let best: Chain | null = null
      let bestPath: { pts: vec2[], length: number } | null = null
      if (link > 0) {
        for (const c of chains) {
          if (c.line !== line - 1) continue
          const path = outlinePath(c.endEdge, c.pts[c.pts.length - 1], start[1], s)
          if (path && (!bestPath || path.length < bestPath.length)) {
            best = c
            bestPath = path
          }
        }
      }
      if (best && bestPath) {
        best.pts.push(...bestPath.pts, s, e)
        best.endEdge = end[1]
        best.line = line
      } else {
        chains.push({ pts: [s, e], endEdge: end[1], line })
      }
    }
  }
  return chains.map(c => c.pts.map(fromFrame))
}

// The outlines of the given footprints as polylines (in plan feet): every edge
// once (walls shared by neighbors aren't doubled), joined end to end wherever
// they meet so the plotter can draw long runs without lifting the pen
function stitchOutlines (polys: number[]): vec2[][] {
  const keyOf = (x: number, y: number) => `${Math.round(x / SNAP_FT)},${Math.round(y / SNAP_FT)}`
  const points: vec2[] = []
  const pointIds = new Map<string, number>()
  const pointId = (x: number, y: number) => {
    const key = keyOf(x, y)
    let id = pointIds.get(key)
    if (id === undefined) {
      id = points.length
      points.push([x, y])
      pointIds.set(key, id)
    }
    return id
  }

  // unique edges, and the edges at each point
  const edges: [number, number][] = []
  const seen = new Set<string>()
  const edgesAt: number[][] = []
  for (const i of polys) {
    const n = footprints.size[i]
    const s = footprints.start[i]
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n
      const a = pointId(footprints.data[s + j * 2], footprints.data[s + j * 2 + 1])
      const b = pointId(footprints.data[s + k * 2], footprints.data[s + k * 2 + 1])
      if (a === b) continue
      const key = a < b ? `${a}-${b}` : `${b}-${a}`
      if (seen.has(key)) continue
      seen.add(key)
      const e = edges.length
      edges.push([a, b])
      ;(edgesAt[a] = edgesAt[a] || []).push(e)
      ;(edgesAt[b] = edgesAt[b] || []).push(e)
    }
  }

  // walk the edges into paths: start at dead ends and junctions (odd numbers
  // of edges) first, so loops get picked up whole afterward
  const used = new Uint8Array(edges.length)
  const nextEdge = (p: number) => {
    for (const e of edgesAt[p]) if (!used[e]) return e
    return -1
  }
  const walk = (start: number): number[] => {
    const path = [start]
    let p = start
    let e = nextEdge(p)
    while (e >= 0) {
      used[e] = 1
      p = edges[e][0] === p ? edges[e][1] : edges[e][0]
      path.push(p)
      e = nextEdge(p)
    }
    return path
  }
  const paths: number[][] = []
  for (let p = 0; p < points.length; p++) {
    if (edgesAt[p] && edgesAt[p].length % 2 === 1) {
      while (nextEdge(p) >= 0) paths.push(walk(p))
    }
  }
  for (let p = 0; p < points.length; p++) {
    while (edgesAt[p] && nextEdge(p) >= 0) paths.push(walk(p))
  }
  return paths.map(path => path.map(id => points[id]))
}

// the parts of a polyline inside the box
function clipToBox (line: Line2D, x0: number, y0: number, w: number, h: number): Line2D[] {
  const x1 = x0 + w
  const y1 = y0 + h
  const inside = (p: vec2) => p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1
  const out: Line2D[] = []
  let run: Line2D | null = null
  for (let i = 0; i < line.length; i++) {
    const p = line[i]
    if (i === 0) {
      if (inside(p)) run = [p]
      continue
    }
    const q = line[i - 1]
    // Liang-Barsky: the part of segment q -> p inside the box
    const dx = p[0] - q[0]
    const dy = p[1] - q[1]
    let tMin = 0
    let tMax = 1
    let empty = false
    const clip = (pp: number, qq: number) => {
      if (pp === 0) {
        if (qq < 0) empty = true
        return
      }
      const r = qq / pp
      if (pp < 0) tMin = Math.max(tMin, r)
      else tMax = Math.min(tMax, r)
    }
    clip(-dx, q[0] - x0)
    clip(dx, x1 - q[0])
    clip(-dy, q[1] - y0)
    clip(dy, y1 - q[1])
    if (empty || tMin > tMax) {
      if (run) out.push(run)
      run = null
      continue
    }
    const a: vec2 = [q[0] + dx * tMin, q[1] + dy * tMin]
    const b: vec2 = [q[0] + dx * tMax, q[1] + dy * tMax]
    if (!run) run = [a]
    run.push(b)
    if (tMax < 1) {
      out.push(run)
      run = null
    }
  }
  if (run) out.push(run)
  return out.filter(r => r.length > 1)
}

// drops points that sit (within tolerance) on the line through their neighbors
function simplifyLine (line: Line2D, tolerance: number): Line2D {
  if (line.length < 3) return line
  const out: Line2D = [line[0]]
  for (let i = 1; i < line.length - 1; i++) {
    const a = out[out.length - 1]
    const b = line[i]
    const c = line[i + 1]
    const dx = c[0] - a[0]
    const dy = c[1] - a[1]
    const len = Math.sqrt(dx * dx + dy * dy)
    const dist = len > 0 ? Math.abs((b[0] - a[0]) * dy - (b[1] - a[1]) * dx) / len : 0
    if (dist > tolerance) out.push(b)
  }
  out.push(line[line.length - 1])
  return out
}

// ---------------------------------------------------------------------------
// Helpers

function getLineLength (line: Line2D): number {
  let length = 0
  for (let i = 0; i < line.length - 1; i++) {
    length += vec2.distance(line[i], line[i + 1])
  }
  return length
}

// plot time for paths in plotting order, following the AxiDraw planner - see AXIDRAW at the top
function estimatePlot (paths: Line2D[]): { seconds: number, penDownM: number, penUpM: number, lifts: number } {
  const ax = AXIDRAW
  const vDown = ax.speedPenDown * ax.speedLimitInPerS * MM_PER_INCH / 110
  const vUp = ax.speedPenUp * ax.speedLimitInPerS * MM_PER_INCH / 110
  const aDown = ax.accelRateInPerS2 * MM_PER_INCH * ax.accel / 100
  const aUp = ax.accelRatePenUpInPerS2 * MM_PER_INCH * ax.accel / 100
  const cornerDelta = ax.cornering / 5000 * MM_PER_INCH
  const minGap = ax.minGapIn * MM_PER_INCH

  // servo travel time: a smooth blend of fast-move and slow-sweep times
  const servoMS = (rate: number) => {
    const dist = Math.abs(ax.penPosUp - ax.penPosDown)
    return Math.floor(Math.pow(
      Math.pow(ax.servoMoveSlopeMS * dist + ax.servoMoveMinMS, 4) +
      Math.pow(ax.servoSweepTimeMS * dist / rate, 4), 0.25))
  }
  const liftSeconds = (servoMS(ax.penRateRaise) + ax.penDelayUpMS + servoMS(ax.penRateLower) + ax.penDelayDownMS) / 1000

  const toMM = (p: vec2): vec2 => [p[0] / PIXELS_PER_MM, p[1] / PIXELS_PER_MM]

  let seconds = 0
  let penDown = 0
  let penUp = 0
  let lifts = 0
  let pos: vec2 = [0, 0] // the AxiDraw starts (and ends) at the top-left corner
  for (const path of paths) {
    const pts = path.map(toMM)
    const travel = vec2.distance(pos, pts[0])
    if (travel >= minGap || lifts === 0) {
      lifts++
      penUp += travel
      seconds += liftSeconds + polylineTime([pos, pts[0]], vUp, aUp, cornerDelta)
    }
    const drawn = getLineLength(pts)
    penDown += drawn
    seconds += polylineTime(pts, vDown, aDown, cornerDelta)
    pos = pts[pts.length - 1]
  }
  const home = vec2.distance(pos, [0, 0])
  penUp += home
  seconds += polylineTime([pos, [0, 0]], vUp, aUp, cornerDelta)

  return { seconds, penDownM: penDown / 1000, penUpM: penUp / 1000, lifts }
}

// time to move along a polyline (mm), starting and ending at rest, with
// junction speed limits at each corner (GRBL-style) and accel/decel passes
function polylineTime (pts: vec2[], vMax: number, accel: number, cornerDelta: number): number {
  const lengths: number[] = []
  const dirs: vec2[] = []
  for (let i = 1; i < pts.length; i++) {
    const d = vec2.distance(pts[i - 1], pts[i])
    if (d < 1e-6) continue
    lengths.push(d)
    dirs.push([(pts[i][0] - pts[i - 1][0]) / d, (pts[i][1] - pts[i - 1][1]) / d])
  }
  const n = lengths.length
  if (n === 0) return 0

  // speeds at each vertex: forward pass (acceleration + cornering)...
  const v = new Float64Array(n + 1)
  const accelDist = vMax * vMax / (2 * accel)
  for (let i = 1; i < n; i++) {
    let vi = lengths[i - 1] > accelDist ? vMax : Math.min(Math.sqrt(v[i - 1] * v[i - 1] + 2 * accel * lengths[i - 1]), vMax)
    const cosineFactor = -(dirs[i - 1][0] * dirs[i][0] + dirs[i - 1][1] * dirs[i][1])
    const root = Math.sqrt(Math.max(0, (1 - cosineFactor) / 2))
    const denom = 1 - root
    const r = denom > 0.0001 ? cornerDelta * root / denom : Infinity
    vi = Math.min(vi, Math.sqrt(accel * r))
    v[i] = vi
  }
  // ...then a backward pass so every slowdown is reachable
  for (let i = n; i >= 1; i--) {
    if (v[i - 1] > v[i]) v[i - 1] = Math.min(v[i - 1], Math.sqrt(v[i] * v[i] + 2 * accel * lengths[i - 1]))
  }

  let t = 0
  for (let i = 0; i < n; i++) {
    const d = lengths[i]
    const vi = v[i]
    const vf = v[i + 1]
    const dAccel = (vMax * vMax - vi * vi) / (2 * accel)
    const dDecel = (vMax * vMax - vf * vf) / (2 * accel)
    if (dAccel + dDecel <= d) {
      t += (vMax - vi) / accel + (vMax - vf) / accel + (d - dAccel - dDecel) / vMax
    } else {
      const vPeak = Math.max(vi, vf, Math.sqrt((2 * accel * d + vi * vi + vf * vf) / 2))
      t += (vPeak - vi) / accel + (vPeak - vf) / accel
    }
  }
  return t
}

function hashString (str: string): string {
  let hash = 5381
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0
  }
  return (hash >>> 0).toString(16)
}

// ---------------------------------------------------------------------------
// SVG export

// stolen from penplot by mattdesl (couldn't require it because it uses import/export)
const TO_PX = 35.43307
const DEFAULT_SVG_LINE_WIDTH = 0.03

const convert = (num: number) => Number((TO_PX * num).toFixed(5))

type Opts = {
  dimensions: vec2
  fillStyle?: string
  strokeStyle?: string
  lineWidth?: number
}
function linesToSVG (lines: Line2D[], opt: Opts) {
  const dimensions = opt?.dimensions
  if (!dimensions) throw new TypeError('must specify dimensions currently')

  const commands: string[] = []
  lines.forEach(line => {
    const start = line[0]
    commands.push(`M ${convert(start[0])},${convert(start[1])}`)
    line.slice(1).forEach(pt => {
      const x = convert(pt[0])
      const y = convert(pt[1])
      commands.push(`L ${x},${y}`)
    })
  })

  const svgPath = commands.join(' ')
  const viewWidth = convert(dimensions[0])
  const viewHeight = convert(dimensions[1])
  const fillStyle = opt.fillStyle || 'none'
  const strokeStyle = opt.strokeStyle || 'black'
  const lineWidth = opt.lineWidth || DEFAULT_SVG_LINE_WIDTH

  return `<?xml version="1.0" standalone="no"?>
  <!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN"
    "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
  <svg width="${dimensions[0]}cm" height="${dimensions[1]}cm"
       xmlns="http://www.w3.org/2000/svg" version="1.1" viewBox="0 0 ${viewWidth} ${viewHeight}">
   <g>
     <path d="${svgPath}" fill="${fillStyle}" stroke="${strokeStyle}" stroke-width="${lineWidth}cm" />
   </g>
</svg>`
}

console.log('press shift-S to send a plot localhost:8080 to be written to disk')
window.addEventListener('keypress', (e) => {
  if (e.code === 'KeyS' && e.shiftKey) {
    e.preventDefault()
    e.stopPropagation()

    // (lines are already in plotting order - see buildPlot)
    // scale into new vectors so the on-screen lines aren't mutated
    const linesInCM = lines.map(line => line.map(v => vec2.scale(vec2.create(), v, 1 / PIXELS_PER_CM)))
    const svg = linesToSVG(linesInCM, {
      dimensions: [WIDTH / PIXELS_PER_CM, HEIGHT / PIXELS_PER_CM], // in cm
      lineWidth: settings.lineWidthMM / 10 // in cm
    })

    const filename = `${PLOTNAME}-plot-seed-${settings.seed}-${hashString(JSON.stringify(settings))}.svg`
    fetch('http://localhost:8080/save-plot', {
      method: 'POST',
      body: JSON.stringify({ filename, svg })
    }).then(res => {
      if (res.status !== 200) {
        console.error('Attempt to save plot failed')
      } else {
        console.log(`Saved plot: ${filename}`)
      }
    })
  }
})
