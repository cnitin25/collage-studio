import { beforeEach, describe, expect, it, vi } from 'vitest';

// itemBox measures text with Konva, which needs a real canvas (see history.test.ts).
vi.mock('../utils/itemBox', () => ({
  textHeight: (t: { fontSize: number }) => t.fontSize * 1.4,
  itemSize: (it: { type: string; width: number; height: number; fontSize?: number }) =>
    it.type === 'sticker' ? { width: it.fontSize, height: it.fontSize } : { width: it.width, height: it.height },
}));

const { useEditorStore, hasUnsavedChanges, savedRefOf } = await import('./useEditorStore');

const s = () => useEditorStore.getState();
const photo = () => ({ src: 'blob:test/photo', naturalWidth: 1200, naturalHeight: 800 });
const kind = () => s().canvas.edges?.kind ?? 'straight';

beforeEach(() => {
  s().resetProject();
  s().setLockTextEnabled(false);
  s().addImages([photo(), photo()]);
});

describe('choosing an edge style', () => {
  it('locks the layout, as one undo step', () => {
    expect(s().layoutLocked).toBe(false);
    s().setEdgeKind('torn');
    expect(kind()).toBe('torn');
    expect(s().layoutLocked).toBe(true);
    expect(s().historyLabels).toEqual(['Add photos', 'Edges: Torn paper']);

    s().undo();
    expect(kind()).toBe('straight');
    s().redo();
    expect(kind()).toBe('torn');
    expect(s().layoutLocked).toBe(true);
  });

  it('keeps the sliders when the style changes, and records nothing for the same style', () => {
    s().setEdgeKind('wave');
    s().setEdgesLive({ amount: 80, scale: 20 });
    s().setEdgeKind('torn');
    expect(s().canvas.edges).toMatchObject({ kind: 'torn', amount: 80, scale: 20 });
    const steps = s().past.length;
    s().setEdgeKind('torn');
    expect(s().past.length).toBe(steps);
  });

  it('going back to straight leaves the layout locked', () => {
    s().setEdgeKind('wave');
    s().setEdgeKind('straight');
    expect(kind()).toBe('straight');
    expect(s().layoutLocked).toBe(true);
  });

  it('a slider is one undo step for the whole drag', () => {
    s().setEdgeKind('wave');
    const steps = s().past.length;
    s().beginChange('Edge amount');
    for (const amount of [55, 60, 70]) s().setEdgesLive({ amount });
    s().commitChange();
    expect(s().past.length).toBe(steps + 1);
    s().undo();
    expect(s().canvas.edges?.amount).toBe(50);
  });

  it('New shape changes the seed, and only while the edges are curved', () => {
    s().rerollEdges();
    expect(s().canvas.edges).toBeUndefined();
    s().setEdgeKind('torn');
    const seed = s().canvas.edges!.seed;
    s().rerollEdges();
    expect(s().canvas.edges!.seed).not.toBe(seed);
    expect(s().historyLabels.at(-1)).toBe('New edge shape');
  });
});

describe('unlocking the layout', () => {
  it('puts curved edges back to straight, and undo brings back both', () => {
    s().setEdgeKind('torn');
    s().setEdgesLive({ amount: 70 });
    s().setLayoutLocked(false);
    expect(s().layoutLocked).toBe(false);
    expect(s().canvas.edges).toMatchObject({ kind: 'straight', amount: 70 });
    expect(s().historyLabels.at(-1)).toBe('Unlock layout');

    s().undo();
    expect(kind()).toBe('torn');
    expect(s().layoutLocked).toBe(true);
  });

  it('records nothing when the edges are straight', () => {
    s().setLayoutLocked(true);
    const steps = s().past.length;
    s().setLayoutLocked(false);
    expect(s().past.length).toBe(steps);
    expect(s().layoutLocked).toBe(false);
  });

  it('never leaves curved edges on an unlocked layout, whatever undo and redo land on', () => {
    s().setEdgeKind('wave');
    s().setLayoutLocked(false);
    s().updateItem(s().items[0].id, { x: 5 });
    for (let i = 0; i < 4; i++) {
      s().undo();
      expect(kind() === 'straight' || s().layoutLocked).toBe(true);
    }
    for (let i = 0; i < 4; i++) {
      s().redo();
      expect(kind() === 'straight' || s().layoutLocked).toBe(true);
    }
  });
});

