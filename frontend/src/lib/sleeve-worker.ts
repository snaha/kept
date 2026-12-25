import { cachedSleeve } from './sleeve-cache'
import { arcLetters, sleeveTitle, titleLines, type SleeveTitle } from './sleeve-title'
import { randomFor, type SleeveStyle } from './sleeve-choice'
import type { Sleeve } from './sleeves.svelte'

type Context = OffscreenCanvasRenderingContext2D
type Random = () => number

const SIZE = 512
const TILE = 128
const FULL = Math.PI * 2
const HALF = SIZE / 2
const MID = 0.5
let paper: OffscreenCanvas | undefined
function createPaper() {
  const paper = new OffscreenCanvas(TILE, TILE)
  const surface = paper.getContext('2d')!
  const grain = surface.createImageData(TILE, TILE)
  const noise = randomFor('paper')
  const CHANNELS = 4
  const OPACITY = 44
  const WHITE = 255
  for (let i = 0; i < grain.data.length; i += CHANNELS) {
    const value = WHITE * noise()
    grain.data.set([value, value, value, OPACITY], i)
  }
  surface.putImageData(grain, 0, 0)

  return paper
}

// Sky, horizon, distant ridge, foreground, light
const inks = [
  '182b49 e47852 9c3b27 181621 ffe59a',
  '173a3c e3ce83 567662 092b31 fff2cf',
  '342246 e39aab 895271 231735 ffdbc2',
  '233e75 a3d3e3 3e6b9e 101930 f9e5ce',
  '611f1d ffb440 db4821 261b21 fff2ae',
  '282726 d9d5ba 767769 171915 ff602b',
  '29225c ff6649 78345b 170e2a ffb886',
].map((row) => row.split(' ').map((hex) => '#' + hex))

function landscape(c: Context, r: Random, [sky, haze, ridge, ink, light]: string[]) {
  const SKY_MIN = 0.42
  const SKY_RANGE = 0.32
  const SUN_INSET = 0.15
  const SUN_SPAN = 0.7
  const SUN_HEIGHT = 0.45
  const SUN_MIN = 0.045
  const SUN_RANGE = 0.19
  const SLOPE_RANGE = 0.65
  const ROUGHNESS = 0.26
  const horizon = SIZE * (SKY_MIN + r() * SKY_RANGE)
  const gradient = c.createLinearGradient(0, 0, 0, horizon)
  gradient.addColorStop(0, sky)
  gradient.addColorStop(1, haze)
  c.fillStyle = gradient
  c.fillRect(0, 0, SIZE, SIZE)
  c.fillStyle = light
  c.beginPath()
  c.arc(
    SIZE * (SUN_INSET + SUN_SPAN * r()),
    horizon * (SUN_HEIGHT + MID * r()),
    SIZE * (SUN_MIN + SUN_RANGE * r()),
    0,
    FULL,
  )
  c.fill()
  const LARGEST_SCALE = 128
  const LAYERS = 7
  const STRIDE = 4
  for (let layer = 0; layer < LAYERS; layer++) {
    const phase = r() * FULL
    const slope = (r() - MID) * SLOPE_RANGE
    const base = horizon + (layer * (SIZE - horizon)) / LAYERS
    c.beginPath()
    c.moveTo(0, SIZE)
    for (let x = 0; x <= SIZE; x += STRIDE) {
      let y = base + (x - HALF) * slope
      for (let scale = LARGEST_SCALE; scale >= STRIDE; scale /= 2) {
        y += Math.sin(x / scale + phase * scale) * scale * ROUGHNESS
      }
      c.lineTo(x, y + r() * STRIDE)
    }
    c.lineTo(SIZE, SIZE)
    c.fillStyle = layer < 2 ? ridge : ink
    c.globalAlpha = (layer + 1) / LAYERS
    c.fill()
  }
}

