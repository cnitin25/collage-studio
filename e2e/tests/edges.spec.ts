import { test, expect, type Page } from '@playwright/test';
import { act, addImage, analyzeExport, exportImage, state } from './helpers';

// Curved and torn boundaries between photos (Layout → Edges): they need the
// layout locked, unlocking asks before taking them away, they come back with
// a saved project, and an export draws what the controls say.

const edgeChip = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Photo edges' }).getByRole('button', { name, exact: true });
const lockToggle = (page: Page) => page.locator('.mode-toggles:visible').getByRole('button', { name: 'Lock layout' });
const edgeKind = (page: Page) => state<string>(page, "s.canvas.edges?.kind ?? 'straight'");

/** Two green photos side by side on a blue canvas, filling it. */
async function twoPhotos(page: Page, gutter: number) {
  await addImage(page, 'solid');
  await addImage(page, 'solid');
  await act(
    page,
    `s.setBackground({ backgroundType: 'color', backgroundColor: '#0000ff' });
     s.applyLayout({ type: 'grid', cols: 2 });
     s.setSpacingLive({ margin: 0, gutter: ${gutter}, padding: 0 })`,
  );
}

/** Each sampled row of an export as runs of G(reen photo), B(lue background) and M(agenta paper). */
function rowRuns(page: Page, download: Parameters<typeof analyzeExport>[1]) {
  return analyzeExport(page, download, (px, w, h) => {
    const rows: [string, number, number][][] = [];
    for (let y = Math.round(h * 0.15); y < h * 0.85; y += 25) {
      const runs: [string, number, number][] = [];
      for (let x = 0; x < w; x++) {
        const [r, g, b] = px(x, y);
        const k =
          g > 200 && r < 80 && b < 80 ? 'G' : b > 200 && r < 80 && g < 80 ? 'B' : r > 200 && b > 200 && g < 80 ? 'M' : '?';
        if (k === '?') continue; // an anti-aliased pixel between two colours
        const last = runs[runs.length - 1];
        if (last && last[0] === k) last[2] = x;
        else runs.push([k, x, x]);
      }
      rows.push(runs);
    }
    return rows;
  });
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!window.__editorStore);
});

