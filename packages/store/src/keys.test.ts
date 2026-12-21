import { describe, expect, it } from 'vitest';
import * as k from './keys.js';

describe('keys', () => {
  it('builds series partition keys', () => {
    expect(k.priceSeriesPk('us-east-1', 'g6e.4xlarge', 'us-east-1a')).toBe('P#us-east-1#g6e.4xlarge#us-east-1a');
    expect(k.scoreSeriesPk('us-east-1', 't:g6e.4xlarge', 'region')).toBe('S#us-east-1#t:g6e.4xlarge#region');
  });
  it('builds collect status and score configuration keys', () => {
    expect(k.PK_COLLECT).toBe('M#collect');
    expect(k.PK_SCORE_CONFIG).toBe('C#score2');
    expect(k.SK_ROLLOUT).toBe('scores#rollout2');
    expect(k.collectSk('prices', 'us-west-2')).toBe('prices#us-west-2');
    expect(k.scoreConfigSk('us-west-2', 'f:m7g')).toBe('us-west-2#f:m7g');
  });
  it('builds visitor keys', () => {
    expect(k.PK_VISITOR_SEEN).toBe('V#seen');
    expect(k.PK_VISITOR_META).toBe('V#meta');
    expect(k.SK_VISITOR_TOTAL).toBe('total');
    expect(k.visitorOnlinePk(29_961_260)).toBe('V#on#29961260');
  });
  it('builds the keys of the chat usage', () => {
    expect(k.PK_CHAT_USAGE).toBe('U#chat');
    expect(k.chatUsageSk('2026-12-21')).toBe('2026-12-21');
  });
  it('builds object keys', () => {
    expect(k.snapshotKey('us-west-2')).toBe('snapshots/us-west-2.json.gz');
    expect(k.pricesLayerKey('us-west-2')).toBe('state/prices/us-west-2.json.gz');
    expect(k.scoresLayerKey('us-west-2')).toBe('state/scores/us-west-2.json.gz');
    expect(k.ADVISOR_LAYER_KEY).toBe('state/advisor.json.gz');
    expect(k.INSTANCE_CATALOG_KEY).toBe('catalog/instances.json.gz');
    expect(k.MODEL_CATALOG_KEY).toBe('catalog/models.json.gz');
    expect(k.advisorHistoryKey('2026-12-19')).toBe('advisor/history/2026-12-19.json.gz');
  });
  it('builds forecast object keys', () => {
    expect(k.forecastLatestKey('us-west-2')).toBe('forecast/latest/us-west-2.json.gz');
    expect(k.forecastHistoryKey('2026-12-21', 'us-west-2')).toBe('forecast/history/2026-12-21/us-west-2.json.gz');
    expect(k.forecastEvalKey('2026-12-21')).toBe('forecast/eval/2026-12-21.json.gz');
    expect(k.FORECAST_BACKTEST_KEY).toBe('forecast/eval/backtest.json.gz');
    expect(k.FORECAST_ACCURACY_KEY).toBe('forecast/accuracy.json.gz');
  });
  it('builds forecast explanation and limit keys', () => {
    expect(k.forecastPk('us-west-2', 'g6.xlarge')).toBe('F#us-west-2#g6.xlarge');
    expect(k.SK_EXPLAIN).toBe('x');
    expect(k.explainHistorySk(1_800_000_000)).toBe('x#1800000000');
    expect(k.PK_FORECAST_USE).toBe('F#use');
    expect(k.forecastDaySk('2026-12-21')).toBe('day#2026-12-21');
    expect(k.forecastVisitorSk('abc', 500_000)).toBe('v#abc#500000');
  });
  it('orders explanation history keys by time', () => {
    const times = [1_800_000_000, 1_799_999_999, 1_800_086_400, 1_766_000_000];
    const keys = times.map(k.explainHistorySk).sort();
    expect(keys).toEqual([...times].sort((a, b) => a - b).map(k.explainHistorySk));
    expect(keys.every((key) => key.startsWith(`${k.SK_EXPLAIN}#`))).toBe(true);
  });
});
