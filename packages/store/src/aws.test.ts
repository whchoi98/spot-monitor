import { describe, expect, it } from 'vitest';
import { awsStores } from './aws.js';
import { DynamoTableStore } from './dynamo.js';
import { S3ObjectStore } from './s3.js';

describe('awsStores', () => {
  it('builds the S3 and DynamoDB stores for one region', () => {
    const { objects, table } = awsStores({ region: 'us-east-1', bucket: 'bkt', table: 'tbl' });
    expect(objects).toBeInstanceOf(S3ObjectStore);
    expect(table).toBeInstanceOf(DynamoTableStore);
  });
});
