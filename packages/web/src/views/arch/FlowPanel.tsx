import { useMemo, type ReactNode } from 'react';
import type { StatusResponse } from '@spot-monitor/shared';
import { usePrefs } from '../../app/prefs.js';
import { setQuery, useRoute } from '../../app/router.js';
import { Panel } from '../../components/Panel.js';
import { Segmented } from '../../components/Segmented.js';
import { Time } from '../../components/Time.js';
import { ArchMap } from './ArchMap.js';
import styles from './ArchView.module.css';
import { FLOWS, FLOW_IDS, flowOf, type FlowId, type StepKey } from './flows.js';
import { liveTimes } from './live.js';
import type { NodeId } from './map.js';
import { Steps, dwellOf, type Step } from './Steps.js';
import { useArchText } from './useArchText.js';
import { usePlayer } from './usePlayer.js';

const NO_NODES: readonly NodeId[] = [];

/** The map with the steps of one flow. It is made anew for another flow, so a step never outlives its flow. */
function Flow({ flow }: { flow: FlowId }) {
  const t = useArchText();
  const steps = useMemo(
    () =>
      FLOWS[flow].map((step): Step => {
        const key = `${flow}.${step.id}` as StepKey;
        return { id: step.id, title: t(`arch.${key}.title`), value: t(`arch.${key}.value`), text: t(`arch.${key}.text`), through: step.nodes.map((id) => t(`arch.node.${id}`)) };
      }),
    [flow, t],
  );
  const player = usePlayer(steps.length, dwellOf(steps));
  const path = player.step == null ? NO_NODES : (FLOWS[flow][player.step]?.nodes ?? NO_NODES);
  return (
    <div className={styles.flow}>
      <ArchMap flow={flow} step={player.step} path={path} />
      <Steps steps={steps} player={player} label={`${t(`arch.flow.${flow}`)}: ${t('arch.steps')}`} overview={t(`arch.flow.${flow}.text`)} />
    </div>
  );
}

interface FlowPanelProps {
  status: StatusResponse | null;
  /** the button that turns the motion of the screen off */
  motionButton: ReactNode;
}

/** How the system is built and what moves in it: one map, four flows, each step by step. */
export function FlowPanel({ status, motionButton }: FlowPanelProps) {
  const { lang } = usePrefs();
  const t = useArchText();
  const { query } = useRoute();
  const flow = flowOf(query.get('flow'));
  const live = liveTimes(status);

  return (
    <Panel title={t('arch.flow.title')} data-panel="flow" actions={motionButton}>
      <div className={styles.stack}>
        <div className={styles.flowHead}>
          <div className={styles.flowPick}>
            <Segmented
              legend={t('arch.flow.legend')}
              name="arch-flow"
              value={flow}
              options={FLOW_IDS.map((id) => ({ value: id, label: t(`arch.flow.${id}`) }))}
              onChange={(id) => setQuery({ flow: id })}
            />
          </div>
          <dl className={styles.live} data-live="">
            <div data-live-at="prices">
              <dt>{t('arch.live.prices')}</dt>
              <dd>
                <Time at={live.prices} />
              </dd>
            </div>
            <div data-live-at="forecast">
              <dt>{t('arch.live.forecast')}</dt>
              <dd>
                <Time at={live.forecast} />
              </dd>
            </div>
            <div data-live-at="series">
              <dt>{t('arch.live.series')}</dt>
              <dd>{live.series == null ? '-' : live.series.toLocaleString(lang)}</dd>
            </div>
          </dl>
        </div>
        <Flow key={flow} flow={flow} />
      </div>
    </Panel>
  );
}
