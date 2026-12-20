import { BatchWriteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { DynamoTableStore, batchRetryDelayMs } from './dynamo.js';
import type { DayItem } from './types.js';

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-east-1' }));
const ddb = mockClient(doc);
const store = new DynamoTableStore(doc, 'tbl', { retryDelayMs: 0 });
const day = (i: number): DayItem => ({ pk: 'P#x', day: `2026-01-${String(i + 1).padStart(2, '0')}`, points: [[i, i]] });

const awsError = (name: string, status: number, message: string) => Object.assign(new Error(message), { name, $metadata: { httpStatusCode: status } });

beforeEach(() => ddb.reset());

describe('DynamoTableStore', () => {
  it('appends with list_append and creates the item when it is missing', async () => {
    ddb.on(UpdateCommand).resolves({});
    await store.appendPoints('P#x', '2026-12-19', [[10, 1.5]]);
    expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input).toEqual({
      TableName: 'tbl',
      Key: { pk: 'P#x', sk: '2026-12-19' },
      UpdateExpression: 'SET pts = list_append(if_not_exists(pts, :e), :p)',
      ExpressionAttributeValues: { ':e': [], ':p': [[10, 1.5]] },
    });
  });
  it('writes days in batches of 25', async () => {
    ddb.on(BatchWriteCommand).resolves({});
    await store.putDays(Array.from({ length: 60 }, (_, i) => day(i % 28)));
    const sizes = ddb.commandCalls(BatchWriteCommand).map((c) => c.args[0].input.RequestItems!['tbl']!.length);
    expect(sizes).toEqual([25, 25, 10]);
    const first = ddb.commandCalls(BatchWriteCommand)[0]!.args[0].input.RequestItems!['tbl']![0]!;
    expect(first).toEqual({ PutRequest: { Item: { pk: 'P#x', sk: '2026-01-01', pts: [[0, 0]] } } });
  });
  it('retries unprocessed items until none remain', async () => {
    const leftover = [{ PutRequest: { Item: { pk: 'P#x', sk: '2026-01-01', pts: [[0, 0]] } } }];
    ddb.on(BatchWriteCommand).resolvesOnce({ UnprocessedItems: { tbl: leftover } }).resolves({});
    await store.putDays([day(0), day(1)]);
    const calls = ddb.commandCalls(BatchWriteCommand);
    expect(calls.length).toBe(2);
    expect(calls[1]!.args[0].input.RequestItems).toEqual({ tbl: leftover });
  });
  it('throws when items stay unprocessed after 12 attempts', async () => {
    const leftover = [{ PutRequest: { Item: { pk: 'P#x', sk: '2026-01-01', pts: [[0, 0]] } } }];
    ddb.on(BatchWriteCommand).resolves({ UnprocessedItems: { tbl: leftover } });
    await expect(store.putDays([day(0)])).rejects.toThrow('1 unprocessed item(s) after 12 attempts');
    expect(ddb.commandCalls(BatchWriteCommand).length).toBe(12);
  });
  it('sends a batch again after a server error, as it does for unprocessed items', async () => {
    ddb.on(BatchWriteCommand).rejectsOnce(awsError('InternalServerError', 500, 'Internal server error')).resolves({});
    await store.putDays([day(0), day(1)]);
    const calls = ddb.commandCalls(BatchWriteCommand);
    expect(calls.length).toBe(2);
    expect(calls[1]!.args[0].input.RequestItems).toEqual(calls[0]!.args[0].input.RequestItems);
  });
  it('sends a batch again when the table throttles the request or the connection breaks', async () => {
    ddb
      .on(BatchWriteCommand)
      .rejectsOnce(awsError('ProvisionedThroughputExceededException', 400, 'rate exceeded'))
      .rejectsOnce(awsError('ThrottlingException', 400, 'rate exceeded'))
      .rejectsOnce(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }))
      .resolves({});
    await store.putDays([day(0)]);
    expect(ddb.commandCalls(BatchWriteCommand).length).toBe(4);
  });
  it('gives up with the server error when it lasts 12 attempts', async () => {
    ddb.on(BatchWriteCommand).rejects(awsError('InternalServerError', 500, 'Internal server error'));
    await expect(store.putDays([day(0)])).rejects.toThrow('Internal server error');
    expect(ddb.commandCalls(BatchWriteCommand).length).toBe(12);
  });
  it('throws an error about the request itself at once', async () => {
    ddb.on(BatchWriteCommand).rejects(awsError('ValidationException', 400, 'bad item'));
    await expect(store.putDays([day(0)])).rejects.toThrow('bad item');
    expect(ddb.commandCalls(BatchWriteCommand).length).toBe(1);
  });
  it('waits longer after each attempt, up to 10 seconds, and never less than half of that', () => {
    const waits = (random: number) => Array.from({ length: 11 }, (_, i) => batchRetryDelayMs(i + 1, 200, random));
    expect(waits(1)).toEqual([200, 400, 800, 1600, 3200, 6400, 10000, 10000, 10000, 10000, 10000]);
    expect(waits(0)).toEqual([100, 200, 400, 800, 1600, 3200, 5000, 5000, 5000, 5000, 5000]);
    // the eleven waits between twelve attempts give a table at least half a minute to catch up
    expect(waits(0).reduce((sum, ms) => sum + ms, 0)).toBeGreaterThanOrEqual(30_000);
  });
  it('queries a day range and follows LastEvaluatedKey', async () => {
    ddb.on(QueryCommand)
      .resolvesOnce({ Items: [{ pk: 'P#x', sk: '2026-12-18', pts: [[1, 2]] }], LastEvaluatedKey: { pk: 'P#x', sk: '2026-12-18' } })
      .resolves({ Items: [{ pk: 'P#x', sk: '2026-12-19', pts: [[3, 4]] }] });
    const days = await store.queryDays('P#x', '2026-12-18', '2026-12-19');
    expect(days).toEqual([
      { pk: 'P#x', day: '2026-12-18', points: [[1, 2]] },
      { pk: 'P#x', day: '2026-12-19', points: [[3, 4]] },
    ]);
    const calls = ddb.commandCalls(QueryCommand);
    expect(calls[0]!.args[0].input).toMatchObject({
      TableName: 'tbl',
      KeyConditionExpression: 'pk = :pk AND sk BETWEEN :a AND :b',
      ExpressionAttributeValues: { ':pk': 'P#x', ':a': '2026-12-18', ':b': '2026-12-19' },
    });
    expect(calls[1]!.args[0].input.ExclusiveStartKey).toEqual({ pk: 'P#x', sk: '2026-12-18' });
  });
  it('reads and writes plain items without the key attributes', async () => {
    ddb.on(PutCommand).resolves({});
    ddb.on(GetCommand).resolvesOnce({ Item: { pk: 'M#collect', sk: 'prices#r1', okAt: 5 } }).resolves({});
    await store.putItem('M#collect', 'prices#r1', { okAt: 5 });
    expect(ddb.commandCalls(PutCommand)[0]!.args[0].input).toEqual({ TableName: 'tbl', Item: { pk: 'M#collect', sk: 'prices#r1', okAt: 5 } });
    expect(await store.getItem('M#collect', 'prices#r1')).toEqual({ okAt: 5 });
    expect(await store.getItem('M#collect', 'prices#r2')).toBeNull();
  });
  it('puts an item on the condition that its key is free', async () => {
    ddb.on(PutCommand).resolves({});
    expect(await store.putItemIfAbsent('V#seen', 'a', { at: 1 })).toBe(true);
    expect(ddb.commandCalls(PutCommand)[0]!.args[0].input).toEqual({
      TableName: 'tbl',
      Item: { at: 1, pk: 'V#seen', sk: 'a' },
      ConditionExpression: 'attribute_not_exists(pk)',
    });
  });
  it('answers false when the key is taken and throws any other error', async () => {
    ddb.on(PutCommand).rejectsOnce(awsError('ConditionalCheckFailedException', 400, 'The conditional request failed')).rejects(awsError('AccessDeniedException', 400, 'no'));
    expect(await store.putItemIfAbsent('V#seen', 'a', { at: 1 })).toBe(false);
    await expect(store.putItemIfAbsent('V#seen', 'a', { at: 1 })).rejects.toThrow('no');
  });
  it('adds to a number with ADD and sets the other attributes only where they are missing', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { n: 7 } });
    expect(await store.addToItem('V#meta', 'total', 'n', 1, { since: 100 })).toBe(7);
    expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input).toEqual({
      TableName: 'tbl',
      Key: { pk: 'V#meta', sk: 'total' },
      UpdateExpression: 'ADD #f :by SET #o0 = if_not_exists(#o0, :o0)',
      ExpressionAttributeNames: { '#f': 'n', '#o0': 'since' },
      ExpressionAttributeValues: { ':by': 1, ':o0': 100 },
      ReturnValues: 'UPDATED_NEW',
    });
  });
  it('adds to a number without other attributes', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { n: 2 } });
    expect(await store.addToItem('V#meta', 'total', 'n', 1)).toBe(2);
    expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input.UpdateExpression).toBe('ADD #f :by');
  });
  it('queries items by sort key prefix', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ pk: 'C#score', sk: 'r1#f:m7g', state: 'pending' }] });
    expect(await store.queryItems('C#score', 'r1#')).toEqual([{ sk: 'r1#f:m7g', state: 'pending' }]);
    expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input).toMatchObject({
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :p)',
      ExpressionAttributeValues: { ':pk': 'C#score', ':p': 'r1#' },
    });
    await store.queryItems('C#score');
    expect(ddb.commandCalls(QueryCommand)[1]!.args[0].input.KeyConditionExpression).toBe('pk = :pk');
  });
});
