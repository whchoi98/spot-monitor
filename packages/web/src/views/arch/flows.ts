import type { EdgeId, NodeId } from './map.js';

// What moves in the system, one flow at a time and step by step. The texts of a step are the
// messages arch.<flow>.<step>.title, .value and .text.

export const FLOW_IDS = ['view', 'collect', 'forecast', 'chat'] as const;
export type FlowId = (typeof FLOW_IDS)[number];

/** Which way a line is used: as it is drawn on the map, against that, or there and back. */
export type EdgeDir = 'fwd' | 'back' | 'both';

export interface FlowStep {
  id: string;
  /** in the order the data goes through them: the screen names them in this order */
  nodes: readonly NodeId[];
  edges: Partial<Record<EdgeId, EdgeDir>>;
}

const VIEW = [
  { id: 'page', nodes: ['browser', 'cf'], edges: { 'browser-cf': 'both' } },
  { id: 'request', nodes: ['browser', 'cf', 'alb', 'api'], edges: { 'browser-cf': 'fwd', 'cf-alb': 'fwd', 'alb-api': 'fwd' } },
  { id: 'memory', nodes: ['s3', 'api'], edges: { 's3-api': 'fwd' } },
  { id: 'history', nodes: ['ddb', 'api'], edges: { 'ddb-api': 'fwd' } },
  { id: 'draw', nodes: ['api', 'alb', 'cf', 'browser'], edges: { 'alb-api': 'back', 'cf-alb': 'back', 'browser-cf': 'back' } },
] as const satisfies readonly FlowStep[];

const COLLECT = [
  { id: 'start', nodes: ['jobs'], edges: {} },
  { id: 'read', nodes: ['ec2', 'advisor', 'hf', 'jobs'], edges: { 'ec2-jobs': 'fwd', 'advisor-jobs': 'fwd', 'hf-jobs': 'fwd' } },
  { id: 'series', nodes: ['jobs', 'ddb'], edges: { 'jobs-ddb': 'fwd' } },
  { id: 'snapshot', nodes: ['jobs', 's3'], edges: { 'jobs-s3': 'both' } },
  { id: 'watch', nodes: ['jobs', 'cw'], edges: { 'jobs-cw': 'fwd' } },
] as const satisfies readonly FlowStep[];

const FORECAST = [
  { id: 'prepare', nodes: ['hf', 'build', 'mbucket', 'chronos'], edges: { 'hf-build': 'fwd', 'build-mbucket': 'fwd', 'mbucket-chronos': 'fwd' } },
  { id: 'history', nodes: ['s3', 'ddb', 'fjob'], edges: { 'fjob-s3': 'back', 'fjob-ddb': 'back' } },
  { id: 'grid', nodes: ['fjob'], edges: {} },
  { id: 'predict', nodes: ['fjob', 'chronos'], edges: { 'fjob-chronos': 'both' } },
  { id: 'store', nodes: ['fjob', 's3'], edges: { 'fjob-s3': 'fwd' } },
  { id: 'explain', nodes: ['fjob', 'bedrock', 'ddb'], edges: { 'fjob-bedrock': 'both', 'fjob-ddb': 'fwd' } },
  { id: 'check', nodes: ['s3', 'ddb', 'fjob'], edges: { 'fjob-s3': 'both', 'fjob-ddb': 'back' } },
] as const satisfies readonly FlowStep[];

const CHAT = [
  { id: 'ask', nodes: ['browser', 'cf', 'alb', 'api'], edges: { 'browser-cf': 'fwd', 'cf-alb': 'fwd', 'alb-api': 'fwd' } },
  { id: 'think', nodes: ['api', 'bedrock'], edges: { 'api-bedrock': 'fwd' } },
  { id: 'tools', nodes: ['s3', 'ddb', 'api'], edges: { 's3-api': 'fwd', 'ddb-api': 'fwd' } },
  { id: 'answer', nodes: ['api', 'bedrock'], edges: { 'api-bedrock': 'both' } },
  { id: 'stream', nodes: ['api', 'alb', 'cf', 'browser'], edges: { 'alb-api': 'back', 'cf-alb': 'back', 'browser-cf': 'back' } },
] as const satisfies readonly FlowStep[];

const TABLE = { view: VIEW, collect: COLLECT, forecast: FORECAST, chat: CHAT } as const;

/** The name of a step with its flow, such as view.page: each has its messages. */
export type StepKey = { [F in FlowId]: `${F}.${(typeof TABLE)[F][number]['id']}` }[FlowId];

export const FLOWS: Readonly<Record<FlowId, readonly FlowStep[]>> = TABLE;

/** The flow of the address; the first one for none or a name that is not one. */
export function flowOf(value: string | null): FlowId {
  return FLOW_IDS.find((id) => id === value) ?? FLOW_IDS[0];
}

/** What a step lights, or the whole flow without a step: a line that is used both ways in it is `both`. */
export function litOf(flow: FlowId, step: number | null): { nodes: ReadonlySet<NodeId>; edges: ReadonlyMap<EdgeId, EdgeDir> } {
  const one = step == null ? undefined : FLOWS[flow][step];
  const nodes = new Set<NodeId>();
  const edges = new Map<EdgeId, EdgeDir>();
  for (const s of one ? [one] : FLOWS[flow]) {
    for (const id of s.nodes) nodes.add(id);
    for (const [id, dir] of Object.entries(s.edges) as Array<[EdgeId, EdgeDir]>) {
      const before = edges.get(id);
      edges.set(id, before === undefined || before === dir ? dir : 'both');
    }
  }
  return { nodes, edges };
}
