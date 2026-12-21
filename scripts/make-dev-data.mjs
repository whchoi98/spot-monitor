#!/usr/bin/env node
// Makes the local data the screen tests and a local run read: a catalog, snapshots, price and
// score history and the collection status, in the layout the API serves with DATA_DIR.
//
//   node scripts/make-dev-data.mjs [--out <dir>] [--now <epoch seconds>]     (after `npm run build`)
//
// Nothing here calls AWS. The collection jobs themselves run against the responses recorded in
// fixtures/ (scripts/record-fixtures.sh) and a clock that is moved by hand, so the files have
// the format the deployed jobs write. This is test data, not a record of the market:
//   - recorded times are moved so the newest price change is five minutes before `now`, and the
//     recorded days are repeated backwards to fill two weeks;
//   - a region without a recording gets a copy of the nearest recorded region with its zone
//     names rewritten and its prices scaled;
//   - placement scores are made up from a hash, and On-Demand prices the pricing fixture does
//     not hold are approximate;
//   - the model catalog holds the two models whose Hugging Face answers are recorded in
//     fixtures/hf, not the list of the deployed job.
// It also holds one of each state the screens have to show: a region whose prices job fails, a
// job that runs late, an old error that has recovered, a family whose score waits in every region
// after a limit error, a type without a score in one region, a small family and an old generation
// left out of the scores, a type without an On-Demand price, a model whose structure was read, a
// model behind a gate, and a quantized repository the models job could not find.
// The forecast job runs last, with a model that repeats the last value and an explanation put
// together without a model. For it the data also holds a score history of 15 days for one GPU
// type, of 2 days for another and of 3 hours for a third, and a type whose price last changed
// 100 days ago.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_SCORE_OPTS, HfError, localDeps, parseForecastConfig, parseHfModel, parseModelConfig, parseOnDemandPrice, runAdvisor, runBackfill, runCatalog, runForecast, runModels,
  runOnce, runPerRegion, runPrices, runScores, toInstanceSpec,
} from '@spot-monitor/collector';
import { HOME_REGION, REGIONS, REGION_SCORE_KEY, dayKey } from '@spot-monitor/shared';
import { FileObjectStore, MemoryTableStore, scoreSeriesPk } from '@spot-monitor/store';
import { PK_CHAT_USAGE, chatUsageSk } from '@spot-monitor/store';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = join(ROOT, 'fixtures');
export const DEFAULT_OUT = join(FIXTURES, 'dev-data');
/** Marks a folder as made by this script; only such a folder is ever replaced. */
const MARKER = '.dev-data.json';

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86400;
const HISTORY_DAYS = 14;
const SCORE_SLOT_SEC = DEFAULT_SCORE_OPTS.baseIntervalSec;
/** how far back the score runs start: long enough for every GPU type and for the family request to hit the limit twice, a day apart */
const SCORE_HOURS = 40;
/** The GPU types whose score history starts before the score runs: [type, how far back in seconds]. */
const SCORE_HISTORY = [
  ['g6e.4xlarge', 15 * DAY + HOUR],
  ['g5.12xlarge', 2 * DAY + 2 * HOUR],
];
/** The GPU type the service has answered for only this long: too short a history for a forecast. */
const SCORE_NEW_TYPE = 'g7e.2xlarge';
const SCORE_NEW_SEC = 3 * HOUR;
/** The type whose price last changed this long ago: nothing of it lies in the 90 days a forecast reads. */
const FLAT_TYPE = 'm7g.xlarge';
const FLAT_SEC = 100 * DAY;
/** What the forecast job of the local data runs with: two pairs get an explanation, the others get one on request. */
const DEV_FORECAST = parseForecastConfig({
  chunk: 256,
  generalGroups: 1,
  explain: [
    { type: 'g6e.4xlarge', region: HOME_REGION },
    { type: 'm7g.large', region: REGIONS[0].code },
  ],
});
/** price level of each repeated block of recorded days, so the copies are not identical */
const WOBBLE = [0, 0.02, -0.01, 0.03, -0.02];

