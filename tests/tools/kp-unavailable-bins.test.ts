/**
 * @fileoverview Kp bins the planetary feeds carry without a value (#55), replayed
 * through the real `SpaceWeatherService` into both tools that read observed Kp.
 *
 * Seam: the real service runs with only `globalThis.fetch` stubbed, and each tool is
 * driven through `runToolContract`, so every assertion reads the `CallToolResult` a
 * client gets — the parse in the service, the headline pick, the output schema, and
 * `format()` all run. Only `Date` is faked, to pin the `window_days` cutoff.
 *
 * @module tests/tools/kp-unavailable-bins.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getConditions } from '@/mcp-server/tools/definitions/get-conditions.tool.js';
import { getKpIndex } from '@/mcp-server/tools/definitions/get-kp-index.tool.js';
import { initSpaceWeatherService } from '@/services/space-weather/space-weather-service.js';

type ToolResult = Awaited<ReturnType<typeof runToolContract>>;

const BASE_URL = 'https://services.swpc.noaa.gov';
const OBSERVED_PATH = '/products/noaa-planetary-k-index.json';
const FORECAST_PATH = '/products/noaa-planetary-k-index-forecast.json';
const SCALES_PATH = '/products/noaa-scales.json';

/** Clock for every case: the default 1-day window starts at 2026-11-28T16:00:00Z. */
const NOW = new Date('2026-11-29T16:00:00Z');

const QUIET = 'No significant aurora expected at mid-latitudes';

/** Live-shaped scales body: yesterday's maxima, the latest period, and today's forecast. */
const SCALES_BODY = JSON.stringify({
  '-1': {
    DateStamp: '2026-11-28',
    TimeStamp: '00:00:00',
    G: { Scale: '0', Text: 'none' },
    R: { Scale: '0', Text: 'none', MinorProb: null, MajorProb: null },
    S: { Scale: '0', Text: 'none', Prob: null },
  },
  '0': {
    DateStamp: '2026-11-29',
    TimeStamp: '15:50:00',
    G: { Scale: '0', Text: 'none' },
    R: { Scale: '0', Text: 'none', MinorProb: null, MajorProb: null },
    S: { Scale: '0', Text: 'none', Prob: null },
  },
  '1': {
    DateStamp: '2026-11-29',
    TimeStamp: '00:00:00',
    G: { Scale: '1', Text: 'minor' },
    R: { Scale: null, Text: null, MinorProb: '10', MajorProb: '1' },
    S: { Scale: null, Text: null, Prob: '1' },
  },
});

/** A measured observed bin, as the feed sends it (T-separated, no Z). */
const MEASURED_0900 =
  '{"time_tag":"2026-11-29T09:00:00","Kp":3.33,"a_running":18,"station_count":8}';

/** The three spellings of a 12:00 observed bin that carries no Kp value. */
const NO_VALUE_1200: [spelling: string, row: string][] = [
  ['null', '{"time_tag":"2026-11-29T12:00:00","Kp":null,"a_running":null,"station_count":null}'],
  ['missing key', '{"time_tag":"2026-11-29T12:00:00","a_running":null,"station_count":null}'],
  ['bare NaN', '{"time_tag":"2026-11-29T12:00:00","Kp":NaN,"a_running":null,"station_count":null}'],
];

let bodies: Record<string, string> = {};
const realFetch = globalThis.fetch;

/** Serve raw feed text verbatim, so bare `NaN` tokens reach the service's repair path. */
function serve(observed: string, forecast = '[]'): void {
  bodies = { [OBSERVED_PATH]: observed, [FORECAST_PATH]: forecast, [SCALES_PATH]: SCALES_BODY };
}

function textOf(result: ToolResult): string {
  return (result.content?.[0] as { text?: string } | undefined)?.text ?? '';
}

function structured(result: ToolResult): Record<string, unknown> {
  expect(result.isError).toBeFalsy();
  return result.structuredContent as Record<string, unknown>;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  initSpaceWeatherService({ mcpServerVersion: '0.0.0-test' } as never, {} as never);
  globalThis.fetch = vi.fn((input: unknown) => {
    const parsed = URL.parse(String(input));
    const path = parsed?.origin === BASE_URL ? parsed.pathname : String(input);
    const body = bodies[path];
    if (body === undefined) return Promise.reject(new Error(`Unstubbed SWPC path: ${path}`));
    return Promise.resolve(new Response(body, { status: 200 }));
  }) as unknown as typeof globalThis.fetch;
});

