import { REGIONS } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { setQuery } from '../../app/router.js';
import { StarIcon } from '../../components/icons.js';
import { Segmented, type SegmentedOption } from '../../components/Segmented.js';
import { ALL_REGIONS, DEFAULT_FILTERS, regionPatch, shownRegion, type Filters } from './filters.js';
import type { ChangePeriod } from './market.js';
import styles from './ToolsRow.module.css';

export interface ToolsRowProps {
  filters: Filters;
  /** narrow screen: one region at a time, no choice of all regions */
  compact?: boolean;
}

/**
 * What the status screen is about: the region (or all of them side by side), the kind of instance,
 * the period a change is measured over and whether only the watched types show. Each choice goes
 * to the address with a history entry.
 */
export function ToolsRow({ filters, compact = false }: ToolsRowProps) {
  const { lang, t } = usePrefs();

  const regionOptions: Array<SegmentedOption<string>> = REGIONS.map((region) => ({
    value: region.short,
    label: `${region.short.toUpperCase()} ${region[lang]}`,
    face: region.short.toUpperCase(),
  }));
  // all regions side by side comes first: it is the answer to "where", before any one region
  if (!compact) regionOptions.unshift({ value: ALL_REGIONS, label: t('tools.allRegions'), face: t('tools.all') });

  const chooseRegion = (region: string): void => setQuery(regionPatch(filters, region));

  const chooseMode = (mode: Filters['mode']): void => {
    // the GPU column is on screen in GPU mode only
    const gone = mode !== 'gpu' && filters.sort === 'gpu';
    setQuery({ mode: mode === DEFAULT_FILTERS.mode ? null : mode, ...(gone ? { sort: null, dir: null } : {}) });
  };

  return (
    <div className={styles.row} role="group" aria-label={t('tools.label')} data-tools="">
      <Segmented legend={t('tools.region')} name="region" value={shownRegion(filters.region, compact)} options={regionOptions} onChange={chooseRegion} />
      <Segmented
        legend={t('filter.mode.label')}
        name="mode"
        value={filters.mode}
        options={[
          { value: 'general', label: t('filter.mode.general') },
          { value: 'gpu', label: t('filter.mode.gpu') },
        ]}
        onChange={chooseMode}
      />
      <Segmented<ChangePeriod>
        legend={t('tools.period')}
        name="chg"
        value={filters.chg}
        options={[
          { value: '1d', label: t('tools.period.1d') },
          { value: '7d', label: t('tools.period.7d') },
        ]}
        onChange={(chg) => setQuery({ chg: chg === DEFAULT_FILTERS.chg ? null : chg })}
      />
      <button type="button" className={styles.watch} aria-pressed={filters.watch} data-watch="" onClick={() => setQuery({ watch: filters.watch ? null : '1' })}>
        <StarIcon filled={filters.watch} />
        {t('tools.watchOnly')}
      </button>
    </div>
  );
}
