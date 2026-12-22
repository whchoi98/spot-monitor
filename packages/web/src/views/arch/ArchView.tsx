import { useState } from 'react';
import type { ForecastResponse, StatusResponse } from '@spot-monitor/shared';
import { reloadResource, useResource } from '../../app/useResource.js';
import { STATUS_PATH } from '../collect/CollectView.js';
import { forecastPath } from '../forecast/cards.js';
import { loadState } from '../status/regionState.js';
import { AccuracyPanel } from './AccuracyPanel.js';
import styles from './ArchView.module.css';
import { ChoicesPanel } from './ChoicesPanel.js';
import { EXAMPLE_REGION, EXAMPLE_TYPE } from './example.js';
import { FlowPanel } from './FlowPanel.js';
import { ModelPanel } from './ModelPanel.js';
import { useArchText } from './useArchText.js';

const FORECAST_PATH = forecastPath(EXAMPLE_TYPE, EXAMPLE_REGION);
const STATUS_REFRESH_MS = 60_000;
/** The forecast job runs once an hour: well inside that. */
const FORECAST_REFRESH_MS = 5 * 60_000;

/**
 * How this site works: the components and what moves between them, how the forecast model works,
 * how well it does, and why it was built this way. Everything is there without data; what the
 * site knows right now is added to it.
 */
export function ArchView() {
  const t = useArchText();
  const status = useResource<StatusResponse>(STATUS_PATH, { refreshMs: STATUS_REFRESH_MS });
  const forecast = useResource<ForecastResponse>(FORECAST_PATH, { refreshMs: FORECAST_REFRESH_MS });
  const summary = forecast.data?.forecast ?? null;
  const [motion, setMotion] = useState(true);

  return (
    <div className={styles.view} data-view="arch" data-motion={motion ? 'on' : 'off'}>
      <FlowPanel
        status={status.data}
        motionButton={
          <button type="button" className={styles.motion} onClick={() => setMotion(!motion)}>
            {t(motion ? 'arch.motion.off' : 'arch.motion.on')}
          </button>
        }
      />
      <ModelPanel summary={summary} />
      <AccuracyPanel summary={summary} state={loadState(forecast)} onRetry={() => reloadResource(FORECAST_PATH)} />
      <ChoicesPanel />
    </div>
  );
}
