import { useCallback, useMemo } from 'react';
import { Heatmap, type ChartEvent } from 'ztd-charts';
import { REGIONS, type InstanceCatalog, type RegionSnapshot } from '@spot-monitor/shared';
import { NO_HIGHLIGHT } from '../../../app/chartTheme.js';
import { usePrefs } from '../../../app/prefs.js';
import { Panel } from '../../../components/Panel.js';
import tip from '../detail/detail.module.css';
import { gpuTypeNames } from '../market.js';
import styles from './market.module.css';
import { scoreGrid, unscoredGpuModels, type ScoreCell } from './scoreGrid.js';

/** the GPU models a chart of 240px has room for */
const MAX_MODELS = 8;
const ROW_PX = 28;
/** the legend above the cells and the region codes under them */
const AXIS_PX = 40;
const MAX_HEIGHT = 240;
/** at 5 and under a cell is gray, above it the accent color */
const SCORE_CENTER = 5;

interface ScoreGridProps {
  /** the snapshots that answered, by region code */
  snapshots: Record<string, RegionSnapshot | undefined>;
  catalog: InstanceCatalog;
  /** the regions on screen, in their order */
  codes: string[];
  /** a region has not answered yet: it can still bring scores */
  waiting: boolean;
}

/**
 * The best placement score of every GPU model in every region, as a grid. A cell without a
 * collected score stays empty: no number stands in for it. Above eight GPU models the chart keeps
 * the ones with the highest scores and says how many it left out; a GPU model without a score in
 * any region has no row, and a sentence names it.
 */
export function ScoreGrid({ snapshots, catalog, codes, waiting }: ScoreGridProps) {
  const { t } = usePrefs();
  const scored = useMemo(() => scoreGrid(snapshots, catalog, codes), [snapshots, catalog, codes]);
  const unscored = useMemo(() => unscoredGpuModels(snapshots, catalog, codes), [snapshots, catalog, codes]);

  const { cells, left } = useMemo(() => {
    // the cells come by GPU model, the best score first
    const models = [...new Set(scored.map((cell) => cell.gpu))];
    const shown = models.slice(0, MAX_MODELS);
    const columns = codes.map((code) => (REGIONS.find((region) => region.code === code)?.short ?? code).toUpperCase());
    const found = new Map(scored.map((cell) => [`${cell.gpu}|${cell.region}`, cell]));
    // every pair gets a cell, so that a region keeps its column and its place when it has no score
    const all = shown.flatMap((gpu) => columns.map((region): ScoreCell => found.get(`${gpu}|${region}`) ?? { gpu, region, score: Number.NaN, types: [] }));
    return { cells: all, left: models.length - shown.length };
  }, [scored, codes]);
  const rows = codes.length > 0 ? cells.length / codes.length : 0;

  const tooltip = useCallback(
    (event: ChartEvent<ScoreCell>) => {
      const cell = event.datum;
      if (!cell) return null;
      const known = Number.isFinite(cell.score);
      return (
        <div className={tip.tip}>
          <div className={tip.tipTime}>
            {cell.gpu} {cell.region}
          </div>
          {known ? (
            <div className={tip.tipRow}>
              <span className={tip.tipName}>{gpuTypeNames(cell.types)}</span>
              <span className={tip.tipValue} data-score="">
                {cell.score}
              </span>
            </div>
          ) : (
            <div className={tip.tipName}>{t('status.noScore')}</div>
          )}
        </div>
      );
    },
    [t],
  );

  return (
    <Panel title={t('chart.scores.title')} data-panel="scores">
      {cells.length === 0 ? (
        <p className={styles.message} role={waiting ? 'status' : undefined}>
          {t(waiting ? 'status.loading' : 'chart.scores.none')}
        </p>
      ) : (
        <>
          <div className={tip.chart} data-chart="scores">
            <Heatmap<ScoreCell>
              data={cells}
              x="region"
              y="gpu"
              value="score"
              showValues
              colorCenter={SCORE_CENTER}
              highlight={NO_HIGHLIGHT}
              legendLabels={[t('chart.scores.low'), t('chart.scores.high')]}
              tooltip={tooltip}
              height={Math.min(MAX_HEIGHT, rows * ROW_PX + AXIS_PX)}
              animate={false}
              ariaLabel={t('chart.scores.label')}
            />
          </div>
          <p className={styles.message}>
            {t('chart.scores.note')}
            {left > 0 ? `. ${t('chart.scores.more', { shown: rows, n: left })}` : null}
            {unscored.length > 0 ? `. ${t('chart.scores.unscored', { n: unscored.length, names: unscored.join(', ') })}` : null}
          </p>
        </>
      )}
    </Panel>
  );
}
