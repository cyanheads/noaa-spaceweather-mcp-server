/**
 * @fileoverview Tests for the noaa_spaceweather_get_kp_index tool.
 * @module tests/tools/get-kp-index.tool.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  KpDailyIndicesResult,
  KpEstimated1mResult,
  KpForecast,
  KpObservation,
  KpOutlook,
} from '@/services/space-weather/types.js';

// Partial mock: stub the service accessor but keep the real `kpToGScale` export,
// which the tool now imports from this module (issue #11) and the G-scale
// assertions below rely on.
vi.mock('@/services/space-weather/space-weather-service.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/services/space-weather/space-weather-service.js')>();
  return {
    ...actual,
    getSpaceWeatherService: vi.fn(),
  };
});

import { getKpIndex } from '@/mcp-server/tools/definitions/get-kp-index.tool.js';
import { getSpaceWeatherService } from '@/services/space-weather/space-weather-service.js';

const mockGetSpaceWeatherService = vi.mocked(getSpaceWeatherService);

const ESTIMATED_1M_OK: KpEstimated1mResult = {
  status: 'available',
  observation: {
    timeTag: '2026-06-04T14:57:00Z',
    estimatedKp: 2.33,
    gScale: 0,
  },
};

/** Build Kp observation records spanning the last N hours. */
function makeObservations(
  count: number,
  baseKp = 3,
  source: KpObservation['source'] = 'noaa-planetary-k-index',
): KpObservation[] {
  const now = new Date();
  return Array.from({ length: count }, (_, i) => {
    const t = new Date(now.getTime() - (count - i) * 3 * 60 * 60 * 1000);
    const kp = baseKp + (i % 3);
    return {
      timeTag: t.toISOString(),
      kp,
      gScale: kp >= 5 ? 1 : 0,
      auroraLatitude:
        kp >= 5
          ? 'Aurora possible to ~60° geomagnetic latitude'
          : 'No significant aurora expected at mid-latitudes',
      aRunning: null,
      stationCount: 10,
      source,
    };
  });
}

function makeForecasts(): KpForecast[] {
  const now = new Date();
  return Array.from({ length: 8 }, (_, i) => ({
    timeTag: new Date(now.getTime() + i * 3 * 60 * 60 * 1000).toISOString(),
    kp: 2 + i * 0.5,
    observed: i === 0 ? 'observed' : 'predicted',
    noaaScale: i >= 2 ? 'G1' : null,
  }));
}

/** Build a mixed feed with past 'observed' + future 'estimated'/'predicted' entries (realistic SWPC shape). */
function makeMixedForecastFeed(): KpForecast[] {
  const now = new Date();
  // 5 past "observed" entries (these should be filtered out)
  const past = Array.from({ length: 5 }, (_, i) => ({
    timeTag: new Date(now.getTime() - (5 - i) * 3 * 60 * 60 * 1000).toISOString(),
    kp: 2,
    observed: 'observed' as string,
    noaaScale: null,
  }));
  // 2 "estimated" + 4 "predicted" forward entries (these should be kept)
  const forward = [
    {
      timeTag: new Date(now.getTime() + 1 * 3 * 60 * 60 * 1000).toISOString(),
      kp: 3,
      observed: 'estimated',
      noaaScale: null,
    },
    {
      timeTag: new Date(now.getTime() + 2 * 3 * 60 * 60 * 1000).toISOString(),
      kp: 4,
      observed: 'estimated',
      noaaScale: 'G0',
    },
    {
      timeTag: new Date(now.getTime() + 3 * 3 * 60 * 60 * 1000).toISOString(),
      kp: 5,
      observed: 'predicted',
      noaaScale: 'G1',
    },
    {
      timeTag: new Date(now.getTime() + 4 * 3 * 60 * 60 * 1000).toISOString(),
      kp: 2,
      observed: 'predicted',
      noaaScale: null,
    },
  ];
  return [...past, ...forward];
}

