/**
 * @fileoverview SWPC D-RAP point estimate for HF radio.
 * @module mcp-server/tools/definitions/get-hf-absorption
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getSpaceWeatherService } from '@/services/space-weather/space-weather-service.js';

/** Use a separate request so the solar activity snapshot stays independent of D-RAP. */
export const getHfAbsorption = tool('noaa_spaceweather_get_hf_absorption', {
  title: 'Get HF Absorption',
  description:
    'Look up the highest frequency affected by 1 dB of D-region absorption at one geographic point. SWPC’s global D-RAP model estimates vertical absorption at the nearest grid cell, not along a whole radio path. 0 MHz means no affected frequency is shown there at 1 dB. Check the valid time and any data warnings.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  input: z.object({
    latitude: z
      .number()
      .min(-90)
      .max(90)
      .describe('Geographic latitude in degrees north (−90 to 90).'),
    longitude: z
      .number()
      .min(-180)
      .max(180)
      .describe('Geographic longitude in degrees east (−180 to 180).'),
  }),
  output: z.object({
    requestedLatitude: z.number().describe('Input latitude (°).'),
    requestedLongitude: z.number().describe('Input longitude (°).'),
    gridLatitude: z.number().describe('Nearest row (°N).'),
    gridLongitude: z.number().describe('Nearest column (°E).'),
    validTime: z.string().describe('Product time (UTC).'),
    frequencyMHz: z.number().describe('Highest frequency at 1 dB (MHz).'),
    recoveryTime: z.string().nullable().describe('SWPC recovery estimate or null.'),
    xrayMessage: z.string().nullable().describe('X-ray message or null.'),
    xrayWarning: z.string().nullable().describe('X-ray warning or null.'),
    protonMessage: z.string().nullable().describe('Proton message or null.'),
    protonWarning: z.string().nullable().describe('Proton warning or null.'),
  }),
  enrichment: { notice: z.string().optional().describe('D-RAP warnings, if any.') },
  enrichmentTrailer: { notice: { render: (value: string) => `> ${escapeMarkdownInline(value)}` } },
  errors: [
    {
      reason: 'feed_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Transient SWPC HTTP or network failure, timeout or HTML response after retries within 45 seconds.',
      retryable: true,
      thrownBy: 'service',
      recovery: 'Retry the D-RAP lookup in 30–60 seconds.',
    },
    {
      reason: 'feed_moved',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Permanent HTTP failure, unfollowable redirect or invalid D-RAP time or grid. Fails in one attempt.',
      retryable: false,
      thrownBy: 'service',
      recovery:
        'Retrying will not help. Check the SWPC global D-RAP product path and table format.',
    },
  ],
  async handler({ latitude, longitude }, ctx) {
    const point = await getSpaceWeatherService().getHfAbsorption(ctx, latitude, longitude);
    const warnings = [point.xrayWarning, point.protonWarning].filter(Boolean);
    if (warnings.length) ctx.enrich.notice(warnings.join(' '));
    return { requestedLatitude: latitude, requestedLongitude: longitude, ...point };
  },
  format(result) {
    const show = (value: string | null) => (value === null ? 'null' : escapeMarkdownInline(value));
    const lines = [
      '## HF absorption (D-RAP)',
      `**Valid:** ${result.validTime}`,
      `**Location:** ${result.requestedLatitude}°, ${result.requestedLongitude}° → nearest grid (${result.gridLatitude}°, ${result.gridLongitude}°)`,
      `**Highest frequency at 1 dB:** ${result.frequencyMHz} MHz`,
      `**Estimated recovery:** ${show(result.recoveryTime)}`,
      `**X-ray message:** ${show(result.xrayMessage)}`,
      `**X-ray warning:** ${show(result.xrayWarning)}`,
      `**Proton message:** ${show(result.protonMessage)}`,
      `**Proton warning:** ${show(result.protonWarning)}`,
    ];
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
