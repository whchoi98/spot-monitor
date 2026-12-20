import type { ReactNode, Ref } from 'react';
import { formatGiB, formatGpu, formatUsd, INTERRUPTION_LABELS, typeClass, type InstanceSpec, type RegionSummary, type TypeStatus } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { ChangeText } from '../../components/ChangeText.js';
import { RangeGauge } from '../../components/RangeGauge.js';
import { StarButton } from '../../components/StarButton.js';
import { Stat, StatList } from '../../components/Stat.js';
import { finite, scoreGap } from '../status/score.js';
import styles from './TypeView.module.css';

export interface PriceRange {
  low: number;
  high: number;
}

/** What a region says about the type right now. */
export interface RegionQuote {
  status: TypeStatus;
  summary: RegionSummary;
  /** the range of the lowest price over the last 7 and the last 90 days; null without a history */
  week: PriceRange | null;
  quarter: PriceRange | null;
}

interface QuoteHeaderProps {
  spec: InstanceSpec;
  /** the heading takes the focus when the screen opens */
  headingRef: Ref<HTMLHeadingElement>;
  /** null: the region has nothing to show, and `children` say why */
  quote: RegionQuote | null;
  children?: ReactNode;
}

/**
 * The head of the type screen, read like a quote: the name, the lowest price large with its
 * change over 24 hours and 7 days, the figures of the region and where the price stands in its range.
 */
export function QuoteHeader({ spec, headingRef, quote, children }: QuoteHeaderProps) {
  const { t } = usePrefs();
  const summary = quote?.summary;
  const gap = summary ? scoreGap(summary, t) : null;

  return (
    <section className={styles.quote} data-quote="">
      <div className={styles.titleRow}>
        <h2 ref={headingRef} tabIndex={-1} className={styles.title}>
          {spec.type}
        </h2>
        <StarButton type={spec.type} />
        <p className={styles.kind}>
          {t(`class.${typeClass(spec.family)}`)}, {spec.arch.join(', ')}
        </p>
      </div>

      {quote && summary ? (
        <div className={styles.priceRow}>
          <p className={styles.price}>
            <span className={styles.priceValue} data-price="" title={finite(summary.minSpot) ? undefined : t('status.noPrice')}>
              {formatUsd(summary.minSpot)}
            </span>{' '}
            <span className={styles.unit}>{t('detail.usdPerHour')}</span>
          </p>
          <p className={styles.change} data-change="1d">
            <ChangeText value={summary.change1dPct} /> <span className={styles.period}>{t('tools.period.1d')}</span>
          </p>
          <p className={styles.change} data-change="7d">
            <ChangeText value={summary.change7dPct} /> <span className={styles.period}>{t('tools.period.7d')}</span>
          </p>
          {summary.minAz ? (
            <p className={styles.cheapestAz}>
              {t('type.cheapestAz')} <span className={styles.az}>{summary.minAz}</span>
            </p>
          ) : null}
        </div>
      ) : null}

      {children}

      {/* the market first, the size of the instance after it: four to a row where the box is wide enough */}
      <div className={styles.stats}>
        <StatList>
          {quote && summary ? (
            <>
              <Stat label={t('detail.onDemand')} value={formatUsd(quote.status.od)} hint={quote.status.od == null ? t('status.noSavings') : t('detail.usdPerHour')} />
              <Stat label={t('col.savings')} value={finite(summary.savingsPct) ? `${summary.savingsPct}%` : '-'} hint={finite(summary.savingsPct) ? undefined : t('status.noSavings')} />
              <Stat
                label={t(summary.scoreKind === 'family' ? 'col.familyScore' : 'col.score')}
                value={gap ? <span className={styles.words}>{gap.state}</span> : finite(summary.score) ? summary.score : '-'}
                hint={gap ? gap.reason : finite(summary.score) ? t('note.score') : t('status.noScore')}
              />
              <Stat
                label={t('detail.interruption')}
                value={summary.interruption == null ? '-' : (INTERRUPTION_LABELS[summary.interruption] ?? '-')}
                hint={summary.interruption == null ? t('status.noInterruption') : t('note.interruption')}
              />
            </>
          ) : null}
          <Stat label={t('col.vcpu')} value={spec.vcpu} />
          <Stat label={t('col.mem')} value={formatGiB(spec.memMiB)} />
          {spec.gpu ? <Stat label={t('col.gpu')} value={formatGpu(spec.gpu)} /> : null}
        </StatList>
      </div>

      {quote && summary ? (
        <div className={styles.gauges}>
          <div data-gauge="7d">
            <RangeGauge label={t('type.range7d')} low={quote.week?.low ?? null} high={quote.week?.high ?? null} value={summary.minSpot} format={formatUsd} />
          </div>
          <div data-gauge="90d">
            <RangeGauge label={t('type.range90d')} low={quote.quarter?.low ?? null} high={quote.quarter?.high ?? null} value={summary.minSpot} format={formatUsd} />
          </div>
        </div>
      ) : null}
    </section>
  );
}
