/**
 * @fileoverview Tests for the noaa_spaceweather_get_conditions tool.
 * @module tests/tools/get-conditions.tool.test
 */

import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  KpEstimated1mResult,
  KpObservation,
  NoaaScalesData,
} from '@/services/space-weather/types.js';

// Must be hoisted before any imports that reference the service module
vi.mock('@/services/space-weather/space-weather-service.js', () => ({
  getSpaceWeatherService: vi.fn(),
}));

import { getConditions } from '@/mcp-server/tools/definitions/get-conditions.tool.js';
import { getSpaceWeatherService } from '@/services/space-weather/space-weather-service.js';

const mockGetSpaceWeatherService = vi.mocked(getSpaceWeatherService);

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-04T15:00:00Z') }));
afterEach(() => vi.useRealTimers());

function makeScalesData(gScale = 0, rScale = 0, sScale = 0): NoaaScalesData {
  const makeEntry = (cat: 'G' | 'R' | 'S', scale: number) => ({
    category: cat,
    scale,
    text: scale === 0 ? '' : scale === 1 ? 'Minor' : 'Moderate',
    minorProb: null,
    majorProb: null,
  });
  // Forecast R/S mirror the live feed: no level, a probability instead.
  const forecastEntry = (cat: 'R' | 'S', minorProb: number | null, majorProb: number | null) => ({
    category: cat,
    scale: null,
    text: null,
    minorProb,
    majorProb,
  });
  const period = (date: string) => ({
    date,
    time: '15:00:00',
    observedAt: `${date}T15:00:00Z`,
    G: makeEntry('G', gScale),
    R: makeEntry('R', rScale),
    S: makeEntry('S', sScale),
  });
  const forecastPeriod = (date: string) => ({
    date,
    time: '00:00:00',
    observedAt: `${date}T00:00:00Z`,
    G: makeEntry('G', gScale),
    R: forecastEntry('R', 5, 1),
    S: forecastEntry('S', 1, null),
  });
  return {
    yesterday: null,
    today: period('2026-06-04'),
    forecast: [forecastPeriod('2026-06-05'), forecastPeriod('2026-06-06')],
  };
}

const ESTIMATED_1M_OK: KpEstimated1mResult = {
  status: 'available',
  observation: {
    timeTag: '2026-06-04T14:57:00Z',
    estimatedKp: 2.33,
    gScale: 0,
  },
};

function makeKpObservations(kp = 0): KpObservation[] {
  return [
    {
      timeTag: '2026-06-04T12:00:00Z',
      kp,
      gScale: kp >= 5 ? 1 : 0,
      auroraLatitude:
        kp >= 5
          ? 'Aurora possible to ~60° geomagnetic latitude'
          : 'No significant aurora expected at mid-latitudes',
      aRunning: null,
      stationCount: 12,
      source: 'noaa-planetary-k-index',
    },
  ];
}