afterEach(() => {
  vi.useRealTimers();
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('Kp bins without a value (#55)', () => {
  it('reports an empty observed feed as an unavailable headline on both tools', async () => {
    serve('[]');
    const kp = await runToolContract(getKpIndex, {});
    const conditions = await runToolContract(getConditions, {});

    for (const result of [kp, conditions]) {
      expect(structured(result)).toMatchObject({
        currentKp: null,
        currentGScale: null,
        auroraLatitude: null,
        currentKpTimeTag: null,
        kpUnavailableBins: [],
      });
      const text = textOf(result);
      expect(text).toContain('**Current Kp:** unavailable');
      expect(text).not.toContain('**Current Kp:** 0');
      expect(text).not.toContain('No significant aurora');
    }
    expect(textOf(kp)).not.toContain('**Aurora:**');
    // The scales half of the snapshot is untouched by the missing Kp.
    expect(structured(conditions)).toMatchObject({
      observedAt: '2026-11-29T15:50:00Z',
      today: { G: { scale: 0 }, R: { scale: 0 }, S: { scale: 0 } },
      forecast: [{ date: '2026-11-29', G: { scale: 1, label: 'G1' } }],
      summary: expect.stringContaining('G1'),
    });
  });

  it.each(NO_VALUE_1200)(
    'keeps the latest measured bin as the headline when the newest bin is %s',
    async (_spelling, row) => {
      serve(`[${MEASURED_0900},${row}]`);
      const kp = await runToolContract(getKpIndex, {});
      const conditions = await runToolContract(getConditions, {});

      for (const result of [kp, conditions]) {
        expect(structured(result)).toMatchObject({
          currentKp: 3.33,
          currentGScale: 0,
          auroraLatitude: QUIET,
          currentKpTimeTag: '2026-11-29T09:00:00Z',
          kpUnavailableBins: ['2026-11-29T12:00:00Z'],
        });
      }
      expect(structured(kp)).toMatchObject({
        observed: [
          {
            timeTag: '2026-11-29T09:00:00Z',
            kp: 3.33,
            gScale: 0,
            gLabel: 'G0',
            auroraLatitude: QUIET,
          },
        ],
        observedCount: 1,
      });

      const kpText = textOf(kp);
      expect(kpText).toContain('**Current Kp:** 3.33 (G0), 3-hour bin from 2026-11-29T09:00:00Z');
      expect(kpText).toContain('**Observed bins without a value:** 2026-11-29T12:00:00Z');
      expect(kpText).not.toContain('2026-11-29T12:00:00Z: Kp');
      expect(textOf(conditions)).toContain(
        `**Current Kp:** 3.33 (3-hour bin from 2026-11-29T09:00:00Z) | **G-scale:** 0 — ${QUIET}`,
      );
      expect(textOf(conditions)).toContain(
        '**Observed Kp bins without a value:** 2026-11-29T12:00:00Z',
      );
    },
  );

  it('lists a forward forecast bin without a value instead of forecasting Kp 0', async () => {
    serve(
      `[${MEASURED_0900}]`,
      JSON.stringify([
        { time_tag: '2026-11-29T06:00:00', kp: null, observed: 'observed', noaa_scale: null },
        { time_tag: '2026-11-29T18:00:00', kp: 2.67, observed: 'estimated', noaa_scale: null },
        { time_tag: '2026-11-29T21:00:00', kp: null, observed: 'predicted', noaa_scale: null },
      ]),
    );
    const result = await runToolContract(getKpIndex, {});

    expect(structured(result)).toMatchObject({
      forecast: [
        {
          timeTag: '2026-11-29T18:00:00Z',
          kp: 2.67,
          observed: 'estimated',
          noaaScale: null,
          gScale: 0,
          gLabel: 'G0',
        },
      ],
      // The observed-history row is no forecast bin, with or without a value.
      forecastUnavailableBins: ['2026-11-29T21:00:00Z'],
    });
    const text = textOf(result);
    expect(text).toContain('**Forecast bins without a value:** 2026-11-29T21:00:00Z');
    expect(text).not.toContain('2026-11-29T21:00:00Z: Kp');
  });

  it('reads a genuine Kp 0.00 bin as Kp 0 / G0 and lists nothing', async () => {
    serve(
      '[{"time_tag":"2026-11-29T12:00:00","Kp":0.00,"a_running":0,"station_count":8}]',
      '[{"time_tag":"2026-11-29T18:00:00","kp":0.00,"observed":"predicted","noaa_scale":null}]',
    );
    const kp = await runToolContract(getKpIndex, {});
    const conditions = await runToolContract(getConditions, {});

    for (const result of [kp, conditions]) {
      expect(structured(result)).toMatchObject({
        currentKp: 0,
        currentGScale: 0,
        auroraLatitude: QUIET,
        currentKpTimeTag: '2026-11-29T12:00:00Z',
        kpUnavailableBins: [],
      });
      expect(textOf(result)).not.toContain('bins without a value');
    }
    expect(structured(kp)).toMatchObject({
      forecast: [{ timeTag: '2026-11-29T18:00:00Z', kp: 0, gScale: 0, gLabel: 'G0' }],
      forecastUnavailableBins: [],
    });
    expect(textOf(kp)).toContain('**Current Kp:** 0 (G0), 3-hour bin from 2026-11-29T12:00:00Z');
  });

  it('scopes the kp tool headline and gaps to window_days, and conditions to the whole feed', async () => {
    serve(
      JSON.stringify([
        { time_tag: '2026-11-27T09:00:00', Kp: 5, a_running: 40, station_count: 8 },
        { time_tag: '2026-11-27T12:00:00', Kp: null, a_running: null, station_count: null },
      ]),
    );

    // Both rows sit before the 1-day cutoff: nothing in the window has a value, and
    // the gap before the cutoff is not this window's to report.
    expect(structured(await runToolContract(getKpIndex, {}))).toMatchObject({
      observed: [],
      observedCount: 0,
      currentKp: null,
      currentGScale: null,
      auroraLatitude: null,
      currentKpTimeTag: null,
      kpUnavailableBins: [],
    });
    // A window that reaches back past both rows reports both.
    expect(structured(await runToolContract(getKpIndex, { window_days: 3 }))).toMatchObject({
      currentKp: 5,
      currentGScale: 1,
      currentKpTimeTag: '2026-11-27T09:00:00Z',
      kpUnavailableBins: ['2026-11-27T12:00:00Z'],
    });
    // get_conditions reads the whole observed feed.
    expect(structured(await runToolContract(getConditions, {}))).toMatchObject({
      currentKp: 5,
      currentKpTimeTag: '2026-11-27T09:00:00Z',
      kpUnavailableBins: ['2026-11-27T12:00:00Z'],
    });
  });
});
