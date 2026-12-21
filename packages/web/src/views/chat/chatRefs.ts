import { DEFAULT_FIND, regionByShort, type ChatRef, type FindFilters, type MessageKey } from '@spot-monitor/shared';
import { findToQuery, parseFind } from '../find/finder.js';
import { CUSTOM_MODEL, DEFAULT_GPU, gpuToQuery, parseGpu } from '../gpu/gpuState.js';

// A reference of an answer as a link of this app. A reference arrives over the network and is
// kept in the browser's storage, so nothing of it goes into an address as it came: every address
// is written from the values the screen itself reads back, and what a screen cannot open is no link.

/** family.size in lower case, as the status screen reads `open` */
const TYPE = /^[a-z0-9-]{1,20}\.[a-z0-9-]{1,20}$/;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether a value has the fields of a reference. The values themselves are checked when the link is made. */
export function isChatRef(value: unknown): value is ChatRef {
  if (!isObject(value)) return false;
  const { kind, type, region } = value;
  switch (kind) {
    case 'find':
      return isObject(value['filters']);
    case 'gpu':
      return (
        typeof value['model'] === 'string' &&
        (value['variant'] === null || typeof value['variant'] === 'string') &&
        typeof value['context'] === 'number' &&
        typeof value['concurrency'] === 'number' &&
        typeof region === 'string'
      );
    case 'type':
      return typeof type === 'string' && (region === null || typeof region === 'string');
    case 'forecast':
      return typeof type === 'string' && typeof region === 'string';
    default:
      return false;
  }
}

function queryOf(patch: Record<string, string | null>): URLSearchParams {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(patch)) if (value != null && value !== '') query.set(name, value);
  return query;
}

function address(path: string, patch: Record<string, string | null>): string {
  const query = queryOf(patch).toString();
  return query ? `${path}?${query}` : path;
}

function findHref(filters: FindFilters): string {
  // written, read as the finder reads an address, and written again: a value the finder does not know is its default
  const read = parseFind(queryOf(findToQuery({ ...DEFAULT_FIND, ...filters })));
  return address('/find', findToQuery(read));
}

function gpuHref(ref: Extract<ChatRef, { kind: 'gpu' }>): string | null {
  const read = parseGpu(queryOf(gpuToQuery({ ...DEFAULT_GPU, model: ref.model, variant: ref.variant, context: ref.context, concurrency: ref.concurrency, region: ref.region })));
  // the screen would show another model, version or size than the answer speaks of
  const same = read.model === ref.model && read.model !== CUSTOM_MODEL && read.variant === ref.variant && read.context === ref.context && read.concurrency === ref.concurrency && read.region === ref.region;
  return same ? address('/gpu', gpuToQuery(read)) : null;
}

/**
 * The address a reference opens: the finder with its conditions and selected rows, the GPU screen
 * with its model, the screen of a type, the forecast screen with the type first in the Region
 * of the forecast. Null for a reference a screen cannot open. Never throws.
 */
export function refHref(ref: ChatRef): string | null {
  try {
    if (!isChatRef(ref)) return null;
    switch (ref.kind) {
      case 'find':
        return findHref(ref.filters);
      case 'gpu':
        return gpuHref(ref);
      case 'type':
        if (!TYPE.test(ref.type) || (ref.region !== null && !regionByShort(ref.region))) return null;
        return address('/', { open: ref.type, region: ref.region });
      case 'forecast': {
        const region = regionByShort(ref.region);
        if (!TYPE.test(ref.type) || !region) return null;
        return address('/forecast', { type: ref.type, region: region.code });
      }
    }
  } catch {
    return null;
  }
}

/** The text of the link: the table for a search and a GPU list, the type for a type, the forecast screen of the type for a forecast. */
export function refLabel(ref: ChatRef): { key: MessageKey; vars?: Record<string, string> } {
  if (ref.kind === 'forecast') return { key: 'chat.ref.forecast', vars: { type: ref.type } };
  return ref.kind === 'type' ? { key: 'chat.ref.type', vars: { type: ref.type } } : { key: 'chat.ref.table' };
}