/** Approximate On-Demand USD per hour for the types the pricing fixture does not hold. g7e.2xlarge has none on purpose. */
const ON_DEMAND_APPROX = {
  'm7g.medium': 0.0408,
  'm7g.xlarge': 0.1632,
  'm7g.2xlarge': 0.3264,
  't4g.nano': 0.0042,
  'g5.12xlarge': 5.672,
  'g6e.4xlarge': 3.0042,
  'p5.48xlarge': 55.04,
};

/**
 * The models of the local data: the repositories fixtures/hf holds an answer for. The AWQ
 * repository has no recording, so the job leaves it out as it does one that is not there.
 */
const DEV_MODELS = parseModelConfig({
  ggufQuants: ['Q4_K_M', 'Q5_K_M', 'Q6_K', 'Q8_0'],
  models: [
    {
      repo: 'Qwen/Qwen2.5-7B-Instruct',
      name: 'Qwen2.5 7B Instruct',
      quantized: [{ id: 'awq', label: 'AWQ 4bit', repo: 'Qwen/Qwen2.5-7B-Instruct-AWQ' }],
      gguf: { repo: 'bartowski/Qwen2.5-7B-Instruct-GGUF' },
    },
    { repo: 'google/gemma-2-9b-it', name: 'Gemma 2 9B IT' },
  ],
});

const fixture = (rel) => JSON.parse(readFileSync(join(FIXTURES, rel), 'utf8'));

/** Hugging Face as recorded: a repository without a recording is refused with 401, and a config.json that was not recorded is withheld. */
const hf = {
  async model(repo) {
    const rel = `hf/${repo.replace('/', '__')}.model.json`;
    if (!existsSync(join(FIXTURES, rel))) throw new HfError(401);
    return parseHfModel(fixture(rel));
  },
  async config(repo) {
    const rel = `hf/${repo.replace('/', '__')}.config.json`;
    return existsSync(join(FIXTURES, rel)) ? fixture(rel) : null;
  },
};
const round6 = (n) => Math.round(n * 1e6) / 1e6;

function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/** A made-up placement score of a type in a region at a time: a level by region and type that moves by one every six hours. */
function madeUpScore(region, type, at) {
  const base = 2 + (hash(`${region}|${type}`) % 8);
  const drift = (hash(`${region}|${type}|${Math.floor(at / (6 * HOUR))}`) % 3) - 1;
  return Math.min(10, Math.max(1, base + drift));
}

function awsError(name, message, status) {
  return Object.assign(new Error(message), { name, ...(status ? { $metadata: { httpStatusCode: status } } : {}) });
}

/** 'use1' for us-east-1: the start of the zone IDs of a region. */
function zoneIdPrefix(region) {
  const [geo, direction = '', number = ''] = region.split('-');
  const short = direction.replace('north', 'n').replace('south', 's').replace('east', 'e').replace('west', 'w').replace('central', 'c');
  return `${geo}${short}${number}`;
}

