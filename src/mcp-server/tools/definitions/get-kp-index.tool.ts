/**
 * @fileoverview Tool: noaa_spaceweather_get_kp_index — planetary K-index time series.
 * @module mcp-server/tools/definitions/get-kp-index
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import {
  formatEstimatedKpLine,
  kpEstimated1mFields,
  kpHeadline,
  timeTagList,
} from '@/services/space-weather/kp-headline.js';
import {
  getSpaceWeatherService,
  kpToGScale,
} from '@/services/space-weather/space-weather-service.js';
import type { FeedFailureReason, KpObservation } from '@/services/space-weather/types.js';

const THREE_HOURS_MS = 3 * 3_600_000;

const KpObsSchema = z
  .object({
    timeTag: z.string().describe('ISO 8601 3-hour interval time tag.'),
    kp: z.number().describe('Kp value (0–9).'),
    gScale: z.number().describe('G level (0–5) for this Kp; G1 starts at 4.67, G5 at 9.'),
    gLabel: z.string().describe('G label, e.g. "G3".'),
    auroraLatitude: z.string().describe('Aurora guidance for this Kp, in geomagnetic latitude.'),
    source: z
      .enum(['noaa-planetary-k-index', 'daily-geomagnetic-indices'])
      .describe('Feed source for this bin.'),
  })
  .describe('One observed 3-hour Kp interval.');

const KpForecastSchema = z
  .object({
    timeTag: z.string().describe('ISO 8601 forecast interval time tag.'),
    kp: z.number().describe('Forecast Kp value (0–9).'),
    observed: z.string().describe('"estimated" (near-real-time model) or "predicted".'),
    noaaScale: z
      .string()
      .nullable()
      .describe('NOAA scale the feed states, e.g. "G1"; null when none.'),
    gScale: z.number().describe('G level (0–5) derived from kp; matches noaaScale when stated.'),
    gLabel: z.string().describe('G label, e.g. "G3".'),
  })
  .describe('One Kp forecast interval.');

const KpOutlookDaySchema = z
  .object({
    date: z.string().describe('UTC date, e.g. "2026-12-07".'),
    largestKp: z.number().describe('Predicted daily largest whole-number Kp (0–9).'),
    gScale: z.number().describe('G level (0–5) for largestKp.'),
    apIndex: z.number().describe('Predicted planetary A index.'),
    f107Sfu: z.number().describe('Predicted 10.7 cm radio flux (sfu).'),
  })
  .describe('One day of the 27-day outlook.');

const KpOutlookSchema = z
  .object({
    issued: z
      .string()
      .nullable()
      .describe('ISO 8601 UTC issue time from ":Issued:"; null when absent.'),
    days: z.array(KpOutlookDaySchema).describe('Daily outlook rows, in product order.'),
  })
  .describe('Weekly 27-day daily outlook.');

/** Daily failures explain the source. Only the merged window can establish which starts are missing. */
function dailyIndicesNotice(reason: FeedFailureReason): string {
  if (reason === 'feed_moved') {
    return `Extended Kp history is unavailable: SWPC's daily geomagnetic indices feed no longer answers at its path or in its documented shape; showing the ~7-day JSON feed only. Retrying will not help.`;
  }
  return `Extended Kp history is unavailable: SWPC's daily geomagnetic indices feed failed or timed out; showing the ~7-day JSON feed only. Retry in 30–60 seconds.`;
}

/** Compare UTC bin starts, allowing the most recently completed bin time to publish. */
function missingKpRuns(present: ReadonlySet<number>, cutoffMs: number, nowMs: number): string[] {
  const first = Math.ceil(cutoffMs / THREE_HOURS_MS) * THREE_HOURS_MS;
  const last = (Math.floor(nowMs / THREE_HOURS_MS) - 2) * THREE_HOURS_MS;
  const tag = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');
  const runs: string[] = [];
  for (let start = first; start <= last; start += THREE_HOURS_MS) {
    if (present.has(start)) continue;
    const from = start;
    while (start < last && !present.has(start + THREE_HOURS_MS)) start += THREE_HOURS_MS;
    runs.push(start === from ? tag(from) : `${tag(from)} to ${tag(start)}`);
  }
  return runs;
}

