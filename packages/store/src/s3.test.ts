import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { S3ObjectStore } from './s3.js';

const client = new S3Client({ region: 'us-east-1' });
const s3 = mockClient(client);
const store = new S3ObjectStore(client, 'bkt');
const named = (name: string, status?: number) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const body = (text: string): any => ({ transformToByteArray: async () => new Uint8Array(Buffer.from(text)) });

beforeEach(() => s3.reset());

describe('S3ObjectStore', () => {
  it('returns body, etag and metadata', async () => {
    s3.on(GetObjectCommand).resolves({ Body: body('hello'), ETag: '"abc"', Metadata: { 'built-at': '7' } });
    const got = await store.get('k');
    expect(got).toMatchObject({ status: 'ok', etag: '"abc"', metadata: { 'built-at': '7' } });
    expect(got.status === 'ok' && got.body.toString()).toBe('hello');
    expect(s3.commandCalls(GetObjectCommand)[0]!.args[0].input).toEqual({ Bucket: 'bkt', Key: 'k', IfNoneMatch: undefined });
  });
  it('sends IfNoneMatch and maps a 304 to not-modified', async () => {
    s3.on(GetObjectCommand).rejectsOnce(named('NotModified', 304)).rejects(named('Unknown', 304));
    expect(await store.get('k', { ifNoneMatch: '"abc"' })).toEqual({ status: 'not-modified' });
    expect(await store.get('k', { ifNoneMatch: '"abc"' })).toEqual({ status: 'not-modified' });
    expect(s3.commandCalls(GetObjectCommand)[0]!.args[0].input.IfNoneMatch).toBe('"abc"');
  });
  it('maps NoSuchKey to missing', async () => {
    s3.on(GetObjectCommand).rejects(named('NoSuchKey', 404));
    expect(await store.get('k')).toEqual({ status: 'missing' });
  });
  it('throws any other error', async () => {
    s3.on(GetObjectCommand).rejects(named('AccessDenied', 403));
    await expect(store.get('k')).rejects.toThrow('AccessDenied');
  });
  it('puts with content type, encoding and metadata', async () => {
    s3.on(PutObjectCommand).resolves({ ETag: '"def"' });
    const buf = Buffer.from('x');
    const out = await store.put('k', buf, { contentType: 'application/json', contentEncoding: 'gzip', metadata: { 'built-at': '9' } });
    expect(out).toEqual({ etag: '"def"' });
    expect(s3.commandCalls(PutObjectCommand)[0]!.args[0].input).toEqual({
      Bucket: 'bkt', Key: 'k', Body: buf, ContentType: 'application/json', ContentEncoding: 'gzip', Metadata: { 'built-at': '9' },
    });
  });
});
