import type { InstanceSpec } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { catalogOf, spec } from '../../testing/status.js';
import { asgOverrides, fewTypes, karpenterRequirements, scoreCommand, selectedPairs, typeList } from './copy.js';

const arm = (type: string, vcpu: number, memGiB: number): InstanceSpec => ({ ...spec(type, vcpu, memGiB), arch: ['arm64'] });
const catalog = catalogOf([arm('m7g.2xlarge', 8, 32), arm('m7g.large', 2, 8), spec('t3.2xlarge', 8, 32), spec('c7i.large', 2, 4)]);

describe('selectedPairs', () => {
  it('keeps the selected candidates the catalog knows, and reads their types and regions once each, in order', () => {
    const picked = selectedPairs(['t3.2xlarge@icn', 'm7g.2xlarge@iad', 'm7g.large@icn', 'zz9.large@iad', 'm7g.2xlarge@icn'], catalog);
    expect(picked.keys).toEqual(['t3.2xlarge@icn', 'm7g.2xlarge@iad', 'm7g.large@icn', 'm7g.2xlarge@icn']);
    expect(picked.types).toEqual(['m7g.large', 'm7g.2xlarge', 't3.2xlarge']);
    expect(picked.regions).toEqual(['us-east-1', 'ap-northeast-2']);
  });
  it('is empty for an empty selection', () => {
    expect(selectedPairs([], catalog)).toEqual({ keys: [], types: [], regions: [], mixedArch: [] });
  });
  it('names the architectures of a selection whose types have none in common', () => {
    expect(selectedPairs(['m7g.large@icn', 't3.2xlarge@icn', 'm7g.2xlarge@iad'], catalog).mixedArch).toEqual(['x86_64', 'arm64']);
    // one architecture runs all of them: nothing to say
    expect(selectedPairs(['m7g.large@icn', 'm7g.2xlarge@iad'], catalog).mixedArch).toEqual([]);
    expect(selectedPairs(['t3.2xlarge@icn', 'c7i.large@icn'], catalog).mixedArch).toEqual([]);
    expect(selectedPairs(['t3.2xlarge@icn'], catalog).mixedArch).toEqual([]);
  });
});

describe('copy formats', () => {
  const types = ['m7g.2xlarge', 't3.2xlarge'];
  it('lists the types', () => {
    expect(typeList(types)).toBe('m7g.2xlarge,t3.2xlarge');
  });
  it('writes Karpenter requirements for Spot and the types', () => {
    expect(karpenterRequirements(types)).toBe(
      [
        'requirements:',
        '  - key: karpenter.sh/capacity-type',
        '    operator: In',
        '    values: ["spot"]',
        '  - key: node.kubernetes.io/instance-type',
        '    operator: In',
        '    values: ["m7g.2xlarge", "t3.2xlarge"]',
      ].join('\n'),
    );
  });
  it('writes the overrides of a mixed instances policy', () => {
    expect(asgOverrides(types)).toBe(['"Overrides": [', '  { "InstanceType": "m7g.2xlarge" },', '  { "InstanceType": "t3.2xlarge" }', ']'].join('\n'));
  });
  it('writes the placement score query for the capacity needed, per AZ, in the regions of the selection', () => {
    expect(scoreCommand({ types, regions: ['us-east-1', 'ap-northeast-2'], cap: 4 })).toBe(
      [
        'aws ec2 get-spot-placement-scores \\',
        '  --region us-east-1 \\',
        '  --instance-types m7g.2xlarge t3.2xlarge \\',
        '  --target-capacity 4 \\',
        '  --target-capacity-unit-type units \\',
        '  --single-availability-zone \\',
        '  --region-names us-east-1 ap-northeast-2',
      ].join('\n'),
    );
  });
});

describe('fewTypes', () => {
  it('is true for one or two types, where the placement score comes back low', () => {
    expect(fewTypes(['m7g.2xlarge'])).toBe(true);
    expect(fewTypes(['m7g.2xlarge', 't3.2xlarge'])).toBe(true);
    expect(fewTypes(['m7g.2xlarge', 't3.2xlarge', 'c7i.4xlarge'])).toBe(false);
  });
  it('is false for the families the rule leaves out: P, G, Trn and Inf', () => {
    expect(fewTypes(['g6e.xlarge'])).toBe(false);
    expect(fewTypes(['p5.48xlarge', 'g5.xlarge'])).toBe(false);
    expect(fewTypes(['trn1.2xlarge'])).toBe(false);
    expect(fewTypes(['inf2.xlarge'])).toBe(false);
    // one type the rule covers is enough for the note
    expect(fewTypes(['g6e.xlarge', 'm7g.2xlarge'])).toBe(true);
    // gr6 is a G family
    expect(fewTypes(['gr6.4xlarge'])).toBe(false);
    // a family that only shares a letter with them is not one of them
    expect(fewTypes(['m7g.large'])).toBe(true);
    expect(fewTypes(['t3.large'])).toBe(true);
    expect(fewTypes(['i3.large'])).toBe(true);
  });
  it('is false for no type at all', () => {
    expect(fewTypes([])).toBe(false);
  });
});