function commonPrefix(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/**
 * What the fake EC2 answers for each region of the app. A recorded region answers with its
 * recording; any other region with the recording of the region whose name is nearest to its own.
 */
function loadRegions(now) {
  const recorded = readdirSync(join(FIXTURES, 'ec2'))
    .map((name) => /^instance-types\.(.+)\.json$/.exec(name)?.[1])
    .filter((region) => region !== undefined)
    .sort();
  if (recorded.length === 0) throw new Error('fixtures/ec2 holds no recording; run scripts/record-fixtures.sh');
  const pricedRegion = recorded[0];

  const out = {};
  let copies = 0;
  for (const { code } of REGIONS) {
    const source = recorded.includes(code) ? code : [...recorded].sort((a, b) => commonPrefix(b, code) - commonPrefix(a, code) || (a < b ? -1 : 1))[0];
    const scale = source === code ? 1 : 1 + 0.04 * ++copies;
    const zoneId = (id) => (source === code ? id : `${zoneIdPrefix(code)}${id.slice(id.indexOf('-'))}`);
    const zoneName = (name) => (source === code ? name : `${code}${name.slice(source.length)}`);

    const types = fixture(`ec2/instance-types.${source}.json`).InstanceTypes.map(toInstanceSpec);
    const zones = fixture(`ec2/zones.${source}.json`).AvailabilityZones.map((z) => ({ azId: zoneId(z.ZoneId), az: zoneName(z.ZoneName) }));
    const offerings = fixture(`ec2/offerings.${source}.json`).InstanceTypeOfferings.map((o) => ({ type: o.InstanceType, azId: zoneId(o.Location) }));

    const raw = fixture(`ec2/spot-price-history.${source}.json`).SpotPriceHistory.map((r) => ({
      type: r.InstanceType,
      az: zoneName(r.AvailabilityZone),
      ts: Math.floor(Date.parse(r.Timestamp) / 1000),
      price: Number(r.SpotPrice),
    }));
    const oldest = Math.min(...raw.map((r) => r.ts));
    const newest = Math.max(...raw.map((r) => r.ts));
    const period = Math.ceil((newest - oldest + 1) / DAY) * DAY;
    const blocks = Math.ceil((HISTORY_DAYS * DAY) / period) + 1;
    const shift = now - 5 * MINUTE - newest;
    const prices = [];
    for (let k = 0; k < blocks; k++) {
      const level = scale * (1 + (WOBBLE[k % WOBBLE.length] ?? 0));
      for (const r of raw) prices.push({ type: r.type, az: r.az, ts: r.ts + shift - k * period, price: round6(r.price * level) });
    }
    prices.sort((a, b) => a.ts - b.ts || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0) || (a.az < b.az ? -1 : 1));
    // one type has not changed its price for 100 days: each of its AZs keeps the oldest price it has here
    const flat = new Map();
    for (const r of prices) if (r.type === FLAT_TYPE && !flat.has(r.az)) flat.set(r.az, r.price);
    const flatPrices = [...flat].sort(([a], [b]) => (a < b ? -1 : 1)).map(([az, price]) => ({ type: FLAT_TYPE, az, ts: now - FLAT_SEC, price }));
    prices.splice(0, prices.length, ...flatPrices, ...prices.filter((r) => r.type !== FLAT_TYPE));

    const onDemand = {};
    for (const [type, usd] of Object.entries(ON_DEMAND_APPROX)) onDemand[type] = usd;
    for (const item of fixture('pricing/get-products.json').PriceList) {
      const parsed = parseOnDemandPrice(typeof item === 'string' ? item : JSON.stringify(item));
      if (parsed) onDemand[parsed.type] = parsed.usdPerHour;
    }
    // the pricing fixture is the first recorded region; the others get a higher price level
    const priceLevel = code === pricedRegion ? 1 : 1 + 0.03 * (1 + REGIONS.findIndex((r) => r.code === code));
    for (const type of Object.keys(onDemand)) onDemand[type] = round6(onDemand[type] * priceLevel);

    out[code] = { source, types, zones, offerings, prices, onDemand };
  }
  return out;
}

/** Spot Advisor document for every region of the app, copied from the recorded regions. */
function advisorDocument(regions) {
  const recorded = fixture('advisor/spot-advisor.json');
  const spotAdvisor = {};
  for (const [code, region] of Object.entries(regions)) spotAdvisor[code] = recorded.spot_advisor[region.source] ?? { Linux: {} };
  return { ranges: recorded.ranges, spot_advisor: spotAdvisor };
}

