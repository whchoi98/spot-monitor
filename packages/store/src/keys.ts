// DynamoDB keys
export const priceSeriesPk = (region: string, type: string, az: string) => `P#${region}#${type}#${az}`;
/** `azId` is REGION_SCORE_KEY for a region's score; AZ ids are in the series of the first scheme only. */
export const scoreSeriesPk = (region: string, configId: string, azId: string) => `S#${region}#${configId}#${azId}`;
export const PK_COLLECT = 'M#collect';
// The score items of the first scheme (one request per region and AZ scores) stay under 'C#score'
// and 'scores#rollout', so an older image finds them as it left them. The rollout item shares
// its partition with the collect status items: whoever lists those leaves it out.
export const PK_SCORE_CONFIG = 'C#score2';
export const SK_ROLLOUT = 'scores#rollout2';
export const SK_ROLLOUT_FIRST_SCHEME = 'scores#rollout';
export const collectSk = (job: string, region: string) => `${job}#${region}`;
export const scoreConfigSk = (region: string, configId: string) => `${region}#${configId}`;
// Visitor counting: one item per visitor ever seen, the total, and one partition per minute of who is online.
export const PK_VISITOR_SEEN = 'V#seen';
export const PK_VISITOR_META = 'V#meta';
export const SK_VISITOR_TOTAL = 'total';
/** `minute` is epoch seconds divided by 60, rounded down. */
export const visitorOnlinePk = (minute: number) => `V#on#${minute}`;
// The chat: one item per day with the questions admitted and the model calls made.
export const PK_CHAT_USAGE = 'U#chat';
/** `day` is the UTC date, YYYY-MM-DD. */
export const chatUsageSk = (day: string) => day;

// S3 keys. Each job writes only its own layer file; the snapshot is rebuilt from the layers.
export const snapshotKey = (region: string) => `snapshots/${region}.json.gz`;
export const pricesLayerKey = (region: string) => `state/prices/${region}.json.gz`;
export const scoresLayerKey = (region: string) => `state/scores/${region}.json.gz`;
export const ADVISOR_LAYER_KEY = 'state/advisor.json.gz';
export const INSTANCE_CATALOG_KEY = 'catalog/instances.json.gz';
/** The open-weight models and their versions, written by the models job. */
export const MODEL_CATALOG_KEY = 'catalog/models.json.gz';
export const advisorHistoryKey = (day: string) => `advisor/history/${day}.json.gz`;