function orbit(c: Context, r: Random, [sky, haze, ridge, ink, light]: string[]) {
  const MIN_SPAN = 0.1
  const SPAN_RANGE = 0.35
  const MIN_WIDTH = 0.06
  const AXIS_RANGE = 0.22
  const MIN_HEIGHT = 0.32
  const COLOR_SPLIT = 0.35
  const inverse = r() > MID
  c.fillStyle = inverse ? light : ink
  c.fillRect(0, 0, SIZE, SIZE)
  c.translate(HALF, HALF)
  c.rotate(r() * FULL)
  const MIN_LINES = 22
  const LINE_RANGE = 36
  const LINE_DENSITY = 5
  const lines = MIN_LINES + Math.floor(r() * LINE_RANGE)
  const twist = (r() - MID) * FULL
  const span = SIZE * (MIN_SPAN + r() * SPAN_RANGE)
  const width = SIZE * (MIN_WIDTH + r() * AXIS_RANGE)
  const height = SIZE * (MIN_HEIGHT + r() * AXIS_RANGE)
  c.lineWidth = SIZE / (lines * LINE_DENSITY)
  for (let i = 0; i <= lines; i++) {
    const t = i / lines
    c.strokeStyle = t < COLOR_SPLIT ? (inverse ? ridge : haze) : inverse ? sky : light
    c.beginPath()
    c.ellipse((2 * t - 1) * span, 0, width, height, twist * t, 0, FULL)
    c.stroke()
  }
}

function press(c: Context, r: Random, [, haze, ridge, ink, light]: string[], title: SleeveTitle) {
  const INSET = 0.22
  const TOP_CENTER = 0.78
  const dark = r() < MID
  const stock = dark ? ink : light
  const type = dark ? light : ink
  c.fillStyle = stock
  c.fillRect(0, 0, SIZE, SIZE)
  const top = r() < MID
  c.save()
  c.translate(SIZE * r(), top ? SIZE * TOP_CENTER : SIZE * INSET)
  c.rotate(r() * FULL)
  const MIN_BANDS = 3
  const BAND_RANGE = 9
  const HEADER = 182
  const NUMBER_GAP = 42
  const BASELINE = 161
  const RULE = 126
  const DIGITS = 4
  const bands = MIN_BANDS + Math.floor(r() * BAND_RANGE)
  const thickness = SIZE / bands
  for (let i = 0; i < bands; i++) {
    c.fillStyle = i % 2 ? (dark ? haze : ridge) : type
    c.beginPath()
    c.arc(0, 0, SIZE - i * thickness, 0, FULL)
    c.fill()
  }
  c.restore()
  const y = top ? 0 : SIZE - HEADER
  c.fillStyle = stock
  c.fillRect(0, y, SIZE, HEADER)
  c.fillStyle = type
  c.font = '900 128px Arial, sans-serif'
  const label = title.text.toUpperCase()
  const SINGLE_LINE = 10
  const lines = label.length > SINGLE_LINE ? titleLines(label) : [label]
  const MARGIN = 16
  const TYPE_HEIGHT = 1.18
  const MAX_STRETCH = 1.45 / lines.length
  const ROW_PADDING = 7
  lines.forEach((line, index) => {
    c.save()
    const metrics = c.measureText(line)
    const width = Math.max(1, metrics.width)
    const span = SIZE - 2 * MARGIN
    const scale = Math.min(MAX_STRETCH, span / width)
    const offset = index ? SIZE - MARGIN - width * scale : MARGIN
    // Fit the actual ink between the artwork and the rule, including accents
    // and glyphs that extend well below a Latin baseline.
    const rowHeight = RULE / lines.length
    const inkHeight = Math.max(1, metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent)
    const height = Math.min(TYPE_HEIGHT / lines.length, (rowHeight - 2 * ROW_PADDING) / inkHeight)
    const baseline =
      rowHeight * (index + MID) + (height * (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent)) / 2
    c.translate(offset, y + baseline)
    c.scale(scale, height)
    c.fillText(line, 0, 0)
    c.restore()
  })
  c.fillRect(MARGIN, y + RULE, SIZE - 2 * MARGIN, 2)
  const LABEL_SPACE = 140
  c.textAlign = 'right'
  c.font = 'italic 24px Georgia, serif'
  c.fillText(title.mark ? title.spine : title.text, SIZE - MARGIN, y + BASELINE, SIZE - LABEL_SPACE)
  c.textAlign = 'left'
  c.font = 'italic 28px Georgia, serif'
  c.fillText('Nº', MARGIN, y + BASELINE)
  c.fillText(String(Math.floor(r() * SERIES_SIZE)).padStart(DIGITS, '0'), MARGIN + NUMBER_GAP, y + BASELINE)
}

const UNITS = 100
const BLACK = '#161615'
const CREAM = '#f2e8cf'
const VERMILION = '#e43a1a'
const QUARTER = Math.PI / 2

function disc(c: Context, x: number, y: number, radius: number, color: string | CanvasGradient) {
  c.fillStyle = color
  c.beginPath()
  c.arc(x, y, radius, 0, FULL)
  c.fill()
}

