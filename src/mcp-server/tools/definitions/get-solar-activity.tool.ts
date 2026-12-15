/**
 * @fileoverview Tool: noaa_spaceweather_get_solar_activity — solar flares, regions, radiation storms.
 * @module mcp-server/tools/definitions/get-solar-activity
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getSpaceWeatherService } from '@/services/space-weather/space-weather-service.js';
import type {
  ElectronFeedSpan,
  ElectronFlux,
  FeedFailureReason,
  FlareSourceRegion,
} from '@/services/space-weather/types.js';

/**
 * The A-class decade — the lowest SWPC names, and the fallback for a reading that
 * reaches no floor at all. `flareClass` keeps calling such a reading "A",
 * the weakest letter it has and the value that field has always carried;
 * `flareClassFull` reports no class for it, because the scheme
 * has none below A1.0.
 */
const A_DECADE = ['A', 1e-8] as const;

/** GOES flare-class decade floors in W/m², highest first. X is unbounded above. */
const FLARE_DECADES: readonly (readonly [letter: string, floor: number])[] = [
  ['X', 1e-4],
  ['M', 1e-5],
  ['C', 1e-6],
  ['B', 1e-7],
  A_DECADE,
];

/**
 * Truncate the shortest round-tripping decimal. Binary division would turn
 * 4.9e-5 / 1e-5 into 4.8999999999999995, while rounding the quotient first
 * could promote the last representable C-class reading to C10.0.
 */
function truncateScientific(value: number, precision: number): string {
  const decimal = Math.abs(value).toExponential();
  const e = decimal.indexOf('e');
  const digits = decimal.slice(0, e).replace('.', '').padEnd(precision, '0');
  return `${value < 0 ? '-' : ''}${digits[0]}.${digits.slice(1, precision)}${decimal.slice(e)}`;
}

/** One decimal place for nonnegative flux or SWPC class magnitude, scaled by a power of ten. */
function truncateTenths(value: number, shift = 0): string {
  const decimal = value.toExponential();
  const e = decimal.indexOf('e');
  const point = Number(decimal.slice(e + 1)) + shift + 1;
  if (point < 0) return '0.0';
  const digits = decimal
    .slice(0, e)
    .replace('.', '')
    .padEnd(point + 1, '0');
  return `${point === 0 ? '0' : digits.slice(0, point)}.${digits[point]}`;
}

/** SWPC truncates the magnitude to tenths of the class floor, including X10 and above. */
function classifyFlare(fluxWm2: number) {
  const [flareClass, floor] = FLARE_DECADES.find(([, min]) => fluxWm2 >= min) ?? A_DECADE;
  return {
    flareClass,
    flareClassFull:
      fluxWm2 >= floor ? `${flareClass}${truncateTenths(fluxWm2, -Math.log10(floor))}` : null,
  };
}

/**
 * NOAA R-scale (radio blackout) levels as flux floors in W/m², highest first. The
 * NOAA scales page states the levels by physical measure — R1 at M1, R2 at M5, R3 at
 * X1, R4 at X10, R5 at X20 — so the level comes from the flux already in hand rather
 * than from parsing a class string. Below M1 there is no blackout level.
 */
const R_SCALE_FLOORS: readonly (readonly [level: number, floor: number])[] = [
  [5, 2e-3],
  [4, 1e-3],
  [3, 1e-4],
  [2, 5e-5],
  [1, 1e-5],
];

/** NOAA R-scale level (0–5) implied by a peak X-ray flux. */
function fluxToRScale(fluxWm2: number): number {
  return R_SCALE_FLOORS.find(([, floor]) => fluxWm2 >= floor)?.[0] ?? 0;
}

/**
 * The peak segment of a flare event's rendered line. SWPC nulls the peak fields
 * together on a completed flare it recorded no peak for; each is still read on its own
 * so a partial record never renders a literal "null" or an "R" with no level.
 */
function describePeak(f: {
  maxClass: string | null;
  maxTime: string | null;
  peakFluxWm2: number | null;
  rScale: number | null;
}): string {
  if (f.maxClass === null && f.maxTime === null && f.peakFluxWm2 === null) {
    return '**No recorded peak**';
  }
  const flux = f.peakFluxWm2 === null ? '' : ` at ${f.peakFluxWm2} W/m² — **R${f.rScale}**`;
  return `**${escapeMarkdownInline(f.maxClass ?? 'Unrecorded class')}** peaked ${escapeMarkdownInline(f.maxTime ?? 'at an unrecorded time')}${flux}`;
}

/** The two fields a flare row gains from its edited-events attribution. */
function sourceRegionFields(source: FlareSourceRegion) {
  return {
    sourceRegion: source.status === 'assigned' ? source.region : null,
    sourceRegionStatus: source.status,
  };
}

