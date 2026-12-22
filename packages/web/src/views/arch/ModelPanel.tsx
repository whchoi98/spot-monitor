import { useMemo, useRef } from 'react';
import { formatUsd, type ForecastSummary, type SeriesResponse } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { useResource } from '../../app/useResource.js';
import { Panel } from '../../components/Panel.js';
import { defaultAz } from '../forecast/cards.js';
import { SERIES_REFRESH_MS, seriesPath } from '../status/detail/HistoryChart.js';
import styles from './ArchView.module.css';
import { EXAMPLE_REGION, EXAMPLE_TYPE, exampleRegionName } from './example.js';
import { TRAINED_TO } from './facts.js';
import { FAN, FIG_H, FIG_W, GATE, HIST, PLOT, figureOf, spread, type Figure } from './modelFigure.js';
import { arrowHead, type Point } from './map.js';
import { useSideScroll, type Span } from './sideScroll.js';
import { Steps, dwellOf, type Step } from './Steps.js';
import { useArchText } from './useArchText.js';
import { usePlayer } from './usePlayer.js';

const STAGES = ['grid', 'patch', 'compute', 'range'] as const;
type Stage = (typeof STAGES)[number];

/** The days of history the drawing asks for. */
const DAYS = 14;
/** The patches stand a little higher and lower than the line inside them. */
const MARGIN = 10;
const MIDDLE = (PLOT.top + PLOT.bottom) / 2;
/** The line under the patches that takes all of them to the model together. */
const BUS_Y = PLOT.bottom + MARGIN + 14;
const LABEL_GAP = 16;

const span = (from: number, to: number): Span => ({ from, to, first: from });
/** What to bring into a window that is narrower than the drawing. */
const SPANS: Readonly<Record<Stage, Span>> = {
  grid: span(HIST.x + HIST.w - 200, HIST.x + HIST.w),
  patch: span(HIST.x + HIST.w - 200, HIST.x + HIST.w),
  compute: span(GATE.x - 60, GATE.x + GATE.w + 60),
  // with the names of the three lines at its right
  range: span(FAN.x, FAN.x + FAN.w + 100),
};

