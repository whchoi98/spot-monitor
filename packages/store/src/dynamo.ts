import { BatchWriteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { SeriesPoint } from '@spot-monitor/shared';
import type { DayItem, TableStore } from './types.js';

const BATCH_SIZE = 25;
const MAX_BATCH_ATTEMPTS = 12;
const MAX_BATCH_DELAY_MS = 10_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The wait after a batch write that left items unprocessed: it doubles with every attempt up to
 * 10 seconds, and a random half of it is cut so that writers running side by side spread out.
 * With the default base the eleven waits add up to between 31 and 63 seconds, which is the time
 * a new on-demand table gets to scale during the first load.
 */
export function batchRetryDelayMs(attempt: number, baseMs: number, random: number = Math.random()): number {
  const full = Math.min(MAX_BATCH_DELAY_MS, baseMs * 2 ** (attempt - 1));
  return Math.round(full / 2 + (full / 2) * random);
}

const BUSY_ERRORS = new Set(['InternalServerError', 'ServiceUnavailable', 'ProvisionedThroughputExceededException', 'ThrottlingException', 'RequestLimitExceeded']);

/**
 * A batch write that failed as a whole and can pass when it is sent again: the table was busy
 * (a new on-demand table answers 500 for some seconds while it grows under a first load, longer
 * than the SDK's own three attempts last) or the connection broke.
 */
function canPassLater(err: unknown): boolean {
  const e = (err ?? {}) as { name?: string; code?: unknown; $metadata?: { httpStatusCode?: number } };
  const status = e.$metadata?.httpStatusCode;
  if (status === undefined) return typeof e.code === 'string' || e.name === 'TimeoutError';
  return status >= 500 || BUSY_ERRORS.has(e.name ?? '');
}

type Item = Record<string, unknown>;

/** One table with string keys `pk` and `sk`. A series item keeps its day in `sk` and its points in `pts`. */
export class DynamoTableStore implements TableStore {
  private readonly retryDelayMs: number;

  constructor(
    private readonly client: DynamoDBDocumentClient,
    private readonly table: string,
    opts?: { retryDelayMs?: number },
  ) {
    this.retryDelayMs = opts?.retryDelayMs ?? 200;
  }

  async appendPoints(pk: string, day: string, points: SeriesPoint[]): Promise<void> {
    await this.client.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { pk, sk: day },
        UpdateExpression: 'SET pts = list_append(if_not_exists(pts, :e), :p)',
        ExpressionAttributeValues: { ':e': [], ':p': points },
      }),
    );
  }

  async putDays(items: DayItem[]): Promise<void> {
    for (let i = 0; i < items.length; i += BATCH_SIZE) {
      let requests: Array<Record<string, unknown>> = items
        .slice(i, i + BATCH_SIZE)
        .map((d) => ({ PutRequest: { Item: { pk: d.pk, sk: d.day, pts: d.points } } }));
      for (let attempt = 1; requests.length > 0; attempt++) {
        let failure: unknown;
        try {
          const res = await this.client.send(new BatchWriteCommand({ RequestItems: { [this.table]: requests } }));
          requests = (res.UnprocessedItems?.[this.table] as Array<Record<string, unknown>> | undefined) ?? [];
        } catch (err) {
          if (!canPassLater(err)) throw err;
          // the whole batch stays to be sent again; a put of the same item twice changes nothing
          failure = err;
        }
        if (requests.length === 0) break;
        if (attempt >= MAX_BATCH_ATTEMPTS) {
          throw failure ?? new Error(`${requests.length} unprocessed item(s) after ${MAX_BATCH_ATTEMPTS} attempts`);
        }
        await sleep(batchRetryDelayMs(attempt, this.retryDelayMs));
      }
    }
  }

  async queryDays(pk: string, fromDay: string, toDay: string): Promise<DayItem[]> {
    const items = await this.queryAll({
      KeyConditionExpression: 'pk = :pk AND sk BETWEEN :a AND :b',
      ExpressionAttributeValues: { ':pk': pk, ':a': fromDay, ':b': toDay },
    });
    return items.map((it) => ({ pk, day: String(it['sk']), points: (it['pts'] as SeriesPoint[] | undefined) ?? [] }));
  }

  async getItem<T extends object>(pk: string, sk: string): Promise<T | null> {
    const res = await this.client.send(new GetCommand({ TableName: this.table, Key: { pk, sk } }));
    if (!res.Item) return null;
    const { pk: _pk, sk: _sk, ...attrs } = res.Item;
    return attrs as T;
  }

  async putItem(pk: string, sk: string, attrs: object): Promise<void> {
    await this.client.send(new PutCommand({ TableName: this.table, Item: { ...attrs, pk, sk } }));
  }

  async putItemIfAbsent(pk: string, sk: string, attrs: object): Promise<boolean> {
    try {
      await this.client.send(new PutCommand({ TableName: this.table, Item: { ...attrs, pk, sk }, ConditionExpression: 'attribute_not_exists(pk)' }));
      return true;
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'ConditionalCheckFailedException') return false;
      throw err;
    }
  }

  async addToItem(pk: string, sk: string, field: string, by: number, once: Record<string, string | number> = {}): Promise<number> {
    const names: Record<string, string> = { '#f': field };
    const values: Record<string, unknown> = { ':by': by };
    const sets = Object.entries(once).map(([name, value], i) => {
      names[`#o${i}`] = name;
      values[`:o${i}`] = value;
      return `#o${i} = if_not_exists(#o${i}, :o${i})`;
    });
    const res = await this.client.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { pk, sk },
        UpdateExpression: sets.length > 0 ? `ADD #f :by SET ${sets.join(', ')}` : 'ADD #f :by',
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ReturnValues: 'UPDATED_NEW',
      }),
    );
    const value = res.Attributes?.[field];
    if (typeof value !== 'number') throw new Error(`the update of ${pk} ${sk} returned no ${field}`);
    return value;
  }

  async queryItems<T extends object>(pk: string, skPrefix?: string): Promise<Array<T & { sk: string }>> {
    const items = await this.queryAll(
      skPrefix === undefined
        ? { KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': pk } }
        : { KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)', ExpressionAttributeValues: { ':pk': pk, ':p': skPrefix } },
    );
    return items.map((it) => {
      const { pk: _pk, ...rest } = it;
      return rest as T & { sk: string };
    });
  }

  private async queryAll(cond: { KeyConditionExpression: string; ExpressionAttributeValues: Record<string, unknown> }): Promise<Item[]> {
    const out: Item[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const res = await this.client.send(new QueryCommand({ TableName: this.table, ...cond, ExclusiveStartKey: start }));
      out.push(...((res.Items as Item[] | undefined) ?? []));
      start = res.LastEvaluatedKey;
    } while (start);
    return out;
  }
}