describe('getConditions', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('returns quiet-conditions snapshot when no storms active', async () => {
    const svc = {
      getNoaaScales: vi.fn().mockResolvedValue(makeScalesData()),
      getKpObserved: vi.fn().mockResolvedValue(makeKpObservations(1)),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
      getForecastDiscussion: vi.fn(),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getConditions.errors });
    const input = getConditions.input.parse({});
    const result = await getConditions.handler(input, ctx);

    expect(result.currentKp).toBe(1);
    expect(result.currentGScale).toBe(0);
    expect(result.estimatedKp).toBe(2.33);
    expect(result.estimatedKpTimeTag).toBe('2026-06-04T14:57:00Z');
    expect(result.estimatedGScale).toBe(0);
    expect(result.summary).toBe('Quiet conditions — no significant storms active.');
    expect(result.today.G.scale).toBe(0);
    expect(result.today.R.scale).toBe(0);
    expect(result.today.S.scale).toBe(0);
    expect(result.forecast).toHaveLength(2);
    expect(result.observedAt).toBe('2026-06-04T15:00:00Z');
    // Forecast R/S carry the probabilities SWPC issued and claim no level.
    expect(result.forecast[0]!.R.scale).toBeNull();
    expect(result.forecast[0]!.R.label).toBeNull();
    expect(result.forecast[0]!.R.minorProbPercent).toBe(5);
    expect(result.forecast[0]!.R.majorProbPercent).toBe(1);
    expect(result.forecast[0]!.S.scale).toBeNull();
    expect(result.forecast[0]!.S.probPercent).toBe(1);
    // Not requested, so the discussion product was never fetched.
    expect(result.discussion).toBeNull();
    expect(svc.getForecastDiscussion).not.toHaveBeenCalled();
  });

  it('builds storm summary when G-scale and R-scale are active', async () => {
    const svc = {
      getNoaaScales: vi.fn().mockResolvedValue(makeScalesData(2, 1, 0)),
      getKpObserved: vi.fn().mockResolvedValue(makeKpObservations(6)),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getConditions.errors });
    const input = getConditions.input.parse({});
    const result = await getConditions.handler(input, ctx);

    expect(result.summary).toMatch(/G2/);
    expect(result.summary).toMatch(/R1/);
    expect(result.summary).toMatch(/in progress/);
    expect(result.today.G.scale).toBe(2);
    expect(result.today.G.label).toBe('G2');
  });

  it('returns a null Kp headline when the observed feed is empty (#55)', async () => {
    const svc = {
      getNoaaScales: vi.fn().mockResolvedValue(makeScalesData()),
      getKpObserved: vi.fn().mockResolvedValue([]),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getConditions.errors });
    const input = getConditions.input.parse({});
    const result = await getConditions.handler(input, ctx);

    expect(result.currentKp).toBeNull();
    expect(result.currentGScale).toBeNull();
    expect(result.auroraLatitude).toBeNull();
    expect(result.currentKpTimeTag).toBeNull();
    expect(result.kpUnavailableBins).toEqual([]);
    // The scale-built summary never reads Kp.
    expect(result.summary).toBe('Quiet conditions — no significant storms active.');
  });

  it('formats the Kp headline with its bin, or as unavailable, and every gap (#55)', () => {
    const base = getConditions.output.parse({
      observedAt: '2026-06-04T15:00:00Z',
      currentKp: 6,
      currentGScale: 2,
      auroraLatitude: 'Aurora possible to ~55° geomagnetic latitude',
      currentKpTimeTag: '2026-06-04T09:00:00Z',
      estimatedKp: 5.67,
      estimatedKpTimeTag: '2026-06-04T14:57:00Z',
      estimatedGScale: 2,
      kpUnavailableBins: ['2026-06-04T12:00:00Z'],
      yesterday: null,
      today: {
        G: { scale: 2, text: 'Moderate', label: 'G2' },
        R: { scale: 0, text: '', label: 'R0' },
        S: { scale: 0, text: '', label: 'S0' },
      },
      forecast: [],
      summary: 'G2 moderate geomagnetic storm in progress.',
      discussion: null,
    });
    const textFor = (result: typeof base) =>
      (getConditions.format!(result)[0] as { text: string }).text;

    const measured = textFor(base);
    expect(measured).toContain(
      '**Current Kp:** 6 (3-hour bin from 2026-06-04T09:00:00Z) | **G-scale:** 2 — Aurora possible to \\~55° geomagnetic latitude',
    );
    expect(measured).toContain('**Observed Kp bins without a value:** 2026-06-04T12:00:00Z');

    const unavailable = textFor({
      ...base,
      currentKp: null,
      currentGScale: null,
      auroraLatitude: null,
      currentKpTimeTag: null,
      kpUnavailableBins: [],
    });
    expect(unavailable).toContain('**Current Kp:** unavailable\n');
    expect(unavailable).not.toContain('**G-scale:**');
    expect(unavailable).not.toContain('Aurora possible');
    expect(unavailable).not.toContain('bins without a value');
  });

  it('formats output with all required sections', () => {
    const result = {
      observedAt: '2026-06-04T15:00:00Z',
      currentKp: 3,
      currentGScale: 0,
      auroraLatitude: 'No significant aurora expected at mid-latitudes',
      currentKpTimeTag: '2026-06-04T12:00:00Z',
      estimatedKp: 2.33,
      estimatedKpTimeTag: '2026-06-04T14:57:00Z',
      estimatedGScale: 0,
      kpUnavailableBins: [],
      yesterday: null,
      today: {
        G: { scale: 0, text: '', label: 'G0' },
        R: { scale: 0, text: '', label: 'R0' },
        S: { scale: 0, text: '', label: 'S0' },
      },
      forecast: [
        {
          date: '2026-06-05',
          G: { scale: 1, text: 'Minor', label: 'G1' },
          R: { scale: null, text: null, label: null, minorProbPercent: 5, majorProbPercent: 1 },
          S: { scale: null, text: null, label: null, probPercent: 1 },
        },
      ],
      summary: 'Quiet conditions — no significant storms active.',
      discussion: null,
    };
    const blocks = getConditions.format!(result);
    expect(blocks[0]!.type).toBe('text');
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('2026-06-04T15:00:00Z');
    expect(text).toContain('Quiet conditions');
    expect(text).toContain('G0');
    expect(text).toContain('3-Day Forecast');
    expect(text).toContain('G1');
    expect(text).toContain('R: 5% R1–R2, 1% R3+');
    expect(text).toContain('S: 1% S1+');
    // Total over a null discussion — no section is emitted for it.
    expect(text).not.toContain('Forecast Discussion');
  });

  it('renders an issued descriptor as written and only an absent one as "—" (#5, #61)', () => {
    const result = {
      observedAt: '2026-06-04T15:00:00Z',
      currentKp: 0,
      currentGScale: 0,
      auroraLatitude: 'No significant aurora expected at mid-latitudes',
      currentKpTimeTag: '2026-06-04T12:00:00Z',
      estimatedKp: null,
      estimatedKpTimeTag: null,
      estimatedGScale: null,
      kpUnavailableBins: [],
      yesterday: {
        date: '2026-06-03',
        G: { scale: 1, text: null, label: 'G1' }, // an issued level with no descriptor
        R: { scale: 0, text: 'none', label: 'R0' },
        S: { scale: 0, text: 'none', label: 'S0' },
      },
      today: {
        G: { scale: 0, text: 'none', label: 'G0' }, // NOAA feed literal
        R: { scale: 0, text: '', label: 'R0' }, // empty string fallback
        S: { scale: 0, text: 'None', label: 'S0' }, // capitalised variant
      },
      forecast: [
        {
          date: '2026-06-05',
          G: { scale: 0, text: 'none', label: 'G0' },
          // A forecast day SWPC issued nothing at all for.
          R: {
            scale: null,
            text: null,
            label: null,
            minorProbPercent: null,
            majorProbPercent: null,
          },
          S: { scale: null, text: null, label: null, probPercent: null },
        },
      ],
      summary: 'Quiet conditions — no significant storms active.',
      discussion: null,
    };
    const blocks = getConditions.format!(result);
    const text = (blocks[0] as { text: string }).text;

    expect(text).toContain('**Geomagnetic (G):** G0 (scale 0) none');
    expect(text).toContain('**Radio Blackout (R):** R0 (scale 0) —');
    expect(text).toContain('**Solar Radiation (S):** S0 (scale 0) None');
    expect(text).toContain('**Geomagnetic (G):** G1 (scale 1) —');
    expect(text).toContain('**Radio Blackout (R):** R0 (scale 0) none');
    // A forecast day with no level and no probability reads as unknown, not level 0.
    expect(text).toContain('**2026-06-05:** G0 (scale 0) none | R: — | S: —');
  });

  it.each([
    ['none', 'R: R0 (scale 0) none · 5% R1–R2, 1% R3+', 'S: S0 (scale 0) none · 1% S1+'],
    ['None', 'R: R0 (scale 0) None · 5% R1–R2, 1% R3+', 'S: S0 (scale 0) None · 1% S1+'],
    ['', 'R: R0 (scale 0) · 5% R1–R2, 1% R3+', 'S: S0 (scale 0) · 1% S1+'],
    [null, 'R: R0 (scale 0) · 5% R1–R2, 1% R3+', 'S: S0 (scale 0) · 1% S1+'],
  ])(
    'renders an issued forecast R/S descriptor %j as written, an absent one as nothing (#61)',
    (descriptor, rCell, sCell) => {
      const result = {
        observedAt: '2026-06-04T15:00:00Z',
        currentKp: 0,
        currentGScale: 0,
        auroraLatitude: 'No significant aurora expected at mid-latitudes',
        currentKpTimeTag: '2026-06-04T12:00:00Z',
        estimatedKp: null,
        estimatedKpTimeTag: null,
        estimatedGScale: null,
        kpUnavailableBins: [],
        yesterday: null,
        today: {
          G: { scale: 0, text: 'none', label: 'G0' },
          R: { scale: 0, text: 'none', label: 'R0' },
          S: { scale: 0, text: 'none', label: 'S0' },
        },
        forecast: [
          {
            date: '2026-06-05',
            G: { scale: 0, text: 'none', label: 'G0' },
            R: {
              scale: 0,
              text: descriptor,
              label: 'R0',
              minorProbPercent: 5,
              majorProbPercent: 1,
            },
            S: { scale: 0, text: descriptor, label: 'S0', probPercent: 1 },
          },
        ],
        summary: 'Quiet conditions — no significant storms active.',
        discussion: null,
      };
      const text = (getConditions.format!(result)[0] as { text: string }).text;

      expect(text).toContain(`**2026-06-05:** G0 (scale 0) none | ${rCell} | ${sCell}`);
    },
  );

  it('includes forecast storm in summary when current conditions are quiet (issue #2)', async () => {
    // Today is quiet, but G3 forecast for the next day
    const scalesWithForecast: import('@/services/space-weather/types.js').NoaaScalesData = {
      yesterday: null,
      today: {
        date: '2026-06-04',
        time: '15:00:00',
        observedAt: '2026-06-04T15:00:00Z',
        G: { category: 'G', scale: 0, text: '', minorProb: null, majorProb: null },
        R: { category: 'R', scale: 0, text: '', minorProb: null, majorProb: null },
        S: { category: 'S', scale: 0, text: '', minorProb: null, majorProb: null },
      },
      forecast: [
        {
          date: '2026-06-05',
          time: '00:00:00',
          observedAt: '2026-06-05T00:00:00Z',
          G: { category: 'G', scale: 3, text: 'Strong', minorProb: 60, majorProb: null },
          R: { category: 'R', scale: null, text: null, minorProb: 25, majorProb: 5 },
          S: { category: 'S', scale: null, text: null, minorProb: 10, majorProb: null },
        },
      ],
    };
    const svc = {
      getNoaaScales: vi.fn().mockResolvedValue(scalesWithForecast),
      getKpObserved: vi.fn().mockResolvedValue(makeKpObservations(1)),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getConditions.errors });
    const input = getConditions.input.parse({});
    const result = await getConditions.handler(input, ctx);

    expect(result.summary).toMatch(/Quiet now/);
    expect(result.summary).toMatch(/G3/);
    expect(result.summary).toMatch(/2026-06-05/);
  });
});