function jazz(c: Context, r: Random, [sky, haze]: string[], title: SleeveTitle) {
  const DARK_CHANCE = 0.34
  const RED_CHANCE = 0.6
  const DISC_SPAN = 52
  const DISC_TOP = 25
  const DISC_RANGE = 46
  const DISC_MIN = 10
  const RADIUS_RANGE = 17
  const CENTER_Y = 55
  const MIN_SWEEP = 0.54
  const SWEEP_RANGE = 0.43
  const MIN_ASPECT = 0.56
  const DRIFT_RANGE = 18
  const INNER = 20
  const THICKNESS = 16
  const MIN_INK = 0.22
  const INK_RANGE = 0.7
  const HAIRLINE = 0.15
  const TWIST = 0.35
  const EDGE = 0.18
  const SPINE_WIDTH = 72
  const CODE_Y = 89
  const NUMBER_Y = 95
  const SERIES = 900
  const FIRST_NUMBER = 100
  const PADDING = 4
  const TITLE_HEIGHT = 17
  const WRAP_RATIO = 1.46
  const WRAPPED_HEIGHT = 23
  const TITLE_WIDTH = 78
  const BRISTLES = 86
  const OBI = 13
  const FIELD = (UNITS + OBI) / 2
  const dark = r() < DARK_CHANCE
  const stock = dark ? BLACK : CREAM
  const ink = dark ? CREAM : BLACK
  const accent = dark ? haze : r() < RED_CHANCE ? VERMILION : sky
  c.scale(SIZE / UNITS, SIZE / UNITS)
  c.fillStyle = stock
  c.fillRect(0, 0, UNITS, UNITS)
  disc(c, FIELD + (r() - MID) * DISC_SPAN, DISC_TOP + r() * DISC_RANGE, DISC_MIN + r() * RADIUS_RANGE, accent)

  // Split bristles leave streaks of exposed paper through the ink.
  c.save()
  c.translate(FIELD, CENTER_Y)
  c.rotate(r() * FULL)
  c.strokeStyle = ink
  const sweep = FULL * (MIN_SWEEP + r() * SWEEP_RANGE)
  const aspect = MIN_ASPECT + r() * MID
  const drift = (r() - MID) * DRIFT_RANGE
  for (let i = 0; i < BRISTLES; i++) {
    const t = i / BRISTLES
    const radius = INNER + t * THICKNESS
    c.globalAlpha = MIN_INK + r() * INK_RANGE
    c.lineWidth = HAIRLINE + r() * (1 - t)
    c.beginPath()
    c.ellipse(drift * t, 0, radius, radius * aspect, t * TWIST, r() * EDGE, sweep - r() * MID)
    c.stroke()
  }
  c.restore()
  c.fillStyle = accent
  c.fillRect(0, 0, OBI, UNITS)
  c.fillStyle = dark ? BLACK : CREAM
  c.textAlign = 'center'
  c.save()
  c.translate(OBI / 2, PADDING)
  c.rotate(QUARTER)
  c.textAlign = 'left'
  c.textBaseline = 'middle'
  c.font = 'bold 6px Arial, sans-serif'
  c.fillText(title.spine, 0, 0, SPINE_WIDTH)
  c.restore()
  c.font = 'bold 4px monospace'
  c.fillText('KJ', OBI / 2, CODE_Y)
  c.fillText(String(Math.floor(r() * SERIES) + FIRST_NUMBER), OBI / 2, NUMBER_Y)
  c.textAlign = 'left'
  c.font = 'italic bold 13px Georgia, serif'
  const heading = title.mark ? title.mark.join('. ') + '.' : title.text
  const lines = !title.mark && c.measureText(heading).width > TITLE_WIDTH * WRAP_RATIO ? titleLines(heading) : [heading]
  const height = lines.length === 1 ? TITLE_HEIGHT : WRAPPED_HEIGHT
  c.fillStyle = stock
  c.fillRect(OBI, 0, UNITS - OBI, height)
  c.fillStyle = ink
  c.textBaseline = 'middle'
  if (lines.length > 1) c.font = 'italic bold 9px Georgia, serif'
  for (const [index, line] of lines.entries()) {
    fitLine(c, line, OBI + PADDING, ((index + MID) * height) / lines.length, TITLE_WIDTH)
  }
}

