import type { RegionSnapshot } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { useNow } from '../../app/time.js';
import { Time } from '../../components/Time.js';
import { ADVISOR_STALE_AFTER_SEC, CATALOG_STALE_AFTER_SEC, collectedAt, STALE_AFTER_SEC } from '../status/regionState.js';
import styles from './TypeView.module.css';

interface CollectedFactProps {
  label: string;
  /** epoch seconds, or null when the value was never collected */
  at: number | null;
  now: number;
  /** seconds after which the collection counts as delayed; none: the time is shown without a mark */
  staleAfter?: number;
  staleLabel: string;
}

/** When one kind of value was collected, with a mark once that is longer ago than its collection allows. */
function CollectedFact({ label, at, now, staleAfter, staleLabel }: CollectedFactProps) {
  return (
    <div className={styles.fact}>
      <dt>{label}</dt>
      <dd>
        <Time at={at} />
        {at != null && staleAfter != null && now - at > staleAfter ? (
          <>
            {' '}
            <span className={styles.stale}>{staleLabel}</span>
          </>
        ) : null}
      </dd>
    </div>
  );
}

/** How old each kind of value of a region is: prices, scores, interruption ranges and On-Demand prices. */
export function CollectedFacts({ snapshot }: { snapshot: RegionSnapshot }) {
  const { t } = usePrefs();
  const now = useNow();
  const stale = t('status.stale');
  return (
    <dl className={styles.facts} data-collected="">
      <CollectedFact label={t('detail.pricesAt')} at={collectedAt(snapshot)} now={now} staleAfter={STALE_AFTER_SEC} staleLabel={stale} />
      <CollectedFact label={t('detail.scoresAt')} at={snapshot.scoresAt} now={now} staleLabel={stale} />
      <CollectedFact label={t('detail.advisorAt')} at={snapshot.advisorAt} now={now} staleAfter={ADVISOR_STALE_AFTER_SEC} staleLabel={stale} />
      <CollectedFact label={t('detail.catalogAt')} at={snapshot.catalogAt} now={now} staleAfter={CATALOG_STALE_AFTER_SEC} staleLabel={stale} />
    </dl>
  );
}
