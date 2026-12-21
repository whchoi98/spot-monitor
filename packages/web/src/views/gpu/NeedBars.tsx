import { useCallback, useMemo } from 'react';
import { BarChart, type Annotation, type ChartEvent } from 'ztd-charts';
import type { InstanceCatalog, Need } from '@spot-monitor/shared';
import { NO_HIGHLIGHT } from '../../app/chartTheme.js';
import { usePrefs } from '../../app/prefs.js';
import { Panel } from '../../components/Panel.js';
import find from '../find/FindView.module.css';
import { gpuMemoryMarks, needBars, type NeedBar } from './needBars.js';

const HEIGHT = 200;
/** a comparison needs two versions */
const MIN_BARS = 2;

export interface NeedBarsProps {
  /** the name of the model, for the name of the chart */
  model: string;
  /** every version of the model with its estimated need, in the order of the catalog */
  versions: ReadonlyArray<{ id: string; label: string; need: Need }>;
  /** the id of the version on screen */
  selected: string;
  catalog: InstanceCatalog;
  /** the regions on screen: the lines across are the GPUs of the types they offer */
  codes: string[];
  onSelect(id: string): void;
}

/**
 * The estimated memory need of every version of a model as bars, with the memory of one GPU as
 * lines across: which quantization gets under which GPU. A click on a bar chooses that version,
 * as the quantization control of the form does.
 */
export function NeedBars({ model, versions, selected, catalog, codes, onSelect }: NeedBarsProps) {
  const { lang, t } = usePrefs();
  const bars = useMemo(() => needBars(versions), [versions]);
  const marks = useMemo(() => gpuMemoryMarks(catalog, codes, bars), [catalog, codes, bars]);
  const annotations = useMemo<Annotation[]>(
    () => marks.map((gib) => ({ type: 'line', y: gib, label: t('chart.needs.mark', { n: gib.toLocaleString(lang) }) })),
    [marks, lang, t],
  );
  const format = useCallback((value: number) => value.toLocaleString(lang, { maximumFractionDigits: 1 }), [lang]);
  const pick = useCallback(
    (event: ChartEvent<NeedBar>) => {
      if (event.datum) onSelect(event.datum.id);
    },
    [onSelect],
  );
  if (bars.length < MIN_BARS) return null;

  return (
    <Panel title={t('chart.needs.title')} meta="GiB" data-panel="needs">
      <div className={find.chart} data-chart="needs">
        <BarChart<NeedBar>
          data={bars}
          x="label"
          y="gib"
          highlight={bars.find((bar) => bar.id === selected)?.label ?? NO_HIGHLIGHT}
          annotations={annotations}
          onClick={pick}
          format={format}
          height={HEIGHT}
          animate={false}
          ariaLabel={t('chart.needs.label', { model })}
        />
      </div>
      <p className={find.hint}>
        {t(marks.length > 0 ? 'chart.needs.note' : 'chart.needs.noMarks')}. {t('chart.needs.pick')}
      </p>
    </Panel>
  );
}