// Build a double exposure from branching silhouettes and out-of-focus light.
function exposure(c: Context, r: Random, [sky, haze, ridge, ink, light]: string[]) {
  const STOP = 0.58
  const MIN_FORK = 0.08
  const FORK_RANGE = 0.59
  const MIN_LENGTH = 0.57
  const LENGTH_RANGE = 0.32
  const TILT_RANGE = 1.2
  const CENTER = 50
  const LEAN = 65
  const ROOT = 115
  const TRUNK = 35
  const LINE = 0.36
  const OFFSET_X = 6
  const OFFSET_RANGE = 12
  const OFFSET_Y = -8
  const ECHO_ALPHA = 0.36
  const ECHO_LINE = 0.45
  const LIGHT_SCATTER = 65
  const LIGHT_SPAN = 24
  const FALLOFF = 3
  const GLOW_STOP = 0.7
  const MIN_ALPHA = 0.18
  const ALPHA_RANGE = 0.65
  const DEPTH = 8
  const LIGHTS = 18
  const negative = r() < MID
  const base = negative ? ink : light
  const subject = negative ? light : ink
  c.scale(SIZE / UNITS, SIZE / UNITS)
  const wash = c.createLinearGradient(0, 0, UNITS, UNITS)
  wash.addColorStop(0, sky)
  wash.addColorStop(STOP, base)
  wash.addColorStop(1, ridge)
  c.fillStyle = wash
  c.fillRect(0, 0, UNITS, UNITS)

  const silhouette = new Path2D()
  function branch(x: number, y: number, angle: number, length: number, depth: number) {
    const endX = x + Math.cos(angle) * length
    const endY = y + Math.sin(angle) * length
    silhouette.moveTo(x, y)
    silhouette.lineTo(endX, endY)
    if (depth > 1) {
      for (const sign of [-1, 1]) {
        branch(
          endX,
          endY,
          angle + sign * (MIN_FORK + r() * FORK_RANGE),
          length * (MIN_LENGTH + r() * LENGTH_RANGE),
          depth - 1,
        )
      }
    }
  }
  const tilt = (r() - MID) * TILT_RANGE
  const origin = CENTER - tilt * LEAN
  branch(origin, ROOT, tilt - QUARTER, TRUNK, DEPTH)
  c.strokeStyle = subject
  c.lineWidth = LINE
  c.stroke(silhouette)
  c.save()
  c.translate(OFFSET_X + r() * OFFSET_RANGE, OFFSET_Y)
  c.globalAlpha = ECHO_ALPHA
  c.lineWidth = ECHO_LINE
  c.stroke(silhouette)
  c.restore()

  c.globalCompositeOperation = negative ? 'screen' : 'multiply'
  const axis = r() * UNITS
  for (let i = 0; i < LIGHTS; i++) {
    const x = axis + (r() - MID) * LIGHT_SCATTER
    const y = r() * UNITS
    const radius = 2 + r() ** FALLOFF * LIGHT_SPAN
    const glow = c.createRadialGradient(x, y, 0, x, y, radius)
    const color = i % 2 ? haze : negative ? light : sky
    glow.addColorStop(0, color)
    glow.addColorStop(GLOW_STOP, color + 'bb')
    glow.addColorStop(1, color + '00')
    c.globalAlpha = MIN_ALPHA + r() * ALPHA_RANGE
    disc(c, x, y, radius, glow)
  }
}

// Sweep a lit cross-section along a curved spine, like a folded length of satin.
const dyes = [
  ['#170951', '#3920a2', '#e6840f', '#fff320', '#fffdd6'],
  ['#1e090e', '#70202e', '#bd1925', '#ff774c', '#fff1c1'],
  ['#061724', '#0a414e', '#006980', '#56eabf', '#fcffca'],
  ['#130f2b', '#50204c', '#9a2450', '#ff937b', '#ffe6f8'],
  ['#070b20', '#18286a', '#2254d5', '#66bbff', '#fffde7'],
  ['#191523', '#422f40', '#ab6767', '#fbd5b3', '#fffdee'],
]

