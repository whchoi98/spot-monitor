import { useRef } from 'react';
import styles from './ArchView.module.css';
import { litOf, type EdgeDir, type FlowId } from './flows.js';
import { ICONS } from './icons.js';
import { EDGES, MAP_H, MAP_W, NODES, NODE_H, NODE_W, ZONES, arrowHead, edgePath, type EdgeId, type NodeId } from './map.js';
import { useSideScroll, type Span } from './sideScroll.js';
import { useArchText } from './useArchText.js';

const RADIUS = 8;
const ICON = 28;
const PAD = 10;

/** The part of the map these components take, the first of them being where the data starts. */
function spanOf(path: readonly NodeId[]): Span | null {
  const lefts = path.map((id) => NODES[id].x);
  const [first] = lefts;
  return first === undefined ? null : { from: Math.min(...lefts), to: Math.max(...lefts) + NODE_W, first };
}

function Edge({ id, dir }: { id: EdgeId; dir: EdgeDir | undefined }) {
  const { points } = EDGES[id];
  const d = edgePath(points, RADIUS);
  return (
    <g className={styles.edge} data-edge={id} data-dir={dir}>
      <path className={styles.wire} d={d} />
      {dir && dir !== 'back' ? <path className={styles.head} d={arrowHead(points, 'end')} /> : null}
      {dir && dir !== 'fwd' ? <path className={styles.head} d={arrowHead(points, 'start')} /> : null}
      {dir && dir !== 'back' ? <path className={styles.dots} data-dots="fwd" d={d} /> : null}
      {dir && dir !== 'fwd' ? <path className={styles.dots} data-dots="back" d={d} /> : null}
    </g>
  );
}

function Node({ id, lit }: { id: NodeId; lit: boolean }) {
  const t = useArchText();
  const { x, y } = NODES[id];
  const icon = ICONS[id];
  return (
    <g className={styles.node} data-node={id} data-lit={lit ? '' : undefined} transform={`translate(${x} ${y})`}>
      <rect className={styles.nodeBox} width={NODE_W} height={NODE_H} rx={8} />
      <image className={icon.ink ? styles.ink : styles.icon} href={icon.src} x={PAD} y={PAD} width={ICON} height={ICON} />
      <text className={styles.nodeName} x={PAD + ICON + 8} y={PAD + ICON / 2 + 5}>
        {t(`arch.node.${id}`)}
      </text>
      <text className={styles.nodeRole} x={PAD} y={NODE_H - 14}>
        {t(`arch.node.${id}.role`)}
      </text>
    </g>
  );
}

interface ArchMapProps {
  flow: FlowId;
  /** the chosen step, or null for the whole flow */
  step: number | null;
  /** the components of the step in the order the data goes through them; none without a step */
  path: readonly NodeId[];
}

/**
 * The whole system in one drawing. What the flow or its step uses is lit, and dots run along its
 * lines in the direction the data goes. Where the drawing is wider than the screen it scrolls by
 * itself to the chosen step.
 */
export function ArchMap({ flow, step, path }: ArchMapProps) {
  const t = useArchText();
  const box = useRef<HTMLDivElement>(null);
  const { nodes, edges } = litOf(flow, step);

  useSideScroll(box, spanOf(path), MAP_W);

  // lit lines come last: a line that is off never crosses over one that is on
  const ids = (Object.keys(EDGES) as EdgeId[]).sort((a, b) => Number(edges.has(a)) - Number(edges.has(b)));
  return (
    // a box that scrolls has to be reachable with the keyboard
    <div ref={box} className={styles.mapBox} data-map="" role="group" aria-label={t('arch.map')} tabIndex={0}>
      <svg className={styles.map} viewBox={`0 0 ${MAP_W} ${MAP_H}`} aria-hidden="true" focusable="false">
        {ZONES.map((zone) => (
          <g key={zone.id} data-zone={zone.id}>
            <rect className={styles.zone} x={zone.x} y={zone.y} width={zone.w} height={zone.h} rx={10} />
            <text className={styles.zoneName} x={zone.x + 12} y={zone.y + 17}>
              {t(`arch.zone.${zone.id}`)}
            </text>
          </g>
        ))}
        {ids.map((id) => (
          <Edge key={id} id={id} dir={edges.get(id)} />
        ))}
        {(Object.keys(NODES) as NodeId[]).map((id) => (
          <Node key={id} id={id} lit={nodes.has(id)} />
        ))}
      </svg>
    </div>
  );
}