/**
 * The live `noaa-scales.json` shape for a forecast period: SWPC issues no R/S level
 * for a future day, so `Scale`/`Text` are null and the probability fields carry the
 * forecast instead. Key "1" repeats key "0"'s DateStamp — the series opens on today.
 */
function makeProbabilityForecastScales(): NoaaScalesData {
  const observed = (category: 'G' | 'R' | 'S') => ({
    category,
    scale: 0,
    text: 'none',
    minorProb: null,
    majorProb: null,
  });
  return {
    yesterday: null,
    today: {
      date: '2026-09-17',
      time: '17:13:00',
      observedAt: '2026-09-17T17:13:00Z',
      G: observed('G'),
      R: observed('R'),
      S: observed('S'),
    },
    forecast: [
      {
        date: '2026-09-17',
        time: '17:13:00',
        observedAt: '2026-09-17T17:13:00Z',
        G: { category: 'G', scale: 1, text: 'minor', minorProb: null, majorProb: null },
        R: { category: 'R', scale: null, text: null, minorProb: 5, majorProb: 1 },
        S: { category: 'S', scale: null, text: null, minorProb: 1, majorProb: null },
      },
      {
        date: '2026-09-18',
        time: '00:00:00',
        observedAt: '2026-09-18T00:00:00Z',
        G: { category: 'G', scale: 0, text: 'none', minorProb: null, majorProb: null },
        R: { category: 'R', scale: null, text: null, minorProb: 5, majorProb: 1 },
        S: { category: 'S', scale: null, text: null, minorProb: 1, majorProb: null },
      },
      {
        date: '2026-09-19',
        time: '00:00:00',
        observedAt: '2026-09-19T00:00:00Z',
        G: { category: 'G', scale: 0, text: 'none', minorProb: null, majorProb: null },
        R: { category: 'R', scale: null, text: null, minorProb: null, majorProb: null },
        S: { category: 'S', scale: null, text: null, minorProb: null, majorProb: null },
      },
    ],
  };
}