function silk(c: Context, r: Random) {
  const SECTIONS = 96
  const TWIST = 2.85
  const LENGTH = 0.43
  const BEND = 0.23
  const WIDTH = 0.3
  const RADIUS = 0.085
  const RIM = 0.92
  const HIGHLIGHT = 0.72
  const NARROW = 0.29
  const HEX_RADIX = 16
  const START = 0.035
  c.scale(SIZE, SIZE)
  const twist = (r() * 2 - 1) * TWIST
  const [night, aura, shadow, silkColor, shine] = dyes[Math.floor(r() * dyes.length)]
  const light = c.createRadialGradient(MID, MID, 0, MID, MID, HIGHLIGHT)
  light.addColorStop(0, aura)
  light.addColorStop(1, night)
  c.fillStyle = light
  c.fillRect(0, 0, 1, 1)
  c.translate(MID, MID)
  c.rotate(r() * FULL)
  const bend = (r() * 2 - 1) * BEND
  const opening = NARROW + r() * MID
  const bias = r() * MID
  const colors = [shadow, silkColor, shine].map((hex) =>
    hex
      .slice(1)
      .match(/../g)!
      .map((pair) => Number.parseInt(pair, HEX_RADIX)),
  )
  for (let i = 0; i <= SECTIONS; i++) {
    const t = i / SECTIONS
    const swell = Math.sin(Math.PI * t)
    const size = START + t * opening + swell * (1 - opening / 2)
    const brightness = Math.sin((t + bias) * FULL) * MID + MID
    const intensity = brightness * HIGHLIGHT + t * (1 - HIGHLIGHT)
    const rgb = colors[0].map((v, channel) =>
      Math.round(v + (colors[1][channel] - v) * intensity + (colors[2][channel] - colors[1][channel]) * intensity ** 2),
    )
    c.fillStyle = 'rgb(' + rgb.join(',') + ')'
    c.beginPath()
    c.ellipse((t - MID) * LENGTH, bend * swell, RADIUS * size, WIDTH * size, twist * (t - MID), 0, FULL)
    if (i === SECTIONS) {
      const face = c.createRadialGradient(LENGTH / 2, 0, 0, LENGTH / 2, 0, WIDTH * size)
      face.addColorStop(0, silkColor)
      face.addColorStop(RIM, shine)
      face.addColorStop(1, silkColor)
      c.fillStyle = face
    }
    c.fill()
  }
}

// Give each print a maximum type size. Fit whole lines at their natural
// proportions, keeping short titles big and longer phrases on the paper.
function fitLine(c: Context, text: string, x: number, y: number, span: number) {
  const scale = Math.min(1, span / Math.max(1, c.measureText(text).width))
  c.save()
  c.translate(x, y)
  c.scale(scale, scale)
  c.fillText(text, 0, 0)
  c.restore()
}

function orbitType(c: Context, label: string) {
  const RADIUS = 209
  const TRACKING = 7
  const MAX_ARC = Math.PI * 0.86
  const letters = arcLetters(label)
  c.textAlign = 'center'
  c.font = 'bold 42px Arial, sans-serif'
  if (!letters) {
    fitLine(c, label, 0, -RADIUS, RADIUS * 2)
    return
  }
  const advances = letters.map((letter) => c.measureText(letter).width + TRACKING)
  const arc = advances.reduce((sum, width) => sum + width, 0) / RADIUS
  const scale = Math.min(1, MAX_ARC / arc)
  // Repeat compact titles at quarter turns, longer ones at half turns.
  const copies = arc < QUARTER ? 4 : 2
  for (let i = 0; i < copies; i++) {
    c.save()
    c.rotate((-arc * scale) / 2)
    for (const [index, letter] of letters.entries()) {
      const halfStep = (advances[index] * scale) / (2 * RADIUS)
      c.rotate(halfStep)
      c.save()
      c.translate(0, -RADIUS)
      c.scale(scale, scale)
      c.fillText(letter, 0, 0)
      c.restore()
      c.rotate(halfStep)
    }
    c.restore()
    c.rotate(FULL / copies)
  }
}

