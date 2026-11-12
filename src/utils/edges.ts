import type { CanvasConfig, EdgeKind, EdgeStyle } from '../types';

// Curved and torn boundaries between photos.
//
// One displacement field covers the whole canvas and every photo's outline is
// pushed through it, like a drawing on a rubber sheet: the two sides of a gap
// bend together and stay the gap's width apart, in any layout, without
// working out which photo neighbours which. The field fades to nothing at the
// canvas's own edges, so a photo that reaches them stays flush.
//
// Torn paper adds a rip on top: each photo's outline is roughened outwards by
// its own noise (two neighbours never tear alike), and the photo itself stops
// short of it along a second rough line, leaving a rim of paper between.
//
// A photo's stored box (x, y, width, height) never changes: this is all
// worked out at draw time, so layouts, alignment and saved projects are the
// same with the edges on or off.

export const EDGE_KINDS: { kind: EdgeKind; label: string }[] = [
  { kind: 'straight', label: 'Straight' },
  { kind: 'wave', label: 'Wave' },
  { kind: 'torn', label: 'Torn paper' },
];

export const DEFAULT_EDGES: EdgeStyle = {
  kind: 'straight',
  amount: 50,
  scale: 50,
  seed: 1,
  rimWidth: 25,
  rimColor: '#ffffff',
};

/** Whether this canvas asks for anything but straight edges. */
export function hasEdges(canvas: Pick<CanvasConfig, 'edges'>): boolean {
  return !!canvas.edges && canvas.edges.kind !== 'straight';
}

/** An edge style in canvas pixels, ready to draw with. */
export interface EdgeField {
  kind: Exclude<EdgeKind, 'straight'>;
  width: number;
  height: number;
  /** the furthest the field moves a point along one axis */
  amp: number;
  /** angular frequency of the main bend */
  k: number;
  /** distance from a canvas edge over which the field fades in */
  fade: number;
  phase: [number, number, number, number];
  /** torn paper: how far the rip strays outwards; 0 for a wave */
  rough: number;
  /** torn paper: the paper rim's least width; 0 for none */
  rim: number;
  rimColor: string;
  seed: number;
}

// The field's steepest slope (amp × frequency, summed over its harmonics).
// Past 1 the sheet folds over itself and neighbouring photos cross; the unit
// test checks the field stays one-to-one at every slider position. Well short
// of that, a gap already narrows and widens along its length by about its
// width × slope², which is what this limit keeps small.
const MAX_SLOPE = 0.4;
const HARMONIC = 2.3;
const TORN_MIX: [number, number] = [0.65, 0.35];
/** How much each axis's bend drifts along its own axis, so not every boundary bends alike. */
const DRIFT = 0.2;

