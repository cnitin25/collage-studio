import { useMemo } from 'react';
import { useEditorStore } from '../../store/useEditorStore';
import { suggestLayouts } from '../../layout/suggest';
import type { LayoutType, Rect } from '../../layout/types';
import type { ImageItem } from '../../types';
import { DEFAULT_EDGES, EDGE_KINDS } from '../../utils/edges';
import CollapsiblePanel from './CollapsiblePanel';
import Slider from '../ui/Slider';
import ColorInput from '../ui/ColorInput';

const STRATEGIES: { type: LayoutType; label: string }[] = [
  { type: 'grid', label: 'Grid' },
  { type: 'justified', label: 'Justified' },
  { type: 'mosaic', label: 'Mosaic' },
  { type: 'masonry', label: 'Masonry' },
  { type: 'spotlight', label: 'Spotlight' },
];

function Thumb({ rects, cw, ch }: { rects: Rect[]; cw: number; ch: number }) {
  const W = 70;
  const H = Math.max(36, Math.round((W * ch) / cw));
  const sx = W / cw;
  const sy = H / ch;
  return (
    <svg className="thumb" viewBox={`0 0 ${W} ${H}`} width={W} height={H} preserveAspectRatio="none">
      <rect x={0} y={0} width={W} height={H} fill="var(--panel-hi)" />
      {rects.map((r, i) => (
        <rect
          key={i}
          x={r.x * sx}
          y={r.y * sy}
          width={Math.max(1, r.width * sx)}
          height={Math.max(1, r.height * sy)}
          rx={1.5}
          fill="#5a6173"
          stroke="var(--panel)"
          strokeWidth={1}
        />
      ))}
    </svg>
  );
}