describe('a locked layout', () => {
  const boxes = () => s().items.map((it) => [it.id, it.x, it.y, it.width, it.height]);

  it('keeps its arrangement: no new layout, no shuffle, nothing recorded', () => {
    s().applyLayout({ type: 'grid', cols: 2 });
    s().setEdgeKind('wave');
    const before = boxes();
    const steps = s().past.length;
    s().applyLayout({ type: 'grid', cols: 1 });
    s().applyLayout({ type: 'mosaic' });
    s().shufflePhotos();
    expect(boxes()).toEqual(before);
    expect(s().lastLayout).toEqual({ type: 'grid', cols: 2 });
    expect(s().past.length).toBe(steps);
  });

  it('still takes a new spacing, and a new layout once unlocked', () => {
    s().applyLayout({ type: 'grid', cols: 2 });
    s().setLayoutLocked(true);
    const before = boxes();
    s().setSpacingLive({ gutter: 0 });
    expect(boxes()).not.toEqual(before);
    s().setLayoutLocked(false);
    s().applyLayout({ type: 'grid', cols: 1 });
    expect(s().lastLayout).toEqual({ type: 'grid', cols: 1 });
  });
});

describe('what a locked layout holds', () => {
  const place = (id: string) => {
    const it = s().items.find((i) => i.id === id)!;
    return [it.x, it.y, it.width, it.height, it.rotation];
  };
  const tryToMove = (id: string) => {
    s().select(id);
    s().alignItems('left');
    s().alignItems('bottom');
    s().rotateItem(id, 90);
    s().nudgeSelected(7, 3);
  };

  it('a photo: no aligning, rotating or nudging, and nothing recorded', () => {
    const id = s().items[0].id;
    s().setLayoutLocked(true);
    const before = place(id);
    const steps = s().past.length;
    tryToMove(id);
    expect(place(id)).toEqual(before);
    expect(s().past.length).toBe(steps);

    s().setLayoutLocked(false);
    tryToMove(id);
    expect(place(id)).not.toEqual(before);
  });

  it('the canvas size, which would place every photo again', () => {
    s().applyLayout({ type: 'grid', cols: 2 });
    s().setLayoutLocked(true);
    const { width, height } = s().canvas;
    s().setCanvasSize(width * 2, height);
    expect(s().canvas).toMatchObject({ width, height });
    s().setLayoutLocked(false);
    s().setCanvasSize(width * 2, height);
    expect(s().canvas.width).toBe(width * 2);
  });

  it('not text or stickers, unless it is set to hold them too', () => {
    s().addText();
    s().addSticker('⭐');
    const loose = s().items.filter((i) => i.type !== 'image').map((i) => i.id);
    expect(loose).toHaveLength(2);
    s().setLayoutLocked(true);
    for (const id of loose) {
      const before = place(id);
      tryToMove(id);
      expect(place(id), 'free on a locked layout').not.toEqual(before);
    }

    s().setLockTextEnabled(true);
    for (const id of loose) {
      const before = place(id);
      tryToMove(id);
      expect(place(id), 'held once the lock includes them').toEqual(before);
    }
  });

  it('text selected together with a photo: the photo holds the whole selection', () => {
    s().addText();
    const text = s().items.find((i) => i.type === 'text')!.id;
    const photoId = s().items[0].id;
    s().setLayoutLocked(true);
    s().selectMany([photoId, text]);
    const before = [place(photoId), place(text)];
    s().alignItems('left');
    s().nudgeSelected(5, 5);
    expect([place(photoId), place(text)]).toEqual(before);
  });
});

describe('the lock and the edges in a saved project', () => {
  const stateNow = () => ({
    canvas: s().canvas,
    items: s().items,
    spacing: s().spacing,
    lastLayout: s().lastLayout,
    layoutLocked: s().layoutLocked,
  });

  it('come back as they were saved', () => {
    s().setEdgeKind('torn');
    const saved = stateNow();
    s().resetProject();
    expect(s().layoutLocked).toBe(false);
    s().loadSerializedState(saved, 'proj_x', 'Trip', 1);
    expect(kind()).toBe('torn');
    expect(s().layoutLocked).toBe(true);
    expect(hasUnsavedChanges(s())).toBe(false);
  });

  it('a project saved before the lock was stored opens unlocked, or locked if it has curved edges', () => {
    const { layoutLocked: _unused, ...old } = stateNow();
    void _unused;
    s().setLayoutLocked(true);
    s().loadSerializedState(old, 'proj_y', 'Old', 1);
    expect(s().layoutLocked).toBe(false);

    s().setEdgeKind('wave');
    const { layoutLocked: _alsoUnused, ...curved } = stateNow();
    void _alsoUnused;
    s().resetProject();
    s().loadSerializedState(curved, 'proj_z', 'Curved', 1);
    expect(s().layoutLocked).toBe(true);
  });

  it('a changed lock is unsaved work, so auto-save stores it', () => {
    s().markSaved(savedRefOf(s()));
    expect(hasUnsavedChanges(s())).toBe(false);
    s().setLayoutLocked(true);
    expect(hasUnsavedChanges(s())).toBe(true);
    s().setLayoutLocked(false);
    expect(hasUnsavedChanges(s())).toBe(false);
  });
});