describe('getConditions forecast R/S probabilities (#23)', () => {
  beforeEach(() => {
    vi.setSystemTime(new Date('2026-09-17T17:13:00Z'));
    vi.resetAllMocks();
  });

  async function run() {
    const svc = {
      getNoaaScales: vi.fn().mockResolvedValue(makeProbabilityForecastScales()),
      getKpObserved: vi.fn().mockResolvedValue(makeKpObservations(1)),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);
    const ctx = createMockContext({ errors: getConditions.errors });
    return getConditions.handler(getConditions.input.parse({}), ctx);
  }

  it('reports a null R/S scale and the issued probabilities in structuredContent', async () => {
    const result = await run();

    expect(result.forecast[0]!.R).toEqual({
      scale: null,
      text: null,
      label: null,
      minorProbPercent: 5,
      majorProbPercent: 1,
    });
    expect(result.forecast[0]!.S).toEqual({
      scale: null,
      text: null,
      label: null,
      probPercent: 1,
    });
    // G keeps its existing shape — it carries a real forecast level.
    expect(result.forecast[0]!.G).toEqual({ scale: 1, text: 'minor', label: 'G1' });
  });

  it('carries the probabilities on every forecast day, not only the first', async () => {
    const result = await run();

    expect(result.forecast).toHaveLength(3);
    expect(result.forecast[1]!.R.minorProbPercent).toBe(5);
    expect(result.forecast[1]!.S.probPercent).toBe(1);
    // Day three has neither a scale nor a probability upstream.
    expect(result.forecast[2]!.R.minorProbPercent).toBeNull();
    expect(result.forecast[2]!.R.scale).toBeNull();
    expect(result.forecast[2]!.S.probPercent).toBeNull();
  });

  it('emits observedAt as ISO 8601 UTC', async () => {
    const result = await run();

    expect(result.observedAt).toBe('2026-09-17T17:13:00Z');
  });

  it('says "today" rather than naming today as a future forecast day', async () => {
    const result = await run();

    expect(result.summary).toMatch(/Quiet now/);
    expect(result.summary).toMatch(/G1/);
    expect(result.summary).toMatch(/today/i);
    expect(result.summary).not.toContain('2026-09-17');
  });

  it('renders every non-null probability in format output', async () => {
    const result = await run();
    const text = (getConditions.format!(result)[0] as { text: string }).text;

    expect(text).toContain('2026-09-17T17:13:00Z');
    expect(text).toContain('R: 5% R1–R2, 1% R3+');
    expect(text).toContain('S: 1% S1+');
  });

  it('never claims a forecast R/S level upstream left null', async () => {
    const result = await run();
    const text = (getConditions.format!(result)[0] as { text: string }).text;
    // Scoped to the forecast block — today's observed R0/S0 are a real level 0.
    const forecastBlock = text.slice(text.indexOf('### 3-Day Forecast'));

    expect(forecastBlock).not.toContain('R0');
    expect(forecastBlock).not.toContain('S0');
    // Day three: upstream issued neither a level nor a probability for R or S.
    expect(forecastBlock).toContain('R: — | S: —');
    // G does carry a real forecast level and still renders one.
    expect(forecastBlock).toContain('G1 (scale 1)');
  });

  it('renders a day carrying both a level and a probability', async () => {
    const result = await run();
    result.forecast[0]!.R = {
      scale: 1,
      text: 'minor',
      label: 'R1',
      minorProbPercent: 30,
      majorProbPercent: 5,
    };
    const text = (getConditions.format!(result)[0] as { text: string }).text;

    // Both halves render — gating the probabilities on a null level would hide them.
    expect(text).toContain('R: R1 (scale 1) minor · 30% R1–R2, 5% R3+');
  });
});

