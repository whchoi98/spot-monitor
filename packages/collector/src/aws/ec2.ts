import {
  DescribeAvailabilityZonesCommand,
  DescribeInstanceTypeOfferingsCommand,
  DescribeInstanceTypesCommand,
  DescribeSpotPriceHistoryCommand,
  EC2Client,
  GetSpotPlacementScoresCommand,
} from '@aws-sdk/client-ec2';
import type { InstanceTypeInfo, _InstanceType } from '@aws-sdk/client-ec2';
import { parseType } from '@spot-monitor/shared';
import type { GpuSpec, InstanceSpec } from '@spot-monitor/shared';
import type { Ec2Api, SpotPriceRecord } from '../deps.js';

const ARCHS = ['arm64', 'x86_64'] as const;

function toGpuSpec(raw: InstanceTypeInfo): GpuSpec | null {
  const gpus = raw.GpuInfo?.Gpus ?? [];
  const first = gpus[0];
  if (!first) return null;
  const count = gpus.reduce((sum, g) => sum + (g.Count ?? 0), 0);
  const each = first.MemoryInfo?.SizeInMiB ?? 0;
  return {
    name: first.Name ?? '',
    maker: first.Manufacturer ?? '',
    count,
    memMiBEach: each,
    memMiBTotal: raw.GpuInfo?.TotalGpuMemoryInMiB ?? count * each,
  };
}

export function toInstanceSpec(raw: InstanceTypeInfo): InstanceSpec {
  const type = raw.InstanceType ?? '';
  const supported = (raw.ProcessorInfo?.SupportedArchitectures ?? []) as string[];
  return {
    type,
    ...parseType(type),
    vcpu: raw.VCpuInfo?.DefaultVCpus ?? 0,
    memMiB: raw.MemoryInfo?.SizeInMiB ?? 0,
    arch: ARCHS.filter((a) => supported.includes(a)),
    gpu: toGpuSpec(raw),
  };
}

/** EC2 reads with one client per region. Throttling is retried by the SDK (adaptive mode, 5 attempts). */
export function makeEc2Api(): Ec2Api {
  const clients = new Map<string, EC2Client>();
  const client = (region: string): EC2Client => {
    let c = clients.get(region);
    if (!c) {
      c = new EC2Client({ region, retryMode: 'adaptive', maxAttempts: 5 });
      clients.set(region, c);
    }
    return c;
  };

  return {
    async *spotPriceHistory(region, args) {
      let token: string | undefined;
      do {
        const res = await client(region).send(
          new DescribeSpotPriceHistoryCommand({
            ProductDescriptions: ['Linux/UNIX'],
            StartTime: args.startTime,
            EndTime: args.endTime,
            InstanceTypes: args.instanceTypes as _InstanceType[] | undefined,
            MaxResults: 1000,
            NextToken: token,
          }),
        );
        const page: SpotPriceRecord[] = [];
        for (const r of res.SpotPriceHistory ?? []) {
          const price = Number(r.SpotPrice);
          if (!r.InstanceType || !r.AvailabilityZone || !r.Timestamp || !Number.isFinite(price)) continue;
          page.push({ type: r.InstanceType, az: r.AvailabilityZone, ts: Math.floor(r.Timestamp.getTime() / 1000), price });
        }
        yield page;
        token = res.NextToken || undefined;
      } while (token);
    },

    // One request names every region and gets a score per region; a response holds up to 10
    // regions. `via` is the regional endpoint that is asked: the service counts new request
    // configurations per endpoint, whatever regions the request names.
    async regionScores(regions, instanceTypes, via) {
      const out: Array<{ region: string; score: number }> = [];
      let token: string | undefined;
      do {
        const res = await client(via).send(
          new GetSpotPlacementScoresCommand({
            InstanceTypes: instanceTypes,
            TargetCapacity: 1,
            TargetCapacityUnitType: 'units',
            SingleAvailabilityZone: false,
            RegionNames: regions,
            NextToken: token,
          }),
        );
        for (const s of res.SpotPlacementScores ?? []) {
          if (s.Region && typeof s.Score === 'number') out.push({ region: s.Region, score: s.Score });
        }
        token = res.NextToken || undefined;
      } while (token);
      return out;
    },

    async instanceTypes(region) {
      const out: InstanceSpec[] = [];
      let token: string | undefined;
      do {
        const res = await client(region).send(
          new DescribeInstanceTypesCommand({ Filters: [{ Name: 'supported-usage-class', Values: ['spot'] }], NextToken: token }),
        );
        for (const raw of res.InstanceTypes ?? []) out.push(toInstanceSpec(raw));
        token = res.NextToken || undefined;
      } while (token);
      return out;
    },

    async offerings(region) {
      const out: Array<{ type: string; azId: string }> = [];
      let token: string | undefined;
      do {
        const res = await client(region).send(
          new DescribeInstanceTypeOfferingsCommand({ LocationType: 'availability-zone-id', NextToken: token }),
        );
        for (const o of res.InstanceTypeOfferings ?? []) {
          if (o.InstanceType && o.Location) out.push({ type: o.InstanceType, azId: o.Location });
        }
        token = res.NextToken || undefined;
      } while (token);
      return out;
    },

    async zones(region) {
      const res = await client(region).send(new DescribeAvailabilityZonesCommand({}));
      const out: Array<{ azId: string; az: string }> = [];
      for (const z of res.AvailabilityZones ?? []) {
        if (z.ZoneId && z.ZoneName && z.ZoneType === 'availability-zone' && z.State === 'available') {
          out.push({ azId: z.ZoneId, az: z.ZoneName });
        }
      }
      return out;
    },
  };
}
