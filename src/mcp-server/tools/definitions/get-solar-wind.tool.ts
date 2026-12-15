/**
 * @fileoverview Tool: noaa_spaceweather_get_solar_wind — real-time L1 solar wind data
 * from the spacecraft SWPC currently flags as active in its RTSW feeds.
 * @module mcp-server/tools/definitions/get-solar-wind
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getSpaceWeatherService } from '@/services/space-weather/space-weather-service.js';
import type { SolarWindMag, SolarWindPlasma } from '@/services/space-weather/types.js';

/**
 * Records each series is bounded to at the default `reduced` resolution. Pinned at
 * 200 so a default 3-hour call — roughly 170 records per series at the feed's
 * 1-minute cadence — stays inside the bound and is returned untouched.
 */
const REDUCED_SERIES_MAX = 200;
const MINUTE_MS = 60_000;

/** Check the active spacecraft's one-minute cadence before bucketing can hide or create gaps. */
function windWindow<T extends { timeTag: string }>(
  series: readonly T[],
  label: string,
  hours: number,
  nowMs: number,
) {
  const cutoffMs = nowMs - hours * 3_600_000;
  const records: T[] = [];
  const issues: string[] = [];
  let previousMs = cutoffMs;
  let latest: T | null = null;
  let gapCount = 0;
  let longestMinutes = 0;
  let longestInterval = '';
  for (const record of series) {
    const ms = Date.parse(record.timeTag);
    if (!Number.isFinite(ms) || ms < cutoffMs) continue;
    if (latest === null) {
      if (ms - cutoffMs > 10 * MINUTE_MS) issues.push('start over 10 min late');
    } else {
      const missingMinutes = Math.floor((ms - previousMs) / MINUTE_MS) - 1;
      if (missingMinutes >= 10) {
        gapCount++;
        if (missingMinutes > longestMinutes) {
          longestMinutes = missingMinutes;
          longestInterval = `${latest.timeTag} and ${record.timeTag}`;
        }
      }
    }
    records.push(record);
    latest = record;
    previousMs = ms;
  }
  const start = records[0]?.timeTag ?? null;
  if (latest && nowMs - previousMs > 10 * MINUTE_MS) issues.push('end over 10 min early');
  if (gapCount === 1)
    issues.push(`1 gap of ${longestMinutes} missing minutes between ${longestInterval}`);
  if (gapCount > 1)
    issues.push(
      `${gapCount} gaps of at least 10 missing minutes, longest ${longestMinutes} min between ${longestInterval}`,
    );
  const notice =
    issues.length && latest
      ? `Limited ${label} coverage in the requested ${hours}-hour window: ${start} to ${latest.timeTag} (${issues.join(', ')}).`
      : null;
  return { records, latest, start, notice };
}

/**
 * Bound a series to {@link REDUCED_SERIES_MAX} records by bucketing it by record
 * count and emitting the one record `pick` selects from each bucket — a real
 * upstream measurement, never a synthesized average, so an excursion shorter than
 * a bucket survives instead of being stepped over by a stride. The bucket size is
 * reported in records, not minutes: the feed skips minutes, so one bucket spans a
 * variable stretch of wall-clock time.
 *
 * The newest record rides the tail unbucketed: `series.at(-1)` is what the
 * matching `latest*` field reports, and a caller reading the tail for "current"
 * would otherwise get a stale value. A series already inside the bound is
 * returned as-is with a bucket size of one record.
 */
function reduceSeries<T>(
  records: readonly T[],
  pick: (bucket: readonly T[]) => T,
): { emitted: readonly T[]; bucketRecords: number } {
  if (records.length <= REDUCED_SERIES_MAX) return { emitted: records, bucketRecords: 1 };

  const older = records.slice(0, -1);
  const bucketRecords = Math.ceil(older.length / (REDUCED_SERIES_MAX - 1));
  const emitted: T[] = [];
  for (let i = 0; i < older.length; i += bucketRecords) {
    emitted.push(pick(older.slice(i, i + bucketRecords)));
  }
  emitted.push(...records.slice(-1));
  return { emitted, bucketRecords };
}

/**
 * The bucket's most southward Bz — the storm-relevant extreme. A bucket whose
 * every reading is null keeps its oldest record, so the emitted series stays a
 * sequence of real measurements rather than dropping the interval.
 */
