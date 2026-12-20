import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import type { S3Client } from '@aws-sdk/client-s3';
import type { ObjectMeta, ObjectResult, ObjectStore } from './types.js';

interface AwsError {
  name?: string;
  $metadata?: { httpStatusCode?: number };
}

export class S3ObjectStore implements ObjectStore {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
  ) {}

  async get(key: string, opts?: { ifNoneMatch?: string }): Promise<ObjectResult> {
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key, IfNoneMatch: opts?.ifNoneMatch }));
      const bytes = res.Body ? await res.Body.transformToByteArray() : new Uint8Array();
      return { status: 'ok', body: Buffer.from(bytes), etag: res.ETag ?? '', metadata: res.Metadata ?? {} };
    } catch (err) {
      const e = err as AwsError;
      // A conditional get that matches comes back as an error with status 304.
      if (e.name === 'NotModified' || e.$metadata?.httpStatusCode === 304) return { status: 'not-modified' };
      if (e.name === 'NoSuchKey') return { status: 'missing' };
      throw err;
    }
  }

  async put(key: string, body: Buffer, meta: ObjectMeta): Promise<{ etag: string }> {
    const res = await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: meta.contentType,
        ContentEncoding: meta.contentEncoding,
        Metadata: meta.metadata,
      }),
    );
    return { etag: res.ETag ?? '' };
  }
}