describe('NOAA observation freshness', () => {
  async function snapshot(stamp: string, g = 2, missingKp = false) {
    const scales = makeProbabilityForecastScales();
    scales.today.observedAt = stamp;
    scales.today.G = makeScalesData(g).today.G;
    mockGetSpaceWeatherService.mockReturnValue({
      getNoaaScales: vi.fn().mockResolvedValue(scales),
      getKpObserved: vi.fn().mockResolvedValue(makeKpObservations(1)),
      getKpEstimated1m: vi
        .fn()
        .mockResolvedValue(missingKp ? { status: 'empty' } : ESTIMATED_1M_OK),
    } as never);
    return runToolContract(getConditions, {});
  }
  it('gives dated outlooks across UTC midnight even at exactly one hour', async () => {
    vi.setSystemTime(new Date('2026-09-18T00:55:00Z'));
    const response = await snapshot('2026-09-17T23:55:00Z');
    expect(response.structuredContent).not.toHaveProperty('notice');
    expect(response.structuredContent).toMatchObject({
      summary:
        'G2 moderate geomagnetic storm in progress. G1 minor geomagnetic storm forecast for 2026-09-17.',
    });
    expect(response.content[0]).toMatchObject({
      text: expect.stringContaining('3-Day Forecast (starts 2026-09-17)'),
    });
  });
  it.each([0, 2])('dates old G%i readings and composes both notices', async (g) => {
    vi.setSystemTime(new Date('2026-09-19T17:15:00Z'));
    const response = await snapshot('2026-09-17T17:13:00Z', g, true);
    expect(response.structuredContent).toMatchObject({
      summary: expect.stringMatching(/^2026-09-17T17:13:00Z.*(Quiet|G2).*forecast for 2026-09-17/),
      notice: expect.stringMatching(/2882 minutes old.*Provisional/),
    });
    expect(response.content).toMatchObject([
      { text: expect.stringContaining('2026-09-17T17:13:00Z') },
      { text: expect.stringMatching(/2882 minutes old.*Provisional/) },
    ]);
    expect(JSON.stringify(response)).not.toMatch(/in progress|Quiet now|starts today/);
  });
  it('warns one millisecond past one hour', async () => {
    vi.setSystemTime(new Date('2026-09-17T18:13:00.001Z'));
    const response = await snapshot('2026-09-17T17:13:00Z');
    expect(response.structuredContent).toMatchObject({
      notice: expect.stringContaining('minutes old'),
    });
  });
  it.each(['', 'bad', '2026-02-30T03:00:00Z'])('leaves freshness unknown for %j', async (time) => {
    const response = await snapshot(time);
    expect(response.structuredContent).toMatchObject({
      summary: expect.stringContaining('G2'),
      notice: expect.stringContaining('unknown'),
    });
    expect(JSON.stringify(response)).not.toMatch(/in progress|Quiet now|minutes old|starts today/);
  });
});

