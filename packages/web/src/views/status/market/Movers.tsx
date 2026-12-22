import { useMemo, useState } from 'react';
import { formatUsd } from '@spot-monitor/shared';
import { usePrefs } from '../../../app/prefs.js';
import { routeLink, useRoute } from '../../../app/router.js';
import { ChangeText } from '../../../components/ChangeText.js';
import { Panel } from '../../../components/Panel.js';
import { Segmented } from '../../../components/Segmented.js';
import { movers } from '../market.js';
import styles from './market.module.css';
import { periodLabel, reasonOf, type MarketPanelProps } from './shared.js';

const SHOWN = 5;
type MoveDir = 'up' | 'down';

/**
 * The types whose lowest price moved most, the five largest rises or falls. A line opens its
 * type; the choice between rises and falls is a way of reading the panel and stays out of the address.
 */
export function Movers({ quotes, period, pending }: MarketPanelProps) {
  const { t } = usePrefs();
  const { query } = useRoute();
  const [dir, setDir] = useState<MoveDir>('up');
  const reason = reasonOf(quotes, pending, t);
  const list = useMemo(() => (quotes ? movers(quotes, dir, SHOWN) : []), [quotes, dir]);

  const hrefOf = (type: string): string => {
    const next = new URLSearchParams(query);
    next.set('open', type);
    return `/?${next.toString()}`;
  };

  return (
    <Panel
      title={t('movers.title')}
      meta={<span className={styles.period}>{periodLabel(period, t)}</span>}
      data-panel="movers"
      actions={
        <Segmented<MoveDir>
          legend={t('movers.dir')}
          name="movers"
          value={dir}
          options={[
            { value: 'up', label: t('pulse.up') },
            { value: 'down', label: t('pulse.down') },
          ]}
          onChange={setDir}
        />
      }
    >
      {reason != null ? (
        <p className={quotes ? styles.message : `${styles.message} ${styles.waitMovers}`}>{reason}</p>
      ) : list.length === 0 ? (
        <p className={styles.message}>{t(dir === 'up' ? 'movers.none.up' : 'movers.none.down')}</p>
      ) : (
        <ol className={styles.movers}>
          {list.map((q) => (
            <li key={q.spec.type} data-type={q.spec.type}>
              <a className={styles.mover} {...routeLink(hrefOf(q.spec.type))}>
                <span className={styles.moverType}>{q.spec.type}</span>
                <span className={styles.moverPrice}>{formatUsd(q.summary.minSpot)}</span>
                <span className={styles.figure}>
                  <ChangeText value={q.change} />
                </span>
              </a>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
