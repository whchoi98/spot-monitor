// The map of the system: where each component stands and how the lines run. Data and pure
// functions only; ArchMap.tsx draws it and flows.ts says what is lit. map.test.ts holds the
// drawing to its rules: no component over another, no line through a component or over a line.

export type NodeId =
  | 'browser' | 'cf' | 'alb'
  | 'api' | 'jobs' | 'fjob' | 'chronos'
  | 'ec2' | 'advisor' | 'hf' | 'build' | 'cw'
  | 'bedrock' | 's3' | 'ddb' | 'mbucket';

export type EdgeId =
  | 'browser-cf' | 'cf-alb' | 'alb-api' | 'api-bedrock' | 's3-api' | 'ddb-api'
  | 'ec2-jobs' | 'advisor-jobs' | 'hf-jobs' | 'jobs-s3' | 'jobs-ddb' | 'jobs-cw'
  | 'hf-build' | 'build-mbucket' | 'mbucket-chronos'
  | 'fjob-s3' | 'fjob-ddb' | 'fjob-chronos' | 'fjob-bedrock';

export type Point = readonly [number, number];

export const MAP_W = 1200;
export const MAP_H = 540;
export const NODE_W = 172;
export const NODE_H = 76;

// five columns and four rows
const [A, B, C, D, E] = [20, 232, 444, 700, 1008] as const;
const [R1, R2, R3, R4] = [56, 174, 292, 410] as const;

export const NODES: Readonly<Record<NodeId, { x: number; y: number }>> = {
  browser: { x: A, y: R1 },
  cf: { x: B, y: R1 },
  alb: { x: C, y: R1 },
  api: { x: D, y: R1 },
  bedrock: { x: E, y: R1 },
  ec2: { x: A, y: R2 },
  jobs: { x: D, y: R2 },
  s3: { x: E, y: R2 },
  advisor: { x: A, y: R3 },
  cw: { x: C, y: R3 },
  fjob: { x: D, y: R3 },
  ddb: { x: E, y: R3 },
  hf: { x: A, y: R4 },
  build: { x: B, y: R4 },
  chronos: { x: D, y: R4 },
  mbucket: { x: E, y: R4 },
};

export const ZONES: ReadonlyArray<{ id: 'sources' | 'cluster'; x: number; y: number; w: number; h: number; nodes: readonly NodeId[] }> = [
  { id: 'sources', x: 8, y: 148, w: 196, h: 352, nodes: ['ec2', 'advisor', 'hf'] },
  { id: 'cluster', x: 684, y: 30, w: 204, h: 470, nodes: ['api', 'jobs', 'fjob', 'chronos'] },
];

const edge = (from: NodeId, to: NodeId, ...points: Point[]): { from: NodeId; to: NodeId; points: readonly Point[] } => ({ from, to, points });

/** Each line runs from the component that owns the data or begins the call; flows.ts says which way it is used. */
export const EDGES: Readonly<Record<EdgeId, { from: NodeId; to: NodeId; points: readonly Point[] }>> = {
  'browser-cf': edge('browser', 'cf', [192, 94], [232, 94]),
  'cf-alb': edge('cf', 'alb', [404, 94], [444, 94]),
  'alb-api': edge('alb', 'api', [616, 94], [700, 94]),
  'api-bedrock': edge('api', 'bedrock', [872, 76], [1008, 76]),
  's3-api': edge('s3', 'api', [1008, 190], [976, 190], [976, 96], [872, 96]),
  'ddb-api': edge('ddb', 'api', [1008, 306], [956, 306], [956, 116], [872, 116]),
  'ec2-jobs': edge('ec2', 'jobs', [192, 194], [700, 194]),
  'advisor-jobs': edge('advisor', 'jobs', [192, 320], [424, 320], [424, 208], [700, 208]),
  'hf-jobs': edge('hf', 'jobs', [192, 428], [212, 428], [212, 389], [656, 389], [656, 236], [700, 236]),
  'jobs-s3': edge('jobs', 's3', [872, 212], [1008, 212]),
  'jobs-ddb': edge('jobs', 'ddb', [872, 232], [936, 232], [936, 322], [1008, 322]),
  'jobs-cw': edge('jobs', 'cw', [700, 222], [632, 222], [632, 330], [616, 330]),
  'hf-build': edge('hf', 'build', [192, 448], [232, 448]),
  'build-mbucket': edge('build', 'mbucket', [318, 486], [318, 516], [1094, 516], [1094, 486]),
  'mbucket-chronos': edge('mbucket', 'chronos', [1008, 448], [872, 448]),
  'fjob-s3': edge('fjob', 's3', [872, 304], [916, 304], [916, 238], [1008, 238]),
  'fjob-ddb': edge('fjob', 'ddb', [872, 352], [1008, 352]),
  'fjob-chronos': edge('fjob', 'chronos', [786, 368], [786, 410]),
  'fjob-bedrock': edge('fjob', 'bedrock', [872, 336], [992, 336], [992, 116], [1008, 116]),
};

/** The direction from one point to the next as -1, 0 or 1 each way, and the distance; segments are level or upright. */
function run(from: Point, to: Point): { dx: number; dy: number; length: number } {
  const [x, y] = [to[0] - from[0], to[1] - from[1]];
  return { dx: Math.sign(x), dy: Math.sign(y), length: Math.abs(x) + Math.abs(y) };
}

/** The path of a line with its corners rounded: by `radius`, or by half of a segment that is too short for it. */
export function edgePath(points: readonly Point[], radius: number): string {
  const first = points[0] as Point;
  let d = `M${first[0]} ${first[1]}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const corner = points[i] as Point;
    const before = run(points[i - 1] as Point, corner);
    const after = run(corner, points[i + 1] as Point);
    const r = Math.min(radius, before.length / 2, after.length / 2);
    d += `L${corner[0] - before.dx * r} ${corner[1] - before.dy * r}Q${corner[0]} ${corner[1]} ${corner[0] + after.dx * r} ${corner[1] + after.dy * r}`;
  }
  const last = points.at(-1) as Point;
  return `${d}L${last[0]} ${last[1]}`;
}

const HEAD_LENGTH = 8;
const HEAD_HALF = 4;

/** The arrowhead at one end of a line, pointing out of it. */
export function arrowHead(points: readonly Point[], end: 'start' | 'end'): string {
  const tip = (end === 'end' ? points.at(-1) : points[0]) as Point;
  const { dx, dy } = run((end === 'end' ? points.at(-2) : points[1]) as Point, tip);
  const [x, y] = [tip[0] - dx * HEAD_LENGTH, tip[1] - dy * HEAD_LENGTH];
  return `M${tip[0]} ${tip[1]}L${x + dy * HEAD_HALF} ${y - dx * HEAD_HALF}L${x - dy * HEAD_HALF} ${y + dx * HEAD_HALF}Z`;
}
