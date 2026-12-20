import { describe, expect, it } from 'vitest';
import { errorName, maskIdentifiers } from './mask.js';

describe('maskIdentifiers', () => {
  it('replaces an ARN as a whole and an account number on its own', () => {
    expect(maskIdentifiers('arn:aws:iam::123456789012:role/x failed')).toBe('<arn> failed');
    expect(maskIdentifiers('account 123456789012, again 123456789012.')).toBe('account <account>, again <account>.');
    expect(maskIdentifiers('(arn:aws-cn:s3:::bucket/key) and "arn:aws:ec2:us-east-1:123456789012:instance/i-0abc"')).toBe('(<arn>) and "<arn>"');
  });
  it('leaves other numbers and text as they are', () => {
    expect(maskIdentifiers('MaxConfigLimitExceeded after 40 configurations at 1797700000')).toBe('MaxConfigLimitExceeded after 40 configurations at 1797700000');
    expect(maskIdentifiers('request 1234567890123 took 12345678901 ms')).toBe('request 1234567890123 took 12345678901 ms');
  });
});

describe('errorName', () => {
  it('keeps the name in front of the sentence and nothing of the sentence', () => {
    expect(errorName('TimeoutError: connect ETIMEDOUT 10.0.12.34:443')).toBe('TimeoutError');
    expect(errorName('MaxConfigLimitExceeded: 40 configurations in 24 hours')).toBe('MaxConfigLimitExceeded');
    expect(errorName('Error: getaddrinfo ENOTFOUND vpce-0abc.ec2.ap-northeast-2.vpce.amazonaws.com')).toBe('Error');
  });
  it('says Error for a text that does not start with a name', () => {
    expect(errorName('10.0.0.7 refused the connection')).toBe('Error');
    expect(errorName('spot-monitor-table: not found')).toBe('Error');
    expect(errorName('123456789012: denied')).toBe('Error');
    expect(errorName(`${'A'.repeat(65)}: too long to be a name`)).toBe('Error');
    expect(errorName('')).toBe('Error');
  });
});