describe('getKpIndex', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    // Restore real timers after the fake-timer boundary test (#17).
    vi.useRealTimers();
  });

  it('returns observed + forecast within window_days=1 (default)', async () => {
    const observations = makeObservations(8, 3);
    const forecasts = makeForecasts();
    const svc = {
      getKpObserved: vi.fn().mockResolvedValue(observations),
      getKpForecast: vi.fn().mockResolvedValue(forecasts),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
      getKpDailyIndices: vi.fn(),
      getKpOutlook: vi.fn(),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getKpIndex.errors });
    const input = getKpIndex.input.parse({ window_days: 1 });
    const result = await getKpIndex.handler(input, ctx);

    expect(result.observed.length).toBeGreaterThan(0);
    // forecast[] excludes 'observed' entries — makeForecasts() has 1 observed entry,
    // so the result is forecasts.length - 1.
    const expectedForwardCount = forecasts.filter((f) => f.observed !== 'observed').length;
    expect(result.forecast).toHaveLength(expectedForwardCount);
    expect(result.currentKp).toBeGreaterThanOrEqual(0);
    expect(result.currentGScale).toBeGreaterThanOrEqual(0);
    expect(result.estimatedKp).toBe(2.33);
    expect(result.estimatedKpTimeTag).toBe('2026-06-04T14:57:00Z');
    expect(result.estimatedGScale).toBe(0);
    expect(result.outlook).toBeNull();
    expect(svc.getKpDailyIndices).not.toHaveBeenCalled();
    expect(svc.getKpOutlook).not.toHaveBeenCalled();
    expect(result.observedCount).toBe(result.observed.length);
    // gLabel must be derived from gScale, and every bin carries its source
    for (const r of result.observed) {
      expect(r.gLabel).toBe(`G${r.gScale}`);
      expect(r.source).toBe('noaa-planetary-k-index');
    }
  });

  it('extends window to 7 days without fetching daily geomagnetic indices', async () => {
    // Put observations spread over 7 days
    const observations: KpObservation[] = Array.from({ length: 56 }, (_, i) => {
      const t = new Date(Date.now() - i * 3 * 60 * 60 * 1000);
      return {
        timeTag: t.toISOString(),
        kp: 2,
        gScale: 0,
        auroraLatitude: 'No significant aurora expected at mid-latitudes',
        aRunning: null,
        stationCount: 10,
        source: 'noaa-planetary-k-index',
      };
    });
    const svc = {
      getKpObserved: vi.fn().mockResolvedValue(observations),
      getKpForecast: vi.fn().mockResolvedValue([]),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
      getKpDailyIndices: vi.fn(),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getKpIndex.errors });
    const input = getKpIndex.input.parse({ window_days: 7 });
    const result = await getKpIndex.handler(input, ctx);

    // Should return more observations for 7 days vs 1 day, with zero daily-file calls
    expect(result.observedCount).toBeGreaterThan(0);
    expect(result.observed.length).toBe(result.observedCount);
    expect(svc.getKpDailyIndices).not.toHaveBeenCalled();
  });

  it('forecast[] contains only forward-looking entries (estimated/predicted), not observed history (regression #7)', async () => {
    const observations = makeObservations(8, 3);
    const mixedFeed = makeMixedForecastFeed();
    const svc = {
      getKpObserved: vi.fn().mockResolvedValue(observations),
      getKpForecast: vi.fn().mockResolvedValue(mixedFeed),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getKpIndex.errors });
    const input = getKpIndex.input.parse({ window_days: 1 });
    const result = await getKpIndex.handler(input, ctx);

    // No "observed" status entries should be in the forecast array
    expect(result.forecast.every((f) => f.observed !== 'observed')).toBe(true);
    // Only the 4 forward-looking entries should remain (2 estimated + 2 predicted)
    expect(result.forecast).toHaveLength(4);
    // All forecast entries carry both G-scale representations
    for (const f of result.forecast) {
      expect(typeof f.gScale).toBe('number');
      expect(f.gLabel).toBe(`G${f.gScale}`);
      expect(f.noaaScale !== undefined).toBe(true); // noaaScale preserved (may be null)
    }
  });

  it('forecast[] gScale and gLabel are consistent with kp value (regression #7)', async () => {
    const observations = makeObservations(2, 2);
    const forecasts: KpForecast[] = [
      {
        timeTag: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(),
        kp: 5,
        observed: 'predicted',
        noaaScale: 'G1',
      },
      {
        timeTag: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(),
        kp: 7,
        observed: 'predicted',
        noaaScale: 'G3',
      },
      {
        timeTag: new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString(),
        kp: 9,
        observed: 'predicted',
        noaaScale: 'G5',
      },
    ];
    const svc = {
      getKpObserved: vi.fn().mockResolvedValue(observations),
      getKpForecast: vi.fn().mockResolvedValue(forecasts),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getKpIndex.errors });
    const input = getKpIndex.input.parse({ window_days: 1 });
    const result = await getKpIndex.handler(input, ctx);

    const [f1, f2, f3] = result.forecast;
    expect(f1!.gScale).toBe(1);
    expect(f1!.gLabel).toBe('G1');
    expect(f2!.gScale).toBe(3);
    expect(f2!.gLabel).toBe('G3');
    expect(f3!.gScale).toBe(5);
    expect(f3!.gLabel).toBe('G5');
  });

  it('labels SWPC minus-third forecast values with the G level SWPC itself assigns (#27)', async () => {
    // SWPC emits Kp in thirds and tags 4.67 as G1 in the same forecast record, via
    // noaa_scale. The derived gScale must agree with it rather than sit a level low.
    const thirds: [kp: number, noaaScale: string, gScale: number][] = [
      [4.33, 'G0', 0],
      [4.67, 'G1', 1],
      [5.33, 'G1', 1],
      [5.67, 'G2', 2],
      [6.67, 'G3', 3],
      [7.67, 'G4', 4],
      [8.67, 'G4', 4], // 9− is G4 per the NOAA scales page, not G5
      [9.0, 'G5', 5],
    ];
    const forecasts: KpForecast[] = thirds.map(([kp, noaaScale], i) => ({
      timeTag: new Date(Date.now() + (i + 1) * 3 * 60 * 60 * 1000).toISOString(),
      kp,
      observed: 'predicted',
      noaaScale,
    }));
    const svc = {
      getKpObserved: vi.fn().mockResolvedValue(makeObservations(2, 2)),
      getKpForecast: vi.fn().mockResolvedValue(forecasts),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getKpIndex.errors });
    const result = await getKpIndex.handler(getKpIndex.input.parse({ window_days: 1 }), ctx);

    expect(result.forecast.map((f) => [f.kp, f.gScale])).toEqual(
      thirds.map(([kp, , gScale]) => [kp, gScale]),
    );
    // The derived label now matches the scale SWPC states in the same record.
    expect(result.forecast.every((f) => f.gLabel === f.noaaScale)).toBe(true);
  });

  it('renders the corrected G-scale in content[] as well as structuredContent (#27)', async () => {
    const forecasts: KpForecast[] = [
      {
        timeTag: '2026-09-17T21:00:00Z',
        kp: 4.67,
        observed: 'estimated',
        noaaScale: 'G1',
      },
    ];
    const svc = {
      getKpObserved: vi.fn().mockResolvedValue(makeObservations(2, 2)),
      getKpForecast: vi.fn().mockResolvedValue(forecasts),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getKpIndex.errors });
    const result = await getKpIndex.handler(getKpIndex.input.parse({ window_days: 1 }), ctx);
    const text = (getKpIndex.format!(result)[0] as { text: string }).text;

    expect(text).toContain('Kp 4.67 | G-scale 1 (G1) (G1)');
  });

  it('rejects window_days out of range and non-boolean include_outlook via Zod validation', () => {
    // window_days is constrained to 1–30 by .min(1).max(30); Zod throws before the handler runs.
    expect(() => getKpIndex.input.parse({ window_days: 0 })).toThrow();
    expect(() => getKpIndex.input.parse({ window_days: 31 })).toThrow();
    expect(getKpIndex.input.parse({ window_days: 30 })).toEqual({
      window_days: 30,
      include_outlook: false,
    });
    expect(() => getKpIndex.input.parse({ include_outlook: 'yes' })).toThrow();
  });

  it('returns a null headline when no observation in the window has a value (#55)', async () => {
    // Both rows are older than the window; the gap among them is not this window's.
    const oldObservations: KpObservation[] = [
      {
        timeTag: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
        kp: 5,
        gScale: 1,
        auroraLatitude: 'Aurora possible to ~60° geomagnetic latitude',
        aRunning: null,
        stationCount: 10,
        source: 'noaa-planetary-k-index',
      },
      {
        timeTag: new Date(Date.now() - 9 * 24 * 60 * 60 * 1000).toISOString(),
        kp: null,
        gScale: null,
        auroraLatitude: null,
        aRunning: null,
        stationCount: null,
        source: 'noaa-planetary-k-index',
      },
    ];
    const svc = {
      getKpObserved: vi.fn().mockResolvedValue(oldObservations),
      getKpForecast: vi.fn().mockResolvedValue([]),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getKpIndex.errors });
    const input = getKpIndex.input.parse({ window_days: 1 });
    const result = await getKpIndex.handler(input, ctx);

    expect(result.observedCount).toBe(0);
    expect(result.currentKp).toBeNull();
    expect(result.currentGScale).toBeNull();
    expect(result.auroraLatitude).toBeNull();
    expect(result.currentKpTimeTag).toBeNull();
    expect(result.kpUnavailableBins).toEqual([]);
  });

  it('formats a headline with no value as unavailable, with every listed bin (#55)', () => {
    const output = getKpIndex.output.parse({
      observed: [],
      forecast: [],
      currentKp: null,
      currentGScale: null,
      auroraLatitude: null,
      currentKpTimeTag: null,
      estimatedKp: null,
      estimatedKpTimeTag: null,
      estimatedGScale: null,
      kpUnavailableBins: ['2026-06-04T09:00:00Z', '2026-06-04T12:00:00Z'],
      forecastUnavailableBins: ['2026-06-04T18:00:00Z'],
      observedCount: 0,
      outlook: null,
    });
    const text = (getKpIndex.format!(output)[0] as { text: string }).text;

    expect(text).toContain('**Current Kp:** unavailable\n');
    expect(text).toContain('**1-min Estimated Kp (provisional):** unavailable\n');
    // No Kp or G number and no aurora guidance stand in for the missing value.
    expect(text).not.toMatch(/Kp \d|G\d|\*\*Aurora:\*\*|aurora/);
    expect(text).toContain(
      '**Observed bins without a value:** 2026-06-04T09:00:00Z, 2026-06-04T12:00:00Z',
    );
    expect(text).toContain('**Forecast bins without a value:** 2026-06-04T18:00:00Z');
    expect(text).not.toContain('27-Day Outlook');
  });

  it('formats output with Kp header, provisional 1-min Kp, source tags, and both series', () => {
    const output = {
      observed: [
        {
          timeTag: '2026-06-04T12:00:00Z',
          kp: 5,
          gScale: 1,
          gLabel: 'G1',
          auroraLatitude: 'Aurora possible to ~60° geomagnetic latitude',
          source: 'noaa-planetary-k-index' as const,
        },
      ],
      forecast: [
        {
          timeTag: '2026-06-04T15:00:00Z',
          kp: 3,
          observed: 'predicted',
          noaaScale: null,
          gScale: 0,
          gLabel: 'G0',
        },
      ],
      currentKp: 5,
      currentGScale: 1,
      auroraLatitude: 'Aurora possible to ~60° geomagnetic latitude',
      currentKpTimeTag: '2026-06-04T12:00:00Z',
      estimatedKp: 5.67,
      estimatedKpTimeTag: '2026-06-04T14:57:00Z',
      estimatedGScale: 2,
      kpUnavailableBins: [],
      forecastUnavailableBins: [],
      observedCount: 1,
      outlook: null,
    };
    const blocks = getKpIndex.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('Kp 5');
    expect(text).toContain('G1');
    expect(text).toContain('[noaa-planetary-k-index]');
    expect(text).toContain('Forecast');
    expect(text).toContain('Aurora possible to ~60°');
    expect(text).toContain('**Current Kp:** 5 (G1), 3-hour bin from 2026-06-04T12:00:00Z');
    expect(text).toContain(
      '**1-min Estimated Kp (provisional):** 5.67 (G2), at 2026-06-04T14:57:00Z',
    );
    expect(text).not.toContain('bins without a value');
    expect(text).not.toContain('27-Day Outlook');
  });

  it('excludes an observed reading whose true time is just before the window cutoff, where string compare would wrongly include it (#17)', async () => {
    vi.useFakeTimers();
    // Cutoff carries ms (toISOString); real Kp timeTags never do. With now at .500,
    // the 1-day cutoff is 2026-06-23T05:00:00.500Z and a real 2026-06-23T05:00:00Z
    // reading is 500ms before it. Old string compare ('..00Z' >= '..00.500Z') → true
    // (wrong); epoch compare correctly excludes it.
    vi.setSystemTime(new Date('2026-06-24T05:00:00.500Z'));
    const boundaryTag = '2026-06-23T05:00:00Z'; // real no-ms shape, 500ms before the cutoff
    const insideTag = '2026-06-24T04:00:00Z'; // clearly within the 1-day window
    const observations: KpObservation[] = [
      {
        timeTag: boundaryTag,
        kp: 4,
        gScale: 0,
        auroraLatitude: 'No significant aurora expected at mid-latitudes',
        aRunning: null,
        stationCount: 8,
        source: 'noaa-planetary-k-index',
      },
      {
        timeTag: insideTag,
        kp: 5,
        gScale: 1,
        auroraLatitude: 'Aurora possible to ~60° geomagnetic latitude',
        aRunning: null,
        stationCount: 8,
        source: 'noaa-planetary-k-index',
      },
    ];
    const svc = {
      getKpObserved: vi.fn().mockResolvedValue(observations),
      getKpForecast: vi.fn().mockResolvedValue([]),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getKpIndex.errors });
    const input = getKpIndex.input.parse({ window_days: 1 });
    const result = await getKpIndex.handler(input, ctx);

    const times = result.observed.map((r) => r.timeTag);
    expect(times).not.toContain(boundaryTag); // excluded: true time is before the cutoff
    expect(times).toContain(insideTag);
    expect(result.observedCount).toBe(1);
    expect(result.currentKp).toBe(5); // latest in-window reading
  });
});

