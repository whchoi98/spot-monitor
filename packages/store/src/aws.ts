import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { DynamoTableStore } from './dynamo.js';
import { S3ObjectStore } from './s3.js';
import type { ObjectStore, TableStore } from './types.js';

/** The S3 and DynamoDB stores of one deployment. Credentials come from the default chain. */
export function awsStores(o: { region: string; bucket: string; table: string }): { objects: ObjectStore; table: TableStore } {
  const s3 = new S3Client({ region: o.region });
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region: o.region }), {
    marshallOptions: { removeUndefinedValues: true },
  });
  return { objects: new S3ObjectStore(s3, o.bucket), table: new DynamoTableStore(doc, o.table) };
}
