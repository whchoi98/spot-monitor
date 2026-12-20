import type { Prefs } from '../../app/prefs.js';
import type { Candidate } from './finder.js';
import { parseKey } from './finder.js';

/** 'm7g.2xlarge ICN': how a candidate is named in a chart, a list and a label read aloud. */
export function candidateName(candidate: Pick<Candidate, 'spec' | 'region'>): string {
  return `${candidate.spec.type} ${candidate.region.short.toUpperCase()}`;
}

/** The name of the candidate a key stands for; the key itself when it is not one. */
export function keyName(key: string): string {
  const pair = parseKey(key);
  return pair ? `${pair.type} ${pair.region.short.toUpperCase()}` : key;
}

/** '24시간' up to a day, '3일' from three days on. */
export function hoursText(t: Prefs['t'], hours: number): string {
  return hours < 72 ? t('find.hours.h', { n: hours }) : t('find.hours.d', { n: hours / 24 });
}
