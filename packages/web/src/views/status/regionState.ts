import type { MessageKey, RegionSnapshot } from '@spot-monitor/shared';
import { HttpError } from '../../app/api.js';
import type { Resource } from '../../app/useResource.js';

/** Prices older than this are marked as delayed: the collection runs far more often. */
export const STALE_AFTER_SEC = 30 * 60;
/** The interruption data is collected every 6 hours: it is marked as delayed after three runs. */
export const ADVISOR_STALE_AFTER_SEC = 3 * 6 * 3600;
/** The catalog with the On-Demand prices is collected once a day: it is marked as delayed after three runs. */
export const CATALOG_STALE_AFTER_SEC = 3 * 86400;

export const CATALOG_PATH = '/api/catalog/instances';

/** How often a screen asks for a snapshot again. Every reader of a region uses this, so they share one timer. */
export const SNAPSHOT_REFRESH_MS = 60_000;
/** The catalog changes once a day. */
export const CATALOG_REFRESH_MS = 60 * 60_000;

export function snapshotPath(code: string): string {
  return `/api/snapshot/${code}`;
}

/** When the prices of a snapshot were collected. A snapshot built before any price run counts from when it was built. */
export function collectedAt(snapshot: RegionSnapshot): number {
  return snapshot.pricesAt ?? snapshot.builtAt;
}

export type LoadState = 'ready' | 'loading' | 'notReady' | 'failed';

/**
 * What a resource of the API has to show. An answer that loaded once stays 'ready' while a later
 * refresh fails: the screen keeps the last data and its age tells how old it is.
 */
export function loadState(resource: Resource<unknown> | undefined): LoadState {
  if (resource?.data != null) return 'ready';
  if (!resource?.error) return 'loading';
  // the API answers 503 until the first collection has written its file
  return resource.error instanceof HttpError && resource.error.status === 503 ? 'notReady' : 'failed';
}

/** What a view says in place of the data of a region that is not 'ready'. */
export const WAIT_MESSAGE = {
  loading: 'status.loading',
  notReady: 'status.notReady',
  failed: 'error.loadFailed',
} as const satisfies Record<Exclude<LoadState, 'ready'>, MessageKey>;

/**
 * What a list built from several regions is waiting for, or null when the list is what there is to
 * show. A region that is still loading can add rows; where one answered, the others' headers say
 * what is wrong with them; where none did, the list has nothing to go by.
 */
export function waitingFor(states: readonly LoadState[]): Exclude<LoadState, 'ready'> | null {
  if (states.includes('loading')) return 'loading';
  if (states.includes('ready') || states.length === 0) return null;
  return states.includes('failed') ? 'failed' : 'notReady';
}

/** 'a' for 'us-east-1a': the part of an AZ name after its region, which is all a region's own views need. */
export function azSuffix(az: string, regionCode: string): string {
  return az.startsWith(regionCode) && az.length > regionCode.length ? az.slice(regionCode.length) : az;
}
