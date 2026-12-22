import { describe, expect, it } from 'vitest';
import { EDGES, MAP_H, MAP_W, NODES, NODE_H, NODE_W, ZONES, arrowHead, edgePath, type EdgeId, type NodeId } from './map.js';

const nodeIds = Object.keys(NODES) as NodeId[];
const edgeIds = Object.keys(EDGES) as EdgeId[];
const box = (id: NodeId) => ({ x1: NODES[id].x, y1: NODES[id].y, x2: NODES[id].x + NODE_W, y2: NODES[id].y + NODE_H });

/** Whether a point lies on the border of a node. */
function onBorder([x, y]: readonly [number, number], id: NodeId): boolean {
  const b = box(id);
  const inX = x >= b.x1 && x <= b.x2;
  const inY = y >= b.y1 && y <= b.y2;
  return ((x === b.x1 || x === b.x2) && inY) || ((y === b.y1 || y === b.y2) && inX);
}

/** Whether a horizontal or vertical segment enters the inside of a node. */
function crosses(a: readonly [number, number], c: readonly [number, number], id: NodeId): boolean {
  const b = box(id);
  return Math.max(a[0], c[0]) > b.x1 && Math.min(a[0], c[0]) < b.x2 && Math.max(a[1], c[1]) > b.y1 && Math.min(a[1], c[1]) < b.y2;
}

describe('the map', () => {
  it('has every component inside the drawing and none over another', () => {
    expect(nodeIds).toHaveLength(16);
    for (const id of nodeIds) {
      const b = box(id);
      expect(b.x1 >= 0 && b.y1 >= 0 && b.x2 <= MAP_W && b.y2 <= MAP_H, id).toBe(true);
      for (const other of nodeIds) {
        if (other === id) continue;
        const o = box(other);
        expect(b.x1 < o.x2 && b.x2 > o.x1 && b.y1 < o.y2 && b.y2 > o.y1, `${id} over ${other}`).toBe(false);
      }
    }
  });
  it('starts and ends every line on the border of the two components it joins', () => {
    expect(edgeIds).toHaveLength(19);
    for (const id of edgeIds) {
      const { from, to, points } = EDGES[id];
      expect(id).toBe(`${from}-${to}`);
      expect(points.length, id).toBeGreaterThan(1);
      expect(onBorder(points[0]!, from), `${id} starts at ${points[0]}`).toBe(true);
      expect(onBorder(points.at(-1)!, to), `${id} ends at ${points.at(-1)}`).toBe(true);
    }
  });
  it('draws lines level or upright, and through no component', () => {
    for (const id of edgeIds) {
      const { points } = EDGES[id];
      for (let i = 1; i < points.length; i += 1) {
        const a = points[i - 1]!;
        const c = points[i]!;
        expect((a[0] === c[0]) !== (a[1] === c[1]), `${id} segment ${i}`).toBe(true);
        for (const node of nodeIds) expect(crosses(a, c, node), `${id} segment ${i} through ${node}`).toBe(false);
      }
    }
  });
  it('never lays two lines on top of each other', () => {
    const shared = new Set<string>();
    for (const a of edgeIds) {
      for (const b of edgeIds) {
        if (a >= b) continue;
        for (let i = 1; i < EDGES[a].points.length; i += 1) {
          for (let j = 1; j < EDGES[b].points.length; j += 1) {
            const [p, q] = [EDGES[a].points[i - 1]!, EDGES[a].points[i]!];
            const [r, s] = [EDGES[b].points[j - 1]!, EDGES[b].points[j]!];
            for (const [fixed, along] of [[0, 1], [1, 0]] as const) {
              if (p[fixed] !== q[fixed] || r[fixed] !== s[fixed] || p[fixed] !== r[fixed]) continue;
              const overlap = Math.min(Math.max(p[along], q[along]), Math.max(r[along], s[along])) - Math.max(Math.min(p[along], q[along]), Math.min(r[along], s[along]));
              if (overlap > 0) shared.add(`${a} ${b}`);
            }
          }
        }
      }
    }
    expect([...shared]).toEqual([]);
  });
  it('keeps the components of a zone inside it', () => {
    for (const zone of ZONES) {
      for (const id of zone.nodes) {
        const b = box(id);
        expect(b.x1 > zone.x && b.y1 > zone.y && b.x2 < zone.x + zone.w && b.y2 < zone.y + zone.h, `${id} in ${zone.id}`).toBe(true);
      }
    }
  });
});

describe('edgePath', () => {
  it('rounds every corner', () => {
    expect(edgePath([[0, 0], [100, 0], [100, 50]], 8)).toBe('M0 0L92 0Q100 0 100 8L100 50');
  });
  it('takes a smaller radius where a segment is short', () => {
    expect(edgePath([[0, 0], [10, 0], [10, 50]], 8)).toBe('M0 0L5 0Q10 0 10 5L10 50');
  });
  it('draws a straight line as one', () => {
    expect(edgePath([[0, 5], [40, 5]], 8)).toBe('M0 5L40 5');
  });
});

describe('arrowHead', () => {
  it('has its tip on the last or the first point and points along the line', () => {
    expect(arrowHead([[0, 0], [100, 0]], 'end')).toBe('M100 0L92 -4L92 4Z');
    expect(arrowHead([[0, 0], [100, 0]], 'start')).toBe('M0 0L8 4L8 -4Z');
    expect(arrowHead([[0, 0], [0, 50]], 'end')).toBe('M0 50L4 42L-4 42Z');
  });
});
