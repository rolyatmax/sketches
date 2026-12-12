// Skyline sections study for ptpx 2026
import * as optimizePathOrder from '../plots/optimize-path-order'
import * as canvasSketch from 'canvas-sketch'
import * as random from 'canvas-sketch-util/random'
import { GUI } from 'dat-gui'
import { vec2 } from 'gl-matrix'

/**
 * Parallel vertical slices through a patch of Manhattan. Each slice is the
 * skyline profile along one straight line across the patch (building heights
 * come from the roofs in the city's 3D building model), and the slices are
 * stacked front to back in perspective, each one hiding whatever is behind it
 * ("floating horizon" hidden-line removal). Each seed centers on a different
 * tall building.
 *
 * Data: resources/data/nyc-buildings/manhattan-roofs.bin, made from
 * manhattan-faces.json.gz by resources/data/scripts/manhattan-roofs.js
 *
 * Possible next steps:
 * - clip the slices to the shoreline so the island's edge shows
 * - absolute heights (ground elevation + building) instead of height above each building's base
 * - pick sites by address for specific people
 * - hatch the site building, or the front slice
 */

const PLOTNAME = '2026.12.11-18.56.44'

const MM_PER_INCH = 25.4
const PIXELS_PER_INCH = 200
const WIDTH = 6 * PIXELS_PER_INCH
const HEIGHT = 4 * PIXELS_PER_INCH
const PIXELS_PER_MM = PIXELS_PER_INCH / MM_PER_INCH
const PIXELS_PER_CM = PIXELS_PER_MM * 10

const ROOFS_URL = 'resources/data/nyc-buildings/manhattan-roofs.bin'
const ROOFS_MAGIC = 7243
const ROOFS_VERSION = 1

// Manhattan's street grid is rotated about 29 degrees clockwise from true north
// (state plane coordinates: x is east, y is north, in feet)
const GRID_ROTATION = 29

// the slices are sampled (and hidden lines removed) in screen columns this wide
const COLUMN_PX = 0.25
// how far below the horizon a point has to be to count as hidden
const HORIZON_EPS_PX = 0.05
// points closer than this to the line through their neighbors are dropped
const SIMPLIFY_PX = 0.02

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
  maxMinutes: 18, // with randomize on, seeds estimated to take longer than this get redrawn
  margin: 0.5, // margin around the canvas (in inches)
  lineWidthMM: 0.1,

  // where
  site: 0, // which tall building to center on (index into the buildings at least siteMinHeight tall)
  siteMinHeight: 300, // in feet
  siteDepth: 0.5, // where the site sits between the front (0) and back (1) of the patch
  angle: 0, // direction of the slices: 0 = along the streets, looking uptown; 90 = along the avenues, looking west; etc.
  patchWidth: 2400, // along the slices (in feet)
  patchDepth: 2400, // across the slices (in feet)

  // the slices
  slices: 70,
  heightScale: 1, // vertical exaggeration
  closeEnds: true, // drop each slice to the ground at the patch edges
  minPathMM: 0.5, // drop fragments shorter than this

  // the camera (it looks horizontally, so vertical edges stay vertical)
  elevation: 25, // angle (in degrees) from the patch's center up to the camera
  cameraDistance: 1.5, // from the front of the patch, in multiples of its depth

  showFrame: false
}

type SettingName = keyof typeof settings

// When `randomize` is on, changing the seed draws each of these settings from
// [min, max] (rounded to step). The sliders then show the drawn values and can
// still be tweaked. Each setting gets its own random stream, so editing one
// range doesn't reshuffle the others. (`site` is drawn too, from all the sites.)
const VARIATION: Partial<Record<SettingName, [number, number, number]>> = {
  siteDepth: [0.35, 0.75, 0.01],
  angle: [0, 270, 90],
  patchWidth: [1800, 3200, 100],
  patchDepth: [1500, 3000, 100],
  slices: [50, 90, 1],
  elevation: [18, 32, 1],
  cameraDistance: [1, 3, 0.1]
}

// how many times a seed gets redrawn to fit in maxMinutes before settling for its fastest draw
const MAX_REDRAWS = 10

