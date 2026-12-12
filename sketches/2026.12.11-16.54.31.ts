// Topographic contour study for ptpx 2026: miniatures sweeping one setting
// (copied from 2026.12.11-15.58.42)
import * as optimizePathOrder from '../plots/optimize-path-order'
import * as canvasSketch from 'canvas-sketch'
import * as random from 'canvas-sketch-util/random'
import { GUI } from 'dat-gui'
import { vec2, vec3, mat4 } from 'gl-matrix'

/**
 * Contour lines (marching squares) of a domain-warped fBm noise field, with
 * alternating bands hatched, draped over the field as a heightmap and viewed
 * in perspective with hidden-line removal.
 *
 * The card holds a grid of miniatures that share every setting except one,
 * which is swept from sweepFrom to sweepTo (left to right, top to bottom).
 *
 * Everything is built in "plan" space first (a flat map, in mm, where each
 * point also carries its field height), then lifted into 3D, projected, and
 * clipped against a z-buffer of the terrain.
 *
 * Possible next steps:
 * - tonal hatching: denser / cross-hatched bands at higher (or lower) elevations
 * - a "skirt" down the sides so the terrain reads as a cut-out block
 * - a sea level: flatten everything below some height
 * - second pen color for the hatching
 * - simplify paths (RDP) to keep the SVGs small
 */

const PLOTNAME = '2026.12.11-16.54.31'

const MM_PER_INCH = 25.4
const PIXELS_PER_INCH = 200
const WIDTH = 6 * PIXELS_PER_INCH
const HEIGHT = 4 * PIXELS_PER_INCH
const PIXELS_PER_MM = PIXELS_PER_INCH / MM_PER_INCH
const PIXELS_PER_CM = PIXELS_PER_MM * 10

// how much closer than the terrain a line point can be and still count as
// visible (relative to its depth)
const HIDDEN_LINE_BIAS = 0.002

// how far (in mm) a hatch-linking connector may stray from the contour it follows
const LINK_TOLERANCE_MM = 0.15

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

  // the field
  noiseScale: 1.1, // noise frequency across the short side of the terrain
  octaves: 3,
  warp: 0.8, // domain-warp strength
  falloff: 0.8, // pulls the field down toward the edges (island-like when > 0)
  planAspect: 1.3, // width / depth of the terrain patch

  // the contours
  levels: 18,
  cellSizeMM: 0.5, // marching squares (and z-buffer mesh) resolution

  // hatching
  hatch: true,
  hatchEvery: 2, // hatch every Nth band between contours
  hatchPhase: 0, // which band in each group of N gets hatched
  hatchSpacingMM: 0.9,
  hatchAngle: 45,
  hatchLinkMM: 3, // join neighboring hatch lines into zigzags (fewer pen lifts); 0 = off

  // the camera
  tilt: 55, // 0 = looking straight down
  yaw: 0,
  fov: 35,
  cameraDistance: 2, // in multiples of the terrain's diagonal
  relief: 0.4, // height of the terrain as a fraction of its short side

  outline: true, // draw the edges of the terrain patch
  minPathMM: 1, // drop fragments shorter than this
  showFrame: false,

  // the miniatures
  cols: 3,
  rows: 2,
  gutter: 0.25, // space between neighboring miniatures (in inches), measured between their drawn extents
  sameScale: true, // draw every miniature at the same scale (otherwise each fills its cell)
  sweepParam: 'yaw', // the one setting that changes from miniature to miniature (see SWEEPS)
  sweepFrom: -60,
  sweepTo: 60
}

type SettingName = keyof typeof settings

// When `randomize` is on, changing the seed draws each of these settings from
// [min, max] (rounded to step). The sliders then show the drawn values and can
// still be tweaked. Each setting gets its own random stream, so editing one
// range doesn't reshuffle the others.
const VARIATION: Partial<Record<SettingName, [number, number, number]>> = {
  noiseScale: [0.5, 1.0, 0.01], // broader than the single-terrain sketch: the miniatures are small
  warp: [0.3, 1.4, 0.01],
  falloff: [0.3, 1.2, 0.01],
  planAspect: [1.0, 1.6, 0.01],
  levels: [8, 14, 1],
  hatchEvery: [2, 3, 1],
  hatchSpacingMM: [0.8, 1.3, 0.05],
  hatchAngle: [0, 179, 1],
  tilt: [40, 65, 1],
  relief: [0.3, 0.5, 0.01]
}

// Settings that can be swept across the miniatures, with the range each one
// starts from when picked in the GUI. (The sweep overrides any per-seed draw
// of the same setting.)
const SWEEPS: { [name: string]: [number, number] } = {
  tilt: [0, 60],
  relief: [0, 0.5],
  levels: [6, 24],
  noiseScale: [0.6, 1.6],
  warp: [0, 1.5],
  falloff: [0, 1.5],
  octaves: [1, 4],
  planAspect: [0.8, 2],
  hatchSpacingMM: [0.8, 2],
  hatchAngle: [0, 135],
  yaw: [-30, 30],
  fov: [10, 70]
}
const INTEGER_SETTINGS = ['levels', 'octaves', 'hatchEvery', 'hatchPhase']