/**
 * The segment closing a flare event's rendered line: the region as the region headings
 * write it (`AR4584`), or what SWPC's edited record says instead. Empty when the row
 * carries no attribution — not requested, or the edited-events feed was unavailable.
 */
function describeSourceRegion(f: {
  sourceRegion?: number | null | undefined;
  sourceRegionStatus?: FlareSourceRegion['status'] | undefined;
}): string {
  switch (f.sourceRegionStatus) {
    case undefined:
      return '';
    case 'assigned':
      return ` | Region: AR${f.sourceRegion}`;
    case 'unassigned':
      return ' | Region: none credited yet';
    case 'not_yet_edited':
      return ' | Region: not yet edited';
  }
}

/**
 * Notice text for an edited-events feed that could not attribute this call's flares, by
 * the declared reason — the same retry split as the tool's `feed_unavailable` /
 * `feed_moved` contract entries.
 */
const SOURCE_REGION_UNAVAILABLE: Record<FeedFailureReason, string> = {
  feed_unavailable:
    "Source-region attribution is unavailable: SWPC's edited-events feed failed or timed out, so flare events carry no sourceRegion or sourceRegionStatus. Retry in 30–60 seconds.",
  feed_moved:
    "Source-region attribution is unavailable: SWPC's edited-events feed no longer answers at its path or in its documented shape, so flare events carry no sourceRegion or sourceRegionStatus. Retrying will not help.",
};

/** Classify proton flux to NOAA S-scale. */
function classifySScale(fluxPfu: number): number {
  if (fluxPfu >= 100000) return 5;
  if (fluxPfu >= 10000) return 4;
  if (fluxPfu >= 1000) return 3;
  if (fluxPfu >= 100) return 2;
  if (fluxPfu >= 10) return 1;
  return 0;
}

/** SWPC ALTEF3 alert threshold for GOES ≥2 MeV integral electron flux, in pfu. */
const ELECTRON_ALERT_THRESHOLD_PFU = 1000;

/** Cadence of SWPC's GOES integral electron feed, in minutes per reading. */
const ELECTRON_CADENCE_MINUTES = 5;

/** Pick the smallest GOES electron feed span that covers `electronHours` in one fetch. */
function electronSpanForHours(electronHours: number | undefined): ElectronFeedSpan {
  if (electronHours === undefined || electronHours <= 24) return '1-day';
  if (electronHours <= 72) return '3-day';
  return '7-day';
}

/**
 * Summarize GOES ≥2 MeV electron readings inside `[cutoffMs, ∞)`.
 *
 * The service orders readings oldest first. Count each UTC slot once, even if
 * several readings qualify. Every raw value still competes for the peak.
 */
function summarizeElectronWindow(readings: readonly ElectronFlux[], cutoffMs: number) {
  let peak: ElectronFlux | null = null;
  let firstReading: string | null = null;
  let lastReading: string | null = null;
  let lastSlot: number | undefined;
  let lastAboveSlot: number | undefined;
  let observedMinutes = 0;
  let gapMinutes = 0;
  let aboveCount = 0;
  let firstAbove1000: string | null = null;
  let lastAbove1000: string | null = null;

  for (const r of readings) {
    const timeMs = Date.parse(r.timeTag);
    if (!(timeMs >= cutoffMs)) continue;
    const slot = Math.floor(timeMs / (ELECTRON_CADENCE_MINUTES * 60_000));
    if (slot !== lastSlot) {
      if (lastSlot !== undefined) gapMinutes += (slot - lastSlot - 1) * ELECTRON_CADENCE_MINUTES;
      observedMinutes += ELECTRON_CADENCE_MINUTES;
      lastSlot = slot;
    }
    firstReading ??= r.timeTag;
    lastReading = r.timeTag;
    if (peak === null || r.fluxPfu > peak.fluxPfu) peak = r;
    if (r.fluxPfu >= ELECTRON_ALERT_THRESHOLD_PFU) {
      if (slot !== lastAboveSlot) aboveCount += 1;
      lastAboveSlot = slot;
      if (firstAbove1000 === null) firstAbove1000 = r.timeTag;
      lastAbove1000 = r.timeTag;
    }
  }

  return {
    firstReading,
    lastReading,
    observedMinutes,
    gapMinutes,
    maxPfu: peak === null ? null : Number(truncateTenths(peak.fluxPfu)),
    maxTime: peak === null ? null : peak.timeTag,
    minutesAbove1000: aboveCount * ELECTRON_CADENCE_MINUTES,
    firstAbove1000,
    lastAbove1000,
  };
}

