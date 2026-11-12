import { describe, expect, it } from 'vitest';
import type { EdgeKind, EdgeStyle } from '../types';
import { DEFAULT_EDGES, displace, hasEdges, outline, overhang, photoEdges, resolveEdges, type EdgeField } from './edges';

const W = 1080;
const H = 1350;
const style = (kind: EdgeKind, patch: Partial<EdgeStyle> = {}): EdgeStyle => ({ ...DEFAULT_EDGES, kind, ...patch });
const field = (kind: EdgeKind, patch: Partial<EdgeStyle> = {}, w = W, h = H): EdgeField => {
  const f = resolveEdges(style(kind, patch), w, h, true);
  if (!f) throw new Error('expected a field');
  return f;
};

/** Twice the signed area of a polygon from `outline`: positive when clockwise on screen. */
function area2(p: Float32Array): number {
  let a = 0;
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length;
    a += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return a;
}

const KINDS: EdgeKind[] = ['wave', 'torn'];
const EXTREMES = [0, 50, 100];

describe('resolveEdges', () => {
  it('gives no field for straight edges, or while the layout is unlocked', () => {
    expect(resolveEdges(undefined, W, H, true)).toBeNull();
    expect(resolveEdges(style('straight'), W, H, true)).toBeNull();
    expect(resolveEdges(style('torn'), W, H, false)).toBeNull();
    expect(resolveEdges(style('wave'), W, H, true)).not.toBeNull();
    expect(hasEdges({})).toBe(false);
    expect(hasEdges({ edges: style('straight') })).toBe(false);
    expect(hasEdges({ edges: style('wave') })).toBe(true);
  });

  it('measures against the canvas, so a larger canvas bends in proportion', () => {
    const small = field('wave');
    const large = field('wave', {}, W * 2, H * 2);
    expect(large.amp).toBeCloseTo(small.amp * 2, 6);
    expect(large.k).toBeCloseTo(small.k / 2, 9);
  });

  it('only torn paper has a rim and a rip', () => {
    expect(field('wave').rim).toBe(0);
    expect(field('wave').rough).toBe(0);
    expect(field('torn').rim).toBeGreaterThan(0);
    expect(field('torn', { rimWidth: 0 }).rim).toBe(0);
  });
});

describe('the displacement field', () => {
  it('never folds over itself, at any slider position', () => {
    // One-to-one means neighbouring photos can't cross: the Jacobian of
    // p -> p + displace(p) stays positive everywhere.
    const e = 0.25;
    for (const kind of KINDS) {
      for (const amount of EXTREMES) {
        for (const scale of EXTREMES) {
          for (const seed of [1, 7, 12345]) {
            const f = field(kind, { amount, scale, seed });
            let least = Infinity;
            for (let x = 0; x <= W; x += 9) {
              for (let y = 0; y <= H; y += 9) {
                const [ax, ay] = displace(f, x - e, y);
                const [bx, by] = displace(f, x + e, y);
                const [cx, cy] = displace(f, x, y - e);
                const [dx, dy] = displace(f, x, y + e);
                const xx = 1 + (bx - ax) / (2 * e);
                const yx = (by - ay) / (2 * e);
                const xy = (dx - cx) / (2 * e);
                const yy = 1 + (dy - cy) / (2 * e);
                least = Math.min(least, xx * yy - xy * yx);
              }
            }
            expect(least, `${kind} amount ${amount} scale ${scale} seed ${seed}`).toBeGreaterThan(0.15);
          }
        }
      }
    }
  });

  it('leaves the canvas edges where they are', () => {
    for (const kind of KINDS) {
      const f = field(kind, { amount: 100 });
      for (let t = 0; t <= 1; t += 0.05) {
        expect(Math.abs(displace(f, 0, t * H)[0])).toBe(0);
        expect(Math.abs(displace(f, W, t * H)[0])).toBe(0);
        expect(Math.abs(displace(f, t * W, 0)[1])).toBe(0);
        expect(Math.abs(displace(f, t * W, H)[1])).toBe(0);
      }
    }
  });

  it('bends the middle of the canvas', () => {
    const f = field('wave', { amount: 100 });
    let most = 0;
    for (let y = 300; y < 1000; y += 5) most = Math.max(most, Math.abs(displace(f, W / 2, y)[0]));
    expect(most).toBeGreaterThan(f.amp * 0.9);
    expect(most).toBeLessThanOrEqual(f.amp + 1e-9);
  });

  it('moves both sides of a gap together', () => {
    // A 12px gap between two photos keeps its width to within a pixel or so.
    const f = field('wave', { amount: 100, scale: 0 });
    for (let y = 100; y < H - 100; y += 7) {
      const left = 500 + displace(f, 500, y)[0];
      const right = 512 + displace(f, 512, y)[0];
      expect(Math.abs(right - left - 12)).toBeLessThan(2.5);
    }
  });

  it('changes with the seed', () => {
    const a = displace(field('wave', { seed: 1 }), 500, 600);
    const b = displace(field('wave', { seed: 2 }), 500, 600);
    expect(a).not.toEqual(b);
  });
});

