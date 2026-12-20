// DynamoDB keys
export const priceSeriesPk = (region: string, type: string, az: string) => `P#${region}#${type}#${az}`;
export const scoreSeriesPk = (region: string, configId: string, azId: string) => `S#${region}#${configId}#${azId}`;
export const PK_COLLECT = 'M#collect';
export const PK_SCORE_CONFIG = 'C#score';
export const SK_ROLLOUT = 'scores#rollout';
export const collectSk = (job: string, region: string) => `${job}#${region}`;
export const scoreConfigSk = (region: string, configId: string) => `${region}#${configId}`;

// S3 keys. Each job writes only its own layer file; the snapshot is rebuilt from the layers.
export const snapshotKey = (region: string) => `snapshots/${region}.json.gz`;
export const pricesLayerKey = (region: string) => `state/prices/${region}.json.gz`;
export const scoresLayerKey = (region: string) => `state/scores/${region}.json.gz`;
export const ADVISOR_LAYER_KEY = 'state/advisor.json.gz';
export const INSTANCE_CATALOG_KEY = 'catalog/instances.json.gz';
export const advisorHistoryKey = (day: string) => `advisor/history/${day}.json.gz`;