/** S-scale descriptor by level, 0–5. */
const S_SCALE_DESCRIPTORS = [
  'No radiation storm',
  'S1 minor radiation storm',
  'S2 moderate radiation storm',
  'S3 strong radiation storm',
  'S4 severe radiation storm',
  'S5 extreme radiation storm',
];

/** A forecast probability for display: "55%", a published 0 as "0%", a missing one as "unavailable". */
function formatChance(percent: number | null): string {
  return percent === null ? 'unavailable' : `${percent}%`;
}

const XraySchema = z
  .object({
    timeTag: z.string().describe('ISO 8601 measurement time.'),
    fluxWm2: z.string().describe('0.1–0.8 nm flux truncated to 2 digits, e.g. "1.4e-6 W/m²".'),
    fluxWm2Value: z.number().describe('Raw flux in W/m².'),
    flareClass: z.string().describe('Flare class (A/B/C/M/X).'),
    flareClassFull: z
      .string()
      .nullable()
      .describe('Class and magnitude, e.g. "B2.5". Null below A1 (1e-8 W/m²), including ≤0.'),
    satellite: z.number().describe('GOES satellite number.'),
  })
  .describe('One GOES X-ray reading.');

const FlareSchema = z
  .object({
    beginTime: z.string().describe('ISO 8601 UTC onset time.'),
    maxTime: z.string().nullable().describe('ISO 8601 UTC peak, null if unrecorded.'),
    endTime: z.string().nullable().describe('ISO 8601 UTC decay time; null while in progress.'),
    beginClass: z.string().describe('Class at onset, e.g. "B4.2".'),
    maxClass: z.string().nullable().describe('SWPC peak class (e.g. M5.2), null if unrecorded.'),
    endClass: z.string().nullable().describe('Class at decay; null while in progress.'),
    peakFluxWm2: z.number().nullable().describe('Peak 0.1–0.8 nm flux (W/m²), null if unrecorded.'),
    rScale: z
      .number()
      .nullable()
      .describe('Peak flux R level (0–5), 0 below R1, null without peak.'),
    satellite: z.number().describe('GOES satellite number.'),
    sourceRegion: z
      .number()
      .nullable()
      .optional()
      .describe(
        'SWPC credit (activeRegions[].region), null unless sourceRegionStatus is "assigned".',
      ),
    sourceRegionStatus: z
      .enum(['assigned', 'unassigned', 'not_yet_edited'])
      .optional()
      .describe(
        'With include_source_region only. "unassigned" means edited without credit (SWPC may add it later, especially for recent flares). "not_yet_edited" means no record yet (hours of lag).',
      ),
  })
  .describe('One GOES X-ray flare event.');

const F107Schema = z
  .object({
    observedTime: z.string().describe('ISO 8601 UTC observation time; can be ~24 h old.'),
    fluxSfu: z.number().describe('10.7 cm (2800 MHz) solar radio flux, in sfu.'),
    ninetyDayMeanSfu: z.number().nullable().describe('90-day mean flux (sfu), null if absent.'),
    reportingSchedule: z.string().describe('Penticton report: "Morning", "Noon", or "Afternoon".'),
  })
  .describe('Daily F10.7 reading.');

const SolarRegionSchema = z
  .object({
    region: z.number().describe('NOAA active region number.'),
    location: z.string().describe('Heliographic location, e.g. "N17E47".'),
    latitude: z.string().describe('Heliographic latitude, e.g. "N17".'),
    spotClass: z.string().describe('Sunspot class (e.g. Dsi), empty if spotless (plage).'),
    numberSpots: z.number().describe('Sunspots, 0 if spotless.'),
    magClass: z.string().describe('Magnetic class (e.g. B), empty if spotless.'),
    areaMillionths: z
      .number()
      .nullable()
      .describe('Sunspot area (millionths of hemisphere), null if spotless.'),
    firstObserved: z.string().describe('First SWPC record (ISO 8601 UTC).'),
    cFlareCount: z.number().describe('SWPC C-class flares here on observedDate.'),
    mFlareCount: z.number().describe('SWPC M-class flares here on observedDate.'),
    xFlareCount: z.number().describe('SWPC X-class flares here on observedDate.'),
    cFlareProbability: z
      .number()
      .nullable()
      .describe('Next UTC day C-class flare chance (%), null if absent.'),
    mFlareProbability: z
      .number()
      .nullable()
      .describe('Next UTC day M-class flare chance (%), null if absent.'),
    xFlareProbability: z
      .number()
      .nullable()
      .describe('Next UTC day X-class flare chance (%), null if absent.'),
    protonProbability: z
      .number()
      .nullable()
      .describe('Next UTC day proton event chance (%), null if absent.'),
    observedDate: z
      .string()
      .describe('UTC date of flare counts. Probabilities cover the following day.'),
  })
  .describe('One active solar region.');