function hash(n: number, key: number): number {
  let h = (Math.imul(n | 0, 0x9e3779b1) ^ Math.imul(key | 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/**
 * The field for a canvas, or null when its edges are straight or the layout
 * is unlocked: a photo that can be dragged always has its straight shape.
 */
export function resolveEdges(
  edges: EdgeStyle | undefined,
  width: number,
  height: number,
  locked: boolean,
): EdgeField | null {
  if (!locked || !edges || edges.kind === 'straight' || width <= 0 || height <= 0) return null;
  const base = Math.min(width, height);
  const amount = Math.max(0, Math.min(100, edges.amount)) / 100;
  const scale = Math.max(0, Math.min(100, edges.scale)) / 100;
  const torn = edges.kind === 'torn';
  const length = (0.16 + 0.5 * scale) * base;
  const k = (2 * Math.PI) / length;
  const steepness = torn ? TORN_MIX[0] + TORN_MIX[1] * HARMONIC : 1;
  // A rip wanders less than a wave bends; its roughness carries the look.
  const wanted = amount * base * (torn ? 0.014 : 0.03);
  const amp = Math.min(wanted, MAX_SLOPE / (k * steepness));
  const seed = Math.round(edges.seed) | 0;
  const rim = torn ? (Math.max(0, Math.min(100, edges.rimWidth)) / 100) * base * 0.03 : 0;
  return {
    kind: edges.kind,
    width,
    height,
    amp,
    k,
    fade: Math.max(1, amp * 6),
    phase: [hash(1, seed), hash(2, seed), hash(3, seed), hash(4, seed)].map((p) => p * Math.PI * 2) as EdgeField['phase'],
    rough: torn ? Math.max(0.5, amount * base * 0.014) : 0,
    rim,
    rimColor: edges.rimColor,
    seed,
  };
}

function bend(f: EdgeField, along: number, across: number, p0: number, p1: number): number {
  const main = Math.sin(f.k * along + p0 + DRIFT * f.k * across);
  if (f.kind === 'wave') return main;
  return TORN_MIX[0] * main + TORN_MIX[1] * Math.sin(HARMONIC * f.k * along + p1);
}

/** How far the field moves the canvas point (x, y). */
export function displace(f: EdgeField, x: number, y: number): [number, number] {
  const fx = smooth(Math.min(x, f.width - x) / f.fade);
  const fy = smooth(Math.min(y, f.height - y) / f.fade);
  return [
    f.amp * fx * bend(f, y, x, f.phase[0], f.phase[2]),
    f.amp * fy * bend(f, x, y, f.phase[1], f.phase[3]),
  ];
}

/**
 * Rough noise along a closed outline, 0–1. Each octave has a whole number of
 * cells round the perimeter, so the outline closes without a step.
 */
function tearNoise(s: number, perimeter: number, grain: number, key: number): number {
  let total = 0;
  const octaves: [number, number, boolean][] = [
    [grain * 9, 0.34, true],
    [grain * 3, 0.28, false],
    [grain * 1.1, 0.22, false],
    [grain * 0.4, 0.16, false],
  ];
  octaves.forEach(([size, weight, rounded], o) => {
    const cells = Math.max(3, Math.round(perimeter / size));
    const t = (s / perimeter) * cells;
    const i = Math.floor(t);
    const frac = t - i;
    const a = hash(((i % cells) + cells) % cells, key + o * 101);
    const b = hash((((i + 1) % cells) + cells) % cells, key + o * 101);
    // The finer octaves join their cells with straight lines: a rip is jagged.
    const w = rounded ? smooth(frac) : frac;
    total += weight * (a + (b - a) * w);
  });
  return total;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 'paper' is the photo's whole outline; 'photo' is where its picture stops, inside the rim. */
export type EdgeLayer = 'paper' | 'photo';

/**
 * One layer of a photo's outline as a closed polygon: x, y pairs relative to
 * the box's top-left corner, clockwise from there.
 *
 * `inset` shrinks it inside its layer, for a border stroked within the photo.
 * `key` tells one photo's rip from another's.
 */
export function outline(
  f: EdgeField,
  box: Box,
  radius: number,
  layer: EdgeLayer,
  key: number,
  inset = 0,
): Float32Array {
  const torn = f.kind === 'torn';
  const { width: w, height: h } = box;
  // The picture peels back unevenly, a little further than the paper rips.
  const stray = torn ? (layer === 'paper' ? f.rough : f.rough * 1.1) : 0;

  // How much of the rim each side has: none where the photo runs off the
  // canvas, as a print that reaches the edge of its sheet has no border there.
  const reach = Math.max(1, (f.rim + stray) / 2);
  const sideShare = [
    smooth(box.y / reach), // top
    smooth((f.width - box.x - w) / reach), // right
    smooth((f.height - box.y - h) / reach), // bottom
    smooth(box.x / reach), // left
  ];
  const sideInset = sideShare.map((share) => inset + (torn && layer === 'photo' ? (f.rim + stray) * share : 0));
  const sideStray = sideShare.map((share) => (layer === 'photo' ? stray * share : stray));

  const x0 = Math.min(sideInset[3], w / 2);
  const y0 = Math.min(sideInset[0], h / 2);
  const x1 = Math.max(w - sideInset[1], w / 2);
  const y1 = Math.max(h - sideInset[2], h / 2);
  const r = Math.max(0, Math.min(radius - Math.max(...sideInset), (x1 - x0) / 2, (y1 - y0) / 2));

  const step = torn ? Math.max(1.2, Math.min(5, f.rough / 5)) : Math.max(3, Math.min(14, Math.PI / f.k / 12));
  // px, py, normal x, normal y, how far the rip may stray
  const base: number[] = [];
  const line = (ax: number, ay: number, bx: number, by: number, nx: number, ny: number, strayBy: number) => {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
    for (let i = 0; i <= n; i++) base.push(ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n, nx, ny, strayBy);
  };
  const arc = (cx: number, cy: number, from: number, strayBy: number) => {
    if (r <= 0) return;
    const n = Math.max(2, Math.ceil((r * Math.PI) / 2 / step));
    for (let i = 1; i < n; i++) {
      const a = from + (Math.PI / 2) * (i / n);
      base.push(cx + r * Math.cos(a), cy + r * Math.sin(a), Math.cos(a), Math.sin(a), strayBy);
    }
  };
  line(x0 + r, y0, x1 - r, y0, 0, -1, sideStray[0]);
  arc(x1 - r, y0 + r, -Math.PI / 2, Math.min(sideStray[0], sideStray[1]));
  line(x1, y0 + r, x1, y1 - r, 1, 0, sideStray[1]);
  arc(x1 - r, y1 - r, 0, Math.min(sideStray[1], sideStray[2]));
  line(x1 - r, y1, x0 + r, y1, 0, 1, sideStray[2]);
  arc(x0 + r, y1 - r, Math.PI / 2, Math.min(sideStray[2], sideStray[3]));
  line(x0, y1 - r, x0, y0 + r, -1, 0, sideStray[3]);
  arc(x0 + r, y0 + r, Math.PI, Math.min(sideStray[3], sideStray[0]));

  const count = base.length / 5;
  const out = new Float32Array(count * 2);
  // The box's own perimeter, whatever the inset: a border then gets the same
  // rip as the edge it runs along.
  const perimeter = Math.max(1, 2 * (w + h));
  const noiseKey = (f.seed * 7919 + key * 104729 + (layer === 'paper' ? 0 : 5003)) | 0;
  for (let i = 0; i < count; i++) {
    const px = base[i * 5];
    const py = base[i * 5 + 1];
    const [dx, dy] = displace(f, box.x + px, box.y + py);
    // Outwards only: an inward step at a square corner would loop the path.
    const lift = torn ? base[i * 5 + 4] * tearNoise((i / count) * perimeter, perimeter, f.rough, noiseKey) : 0;
    out[i * 2] = px + dx + base[i * 5 + 2] * lift;
    out[i * 2 + 1] = py + dy + base[i * 5 + 3] * lift;
  }
  return out;
}

/** How far a polygon from `outline` reaches outside its w×h box, at most. */
export function overhang(points: Float32Array, w: number, h: number): number {
  let most = 0;
  for (let i = 0; i < points.length; i += 2) {
    most = Math.max(most, -points[i], points[i] - w, -points[i + 1], points[i + 1] - h);
  }
  return most;
}

/** Add a polygon from `outline` to the current path, without starting a new one. */
export function tracePoints(ctx: CanvasRenderingContext2D, points: Float32Array): void {
  if (points.length < 6) return;
  ctx.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
  ctx.closePath();
}

/** Everything ImageNode draws one photo's edges with. */
export interface PhotoEdges {
  /** the whole outline: shadow, and the paper under a torn photo */
  paper: Float32Array;
  /** where the picture is clipped */
  photo: Float32Array;
  /** the photo's border runs along this, half its width inside `photo` */
  border: Float32Array | null;
  /** how far the picture must be drawn past its box to fill the outline */
  bleed: number;
  /** the paper's colour, or null when there is no rim to fill */
  rimColor: string | null;
}

export function photoEdges(f: EdgeField, box: Box, radius: number, key: number, borderWidth: number): PhotoEdges {
  const paper = outline(f, box, radius, 'paper', key);
  const rimmed = f.kind === 'torn' && f.rim > 0;
  // Without a rim the picture fills the paper, rip and all.
  const photo = rimmed ? outline(f, box, radius, 'photo', key) : paper;
  return {
    paper,
    photo,
    border: borderWidth > 0 ? outline(f, box, radius, rimmed ? 'photo' : 'paper', key, borderWidth / 2) : null,
    bleed: Math.max(0, Math.ceil(overhang(photo, box.width, box.height))),
    rimColor: rimmed ? f.rimColor : null,
  };
}
