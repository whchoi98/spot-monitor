import { changePct, formatUsd, type RegionSummary, type TypeStatus } from '@spot-monitor/shared';
import { usePrefs } from '../../../app/prefs.js';
import { ChangeText } from '../../../components/ChangeText.js';
import { Time } from '../../../components/Time.js';
import util from '../../../styles/util.module.css';
import type { ChangePeriod } from '../market.js';
import { finite } from '../score.js';
import styles from './detail.module.css';

interface AzTableProps {
  status: TypeStatus;
  summary: RegionSummary;
  /** what the change of each AZ is measured over */
  period: ChangePeriod;
}

const byName = new Intl.Collator('en', { numeric: true });

/**
 * One row per AZ that offers the type in the region, the cheapest first: its price, how old that
 * price is and its change over the period. There is no score here: a placement score is asked for
 * the region as a whole.
 */
export function AzTable({ status, summary, period }: AzTableProps) {
  const { t } = usePrefs();
  // an AZ without a price goes last
  const price = (spot: number | null): number => (finite(spot) ? spot : Number.POSITIVE_INFINITY);
  const azs = [...status.azs].sort((a, b) => price(a.spot) - price(b.spot) || byName.compare(a.az, b.az));

  return (
    <div className={styles.tableBox}>
      <table className={styles.azTable}>
        {/* the panel around the table shows this name */}
        <caption className={util.visuallyHidden}>{t('detail.azTable')}</caption>
        {/* the price sits over its age, so the table keeps to three columns at any width */}
        <thead>
          <tr>
            <th scope="col" className={styles.text}>
              <span data-col="az">{t('detail.az')}</span>
            </th>
            <th scope="col" title={t('detail.usdPerHour')}>
              <span data-col="spot">{t('detail.price')}</span>
              <span className={styles.sub} data-col="spotAt">
                {t('detail.priceChangedAt')}
              </span>
            </th>
            <th scope="col" title={t('note.change')}>
              <span data-col="change">{t(period === '7d' ? 'col.change7d' : 'col.change1d')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {azs.map((az) => {
            // a price from a snapshot without the earlier prices has no change: '-', never 0%
            const change = changePct(az.spot, period === '7d' ? az.spot7d : az.spot1d);
            return (
              <tr key={az.azId} data-az={az.az}>
                <th scope="row" className={styles.text} data-col="az">
                  <span className={styles.azName}>{az.az}</span>
                  <span className={styles.sub}>
                    {az.azId}
                    {summary.minAzId === az.azId ? (
                      <>
                        {' '}
                        <span className={styles.cheapest}>{t('detail.cheapest')}</span>
                      </>
                    ) : null}
                  </span>
                </th>
                <td>
                  <span data-col="spot" title={finite(az.spot) ? undefined : t('status.noPrice')}>
                    {formatUsd(az.spot)}
                  </span>
                  <span className={styles.sub} data-col="spotAt">
                    <Time at={finite(az.spot) ? az.spotAt : null} />
                  </span>
                </td>
                <td>
                  <span data-col="change">
                    <ChangeText value={change} />
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