const mostSouthwardBz = (bucket: readonly SolarWindMag[]): SolarWindMag =>
  bucket.reduce((best, record) =>
    record.bzGsm !== null && (best.bzGsm === null || record.bzGsm < best.bzGsm) ? record : best,
  );

/** The bucket's fastest solar wind speed — the plasma counterpart of {@link mostSouthwardBz}. */
const fastestSpeed = (bucket: readonly SolarWindPlasma[]): SolarWindPlasma =>
  bucket.reduce((best, record) =>
    record.speedKmS !== null && (best.speedKmS === null || record.speedKmS > best.speedKmS)
      ? record
      : best,
  );

const PlasmaSchema = z
  .object({
    timeTag: z.string().describe('ISO 8601 measurement time.'),
    source: z.string().describe('Reporting spacecraft, e.g. "SOLAR1".'),
    densityPerCm3: z.number().nullable().describe('Protons/cm³, null if missing.'),
    speedKmS: z.number().nullable().describe('Wind speed (km/s), null if missing.'),
    temperatureK: z.number().nullable().describe('Proton temperature (K), null if missing.'),
  })
  .describe('One L1 plasma record.');

const MagSchema = z
  .object({
    timeTag: z.string().describe('ISO 8601 measurement time.'),
    source: z.string().describe('Reporting spacecraft, e.g. "SOLAR1".'),
    bxGsm: z.number().nullable().describe('GSM Bx (nT), null if missing.'),
    byGsm: z.number().nullable().describe('GSM By (nT), null if missing.'),
    bzGsm: z
      .number()
      .nullable()
      .describe('GSM Bz (nT), null if missing. Negative (southward) drives storms.'),
    bt: z.number().nullable().describe('Total field (nT), null if missing.'),
  })
  .describe('One L1 magnetic field record.');