export default function LayoutPanel() {
  const items = useEditorStore((s) => s.items);
  const canvas = useEditorStore((s) => s.canvas);
  const spacing = useEditorStore((s) => s.spacing);
  const lastLayout = useEditorStore((s) => s.lastLayout);
  const applyLayout = useEditorStore((s) => s.applyLayout);
  const shufflePhotos = useEditorStore((s) => s.shufflePhotos);
  const setSpacingLive = useEditorStore((s) => s.setSpacingLive);
  const beginChange = useEditorStore((s) => s.beginChange);
  const commitChange = useEditorStore((s) => s.commitChange);
  const setEdgeKind = useEditorStore((s) => s.setEdgeKind);
  const setEdgesLive = useEditorStore((s) => s.setEdgesLive);
  const rerollEdges = useEditorStore((s) => s.rerollEdges);
  // Locked: the arrangement can't change. Spacing still can, as the gaps
  // between curved edges are set with it.
  const layoutLocked = useEditorStore((s) => s.layoutLocked);
  const lockText = useEditorStore((s) => s.lockTextEnabled);
  const setLockText = useEditorStore((s) => s.setLockTextEnabled);
  const edges = canvas.edges ?? DEFAULT_EDGES;
  const curved = edges.kind !== 'straight';

  const imageItems = items.filter((it): it is ImageItem => it.type === 'image');
  const hasItems = imageItems.length > 0;

  const suggestions = useMemo(() => {
    if (imageItems.length < 2) return [];
    const aspects = imageItems.map((it) => it.naturalWidth / it.naturalHeight);
    return suggestLayouts(
      aspects,
      {
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        margin: spacing.margin,
        gutter: spacing.gutter,
        padding: spacing.padding,
      },
      3,
    );
  }, [imageItems, canvas.width, canvas.height, spacing]);

  return (
    <CollapsiblePanel title="Layout">
      <div className="chip-row wrap">
        {STRATEGIES.map((s) => (
          <button
            key={s.type}
            className={`chip ${lastLayout?.type === s.type ? 'is-active' : ''}`}
            disabled={!hasItems || layoutLocked}
            onClick={() => applyLayout({ type: s.type })}
          >
            {s.label}
          </button>
        ))}
      </div>

      <div className="chip-row" style={{ marginTop: 14 }}>
        <button
          className="chip"
          disabled={imageItems.length < 2 || layoutLocked}
          title="Shuffle photo order and reflow the canvas"
          onClick={() => shufflePhotos()}
        >
          Shuffle photos
        </button>
      </div>

      {hasItems && layoutLocked && (
        <p className="dim small layout-locked-note">
          Lock layout is on, so the arrangement stays as it is. Turn it off to pick another layout or shuffle.
        </p>
      )}
      {/* What Lock layout holds besides the photos. Always shown, so it can
          be set before locking. */}
      <label
        className="toggle-row"
        title="With Lock layout on, hold text and stickers in place as well as the photos"
      >
        <span>Lock text and stickers too</span>
        <input type="checkbox" checked={lockText} onChange={(e) => setLockText(e.target.checked)} />
      </label>

      {suggestions.length > 0 && (
        <>
          <p className="subhead">Suggested</p>
          {/* Layouts place photos in order, so the fit — and the ranking —
              is for the current order; Shuffle changes both. */}
          <p className="dim small suggestion-note">For the current photo order — Shuffle changes them.</p>
          <div className="suggestion-row">
            {suggestions.map((sg, i) => (
              <button
                key={i}
                className="suggestion"
                disabled={layoutLocked}
                title={`${sg.label} · ${Math.round(sg.score * 100)}% fit`}
                onClick={() => applyLayout(sg.spec)}
              >
                <Thumb rects={sg.rects} cw={canvas.width} ch={canvas.height} />
                <span className="suggestion-label">{Math.round(sg.score * 100)}% fit</span>
              </button>
            ))}
          </div>
        </>
      )}

      <div className="sliders">
        <Slider
          label="Outer margin"
          value={spacing.margin}
          min={0}
          max={140}
          disabled={!hasItems}
          onStart={() => beginChange('Outer margin')}
          onChange={(v) => setSpacingLive({ margin: v })}
          onEnd={commitChange}
        />
        <Slider
          label="Spacing"
          value={spacing.gutter}
          min={0}
          max={80}
          disabled={!hasItems}
          onStart={() => beginChange('Spacing')}
          onChange={(v) => setSpacingLive({ gutter: v })}
          onEnd={commitChange}
        />
        <Slider
          label="Padding"
          value={spacing.padding}
          min={0}
          max={60}
          disabled={!hasItems}
          onStart={() => beginChange('Padding')}
          onChange={(v) => setSpacingLive({ padding: v })}
          onEnd={commitChange}
        />
      </div>

      {/* The boundaries between photos. Anything but Straight locks the
          layout (the store does it): a photo that can be dragged always has
          its straight shape. */}
      <p className="subhead" data-panel-anchor="edges">
        Edges
      </p>
      <div className="chip-row wrap" role="group" aria-label="Photo edges">
        {EDGE_KINDS.map((k) => (
          <button
            key={k.kind}
            className={`chip ${edges.kind === k.kind ? 'is-active' : ''}`}
            aria-pressed={edges.kind === k.kind}
            disabled={!hasItems}
            onClick={() => setEdgeKind(k.kind)}
          >
            {k.label}
          </button>
        ))}
      </div>
      {curved && (
        <>
          <div className="sliders">
            <Slider
              label={edges.kind === 'torn' ? 'Roughness' : 'Bend'}
              suffix=""
              value={edges.amount}
              min={0}
              max={100}
              onStart={() => beginChange('Edge amount')}
              onChange={(v) => setEdgesLive({ amount: v })}
              onEnd={commitChange}
            />
            <Slider
              label="Curve length"
              suffix=""
              value={edges.scale}
              min={0}
              max={100}
              onStart={() => beginChange('Edge curve length')}
              onChange={(v) => setEdgesLive({ scale: v })}
              onEnd={commitChange}
            />
            {edges.kind === 'torn' && (
              <Slider
                label="Paper rim"
                suffix=""
                value={edges.rimWidth}
                min={0}
                max={100}
                onStart={() => beginChange('Paper rim')}
                onChange={(v) => setEdgesLive({ rimWidth: v })}
                onEnd={commitChange}
              />
            )}
          </div>
          <div className="color-row edges-row">
            {edges.kind === 'torn' && (
              <label className="color-field">
                <span>Paper</span>
                <ColorInput value={edges.rimColor} label="Paper colour" onLive={(c) => setEdgesLive({ rimColor: c })} />
              </label>
            )}
            <button className="chip" title="Draw the edges along a different curve" onClick={() => rerollEdges()}>
              New shape
            </button>
          </div>
          <p className="dim small">
            Lock layout is on: curved edges only show while it is. Turning it off puts them back to straight.
            {edges.kind === 'torn' && ' For rips that meet, set Spacing to 0.'}
          </p>
        </>
      )}
      {!hasItems && <p className="dim small">Add photos to arrange them.</p>}
      {hasItems && !lastLayout && (
        <p className="dim small">
          Custom sizes — spacing won't reflow until you click a layout above.
        </p>
      )}
    </CollapsiblePanel>
  );
}
