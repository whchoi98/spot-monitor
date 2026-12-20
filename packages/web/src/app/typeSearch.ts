import { parseType, sizeRank } from '@spot-monitor/shared';

export interface TypeMatches {
  /** the best matches, at most `limit` */
  matches: string[];
  /** how many types matched in all */
  total: number;
}

const byName = new Intl.Collator('en', { numeric: true });

/** 0 exact, 1 starts with the query, 2 starts with it when the dot is left out, 3 contains it; -1 no match. */
function rank(type: string, query: string, bare: string): number {
  if (type === query) return 0;
  if (type.startsWith(query)) return 1;
  if (type.replace('.', '').startsWith(bare)) return 2;
  if (type.includes(query)) return 3;
  return -1;
}

/**
 * Instance types whose name matches what was typed. Case, spaces and the dot are optional
 * ('G6E 4x' finds g6e.4xlarge). Better matches come first; equal ones by family, then by size.
 */
export function searchTypes(types: readonly string[], text: string, limit: number): TypeMatches {
  const query = text.toLowerCase().replace(/\s+/g, '');
  if (query === '') return { matches: [], total: 0 };
  const bare = query.replace('.', '');
  const found: Array<{ type: string; rank: number; family: string; size: number }> = [];
  for (const type of types) {
    const r = rank(type, query, bare);
    if (r < 0) continue;
    const { family, size } = parseType(type);
    found.push({ type, rank: r, family, size: sizeRank(size) });
  }
  found.sort((a, b) => a.rank - b.rank || byName.compare(a.family, b.family) || a.size - b.size || byName.compare(a.type, b.type));
  return { matches: found.slice(0, limit).map((f) => f.type), total: found.length };
}