export const getSolarWind = tool('noaa_spaceweather_get_solar_wind', {
  title: 'Get Solar Wind',
  description: `Real-time solar wind measurements from the active spacecraft at L1: proton speed (km/s), density (n/cm³), temperature (K), and the critical Bz component (southward Bz = negative = storm driver). Returns the recent plasma and magnetic field time series within the requested window, oldest first, each record tagged with the reporting spacecraft and bounded to 200 records per series unless resolution is set to "full" — or omitted entirely under "summary", which keeps the latest readings, Bz status, and window extremes (peak speed, density, and Bt; most southward Bz; minutes of southward Bz) for "what is Bz doing now" questions. Bz < −10 nT for sustained periods is a primary geomagnetic storm trigger — use alongside noaa_spaceweather_get_kp_index to see whether elevated solar wind has translated into a geomagnetic storm.`,
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  input: z.object({
    window_hours: z
      .number()
      .int()
      .min(1)
      .max(168)
      .default(3)
      .describe(
        `Lookback in hours (1–168, default 3). The feed spans ~24 hours at 1-minute cadence. Larger windows use all available history, still capped at 200 records per series by default. For empty windows check feedStalenessHours and latestFeedPlasmaTime/latestFeedMagTime.`,
      ),
    resolution: z
      .enum(['summary', 'reduced', 'full'])
      .default('reduced')
      .describe(
        `"summary" leaves both arrays empty (~2 KB). "reduced" (default) keeps series of ≤200 records intact, including a typical 3-hour window. Longer series return ≤200 real records: fastest speed (plasma) or most southward Bz (mag) per record-count bucket, plus the newest record last. "full" returns all records (~1,400 per series over 24 hours, ~540 KB). All modes use the full window for coverage, latestPlasma, latestMag, bzStatus, bzMinInWindow, maxima and Bz minute counts.`,
      ),
  }),
  output: z.object({
    plasma: z
      .array(PlasmaSchema)
      .describe(
        'Plasma, oldest first. Reduced: ≤200 records (bucket speed peaks plus newest last). Empty in summary.',
      ),
    mag: z
      .array(MagSchema)
      .describe(
        'Mag, oldest first. Reduced: ≤200 records (bucket Bz minima plus latestMag last). Empty in summary.',
      ),
    plasmaWindowStart: z
      .string()
      .nullable()
      .describe('First plasma time in the window (UTC), null if empty.'),
    magWindowStart: z
      .string()
      .nullable()
      .describe('First mag time in the window (UTC), null if empty.'),
    latestPlasma: PlasmaSchema.nullable().describe('Last plasma record in window, null if empty.'),
    latestMag: MagSchema.nullable().describe('Last mag record in window, null if empty.'),
    bzStatus: z
      .string()
      .describe(
        'Bz status from latestMag, e.g. "Southward Bz -14 nT — storm-driving conditions."; "Bz data unavailable." without a reading.',
      ),
    plasmaCount: z
      .number()
      .describe('Emitted plasma count. Summary uses the full plasmaWindowRecords total.'),
    magCount: z
      .number()
      .describe('Emitted mag count. Summary uses the full magWindowRecords total.'),
    bzMinInWindow: z.number().nullable().describe('Full-window minimum Bz (nT), null if absent.'),
    bzMinTimeTag: z
      .string()
      .nullable()
      .describe('ISO 8601 time of bzMinInWindow; null when it is null.'),
    bzMinutesInWindow: z
      .number()
      .describe('One-minute records with measured Bz in the full window, including zero.'),
    bzSouthMinutesInWindow: z
      .number()
      .describe('Full-window minutes with Bz < 0, excluding gaps. Zero if none.'),
    speedMaxInWindow: z
      .number()
      .nullable()
      .describe('Full-window peak speed (km/s), null if absent.'),
    speedMaxTimeTag: z
      .string()
      .nullable()
      .describe('ISO 8601 time of speedMaxInWindow; null when it is null.'),
    densityMaxInWindow: z
      .number()
      .nullable()
      .describe('Full-window peak protons/cm³, null if absent.'),
    btMaxInWindow: z.number().nullable().describe('Full-window peak Bt (nT), null if absent.'),
    latestFeedPlasmaTime: z
      .string()
      .nullable()
      .describe('Latest plasma time in entire feed (ISO 8601), null if absent.'),
    latestFeedMagTime: z
      .string()
      .nullable()
      .describe('Latest mag time in entire feed (ISO 8601), null if absent.'),
    feedStalenessHours: z
      .number()
      .nullable()
      .describe('Hours from the newest record in either feed to now; null when both are empty.'),
  }),

  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Empty window, edge shortfall >10 min, ≥10 consecutive missing minutes, reduction to ≤200 records or series omitted under "summary".',
      ),
    plasmaBucketRecords: z
      .number()
      .optional()
      .describe('After reduction only: plasma bucket size, 1 if untouched.'),
    plasmaWindowRecords: z
      .number()
      .optional()
      .describe('Plasma total before reduction or summary. Only in those cases.'),
    magBucketRecords: z
      .number()
      .optional()
      .describe('After reduction only: mag bucket size, 1 if untouched.'),
    magWindowRecords: z
      .number()
      .optional()
      .describe('Mag total before reduction or summary. Only in those cases.'),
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
      when: 'Permanent SWPC 4xx (e.g. 404, 410, 401, 403), 501, redirect the client cannot follow, or malformed required JSON product (wrong shape or no usable rows in a nonempty array). Fails in one attempt.',
      retryable: false,
      thrownBy: 'service',
      recovery:
        'Retrying will not help. Check the feed path and product format against the current SWPC inventory.',
    },
  ],

  async handler(input, ctx) {
    ctx.log.info('Fetching solar wind data', {
      window_hours: input.window_hours,
      resolution: input.resolution,
    });
    const svc = getSpaceWeatherService();
    const [allPlasma, allMag] = await Promise.all([
      svc.getSolarWindPlasma(ctx),
      svc.getSolarWindMag(ctx),
    ]);

    const nowMs = Date.now();
    const plasmaWindow = windWindow(allPlasma, 'plasma', input.window_hours, nowMs);
    const magWindow = windWindow(allMag, 'magnetic field', input.window_hours, nowMs);
    const { records: plasma, latest: latestPlasma } = plasmaWindow;
    const { records: mag, latest: latestMag } = magWindow;

    // Feed freshness is a fact about the feed, not the window — read it from the
    // unwindowed series so an empty window can still report what upstream carries.
    const latestFeedPlasmaTime = allPlasma.at(-1)?.timeTag ?? null;
    const latestFeedMagTime = allMag.at(-1)?.timeTag ?? null;
    const newestFeedMs = Math.max(
      latestFeedPlasmaTime ? new Date(latestFeedPlasmaTime).getTime() : Number.NEGATIVE_INFINITY,
      latestFeedMagTime ? new Date(latestFeedMagTime).getTime() : Number.NEGATIVE_INFINITY,
    );
    const feedStalenessHours = Number.isFinite(newestFeedMs)
      ? Math.round(((nowMs - newestFeedMs) / 3_600_000) * 100) / 100
      : null;

    /** Explain an empty windowed series: stale feed, or nothing from an active spacecraft. */
    const emptyWindowNotice = (
      label: string,
      windowedCount: number,
      latestFeedTime: string | null,
    ): string | null => {
      if (windowedCount > 0) return null;
      return latestFeedTime
        ? `No ${label} readings in the requested ${input.window_hours}-hour window; the newest record the feed carries is from ${latestFeedTime}.`
        : `The feed returned no ${label} readings from an active spacecraft.`;
    };

    // Derive Bz status
    let bzStatus = 'Bz data unavailable.';
    if (latestMag?.bzGsm != null) {
      const bz = latestMag.bzGsm;
      if (bz <= -20) bzStatus = `Strongly southward Bz ${bz} nT — severe storm-driving conditions.`;
      else if (bz <= -10) bzStatus = `Southward Bz ${bz} nT — storm-driving conditions.`;
      else if (bz < 0) bzStatus = `Mildly southward Bz ${bz} nT — weakly geoeffective.`;
      else bzStatus = `Northward Bz +${bz} nT — quiescent, not storm-driving.`;
    }

    // Window statistics read the full windowed series, before any reduction: the whole
    // point of these fields is that they survive a reduction that emits neither
    // neighbour, and a summary that emits nothing at all.
    let bzMinInWindow: number | null = null;
    let bzMinTimeTag: string | null = null;
    let btMaxInWindow: number | null = null;
    // Each mag record is a 1-minute average, so the count is measured southward
    // minutes; a gap in the feed contributes no record and so adds nothing.
    let bzMinutesInWindow = 0;
    let bzSouthMinutesInWindow = 0;
    for (const record of mag) {
      if (record.bzGsm !== null) {
        bzMinutesInWindow++;
        if (record.bzGsm < 0) bzSouthMinutesInWindow++;
        if (bzMinInWindow === null || record.bzGsm < bzMinInWindow) {
          bzMinInWindow = record.bzGsm;
          bzMinTimeTag = record.timeTag;
        }
      }
      if (record.bt !== null && (btMaxInWindow === null || record.bt > btMaxInWindow)) {
        btMaxInWindow = record.bt;
      }
    }
    let speedMaxInWindow: number | null = null;
    let speedMaxTimeTag: string | null = null;
    let densityMaxInWindow: number | null = null;
    for (const record of plasma) {
      if (
        record.speedKmS !== null &&
        (speedMaxInWindow === null || record.speedKmS > speedMaxInWindow)
      ) {
        speedMaxInWindow = record.speedKmS;
        speedMaxTimeTag = record.timeTag;
      }
      if (
        record.densityPerCm3 !== null &&
        (densityMaxInWindow === null || record.densityPerCm3 > densityMaxInWindow)
      ) {
        densityMaxInWindow = record.densityPerCm3;
      }
    }

    const summary = input.resolution === 'summary';
    /** Emit a series at the requested resolution: nothing, bucket extremes, or every record. */
    const emit = <T>(records: readonly T[], pick: (bucket: readonly T[]) => T) =>
      input.resolution === 'reduced'
        ? reduceSeries(records, pick)
        : { emitted: summary ? [] : records, bucketRecords: 1 };
    const plasmaReduction = emit(plasma, fastestSpeed);
    const magReduction = emit(mag, mostSouthwardBz);
    const reducedSeries = [
      plasmaReduction.bucketRecords > 1
        ? `plasma ${plasma.length} → ${plasmaReduction.emitted.length} records (one per ${plasmaReduction.bucketRecords})`
        : null,
      magReduction.bucketRecords > 1
        ? `magnetic field ${mag.length} → ${magReduction.emitted.length} records (one per ${magReduction.bucketRecords})`
        : null,
    ].filter((n): n is string => n !== null);

    const notices = [
      plasmaWindow.notice,
      magWindow.notice,
      emptyWindowNotice('plasma', plasma.length, latestFeedPlasmaTime),
      emptyWindowNotice('magnetic field', mag.length, latestFeedMagTime),
      reducedSeries.length > 0
        ? `Series bounded to ${REDUCED_SERIES_MAX} records each at resolution="reduced" — ${reducedSeries.join(', ')}. Every emitted record is a real measurement (its bucket's fastest speed or most southward Bz) and the newest record in the window is last; bzStatus, latestPlasma, latestMag, and every window statistic come from the full window. Pass resolution="full" for every record.`
        : null,
      summary
        ? `Series omitted at resolution="summary" — the latest readings, Bz status, and window statistics come from all ${plasma.length} plasma and ${mag.length} magnetic field records in the window. Pass resolution="reduced" or "full" for the series.`
        : null,
    ].filter((n): n is string => n !== null);
    // One call — the notice field is last-wins, so a second call would clobber the first.
    if (notices.length > 0) ctx.enrich.notice(notices.join(' '));
    // Written separately rather than spread in conditionally: enrich accumulates, and
    // an absent field must stay absent rather than arrive as an explicit undefined.
    if (reducedSeries.length > 0) {
      ctx.enrich({
        plasmaBucketRecords: plasmaReduction.bucketRecords,
        plasmaWindowRecords: plasma.length,
        magBucketRecords: magReduction.bucketRecords,
        magWindowRecords: mag.length,
      });
    } else if (summary) {
      // No bucketing ran, but the caller still needs to know how many records existed.
      ctx.enrich({ plasmaWindowRecords: plasma.length, magWindowRecords: mag.length });
    }

    return {
      plasma: plasmaReduction.emitted.map((r) => ({
        timeTag: r.timeTag,
        source: r.source,
        densityPerCm3: r.densityPerCm3,
        speedKmS: r.speedKmS,
        temperatureK: r.temperatureK,
      })),
      mag: magReduction.emitted.map((r) => ({
        timeTag: r.timeTag,
        source: r.source,
        bxGsm: r.bxGsm,
        byGsm: r.byGsm,
        bzGsm: r.bzGsm,
        bt: r.bt,
      })),
      latestPlasma: latestPlasma
        ? {
            timeTag: latestPlasma.timeTag,
            source: latestPlasma.source,
            densityPerCm3: latestPlasma.densityPerCm3,
            speedKmS: latestPlasma.speedKmS,
            temperatureK: latestPlasma.temperatureK,
          }
        : null,
      latestMag: latestMag
        ? {
            timeTag: latestMag.timeTag,
            source: latestMag.source,
            bxGsm: latestMag.bxGsm,
            byGsm: latestMag.byGsm,
            bzGsm: latestMag.bzGsm,
            bt: latestMag.bt,
          }
        : null,
      bzStatus,
      plasmaWindowStart: plasmaWindow.start,
      magWindowStart: magWindow.start,
      // A summary empties the arrays but must not blind the caller to what existed.
      plasmaCount: summary ? plasma.length : plasmaReduction.emitted.length,
      magCount: summary ? mag.length : magReduction.emitted.length,
      latestFeedPlasmaTime,
      latestFeedMagTime,
      feedStalenessHours,
      bzMinInWindow,
      bzMinTimeTag,
      bzMinutesInWindow,
      bzSouthMinutesInWindow,
      speedMaxInWindow,
      speedMaxTimeTag,
      densityMaxInWindow,
      btMaxInWindow,
    };
  },

  format: (result) => {
    const lines: string[] = [];
    const source = result.latestPlasma?.source ?? result.latestMag?.source;
    lines.push('## Solar Wind');
    if (source) lines.push(`**Source:** ${escapeMarkdownInline(source)}`);
    lines.push(`**Bz Status:** ${result.bzStatus}`);
    lines.push(
      `**Plasma window start:** ${result.plasmaWindowStart ? escapeMarkdownInline(result.plasmaWindowStart) : 'N/A'} | **Mag window start:** ${result.magWindowStart ? escapeMarkdownInline(result.magWindowStart) : 'N/A'}`,
    );
    lines.push(`**Measured Bz in window:** ${result.bzMinutesInWindow} min`);
    lines.push(
      `**Minimum Bz in window:** ${
        result.bzMinInWindow != null && result.bzMinTimeTag != null
          ? `${result.bzMinInWindow} nT at ${escapeMarkdownInline(result.bzMinTimeTag)}`
          : 'N/A'
      }`,
    );
    lines.push(
      `**Southward Bz in window:** ${result.bzSouthMinutesInWindow} min (1-minute records with Bz < 0; feed gaps not counted)`,
    );
    lines.push(
      `**Maximum speed in window:** ${
        result.speedMaxInWindow != null && result.speedMaxTimeTag != null
          ? `${result.speedMaxInWindow} km/s at ${escapeMarkdownInline(result.speedMaxTimeTag)}`
          : 'N/A'
      }`,
    );
    lines.push(
      `**Maximum density in window:** ${result.densityMaxInWindow != null ? `${result.densityMaxInWindow} n/cm³` : 'N/A'} | **Maximum Bt in window:** ${result.btMaxInWindow != null ? `${result.btMaxInWindow} nT` : 'N/A'}`,
    );
    // Only a summary empties both arrays while the window still held records.
    const seriesOmitted =
      result.plasma.length === 0 &&
      result.mag.length === 0 &&
      result.plasmaCount + result.magCount > 0;
    lines.push(
      `**Plasma readings:** ${result.plasmaCount} | **Mag readings:** ${result.magCount}${seriesOmitted ? ' — in the window; series not included' : ''}`,
    );

    if (result.latestFeedPlasmaTime != null) {
      lines.push(
        `**Newest plasma record in feed:** ${escapeMarkdownInline(result.latestFeedPlasmaTime)}`,
      );
    }
    if (result.latestFeedMagTime != null) {
      lines.push(
        `**Newest mag record in feed:** ${escapeMarkdownInline(result.latestFeedMagTime)}`,
      );
    }
    if (result.feedStalenessHours != null) {
      lines.push(`**Feed staleness:** ${result.feedStalenessHours} h behind real time`);
    }

    if (result.latestPlasma) {
      const p = result.latestPlasma;
      lines.push('');
      lines.push('### Latest Plasma');
      lines.push(
        `**Time:** ${escapeMarkdownInline(p.timeTag)} | **Source:** ${escapeMarkdownInline(p.source)}`,
      );
      lines.push(`- Speed: ${p.speedKmS != null ? `${p.speedKmS} km/s` : 'N/A'}`);
      lines.push(`- Density: ${p.densityPerCm3 != null ? `${p.densityPerCm3} n/cm³` : 'N/A'}`);
      lines.push(`- Temperature: ${p.temperatureK != null ? `${p.temperatureK} K` : 'N/A'}`);
    }
    if (result.latestMag) {
      const m = result.latestMag;
      lines.push('');
      lines.push('### Latest Magnetic Field');
      lines.push(
        `**Time:** ${escapeMarkdownInline(m.timeTag)} | **Source:** ${escapeMarkdownInline(m.source)}`,
      );
      lines.push(`- Bz (GSM): ${m.bzGsm != null ? `${m.bzGsm} nT` : 'N/A'} ← storm driver`);
      lines.push(`- Bt (total): ${m.bt != null ? `${m.bt} nT` : 'N/A'}`);
      lines.push(
        `- Bx: ${m.bxGsm != null ? `${m.bxGsm} nT` : 'N/A'} | By: ${m.byGsm != null ? `${m.byGsm} nT` : 'N/A'}`,
      );
    }
    if (result.plasma.length > 0) {
      lines.push('');
      lines.push('### Plasma Time Series');
      for (const r of result.plasma) {
        lines.push(
          `- ${escapeMarkdownInline(r.timeTag)} (${escapeMarkdownInline(r.source)}): speed=${r.speedKmS != null ? `${r.speedKmS} km/s` : 'N/A'}, density=${r.densityPerCm3 != null ? `${r.densityPerCm3} n/cm³` : 'N/A'}, temp=${r.temperatureK != null ? `${r.temperatureK} K` : 'N/A'}`,
        );
      }
    }
    if (result.mag.length > 0) {
      lines.push('');
      lines.push('### Mag Time Series');
      for (const r of result.mag) {
        lines.push(
          `- ${escapeMarkdownInline(r.timeTag)} (${escapeMarkdownInline(r.source)}): Bz=${r.bzGsm != null ? `${r.bzGsm} nT` : 'N/A'}, Bt=${r.bt != null ? `${r.bt} nT` : 'N/A'}, Bx=${r.bxGsm != null ? `${r.bxGsm} nT` : 'N/A'}, By=${r.byGsm != null ? `${r.byGsm} nT` : 'N/A'}`,
        );
      }
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