function prepareOutDir(outDir) {
  if (existsSync(outDir)) {
    const made = existsSync(join(outDir, MARKER));
    if (!made && readdirSync(outDir).length > 0) {
      throw new Error(`refusing to replace ${outDir}: it holds files and was not made by scripts/make-dev-data.mjs`);
    }
    rmSync(outDir, { recursive: true, force: true });
  }
  mkdirSync(outDir, { recursive: true });
}

/**
 * Writes the data under outDir as it would be at `now` (epoch seconds). A folder made by an
 * earlier run is replaced; any other folder with files in it is refused.
 */
export async function makeDevData({ outDir = DEFAULT_OUT, now = Math.floor(Date.now() / 1000) } = {}) {
  if (!Number.isInteger(now) || now <= 0) throw new Error('now must be a time in epoch seconds');
  prepareOutDir(outDir);

  const regions = loadRegions(now);
  const codes = REGIONS.map((r) => r.code);
  /** the regions that get a problem, by their place in the list of the app */
  const pricesFailRegion = codes[1 % codes.length];
  const catalogErrRegion = codes[2 % codes.length];
  const clock = { now };
  const pricesFailFrom = now - 40 * MINUTE;
  const catalogErrUntil = now - 2.5 * DAY;

  const ec2 = {
    async *spotPriceHistory(region, { startTime, endTime, instanceTypes }) {
      if (region === pricesFailRegion && clock.now >= pricesFailFrom) throw awsError('RequestLimitExceeded', 'Request limit exceeded.', 503);
      const start = Math.floor(startTime.getTime() / 1000);
      const end = Math.min(endTime ? Math.floor(endTime.getTime() / 1000) : clock.now, clock.now);
      const wanted = instanceTypes ? new Set(instanceTypes) : null;
      // like the EC2 API: the changes in the window and, for each series, the price in effect at its start
      const inEffect = new Map();
      const page = [];
      for (const r of regions[region]?.prices ?? []) {
        if (r.ts > end) break;
        if (wanted && !wanted.has(r.type)) continue;
        if (r.ts < start) inEffect.set(`${r.type}|${r.az}`, r);
        else page.push(r);
      }
      yield [...inEffect.values(), ...page];
    },
    async regionScores(names, types) {
      // the request for the general family stays over the account's configuration limit
      if (types.length > 1) {
        throw awsError('MaxConfigLimitExceeded', 'dev data: the limit of placement score configurations is reached', 400);
      }
      // one type is new to the service: it has had an answer for three hours only
      if (types[0] === SCORE_NEW_TYPE && clock.now < now - SCORE_NEW_SEC) return [];
      return names
        // the service can leave a region out of its answer: one type has no score in one region
        .filter((region) => !(region === pricesFailRegion && types[0] === 'p5.48xlarge'))
        .map((region) => ({ region, score: madeUpScore(region, types[0], clock.now) }));
    },
    async instanceTypes(region) {
      if (region === catalogErrRegion && clock.now < catalogErrUntil) throw awsError('TimeoutError', 'The operation was aborted due to timeout');
      return regions[region]?.types ?? [];
    },
    async offerings(region) {
      return regions[region]?.offerings ?? [];
    },
    async zones(region) {
      return regions[region]?.zones ?? [];
    },
  };

  const table = new MemoryTableStore();
  const advisor = advisorDocument(regions);
  const deps = {
    ec2,
    pricing: { onDemandLinux: async (region) => ({ ...(regions[region]?.onDemand ?? {}) }) },
    hf,
    objects: new FileObjectStore(outDir),
    table,
    fetchJson: async () => advisor,
    now: () => clock.now,
    log: () => {},
    regions: codes,
  };
  const at = async (time, run) => {
    clock.now = time;
    await run();
  };

  // An EC2 timeout in one region three days ago, then a catalog that has been fine since.
  await at(now - 3 * DAY, () => runCatalog(deps));
  await at(now - 2 * DAY, () => runCatalog(deps));

  // Placement scores every 30 minutes, one new request a run: the GPU types first, then the
  // general family, whose request hits the limit and is tried again a day later.
  const scoreOpts = { ...DEFAULT_SCORE_OPTS, newPerRun: 1, spacingMs: 0 };
  const lastSlot = Math.floor((now - 2 * MINUTE) / SCORE_SLOT_SEC) * SCORE_SLOT_SEC;
  // The model catalog is there before the first score run: the scores read it to put the GPU types that can serve a model first.
  const runDevModels = () => runOnce(deps, 'models', () => runModels(deps, { config: DEV_MODELS, spacingMs: 0 }));
  await at(lastSlot - (SCORE_HOURS + 1) * HOUR, runDevModels);
  // Two GPU types have a score history from before these runs, written as the scores job writes
  // it: a point when the score changes and at the first run of a day.
  const firstScoreRun = lastSlot - SCORE_HOURS * HOUR + 20;
  for (const [type, back] of SCORE_HISTORY) {
    for (const region of codes) {
      let prev = null;
      for (let at = lastSlot - back + 20; at < firstScoreRun; at += SCORE_SLOT_SEC) {
        const score = madeUpScore(region, type, at);
        if (prev && prev.score === score && dayKey(prev.at) === dayKey(at)) continue;
        await table.appendPoints(scoreSeriesPk(region, `t:${type}`, REGION_SCORE_KEY), dayKey(at), [[at, score]]);
        prev = { at, score };
      }
    }
  }
  let scoreRuns = 0;
  for (let slot = lastSlot - SCORE_HOURS * HOUR; slot <= lastSlot; slot += SCORE_SLOT_SEC) {
    await at(slot + 20, () => runOnce(deps, 'scores', () => runScores(deps, scoreOpts)));
    scoreRuns++;
  }

  // Spot Advisor last ran 20 hours ago: late for a job that runs every six hours.
  await at(now - 20 * HOUR, () => runOnce(deps, 'advisor', () => runAdvisor(deps)));

  // The model catalog was last collected three hours ago.
  await at(now - 3 * HOUR, runDevModels);

  await at(now - 50 * MINUTE, () => runCatalog(deps));
  await at(now - 45 * MINUTE, () => runPerRegion(deps, 'backfill', (region) => runBackfill(deps, region, { days: HISTORY_DAYS })));
  // Prices every ten minutes; one region is throttled from the second run on.
  for (let minutes = 41; minutes >= 1; minutes -= 10) {
    await at(now - minutes * MINUTE, () => runPerRegion(deps, 'prices', (region) => runPrices(deps, region)));
  }

  // The forecast of this hour, as the forecast job makes it: a model that repeats the last value
  // and an explanation put together without a model, so nothing is called.
  const { engine, explainer, explainPerDay } = localDeps(outDir);
  await at(now, () => runOnce(deps, 'forecast', () => runForecast({ ...deps, engine, explainer, explainPerDay }, { config: DEV_FORECAST })));

  // The chat was used today: three questions that took five model calls.
  await table.addToItem(PK_CHAT_USAGE, chatUsageSk(dayKey(now)), 'questions', 3);
  await table.addToItem(PK_CHAT_USAGE, chatUsageSk(dayKey(now)), 'calls', 5);

  clock.now = now;
  table.save(join(outDir, 'table.json'));
  writeFileSync(join(outDir, MARKER), `${JSON.stringify({ madeBy: 'scripts/make-dev-data.mjs', now })}\n`);
  return { outDir, now, regions: codes.length, types: Object.values(regions)[0]?.types.length ?? 0, scoreRuns };
}

function argValue(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const out = argValue(args, '--out');
  const nowArg = argValue(args, '--now');
  makeDevData({ outDir: out ? resolve(out) : DEFAULT_OUT, now: nowArg === undefined ? undefined : Number(nowArg) }).then(
    (summary) => console.log(JSON.stringify(summary)),
    (err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