describe('getConditions unissued levels (#47)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  function runWith(scales: NoaaScalesData) {
    mockGetSpaceWeatherService.mockReturnValue({
      getNoaaScales: vi.fn().mockResolvedValue(scales),
      getKpObserved: vi.fn().mockResolvedValue(makeKpObservations(1)),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
    } as never);
    const ctx = createMockContext({ errors: getConditions.errors });
    return getConditions.handler(getConditions.input.parse({}), ctx);
  }

  it.each(['G', 'R', 'S'] as const)(
    'never substitutes level zero for an unissued latest %s level',
    async (category) => {
      const scales = makeScalesData();
      scales.today[category] = { ...scales.today[category], scale: null, text: null };

      const result = getConditions.output.parse(await runWith(scales));
      expect(result.today[category]).toEqual({ scale: null, text: null, label: null });
      expect(result.summary).toBe('Latest NOAA scale observations are incomplete.');
    },
  );

  it('keeps a wholly unissued latest period distinct from quiet conditions', async () => {
    const scales = makeScalesData();
    for (const category of ['G', 'R', 'S'] as const) {
      scales.today[category] = { ...scales.today[category], scale: null, text: null };
    }

    const result = await runWith(scales);
    expect(result.summary).toBe('Latest NOAA scale observations are unavailable.');
    expect(getConditions.format!(result)[0]).toMatchObject({
      text: expect.stringContaining(result.summary),
    });
  });

  it('reports known active storms and an issued forecast alongside partial observations', async () => {
    const scales = makeScalesData(0, 1, 0);
    scales.today.G = { ...scales.today.G, scale: null, text: null };
    scales.forecast[1]!.G = { ...scales.forecast[1]!.G, scale: 2, text: 'moderate' };

    const result = await runWith(scales);
    expect(result.summary).toBe(
      'R1 minor radio blackout in progress. Latest NOAA scale observations are incomplete. G2 moderate geomagnetic storm forecast for 2026-06-06.',
    );
    expect(getConditions.format!(result)[0]).toMatchObject({
      text: expect.stringContaining(result.summary),
    });
  });
});

/**
 * The maxima period as the service hands it over. Its `time` is the feed's
 * generation clock — the same "22:38:00" key "0" carries on a live draw — so a value
 * derived from it would be a fabricated observation time.
 */
function makeYesterdayPeriod(): NonNullable<NoaaScalesData['yesterday']> {
  return {
    date: '2026-06-03',
    time: '22:38:00',
    observedAt: '2026-06-03T22:38:00Z',
    G: { category: 'G', scale: 2, text: 'moderate', minorProb: null, majorProb: null },
    R: { category: 'R', scale: 1, text: 'minor', minorProb: null, majorProb: null },
    S: { category: 'S', scale: 0, text: 'none', minorProb: null, majorProb: null },
  };
}

describe('getConditions yesterday (#34)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  function runWith(yesterday: NoaaScalesData['yesterday']) {
    mockGetSpaceWeatherService.mockReturnValue({
      getNoaaScales: vi.fn().mockResolvedValue({ ...makeScalesData(), yesterday }),
      getKpObserved: vi.fn().mockResolvedValue(makeKpObservations(1)),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
    } as never);
    const ctx = createMockContext({ errors: getConditions.errors });
    return getConditions.handler(getConditions.input.parse({}), ctx);
  }

  /** The maxima section of the rendered text, up to the latest levels. */
  function yesterdaySection(text: string): string {
    return text.slice(
      text.indexOf('### 24-Hour Observed Maxima'),
      text.indexOf('### Latest Observed'),
    );
  }

  it('reports the rolling 24-hour maxima and their date stamp', async () => {
    const result = await runWith(makeYesterdayPeriod());

    expect(result.yesterday).toEqual({
      date: '2026-06-03',
      G: { scale: 2, text: 'moderate', label: 'G2' },
      R: { scale: 1, text: 'minor', label: 'R1' },
      S: { scale: 0, text: 'none', label: 'S0' },
    });
    expect(getConditions.output.parse(result).yesterday).toEqual(result.yesterday);
    // Today is untouched by the extra period.
    expect(result.today.G.label).toBe('G0');
  });

  it('renders every 24-hour maximum in content[]', async () => {
    const result = await runWith(makeYesterdayPeriod());
    const section = yesterdaySection((getConditions.format!(result)[0] as { text: string }).text);

    expect(section).toContain('### 24-Hour Observed Maxima\n');
    expect(section).toContain('**SWPC date stamp:** 2026-06-03');
    expect(section).toContain('**Geomagnetic (G):** G2 (scale 2) moderate');
    expect(section).toContain('**Radio Blackout (R):** R1 (scale 1) minor');
    // SWPC's issued "none" descriptor renders as written (#61).
    expect(section).toContain('**Solar Radiation (S):** S0 (scale 0) none');
  });

  it('never derives a time from the period TimeStamp, on either surface', async () => {
    const result = await runWith(makeYesterdayPeriod());
    const section = yesterdaySection((getConditions.format!(result)[0] as { text: string }).text);

    expect(Object.keys(result.yesterday ?? {})).toEqual(['date', 'G', 'R', 'S']);
    expect(JSON.stringify(result.yesterday)).not.toContain('22:38');
    expect(section).not.toContain('22:38');
    // The levels come from Scale/Text: a TimeStamp change leaves them identical.
    const shifted = await runWith({
      ...makeYesterdayPeriod(),
      time: '05:00:00',
      observedAt: '2026-06-03T05:00:00Z',
    });
    expect(shifted.yesterday).toEqual(result.yesterday);
  });

  it('reports unavailable maxima on both surfaces when the feed omits the period', async () => {
    const result = await runWith(null);

    expect(result.yesterday).toBeNull();
    expect(getConditions.output.parse(result).yesterday).toBeNull();
    const section = yesterdaySection((getConditions.format!(result)[0] as { text: string }).text);
    expect(section).toContain('24-hour observed maxima are unavailable');
    expect(section).not.toMatch(/scale \d/);
  });

  /** `makeYesterdayPeriod()`'s levels, as each surface carries them when issued. */
  const ISSUED_MAXIMA = {
    G: {
      level: { scale: 2, text: 'moderate', label: 'G2' },
      line: 'Geomagnetic (G):** G2 (scale 2) moderate',
    },
    R: {
      level: { scale: 1, text: 'minor', label: 'R1' },
      line: 'Radio Blackout (R):** R1 (scale 1) minor',
    },
    S: {
      level: { scale: 0, text: 'none', label: 'S0' },
      line: 'Solar Radiation (S):** S0 (scale 0) none',
    },
  } as const;

  it.each([
    ['G', 'Geomagnetic'],
    ['R', 'Radio Blackout'],
    ['S', 'Solar Radiation'],
  ] as const)(
    'reports the other maxima when only the %s level is unissued, leaving latest levels intact (#57)',
    async (category, name) => {
      const period = makeYesterdayPeriod();
      period[category] = { ...period[category], scale: null, text: null };

      const result = getConditions.output.parse(await runWith(period));
      const section = yesterdaySection((getConditions.format!(result)[0] as { text: string }).text);

      expect(result.yesterday?.date).toBe('2026-06-03');
      expect(result.yesterday?.[category]).toEqual({ scale: null, text: null, label: null });
      expect(section).toContain('**SWPC date stamp:** 2026-06-03');
      expect(section).toContain(`**${name} (${category}):** Not issued`);
      for (const other of (['G', 'R', 'S'] as const).filter((c) => c !== category)) {
        expect(result.yesterday?.[other]).toEqual(ISSUED_MAXIMA[other].level);
        expect(section).toContain(`**${ISSUED_MAXIMA[other].line}`);
      }
      expect(result.today[category].scale).toBe(0);
      expect(result.forecast).toHaveLength(2);
    },
  );

  it('reports unavailable maxima on both surfaces when no level in the period was issued (#57)', async () => {
    const period = makeYesterdayPeriod();
    for (const category of ['G', 'R', 'S'] as const) {
      period[category] = { ...period[category], scale: null, text: null };
    }

    const result = await runWith(period);

    expect(result.yesterday).toBeNull();
    expect(getConditions.output.parse(result).yesterday).toBeNull();
    const section = yesterdaySection((getConditions.format!(result)[0] as { text: string }).text);
    expect(section).toContain('24-hour observed maxima are unavailable');
    expect(section).not.toContain('Not issued');
    expect(section).not.toContain('SWPC date stamp');
  });
});