describe('a photo outline', () => {
  const box = { x: 300, y: 400, width: 420, height: 380 };

  it('is the same every time, and differs between photos and seeds', () => {
    const f = field('torn');
    expect(outline(f, box, 0, 'paper', 3)).toEqual(outline(f, box, 0, 'paper', 3));
    expect(outline(f, box, 0, 'paper', 3)).not.toEqual(outline(f, box, 0, 'paper', 4));
    expect(outline(f, box, 0, 'paper', 3)).not.toEqual(outline(field('torn', { seed: 2 }), box, 0, 'paper', 3));
  });

  it('goes round clockwise and covers about the box', () => {
    for (const kind of KINDS) {
      for (const radius of [0, 40]) {
        const f = field(kind, { amount: 100 });
        const a = area2(outline(f, box, radius, 'paper', 1)) / 2;
        expect(a).toBeGreaterThan(box.width * box.height * 0.9);
        expect(a).toBeLessThan(box.width * box.height * 1.25);
      }
    }
  });

  it('stays within the bleed of its box, however small the photo', () => {
    for (const kind of KINDS) {
      const f = field(kind, { amount: 100, scale: 0 });
      for (const size of [24, 60, 300]) {
        const small = { x: 500, y: 500, width: size, height: size };
        const edges = photoEdges(f, small, 0, 0, 0);
        expect(overhang(edges.paper, size, size)).toBeLessThanOrEqual(f.amp * 1.5 + f.rough + 1e-6);
        expect(edges.bleed).toBeGreaterThanOrEqual(overhang(edges.photo, size, size) - 1e-6);
        for (const v of edges.paper) expect(Number.isFinite(v)).toBe(true);
      }
    }
  });

  it('keeps the picture inside the paper, with the rim between them', () => {
    const f = field('torn', { rimWidth: 100 });
    const edges = photoEdges(f, box, 0, 2, 0);
    expect(edges.rimColor).toBe('#ffffff');
    const paper = area2(edges.paper) / 2;
    const photo = area2(edges.photo) / 2;
    // A rim at least f.rim wide all round takes at least this much off.
    const least = f.rim * 2 * (box.width + box.height - 2 * f.rim);
    expect(paper - photo).toBeGreaterThan(least * 0.9);
  });

  it('has no rim where the photo runs off the canvas', () => {
    const f = field('torn', { rimWidth: 100 });
    const atEdge = { x: 0, y: 0, width: 400, height: 400 };
    const pts = outline(f, atEdge, 0, 'photo', 0);
    let leastX = Infinity;
    let leastY = Infinity;
    let mostX = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      leastX = Math.min(leastX, pts[i]);
      mostX = Math.max(mostX, pts[i]);
      leastY = Math.min(leastY, pts[i + 1]);
    }
    expect(leastX).toBeLessThanOrEqual(0);
    expect(leastY).toBeLessThanOrEqual(0);
    // The right-hand side is inside the canvas, so it keeps its rim.
    expect(mostX).toBeLessThan(400 - f.rim + f.amp + f.rough + 1e-6);
  });

  it('gives a wave no rim, and a rimless tear one outline for paper and picture', () => {
    const wave = photoEdges(field('wave'), box, 0, 0, 0);
    expect(wave.rimColor).toBeNull();
    expect(wave.photo).toBe(wave.paper);
    expect(wave.border).toBeNull();
    const bare = photoEdges(field('torn', { rimWidth: 0 }), box, 0, 0, 8);
    expect(bare.rimColor).toBeNull();
    expect(bare.photo).toBe(bare.paper);
    expect(bare.border).not.toBeNull();
  });

  it('runs a border just inside the picture edge', () => {
    const f = field('wave', { amount: 100 });
    const edges = photoEdges(f, box, 0, 0, 20);
    const outer = area2(edges.photo) / 2;
    const inner = area2(edges.border!) / 2;
    const expected = 10 * 2 * (box.width + box.height);
    expect(outer - inner).toBeGreaterThan(expected * 0.85);
    expect(outer - inner).toBeLessThan(expected * 1.15);
  });
});