function sweepValues (): number[] {
  const count = settings.cols * settings.rows
  const values: number[] = []
  for (let i = 0; i < count; i++) {
    const t = count > 1 ? i / (count - 1) : 0
    const value = settings.sweepFrom + (settings.sweepTo - settings.sweepFrom) * t
    values.push(INTEGER_SETTINGS.indexOf(settings.sweepParam) >= 0 ? Math.round(value) : value)
  }
  return values
}

// run fn with one setting temporarily overridden
function withSetting<T> (name: string, value: number, fn: () => T): T {
  const s = settings as any
  const previous = s[name]
  s[name] = value
  try {
    return fn()
  } finally {
    s[name] = previous
  }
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
  // which band gets hatched depends on how many bands are in a group
  settings.hatchPhase = draw('hatchPhase', [0, settings.hatchEvery - 1, 1])
}

type Line2D = vec2[]
type PlanPoint = vec3 // [u, v, height] - u, v are plan-space mm
type PlanLine = PlanPoint[]
type Projector = (p: PlanPoint) => vec3 // -> [screen x, screen y, 1 / depth]

type Grid = {
  cols: number
  rows: number
  x0: number
  y0: number
  width: number
  depth: number
  cellW: number
  cellH: number
  values: Float32Array // (cols + 1) * (rows + 1) samples, row-major
  min: number
  max: number
}

type SketchArgs = { context: CanvasRenderingContext2D, viewportWidth: number, viewportHeight: number }

let lines: Line2D[] = []

// read-only readout in the GUI
const plotStats = {
  redraws: '',
  estimate: '',
  penLifts: '',
  drawn: '',
  travel: ''
}

