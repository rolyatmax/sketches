// A small single-stroke (monoline) font for pen plotters: capitals, digits and
// a little punctuation, drawn as polylines. Lowercase letters are drawn as
// capitals; characters without a glyph are skipped.
//
// Glyphs are designed on a cap height of 1 with y up, from x = 0 to their width.

// points along an ellipse from angle a0 to a1 (degrees, counterclockwise from +x)
function arc (cx, cy, rx, ry, a0, a1) {
  const steps = Math.max(2, Math.ceil(Math.abs(a1 - a0) / 10))
  const pts = []
  for (let i = 0; i <= steps; i++) {
    const a = (a0 + (a1 - a0) * i / steps) * Math.PI / 180
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)])
  }
  return pts
}

function join (...parts) {
  const out = []
  for (const part of parts) out.push(...part)
  return out
}

// the 6, turned upside down
const SIX = join(arc(0.3, 0.5, 0.3, 0.5, 70, 195), arc(0.29, 0.29, 0.27, 0.29, 180, 540))
const NINE = SIX.map(([x, y]) => [0.58 - x, 1 - y])

// char -> { width, strokes: [[[x, y], ...], ...] }
const GLYPHS = {
  A: { width: 0.62, strokes: [[[0, 0], [0.31, 1], [0.62, 0]], [[0.1, 0.32], [0.52, 0.32]]] },
  B: { width: 0.56, strokes: [join([[0.28, 0.52], [0, 0.52], [0, 1], [0.26, 1]], arc(0.26, 0.76, 0.24, 0.24, 90, -90), arc(0.3, 0.26, 0.26, 0.26, 90, -90), [[0, 0], [0, 0.52]])] },
  C: { width: 0.6, strokes: [arc(0.34, 0.5, 0.34, 0.5, 40, 320)] },
  D: { width: 0.6, strokes: [join([[0.22, 0], [0, 0], [0, 1], [0.22, 1]], arc(0.22, 0.5, 0.38, 0.5, 90, -90))] },
  E: { width: 0.52, strokes: [[[0.52, 1], [0, 1], [0, 0], [0.52, 0]], [[0, 0.52], [0.42, 0.52]]] },
  F: { width: 0.5, strokes: [[[0.5, 1], [0, 1], [0, 0]], [[0, 0.52], [0.42, 0.52]]] },
  G: { width: 0.64, strokes: [join(arc(0.34, 0.5, 0.34, 0.5, 40, 360), [[0.68, 0.5], [0.68, 0.42], [0.38, 0.42]])] },
  H: { width: 0.56, strokes: [[[0, 0], [0, 1]], [[0.56, 0], [0.56, 1]], [[0, 0.52], [0.56, 0.52]]] },
  I: { width: 0, strokes: [[[0, 0], [0, 1]]] },
  J: { width: 0.44, strokes: [join([[0.44, 1], [0.44, 0.24]], arc(0.22, 0.24, 0.22, 0.24, 0, -180))] },
  K: { width: 0.54, strokes: [[[0, 0], [0, 1]], [[0.54, 1], [0, 0.38]], [[0.18, 0.58], [0.56, 0]]] },
  L: { width: 0.48, strokes: [[[0, 1], [0, 0], [0.48, 0]]] },
  M: { width: 0.72, strokes: [[[0, 0], [0, 1], [0.36, 0.3], [0.72, 1], [0.72, 0]]] },
  N: { width: 0.58, strokes: [[[0, 0], [0, 1], [0.58, 0], [0.58, 1]]] },
  O: { width: 0.72, strokes: [arc(0.36, 0.5, 0.36, 0.5, 0, 360)] },
  P: { width: 0.54, strokes: [join([[0, 0], [0, 1], [0.28, 1]], arc(0.28, 0.75, 0.26, 0.25, 90, -90), [[0, 0.5]])] },
  Q: { width: 0.72, strokes: [arc(0.36, 0.5, 0.36, 0.5, 0, 360), [[0.44, 0.24], [0.74, -0.06]]] },
  R: { width: 0.56, strokes: [join([[0, 0], [0, 1], [0.28, 1]], arc(0.28, 0.75, 0.26, 0.25, 90, -90), [[0, 0.5]]), [[0.26, 0.5], [0.56, 0]]] },
  S: { width: 0.56, strokes: [join(arc(0.28, 0.76, 0.26, 0.24, 25, 270), arc(0.28, 0.26, 0.28, 0.26, 90, -155))] },
  T: { width: 0.58, strokes: [[[0, 1], [0.58, 1]], [[0.29, 1], [0.29, 0]]] },
  U: { width: 0.58, strokes: [join([[0, 1], [0, 0.3]], arc(0.29, 0.3, 0.29, 0.3, 180, 360), [[0.58, 1]])] },
  V: { width: 0.62, strokes: [[[0, 1], [0.31, 0], [0.62, 1]]] },
  W: { width: 0.84, strokes: [[[0, 1], [0.2, 0], [0.42, 0.72], [0.64, 0], [0.84, 1]]] },
  X: { width: 0.58, strokes: [[[0, 1], [0.58, 0]], [[0.58, 1], [0, 0]]] },
  Y: { width: 0.6, strokes: [[[0, 1], [0.3, 0.48], [0.6, 1]], [[0.3, 0.48], [0.3, 0]]] },
  Z: { width: 0.56, strokes: [[[0, 1], [0.56, 1], [0, 0], [0.56, 0]]] },

  0: { width: 0.56, strokes: [arc(0.28, 0.5, 0.28, 0.5, 0, 360)] },
  1: { width: 0.32, strokes: [[[0, 0.78], [0.24, 1], [0.24, 0]]] },
  2: { width: 0.56, strokes: [join(arc(0.27, 0.73, 0.27, 0.27, 165, -25), [[0, 0], [0.56, 0]])] },
  3: { width: 0.54, strokes: [join(arc(0.26, 0.76, 0.24, 0.24, 155, -90), arc(0.26, 0.27, 0.28, 0.27, 90, -155))] },
  4: { width: 0.58, strokes: [[[0.44, 0], [0.44, 1], [0, 0.3], [0.58, 0.3]]] },
  5: { width: 0.56, strokes: [join([[0.52, 1], [0.08, 1], [0.04, 0.55]], arc(0.27, 0.31, 0.29, 0.31, 136, -155))] },
  6: { width: 0.58, strokes: [SIX] },
  7: { width: 0.54, strokes: [[[0, 1], [0.54, 1], [0.18, 0]]] },
  8: { width: 0.56, strokes: [arc(0.28, 0.76, 0.23, 0.24, -90, 270), arc(0.28, 0.26, 0.28, 0.26, 90, 450)] },
  9: { width: 0.58, strokes: [NINE] },

  '&': { width: 0.64, strokes: [[[0.64, 0], [0.2, 0.55], [0.13, 0.68], [0.13, 0.83], [0.2, 0.95], [0.3, 1], [0.4, 0.96], [0.46, 0.85], [0.43, 0.73], [0.32, 0.61], [0.09, 0.43], [0.02, 0.28], [0.04, 0.13], [0.13, 0.03], [0.27, 0], [0.42, 0.04], [0.55, 0.18], [0.62, 0.36]]] },
  '.': { width: 0.04, strokes: [[[0, 0], [0.04, 0], [0.04, 0.04], [0, 0.04], [0, 0]]] },
  ',': { width: 0.06, strokes: [[[0.06, 0.06], [0, -0.14]]] },
  "'": { width: 0, strokes: [[[0, 1], [0, 0.74]]] },
  '-': { width: 0.36, strokes: [[[0, 0.45], [0.36, 0.45]]] },
  '/': { width: 0.42, strokes: [[[0, -0.06], [0.42, 1.06]]] },
  '(': { width: 0.2, strokes: [arc(0.5, 0.5, 0.5, 0.62, 125, 235)] },
  ')': { width: 0.2, strokes: [arc(-0.3, 0.5, 0.5, 0.62, 55, -55)] }
}