describe('getKpIndex 27-day outlook (#67) & extended 30-day history (#69) & 1-min Kp (#66)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-13T17:20:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const SAMPLE_OUTLOOK: KpOutlook = {
    issued: '2026-12-07T03:44:00Z',
    days: [
      { date: '2026-12-31', largestKp: 5, gScale: 1, apIndex: 20, f107Sfu: 125 },
      { date: '2027-01-01', largestKp: 3, gScale: 0, apIndex: 8, f107Sfu: 115 },
    ],
  };

  it('fetches and formats the 27-day outlook when include_outlook is true (#67)', async () => {
    const svc = {
      getKpObserved: vi.fn().mockResolvedValue(makeObservations(2, 2)),
      getKpForecast: vi.fn().mockResolvedValue([]),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
      getKpOutlook: vi.fn().mockResolvedValue(SAMPLE_OUTLOOK),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);
    const ctx = createMockContext({ errors: getKpIndex.errors });

    const result = getKpIndex.output.parse(
      await getKpIndex.handler(getKpIndex.input.parse({ include_outlook: true }), ctx),
    );
    expect(svc.getKpOutlook).toHaveBeenCalledTimes(1);
    expect(result.outlook).toEqual(SAMPLE_OUTLOOK);

    const text = (getKpIndex.format!(result)[0] as { text: string }).text;
    expect(text).toContain('### 27-Day Outlook');
    expect(text).toContain('_Issued 2026-12-07T03:44:00Z_');
    expect(text).toContain('2026-12-31: Largest Kp 5 (G1) | Ap 20 | F10.7 125 sfu');
    expect(text).toContain('2027-01-01: Largest Kp 3 (G0) | Ap 8 | F10.7 115 sfu');
  });

  it('formats outlook cleanly when issued is null (#67)', () => {
    const output = getKpIndex.output.parse({
      observed: [],
      forecast: [],
      currentKp: null,
      currentGScale: null,
      auroraLatitude: null,
      currentKpTimeTag: null,
      estimatedKp: null,
      estimatedKpTimeTag: null,
      estimatedGScale: null,
      kpUnavailableBins: [],
      forecastUnavailableBins: [],
      observedCount: 0,
      outlook: { issued: null, days: SAMPLE_OUTLOOK.days },
    });
    const text = (getKpIndex.format!(output)[0] as { text: string }).text;
    expect(text).toContain('### 27-Day Outlook');
    expect(text).toContain('_Issue time not stated in the product._');
  });

  it('merges strictly older daily bins before JSON bins for window_days > 7 and preserves source tags (#69)', async () => {
    const jsonObs: KpObservation[] = [
      {
        timeTag: '2026-12-06T00:00:00Z',
        kp: 3,
        gScale: 0,
        auroraLatitude: 'No significant aurora expected at mid-latitudes',
        aRunning: 12,
        stationCount: 8,
        source: 'noaa-planetary-k-index',
      },
      {
        timeTag: '2026-12-13T12:00:00Z',
        kp: 0,
        gScale: 0,
        auroraLatitude: 'No significant aurora expected at mid-latitudes',
        aRunning: 2,
        stationCount: 8,
        source: 'noaa-planetary-k-index',
      },
    ];
    const dailyResult: KpDailyIndicesResult = {
      status: 'available',
      observations: [
        // Before 15-day cutoff (2026-11-28T17:20:00Z) — must be sliced out
        {
          timeTag: '2026-11-20T00:00:00Z',
          kp: 2,
          gScale: 0,
          auroraLatitude: 'No significant aurora expected at mid-latitudes',
          aRunning: null,
          stationCount: null,
          source: 'daily-geomagnetic-indices',
        },
        // Inside 15-day window and strictly older than JSON — kept
        {
          timeTag: '2026-12-04T00:00:00Z',
          kp: 4.67,
          gScale: 1,
          auroraLatitude: 'Aurora possible to ~60° geomagnetic latitude',
          aRunning: null,
          stationCount: null,
          source: 'daily-geomagnetic-indices',
        },
        // Overlapping JSON earliest bin — skipped in favor of JSON
        {
          timeTag: '2026-12-06T00:00:00Z',
          kp: 9,
          gScale: 5,
          auroraLatitude: 'Aurora possible to ~40° geomagnetic latitude',
          aRunning: null,
          stationCount: null,
          source: 'daily-geomagnetic-indices',
        },
      ],
    };
    const svc = {
      getKpObserved: vi.fn().mockResolvedValue(jsonObs),
      getKpForecast: vi.fn().mockResolvedValue([]),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
      getKpDailyIndices: vi.fn().mockResolvedValue(dailyResult),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);
    const ctx = createMockContext({ errors: getKpIndex.errors });

    const result = getKpIndex.output.parse(
      await getKpIndex.handler(getKpIndex.input.parse({ window_days: 15 }), ctx),
    );
    expect(svc.getKpDailyIndices).toHaveBeenCalledTimes(1);
    expect(result.observed.map((r) => [r.timeTag, r.kp, r.gScale, r.source])).toEqual([
      ['2026-12-04T00:00:00Z', 4.67, 1, 'daily-geomagnetic-indices'],
      ['2026-12-06T00:00:00Z', 3, 0, 'noaa-planetary-k-index'],
      ['2026-12-13T12:00:00Z', 0, 0, 'noaa-planetary-k-index'],
    ]);
    const text = (getKpIndex.format!(result)[0] as { text: string }).text;
    expect(text).toContain('[daily-geomagnetic-indices]');
    expect(text).toContain('[noaa-planetary-k-index]');
  });

  it('composes 1-minute and daily-indices degradation notices into one ctx.enrich.notice call (#66, #69)', async () => {
    const jsonObs: KpObservation[] = [
      {
        timeTag: '2026-12-06T00:00:00Z',
        kp: 2,
        gScale: 0,
        auroraLatitude: 'No significant aurora expected at mid-latitudes',
        aRunning: 7,
        stationCount: 8,
        source: 'noaa-planetary-k-index',
      },
    ];
    const svc = {
      getKpObserved: vi.fn().mockResolvedValue(jsonObs),
      getKpForecast: vi.fn().mockResolvedValue([]),
      getKpEstimated1m: vi
        .fn()
        .mockResolvedValue({ status: 'unavailable', reason: 'feed_unavailable' }),
      getKpDailyIndices: vi.fn().mockResolvedValue({ status: 'unavailable', reason: 'feed_moved' }),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);
    const ctx = createMockContext({ errors: getKpIndex.errors });
    const noticeSpy = vi.spyOn(ctx.enrich, 'notice');

    const result = await getKpIndex.handler(getKpIndex.input.parse({ window_days: 30 }), ctx);

    expect(result.estimatedKp).toBeNull();
    expect(result.observed).toHaveLength(1);
    expect(noticeSpy).toHaveBeenCalledTimes(1);
    const combined = noticeSpy.mock.calls[0]?.[0] ?? '';
    expect(combined).toContain('Provisional 1-minute estimated Kp is unavailable');
    expect(combined).toContain('Retry in 30–60 seconds');
    expect(combined).toContain(
      '2026-11-13T18:00:00Z to 2026-12-05T21:00:00Z, 2026-12-06T03:00:00Z to 2026-12-13T09:00:00Z',
    );
    expect(combined).toContain('Retrying will not help');
  });
});