;(async function main () {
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

    const field = gui.addFolder('field')
    field.add(settings, 'noiseScale', 0.1, 8).step(0.01).onChange(render)
    field.add(settings, 'octaves', 1, 8).step(1).onChange(render)
    field.add(settings, 'warp', 0, 4).step(0.01).onChange(render)
    field.add(settings, 'falloff', 0, 4).step(0.01).onChange(render)
    field.add(settings, 'planAspect', 0.5, 3).step(0.01).onChange(render)
    field.open()

    const contours = gui.addFolder('contours')
    contours.add(settings, 'levels', 1, 100).step(1).onChange(render)
    contours.add(settings, 'cellSizeMM', 0.2, 5).step(0.05).onChange(render)
    contours.add(settings, 'outline').onChange(render)
    contours.add(settings, 'minPathMM', 0, 20).step(0.1).onChange(render)
    contours.open()

    const hatching = gui.addFolder('hatching')
    hatching.add(settings, 'hatch').onChange(render)
    hatching.add(settings, 'hatchEvery', 1, 6).step(1).onChange(render)
    hatching.add(settings, 'hatchPhase', 0, 5).step(1).onChange(render)
    hatching.add(settings, 'hatchSpacingMM', 0.3, 5).step(0.05).onChange(render)
    hatching.add(settings, 'hatchAngle', 0, 180).step(1).onChange(render)
    hatching.add(settings, 'hatchLinkMM', 0, 10).step(0.1).onChange(render)
    hatching.open()

    const camera = gui.addFolder('camera')
    camera.add(settings, 'tilt', 0, 85).step(1).onChange(render)
    camera.add(settings, 'yaw', -180, 180).step(1).onChange(render)
    camera.add(settings, 'fov', 5, 90).step(1).onChange(render)
    camera.add(settings, 'cameraDistance', 0.8, 10).step(0.01).onChange(render)
    camera.add(settings, 'relief', 0, 1).step(0.01).onChange(render)
    camera.open()

    gui.add(settings, 'showFrame').onChange(render)

    const sweep = gui.addFolder('sweep')
    sweep.add(settings, 'sweepParam', Object.keys(SWEEPS)).onChange(() => {
      [settings.sweepFrom, settings.sweepTo] = SWEEPS[settings.sweepParam]
      refreshGui(gui)
      reroll()
    })
    sweep.add(settings, 'sweepFrom').step(0.01).onChange(reroll)
    sweep.add(settings, 'sweepTo').step(0.01).onChange(reroll)
    sweep.add(settings, 'cols', 1, 6).step(1).onChange(reroll)
    sweep.add(settings, 'rows', 1, 6).step(1).onChange(reroll)
    sweep.add(settings, 'gutter', 0, 1).step(0.01).onChange(reroll)
    sweep.add(settings, 'sameScale').onChange(reroll)
    sweep.open()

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

      const totalSeconds = Math.round(stats.seconds)
      const minutes = Math.floor(totalSeconds / 60)
      const seconds = totalSeconds % 60
      plotStats.estimate = `~${minutes}m ${seconds < 10 ? '0' : ''}${seconds}s`
      plotStats.penLifts = `${stats.lifts}`
      plotStats.drawn = `${stats.penDownM.toFixed(2)}m`
      plotStats.travel = `${stats.penUpM.toFixed(2)}m`
      console.log(`seed ${settings.seed}: ${stats.lifts} paths, ${plotStats.drawn} drawn, ${plotStats.travel} pen-up travel, ${plotStats.estimate}`)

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

// the whole card's paths, in canvas pixels and plotting order
//
// The miniatures are laid out by their drawn extents: each column is as wide as
// its widest miniature and each row as tall as its tallest, with exactly
// `gutter` between them. That grid is scaled to fit inside the margins and
// centered on the card (so the space to the card's edges may differ), and each
// miniature is pushed toward the middle of the card within its slot so the gaps
// between neighbors stay exactly `gutter`.
function buildPlot (): Line2D[] {
  const margin = settings.margin * PIXELS_PER_INCH
  const gutter = settings.gutter * PIXELS_PER_INCH
  const { cols, rows, sweepParam } = settings
  const boxW = WIDTH - margin * 2
  const boxH = HEIGHT - margin * 2
  // a nominal cell, used to size each terrain's plan (so mm settings stay roughly mm on paper)
  const cellW = (boxW - gutter * (cols - 1)) / cols
  const cellH = (boxH - gutter * (rows - 1)) / rows

  // 1. measure each miniature: its projected size at scale 1, or (without
  //    sameScale) after first scaling it to fill a nominal cell
  const values = sweepValues()
  const sizes = values.map(value => withSetting(sweepParam, value, () => {
    const camera = makeCamera(terrainGrid(cellW))
    const w = camera.maxX - camera.minX
    const h = camera.maxY - camera.minY
    const base = settings.sameScale ? 1 : Math.min(cellW / w, cellH / h)
    return { w: w * base, h: h * base, base }
  }))

  // 2. column widths and row heights, and the scale that fits the grid on the card
  const colW: number[] = []
  const rowH: number[] = []
  sizes.forEach((size, i) => {
    const c = i % cols
    const r = Math.floor(i / cols)
    colW[c] = Math.max(colW[c] || 0, size.w)
    rowH[r] = Math.max(rowH[r] || 0, size.h)
  })
  const sum = (arr: number[]) => arr.reduce((a, b) => a + b, 0)
  const scale = Math.min((boxW - gutter * (cols - 1)) / sum(colW), (boxH - gutter * (rows - 1)) / sum(rowH))
  const gridX = margin + (boxW - (sum(colW) * scale + gutter * (cols - 1))) / 2
  const gridY = margin + (boxH - (sum(rowH) * scale + gutter * (rows - 1))) / 2

  // 3. place and build each one
  const out: Line2D[] = []
  values.forEach((value, i) => {
    const c = i % cols
    const r = Math.floor(i / cols)
    const slotX = gridX + sum(colW.slice(0, c)) * scale + gutter * c
    const slotY = gridY + sum(rowH.slice(0, r)) * scale + gutter * r
    const w = sizes[i].w * scale
    const h = sizes[i].h * scale
    // 1 = hug the right/bottom of the slot, 0 = the left/top (the middle row/column centers)
    const alignX = cols > 1 ? 1 - c / (cols - 1) : 0.5
    const alignY = rows > 1 ? 1 - r / (rows - 1) : 0.5
    const centerX = slotX + (colW[c] * scale - w) * alignX + w / 2
    const centerY = slotY + (rowH[r] * scale - h) * alignY + h / 2
    out.push(...withSetting(sweepParam, value, () => buildTerrain(cellW, sizes[i].base * scale, centerX, centerY)))
  })

  if (settings.showFrame) {
    out.push([
      [margin, margin],
      [WIDTH - margin, margin],
      [WIDTH - margin, HEIGHT - margin],
      [margin, HEIGHT - margin],
      [margin, margin]
    ])
  }

  // put the paths in plotting order so the estimate (and the export) use it
  return optimizePathOrder(out, false) as Line2D[]
}

// plan space is in mm, sized so that looking straight down roughly fills the box
function terrainGrid (boxW: number): Grid {
  const planW = boxW / PIXELS_PER_MM
  return getGrid(planW, planW / settings.planAspect)
}

// one terrain: its camera view scaled by `scale` and centered on (centerX, centerY)
// (canvas pixels); its plan is sized from a nominal cell width
function buildTerrain (cellW: number, scale: number, centerX: number, centerY: number): Line2D[] {
  const grid = terrainGrid(cellW)

  // 1. lines on the (flat) map
  const planLines: PlanLine[] = []
  for (let k = 0; k < settings.levels; k++) {
    planLines.push(...traceContour(grid, contourLevel(grid, k)))
  }
  if (settings.hatch) planLines.push(...generateHatching(grid))
  if (settings.outline) planLines.push(gridOutline(grid))

  // 2. lift onto the terrain, project, and remove hidden lines
  const project = placeCamera(makeCamera(grid), scale, centerX, centerY)
  const zbuf = rasterizeGrid(grid, project, WIDTH, HEIGHT)

  const out: Line2D[] = []
  const minPathLength = settings.minPathMM * PIXELS_PER_MM
  for (const planLine of planLines) {
    for (const line of clipHidden(planLine, project, zbuf, WIDTH, HEIGHT)) {
      if (getLineLength(line) >= minPathLength) out.push(line)
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// The field

function fbm (rand: any, x: number, y: number, octaves: number): number {
  let sum = 0
  let amp = 1
  let freq = 1
  let norm = 0
  for (let o = 0; o < octaves; o++) {
    sum += amp * rand.noise2D(x * freq, y * freq)
    norm += amp
    amp *= 0.5
    freq *= 2
  }
  return sum / norm
}

function sampleField (rand: any, nx: number, ny: number): number {
  // nx, ny are centered and normalized so the short side spans [-0.5, 0.5]
  const px = nx * settings.noiseScale
  const py = ny * settings.noiseScale
  const qx = fbm(rand, px + 5.2, py + 1.3, settings.octaves)
  const qy = fbm(rand, px + 1.7, py + 9.2, settings.octaves)
  const value = fbm(rand, px + settings.warp * qx, py + settings.warp * qy, settings.octaves)
  const r = Math.hypot(nx, ny) * 2 // 1 at the middle of the short edges
  return value - settings.falloff * r * r
}

// sampling the field is the slow part, so only redo it when a field param changes
// (keeps a few grids, since sweeping a field setting needs one per miniature)
const gridCache = new Map<string, Grid>()

function getGrid (width: number, depth: number): Grid {
  const key = JSON.stringify([
    width, depth,
    settings.seed, settings.noiseScale, settings.octaves, settings.warp, settings.falloff, settings.cellSizeMM
  ])
  const cached = gridCache.get(key)
  if (cached) return cached

  const rand = random.createRandom(settings.seed)
  const cols = Math.max(1, Math.round(width / settings.cellSizeMM))
  const rows = Math.max(1, Math.round(depth / settings.cellSizeMM))
  const cellW = width / cols
  const cellH = depth / rows
  const x0 = -width / 2
  const y0 = -depth / 2
  const shortSide = Math.min(width, depth)

  const values = new Float32Array((cols + 1) * (rows + 1))
  let min = Infinity
  let max = -Infinity
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) {
      const v = sampleField(rand, (x0 + i * cellW) / shortSide, (y0 + j * cellH) / shortSide)
      values[j * (cols + 1) + i] = v
      if (v < min) min = v
      if (v > max) max = v
    }
  }

  const grid = { cols, rows, x0, y0, width, depth, cellW, cellH, values, min, max }
  if (gridCache.size >= 16) gridCache.clear()
  gridCache.set(key, grid)
  return grid
}

// bilinear interpolation of the sampled field at plan position (u, v)
function heightAt (grid: Grid, u: number, v: number): number {
  const { cols, rows, values, x0, y0, cellW, cellH } = grid
  const fi = Math.min(Math.max((u - x0) / cellW, 0), cols)
  const fj = Math.min(Math.max((v - y0) / cellH, 0), rows)
  const i = Math.min(Math.floor(fi), cols - 1)
  const j = Math.min(Math.floor(fj), rows - 1)
  const tx = fi - i
  const ty = fj - j
  const stride = cols + 1
  const a = values[j * stride + i]
  const b = values[j * stride + i + 1]
  const c = values[(j + 1) * stride + i]
  const d = values[(j + 1) * stride + i + 1]
  return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty
}

// the bands between contours: band k sits between contour k - 1 and contour k
function bandAt (grid: Grid, u: number, v: number): number {
  const t = (heightAt(grid, u, v) - grid.min) / (grid.max - grid.min)
  return Math.floor(t * settings.levels + 0.5)
}

// ---------------------------------------------------------------------------
// Marching squares
//
// Every segment endpoint sits on a grid edge, so segments are stitched into
// polylines by matching edge ids exactly (no distance thresholds needed).
//
// Edge ids: horizontal edge (i, j) -> j * cols + i
//           vertical edge (i, j)   -> cols * (rows + 1) + j * (cols + 1) + i

const T = 0
const R = 1
const B = 2
const L = 3

// corner bits: top-left = 8, top-right = 4, bottom-right = 2, bottom-left = 1
// (cases 5 and 10 are saddles and are resolved using the cell's center value)
const CASES: number[][][] = [
  [],
  [[L, B]],
  [[B, R]],
  [[L, R]],
  [[T, R]],
  [],
  [[T, B]],
  [[L, T]],
  [[L, T]],
  [[T, B]],
  [],
  [[T, R]],
  [[L, R]],
  [[B, R]],
  [[L, B]],
  []
]
const SADDLE_A = [[L, T], [B, R]]
const SADDLE_B = [[T, R], [L, B]]

function traceContour (grid: Grid, level: number): PlanLine[] {
  const { cols, rows, values } = grid
  const stride = cols + 1
  const hCount = cols * (rows + 1)

  const segA: number[] = []
  const segB: number[] = []
  const edgeToSegs = new Map<number, number[]>()
  const addToEdge = (edge: number, seg: number) => {
    const list = edgeToSegs.get(edge)
    if (list) list.push(seg)
    else edgeToSegs.set(edge, [seg])
  }

  const cellEdges = [0, 0, 0, 0]
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const tl = values[j * stride + i]
      const tr = values[j * stride + i + 1]
      const br = values[(j + 1) * stride + i + 1]
      const bl = values[(j + 1) * stride + i]
      const c = (tl >= level ? 8 : 0) | (tr >= level ? 4 : 0) | (br >= level ? 2 : 0) | (bl >= level ? 1 : 0)
      if (c === 0 || c === 15) continue

      let pairs = CASES[c]
      if (c === 5 || c === 10) {
        const centerAbove = (tl + tr + br + bl) / 4 >= level
        pairs = (c === 5) === centerAbove ? SADDLE_A : SADDLE_B
      }

      cellEdges[T] = j * cols + i
      cellEdges[B] = (j + 1) * cols + i
      cellEdges[L] = hCount + j * stride + i
      cellEdges[R] = hCount + j * stride + i + 1

      for (const [e1, e2] of pairs) {
        const seg = segA.length
        segA.push(cellEdges[e1])
        segB.push(cellEdges[e2])
        addToEdge(cellEdges[e1], seg)
        addToEdge(cellEdges[e2], seg)
      }
    }
  }

  const used = new Uint8Array(segA.length)
  const nextSeg = (edge: number): number => {
    for (const seg of edgeToSegs.get(edge)!) {
      if (!used[seg]) return seg
    }
    return -1
  }
  const otherEnd = (seg: number, edge: number) => segA[seg] === edge ? segB[seg] : segA[seg]

  const paths: PlanLine[] = []
  for (let s0 = 0; s0 < segA.length; s0++) {
    if (used[s0]) continue
    used[s0] = 1

    // walk forward from one end, then backward from the other
    // (closed loops come back around to their first edge on the forward walk)
    const forward = [segA[s0], segB[s0]]
    let edge = segB[s0]
    let seg: number
    while ((seg = nextSeg(edge)) !== -1) {
      used[seg] = 1
      edge = otherEnd(seg, edge)
      forward.push(edge)
    }
    const backward: number[] = []
    edge = segA[s0]
    while ((seg = nextSeg(edge)) !== -1) {
      used[seg] = 1
      edge = otherEnd(seg, edge)
      backward.push(edge)
    }

    const edges = backward.reverse().concat(forward)
    paths.push(edges.map(id => edgePoint(grid, id, level)))
  }
  return paths
}

function edgePoint (grid: Grid, id: number, level: number): PlanPoint {
  const { cols, rows, values, x0, y0, cellW, cellH } = grid
  const stride = cols + 1
  const hCount = cols * (rows + 1)
  if (id < hCount) {
    const j = Math.floor(id / cols)
    const i = id % cols
    const a = values[j * stride + i]
    const b = values[j * stride + i + 1]
    const t = (level - a) / (b - a)
    return [x0 + (i + t) * cellW, y0 + j * cellH, level]
  }
  const k = id - hCount
  const j = Math.floor(k / stride)
  const i = k % stride
  const a = values[j * stride + i]
  const b = values[(j + 1) * stride + i]
  const t = (level - a) / (b - a)
  return [x0 + i * cellW, y0 + (j + t) * cellH, level]
}

// ---------------------------------------------------------------------------
// Hatching
//
// Parallel lines across the whole map, kept only where they pass through a
// hatched band. Band crossings are found by bisection so the hatch lines end
// right on the contour lines.
//
// Then, to save pen lifts, neighboring hatch segments that end on the same
// contour (or map edge) are joined into zigzags. The connector runs along the
// contour, which gets drawn anyway, so it's (nearly) invisible.

// what a hatch segment's endpoint sits on: contour k (k >= 0), a map edge, or unknown
const TAG_UNKNOWN = -1
const edgeTag = (side: number) => -2 - side // sides 0-3 -> tags -2 to -5

type HatchSegment = { pts: PlanLine, startTag: number, endTag: number }

function contourLevel (grid: Grid, k: number): number {
  return grid.min + (grid.max - grid.min) * (k + 0.5) / settings.levels
}

// approximate plan-space distance from (u, v) to the nearest point at height `level`
function distanceToLevel (grid: Grid, u: number, v: number, level: number): number {
  const e = grid.cellW / 2
  const gx = (heightAt(grid, u + e, v) - heightAt(grid, u - e, v)) / (2 * e)
  const gy = (heightAt(grid, u, v + e) - heightAt(grid, u, v - e)) / (2 * e)
  return Math.abs(heightAt(grid, u, v) - level) / Math.max(Math.hypot(gx, gy), 1e-9)
}

function generateHatching (grid: Grid): PlanLine[] {
  const segmentsByLine = generateHatchSegments(grid)
  if (settings.hatchLinkMM <= 0) return flatten(segmentsByLine).map(seg => seg.pts)
  return linkHatchSegments(grid, segmentsByLine)
}

function generateHatchSegments (grid: Grid): HatchSegment[][] {
  const { x0, y0, width, depth, cellW } = grid
  const x1 = x0 + width
  const y1 = y0 + depth
  const spacing = settings.hatchSpacingMM
  const every = settings.hatchEvery
  const phase = settings.hatchPhase % every
  const step = cellW
  const sideEps = 1e-6 * (width + depth)
  const sideOf = (p: PlanPoint) => {
    if (Math.abs(p[0] - x0) < sideEps) return 0
    if (Math.abs(p[0] - x1) < sideEps) return 1
    if (Math.abs(p[1] - y0) < sideEps) return 2
    if (Math.abs(p[1] - y1) < sideEps) return 3
    return -1
  }
  const mapEdgeTag = (p: PlanPoint) => {
    const side = sideOf(p)
    return side >= 0 ? edgeTag(side) : TAG_UNKNOWN
  }

  const theta = settings.hatchAngle * Math.PI / 180
  const dx = Math.cos(theta)
  const dy = Math.sin(theta)
  const nx = -dy
  const ny = dx

  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
  const offsets = corners.map(c => c[0] * nx + c[1] * ny)
  const tMin = Math.min(...offsets)
  const tMax = Math.max(...offsets)

  // one entry per hatch line (even if empty) so neighboring lines stay adjacent
  const segmentsByLine: HatchSegment[][] = []
  for (let t = Math.ceil(tMin / spacing) * spacing; t <= tMax; t += spacing) {
    const lineSegments: HatchSegment[] = []
    segmentsByLine.push(lineSegments)

    // the line is p(s) = n * t + d * s: clip s to the map rectangle (slab method)
    let sEnter = -Infinity
    let sExit = Infinity
    const ox = nx * t
    const oy = ny * t
    for (const [o, d, lo, hi] of [[ox, dx, x0, x1], [oy, dy, y0, y1]]) {
      if (Math.abs(d) < 1e-9) {
        if (o < lo || o > hi) sExit = -Infinity
        continue
      }
      const s1 = (lo - o) / d
      const s2 = (hi - o) / d
      sEnter = Math.max(sEnter, Math.min(s1, s2))
      sExit = Math.min(sExit, Math.max(s1, s2))
    }
    if (sExit <= sEnter) continue

    const pointAt = (s: number): PlanPoint => {
      const u = ox + dx * s
      const v = oy + dy * s
      return [u, v, heightAt(grid, u, v)]
    }
    const bandAtS = (s: number) => bandAt(grid, ox + dx * s, oy + dy * s)
    const isHatched = (s: number) => {
      const band = bandAtS(s)
      return ((band % every) + every) % every === phase
    }

    const n = Math.max(1, Math.ceil((sExit - sEnter) / step))
    let current: HatchSegment | null = null
    let prevS = sEnter
    let prevIn = isHatched(sEnter)
    if (prevIn) {
      const start = pointAt(sEnter)
      current = { pts: [start], startTag: mapEdgeTag(start), endTag: TAG_UNKNOWN }
    }
    for (let k = 1; k <= n; k++) {
      const s = sEnter + (sExit - sEnter) * k / n
      const inside = isHatched(s)
      if (inside !== prevIn) {
        let a = prevS
        let b = s
        for (let iter = 0; iter < 10; iter++) {
          const m = (a + b) / 2
          if (isHatched(m) === prevIn) a = m
          else b = m
        }
        const boundary = pointAt((a + b) / 2)
        // band k and band k + 1 are separated by contour k
        const bandA = bandAtS(a)
        const bandB = bandAtS(b)
        const tag = Math.abs(bandA - bandB) === 1 ? Math.min(bandA, bandB) : TAG_UNKNOWN
        if (current) {
          current.pts.push(boundary)
          current.endTag = tag
          lineSegments.push(current)
          current = null
        } else {
          current = { pts: [boundary], startTag: tag, endTag: TAG_UNKNOWN }
        }
      }
      if (inside) current!.pts.push(pointAt(s))
      prevS = s
      prevIn = inside
    }
    if (current) {
      current.endTag = mapEdgeTag(current.pts[current.pts.length - 1])
      lineSegments.push(current)
    }
  }
  return segmentsByLine
}

function linkHatchSegments (grid: Grid, segmentsByLine: HatchSegment[][]): PlanLine[] {
  const used = segmentsByLine.map(segments => segments.map(() => false))

  // the connector must hug the boundary it runs along
  const connectorOK = (a: PlanPoint, b: PlanPoint, tag: number) => {
    if (tag <= edgeTag(0)) return true // along a map edge: the connector is the edge itself
    const level = contourLevel(grid, tag)
    for (const t of [0.25, 0.5, 0.75]) {
      const u = a[0] + (b[0] - a[0]) * t
      const v = a[1] + (b[1] - a[1]) * t
      if (distanceToLevel(grid, u, v, level) > LINK_TOLERANCE_MM) return false
    }
    return true
  }

  const out: PlanLine[] = []
  for (let li = 0; li < segmentsByLine.length; li++) {
    for (let si = 0; si < segmentsByLine[li].length; si++) {
      if (used[li][si]) continue
      used[li][si] = true
      const first = segmentsByLine[li][si]
      const chain = first.pts.slice()
      let endTag = first.endTag

      // keep stepping to the next hatch line while there's a segment to zigzag onto
      for (let lj = li + 1; lj < segmentsByLine.length && endTag !== TAG_UNKNOWN; lj++) {
        const end = chain[chain.length - 1]
        let best: HatchSegment | null = null
        let bestIdx = -1
        let bestReversed = false
        let bestDist = settings.hatchLinkMM
        for (let idx = 0; idx < segmentsByLine[lj].length; idx++) {
          if (used[lj][idx]) continue
          const candidate = segmentsByLine[lj][idx]
          const ends: [PlanPoint, number, boolean][] = [
            [candidate.pts[0], candidate.startTag, false],
            [candidate.pts[candidate.pts.length - 1], candidate.endTag, true]
          ]
          for (const [p, tag, reversed] of ends) {
            if (tag !== endTag) continue
            const d = Math.hypot(p[0] - end[0], p[1] - end[1])
            if (d < bestDist && connectorOK(end, p, tag)) {
              best = candidate
              bestIdx = idx
              bestReversed = reversed
              bestDist = d
            }
          }
        }
        if (!best) break
        const next = best
        used[lj][bestIdx] = true
        chain.push(...(bestReversed ? next.pts.slice().reverse() : next.pts))
        endTag = bestReversed ? next.startTag : next.endTag
      }
      out.push(chain)
    }
  }
  return out
}

function gridOutline (grid: Grid): PlanLine {
  const { cols, rows, values, x0, y0, cellW, cellH } = grid
  const at = (i: number, j: number): PlanPoint => [x0 + i * cellW, y0 + j * cellH, values[j * (cols + 1) + i]]
  const pts: PlanLine = []
  for (let i = 0; i <= cols; i++) pts.push(at(i, 0))
  for (let j = 1; j <= rows; j++) pts.push(at(cols, j))
  for (let i = cols - 1; i >= 0; i--) pts.push(at(i, rows))
  for (let j = rows - 1; j >= 0; j--) pts.push(at(0, j))
  return pts
}

// ---------------------------------------------------------------------------
// Camera + hidden-line removal

// a camera's view of the terrain (before placing it on the canvas), and the extents of that view
type Camera = { raw: Projector, minX: number, minY: number, maxX: number, maxY: number }

function makeCamera (grid: Grid): Camera {
  const deg = Math.PI / 180
  const elev = (90 - settings.tilt) * deg
  const yaw = settings.yaw * deg
  const dist = settings.cameraDistance * Math.hypot(grid.width, grid.depth)

  // camera orbits the center of the map; plan v (map "down") points toward the viewer
  const eye = vec3.fromValues(
    dist * Math.sin(yaw) * Math.cos(elev),
    dist * Math.sin(elev),
    dist * Math.cos(yaw) * Math.cos(elev)
  )
  const up = vec3.fromValues(
    -Math.sin(yaw) * Math.sin(elev),
    Math.cos(elev),
    -Math.cos(yaw) * Math.sin(elev)
  )
  const view = mat4.lookAt(mat4.create(), eye, [0, 0, 0], up)
  const f = 1 / Math.tan(settings.fov * deg / 2)
  const range = Math.max(grid.max - grid.min, 1e-9)
  const reliefScale = settings.relief * Math.min(grid.width, grid.depth) / range
  const midHeight = (grid.min + grid.max) / 2

  const raw = (p: PlanPoint): vec3 => {
    const wx = p[0]
    const wy = (p[2] - midHeight) * reliefScale
    const wz = p[1]
    const vx = view[0] * wx + view[4] * wy + view[8] * wz + view[12]
    const vy = view[1] * wx + view[5] * wy + view[9] * wz + view[13]
    const vz = view[2] * wx + view[6] * wy + view[10] * wz + view[14]
    const depth = -vz
    return [f * vx / depth, -f * vy / depth, 1 / depth]
  }

  // the extents of the projected terrain
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const { cols, rows, values, x0, y0, cellW, cellH } = grid
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) {
      const q = raw([x0 + i * cellW, y0 + j * cellH, values[j * (cols + 1) + i]])
      if (q[0] < minX) minX = q[0]
      if (q[0] > maxX) maxX = q[0]
      if (q[1] < minY) minY = q[1]
      if (q[1] > maxY) maxY = q[1]
    }
  }
  return { raw, minX, minY, maxX, maxY }
}