function imprint(c: Context, title: SleeveTitle, serial: number, style: SleeveStyle) {
  const INSET = 24
  const FADE = 110
  const DIGITS = 4
  const edge = HALF - INSET
  const label = title.text.toUpperCase()
  const number = 'Nº ' + String(serial).padStart(DIGITS, '0')
  c.save()
  c.translate(HALF, HALF)
  c.textBaseline = 'middle'
  const SIDES = 4
  for (let i = 0; i < SIDES; i++) {
    const shade = c.createLinearGradient(0, -HALF, 0, -HALF + FADE)
    shade.addColorStop(0, '#06050bb0')
    shade.addColorStop(1, '#06050b00')
    c.fillStyle = shade
    c.fillRect(-HALF, -HALF, SIZE, FADE)
    c.rotate(QUARTER)
  }
  c.fillStyle = '#fffaf2'
  c.shadowColor = '#0008'
  c.shadowOffsetY = 1
  c.shadowBlur = 2
  if (style === 'landscape') {
    const BASE = 194
    c.textAlign = 'center'
    c.font = 'bold 56px Arial, sans-serif'
    c.letterSpacing = title.mark ? '13px' : '4px'
    fitLine(c, label, 0, BASE, edge * 2)
    c.font = '13px monospace'
    c.letterSpacing = '2px'
    c.fillText(number, 0, -edge)
  } else if (style === 'orbit') {
    orbitType(c, label)
  } else if (style === 'exposure') {
    const TICK = 10
    const GAP = 10
    const LEADING = 52
    c.font = 'bold 14px monospace'
    c.letterSpacing = '2px'
    c.fillRect(-edge, -edge - TICK / 2, TICK, TICK)
    c.fillText(title.mark ? title.spine : number, -edge + TICK + GAP, -edge)
    c.font = 'bold 58px Arial, sans-serif'
    c.letterSpacing = '-1px'
    for (const [index, line] of titleLines(label).entries()) {
      fitLine(c, line, -edge, -edge + LEADING * (index + 1), edge * 2)
    }
  } else if (title.mark) {
    const CORNER = 207
    c.font = 'italic bold 68px Georgia, serif'
    c.textAlign = 'center'
    for (const letter of title.mark) {
      fitLine(c, letter, CORNER, -CORNER, 2 * (HALF - CORNER - INSET / 2))
      c.rotate(title.mark.length === 2 ? Math.PI : QUARTER)
    }
  } else {
    const BASE = 197
    const [first, last] = titleLines(title.text)
    c.font = 'italic bold 74px Georgia, serif'
    fitLine(c, first, -edge, -BASE, edge * 2)
    c.textAlign = 'right'
    if (last) fitLine(c, last, edge, BASE, edge * 2)
    else {
      c.font = 'italic 22px Georgia, serif'
      c.fillText(number, edge, BASE)
    }
  }
  c.restore()
}
const styles = { landscape, orbit, press, jazz, exposure, silk } satisfies Record<SleeveStyle, unknown>
let thumbnail: OffscreenCanvas | undefined
let playerCanvas: OffscreenCanvas | undefined
const SERIES_SIZE = 10000
const QUALITY = 0.9

async function paint({ id, title, version, style, large, hue }: Sleeve) {
  if (large) playerCanvas ??= new OffscreenCanvas(SIZE * 2, SIZE * 2)
  else thumbnail ??= new OffscreenCanvas(SIZE, SIZE)
  paper ??= createPaper()
  const canvas = large ? playerCanvas! : thumbnail!
  const context = canvas.getContext('2d', { alpha: false })!
  const random = randomFor(JSON.stringify([id, version]))
  const print = sleeveTitle(title)
  const palette = inks[Math.floor(random() * inks.length)]
  context.save()
  try {
    context.scale(canvas.width / SIZE, canvas.height / SIZE)
    context.save()
    styles[style](context, random, palette, print)
    context.restore()
    // Borrow the original's hue while retaining the print's tonal contrast.
    if (hue !== undefined) {
      const MONOCHROME = 360
      context.save()
      context.globalCompositeOperation = 'color'
      if (hue === MONOCHROME) {
        context.fillStyle = '#808080'
      } else {
        // Let some of the style's native inks show through on one side.
        const tint = context.createLinearGradient(0, version % 2 ? 0 : SIZE, SIZE, HALF)
        tint.addColorStop(0, `hsl(${hue} 72% 50% / 90%)`)
        tint.addColorStop(1, `hsl(${hue} 72% 50% / 24%)`)
        context.fillStyle = tint
      }
      context.fillRect(0, 0, SIZE, SIZE)
      context.restore()
    }
    context.fillStyle = context.createPattern(paper, 'repeat')!
    context.fillRect(0, 0, SIZE, SIZE)
    if (style !== 'jazz' && style !== 'press') imprint(context, print, Math.floor(random() * SERIES_SIZE), style)
  } finally {
    context.restore()
  }
  return canvas.convertToBlob({ type: 'image/jpeg', quality: QUALITY })
}

self.onmessage = async ({ data }: MessageEvent<Sleeve>) => {
  try {
    self.postMessage(await cachedSleeve(data, paint))
  } catch {
    self.postMessage(undefined)
  }
}
