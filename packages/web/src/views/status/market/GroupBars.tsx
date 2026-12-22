import { useMemo } from 'react';
import { TYPE_CLASSES, type MessageKey, type TypeClass } from '@spot-monitor/shared';
import { usePrefs } from '../../../app/prefs.js';
import { ChangeText, directionOf } from '../../../components/ChangeText.js';
import { Panel } from '../../../components/Panel.js';
import util from '../../../styles/util.module.css';
import { gpuTypeNames, groupChanges, type GroupChange } from '../market.js';
import styles from './market.module.css';
import { periodLabel, reasonOf, type MarketPanelProps } from './shared.js';

/** The panel has room for this many lines. A longer list keeps both ends: the largest rises and the largest falls. */
const LINES = 8;
const HEAD = 4;
const TAIL = LINES - HEAD - 1;

const isClass = (key: string): key is TypeClass => (TYPE_CLASSES as readonly string[]).includes(key);

interface GroupBarsProps extends MarketPanelProps {
  mode: 'general' | 'gpu';
}

/**
 * The average change of each group of types, the largest rise first: instance classes for the
 * general types, GPU models (with the instance types that carry them) for the GPU types. A bar grows from the middle to the side of its
 * direction; its length is measured against the largest average on screen.
 */
export function GroupBars({ quotes, mode, period, pending }: GroupBarsProps) {
  const { t } = usePrefs();
  const reason = reasonOf(quotes, pending, t);
  const groups = useMemo(() => (quotes ? groupChanges(quotes, mode) : []), [quotes, mode]);
  const largest = groups.reduce((max, g) => Math.max(max, Math.abs(g.avg)), 0);
  const cut = groups.length > LINES;
  const head = cut ? groups.slice(0, HEAD) : groups;
  const tail = cut ? groups.slice(-TAIL) : [];

  const nameOf = (key: string): string => {
    if (mode === 'gpu') return key === 'other' ? t('class.other') : key;
    return t(`class.${isClass(key) ? key : 'other'}` as MessageKey);
  };

  const line = (g: GroupChange) => {
    const dir = directionOf(g.avg);
    const bar = <span className={styles.bar} data-bar="" style={{ width: `${largest > 0 ? (Math.abs(g.avg) / largest) * 100 : 0}%` }} />;
    const counted = t('groups.count', { n: g.count });
    // a GPU model says little to someone who asks for capacity by instance type: its types stand beside it
    const carried = mode === 'gpu' ? t('groups.types', { gpu: nameOf(g.key), types: g.types.join(', ') }) : null;
    return (
      <li key={g.key} className={styles.group} data-group={g.key} data-dir={dir} title={carried ? `${carried} (${counted})` : counted}>
        <span className={styles.groupName}>
          {nameOf(g.key)}
          {carried ? (
            <>
              {' '}
              <span className={styles.groupTypes} data-group-types="" aria-hidden="true">
                {gpuTypeNames(g.types)}
              </span>
              <span className={util.visuallyHidden}>{carried}</span>
            </>
          ) : null}
        </span>
        {/* the figure beside it carries the sign and the value */}
        <span className={styles.track} aria-hidden="true">
          <span className={styles.half}>{dir === 'down' ? bar : null}</span>
          <span className={styles.half}>{dir === 'up' ? bar : null}</span>
        </span>
        <span className={styles.figure}>
          <ChangeText value={g.avg} />
        </span>
      </li>
    );
  };

  return (
    <Panel title={t(mode === 'gpu' ? 'groups.title.gpu' : 'groups.title.general')} meta={<span className={styles.period}>{periodLabel(period, t)}</span>} data-panel="groups">
      {reason != null ? (
        <p className={quotes ? styles.message : `${styles.message} ${mode === 'gpu' ? styles.waitGpu : styles.waitGeneral}`}>{reason}</p>
      ) : (
        <ol className={styles.groups}>
          {head.map(line)}
          {cut ? (
            // where the list was cut
            <li className={styles.more} data-more="">
              {t('groups.more', { n: groups.length - HEAD - TAIL })}
            </li>
          ) : null}
          {tail.map(line)}
        </ol>
      )}
    </Panel>
  );
}