export const getKpIndex = tool('noaa_spaceweather_get_kp_index', {
  title: 'Get Kp Index',
  description: `Planetary K-index (0–9 geomagnetic activity scale) — observed 3-hour values (up to 30 days) with NOAA G-scale equivalents and aurora-latitude guidance, provisional 1-minute estimated Kp, the 3-day Kp forecast series, and an optional weekly 27-day daily outlook. Kp is the primary driver of aurora visibility and geomagnetic storm severity. SWPC reports Kp in thirds and starts each G level at that level’s "minus" value: Kp 4.67 (5−) is G1, Kp 6.67 (7−) is G3 (aurora to ~50° geomagnetic), Kp 8.67 (9−) is still G4, and only Kp 9 is G5 extreme. Use noaa_spaceweather_get_conditions for a combined snapshot including storm scales; use this tool when you need the Kp time series, forecast detail, or 27-day outlook.`,
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  input: z.object({
    window_days: z
      .number()
      .int()
      .min(1)
      .max(30)
      .default(1)
      .describe(
        'Observed Kp lookback (1–30 days, default 1). Windows over 7 days add SWPC daily geomagnetic indices, which may miss part of the first day.',
      ),
    include_outlook: z
      .boolean()
      .default(false)
      .describe(
        'Include SWPC weekly 27-day daily Kp/Ap/F10.7 outlook (default false). Costs one extra request.',
      ),
  }),
  output: z.object({
    observed: z.array(KpObsSchema).describe('Observed Kp in the window, oldest first.'),
    forecast: z
      .array(KpForecastSchema)
      .describe('Kp forecast series: estimated and predicted entries, no observed history.'),
    currentKp: z
      .number()
      .nullable()
      .describe('Latest observed Kp in the window; null when none has a value.'),
    currentGScale: z.number().nullable().describe('G level (0–5) for currentKp.'),
    auroraLatitude: z.string().nullable().describe('Aurora guidance for currentKp.'),
    currentKpTimeTag: z
      .string()
      .nullable()
      .describe('Start (ISO 8601 UTC) of the 3-hour bin currentKp is from.'),
    estimatedKp: z
      .number()
      .nullable()
      .describe(
        'Provisional 1-min Kp (0–9); official is 3-hour currentKp, distinct from forecast "estimated" 3-hour projection; null when unavailable.',
      ),
    estimatedKpTimeTag: z
      .string()
      .nullable()
      .describe('ISO 8601 UTC time of estimatedKp; null with estimatedKp.'),
    estimatedGScale: z
      .number()
      .nullable()
      .describe('G level (0–5) for estimatedKp; null with estimatedKp.'),
    kpUnavailableBins: z
      .array(z.string())
      .describe('Observed time tags in the window with no Kp value, oldest first.'),
    forecastUnavailableBins: z
      .array(z.string())
      .describe('Forecast time tags with no Kp value, oldest first.'),
    observedCount: z.number().describe('Entries in observed.'),
    outlook: KpOutlookSchema.nullable().describe(
      'Weekly 27-day daily outlook; null unless include_outlook is true.',
    ),
  }),

  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Missing 3-hour starts (one completed bin allowed for lag) or unavailable 1-min Kp or daily indices.',
      ),
  },

  enrichmentTrailer: {
    notice: { render: (value: string) => `> ${escapeMarkdownInline(value)}` },
  },

  errors: [
    {
      reason: 'feed_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'SWPC feed returns a 5xx other than 501 or a 429, times out, or answers with an HTML error page or unparseable JSON. Retried for up to 45 seconds in total before failing.',
      retryable: true,
      thrownBy: 'service',
      recovery: 'Retry in 30–60 seconds; SWPC feeds occasionally lag during high-activity events.',
    },
    {
      reason: 'feed_moved',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Permanent SWPC 4xx (e.g. 404, 410, 401, 403), 501, redirect the client cannot follow, or malformed required JSON product (wrong shape or no usable rows in a nonempty array). The 27-day outlook can also lack valid forecast rows. Fails in one attempt.',
      retryable: false,
      thrownBy: 'service',
      recovery:
        'Retrying will not help. Check the feed path and product format against the current SWPC inventory.',
    },
  ],

  async handler(input, ctx) {
    ctx.log.info('Fetching Kp index', {
      window_days: input.window_days,
      include_outlook: input.include_outlook,
    });
    const svc = getSpaceWeatherService();
    const [jsonObs, forecast, estimated1m, dailyIndices, outlook] = await Promise.all([
      svc.getKpObserved(ctx),
      svc.getKpForecast(ctx),
      svc.getKpEstimated1m(ctx),
      input.window_days > 7 ? svc.getKpDailyIndices(ctx) : null,
      input.include_outlook ? svc.getKpOutlook(ctx) : null,
    ]);

    const nowMs = Date.now();
    // Slice to the requested window, measured as elapsed time: local-calendar
    // days (setDate) run 23 or 25 hours across a DST transition in the server's
    // zone. Compare epochs, not raw ISO strings: Kp timeTags carry no fractional
    // seconds while toISOString() always emits .mmm, so lexicographic >=
    // disagrees with true chronology at the window boundary (#6).
    const cutoffMs = nowMs - input.window_days * 86_400_000;

    let earliestJsonTimeTag: string | undefined;
    for (const bin of jsonObs) {
      if (earliestJsonTimeTag === undefined || bin.timeTag < earliestJsonTimeTag) {
        earliestJsonTimeTag = bin.timeTag;
      }
    }

    const notices: string[] = [];
    const { fields: estimatedFields, notice: estimatedNotice } = kpEstimated1mFields(estimated1m);
    if (estimatedNotice) notices.push(estimatedNotice);

    let allObs: KpObservation[] = jsonObs;
    if (dailyIndices) {
      if (dailyIndices.status === 'available') {
        if (earliestJsonTimeTag !== undefined) {
          // Keep JSON authoritative for every bin it covers; prepend strictly older
          // daily bins so today's trailing -1.00 placeholders never enter the series.
          const olderDaily = dailyIndices.observations.filter(
            (bin) => bin.timeTag < earliestJsonTimeTag,
          );
          allObs = [...olderDaily, ...jsonObs];
        } else {
          // When JSON is empty, skip daily -1.00 placeholders whose 3-hour interval
          // has not finished yet so future/in-progress bins never enter kpUnavailableBins.
          allObs = dailyIndices.observations.filter(
            (bin) => bin.kp !== null || Date.parse(bin.timeTag) + THREE_HOURS_MS <= nowMs,
          );
        }
      } else {
        notices.push(dailyIndicesNotice(dailyIndices.reason));
      }
    }

    const inWindow: KpObservation[] = [];
    const present = new Set<number>();
    for (const bin of allObs) {
      const startMs = Date.parse(bin.timeTag);
      if (startMs >= cutoffMs) {
        inWindow.push(bin);
        present.add(startMs);
      }
    }
    const gaps = missingKpRuns(present, cutoffMs, nowMs);
    if (gaps.length) notices.push(`Missing observed Kp bin starts (UTC): ${gaps.join(', ')}.`);
    // One call — the notice field is last-wins, so a second would clobber the first.
    if (notices.length > 0) ctx.enrich.notice(notices.join(' '));

    const { headline, measured } = kpHeadline(inWindow);

    // Filter forecast to forward-looking entries only — the SWPC feed embeds historical
    // "observed" readings alongside the actual forecast tail; including them contradicts
    // the "forecast" label and misleads callers reading past Kp as predictions. A forward
    // bin without a value is listed by time tag rather than forecast as Kp 0.
    const forwardForecast = forecast.filter((r) => r.observed !== 'observed');

    return {
      observed: measured.map((r) => ({
        timeTag: r.timeTag,
        kp: r.kp,
        gScale: r.gScale,
        gLabel: `G${r.gScale}`,
        auroraLatitude: r.auroraLatitude,
        source: r.source,
      })),
      forecast: forwardForecast.flatMap((r) => {
        if (r.kp === null) return [];
        const gScale = kpToGScale(r.kp);
        return [
          {
            timeTag: r.timeTag,
            kp: r.kp,
            observed: r.observed,
            noaaScale: r.noaaScale,
            gScale,
            gLabel: `G${gScale}`,
          },
        ];
      }),
      ...headline,
      ...estimatedFields,
      forecastUnavailableBins: forwardForecast.filter((r) => r.kp === null).map((r) => r.timeTag),
      observedCount: measured.length,
      outlook,
    };
  },

  format: (result) => {
    const lines: string[] = [];
    lines.push('## Kp Index');
    // Each headline field renders on its own, so a missing value never prints a number.
    lines.push(
      [
        `**Current Kp:** ${result.currentKp ?? 'unavailable'}`,
        result.currentGScale === null ? '' : ` (G${result.currentGScale})`,
        result.currentKpTimeTag === null
          ? ''
          : `, 3-hour bin from ${escapeMarkdownInline(result.currentKpTimeTag)}`,
      ].join(''),
    );
    lines.push(formatEstimatedKpLine(result));
    if (result.auroraLatitude !== null) lines.push(`**Aurora:** ${result.auroraLatitude}`);
    lines.push(`**Observed readings:** ${result.observedCount}`);
    if (result.kpUnavailableBins.length > 0) {
      lines.push(`**Observed bins without a value:** ${timeTagList(result.kpUnavailableBins)}`);
    }
    if (result.observed.length > 0) {
      lines.push('');
      lines.push('### Recent Observed Values');
      for (const r of result.observed) {
        lines.push(
          `- ${escapeMarkdownInline(r.timeTag)}: Kp ${r.kp} | G-scale ${r.gScale} (${r.gLabel}) — ${r.auroraLatitude} [${escapeMarkdownInline(r.source)}]`,
        );
      }
    }
    if (result.forecast.length > 0) {
      lines.push('');
      lines.push('### Forecast');
      for (const r of result.forecast) {
        const scale = r.noaaScale ? ` (${escapeMarkdownInline(r.noaaScale)})` : '';
        lines.push(
          `- ${escapeMarkdownInline(r.timeTag)}: Kp ${r.kp} | G-scale ${r.gScale} (${r.gLabel})${scale} [${escapeMarkdownInline(r.observed)}]`,
        );
      }
    }
    if (result.forecastUnavailableBins.length > 0) {
      lines.push('');
      lines.push(
        `**Forecast bins without a value:** ${timeTagList(result.forecastUnavailableBins)}`,
      );
    }
    if (result.outlook !== null) {
      lines.push('');
      lines.push('### 27-Day Outlook');
      lines.push(
        result.outlook.issued === null
          ? '_Issue time not stated in the product._'
          : `_Issued ${escapeMarkdownInline(result.outlook.issued)}_`,
      );
      for (const d of result.outlook.days) {
        lines.push(
          `- ${escapeMarkdownInline(d.date)}: Largest Kp ${d.largestKp} (G${d.gScale}) | Ap ${d.apIndex} | F10.7 ${d.f107Sfu} sfu`,
        );
      }
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
