import { useMemo } from 'react';
import { DumbbellChart } from 'ztd-charts';
import { formatUsd, type RegionSnapshot } from '@spot-monitor/shared';
import { axisUsd, NO_HIGHLIGHT } from '../../app/chartTheme.js';
import { usePrefs } from '../../app/prefs.js';
import type { Resource } from '../../app/useResource.js';
import { Panel } from '../../components/Panel.js';
import detail from '../status/detail/detail.module.css';
import { regionGaps, type RegionGap } from './regionGaps.js';
import styles from './TypeView.module.css';

const USD = axisUsd(formatUsd);

/** a comparison needs two regions */
const MIN_ROWS = 2;

interface RegionGapsProps {
  type: string;
  /** the snapshot of every region, by region code */
  snapshots: Record<string, Resource<RegionSnapshot>>;
}

/**
 * The lowest Spot price of a type beside its On-Demand price, one line per region that has both.
 * Nothing is drawn for fewer than two regions; a region that lacks a price is counted in words.
 */
export function RegionGaps({ type, snapshots }: RegionGapsProps) {
  const { t } = usePrefs();
  const { rows, left } = useMemo(() => {
    const loaded: Record<string, RegionSnapshot> = {};
    for (const [code, resource] of Object.entries(snapshots)) {
      if (resource.data) loaded[code] = resource.data;
    }
    return regionGaps(type, loaded);
  }, [type, snapshots]);
  if (rows.length < MIN_ROWS) return null;

  return (
    <Panel title={t('chart.gap.title')} meta={<span className={styles.metaWords}>{t('detail.usdPerHour')}</span>} level={3} data-panel="type-gaps">
      <div className={styles.gapChart} data-chart="gap">
        <DumbbellChart<RegionGap>
          data={rows}
          label="region"
          start="spot"
          end="od"
          labels={[t('chart.gap.spot'), t('chart.gap.od')]}
          sort={false}
          zero
          highlight={NO_HIGHLIGHT}
          format={USD}
          height={160}
          animate={false}
          ariaLabel={t('chart.gap.label', { type })}
        />
      </div>
      {left > 0 ? <p className={detail.note}>{t('chart.gap.left', { n: left })}</p> : null}
    </Panel>
  );
}