const ProbsSchema = z
  .object({
    date: z.string().describe('Forecast date.'),
    cClass1Day: z.number().nullable().describe('Deprecated alias of cClassProbability.'),
    cClassProbability: z
      .number()
      .nullable()
      .describe('Daily C-class flare chance (%), null if absent.'),
    mClass1Day: z.number().nullable().describe('Deprecated alias of mClassProbability.'),
    mClassProbability: z
      .number()
      .nullable()
      .describe('Daily M-class flare chance (%), null if absent.'),
    xClass1Day: z.number().nullable().describe('Deprecated alias of xClassProbability.'),
    xClassProbability: z
      .number()
      .nullable()
      .describe('Daily X-class flare chance (%), null if absent.'),
    protons1Day: z.number().nullable().describe('Deprecated alias of protonEventProbability.'),
    protonEventProbability: z
      .number()
      .nullable()
      .describe('Daily ≥10 MeV proton event chance (%), null if absent.'),
  })
  .describe('Flare probabilities for one day.');

const ProtonSchema = z
  .object({
    timeTag: z.string().describe('ISO 8601 measurement time.'),
    fluxPfu: z
      .number()
      .describe('≥10 MeV integral proton flux (pfu), truncated to 3 significant digits.'),
    sScale: z.number().describe('S level (0–5) for this flux.'),
    energy: z.string().describe('Energy channel, e.g. ">=10 MeV".'),
  })
  .describe('One GOES proton flux reading.');

const ElectronSchema = z
  .object({
    timeTag: z.string().describe('ISO 8601 UTC time.'),
    fluxPfu: z.number().describe('≥2 MeV flux (pfu), truncated to tenths.'),
    energy: z.string().describe('Energy channel, e.g. ">=2 MeV".'),
    satellite: z.number().describe('GOES satellite number.'),
    alertThresholdPfu: z.number().describe('SWPC ALTEF3 threshold in pfu (1000).'),
  })
  .describe('One GOES electron reading.');

const ElectronWindowSchema = z
  .object({
    firstReading: z.string().nullable().describe('First UTC reading, null if none.'),
    lastReading: z.string().nullable().describe('Last UTC reading, null if none.'),
    observedMinutes: z.number().describe('Minutes observed (5 per distinct slot).'),
    gapMinutes: z.number().describe('Minutes missing between first and last readings.'),
    maxPfu: z.number().nullable().describe('Peak pfu truncated to tenths, null if none.'),
    maxTime: z.string().nullable().describe('ISO 8601 UTC peak time; null if no readings.'),
    minutesAbove1000: z.number().describe('Minutes ≥1000 pfu (raw, 5 per slot).'),
    firstAbove1000: z
      .string()
      .nullable()
      .describe('First ISO 8601 UTC time ≥1000 pfu; null if none.'),
    lastAbove1000: z
      .string()
      .nullable()
      .describe('Last ISO 8601 UTC time ≥1000 pfu; null if none.'),
  })
  .describe('Electron summary over electron_hours.');