const DISCUSSION = {
  issued: '2026-09-17T12:30:00Z',
  sections: [
    {
      topic: 'Solar Activity',
      summary: 'Solar activity continued at very low levels.',
      forecast: 'Very low levels are expected through 19 Sep.',
    },
    {
      topic: 'Geospace',
      summary: 'The geomagnetic field was quiet.',
      forecast: 'Active to G1 (Minor) storm levels are likely on 17 Sep.',
    },
  ],
};

describe('getConditions include_discussion (#32)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  function mockService() {
    const svc = {
      getNoaaScales: vi.fn().mockResolvedValue(makeScalesData()),
      getKpObserved: vi.fn().mockResolvedValue(makeKpObservations(1)),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
      getForecastDiscussion: vi.fn().mockResolvedValue(DISCUSSION),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);
    return svc;
  }

  it('defaults to false and leaves discussion null', () => {
    expect(getConditions.input.parse({})).toEqual({ include_discussion: false });
  });

  it('rejects a non-boolean include_discussion at the schema', () => {
    expect(() => getConditions.input.parse({ include_discussion: 'yes' })).toThrow();
  });

  it('fetches and returns the discussion when asked', async () => {
    const svc = mockService();
    const ctx = createMockContext({ errors: getConditions.errors });

    const result = await getConditions.handler(
      getConditions.input.parse({ include_discussion: true }),
      ctx,
    );

    expect(svc.getForecastDiscussion).toHaveBeenCalledTimes(1);
    expect(result.discussion?.issued).toBe('2026-09-17T12:30:00Z');
    expect(result.discussion?.sections).toHaveLength(2);
    // Past the first element — the nested array is walked, not just sampled.
    expect(result.discussion?.sections[1]?.topic).toBe('Geospace');
    expect(result.discussion?.sections[1]?.forecast).toContain('G1 (Minor)');
  });

  it('renders the issue time and every section in format output', async () => {
    mockService();
    const ctx = createMockContext({ errors: getConditions.errors });
    const result = await getConditions.handler(
      getConditions.input.parse({ include_discussion: true }),
      ctx,
    );

    const text = (getConditions.format!(result)[0] as { text: string }).text;

    expect(text).toContain('SWPC Forecast Discussion');
    expect(text).toContain('Issued 2026-09-17T12:30:00Z');
    expect(text).toContain('**Solar Activity**');
    expect(text).toContain('Solar activity continued at very low levels.');
    expect(text).toContain('Very low levels are expected through 19 Sep.');
    expect(text).toContain('**Geospace**');
    expect(text).toContain('Active to G1 (Minor) storm levels are likely on 17 Sep.');
  });

  it('format is total over a null summary, forecast, and issue time', async () => {
    mockService();
    const ctx = createMockContext({ errors: getConditions.errors });
    const result = await getConditions.handler(
      getConditions.input.parse({ include_discussion: true }),
      ctx,
    );
    result.discussion = {
      issued: null,
      sections: [
        { topic: 'Solar Activity', summary: 'Quiet.', forecast: null },
        { topic: 'Solar Wind', summary: null, forecast: 'Elevated speeds likely.' },
        { topic: 'Geospace', summary: null, forecast: null },
      ],
    };

    const text = (getConditions.format!(result)[0] as { text: string }).text;

    expect(text).toContain('Issue time not stated in the product.');
    expect(text).toContain('_Past 24 h:_ Quiet.');
    expect(text).toContain('_Forecast:_ Elevated speeds likely.');
    expect(text).toContain('No text in this section.');
  });

  it('surfaces a discussion-feed failure as the declared reason', async () => {
    const svc = {
      getNoaaScales: vi.fn().mockResolvedValue(makeScalesData()),
      getKpObserved: vi.fn().mockResolvedValue(makeKpObservations(1)),
      getKpEstimated1m: vi.fn().mockResolvedValue(ESTIMATED_1M_OK),
      getForecastDiscussion: vi.fn().mockRejectedValue(
        Object.assign(new Error('discussion feed gone'), {
          data: { reason: 'feed_moved', path: '/text/discussion.txt' },
        }),
      ),
    };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);
    const ctx = createMockContext({ errors: getConditions.errors });

    await expect(
      getConditions.handler(getConditions.input.parse({ include_discussion: true }), ctx),
    ).rejects.toMatchObject({ data: { reason: 'feed_moved', path: '/text/discussion.txt' } });
  });
});

