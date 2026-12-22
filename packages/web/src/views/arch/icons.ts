// Official AWS Architecture Icons, release 07312026, as data addresses: they are part of the
// script, so the drawing is complete without a network. Only the header, the title and the ids of
// the files were taken out.
import bedrock from '../../assets/aws/bedrock.svg?inline';
import client from '../../assets/aws/client.svg?inline';
import cloudfront from '../../assets/aws/cloudfront.svg?inline';
import cloudwatch from '../../assets/aws/cloudwatch.svg?inline';
import codebuild from '../../assets/aws/codebuild.svg?inline';
import dynamodb from '../../assets/aws/dynamodb.svg?inline';
import ec2 from '../../assets/aws/ec2.svg?inline';
import eks from '../../assets/aws/eks.svg?inline';
import elb from '../../assets/aws/elb.svg?inline';
import internet from '../../assets/aws/internet.svg?inline';
import s3 from '../../assets/aws/s3.svg?inline';
import type { NodeId } from './map.js';

/** `ink`: drawn in one dark color, which is turned light in the dark theme. */
export const ICONS: Readonly<Record<NodeId, { src: string; ink?: true }>> = {
  browser: { src: client, ink: true },
  cf: { src: cloudfront },
  alb: { src: elb },
  api: { src: eks },
  jobs: { src: eks },
  fjob: { src: eks },
  chronos: { src: ec2 },
  ec2: { src: ec2 },
  advisor: { src: ec2 },
  hf: { src: internet, ink: true },
  build: { src: codebuild },
  cw: { src: cloudwatch },
  bedrock: { src: bedrock },
  s3: { src: s3 },
  ddb: { src: dynamodb },
  mbucket: { src: s3 },
};