// a projector onto the canvas: the camera's view scaled by `scale` and centered on (centerX, centerY)
function placeCamera (camera: Camera, scale: number, centerX: number, centerY: number): Projector {
  const offsetX = centerX - (camera.minX + camera.maxX) / 2 * scale
  const offsetY = centerY - (camera.minY + camera.maxY) / 2 * scale
  return (p: PlanPoint): vec3 => {
    const q = camera.raw(p)
    return [q[0] * scale + offsetX, q[1] * scale + offsetY, q[2]]
  }
}

// software z-buffer of the terrain mesh, storing 1 / depth (bigger = closer)
function rasterizeGrid (grid: Grid, project: Projector, W: number, H: number): Float32Array {
  const { cols, rows, values, x0, y0, cellW, cellH } = grid
  const stride = cols + 1
  const n = stride * (rows + 1)
  const px = new Float32Array(n)
  const py = new Float32Array(n)
  const pz = new Float32Array(n)
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) {
      const idx = j * stride + i
      const q = project([x0 + i * cellW, y0 + j * cellH, values[idx]])
      px[idx] = q[0]
      py[idx] = q[1]
      pz[idx] = q[2]
    }
  }

  const zbuf = new Float32Array(W * H)
  const tri = (a: number, b: number, c: number) => {
    const ax = px[a]; const ay = py[a]
    const bx = px[b]; const by = py[b]
    const cx = px[c]; const cy = py[c]
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    if (Math.abs(area) < 1e-9) return
    const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)))
    const maxX = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)))
    const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)))
    const maxY = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)))
    const EPS = -1e-4
    for (let y = minY; y <= maxY; y++) {
      const sy = y + 0.5
      for (let x = minX; x <= maxX; x++) {
        const sx = x + 0.5
        const w0 = ((bx - sx) * (cy - sy) - (by - sy) * (cx - sx)) / area
        const w1 = ((cx - sx) * (ay - sy) - (cy - sy) * (ax - sx)) / area
        const w2 = 1 - w0 - w1
        if (w0 < EPS || w1 < EPS || w2 < EPS) continue
        const z = w0 * pz[a] + w1 * pz[b] + w2 * pz[c]
        const zi = y * W + x
        if (z > zbuf[zi]) zbuf[zi] = z
      }
    }
  }

  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const a = j * stride + i
      tri(a, a + 1, a + stride + 1)
      tri(a, a + stride + 1, a + stride)
    }
  }
  return zbuf
}