function applyVariation (seed: number, attempt: number) {
  const draw = (name: string, [min, max, step]: [number, number, number]) => {
    const rand = random.createRandom(`${seed}-${name}` + (attempt > 0 ? `-${attempt}` : ''))
    const steps = Math.round((max - min) / step)
    return Number((min + rand.rangeFloor(0, steps + 1) * step).toFixed(4))
  }
  for (const name of Object.keys(VARIATION) as SettingName[]) {
    (settings as any)[name] = draw(name, VARIATION[name]!)
  }
  // the site stays put when a seed gets redrawn to fit the time budget
  const rand = random.createRandom(`${seed}-site`)
  settings.site = rand.rangeFloor(0, getSites().length)
}

type Line2D = vec2[]

// roof parts: plan polygons, each with a height plane (feet above its building's base)
type Roofs = {
  count: number
  bin: Float32Array
  start: Uint32Array // index in `data` of the part's first x
  size: Uint32Array // vertex count
  a: Float32Array // height = a * x + b * y + c
  b: Float32Array
  c: Float32Array
  minX: Float32Array
  minY: Float32Array
  maxX: Float32Array
  maxY: Float32Array
  data: Float32Array
}

type Site = { bin: number, x: number, y: number, height: number }

// a stretch of one slice that runs through a roof part: height = A * u + B
type Interval = { u0: number, u1: number, A: number, B: number }

type SketchArgs = { context: CanvasRenderingContext2D, viewportWidth: number, viewportHeight: number }

let roofs: Roofs
let lines: Line2D[] = []

// read-only readout in the GUI
const plotStats = {
  building: '',
  redraws: '',
  estimate: '',
  penLifts: '',
  drawn: '',
  travel: ''
}