export const getSolarActivity = tool('noaa_spaceweather_get_solar_activity', {
  title: 'Get Solar Activity',
  description: `Track HF radio blackouts (X-ray, R-scale), radiation storms (protons, S-scale) and satellite deep-dielectric charging (≥2 MeV electrons). Returns discrete flares from the past week with peak class and R level, recent GOES X-ray flux with class (A/B/C/M/X) and magnitude, daily F10.7 cm radio flux, 3-day C/M/X and proton probabilities, and SWPC's 24-hour polar cap absorption forecast (PCAF, exact issue time unknown). Active regions include per-region probabilities and SWPC's C/M/X flare counts for that UTC day. Set include_source_region to tag individual flares, including B-class, with the region SWPC's edited events credit. GOES integral flux includes ≥10 MeV protons with NOAA S level and ≥2 MeV electrons against the 1,000 pfu ALTEF3 charging threshold. Pass electron_hours for peak and duration at or above that threshold.`,
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  input: z.object({
    include_regions: z
      .boolean()
      .default(true)
      .describe(
        'Include active solar region details (default true). Set false to skip region data and reduce response size.',
      ),
    flare_hours: z
      .number()
      .int()
      .min(1)
      .max(168)
      .default(24)
      .describe(
        `How far back to report discrete flare events, in hours before now, filtered on each flare’s onset time (1–168, default 24). The feed keeps a rolling 7 days, so 168 returns everything it carries. When the window comes back empty, the response names the newest flare the feed holds.`,
      ),
    include_source_region: z
      .boolean()
      .default(false)
      .describe(
        `Tag each flare event with the NOAA region SWPC's edited events credit it to (default false). Adds one ~550 KB feed read; when that feed fails, the tags are omitted and a notice says why.`,
      ),
    electron_hours: z
      .number()
      .int()
      .min(1)
      .max(168)
      .optional()
      .describe(
        'Lookback hours (1–168) for electronWindow (peak ≥2 MeV flux, minutes ≥1000 pfu, coverage and internal gaps). Omit for latestElectron alone from the 1-day feed.',
      ),
  }),
  output: z.object({
    latestXray: XraySchema.nullable().describe('Newest X-ray reading with a flux; null when none.'),
    recentXray: z.array(XraySchema).describe('X-ray readings from the past hour, oldest first.'),
    recentFlares: z
      .array(FlareSchema)
      .describe('Onsets within flare_hours, oldest first, empty if none.'),
    f107: F107Schema.nullable().describe('SWPC daily F10.7 (latest Noon report), null if absent.'),
    probabilities: z
      .array(ProbsSchema)
      .describe('3 days after the latest archive date before today UTC, empty if none.'),
    polarCapAbsorption: z
      .string()
      .nullable()
      .describe(
        'Same row’s 24-hour polar cap absorption forecast (PCAF), issue time unknown. Null if absent.',
      ),
    latestProton: ProtonSchema.nullable().describe(
      'Latest measured ≥10 MeV proton flux, null if none.',
    ),
    latestElectron: ElectronSchema.nullable().describe(
      'Latest ≥2 MeV electron reading, null if none.',
    ),
    electronWindow: ElectronWindowSchema.optional().describe(
      '≥2 MeV window summary; omitted without electron_hours.',
    ),
    sScale: z
      .number()
      .nullable()
      .describe('Current S level (0–5) from latestProton; null without it.'),
    sScaleText: z
      .string()
      .nullable()
      .describe('S level descriptor, e.g. "S2 moderate radiation storm"; null with sScale.'),
    activeRegions: z
      .array(SolarRegionSchema)
      .describe('Active regions; empty when include_regions=false or none are active.'),
    fetchedAt: z.string().describe('ISO 8601 fetch time.'),
  }),

  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Set when no flare began in the flare_hours window (names the newest flare in the feed, or says it has none), or when source regions were requested but unavailable.',
      ),
  },

  enrichmentTrailer: {
    notice: { render: (value: string) => `> ${escapeMarkdownInline(value)}` },
  },

  errors: [
    {
      reason: 'feed_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'SWPC feed returns a 5xx other than 501 or a 429, times out, or answers with a body that is not parseable JSON. Retried for up to 45 seconds in total before failing.',
      retryable: true,
      thrownBy: 'service',
      recovery: 'Retry in 30–60 seconds; SWPC feeds occasionally lag during high-activity events.',
    },
    {
      reason: 'feed_moved',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Permanent SWPC 4xx (e.g. 404, 410, 401, 403), 501, redirect the client cannot follow, or malformed required JSON product (wrong shape or no usable rows in a nonempty array). This includes a non-array GOES electron product. Fails in one attempt.',
      retryable: false,
      thrownBy: 'service',
      recovery:
        'Retrying will not help. Check the feed path and product format against the current SWPC inventory.',
    },
  ],

  async handler(input, ctx) {
    ctx.log.info('Fetching solar activity', {
      include_regions: input.include_regions,
      flare_hours: input.flare_hours,
      include_source_region: input.include_source_region,
      ...(input.electron_hours !== undefined ? { electron_hours: input.electron_hours } : {}),
    });
    const svc = getSpaceWeatherService();
    const electronSpan = electronSpanForHours(input.electron_hours);

    // Every composed feed is required: a Promise.allSettled with per-feed nulls would
    // make a null f107 or latestElectron ambiguous between "feed down" and "no data", so
    // any feed failure fails the call with its declared reason instead. The opt-in
    // edited-events lookup is the exception: it rejects only on caller cancellation and
    // reports any other failure as `unavailable`, which omits the region fields and adds
    // a notice. It runs in this Promise.all so its retry ladder overlaps the required
    // feeds' instead of adding a second 45 s budget after them.
    const [xray, flares, f107, forecast, protons, electrons, regions, sourceRegions] =
      await Promise.all([
        svc.getXrayFlux(ctx),
        svc.getXrayFlares(ctx),
        svc.getF107(ctx),
        svc.getSolarProbabilities(ctx),
        svc.getProtonFlux(ctx),
        svc.getElectronFlux(ctx, electronSpan),
        input.include_regions ? svc.getSolarRegions(ctx) : Promise.resolve(null),
        input.include_source_region ? svc.getFlareSourceRegions(ctx) : Promise.resolve(null),
      ]);

    /** One X-ray reading, with the class letter and the class-with-magnitude. */
    const toXrayReading = (r: { timeTag: string; fluxWm2: number; satellite: number }) => ({
      timeTag: r.timeTag,
      fluxWm2: `${truncateScientific(r.fluxWm2, 2)} W/m²`,
      fluxWm2Value: r.fluxWm2,
      ...classifyFlare(r.fluxWm2),
      satellite: r.satellite,
    });

    // Latest X-ray
    const latestXrayRaw = xray.at(-1);
    const latestXray = latestXrayRaw ? toXrayReading(latestXrayRaw) : null;

    // Recent X-ray — last hour. This window and the flare window below are elapsed
    // time from one clock read: local-calendar hours (setHours) give a 0- or 2-hour
    // window across a DST transition in the server's zone. Compare epochs, not raw
    // ISO strings: X-ray timeTags carry no fractional seconds while toISOString()
    // always emits .mmm, so lexicographic >= disagrees with true chronology at the
    // window boundary (#6).
    const nowMs = Date.now();
    const hourCutoffMs = nowMs - 3_600_000;
    const recentXray = xray
      .filter((r) => new Date(r.timeTag).getTime() >= hourCutoffMs)
      .map(toXrayReading);

    // Flare events whose onset falls in the requested window. Epoch compare for the
    // same reason as the X-ray slice above: the cutoff carries milliseconds and the
    // feed's onset times do not, so a lexicographic compare disagrees with
    // chronology at the boundary.
    const flareCutoffMs = nowMs - input.flare_hours * 3_600_000;
    const recentFlares = flares
      .filter((f) => new Date(f.beginTime).getTime() >= flareCutoffMs)
      .map((f) => ({
        beginTime: f.beginTime,
        maxTime: f.maxTime,
        endTime: f.endTime,
        beginClass: f.beginClass,
        maxClass: f.maxClass,
        endClass: f.endClass,
        peakFluxWm2: f.peakFluxWm2,
        rScale: f.peakFluxWm2 === null ? null : fluxToRScale(f.peakFluxWm2),
        satellite: f.satellite,
        ...(sourceRegions?.status === 'available'
          ? sourceRegionFields(sourceRegions.regionOf(f))
          : {}),
      }));

    const notices: string[] = [];
    if (recentFlares.length === 0) {
      // The service orders the series oldest-first, so the last element is the newest.
      const newest = flares.at(-1);
      const newestText = !newest
        ? null
        : newest.maxClass === null
          ? `began at ${newest.beginTime} as ${newest.beginClass}, with no recorded peak`
          : `is ${newest.maxClass}, which began at ${newest.beginTime}`;
      notices.push(
        newestText
          ? `No flare events began in the requested ${input.flare_hours}-hour window; the newest flare the feed carries ${newestText}.`
          : 'The feed returned no flare events.',
      );
    }
    if (sourceRegions?.status === 'unavailable') {
      notices.push(SOURCE_REGION_UNAVAILABLE[sourceRegions.reason]);
    }
    // One call — the notice field is last-wins, so a second would clobber the first.
    if (notices.length > 0) ctx.enrich.notice(notices.join(' '));

    // Latest proton / S-scale. The service keeps only readings with a finite flux, so
    // the last one is the newest measurement. Without one there is no S level to
    // report: S0 is a measured "no radiation storm", not the absence of a reading.
    const latestProtonRaw = protons.at(-1);
    const latestProton = latestProtonRaw
      ? {
          timeTag: latestProtonRaw.timeTag,
          fluxPfu: Number(truncateScientific(latestProtonRaw.fluxPfu, 3)),
          sScale: classifySScale(latestProtonRaw.fluxPfu),
          energy: latestProtonRaw.energy,
        }
      : null;
    const sScale = latestProton?.sScale ?? null;
    const sScaleText = sScale === null ? null : (S_SCALE_DESCRIPTORS[sScale] ?? 'Unknown');

    // Latest ≥2 MeV electron reading and optional window summary from the single
    // electron fetch above. The service returns oldest-first finite non-negative records,
    // so the last element is the newest valid measurement.
    const latestElectronRaw = electrons.at(-1);
    const latestElectron = latestElectronRaw
      ? {
          timeTag: latestElectronRaw.timeTag,
          fluxPfu: Number(truncateTenths(latestElectronRaw.fluxPfu)),
          energy: latestElectronRaw.energy,
          satellite: latestElectronRaw.satellite,
          alertThresholdPfu: ELECTRON_ALERT_THRESHOLD_PFU,
        }
      : null;
    const electronWindow =
      input.electron_hours !== undefined
        ? summarizeElectronWindow(electrons, nowMs - input.electron_hours * 3_600_000)
        : undefined;

    return {
      latestXray,
      recentXray,
      recentFlares,
      f107: f107
        ? {
            observedTime: f107.observedTime,
            fluxSfu: f107.fluxSfu,
            ninetyDayMeanSfu: f107.ninetyDayMeanSfu,
            reportingSchedule: f107.reportingSchedule,
          }
        : null,
      probabilities: forecast.probabilities,
      polarCapAbsorption: forecast.polarCapAbsorption,
      latestProton,
      latestElectron,
      ...(electronWindow !== undefined ? { electronWindow } : {}),
      sScale,
      sScaleText,
      activeRegions: (regions ?? []).map((r) => ({
        region: r.region,
        location: r.location,
        latitude: r.latitude,
        spotClass: r.spotClass,
        numberSpots: r.numberSpots,
        magClass: r.magClass,
        areaMillionths: r.areaMillionths,
        firstObserved: r.firstObserved,
        cFlareCount: r.cFlareCount,
        mFlareCount: r.mFlareCount,
        xFlareCount: r.xFlareCount,
        cFlareProbability: r.cFlareProbability,
        mFlareProbability: r.mFlareProbability,
        xFlareProbability: r.xFlareProbability,
        protonProbability: r.protonProbability,
        observedDate: r.observedDate,
      })),
      fetchedAt: new Date().toISOString(),
    };
  },

  format: (result) => {
    const lines: string[] = [];
    lines.push(`## Solar Activity — ${result.fetchedAt}`);
    lines.push(
      result.sScale === null || result.sScaleText === null
        ? '**Radiation Storm:** Unavailable (no ≥10 MeV proton reading)'
        : `**Radiation Storm:** ${result.sScaleText} (S-scale ${result.sScale})`,
    );

    if (result.latestXray) {
      const x = result.latestXray;
      lines.push('');
      lines.push('### Latest X-ray Flux');
      lines.push(
        `**Time:** ${escapeMarkdownInline(x.timeTag)} | **Class:** ${x.flareClass} (${x.flareClassFull ?? 'no magnitude — flux below the A1 floor'}) | **Flux:** ${x.fluxWm2} (raw ${x.fluxWm2Value}) | **Satellite:** GOES-${x.satellite}`,
      );
    }
    if (result.recentXray.length > 0) {
      lines.push('');
      lines.push('### X-ray (Past Hour)');
      for (const r of result.recentXray) {
        lines.push(
          `- ${escapeMarkdownInline(r.timeTag)}: ${r.flareClass} class ${r.flareClassFull ?? '(no magnitude)'} — ${r.fluxWm2} (raw ${r.fluxWm2Value}) | GOES-${r.satellite}`,
        );
      }
    }
    if (result.recentFlares.length > 0) {
      lines.push('');
      lines.push('### Flare Events');
      for (const f of result.recentFlares) {
        lines.push(
          `- ${describePeak(f)} | began ${escapeMarkdownInline(f.beginTime)} as ${escapeMarkdownInline(f.beginClass)} | decayed ${escapeMarkdownInline(f.endTime ?? 'in progress')} to ${escapeMarkdownInline(f.endClass ?? 'in progress')} | GOES-${f.satellite}${describeSourceRegion(f)}`,
        );
      }
    }
    if (result.f107) {
      const f = result.f107;
      lines.push('');
      lines.push('### F10.7 cm Solar Radio Flux');
      lines.push(
        `**Observed:** ${escapeMarkdownInline(f.observedTime)} (${escapeMarkdownInline(f.reportingSchedule)} report) | **Flux:** ${f.fluxSfu} sfu` +
          (f.ninetyDayMeanSfu != null ? ` | **90-day mean:** ${f.ninetyDayMeanSfu} sfu` : ''),
      );
    }
    if (result.latestProton) {
      const p = result.latestProton;
      lines.push('');
      lines.push('### Proton Flux (≥10 MeV)');
      lines.push(
        `**Time:** ${escapeMarkdownInline(p.timeTag)} | **Flux:** ${p.fluxPfu} pfu | **S${p.sScale}** | **Channel:** ${escapeMarkdownInline(p.energy)}`,
      );
    }
    lines.push('');
    lines.push('### Electron Flux (≥2 MeV)');
    if (result.latestElectron) {
      const e = result.latestElectron;
      lines.push(
        `**Time:** ${escapeMarkdownInline(e.timeTag)} | **Flux:** ${e.fluxPfu} pfu (alert threshold ${e.alertThresholdPfu} pfu) | **Channel:** ${escapeMarkdownInline(e.energy)} | **Satellite:** GOES-${e.satellite}`,
      );
    } else {
      lines.push('Unavailable (no ≥2 MeV electron reading)');
    }
    if (result.electronWindow) {
      const w = result.electronWindow;
      const peak =
        w.maxPfu === null && w.maxTime === null
          ? 'none (no readings in window)'
          : `${w.maxPfu === null ? 'unavailable' : `${w.maxPfu} pfu`} at ${w.maxTime === null ? 'unavailable time' : escapeMarkdownInline(w.maxTime)}`;
      const above =
        w.firstAbove1000 !== null || w.lastAbove1000 !== null
          ? `${w.minutesAbove1000} min (${w.firstAbove1000 === null ? 'unavailable' : escapeMarkdownInline(w.firstAbove1000)} to ${w.lastAbove1000 === null ? 'unavailable' : escapeMarkdownInline(w.lastAbove1000)})`
          : `${w.minutesAbove1000} min (${w.observedMinutes ? 'none ≥1000 pfu' : 'no readings available'})`;
      lines.push(`**Window Peak:** ${peak} | **≥1000 pfu:** ${above}`);
      const bounds =
        w.firstReading === null || w.lastReading === null
          ? 'no readings available'
          : `${escapeMarkdownInline(w.firstReading)} to ${escapeMarkdownInline(w.lastReading)}`;
      lines.push(
        `**Coverage:** ${w.observedMinutes} min observed, ${w.gapMinutes} min missing (${bounds})`,
      );
    }
    lines.push('', '### Flare Probabilities (3-day forecast)');
    if (result.probabilities.length === 0) {
      lines.push('Unavailable (no forecast dated before today UTC)');
    } else {
      for (const p of result.probabilities) {
        lines.push(
          `**${escapeMarkdownInline(p.date)}:** C=${formatChance(p.cClassProbability)} | M=${formatChance(p.mClassProbability)} | X=${formatChance(p.xClassProbability)} | Proton=${formatChance(p.protonEventProbability)}`,
        );
        // The deprecated *1Day fields repeat their date-neutral aliases, so the line
        // above already renders their values. One is rendered on its own only if it
        // ever disagrees with its alias, keeping every distinct value in content[]; a
        // null pair agrees.
        const divergent = (
          [
            ['cClass1Day', p.cClass1Day, p.cClassProbability],
            ['mClass1Day', p.mClass1Day, p.mClassProbability],
            ['xClass1Day', p.xClass1Day, p.xClassProbability],
            ['protons1Day', p.protons1Day, p.protonEventProbability],
          ] as const
        )
          .filter(([, deprecated, alias]) => deprecated !== alias)
          .map(([name, deprecated]) => `${name}=${formatChance(deprecated)}`);
        if (divergent.length > 0) lines.push(`  (deprecated, differs: ${divergent.join(' ')})`);
      }
    }
    lines.push(
      '',
      `**Polar cap absorption (24-hour PCAF):** ${result.polarCapAbsorption === null ? 'Unavailable' : escapeMarkdownInline(result.polarCapAbsorption)}`,
    );
    if (result.activeRegions.length > 0) {
      lines.push('');
      lines.push('### Active Solar Regions');
      for (const r of result.activeRegions) {
        // SWPC nulls every morphology field together on a spotless region.
        const spotless = r.spotClass === '' && r.magClass === '' && r.numberSpots === 0;
        lines.push(
          `**AR${r.region}** — Location: ${escapeMarkdownInline(r.location)} | Latitude: ${escapeMarkdownInline(r.latitude)} | Observed: ${escapeMarkdownInline(r.observedDate)} | First observed: ${escapeMarkdownInline(r.firstObserved)}`,
        );
        const morphology = spotless
          ? 'Class: no spots (plage)'
          : `Class: ${escapeMarkdownInline(r.spotClass)}/${escapeMarkdownInline(r.magClass)} | Spots: ${r.numberSpots}`;
        const area =
          r.areaMillionths === null ? 'none' : `${r.areaMillionths} millionths of the hemisphere`;
        lines.push(`  ${morphology} | Area: ${area}`);
        lines.push(
          `  Flares on ${escapeMarkdownInline(r.observedDate)}: C=${r.cFlareCount} M=${r.mFlareCount} X=${r.xFlareCount}`,
        );
        lines.push(
          `  Flare probability, following day: C=${formatChance(r.cFlareProbability)} M=${formatChance(r.mFlareProbability)} X=${formatChance(r.xFlareProbability)} Proton=${formatChance(r.protonProbability)}`,
        );
      }
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