// project a plan-space line and split it into its visible runs
function clipHidden (line: PlanLine, project: Projector, zbuf: Float32Array, W: number, H: number): Line2D[] {
  // compare against the farthest surface in a 3x3 neighborhood so slopes seen
  // nearly edge-on (big depth change per pixel) don't flicker in and out
  const isVisible = (q: vec3) => {
    const cx = Math.floor(q[0])
    const cy = Math.floor(q[1])
    let farthest = Infinity
    for (let y = Math.max(0, cy - 1); y <= Math.min(H - 1, cy + 1); y++) {
      for (let x = Math.max(0, cx - 1); x <= Math.min(W - 1, cx + 1); x++) {
        farthest = Math.min(farthest, zbuf[y * W + x])
      }
    }
    return q[2] * (1 + HIDDEN_LINE_BIAS) >= farthest
  }
  const lerpPlan = (a: PlanPoint, b: PlanPoint, t: number): PlanPoint => vec3.lerp(vec3.create(), a, b, t)

  const runs: Line2D[] = []
  let run: Line2D | null = null
  let prevP: PlanPoint | null = null
  let prevVisible = false
  for (const p of line) {
    const q = project(p)
    const visible = isVisible(q)
    if (prevP && visible !== prevVisible) {
      // find where the line goes behind (or comes out from behind) the terrain
      let a = 0
      let b = 1
      for (let iter = 0; iter < 6; iter++) {
        const m = (a + b) / 2
        if (isVisible(project(lerpPlan(prevP, p, m))) === prevVisible) a = m
        else b = m
      }
      const qb = project(lerpPlan(prevP, p, (a + b) / 2))
      if (run) {
        run.push([qb[0], qb[1]])
        runs.push(run)
        run = null
      } else {
        run = [[qb[0], qb[1]]]
      }
    }
    if (visible) {
      if (!run) run = []
      run.push([q[0], q[1]])
    }
    prevP = p
    prevVisible = visible
  }
  if (run) runs.push(run)
  return runs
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

function flatten<T> (arr: T[][]): T[] {
  const out: T[] = []
  for (const sub of arr) out.push(...sub)
  return out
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

    // (lines are already in plotting order - see render)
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