;(async function main () {
  roofs = await loadRoofs()

  canvasSketch(({ render }) => {
    if (settings.randomize) plotStats.redraws = `${rollVariation()}`

    const gui = new GUI()
    const refreshGui = (g: any) => {
      g.__controllers.forEach((c: any) => c.updateDisplay())
      Object.keys(g.__folders).forEach(name => refreshGui(g.__folders[name]))
    }
    const reroll = () => {
      if (settings.randomize) {
        plotStats.redraws = `${rollVariation()}`
        refreshGui(gui)
      }
      render()
    }
    gui.add(settings, 'seed', 0, 9999).step(1).onChange(reroll)
    gui.add(settings, 'randomize').onChange(reroll)
    gui.add(settings, 'margin', 0, 2).step(0.01).onChange(render)
    gui.add(settings, 'lineWidthMM', 0.05, 2).step(0.01).onChange(render)

    const where = gui.addFolder('where')
    const siteController = where.add(settings, 'site', 0, getSites().length - 1).step(1).onChange(render)
    where.add(settings, 'siteMinHeight', 100, 1200).step(10).onChange(() => {
      // the list of sites changed size
      const count = getSites().length
      siteController.max(count - 1)
      if (settings.site >= count) settings.site = count - 1
      refreshGui(gui)
      render()
    })
    where.add(settings, 'siteDepth', 0, 1).step(0.01).onChange(render)
    where.add(settings, 'angle', 0, 359).step(1).onChange(render)
    where.add(settings, 'patchWidth', 300, 8000).step(100).onChange(render)
    where.add(settings, 'patchDepth', 300, 8000).step(100).onChange(render)
    where.add(plotStats, 'building').listen()
    where.open()

    const slices = gui.addFolder('slices')
    slices.add(settings, 'slices', 2, 300).step(1).onChange(render)
    slices.add(settings, 'heightScale', 0.1, 5).step(0.05).onChange(render)
    slices.add(settings, 'closeEnds').onChange(render)
    slices.add(settings, 'minPathMM', 0, 20).step(0.1).onChange(render)
    slices.open()

    const camera = gui.addFolder('camera')
    camera.add(settings, 'elevation', 0, 89).step(1).onChange(render)
    camera.add(settings, 'cameraDistance', 0.1, 20).step(0.1).onChange(render)
    camera.open()

    gui.add(settings, 'showFrame').onChange(render)

    const plot = gui.addFolder('plot estimate')
    plot.add(settings, 'maxMinutes', 1, 60).step(0.5).onChange(reroll)
    plot.add(plotStats, 'redraws').listen()
    plot.add(plotStats, 'estimate').listen()
    plot.add(plotStats, 'penLifts').listen()
    plot.add(plotStats, 'drawn').listen()
    plot.add(plotStats, 'travel').listen()
    plot.open()

    return (args: SketchArgs) => {
      const { context, viewportWidth, viewportHeight } = args
      const { stats } = getPlot()

      const site = getSites()[settings.site]
      plotStats.building = site ? `BIN ${site.bin}, ${Math.round(site.height)}ft` : 'none'
      const totalSeconds = Math.round(stats.seconds)
      const minutes = Math.floor(totalSeconds / 60)
      const seconds = totalSeconds % 60
      plotStats.estimate = `~${minutes}m ${seconds < 10 ? '0' : ''}${seconds}s`
      plotStats.penLifts = `${stats.lifts}`
      plotStats.drawn = `${stats.penDownM.toFixed(2)}m`
      plotStats.travel = `${stats.penUpM.toFixed(2)}m`
      console.log(`seed ${settings.seed}: ${plotStats.building}, ${stats.lifts} paths, ${plotStats.drawn} drawn, ${plotStats.travel} pen-up travel, ${plotStats.estimate}`)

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

async function loadRoofs (): Promise<Roofs> {
  const res = await fetch(ROOFS_URL)
  if (!res.ok) throw new Error(`couldn't load ${ROOFS_URL} - make it with resources/data/scripts/manhattan-roofs.js`)
  const data = new Float32Array(await res.arrayBuffer())
  if (data[0] !== ROOFS_MAGIC || data[1] !== ROOFS_VERSION) throw new Error(`unexpected format in ${ROOFS_URL}`)

  const count = data[4]
  const r: Roofs = {
    count,
    bin: new Float32Array(count),
    start: new Uint32Array(count),
    size: new Uint32Array(count),
    a: new Float32Array(count),
    b: new Float32Array(count),
    c: new Float32Array(count),
    minX: new Float32Array(count),
    minY: new Float32Array(count),
    maxX: new Float32Array(count),
    maxY: new Float32Array(count),
    data
  }
  let p = 5
  for (let i = 0; i < count; i++) {
    const n = data[p + 1]
    r.bin[i] = data[p]
    r.size[i] = n
    r.a[i] = data[p + 2]
    r.b[i] = data[p + 3]
    r.c[i] = data[p + 4]
    r.start[i] = p + 5
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (let j = 0; j < n; j++) {
      const x = data[p + 5 + j * 2]
      const y = data[p + 5 + j * 2 + 1]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    r.minX[i] = minX
    r.minY[i] = minY
    r.maxX[i] = maxX
    r.maxY[i] = maxY
    p += 5 + n * 2
  }
  console.log(`loaded ${count} roof parts`)
  return r
}

let cachedSites: Site[] = []
let cachedSitesKey = -1

// buildings at least siteMinHeight tall, in a stable order
function getSites (): Site[] {
  if (cachedSitesKey === settings.siteMinHeight) return cachedSites
  const byBin = new Map<number, { minX: number, minY: number, maxX: number, maxY: number, height: number }>()
  for (let i = 0; i < roofs.count; i++) {
    let height = -Infinity
    for (let j = 0; j < roofs.size[i]; j++) {
      const x = roofs.data[roofs.start[i] + j * 2]
      const y = roofs.data[roofs.start[i] + j * 2 + 1]
      height = Math.max(height, roofs.a[i] * x + roofs.b[i] * y + roofs.c[i])
    }
    const bin = roofs.bin[i]
    const b = byBin.get(bin)
    if (!b) {
      byBin.set(bin, { minX: roofs.minX[i], minY: roofs.minY[i], maxX: roofs.maxX[i], maxY: roofs.maxY[i], height })
    } else {
      b.minX = Math.min(b.minX, roofs.minX[i])
      b.minY = Math.min(b.minY, roofs.minY[i])
      b.maxX = Math.max(b.maxX, roofs.maxX[i])
      b.maxY = Math.max(b.maxY, roofs.maxY[i])
      b.height = Math.max(b.height, height)
    }
  }
  const sites: Site[] = []
  byBin.forEach((b, bin) => {
    if (b.height >= settings.siteMinHeight) {
      sites.push({ bin, x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, height: b.height })
    }
  })
  sites.sort((p, q) => p.bin - q.bin)
  cachedSites = sites
  cachedSitesKey = settings.siteMinHeight
  return sites
}

// ---------------------------------------------------------------------------
// Building the plot

type PlotStats = ReturnType<typeof estimatePlot>

// building is the slow part (and the budget check may build several draws per
// seed), so cache the result for the settings that produced it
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

// draw this seed's variation; if it would take longer than maxMinutes to plot,
// redraw it and keep the first draw that fits (or the fastest, if none do).
// Returns how many times it was redrawn.
function rollVariation (): number {
  let fastest = 0
  let fastestSeconds = Infinity
  for (let attempt = 0; attempt <= MAX_REDRAWS; attempt++) {
    applyVariation(settings.seed, attempt)
    const { seconds } = getPlot().stats
    if (seconds <= settings.maxMinutes * 60) return attempt
    if (seconds < fastestSeconds) {
      fastest = attempt
      fastestSeconds = seconds
    }
  }
  applyVariation(settings.seed, fastest)
  return fastest
}

// the plot's paths, in canvas pixels and plotting order
function buildPlot (): Line2D[] {
  const margin = settings.margin * PIXELS_PER_INCH
  const boxW = WIDTH - margin * 2
  const boxH = HEIGHT - margin * 2
  const out: Line2D[] = []

  const site = getSites()[settings.site]
  if (site) {
    const W = settings.patchWidth
    const D = settings.patchDepth
    const N = Math.max(1, Math.round(settings.slices))

    // plan axes: u runs along the slices (screen right), v away from the camera
    const theta = (settings.angle - GRID_ROTATION) * Math.PI / 180
    const ux = Math.cos(theta)
    const uy = Math.sin(theta)
    const vx = -uy
    const vy = ux
    // the middle of the front edge of the patch
    const originX = site.x - vx * settings.siteDepth * D
    const originY = site.y - vy * settings.siteDepth * D

    // 1. where each slice runs through a roof
    const vs: number[] = []
    for (let i = 0; i < N; i++) vs.push((i + 0.5) / N * D)
    const intervals = sliceRoofs(originX, originY, ux, uy, vx, vy, W, D, vs)

    // 2. the camera looks horizontally from cameraDistance in front of the patch,
    // so a slice at depth d is just scaled by 1 / d: x = u / d, y = (camH - h) / d
    const d0 = settings.cameraDistance * D
    const depths = vs.map(v => d0 + v)
    const camH = (d0 + D / 2) * Math.tan(settings.elevation * Math.PI / 180)
    const hs = settings.heightScale

    let minY = camH / depths[N - 1]
    for (let i = 0; i < N; i++) {
      let top = 0
      for (const iv of intervals[i]) top = Math.max(top, iv.A * iv.u0 + iv.B, iv.A * iv.u1 + iv.B)
      minY = Math.min(minY, (camH - top * hs) / depths[i])
    }
    const maxY = camH / depths[0]
    const halfX = W / 2 / depths[0]
    const scale = Math.min(boxW / (2 * halfX), boxH / (maxY - minY))
    const offX = margin + boxW / 2
    const offY = margin + boxH / 2 - scale * (minY + maxY) / 2

    // 3. sample each slice in screen columns, front to back, keeping the parts
    // that rise above everything drawn so far (the horizon)
    const columns = Math.ceil(WIDTH / COLUMN_PX) + 1
    const horizon = new Float32Array(columns).fill(Infinity)
    const minPathLength = settings.minPathMM * PIXELS_PER_MM

    for (let i = 0; i < N; i++) {
      const d = depths[i]
      const k0 = Math.max(0, Math.ceil((offX - scale * W / 2 / d) / COLUMN_PX))
      const k1 = Math.min(columns - 1, Math.floor((offX + scale * W / 2 / d) / COLUMN_PX))
      if (k1 <= k0) continue
      const count = k1 - k0 + 1

      // building height in each column
      const heights = new Float32Array(count)
      const uAt = (k: number) => (k * COLUMN_PX - offX) * d / scale
      for (const iv of intervals[i]) {
        const ka = Math.max(k0, Math.ceil((offX + scale * iv.u0 / d) / COLUMN_PX))
        const kb = Math.min(k1, Math.floor((offX + scale * iv.u1 / d) / COLUMN_PX))
        for (let k = ka; k <= kb; k++) {
          const h = iv.A * uAt(k) + iv.B
          if (h > heights[k - k0]) heights[k - k0] = h
        }
      }
      if (settings.closeEnds) {
        heights[0] = 0
        heights[count - 1] = 0
      }

      const ys = new Float32Array(count)
      for (let j = 0; j < count; j++) ys[j] = offY + scale * (camH - heights[j] * hs) / d

      for (const run of visibleRuns(ys, k0, horizon)) {
        const simplified = simplifyLine(run)
        if (getLineLength(simplified) >= minPathLength) out.push(simplified)
      }

      for (let j = 0; j < count; j++) {
        if (ys[j] < horizon[k0 + j]) horizon[k0 + j] = ys[j]
      }
    }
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

// For each slice (a line across the patch at depth v), the stretches where it
// runs through a roof part, in patch coordinates (u along the slice, from -W/2 to W/2)
function sliceRoofs (
  originX: number, originY: number,
  ux: number, uy: number, vx: number, vy: number,
  W: number, D: number, vs: number[]
): Interval[][] {
  // the patch's bounding box in plan
  const corners = [[-W / 2, 0], [W / 2, 0], [-W / 2, D], [W / 2, D]].map(([u, v]) => [
    originX + ux * u + vx * v,
    originY + uy * u + vy * v
  ])
  const minX = Math.min(...corners.map(c => c[0]))
  const maxX = Math.max(...corners.map(c => c[0]))
  const minY = Math.min(...corners.map(c => c[1]))
  const maxY = Math.max(...corners.map(c => c[1]))

  const result: Interval[][] = vs.map(() => [])
  const pu: number[] = []
  const pv: number[] = []
  const crossings: number[] = []

  for (let p = 0; p < roofs.count; p++) {
    if (roofs.maxX[p] < minX || roofs.minX[p] > maxX || roofs.maxY[p] < minY || roofs.minY[p] > maxY) continue

    // into patch coordinates
    const n = roofs.size[p]
    let vMin = Infinity
    let vMax = -Infinity
    pu.length = 0
    pv.length = 0
    for (let j = 0; j < n; j++) {
      const dx = roofs.data[roofs.start[p] + j * 2] - originX
      const dy = roofs.data[roofs.start[p] + j * 2 + 1] - originY
      const v = dx * vx + dy * vy
      pu.push(dx * ux + dy * uy)
      pv.push(v)
      vMin = Math.min(vMin, v)
      vMax = Math.max(vMax, v)
    }
    // the height plane in patch coordinates: h = A * u + Bv * v + C
    const a = roofs.a[p]
    const b = roofs.b[p]
    const A = a * ux + b * uy
    const Bv = a * vx + b * vy
    const C = a * originX + b * originY + roofs.c[p]

    for (let i = 0; i < vs.length; i++) {
      const v = vs[i]
      if (v < vMin || v > vMax) continue
      crossings.length = 0
      for (let j = 0, k = n - 1; j < n; k = j++) {
        if ((pv[j] > v) !== (pv[k] > v)) {
          crossings.push(pu[k] + (v - pv[k]) * (pu[j] - pu[k]) / (pv[j] - pv[k]))
        }
      }
      crossings.sort((x, y) => x - y)
      for (let j = 0; j + 1 < crossings.length; j += 2) {
        const u0 = Math.max(-W / 2, crossings[j])
        const u1 = Math.min(W / 2, crossings[j + 1])
        if (u1 > u0) result[i].push({ u0, u1, A, B: Bv * v + C })
      }
    }
  }
  return result
}

// the parts of a slice (screen y per column, starting at column k0) that are
// above the horizon, as polylines
function visibleRuns (ys: Float32Array, k0: number, horizon: Float32Array): Line2D[] {
  const runs: Line2D[] = []
  let run: Line2D | null = null
  let prevGap = 0
  for (let j = 0; j < ys.length; j++) {
    const k = k0 + j
    const x = k * COLUMN_PX
    const gap = ys[j] - (horizon[k] - HORIZON_EPS_PX) // < 0 means visible
    const visible = gap < 0
    if (j > 0 && visible !== (prevGap < 0)) {
      // crosses the horizon between this column and the last: find where
      // (where the horizon is still unset, cut at the visible column)
      const t = isFinite(gap) && isFinite(prevGap) ? prevGap / (prevGap - gap) : (visible ? 1 : 0)
      const pt: vec2 = [x - COLUMN_PX * (1 - t), ys[j - 1] + (ys[j] - ys[j - 1]) * t]
      if (run) {
        if (t > 0) run.push(pt)
        runs.push(run)
        run = null
      } else if (t < 1) {
        run = [pt]
      }
    }
    if (visible) {
      if (!run) run = []
      run.push([x, ys[j]])
    }
    prevGap = gap
  }
  if (run) runs.push(run)
  return runs.filter(r => r.length > 1)
}

// drops points that sit on the line between their neighbors
function simplifyLine (line: Line2D): Line2D {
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
    if (dist > SIMPLIFY_PX) out.push(b)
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
