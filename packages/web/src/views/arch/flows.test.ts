import { describe, expect, it } from 'vitest';
import { FLOWS, FLOW_IDS, flowOf, litOf } from './flows.js';
import { EDGES, NODES, type EdgeId } from './map.js';

describe('the flows', () => {
  it('light a line only between two components of the same step', () => {
    for (const flow of FLOW_IDS) {
      for (const step of FLOWS[flow]) {
        expect(step.nodes.length, `${flow}.${step.id}`).toBeGreaterThan(0);
        for (const id of Object.keys(step.edges) as EdgeId[]) {
          expect(step.nodes, `${flow}.${step.id}: ${id}`).toContain(EDGES[id].from);
          expect(step.nodes, `${flow}.${step.id}: ${id}`).toContain(EDGES[id].to);
        }
      }
    }
  });
  it('have steps with names of their own', () => {
    for (const flow of FLOW_IDS) {
      const ids = FLOWS[flow].map((step) => step.id);
      expect(ids.length, flow).toBeGreaterThanOrEqual(5);
      expect(new Set(ids).size, flow).toBe(ids.length);
    }
  });
  it('leave no component and no line of the map unexplained', () => {
    const nodes = new Set<string>();
    const edges = new Set<string>();
    for (const flow of FLOW_IDS) {
      const lit = litOf(flow, null);
      for (const id of lit.nodes) nodes.add(id);
      for (const id of lit.edges.keys()) edges.add(id);
    }
    expect([...nodes].sort()).toEqual(Object.keys(NODES).sort());
    expect([...edges].sort()).toEqual(Object.keys(EDGES).sort());
  });
  it('show that opening a screen asks no model', () => {
    const { nodes } = litOf('view', null);
    expect(nodes.has('chronos')).toBe(false);
    expect(nodes.has('bedrock')).toBe(false);
  });
  it('show that the chat never reaches the GPU', () => {
    expect(litOf('chat', null).nodes.has('chronos')).toBe(false);
  });
});

describe('litOf', () => {
  it('gives one step as it is written', () => {
    const step = FLOWS.view[1]!;
    const lit = litOf('view', 1);
    expect([...lit.nodes].sort()).toEqual([...step.nodes].sort());
    expect(Object.fromEntries(lit.edges)).toEqual(step.edges);
  });
  it('gives the whole flow without a step, a line used both ways as such', () => {
    const { edges } = litOf('view', null);
    // the request goes one way and the answer comes back on the same line
    expect(edges.get('cf-alb')).toBe('both');
    expect(edges.get('s3-api')).toBe('fwd');
  });
  it('gives the whole flow for a step that is not there', () => {
    expect(litOf('view', 99).nodes.size).toBe(litOf('view', null).nodes.size);
  });
});

describe('flowOf', () => {
  it('reads the name of a flow and takes the first flow for anything else', () => {
    expect(flowOf('forecast')).toBe('forecast');
    for (const value of [null, '', 'x', 'constructor']) expect(flowOf(value)).toBe('view');
  });
});