const GATE_MID = GATE.x + GATE.w / 2;
const IN: readonly Point[] = [[HIST.x + 14, BUS_Y], [GATE_MID, BUS_Y], [GATE_MID, MIDDLE + 40]];
const OUT: readonly Point[] = [[GATE.x + GATE.w, MIDDLE], [FAN.x - 6, MIDDLE]];
const lineOf = (points: readonly Point[]): string => points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x} ${y}`).join('');

function Drawing({ figure, stage }: { figure: Figure; stage: Stage | null }) {
  const t = useArchText();
  const box = useRef<HTMLDivElement>(null);
  useSideScroll(box, stage ? SPANS[stage] : null, FIG_W);

  const ends = (['high', 'mid', 'low'] as const).map((id) => ({ id, ...figure.ends[id] }));
  const labels = spread(ends.map((end) => end.y), LABEL_GAP);
  // one dot per hour: segments without a length, which a round line end draws as a point
  const hours = figure.points.map(([x, y]) => `M${x.toFixed(2)} ${y.toFixed(2)}h0`).join('');
  return (
    <div ref={box} className={styles.mapBox} role="group" aria-label={t('arch.model.svg')} tabIndex={0}>
      <svg className={styles.map} viewBox={`0 0 ${FIG_W} ${FIG_H}`} aria-hidden="true" focusable="false" data-figure="" data-real={figure.real ? 'yes' : 'no'} data-stage={stage ?? 'all'}>
        <text className={styles.figLabel} x={HIST.x} y={16}>
          {t('arch.model.past')}
        </text>
        <text className={styles.figLabel} x={FAN.x} y={16}>
          {t('arch.model.future')}
        </text>
        <g className={styles.patches}>
          {figure.patches.map((patch) => (
            <rect key={patch.x} data-patch="" x={patch.x + 1} y={PLOT.top - MARGIN} width={Math.max(1, patch.w - 2)} height={PLOT.bottom - PLOT.top + 2 * MARGIN} rx={3} />
          ))}
        </g>
        <path className={styles.past} d={figure.line} />
        <path className={styles.hours} d={hours} />
        <g className={styles.send}>
          {figure.patches.map((patch) => (
            <path key={patch.x} className={styles.sendLine} d={`M${patch.x + patch.w / 2} ${PLOT.bottom + MARGIN}V${BUS_Y}`} />
          ))}
          <path className={styles.sendLine} d={lineOf(IN)} />
          <path className={styles.sendHead} d={arrowHead(IN, 'end')} />
          <path className={styles.sendLine} d={lineOf(OUT)} />
          <path className={styles.sendHead} d={arrowHead(OUT, 'end')} />
          <path className={styles.dots} data-dots="fwd" d={lineOf(IN)} />
          <path className={styles.dots} data-dots="fwd" d={lineOf(OUT)} />
        </g>
        <g className={styles.gate}>
          <rect x={GATE.x} y={MIDDLE - 40} width={GATE.w} height={80} rx={8} />
          <text className={styles.gateName} x={GATE_MID} y={MIDDLE - 4} textAnchor="middle">
            {t('arch.node.chronos')}
          </text>
          <text className={styles.figLabel} x={GATE_MID} y={MIDDLE + 18} textAnchor="middle">
            {t('arch.model.gate')}
          </text>
        </g>
        <g className={styles.fan}>
          <path className={styles.band} d={figure.band} />
          <path className={styles.median} d={figure.mid} />
          {ends.map((end, i) => (
            <text key={end.id} className={styles.figLabel} x={FAN.x + FAN.w + 8} y={(labels[i] ?? end.y) + 4}>
              {/* a made-up shape has no prices */}
              {figure.real ? (
                <tspan className={styles.endValue} data-end={end.id}>
                  {`${formatUsd(end.value)} `}
                </tspan>
              ) : null}
              {t(`arch.model.${end.id}`)}
            </text>
          ))}
        </g>
      </svg>
    </div>
  );
}

/** How the model turns the last days of a price into a range for the next ones, shown on a forecast this site has stored. */
export function ModelPanel({ summary }: { summary: ForecastSummary | null }) {
  const { lang } = usePrefs();
  const t = useArchText();
  const azName = summary ? defaultAz(summary) : null;
  const az = summary?.price?.azs.find((entry) => entry.az === azName) ?? null;
  const series = useResource<SeriesResponse>(az ? seriesPath('price', EXAMPLE_REGION, EXAMPLE_TYPE, DAYS) : null, { refreshMs: SERIES_REFRESH_MS });

  const figure = useMemo(() => {
    const history = series.data?.series.find((entry) => entry.az === az?.az)?.points;
    return figureOf(az && summary && history ? { history, forecast: az, generatedAt: summary.generatedAt } : null);
  }, [az, summary, series.data]);
  const steps = useMemo(() => STAGES.map((id): Step => ({ id, title: t(`arch.model.${id}.title`), value: t(`arch.model.${id}.value`), text: t(`arch.model.${id}.text`) })), [t]);
  const player = usePlayer(steps.length, dwellOf(steps));
  const facts = [
    ['name', t('arch.model.fact.name.value')],
    ['kind', t('arch.model.fact.kind.value')],
    ['size', t('arch.model.fact.size.value')],
    ['cutoff', TRAINED_TO],
    ['input', t('arch.model.fact.input.value')],
    ['output', t('arch.model.fact.output.value')],
  ] as const;

  return (
    <Panel title={t('arch.model.title')} data-panel="model">
      <div className={styles.stack}>
        <div className={styles.flow}>
          <div className={styles.figure}>
            <Drawing figure={figure} stage={player.step == null ? null : (STAGES[player.step] ?? null)} />
            <p className={styles.caption}>
              {figure.real && az ? t('arch.model.example', { region: exampleRegionName(lang), type: EXAMPLE_TYPE, az: az.az }) : t('arch.model.sample')}
            </p>
          </div>
          <Steps steps={steps} player={player} label={t('arch.model.legend')} overview={t('arch.model.text')} />
        </div>
        <dl className={styles.facts} aria-label={t('arch.model.facts')}>
          {facts.map(([id, value]) => (
            <div key={id}>
              <dt>{t(`arch.model.fact.${id}`)}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <p className={styles.note}>{t('arch.model.limit')}</p>
      </div>
    </Panel>
  );
}