const LETTER_SPACING = 0.22 // between glyphs, in cap heights
const WORD_SPACING = 0.5 // the width of a space, in cap heights

// how wide the text is, in cap heights
function textWidth (text, tracking = 0) {
  let x = 0
  let glyphs = 0
  for (const char of text.toUpperCase()) {
    if (char === ' ') {
      x += WORD_SPACING
      continue
    }
    const glyph = GLYPHS[char]
    if (!glyph) continue
    if (glyphs > 0) x += LETTER_SPACING + tracking
    x += glyph.width
    glyphs++
  }
  return x
}

// The text as polylines ([[x, y], ...]) in canvas coordinates (y down): (x,
// baseline) is where the text starts, capHeight its size. tracking adds space
// between letters (in cap heights).
function textLines (text, x, baseline, capHeight, tracking = 0) {
  const lines = []
  let cursor = 0
  let glyphs = 0
  for (const char of text.toUpperCase()) {
    if (char === ' ') {
      cursor += WORD_SPACING
      continue
    }
    const glyph = GLYPHS[char]
    if (!glyph) continue
    if (glyphs > 0) cursor += LETTER_SPACING + tracking
    for (const stroke of glyph.strokes) {
      lines.push(stroke.map(([gx, gy]) => [x + (cursor + gx) * capHeight, baseline - gy * capHeight]))
    }
    cursor += glyph.width
    glyphs++
  }
  return lines
}

module.exports = { textLines, textWidth }
