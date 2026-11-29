/**
 * @fileoverview Tool: noaa_spaceweather_get_kp_index — planetary K-index time series.
 * @module mcp-server/tools/definitions/get-kp-index
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { kpHeadline, timeTagList } from '@/services/space-weather/kp-headline.js';
import {
  getSpaceWeatherService,
  kpToGScale,
} from '@/services/space-weather/space-weather-service.js';

const KpObsSchema = z
  .object({
    timeTag: z.string().describe('ISO 8601 3-hour interval time tag.'),
    kp: z.number().describe('Kp value (0–9).'),
    gScale: z.number().describe('G level (0–5) for this Kp; G1 starts at 4.67, G5 at 9.'),
    gLabel: z.string().describe('G label, e.g. "G3".'),
    auroraLatitude: z.string().describe('Aurora guidance for this Kp, in geomagnetic latitude.'),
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

export const getKpIndex = tool('noaa_spaceweather_get_kp_index', {
  title: 'Get Kp Index',
  description: `Planetary K-index (0–9 geomagnetic activity scale) — recent observed 3-hour values with their NOAA G-scale equivalents and aurora-latitude guidance, plus the 3-day Kp forecast series. Kp is the primary driver of aurora visibility and geomagnetic storm severity. SWPC reports Kp in thirds and starts each G level at that level’s "minus" value: Kp 4.67 (5−) is G1, Kp 6.67 (7−) is G3 (aurora to ~50° geomagnetic), Kp 8.67 (9−) is still G4, and only Kp 9 is G5 extreme. Use noaa_spaceweather_get_conditions for a combined snapshot including storm scales; use this tool when you need the Kp time series or forecast detail.`,
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  input: z.object({
    window_days: z
      .number()
      .int()
      .min(1)
      .max(7)
      .default(1)
      .describe(
        'Number of past days of observed Kp to return (1–7, default 1). Larger windows show trend context.',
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
    kpUnavailableBins: z
      .array(z.string())
      .describe('Observed time tags in the window with no Kp value, oldest first.'),
    forecastUnavailableBins: z
      .array(z.string())
      .describe('Forecast time tags with no Kp value, oldest first.'),
    observedCount: z.number().describe('Entries in observed.'),
  }),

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
      when: 'SWPC feed path returns a permanent 4xx (404, 410, 401, 403), a 501, or a redirect the client cannot follow. Fails in one attempt.',
      retryable: false,
      thrownBy: 'service',
      recovery:
        'Retrying will not help — the SWPC feed path no longer resolves or no longer has the expected shape; the feed URL needs updating against SWPC current inventory.',
    },
  ],

  async handler(input, ctx) {
    ctx.log.info('Fetching Kp index', { window_days: input.window_days });
    const svc = getSpaceWeatherService();
    const [allObs, forecast] = await Promise.all([svc.getKpObserved(ctx), svc.getKpForecast(ctx)]);

    // Slice to the requested window, measured as elapsed time: local-calendar
    // days (setDate) run 23 or 25 hours across a DST transition in the server's
    // zone. Compare epochs, not raw ISO strings: Kp timeTags carry no fractional
    // seconds while toISOString() always emits .mmm, so lexicographic >=
    // disagrees with true chronology at the window boundary (#6).
    const cutoffMs = Date.now() - input.window_days * 86_400_000;
    const inWindow = allObs.filter((r) => new Date(r.timeTag).getTime() >= cutoffMs);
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
      forecastUnavailableBins: forwardForecast.filter((r) => r.kp === null).map((r) => r.timeTag),
      observedCount: measured.length,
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
          `- ${escapeMarkdownInline(r.timeTag)}: Kp ${r.kp} | G-scale ${r.gScale} (${r.gLabel}) — ${r.auroraLatitude}`,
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
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