/**
 * The observed window is elapsed time from the clock, so a DST transition in the
 * process zone (America/Los_Angeles, pinned in vitest.config.ts) changes neither its
 * length nor its inclusive edge (#58).
 */
describe('getKpIndex window across daylight-saving transitions (#58)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** The observed time tags the tool keeps from `tags` at `now`, plus the rendered text. */
  async function windowAt(now: string, windowDays: number, tags: string[]) {
    vi.setSystemTime(new Date(now));
    const observations: KpObservation[] = tags.map((timeTag) => ({
      timeTag,
      kp: 2,
      gScale: 0,
      auroraLatitude: 'No significant aurora expected at mid-latitudes',
      aRunning: null,
      stationCount: 8,
      source: 'noaa-planetary-k-index',
    }));
    mockGetSpaceWeatherService.mockReturnValue({
      getKpObserved: vi.fn().mockResolvedValue(observations),
      getKpForecast: vi.fn().mockResolvedValue([]),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
    } as never);
    const result = await getKpIndex.handler(
      getKpIndex.input.parse({ window_days: windowDays }),
      createMockContext({ errors: getKpIndex.errors }),
    );
    const text = (getKpIndex.format!(result)[0] as { text: string }).text;
    return { kept: result.observed.map((r) => r.timeTag), text };
  }

  it('runs in a DST-observing zone, pinned in vitest.config.ts', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('America/Los_Angeles');
    expect(new Date('2026-01-15T12:00:00Z').getTimezoneOffset()).toBe(480); // PST
    expect(new Date('2026-07-15T12:00:00Z').getTimezoneOffset()).toBe(420); // PDT
  });

  it('drops a bin 24.5 hours old just after a fall-back transition', async () => {
    // 09:30Z on 2026-11-01 is 01:30 PST, 30 minutes after the clocks fell back; one
    // local-calendar day earlier is 01:30 PDT, which would make a 25-hour window.
    const { kept, text } = await windowAt('2026-11-01T09:30:00Z', 1, [
      '2026-10-31T09:00:00Z',
      '2026-10-31T12:00:00Z',
    ]);
    expect(kept).toEqual(['2026-10-31T12:00:00Z']);
    expect(text).not.toContain('2026-10-31T09:00:00Z');
    expect(text).toContain('2026-10-31T12:00:00Z');
  });

  it('keeps a bin exactly 24 hours old just after a spring-forward transition', async () => {
    // 12:00Z on 2026-03-08 is 05:00 PDT; one local-calendar day earlier is 05:00 PST,
    // which would make a 23-hour window.
    const { kept, text } = await windowAt('2026-03-08T12:00:00Z', 1, [
      '2026-03-07T09:00:00Z',
      '2026-03-07T12:00:00Z',
      '2026-03-08T09:00:00Z',
    ]);
    expect(kept).toEqual(['2026-03-07T12:00:00Z', '2026-03-08T09:00:00Z']);
    expect(text).toContain('2026-03-07T12:00:00Z');
  });

  it('measures a 7-day window spanning a fall-back transition as 168 hours', async () => {
    const { kept } = await windowAt('2026-11-05T09:30:00Z', 7, [
      '2026-10-29T09:00:00Z',
      '2026-10-29T12:00:00Z',
    ]);
    expect(kept).toEqual(['2026-10-29T12:00:00Z']);
  });

  it('keeps the same 24-hour window on a day with no transition (control)', async () => {
    const { kept } = await windowAt('2026-06-24T06:00:00Z', 1, [
      '2026-06-23T03:00:00Z',
      '2026-06-23T06:00:00Z',
      '2026-06-24T03:00:00Z',
    ]);
    expect(kept).toEqual(['2026-06-23T06:00:00Z', '2026-06-24T03:00:00Z']);
  });
});