test('choosing an edge style locks the layout, and unlocking asks before the edges are lost', async ({ page }) => {
  await twoPhotos(page, 12);
  await act(page, `s.requestPanel('Layout', 'edges')`);
  await expect(lockToggle(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(edgeChip(page, 'Straight')).toHaveAttribute('aria-pressed', 'true');

  await edgeChip(page, 'Torn paper').click();
  expect(await edgeKind(page)).toBe('torn');
  await expect(lockToggle(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Lock layout is on: curved edges only show while it is.')).toBeVisible();
  await expect(page.getByRole('slider', { name: 'Paper rim' })).toBeVisible();

  // Cancel: nothing changes.
  let asked = '';
  page.once('dialog', (d) => {
    asked = d.message();
    void d.dismiss();
  });
  await lockToggle(page).click();
  expect(asked).toContain('All curved boundaries will be lost if disabled');
  expect(await edgeKind(page)).toBe('torn');
  await expect(lockToggle(page)).toHaveAttribute('aria-pressed', 'true');

  // OK: unlocked and straight, and one Undo brings back both.
  page.once('dialog', (d) => void d.accept());
  await lockToggle(page).click();
  expect(await edgeKind(page)).toBe('straight');
  await expect(lockToggle(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(edgeChip(page, 'Straight')).toHaveAttribute('aria-pressed', 'true');

  await act(page, 's.undo()');
  expect(await edgeKind(page)).toBe('torn');
  await expect(lockToggle(page)).toHaveAttribute('aria-pressed', 'true');

  // With straight edges, the lock comes off without a question.
  await edgeChip(page, 'Straight').click();
  let dialogs = 0;
  page.on('dialog', (d) => {
    dialogs++;
    void d.dismiss();
  });
  await lockToggle(page).click();
  await expect(lockToggle(page)).toHaveAttribute('aria-pressed', 'false');
  expect(dialogs).toBe(0);
});

test('a wave bends the gap between two photos in an export and keeps its width', async ({ page }) => {
  await twoPhotos(page, 12);
  const gapOf = async () => {
    const rows = await rowRuns(page, await exportImage(page, 'png', 1));
    return rows.map((runs) => {
      expect(runs.map((r) => r[0]).join(''), 'photo, gap, photo').toBe('GBG');
      return { centre: (runs[1][1] + runs[1][2]) / 2, width: runs[1][2] - runs[1][1] + 1 };
    });
  };

  const straight = await gapOf();
  expect(Math.max(...straight.map((g) => g.centre)) - Math.min(...straight.map((g) => g.centre))).toBe(0);

  await act(page, `s.setEdgeKind('wave'); s.setEdgesLive({ amount: 100, scale: 30 })`);
  const waved = await gapOf();
  const centres = waved.map((g) => g.centre);
  expect(Math.max(...centres) - Math.min(...centres), 'the gap wanders').toBeGreaterThan(15);
  // About the spacing all the way along: the bend squeezes it a little here
  // and stretches it a little there, and it never closes.
  const mean = waved.reduce((sum, g) => sum + g.width, 0) / waved.length;
  expect(Math.abs(mean - 12), 'and stays the spacing wide').toBeLessThan(2);
  for (const g of waved) {
    expect(g.width).toBeGreaterThanOrEqual(7);
    expect(g.width).toBeLessThanOrEqual(17);
  }

  // Unlocked, the export matches the screen again: straight.
  await act(page, 's.setLayoutLocked(false)');
  const after = await gapOf();
  expect(after).toEqual(straight);
});

test('torn paper shows a paper rim between touching photos, and none at the canvas edge', async ({ page }) => {
  await twoPhotos(page, 0);
  await act(page, `s.setEdgeKind('torn'); s.setEdgesLive({ rimColor: '#ff00ff', rimWidth: 50 })`);
  const rows = await rowRuns(page, await exportImage(page, 'png', 1));
  // 50 on a 1080 canvas is a rim of at least 16px on each photo.
  const widths = rows.map((runs) => {
    expect(runs.map((r) => r[0]).join(''), 'photo, paper, photo: no background between rips that meet').toBe('GMG');
    expect(runs[0][1], 'the photo runs to the canvas edge').toBeLessThanOrEqual(1);
    return runs[1][2] - runs[1][1] + 1;
  });
  expect(Math.min(...widths)).toBeGreaterThanOrEqual(30);
  expect(Math.max(...widths)).toBeLessThan(90);
  expect(new Set(widths).size, 'a rip, not a ruled line').toBeGreaterThan(3);
});

test('a rotated photo and a round one keep their own shape', async ({ page }) => {
  await twoPhotos(page, 12);
  await act(page, `s.setEdgeKind('wave'); s.setEdgesLive({ amount: 100 })`);
  const clipOf = (index: number) =>
    page.evaluate((index) => {
      const s = window.__editorStore.getState();
      const group = window.Konva.stages[0].findOne<import('konva').default.Group>(`#${s.items[index].id}`)!;
      const calls: string[] = [];
      const ctx = new Proxy(
        {},
        { get: (_t, name) => (...args: number[]) => void calls.push(`${String(name)}:${args.length}`) },
      );
      const clip = group
        .getChildren()
        .map((c) => (c.attrs as { clipFunc?: (c: unknown) => void }).clipFunc)
        .find((f) => !!f)!;
      clip(ctx);
      return calls.filter((c) => c.startsWith('lineTo')).length;
    }, index);

  // A curved outline is a polygon of many points; a plain shape draws none.
  expect(await clipOf(0)).toBeGreaterThan(50);
  await act(page, `s.updateItem(s.items[0].id, { rotation: 10 })`);
  expect(await clipOf(0)).toBe(0);
  await act(page, `s.updateItem(s.items[1].id, { clipShape: 'circle' })`);
  expect(await clipOf(1)).toBe(0);
});

test('a locked layout keeps its arrangement: layouts, suggestions and Shuffle are off', async ({ page }) => {
  await twoPhotos(page, 12);
  await act(page, `s.setEdgeKind('torn'); s.requestPanel('Layout')`);
  const boxes = () => state<number[][]>(page, 's.items.map((it) => [it.x, it.y, it.width, it.height])');
  const before = await boxes();

  const panel = page.locator('[data-panel-title="Layout"]');
  await expect(panel.getByText('Lock layout is on, so the arrangement stays as it is.')).toBeVisible();
  await expect(panel.locator('.suggestion').first()).toBeDisabled();
  for (const name of ['Grid', 'Mosaic', 'Shuffle photos']) {
    await expect(panel.getByRole('button', { name, exact: true })).toBeDisabled();
  }
  // Not just greyed out: a forced click changes nothing either.
  await panel.locator('.suggestion').first().click({ force: true });
  expect(await boxes()).toEqual(before);
  // Spacing still works: it sets the gaps between the edges.
  await expect(panel.getByRole('slider', { name: 'Spacing' })).toBeEnabled();

  page.once('dialog', (d) => void d.accept());
  await lockToggle(page).click();
  await expect(panel.locator('.suggestion').first()).toBeEnabled();
  await panel.getByRole('button', { name: 'Mosaic', exact: true }).click();
  expect(await state<string>(page, 's.lastLayout.type')).toBe('mosaic');
});

test('a selected photo is outlined on a locked layout, with no handles, and cannot be dragged', async ({ page }) => {
  await twoPhotos(page, 12);
  const outline = () =>
    page.evaluate(() => {
      const tr = window.Konva.stages[0].findOne<import('konva').default.Transformer>('Transformer')!;
      return {
        nodes: tr.nodes().map((n) => n.id()),
        handles: tr.find('._anchor').filter((a) => a.visible()).length,
        width: tr.borderStrokeWidth(),
      };
    });
  await act(page, `s.setEdgeKind('wave'); s.select(s.items[1].id)`);
  const id = await state<string>(page, 's.items[1].id');
  await expect.poll(async () => (await outline()).nodes).toEqual([id]);
  expect((await outline()).handles).toBe(0);
  expect((await outline()).width).toBe(2);

  // Dragging it still does nothing.
  const { box, scale } = await (async () => {
    const b = (await page.locator('.konvajs-content').boundingBox())!;
    return { box: b, scale: b.width / (await state<number>(page, 's.canvas.width')) };
  })();
  const it = await state<{ x: number; y: number; width: number; height: number }>(page, 's.items[1]');
  const cx = box.x + (it.x + it.width / 2) * scale;
  const cy = box.y + (it.y + it.height / 2) * scale;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 80, cy + 40, { steps: 5 });
  await page.mouse.up();
  expect(await state(page, 's.items[1]')).toMatchObject({ x: it.x, y: it.y });

  // Unlocked, the handles are back.
  await act(page, `s.setEdgeKind('straight'); s.setLayoutLocked(false)`);
  await expect.poll(async () => (await outline()).handles).toBeGreaterThan(0);
});

test('text stays movable on a locked layout, until the lock is set to hold it too', async ({ page }) => {
  await twoPhotos(page, 12);
  await act(page, `s.addText(); s.stopEditingText(); s.select(null); s.setEdgeKind('wave'); s.requestPanel('Layout')`);
  const text = () => state<{ id: string; x: number; y: number; width: number }>(page, "s.items.find((i) => i.type === 'text')");
  const dragText = async () => {
    const t = await text();
    const b = (await page.locator('.konvajs-content').boundingBox())!;
    const scale = b.width / (await state<number>(page, 's.canvas.width'));
    const x = b.x + (t.x + t.width / 2) * scale;
    const y = b.y + (t.y + 20) * scale;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y + 90, { steps: 6 });
    await page.mouse.up();
  };

  const start = await text();
  await dragText();
  const moved = await text();
  expect(moved.y - start.y, 'dragged, though the layout is locked').toBeGreaterThan(40);
  // Selected, it has its handles too, unlike a locked photo.
  await act(page, `s.select('${moved.id}')`);
  const handles = () =>
    page.evaluate(() => {
      const tr = window.Konva.stages[0].findOne<import('konva').default.Transformer>('Transformer')!;
      return tr.nodes().length === 1 ? tr.find('._anchor').filter((a) => a.visible()).length : -1;
    });
  await expect.poll(handles).toBeGreaterThan(0);

  await page.getByRole('checkbox', { name: 'Lock text and stickers too' }).check();
  await expect.poll(handles).toBe(0);
  await dragText();
  expect(await text()).toMatchObject({ x: moved.x, y: moved.y });
});

test('a locked layout keeps its canvas size, and its photos where they are', async ({ page }) => {
  await twoPhotos(page, 12);
  await act(page, `s.setEdgeKind('torn'); s.select(s.items[0].id); s.requestPanel('Canvas')`);
  const canvasPanel = page.locator('[data-panel-title="Canvas"]');
  await expect(canvasPanel.getByText('Lock layout is on, so the canvas keeps its size.')).toBeVisible();
  for (const preset of await canvasPanel.locator('.preset').all()) await expect(preset).toBeDisabled();
  await expect(canvasPanel.getByRole('button', { name: 'Apply' })).toBeDisabled();

  await act(page, `s.requestPanel('Photo Alignment')`);
  const align = page.locator('[data-panel-title="Photo Alignment"]');
  for (const btn of await align.locator('.align-btn').all()) await expect(btn).toBeDisabled();
  await expect(align.getByText('Lock layout is on, so the selection stays where it is.')).toBeVisible();

  await act(page, `s.requestPanel('Crop and Arrange')`);
  const arrange = page.locator('[data-panel-title="Crop and Arrange"]');
  await expect(arrange.getByRole('button', { name: '↻ 90°' })).toBeDisabled();
  await expect(arrange.getByRole('slider', { name: 'Size (width)' })).toBeDisabled();
});

test('the edges and the lock come back with the saved project', async ({ page }) => {
  await twoPhotos(page, 0);
  await act(page, `s.setEdgeKind('torn'); s.setEdgesLive({ amount: 70, rimColor: '#fff0d0' })`);
  await page.locator('.toolbar-secondary').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.toast')).toHaveText('Saved');

  await page.reload();
  await page.waitForFunction(() => !!window.__editorStore);
  await expect.poll(() => state<number>(page, 's.items.length')).toBe(2);
  expect(await state(page, 's.canvas.edges')).toMatchObject({ kind: 'torn', amount: 70, rimColor: '#fff0d0' });
  expect(await state<boolean>(page, 's.layoutLocked')).toBe(true);
  await expect(lockToggle(page)).toHaveAttribute('aria-pressed', 'true');
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the edge styles are in the Layout section of the tools sheet', async ({ page }) => {
    await twoPhotos(page, 0);
    await page.locator('.toolbar-tools-toggle').click();
    await act(page, `s.requestPanel('Layout', 'edges')`);
    await edgeChip(page, 'Torn paper').tap();
    expect(await edgeKind(page)).toBe('torn');
    await expect(lockToggle(page)).toHaveAttribute('aria-pressed', 'true');
    for (const name of ['Roughness', 'Curve length', 'Paper rim']) {
      await expect(page.getByRole('slider', { name })).toBeAttached();
    }
    // Nothing in the section is wider than the sheet.
    const pane = (await page.locator('.inspector-pane').boundingBox())!;
    for (const el of await page.locator('.edges-row > *').all()) {
      const box = (await el.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width + 1);
    }
  });
});
