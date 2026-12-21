import { formatGpu, type Fit, type InstanceSpec } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { routeLink } from '../../app/router.js';
import util from '../../styles/util.module.css';
import find from '../find/FindView.module.css';
import { headroomText, typeHref, VERDICT_KEYS } from './FitTable.js';
import styles from './GpuView.module.css';

export interface FitMatrixProps {
  /** one column per version of the model: its id and the name on screen */
  variants: ReadonlyArray<{ id: string; label: string }>;
  /** the GPU types on screen with one verdict per version, in the order of `variants` */
  rows: ReadonlyArray<{ spec: InstanceSpec; cells: ReadonlyArray<Fit | null> }>;
  /** the value of `region` the screen shows: a short code or 'all' */
  region: string;
  compact?: boolean;
  /** said in place of the rows when the regions on screen offer no GPU type */
  emptyText: string;
}

/** Every version of the model against every GPU type: which quantization a type has the memory for. */
export function FitMatrix({ variants, rows, region, compact = false, emptyText }: FitMatrixProps) {
  const { t } = usePrefs();
  const lead = compact ? 1 : 2;
  return (
    <div className={find.scroller}>
      <table className={find.table} data-matrix="">
        <caption className={util.visuallyHidden}>{t('gpu.matrixCaption')}</caption>
        <thead>
          <tr>
            <th scope="col" data-col="type" className={find.headText}>
              {t('col.type')}
            </th>
            {compact ? null : (
              <th scope="col" data-col="gpu" className={find.headText}>
                {t('col.gpu')}
              </th>
            )}
            {variants.map((variant) => (
              <th key={variant.id} scope="col" data-variant={variant.id} className={find.headText}>
                {variant.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ spec, cells }) => (
            <tr key={spec.type} className={find.row} data-type={spec.type}>
              <th scope="row" data-col="type" className={find.type}>
                <a {...routeLink(typeHref(spec.type, region))}>{spec.type}</a>
              </th>
              {compact ? null : (
                <td data-col="gpu" className={find.text} title={spec.gpu ? undefined : t('status.noGpu')}>
                  {formatGpu(spec.gpu)}
                </td>
              )}
              {cells.map((fit, i) =>
                fit ? (
                  <td key={variants[i]?.id ?? i} data-fit={fit.verdict} data-verdict={fit.verdict} className={styles.verdict}>
                    {t(VERDICT_KEYS[fit.verdict])} <span className={styles.pct}>{headroomText(fit)}</span>
                  </td>
                ) : (
                  <td key={variants[i]?.id ?? i} data-fit="unknown" className={styles.verdict} title={t('gpu.fit.unknown')}>
                    - <span className={util.visuallyHidden}>{t('gpu.fit.unknown')}</span>
                  </td>
                ),
              )}
            </tr>
          ))}
          {rows.length === 0 ? (
            <tr>
              <td colSpan={lead + variants.length} className={find.empty} data-empty="">
                {emptyText}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