describe('getConditions provisional 1-minute estimated Kp (#66)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('exposes provisional 1-min Kp separately from currentKp and renders it in format()', async () => {
    mockGetSpaceWeatherService.mockReturnValue({
      getNoaaScales: vi.fn().mockResolvedValue(makeScalesData()),
      getKpObserved: vi.fn().mockResolvedValue(makeKpObservations(0)),
      getKpEstimated1m: vi.fn().mockResolvedValue({
        status: 'available',
        observation: {
          timeTag: '2026-06-04T14:57:00Z',
          estimatedKp: 4.67,
          gScale: 1,
        },
      }),
    } as never);
    const ctx = createMockContext({ errors: getConditions.errors });
    const noticeSpy = vi.spyOn(ctx.enrich, 'notice');

    const result = getConditions.output.parse(
      await getConditions.handler(getConditions.input.parse({}), ctx),
    );
    expect(result.currentKp).toBe(0);
    expect(result.estimatedKp).toBe(4.67);
    expect(result.estimatedKpTimeTag).toBe('2026-06-04T14:57:00Z');
    expect(result.estimatedGScale).toBe(1);
    expect(noticeSpy).not.toHaveBeenCalled();

    const text = (getConditions.format!(result)[0] as { text: string }).text;
    expect(text).toContain(
      '**1-min Estimated Kp (provisional):** 4.67 (G1), at 2026-06-04T14:57:00Z',
    );
  });

  it.each([
    [
      'feed_unavailable',
      { status: 'unavailable' as const, reason: 'feed_unavailable' as const },
      'Retry in 30–60 seconds',
    ],
    [
      'feed_moved',
      { status: 'unavailable' as const, reason: 'feed_moved' as const },
      'Retrying will not help',
    ],
    ['empty', { status: 'empty' as const }, 'no usable readings'],
  ])(
    'degrades cleanly to null with enrichment notice on %s',
    async (_label, estResult, expected) => {
      mockGetSpaceWeatherService.mockReturnValue({
        getNoaaScales: vi.fn().mockResolvedValue(makeScalesData()),
        getKpObserved: vi.fn().mockResolvedValue(makeKpObservations(2)),
        getKpEstimated1m: vi.fn().mockResolvedValue(estResult),
      } as never);
      const ctx = createMockContext({ errors: getConditions.errors });
      const noticeSpy = vi.spyOn(ctx.enrich, 'notice');

      const result = getConditions.output.parse(
        await getConditions.handler(getConditions.input.parse({}), ctx),
      );
      expect(result.currentKp).toBe(2);
      expect(result.estimatedKp).toBeNull();
      expect(result.estimatedKpTimeTag).toBeNull();
      expect(result.estimatedGScale).toBeNull();
      expect(noticeSpy).toHaveBeenCalledTimes(1);
      expect(noticeSpy.mock.calls[0]?.[0]).toContain(expected);

      const text = (getConditions.format!(result)[0] as { text: string }).text;
      expect(text).toContain('**1-min Estimated Kp (provisional):** unavailable');
    },
  );
});
