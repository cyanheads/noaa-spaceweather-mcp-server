/**
 * @fileoverview Tests for the noaa_spaceweather_get_solar_activity tool.
 * @module tests/tools/get-solar-activity.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ElectronFlux,
  F107Observation,
  ProtonFlux,
  SolarProbabilities,
  SolarRegion,
  XrayFlare,
  XrayFlux,
} from '@/services/space-weather/types.js';
import { PUBLISHED_FLARE_CLASSES, SWPC_PEAKLESS_FLARE } from '../fixtures/swpc-xray-flares.js';

vi.mock('@/services/space-weather/space-weather-service.js', () => ({
  getSpaceWeatherService: vi.fn(),
}));

import { getSolarActivity } from '@/mcp-server/tools/definitions/get-solar-activity.tool.js';
import { getSpaceWeatherService } from '@/services/space-weather/space-weather-service.js';

const mockGetSpaceWeatherService = vi.mocked(getSpaceWeatherService);

/**
 * Service double with all seven composed feeds stubbed empty. Each case overrides
 * only the feeds it cares about, so a new feed on the handler doesn't have to be
 * threaded through every existing setup.
 */
function makeSvc(overrides: Record<string, unknown> = {}) {
  return {
    getXrayFlux: vi.fn().mockResolvedValue([]),
    getXrayFlares: vi.fn().mockResolvedValue([]),
    getF107: vi.fn().mockResolvedValue(null),
    getSolarProbabilities: vi
      .fn()
      .mockResolvedValue({ probabilities: [], polarCapAbsorption: null }),
    getProtonFlux: vi.fn().mockResolvedValue([]),
    getElectronFlux: vi.fn().mockResolvedValue([]),
    getSolarRegions: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

/** Install a service double and return it for call assertions. */
function useSvc(overrides: Record<string, unknown> = {}) {
  const svc = makeSvc(overrides);
  mockGetSpaceWeatherService.mockReturnValue(svc as never);
  return svc;
}

function makeXrayReading(hoursAgo: number, flux = 1e-6): XrayFlux {
  return {
    timeTag: new Date(Date.now() - hoursAgo * 60 * 60 * 1000).toISOString(),
    satellite: 18,
    fluxWm2: flux,
    energy: '0.1-0.8nm',
  };
}

function makeProtonReading(flux: number): ProtonFlux {
  return {
    timeTag: new Date().toISOString(),
    satellite: 18,
    fluxPfu: flux,
    energy: '>=10 MeV',
  };
}

function makeElectronReading(
  timeTag: string,
  flux: number,
  overrides: Partial<ElectronFlux> = {},
): ElectronFlux {
  return {
    timeTag,
    satellite: 19,
    fluxPfu: flux,
    energy: '>=2 MeV',
    ...overrides,
  };
}

/** One flare event whose onset sits `hoursAgo` in the past. */
function makeFlare(hoursAgo: number, overrides: Partial<XrayFlare> = {}): XrayFlare {
  const begin = new Date(Date.now() - hoursAgo * 60 * 60 * 1000).toISOString();
  return {
    beginTime: begin,
    maxTime: begin,
    endTime: begin,
    beginClass: 'B2.0',
    maxClass: 'B4.0',
    endClass: 'B2.5',
    peakFluxWm2: 4e-7,
    satellite: 18,
    ...overrides,
  };
}

const mockF107: F107Observation = {
  observedTime: '2026-09-16T20:00:00Z',
  fluxSfu: 100,
  ninetyDayMeanSfu: 126,
  reportingSchedule: 'Noon',
};

const mockProbabilities: SolarProbabilities[] = [
  {
    date: '2026-06-04',
    cClass1Day: 55,
    cClassProbability: 55,
    mClass1Day: 20,
    mClassProbability: 20,
    xClass1Day: 5,
    xClassProbability: 5,
    protons1Day: 5,
    protonEventProbability: 5,
  },
  {
    date: '2026-06-05',
    cClass1Day: 50,
    cClassProbability: 50,
    mClass1Day: 15,
    mClassProbability: 15,
    xClass1Day: 3,
    xClassProbability: 3,
    protons1Day: 3,
    protonEventProbability: 3,
  },
];

const mockForecast = { probabilities: mockProbabilities, polarCapAbsorption: 'green' };

const mockRegion: SolarRegion = {
  region: 3782,
  latitude: 'N17',
  location: 'N17E47',
  spotClass: 'Ekc',
  numberSpots: 12,
  magClass: 'Beta-Gamma',
  areaMillionths: 480,
  firstObserved: '2026-05-29T07:15:15Z',
  cFlareCount: 3,
  mFlareCount: 1,
  xFlareCount: 0,
  cFlareProbability: 65,
  mFlareProbability: 30,
  xFlareProbability: 10,
  protonProbability: 5,
  observedDate: '2026-06-04',
};

/** A spotless region (plage) as the service maps it: every morphology field emptied. */
const spotlessRegion: SolarRegion = {
  region: 3780,
  latitude: 'S07',
  location: 'S07W82',
  spotClass: '',
  numberSpots: 0,
  magClass: '',
  areaMillionths: null,
  firstObserved: '2026-05-31T17:49:08Z',
  cFlareCount: 0,
  mFlareCount: 0,
  xFlareCount: 0,
  cFlareProbability: 1,
  mFlareProbability: 1,
  xFlareProbability: 1,
  protonProbability: 1,
  observedDate: '2026-06-04',
};

describe('getSolarActivity', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    // Restore real timers after the fake-timer boundary test (#17).
    vi.useRealTimers();
  });

  it('returns flare classification and S-scale for normal conditions', async () => {
    useSvc({
      getXrayFlux: vi.fn().mockResolvedValue([makeXrayReading(0.5, 1e-6)]), // C-class flux
      getSolarProbabilities: vi.fn().mockResolvedValue(mockForecast),
      getProtonFlux: vi.fn().mockResolvedValue([makeProtonReading(1)]), // S0 — below threshold
      getSolarRegions: vi.fn().mockResolvedValue([mockRegion]),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({ include_regions: true });
    const result = await getSolarActivity.handler(input, ctx);

    expect(result.latestXray).not.toBeNull();
    expect(result.latestXray!.flareClass).toBe('C');
    // fluxWm2 is now a formatted string in scientific notation (e.g. "1.0e-6 W/m²")
    expect(result.latestXray!.fluxWm2).toMatch(/e[-+]\d/);
    expect(result.latestXray!.fluxWm2).toContain('W/m²');
    expect(result.sScale).toBe(0);
    expect(result.sScaleText).toContain('No radiation storm');
    expect(result.activeRegions).toHaveLength(1);
    expect(result.activeRegions[0]!.region).toBe(3782);
    expect(result.probabilities).toHaveLength(2);
  });

  it('classifies X-class flare correctly (flux >= 1e-4)', async () => {
    useSvc({
      getXrayFlux: vi.fn().mockResolvedValue([makeXrayReading(0.1, 1.2e-4)]), // X1.2
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({});
    const result = await getSolarActivity.handler(input, ctx);

    expect(result.latestXray!.flareClass).toBe('X');
  });

  it('derives S2 radiation storm from proton flux of 150 pfu', async () => {
    useSvc({
      getXrayFlux: vi.fn().mockResolvedValue([makeXrayReading(0.5, 1e-7)]),
      getProtonFlux: vi.fn().mockResolvedValue([makeProtonReading(150)]), // S2 range
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({});
    const result = await getSolarActivity.handler(input, ctx);

    expect(result.sScale).toBe(2);
    expect(result.sScaleText).toContain('S2');
    expect(result.latestProton!.sScale).toBe(2);
    expect(result.latestProton!.fluxPfu).toBe(150);
  });

  it('skips solar regions when include_regions=false', async () => {
    const svc = useSvc({
      getXrayFlux: vi.fn().mockResolvedValue([makeXrayReading(0.5)]),
      getSolarProbabilities: vi.fn().mockResolvedValue(mockForecast),
      getProtonFlux: vi.fn().mockResolvedValue([makeProtonReading(0.1)]),
      getSolarRegions: vi.fn().mockResolvedValue([mockRegion]),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({ include_regions: false });
    const result = await getSolarActivity.handler(input, ctx);

    expect(result.activeRegions).toHaveLength(0);
    // getSolarRegions should NOT have been called
    expect(svc.getSolarRegions).not.toHaveBeenCalled();
  });

  it('handles empty feeds (null latestXray and latestProton)', async () => {
    useSvc();

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({});
    const result = await getSolarActivity.handler(input, ctx);

    expect(result.latestXray).toBeNull();
    expect(result.latestProton).toBeNull();
    // No reading means no S level, never a reported S0 (#56).
    expect(result.sScale).toBeNull();
    expect(result.sScaleText).toBeNull();
    expect(result.recentXray).toHaveLength(0);
  });

  it('formats output with flare class, S-scale, and region details', () => {
    const output = {
      latestXray: {
        timeTag: '2026-06-04T14:00:00Z',
        fluxWm2: '1.2e-4 W/m²',
        fluxWm2Value: 1.2e-4,
        flareClass: 'X',
        flareClassFull: 'X1.2',
        satellite: 18,
      },
      recentXray: [
        {
          timeTag: '2026-06-04T14:00:00Z',
          fluxWm2: '1.2e-4 W/m²',
          fluxWm2Value: 1.2e-4,
          flareClass: 'X',
          flareClassFull: 'X1.2',
          satellite: 18,
        },
      ],
      recentFlares: [
        {
          beginTime: '2026-06-04T13:50:00Z',
          maxTime: '2026-06-04T14:00:00Z',
          endTime: '2026-06-04T14:12:00Z',
          beginClass: 'M8.0',
          maxClass: 'X1.2',
          endClass: 'M5.0',
          peakFluxWm2: 1.2e-4,
          rScale: 3,
          satellite: 18,
        },
      ],
      f107: {
        observedTime: '2026-06-03T20:00:00Z',
        fluxSfu: 143,
        ninetyDayMeanSfu: 126,
        reportingSchedule: 'Noon',
      },
      polarCapAbsorption: 'green',
      probabilities: [
        {
          date: '2026-06-04',
          cClass1Day: 55,
          cClassProbability: 55,
          mClass1Day: 20,
          mClassProbability: 20,
          xClass1Day: 5,
          xClassProbability: 5,
          protons1Day: 5,
          protonEventProbability: 5,
        },
      ],
      latestProton: {
        timeTag: '2026-06-04T14:00:00Z',
        fluxPfu: 150,
        sScale: 2,
        energy: '>=10 MeV',
      },
      latestElectron: {
        timeTag: '2026-06-04T14:00:00Z',
        fluxPfu: 1212.1,
        energy: '>=2 MeV',
        satellite: 19,
        alertThresholdPfu: 1000,
      },
      sScale: 2,
      sScaleText: 'S2 moderate radiation storm',
      activeRegions: [
        {
          region: 3782,
          location: 'N17E47',
          latitude: 'N17',
          spotClass: 'Ekc',
          numberSpots: 12,
          magClass: 'Beta-Gamma',
          areaMillionths: 480,
          firstObserved: '2026-05-29T07:15:15Z',
          cFlareCount: 3,
          mFlareCount: 1,
          xFlareCount: 0,
          cFlareProbability: 65,
          mFlareProbability: 30,
          xFlareProbability: 10,
          protonProbability: 5,
          observedDate: '2026-06-04',
        },
      ],
      fetchedAt: '2026-06-04T15:00:00.000Z',
    };
    const blocks = getSolarActivity.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('S2 moderate radiation storm');
    expect(text).toContain('X class');
    expect(text).toContain('150 pfu');
    expect(text).toContain('AR3782');
    expect(text).toContain('N17E47');
    expect(text).toContain('C=65%');
    // Every new field reaches content[] alongside structuredContent.
    expect(text).toContain('X1.2');
    expect(text).toContain('M8.0');
    expect(text).toContain('M5.0');
    expect(text).toContain('R3');
    expect(text).toContain('2026-06-04T13:50:00Z');
    expect(text).toContain('2026-06-04T14:12:00Z');
    expect(text).toContain('143 sfu');
    expect(text).toContain('126 sfu');
    expect(text).toContain('Noon');
    expect(text).toContain('2026-06-03T20:00:00Z');
    // The region's morphology line, rendered verbatim.
    expect(text).toContain('  Class: Ekc/Beta-Gamma | Spots: 12');
  });

  it('formats X-ray flux as scientific notation in content[] (issue #4)', async () => {
    // Verify the handler produces formatted strings in structuredContent.
    useSvc({
      getXrayFlux: vi.fn().mockResolvedValue([
        makeXrayReading(0.5, 9.167114285446587e-7), // B-class
        makeXrayReading(0.25, 0.0000013899084478907753), // C-class
      ]),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({});
    const result = await getSolarActivity.handler(input, ctx);

    // fluxWm2 must be formatted scientific notation, NOT raw full-precision float
    expect(result.latestXray!.fluxWm2).not.toMatch(/\d{10}/); // no 10+ digit precision
    expect(result.latestXray!.fluxWm2).toMatch(/^\d+\.\d+e[-+]\d+ W\/m²$/);

    const blocks = getSolarActivity.format!(result);
    const text = (blocks[0] as { text: string }).text;
    // format() just renders the pre-formatted string — no raw floats
    expect(text).not.toContain('9.167114285446587e-7 W/m²');
    expect(text).not.toContain('0.0000013899084478907753 W/m²');
    // Scientific notation with 2 significant digits appears in content[]
    expect(text).toContain('W/m²');
  });

  it.each([
    [0, 0, 0],
    [9.999999999999998, 9.99, 0],
    [9.999, 9.99, 0],
    [99.97, 99.9, 1],
    [100, 100, 2],
    [999.99, 999, 2],
    [1000, 1000, 3],
    [9999, 9990, 3],
    [10000, 10000, 4],
    [99999, 99900, 4],
    [100000, 100000, 5],
  ])('displays %s pfu as %s within S%s', async (raw, fluxPfu, sScale) => {
    useSvc({ getProtonFlux: vi.fn().mockResolvedValue([makeProtonReading(raw)]) });
    const result = await runToolContract(getSolarActivity, {});
    expect(result.structuredContent).toMatchObject({ latestProton: { fluxPfu, sScale }, sScale });
    expect(contentText(result)).toContain(`${fluxPfu} pfu | **S${sScale}**`);
  });

  it('truncates proton flux to 3 significant figures (issue #8)', async () => {
    useSvc({
      // Full-precision IEEE-754 value as returned raw by the GOES feed.
      getProtonFlux: vi.fn().mockResolvedValue([makeProtonReading(0.2243340015411377)]),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({});
    const result = await getSolarActivity.handler(input, ctx);

    // fluxPfu stays a number with 3 significant figures.
    expect(result.latestProton!.fluxPfu).toBe(0.224);
    expect(typeof result.latestProton!.fluxPfu).toBe('number');

    // The full-precision float must not leak into the rendered content[].
    const text = (getSolarActivity.format!(result)[0] as { text: string }).text;
    expect(text).not.toContain('0.2243340015411377');
    expect(text).toContain('0.224 pfu');
  });

  it('truncates large proton flux to 3 significant figures without scientific notation (issue #8)', async () => {
    useSvc({
      getProtonFlux: vi.fn().mockResolvedValue([makeProtonReading(1234.5678)]), // S3 range (≥1000)
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({});
    const result = await getSolarActivity.handler(input, ctx);

    expect(result.latestProton!.fluxPfu).toBe(1230);
    // S-scale is classified from the raw value.
    expect(result.latestProton!.sScale).toBe(3);
  });

  it('exposes date-neutral probability aliases alongside the *1Day fields (#16)', async () => {
    useSvc({
      getSolarProbabilities: vi.fn().mockResolvedValue(mockForecast),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({});
    const result = await getSolarActivity.handler(input, ctx);

    expect(result.probabilities).toHaveLength(mockProbabilities.length);
    for (const p of result.probabilities) {
      // date-neutral aliases mirror the legacy *1Day values
      expect(p.cClassProbability).toBe(p.cClass1Day);
      expect(p.mClassProbability).toBe(p.mClass1Day);
      expect(p.xClassProbability).toBe(p.xClass1Day);
      expect(p.protonEventProbability).toBe(p.protons1Day);
      // legacy fields still present (additive, non-breaking)
      expect(typeof p.cClass1Day).toBe('number');
      expect(typeof p.protons1Day).toBe('number');
    }
    // concrete values flow through from the fixture
    expect(result.probabilities[0]!.cClassProbability).toBe(55);
    expect(result.probabilities[0]!.protonEventProbability).toBe(5);
  });

  it('renders each forecast day under the date-neutral probability names in content[]', async () => {
    useSvc({ getSolarProbabilities: vi.fn().mockResolvedValue(mockForecast) });
    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const result = await getSolarActivity.handler(getSolarActivity.input.parse({}), ctx);
    const text = (getSolarActivity.format!(result)[0] as { text: string }).text;

    expect(text).toContain('### Flare Probabilities (3-day forecast)');
    expect(text).toContain('**2026-06-04:** C=55% | M=20% | X=5% | Proton=5%');
    expect(text).toContain('**2026-06-05:** C=50% | M=15% | X=3% | Proton=3%');
  });

  it('renders no legacy *1Day line per forecast day (#40)', async () => {
    useSvc({ getSolarProbabilities: vi.fn().mockResolvedValue(mockForecast) });
    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const result = await getSolarActivity.handler(getSolarActivity.input.parse({}), ctx);
    const text = (getSolarActivity.format!(result)[0] as { text: string }).text;

    expect(text).not.toContain('legacy');
    expect(text).not.toMatch(/cClass1Day|mClass1Day|xClass1Day|protons1Day/);
    // structuredContent still carries the deprecated fields.
    expect(result.probabilities[0]).toMatchObject({
      cClass1Day: 55,
      mClass1Day: 20,
      xClass1Day: 5,
      protons1Day: 5,
    });
  });

  it('renders a deprecated *1Day value only when it disagrees with its alias (#40)', async () => {
    const [first, second] = mockProbabilities as [SolarProbabilities, SolarProbabilities];
    useSvc({
      getSolarProbabilities: vi.fn().mockResolvedValue({
        ...mockForecast,
        probabilities: [{ ...first, mClass1Day: 21, protons1Day: 6 }, second],
      }),
    });
    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const result = await getSolarActivity.handler(getSolarActivity.input.parse({}), ctx);
    const text = (getSolarActivity.format!(result)[0] as { text: string }).text;

    expect(text).toContain(
      '**2026-06-04:** C=55% | M=20% | X=5% | Proton=5%\n  (deprecated, differs: mClass1Day=21% protons1Day=6%)',
    );
    // The agreeing day renders no deprecated line at all.
    expect(text.match(/deprecated/g)).toHaveLength(1);
  });

  it('describes each *1Day field as deprecated and names its date-neutral alias (#40)', () => {
    const schema = z.toJSONSchema(getSolarActivity.output) as unknown as {
      properties: {
        probabilities: { items: { properties: Record<string, { description?: string }> } };
      };
    };
    const fields = schema.properties.probabilities.items.properties;
    const aliases = {
      cClass1Day: 'cClassProbability',
      mClass1Day: 'mClassProbability',
      xClass1Day: 'xClassProbability',
      protons1Day: 'protonEventProbability',
    };
    for (const [legacy, alias] of Object.entries(aliases)) {
      expect(fields[legacy]?.description).toMatch(/^Deprecated/);
      expect(fields[legacy]?.description).toContain(alias);
      expect(fields[alias]?.description).not.toMatch(/deprecated/i);
    }
  });

  it('excludes an X-ray reading whose true time is just before the past-hour cutoff, where string compare would wrongly include it (#17)', async () => {
    vi.useFakeTimers();
    // Cutoff carries ms (toISOString); real X-ray timeTags never do. With now at
    // .500, the past-hour cutoff is 05:00:00.500Z and a real 05:00:00Z reading is
    // 500ms before it. Old string compare ('..00Z' >= '..00.500Z') → true (wrong);
    // epoch compare correctly excludes it.
    vi.setSystemTime(new Date('2026-06-24T06:00:00.500Z'));
    const boundaryTag = '2026-06-24T05:00:00Z'; // real no-ms shape, 500ms before the cutoff
    const insideTag = '2026-06-24T05:30:00Z'; // clearly within the past hour
    useSvc({
      getXrayFlux: vi.fn().mockResolvedValue([
        { timeTag: boundaryTag, satellite: 18, fluxWm2: 1e-6, energy: '0.1-0.8nm' },
        { timeTag: insideTag, satellite: 18, fluxWm2: 2e-6, energy: '0.1-0.8nm' },
      ]),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({});
    const result = await getSolarActivity.handler(input, ctx);

    const recentTimes = result.recentXray.map((r) => r.timeTag);
    expect(recentTimes).not.toContain(boundaryTag); // excluded: true time is before the cutoff
    expect(recentTimes).toContain(insideTag);
    expect(result.recentXray).toHaveLength(1);
  });
});

/**
 * The class-with-magnitude derivation on the X-ray flux readings, measured against
 * the flare feed's own published `max_class` values — the only ground truth
 * available, and the reason the rule has to be SWPC's truncation rather than
 * rounding: the same flare is otherwise reported two ways in one response.
 */
describe('getSolarActivity flare class with magnitude (#31)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  async function classFor(flux: number): Promise<string | null> {
    useSvc({ getXrayFlux: vi.fn().mockResolvedValue([makeXrayReading(0.1, flux)]) });
    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const result = await getSolarActivity.handler(getSolarActivity.input.parse({}), ctx);
    return result.latestXray!.flareClassFull;
  }

  it.each(PUBLISHED_FLARE_CLASSES)(
    'derives %s as the class SWPC published (%s)',
    async (flux, maxClass) => {
      expect(await classFor(flux)).toBe(maxClass);
    },
  );

  const BOUNDARY_CASES: [flux: number, expected: string | null][] = [
    // 4.9e-5 / 1e-5 evaluates to 4.8999999999999995, so a bare
    // floor() on the raw quotient reports M4.8 for a flux that is exactly M4.9.
    [4.9e-5, 'M4.9'],
    [9.9e-5, 'M9.9'],
    // Decade edge — rounding would promote this to a class that does not exist.
    [9.986e-7, 'B9.9'],
    [1e-8, 'A1.0'],
    [1e-7, 'B1.0'],
    [1e-6, 'C1.0'],
    [1e-5, 'M1.0'],
    [1e-4, 'X1.0'],
    // Only the letter saturates; the magnitude is unbounded above X.
    [1.5e-3, 'X15.0'],
    [2e-3, 'X20.0'],
    // Below the A1 floor there is no class to state: SWPC's scheme starts at A1.0, so
    // an "A0.9" would be a class string no SWPC product ever writes.
    [9.9e-9, null],
    [1e-9, null],
    // At or below zero no magnitude is defined — a floored sample, not a sub-A1 flare.
    [0, null],
    [-1e-7, null],
  ];

  it.each(BOUNDARY_CASES)('maps flux %s to %s', async (flux, expected) => {
    expect(await classFor(flux)).toBe(expected);
  });

  it.each([
    [9.999999999999999e-6, '9.9e-6', 'C9.9'],
    [9.96e-6, '9.9e-6', 'C9.9'],
    [4.9e-5, '4.9e-5', 'M4.9'],
    [4.99e-5, '4.9e-5', 'M4.9'],
    [1.23499e-3, '1.2e-3', 'X12.3'],
    [-1.298e-7, '-1.2e-7', null],
    [0, '0.0e+0', null],
  ] as const)(
    'truncates %s to %s on both X-ray series (%s)',
    async (raw, display, flareClassFull) => {
      useSvc({ getXrayFlux: vi.fn().mockResolvedValue([makeXrayReading(0, raw)]) });
      const result = await runToolContract(getSolarActivity, {});
      const reading = {
        fluxWm2Value: raw,
        fluxWm2: `${display} W/m²`,
        flareClassFull,
        flareClass: flareClassFull?.[0] ?? 'A',
      };
      expect(result.structuredContent).toMatchObject({
        latestXray: reading,
        recentXray: [reading],
      });
      const text = contentText(result);
      expect(text.split(`${display} W/m² (raw ${raw})`)).toHaveLength(3);
      expect(text.split(flareClassFull ?? 'no magnitude')).toHaveLength(3);
    },
  );

  it('keeps flareClass a bare letter and adds the magnitude alongside it', async () => {
    useSvc({ getXrayFlux: vi.fn().mockResolvedValue([makeXrayReading(0.1, 5.5e-5)]) });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const result = await getSolarActivity.handler(getSolarActivity.input.parse({}), ctx);

    expect(result.latestXray!.flareClass).toBe('M');
    expect(result.latestXray!.flareClassFull).toBe('M5.5');
  });

  it('exposes the unformatted flux next to the display string on both series', async () => {
    useSvc({
      getXrayFlux: vi.fn().mockResolvedValue([makeXrayReading(0.1, 9.167114285446587e-7)]),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const result = await getSolarActivity.handler(getSolarActivity.input.parse({}), ctx);

    expect(result.latestXray!.fluxWm2Value).toBe(9.167114285446587e-7);
    expect(result.latestXray!.fluxWm2).toBe('9.1e-7 W/m²');
    expect(result.recentXray[0]!.fluxWm2Value).toBe(9.167114285446587e-7);
    expect(result.recentXray[0]!.flareClassFull).toBe('B9.1');
  });

  it('reports a zero-flux reading as a null magnitude, never "A0.0"', async () => {
    useSvc({ getXrayFlux: vi.fn().mockResolvedValue([makeXrayReading(0.1, 0)]) });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const result = await getSolarActivity.handler(getSolarActivity.input.parse({}), ctx);

    expect(result.latestXray!.flareClassFull).toBeNull();
    expect(result.latestXray!.fluxWm2Value).toBe(0);
    const text = (getSolarActivity.format!(result)[0] as { text: string }).text;
    expect(text).not.toContain('A0.0');
  });
});

describe('getSolarActivity recentFlares (#31)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the flare events inside the default 24-hour window, oldest first', async () => {
    useSvc({
      getXrayFlares: vi.fn().mockResolvedValue([
        makeFlare(48, { maxClass: 'B2.1' }), // outside the default window
        makeFlare(12, { maxClass: 'C3.4' }),
        makeFlare(2, { maxClass: 'M1.1' }),
      ]),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({});
    const result = await getSolarActivity.handler(input, ctx);

    expect(result.recentFlares.map((f) => f.maxClass)).toEqual(['C3.4', 'M1.1']);
    expect(getEnrichment(ctx).notice).toBeUndefined();
  });

  it('widens to the full feed retention at flare_hours=168', async () => {
    useSvc({
      getXrayFlares: vi
        .fn()
        .mockResolvedValue([
          makeFlare(160, { maxClass: 'B8.1' }),
          makeFlare(2, { maxClass: 'B3.2' }),
        ]),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({ flare_hours: 168 });
    const result = await getSolarActivity.handler(input, ctx);

    expect(result.recentFlares.map((f) => f.maxClass)).toEqual(['B8.1', 'B3.2']);
  });

  it('excludes a flare whose true onset is just before the window cutoff, where string compare would include it', async () => {
    vi.useFakeTimers();
    // Same class of bug as #17: the cutoff carries milliseconds and the feed's
    // begin_time does not, so a lexicographic compare reads a 500 ms-old exclusion
    // as inside the window.
    vi.setSystemTime(new Date('2026-09-17T12:00:00.500Z'));
    const boundaryOnset = '2026-09-17T11:00:00Z'; // 500 ms before the 1-hour cutoff
    const insideOnset = '2026-09-17T11:30:00Z';
    useSvc({
      getXrayFlares: vi
        .fn()
        .mockResolvedValue([
          makeFlare(0, { beginTime: boundaryOnset, maxClass: 'B1.1' }),
          makeFlare(0, { beginTime: insideOnset, maxClass: 'B2.2' }),
        ]),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({ flare_hours: 1 });
    const result = await getSolarActivity.handler(input, ctx);

    expect(result.recentFlares.map((f) => f.beginTime)).toEqual([insideOnset]);
  });

  it('carries the peak flux, the classes as published, and the R-scale for each event', async () => {
    useSvc({
      getXrayFlares: vi.fn().mockResolvedValue([
        makeFlare(1, {
          beginClass: 'M8.0',
          maxClass: 'X1.2',
          endClass: 'M5.0',
          peakFluxWm2: 1.2e-4,
        }),
      ]),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const result = await getSolarActivity.handler(getSolarActivity.input.parse({}), ctx);

    expect(result.recentFlares[0]).toMatchObject({
      beginClass: 'M8.0',
      maxClass: 'X1.2',
      endClass: 'M5.0',
      peakFluxWm2: 1.2e-4,
      rScale: 3,
      satellite: 18,
    });
  });

  it('passes an in-progress flare through with null decay fields', async () => {
    useSvc({
      getXrayFlares: vi
        .fn()
        .mockResolvedValue([makeFlare(1, { endTime: null, endClass: null, maxClass: 'C1.9' })]),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const result = await getSolarActivity.handler(getSolarActivity.input.parse({}), ctx);

    expect(result.recentFlares[0]!.endTime).toBeNull();
    expect(result.recentFlares[0]!.endClass).toBeNull();
    const text = (getSolarActivity.format!(result)[0] as { text: string }).text;
    expect(text).toContain('in progress');
  });

  /** NOAA states the R levels as flux floors on its scales page. */
  const R_SCALE_CASES: [peakFlux: number, rScale: number][] = [
    [9.9e-6, 0], // below M1 — no radio blackout level
    [1e-5, 1],
    [4.9e-5, 1],
    [5e-5, 2],
    [9.9e-5, 2],
    [1e-4, 3],
    [9.9e-4, 3],
    [1e-3, 4],
    [1.9e-3, 4],
    [2e-3, 5],
    [5e-3, 5],
    [0, 0],
  ];

  it.each(R_SCALE_CASES)('maps a peak flux of %s to R%s', async (peakFluxWm2, rScale) => {
    useSvc({
      getXrayFlares: vi.fn().mockResolvedValue([makeFlare(1, { peakFluxWm2 })]),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const result = await getSolarActivity.handler(getSolarActivity.input.parse({}), ctx);

    expect(result.recentFlares[0]!.rScale).toBe(rScale);
  });

  it('names the newest flare the feed carries when the window comes back empty', async () => {
    useSvc({
      getXrayFlares: vi
        .fn()
        .mockResolvedValue([
          makeFlare(100, { maxClass: 'B8.1' }),
          makeFlare(48, { maxClass: 'C2.5', beginTime: '2026-09-15T04:00:00Z' }),
        ]),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({ flare_hours: 6 });
    const result = await getSolarActivity.handler(input, ctx);

    expect(result.recentFlares).toHaveLength(0);
    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toContain('6-hour window');
    expect(notice).toContain('C2.5');
    expect(notice).toContain('2026-09-15T04:00:00Z');
  });

  it('says the feed carried no flare events at all when it is empty', async () => {
    useSvc({ getXrayFlares: vi.fn().mockResolvedValue([]) });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const result = await getSolarActivity.handler(getSolarActivity.input.parse({}), ctx);

    expect(result.recentFlares).toHaveLength(0);
    expect(getEnrichment(ctx).notice).toBe('The feed returned no flare events.');
  });

  it('rejects a flare_hours outside the feed retention, and defaults to 24', () => {
    expect(getSolarActivity.input.parse({}).flare_hours).toBe(24);
    expect(getSolarActivity.input.parse({ flare_hours: 168 }).flare_hours).toBe(168);
    expect(() => getSolarActivity.input.parse({ flare_hours: 0 })).toThrow();
    expect(() => getSolarActivity.input.parse({ flare_hours: 169 })).toThrow();
    expect(() => getSolarActivity.input.parse({ flare_hours: 1.5 })).toThrow();
  });
});

/**
 * A completed flare SWPC published with no recorded peak (#45). The service maps the
 * fixture's null `max_time` / `max_class` / `max_xrlong` to null peak fields, so the
 * tool sees this record; a peakless flare in the window used to fail output validation
 * and take every other feed's data down with it.
 */
describe('getSolarActivity flare with no recorded peak (#45)', () => {
  const peaklessFlare: XrayFlare = {
    beginTime: SWPC_PEAKLESS_FLARE.begin_time,
    maxTime: null,
    endTime: SWPC_PEAKLESS_FLARE.end_time,
    beginClass: SWPC_PEAKLESS_FLARE.begin_class,
    maxClass: null,
    endClass: SWPC_PEAKLESS_FLARE.end_class,
    peakFluxWm2: null,
    satellite: SWPC_PEAKLESS_FLARE.satellite,
  };

  /** The rendered line for the peakless flare. */
  const PEAKLESS_LINE =
    '- **No recorded peak** | began 2026-09-29T07:57:00Z as B3.0 | decayed 2026-09-29T12:57:00Z to B3.7 | GOES-18';

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('answers a window that covers a peakless flare, with its peak fields null', async () => {
    vi.setSystemTime(new Date('2026-09-29T14:00:00Z'));
    useSvc({
      getXrayFlares: vi
        .fn()
        .mockResolvedValue([
          peaklessFlare,
          makeFlare(1, { maxClass: 'C1.2', peakFluxWm2: 1.2e-6 }),
        ]),
    });

    const result = await runToolContract(getSolarActivity, { flare_hours: 168 });

    expect(result.isError, contentText(result)).toBeFalsy();
    const { recentFlares } = result.structuredContent as {
      recentFlares: Record<string, unknown>[];
    };
    expect(recentFlares).toHaveLength(2);
    expect(recentFlares[0]).toEqual({
      beginTime: '2026-09-29T07:57:00Z',
      maxTime: null,
      endTime: '2026-09-29T12:57:00Z',
      beginClass: 'B3.0',
      maxClass: null,
      endClass: 'B3.7',
      peakFluxWm2: null,
      rScale: null,
      satellite: 18,
    });
    // The peaked flare beside it is untouched.
    expect(recentFlares[1]).toMatchObject({ maxClass: 'C1.2', rScale: 0 });
  });

  it('answers a window whose only flare is peakless', async () => {
    vi.setSystemTime(new Date('2026-09-29T14:00:00Z'));
    useSvc({ getXrayFlares: vi.fn().mockResolvedValue([peaklessFlare]) });

    const result = await runToolContract(getSolarActivity, { flare_hours: 24 });

    expect(result.isError, contentText(result)).toBeFalsy();
    const structured = result.structuredContent as {
      recentFlares: { rScale: number | null }[];
      notice?: string;
    };
    expect(structured.recentFlares).toHaveLength(1);
    expect(structured.recentFlares[0]!.rScale).toBeNull();
    expect(structured.notice).toBeUndefined();
    expect(contentText(result)).toContain(PEAKLESS_LINE);
  });

  it('renders a peakless flare without a literal null or a bare R level', () => {
    const blocks = getSolarActivity.format!({
      latestXray: null,
      recentXray: [],
      recentFlares: [{ ...peaklessFlare, rScale: null }],
      f107: null,
      probabilities: [],
      polarCapAbsorption: null,
      latestProton: null,
      latestElectron: null,
      sScale: 0,
      sScaleText: 'No radiation storm',
      activeRegions: [],
      fetchedAt: '2026-09-29T14:00:00.000Z',
    });
    const text = (blocks[0] as { text: string }).text;
    const line = text.split('\n').find((l) => l.includes('2026-09-29T07:57:00Z'));

    expect(line).toBe(PEAKLESS_LINE);
    expect(text).not.toMatch(/null|undefined|NaN/);
    expect(line).not.toContain('**R');
  });

  it('names a peakless newest flare in the empty-window notice without a literal null', async () => {
    vi.setSystemTime(new Date('2026-09-29T20:00:00Z'));
    useSvc({
      getXrayFlares: vi
        .fn()
        .mockResolvedValue([
          makeFlare(0, { beginTime: '2026-09-28T04:00:00Z', maxClass: 'C2.5' }),
          peaklessFlare,
        ]),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const result = await getSolarActivity.handler(
      getSolarActivity.input.parse({ flare_hours: 6 }),
      ctx,
    );

    expect(result.recentFlares).toHaveLength(0);
    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toBe(
      'No flare events began in the requested 6-hour window; the newest flare the feed carries began at 2026-09-29T07:57:00Z as B3.0, with no recorded peak.',
    );
    expect(notice).not.toMatch(/null|undefined/);
  });
});

describe('getSolarActivity F10.7 (#31)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('reports the daily F10.7 index with its observation time and 90-day mean', async () => {
    useSvc({ getF107: vi.fn().mockResolvedValue(mockF107) });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const result = await getSolarActivity.handler(getSolarActivity.input.parse({}), ctx);

    expect(result.f107).toEqual({
      observedTime: '2026-09-16T20:00:00Z',
      fluxSfu: 100,
      ninetyDayMeanSfu: 126,
      reportingSchedule: 'Noon',
    });

    const text = (getSolarActivity.format!(result)[0] as { text: string }).text;
    expect(text).toContain('100 sfu');
    expect(text).toContain('126 sfu');
    expect(text).toContain('2026-09-16T20:00:00Z');
    expect(text).toContain('Noon');
  });

  it('renders a null 90-day mean without inventing a figure', async () => {
    useSvc({
      getF107: vi.fn().mockResolvedValue({ ...mockF107, ninetyDayMeanSfu: null }),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const result = await getSolarActivity.handler(getSolarActivity.input.parse({}), ctx);

    expect(result.f107!.ninetyDayMeanSfu).toBeNull();
    const text = (getSolarActivity.format!(result)[0] as { text: string }).text;
    expect(text).toContain('100 sfu');
    // The label itself has to go, not just the figure: a fixture with the mean nulled
    // carries no number to leak, so only the absent label and an absent "null" prove
    // the branch — an unconditional render would print "90-day mean: null sfu".
    expect(text).not.toContain('90-day mean');
    expect(text).not.toMatch(/null|undefined|NaN/);
  });

  it('reports null when the feed carries no F10.7 record', async () => {
    useSvc({ getF107: vi.fn().mockResolvedValue(null) });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const result = await getSolarActivity.handler(getSolarActivity.input.parse({}), ctx);

    expect(result.f107).toBeNull();
    const text = (getSolarActivity.format!(result)[0] as { text: string }).text;
    expect(text).not.toContain('sfu');
  });
});

describe('getSolarActivity per-region flare counts, area, and first-seen time (#39)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  async function runWithRegions(regions: SolarRegion[]) {
    useSvc({ getSolarRegions: vi.fn().mockResolvedValue(regions) });
    const ctx = createMockContext({ errors: getSolarActivity.errors });
    return getSolarActivity.handler(getSolarActivity.input.parse({}), ctx);
  }

  /** The rendered block for one region, from its heading to the next region's. */
  function regionBlock(text: string, region: number): string {
    const start = text.indexOf(`**AR${region}**`);
    const next = text.indexOf('**AR', start + 1);
    return text.slice(start, next === -1 ? undefined : next);
  }

  it('carries the counts, area, and first-seen time on every region in structuredContent', async () => {
    const result = await runWithRegions([mockRegion, spotlessRegion]);

    expect(result.activeRegions).toHaveLength(2);
    expect(result.activeRegions[0]).toMatchObject({
      region: 3782,
      cFlareCount: 3,
      mFlareCount: 1,
      xFlareCount: 0,
      areaMillionths: 480,
      firstObserved: '2026-05-29T07:15:15Z',
    });
    // Past the first region — the spotless one keeps its null area.
    expect(result.activeRegions[1]).toMatchObject({
      region: 3780,
      cFlareCount: 0,
      areaMillionths: null,
      firstObserved: '2026-05-31T17:49:08Z',
    });
    expect(getSolarActivity.output.parse(result).activeRegions).toEqual(result.activeRegions);
  });

  it('renders the same-day counts, area, and first-seen time in content[]', async () => {
    const result = await runWithRegions([mockRegion]);
    const block = regionBlock((getSolarActivity.format!(result)[0] as { text: string }).text, 3782);

    expect(block).toContain('First observed: 2026-05-29T07:15:15Z');
    expect(block).toContain(
      'Class: Ekc/Beta-Gamma | Spots: 12 | Area: 480 millionths of the hemisphere',
    );
    expect(block).toContain('Flares on 2026-06-04: C=3 M=1 X=0');
    // The probabilities are labelled as the following day's, apart from the tallies.
    expect(block).toContain('Flare probability, following day: C=65% M=30% X=10% Proton=5%');
  });

  it('renders a spotless region as plage, not an empty class', async () => {
    const result = await runWithRegions([mockRegion, spotlessRegion]);
    const block = regionBlock((getSolarActivity.format!(result)[0] as { text: string }).text, 3780);

    expect(block).toContain('Class: no spots (plage) | Area: none');
    expect(block).not.toContain('Class: /');
    expect(block).not.toContain('Spots: 0');
    expect(block).not.toMatch(/null|undefined|NaN/);
    // Its counts still render: zero is a real tally here.
    expect(block).toContain('Flares on 2026-06-04: C=0 M=0 X=0');
  });

  it('keeps an empty region list and include_regions=false unchanged', async () => {
    const empty = await runWithRegions([]);
    expect(empty.activeRegions).toEqual([]);
    expect((getSolarActivity.format!(empty)[0] as { text: string }).text).not.toContain(
      'Active Solar Regions',
    );

    const svc = useSvc({ getSolarRegions: vi.fn().mockResolvedValue([mockRegion]) });
    const skipped = await getSolarActivity.handler(
      getSolarActivity.input.parse({ include_regions: false }),
      createMockContext({ errors: getSolarActivity.errors }),
    );
    expect(skipped.activeRegions).toEqual([]);
    expect(svc.getSolarRegions).not.toHaveBeenCalled();
  });
});

/** The `CallToolResult` a client receives — the MCP SDK type, via the runner's own return. */
type ToolResult = Awaited<ReturnType<typeof runToolContract>>;

/** The `content[]` text of an assembled `CallToolResult`. */
function contentText(result: ToolResult): string {
  return (result.content?.[0] as { text?: string } | undefined)?.text ?? '';
}

/** Every forecast probability of one day, under both names, unpublished. */
const UNPUBLISHED_PROBABILITIES = {
  cClass1Day: null,
  cClassProbability: null,
  mClass1Day: null,
  mClassProbability: null,
  xClass1Day: null,
  xClassProbability: null,
  protons1Day: null,
  protonEventProbability: null,
};

/**
 * A missing upstream value is reported as missing, never as a 0 that reads as a
 * measurement or a forecaster's assessment (#56). Each case runs through
 * `runToolContract`, so the output schema parses the nulls and both surfaces are read.
 */
describe('getSolarActivity with missing proton and probability values (#56)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('reports no S level, rather than S0, when no ≥10 MeV reading exists', async () => {
    useSvc({ getProtonFlux: vi.fn().mockResolvedValue([]) });

    const result = await runToolContract(getSolarActivity, {});

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      latestProton: null,
      sScale: null,
      sScaleText: null,
    });
    const text = contentText(result);
    expect(text).toContain('**Radiation Storm:** Unavailable (no ≥10 MeV proton reading)');
    expect(text).not.toContain('No radiation storm');
    expect(text).not.toContain('S-scale');
  });

  it('still reports a real S0 for a reading below the S1 threshold', async () => {
    useSvc({ getProtonFlux: vi.fn().mockResolvedValue([makeProtonReading(0.27)]) });

    const result = await runToolContract(getSolarActivity, {});

    expect(result.structuredContent).toMatchObject({
      latestProton: { fluxPfu: 0.27, sScale: 0 },
      sScale: 0,
      sScaleText: 'No radiation storm',
    });
    expect(contentText(result)).toContain('**Radiation Storm:** No radiation storm (S-scale 0)');
  });

  it('renders a missing forecast probability as unavailable and a published 0 as 0%', async () => {
    useSvc({
      getSolarProbabilities: vi.fn().mockResolvedValue({
        polarCapAbsorption: null,
        probabilities: [
          {
            date: '2026-11-29T00:00:00.000Z',
            cClass1Day: null,
            cClassProbability: null,
            mClass1Day: 5,
            mClassProbability: 5,
            xClass1Day: 0,
            xClassProbability: 0,
            protons1Day: 1,
            protonEventProbability: 1,
          },
          { date: '2026-11-30T00:00:00.000Z', ...UNPUBLISHED_PROBABILITIES },
          { date: '2026-12-01T00:00:00.000Z', ...UNPUBLISHED_PROBABILITIES },
        ],
      }),
    });

    const result = await runToolContract(getSolarActivity, {});

    expect(result.isError).toBeFalsy();
    const { probabilities } = result.structuredContent as {
      probabilities: Record<string, unknown>[];
    };
    expect(probabilities[0]).toMatchObject({
      cClass1Day: null,
      cClassProbability: null,
      mClass1Day: 5,
      mClassProbability: 5,
      xClass1Day: 0,
      xClassProbability: 0,
    });
    expect(probabilities[1]).toMatchObject(UNPUBLISHED_PROBABILITIES);
    expect(probabilities[2]).toMatchObject(UNPUBLISHED_PROBABILITIES);

    const text = contentText(result);
    const section = text.slice(text.indexOf('### Flare Probabilities'));
    expect(section).toContain(
      '**2026-11-29T00:00:00.000Z:** C=unavailable | M=5% | X=0% | Proton=1%',
    );
    for (const date of ['2026-11-30T00:00:00.000Z', '2026-12-01T00:00:00.000Z']) {
      expect(section).toContain(
        `**${date}:** C=unavailable | M=unavailable | X=unavailable | Proton=unavailable`,
      );
    }
    // A null deprecated field agrees with its null alias, so no divergence line renders.
    expect(section).not.toContain('deprecated');
    expect(section).not.toMatch(/null|NaN|undefined/);
  });

  it('renders a missing region probability as unavailable, leaving the rest as published', async () => {
    useSvc({
      getSolarRegions: vi.fn().mockResolvedValue([
        { ...mockRegion, cFlareProbability: null, xFlareProbability: 0 },
        {
          ...spotlessRegion,
          cFlareProbability: null,
          mFlareProbability: null,
          xFlareProbability: null,
          protonProbability: null,
        },
        // Every probability published as 0, as the feed carried for plage 4582 on 2026-11-29.
        {
          ...spotlessRegion,
          region: 3779,
          cFlareProbability: 0,
          mFlareProbability: 0,
          xFlareProbability: 0,
          protonProbability: 0,
        },
      ]),
    });

    const result = await runToolContract(getSolarActivity, {});

    expect(result.isError).toBeFalsy();
    const { activeRegions } = result.structuredContent as {
      activeRegions: Record<string, unknown>[];
    };
    expect(activeRegions[0]).toMatchObject({
      cFlareProbability: null,
      mFlareProbability: 30,
      xFlareProbability: 0,
      protonProbability: 5,
    });
    expect(activeRegions[1]).toMatchObject({
      cFlareProbability: null,
      mFlareProbability: null,
      xFlareProbability: null,
      protonProbability: null,
    });
    expect(activeRegions[2]).toMatchObject({
      cFlareProbability: 0,
      mFlareProbability: 0,
      xFlareProbability: 0,
      protonProbability: 0,
    });
    const text = contentText(result);
    expect(text).toContain('Flare probability, following day: C=unavailable M=30% X=0% Proton=5%');
    expect(text).toContain(
      'Flare probability, following day: C=unavailable M=unavailable X=unavailable Proton=unavailable',
    );
    expect(text).toContain('Flare probability, following day: C=0% M=0% X=0% Proton=0%');
  });
});

/**
 * The #56 reproductions and the X-ray null-flux failure, replayed through the real
 * service: each body, bare `NaN` tokens included, goes through `fetchFeed`'s repair and
 * the service normalizers before the handler sees it. Only `globalThis.fetch` is stubbed.
 */
describe('getSolarActivity replayed through the real service with missing upstream values', () => {
  const realFetch = globalThis.fetch;
  const PROTON_PATH = '/json/goes/primary/integral-protons-plot-3-day.json';
  const XRAY_PATH = '/json/goes/primary/xrays-6-hour.json';
  const ELECTRON_1D_PATH = '/json/goes/primary/integral-electrons-1-day.json';
  const ELECTRON_3D_PATH = '/json/goes/primary/integral-electrons-3-day.json';
  const ELECTRON_7D_PATH = '/json/goes/primary/integral-electrons-7-day.json';
  let bodies: Record<string, string>;
  let fetchPaths: string[];

  beforeEach(async () => {
    vi.resetAllMocks();
    const actual = await vi.importActual<
      typeof import('@/services/space-weather/space-weather-service.js')
    >('@/services/space-weather/space-weather-service.js');
    mockGetSpaceWeatherService.mockReturnValue(
      new actual.SpaceWeatherService({ mcpServerVersion: '0.0.0-test' } as never, {} as never),
    );
    bodies = {
      [XRAY_PATH]: '[]',
      '/json/goes/primary/xray-flares-7-day.json': '[]',
      '/json/f107_cm_flux.json': '[]',
      '/json/solar_probabilities.json': '[]',
      [PROTON_PATH]: '[]',
      [ELECTRON_1D_PATH]: '[]',
      '/json/solar_regions.json': '[]',
    };
    fetchPaths = [];
    globalThis.fetch = vi.fn((input: unknown) => {
      const { pathname } = new URL(String(input));
      fetchPaths.push(pathname);
      const body = bodies[pathname];
      return body === undefined
        ? Promise.reject(new Error(`Unstubbed SWPC path: ${pathname}`))
        : Promise.resolve(new Response(body, { status: 200 }));
    }) as unknown as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.useRealTimers();
  });

  it('answers with the newest finite proton and X-ray readings when the newest record is NaN', async () => {
    bodies[PROTON_PATH] = `[${[
      '{"time_tag":"2026-11-29T18:20:00Z","satellite":18,"flux":0.27,"energy":">=10 MeV"}',
      '{"time_tag":"2026-11-29T18:25:00Z","satellite":18,"flux":NaN,"energy":">=10 MeV"}',
    ].join(',')}]`;
    bodies[XRAY_PATH] = `[${[
      '{"time_tag":"2026-11-29T18:20:00Z","satellite":18,"flux":3.9e-7,"energy":"0.1-0.8nm"}',
      '{"time_tag":"2026-11-29T18:21:00Z","satellite":18,"flux":NaN,"energy":"0.1-0.8nm"}',
    ].join(',')}]`;

    const result = await runToolContract(getSolarActivity, {});

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      latestXray: { timeTag: '2026-11-29T18:20:00Z', fluxWm2Value: 3.9e-7, flareClassFull: 'B3.9' },
      latestProton: { timeTag: '2026-11-29T18:20:00Z', fluxPfu: 0.27, sScale: 0 },
      sScale: 0,
      sScaleText: 'No radiation storm',
    });
    const text = contentText(result);
    expect(text).toContain('**Flux:** 3.9e-7 W/m²');
    expect(text).toContain('**Flux:** 0.27 pfu');
    expect(text).toContain('**Radiation Storm:** No radiation storm (S-scale 0)');
  });

  it('reads the archive once among seven default feeds and preserves each M column (#82)', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-15T03:35:00Z') });
    bodies['/json/solar_probabilities.json'] = JSON.stringify([
      { date: '2026-12-14', m_class_1_day: 5, m_class_2_day: 10, m_class_3_day: 10 },
    ]);
    const result = await runToolContract(getSolarActivity, {});
    expect(fetchPaths).toHaveLength(7);
    expect(fetchPaths.filter((path) => path === '/json/solar_probabilities.json')).toHaveLength(1);
    expect(result.structuredContent).toMatchObject({
      probabilities: [
        { date: '2026-12-15T00:00:00.000Z', mClass1Day: 5, mClassProbability: 5 },
        { date: '2026-12-16T00:00:00.000Z', mClass1Day: 10, mClassProbability: 10 },
        { date: '2026-12-17T00:00:00.000Z', mClass1Day: 10, mClassProbability: 10 },
      ],
    });
    expect(contentText(result).match(/M=\d+%/g)).toEqual(['M=5%', 'M=10%', 'M=10%']);
  });

  it.each([
    { rows: [] },
    { rows: [{ date: '2026-12-15' }] },
    { rows: [{ date: '2026-12-16T00:00:00Z' }] },
  ])('reports unavailable forecasts for $rows (#82)', async ({ rows }) => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-15T03:35:00Z') });
    bodies['/json/solar_probabilities.json'] = JSON.stringify(rows);
    const result = await runToolContract(getSolarActivity, {});
    expect(result.structuredContent).toMatchObject({ probabilities: [], polarCapAbsorption: null });
    expect(contentText(result)).toContain('Unavailable (no forecast dated before today UTC)');
    expect(contentText(result)).toContain('**Polar cap absorption (24-hour PCAF):** Unavailable');
  });

  const flags = ['green', 'Yellow', 'Red', 'In Progress', null, undefined];
  it.each(flags)('reports one 24-hour PCAF on a stale forecast: %s (#79)', async (flag) => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-15T03:35:00Z') });
    const stale = { date: '2026-12-10', m_class_1_day: 20, m_class_2_day: 20, m_class_3_day: 15 };
    bodies['/json/solar_probabilities.json'] = JSON.stringify([
      { date: '2026-12-15', polar_cap_absorption: 'today' },
      { ...stale, polar_cap_absorption: flag },
      { date: '2026-12-09', polar_cap_absorption: 'older' },
    ]);
    const result = await runToolContract(getSolarActivity, {});
    expect(result.structuredContent).toMatchObject({
      polarCapAbsorption: flag ?? null,
      probabilities: [
        { date: '2026-12-11T00:00:00.000Z', mClassProbability: 20 },
        { date: '2026-12-12T00:00:00.000Z', mClassProbability: 20 },
        { date: '2026-12-13T00:00:00.000Z', mClassProbability: 15 },
      ],
    });
    const lines = contentText(result).split('\n');
    expect(lines.filter((line) => line.includes('PCAF'))).toEqual([
      `**Polar cap absorption (24-hour PCAF):** ${flag ?? 'Unavailable'}`,
    ]);
    expect(fetchPaths).toHaveLength(7);
  });

  it('answers the issue #56 feeds with null S fields and null probabilities on both surfaces', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-30T00:00:00Z') });
    bodies[PROTON_PATH] = `[${[
      '{"time_tag":"2026-11-29T18:20:00Z","satellite":18,"flux":null,"energy":">=10 MeV"}',
      '{"time_tag":"2026-11-29T18:25:00Z","satellite":18,"flux":NaN,"energy":">=10 MeV"}',
    ].join(',')}]`;
    bodies['/json/solar_probabilities.json'] = JSON.stringify([
      {
        date: '2026-11-29T00:00:00',
        c_class_1_day: null,
        m_class_1_day: 5,
        x_class_1_day: 1,
        '10mev_protons_1_day': 1,
      },
    ]);
    bodies['/json/solar_regions.json'] = JSON.stringify([
      {
        observed_date: '2026-11-29',
        region: 4585,
        latitude: 10,
        longitude: -34,
        location: 'N10W34',
        area: 100,
        spot_class: 'Dao',
        number_spots: 8,
        mag_class: 'B',
        c_xray_events: 0,
        m_xray_events: 0,
        x_xray_events: 0,
        c_flare_probability: null,
        m_flare_probability: 5,
        x_flare_probability: 1,
        proton_probability: 1,
        first_date: '2026-11-28T11:05:46',
      },
    ]);

    const result = await runToolContract(getSolarActivity, {});

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      activeRegions: Record<string, unknown>[];
      probabilities: Record<string, unknown>[];
    };
    expect(structured).toMatchObject({ latestProton: null, sScale: null, sScaleText: null });
    expect(structured.probabilities[0]).toMatchObject({
      date: '2026-11-30T00:00:00.000Z',
      cClass1Day: null,
      cClassProbability: null,
      mClass1Day: 5,
      mClassProbability: 5,
    });
    expect(structured.probabilities[1]).toMatchObject(UNPUBLISHED_PROBABILITIES);
    expect(structured.activeRegions[0]).toMatchObject({
      cFlareProbability: null,
      mFlareProbability: 5,
      xFlareProbability: 1,
      protonProbability: 1,
    });
    const text = contentText(result);
    expect(text).toContain('**Radiation Storm:** Unavailable (no ≥10 MeV proton reading)');
    expect(text).not.toContain('No radiation storm');
    expect(text).not.toContain('S-scale');
    expect(text).toContain('**2026-11-30T00:00:00.000Z:** C=unavailable | M=5% | X=1% | Proton=1%');
    expect(text).toContain('Flare probability, following day: C=unavailable M=5% X=1% Proton=1%');
  });

  it('counts distinct usable electron slots and only the gaps between them', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-13T17:15:00Z') });
    try {
      const sample = (time: string, flux: number | null) => ({
        time_tag: `2026-12-13T${time}Z`,
        satellite: 19,
        energy: '>=2 MeV',
        flux,
      });
      bodies[ELECTRON_1D_PATH] = JSON.stringify([
        sample('17:00:00', 0),
        sample('16:15:00', 500),
        sample('16:15:00.000', 1100),
        sample('16:15:00', 1200),
        sample('16:20:00', -9999),
        sample('16:25:00', -1),
        sample('16:30:00', null),
        sample('16:35:00', 0),
        sample('16:35:00', 1000),
        sample('17:05:00', null),
      ]);
      const result = await runToolContract(getSolarActivity, { electron_hours: 1 });
      expect(result.structuredContent).toMatchObject({
        latestElectron: { fluxPfu: 0 },
        electronWindow: {
          observedMinutes: 15,
          gapMinutes: 35,
          firstReading: '2026-12-13T16:15:00.000Z',
          lastReading: '2026-12-13T17:00:00Z',
          maxPfu: 1200,
          maxTime: '2026-12-13T16:15:00Z',
          minutesAbove1000: 10,
        },
      });
      const text = contentText(result);
      expect(text).toContain('15 min observed, 35 min missing');
      expect(text).toContain('2026-12-13T16:15:00.000Z to 2026-12-13T17:00:00Z');
      expect(text).toContain('**≥1000 pfu:** 10 min');
    } finally {
      vi.useRealTimers();
    }
  });

  it('fetches exactly 7 feeds on default call and 7 feeds with electron_hours=168, reusing the single electron fetch (#68)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-13T17:15:00Z'));

      // Live 2026-12-13 capture slice: includes trailing NaN/negative fills, the real
      // 25-minute gap (16:30 -> 16:55 on Dec 08), the Dec 09 peak, and latest Dec 13 reading.
      bodies[ELECTRON_1D_PATH] = `[${[
        '{"time_tag":"2026-12-13T17:05:00Z","satellite":19,"flux":1184.51220703125,"energy":">=2 MeV"}',
        '{"time_tag":"2026-12-13T17:10:00Z","satellite":19,"flux":1212.0919189453125,"energy":">=2 MeV"}',
        '{"time_tag":"2026-12-13T17:15:00Z","satellite":19,"flux":NaN,"energy":">=2 MeV"}',
      ].join(',')}]`;

      const defaultResult = await runToolContract(getSolarActivity, {});
      expect(defaultResult.isError).toBeFalsy();
      expect(fetchPaths).toHaveLength(7);
      expect(fetchPaths.filter((p) => p.includes('integral-electrons'))).toEqual([
        ELECTRON_1D_PATH,
      ]);
      const defaultStructured = defaultResult.structuredContent as Record<string, unknown>;
      expect(defaultStructured.latestElectron).toEqual({
        timeTag: '2026-12-13T17:10:00Z',
        fluxPfu: 1212,
        energy: '>=2 MeV',
        satellite: 19,
        alertThresholdPfu: 1000,
      });
      expect('electronWindow' in defaultStructured).toBe(false);
      const defaultText = contentText(defaultResult);
      expect(defaultText).toContain('### Electron Flux (≥2 MeV)');
      expect(defaultText).toContain('1212 pfu (alert threshold 1000 pfu)');
      expect(defaultText).not.toContain('Window Peak');

      // Now call with electron_hours=168: must fetch ONLY 7-day (not 1-day), still 7 total requests.
      fetchPaths = [];
      delete bodies[ELECTRON_1D_PATH];
      bodies[ELECTRON_7D_PATH] = `[${[
        '{"time_tag":"2026-12-08T16:30:00Z","satellite":19,"flux":3254.369140625,"energy":">=2 MeV"}',
        '{"time_tag":"2026-12-08T16:55:00Z","satellite":19,"flux":4,"energy":">=2 MeV"}',
        '{"time_tag":"2026-12-09T15:10:00Z","satellite":19,"flux":4681.10302734375,"energy":">=2 MeV"}',
        '{"time_tag":"2026-12-13T17:10:00Z","satellite":19,"flux":1212.0919189453125,"energy":">=2 MeV"}',
        '{"time_tag":"2026-12-13T17:15:00Z","satellite":19,"flux":-100000,"energy":">=2 MeV"}',
      ].join(',')}]`;

      const weekResult = await runToolContract(getSolarActivity, { electron_hours: 168 });
      expect(weekResult.isError).toBeFalsy();
      expect(fetchPaths).toHaveLength(7);
      expect(fetchPaths.filter((p) => p.includes('integral-electrons'))).toEqual([
        ELECTRON_7D_PATH,
      ]);
      const weekStructured = weekResult.structuredContent as Record<string, unknown>;
      expect(weekStructured.latestElectron).toEqual({
        timeTag: '2026-12-13T17:10:00Z',
        fluxPfu: 1212,
        energy: '>=2 MeV',
        satellite: 19,
        alertThresholdPfu: 1000,
      });
      expect(weekStructured.electronWindow).toEqual({
        observedMinutes: 20,
        gapMinutes: 7225,
        firstReading: '2026-12-08T16:30:00Z',
        lastReading: '2026-12-13T17:10:00Z',
        maxPfu: 4681.1,
        maxTime: '2026-12-09T15:10:00Z',
        minutesAbove1000: 15,
        firstAbove1000: '2026-12-08T16:30:00Z',
        lastAbove1000: '2026-12-13T17:10:00Z',
      });
      const weekText = contentText(weekResult);
      expect(weekText).toContain('**Window Peak:** 4681.1 pfu at 2026-12-09T15:10:00Z');
      expect(weekText).toContain(
        '**≥1000 pfu:** 15 min (2026-12-08T16:30:00Z to 2026-12-13T17:10:00Z)',
      );

      // And 48 h with include_regions=false: 6 total requests, hitting only 3-day.
      fetchPaths = [];
      delete bodies[ELECTRON_7D_PATH];
      bodies[ELECTRON_3D_PATH] = JSON.stringify([
        {
          time_tag: '2026-12-12T17:20:00Z',
          satellite: 19,
          flux: 803.431640625,
          energy: '>=2 MeV',
        },
      ]);
      const midResult = await runToolContract(getSolarActivity, {
        include_regions: false,
        electron_hours: 48,
      });
      expect(midResult.isError).toBeFalsy();
      expect(fetchPaths).toHaveLength(6);
      expect(fetchPaths.filter((p) => p.includes('integral-electrons'))).toEqual([
        ELECTRON_3D_PATH,
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * The past-hour X-ray window and the flare window are elapsed time from one clock
 * read, so a DST transition in the process zone (America/Los_Angeles, pinned in
 * vitest.config.ts) changes neither window's length nor its inclusive edge (#58).
 */
describe('getSolarActivity windows across daylight-saving transitions (#58)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Call the tool at `now`; return the X-ray and flare time tags it kept, plus the rendered text. */
  async function windowsAt(now: string, xrayTags: string[], flareBegins: string[] = []) {
    vi.setSystemTime(new Date(now));
    useSvc({
      getXrayFlux: vi.fn().mockResolvedValue(
        xrayTags.map((timeTag) => ({
          timeTag,
          satellite: 18,
          fluxWm2: 1e-6,
          energy: '0.1-0.8nm',
        })),
      ),
      getXrayFlares: vi
        .fn()
        .mockResolvedValue(
          flareBegins.map((beginTime) =>
            makeFlare(0, { beginTime, maxTime: beginTime, endTime: beginTime }),
          ),
        ),
    });
    const result = await runToolContract(getSolarActivity, {});
    const text = contentText(result);
    expect(result.isError, text).toBeFalsy();
    const structured = result.structuredContent as {
      recentXray: { timeTag: string }[];
      recentFlares: { beginTime: string }[];
    };
    return {
      xrayKept: structured.recentXray.map((r) => r.timeTag),
      flaresKept: structured.recentFlares.map((f) => f.beginTime),
      text,
    };
  }

  it('runs in a DST-observing zone, pinned in vitest.config.ts', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('America/Los_Angeles');
    expect(new Date('2026-01-15T12:00:00Z').getTimezoneOffset()).toBe(480); // PST
    expect(new Date('2026-07-15T12:00:00Z').getTimezoneOffset()).toBe(420); // PDT
  });

  it('keeps the past hour of readings just after a spring-forward transition', async () => {
    // 10:30Z on 2026-03-08 is 03:30 PDT, 30 minutes after the clocks sprang forward.
    // One local hour earlier is 02:30, which does not exist and resolves to 03:30,
    // which would make a 0-minute window.
    const { xrayKept, text } = await windowsAt('2026-03-08T10:30:00Z', [
      '2026-03-08T09:30:00Z',
      '2026-03-08T10:00:00Z',
    ]);
    expect(xrayKept).toEqual(['2026-03-08T09:30:00Z', '2026-03-08T10:00:00Z']);
    expect(text).toContain('2026-03-08T09:30:00Z');
  });

  it('drops a reading 90 minutes old just after a fall-back transition, and keeps a 24-hour flare window', async () => {
    // 09:30Z on 2026-11-01 is 01:30 PST; one local hour earlier is 00:30 PDT, which
    // would make a 2-hour window.
    const { xrayKept, flaresKept, text } = await windowsAt(
      '2026-11-01T09:30:00Z',
      ['2026-11-01T08:00:00Z', '2026-11-01T09:00:00Z'],
      ['2026-10-31T09:00:00Z', '2026-10-31T09:30:00Z'],
    );
    expect(xrayKept).toEqual(['2026-11-01T09:00:00Z']);
    expect(text).not.toContain('2026-11-01T08:00:00Z');
    expect(flaresKept).toEqual(['2026-10-31T09:30:00Z']);
    expect(text).not.toContain('2026-10-31T09:00:00Z');
  });

  it('keeps the same past-hour window on a day with no transition (control)', async () => {
    const { xrayKept } = await windowsAt('2026-06-24T06:00:00Z', [
      '2026-06-24T04:30:00Z',
      '2026-06-24T05:00:00Z',
      '2026-06-24T05:30:00Z',
    ]);
    expect(xrayKept).toEqual(['2026-06-24T05:00:00Z', '2026-06-24T05:30:00Z']);
  });
});

/**
 * Flare source-region attribution from SWPC's edited events (#60), at the handler seam:
 * the service double stands in for the edited-events lookup, so these cases cover the
 * input, the row fields, the rendered suffix, and the notice. The match itself is tested
 * against real feed records in tests/services/space-weather-service.test.ts, and the
 * fetch, deadline, cancellation, and degrade paths through the real retry loop in
 * tests/services/feed-failure-contract.test.ts.
 */
describe('getSolarActivity flare source regions (#60)', () => {
  /** The keys every flare row carried before #60, and still carries alone with the input off. */
  const FLARE_KEYS = [
    'beginTime',
    'maxTime',
    'endTime',
    'beginClass',
    'maxClass',
    'endClass',
    'peakFluxWm2',
    'rScale',
    'satellite',
  ];

  /** Three flares, one per attribution status the lookup double below gives them. */
  const FLARES: XrayFlare[] = [
    {
      beginTime: '2026-11-27T10:48:00Z',
      maxTime: '2026-11-27T10:58:00Z',
      endTime: '2026-11-27T11:08:00Z',
      beginClass: 'B2.3',
      maxClass: 'B4.4',
      endClass: 'B2.9',
      peakFluxWm2: 4.4e-7,
      satellite: 18,
    },
    {
      beginTime: '2026-11-27T18:41:00Z',
      maxTime: '2026-11-27T18:49:00Z',
      endTime: '2026-11-27T18:53:00Z',
      beginClass: 'B5.9',
      maxClass: 'C3.9',
      endClass: 'C2.1',
      peakFluxWm2: 3.9e-6,
      satellite: 18,
    },
    {
      beginTime: '2026-11-27T23:10:00Z',
      maxTime: '2026-11-27T23:15:00Z',
      endTime: null,
      beginClass: 'B2.0',
      maxClass: 'B3.0',
      endClass: null,
      peakFluxWm2: 3e-7,
      satellite: 18,
    },
  ];

  const ATTRIBUTION: Record<string, unknown> = {
    '2026-11-27T10:48:00Z': { status: 'unassigned' },
    '2026-11-27T18:41:00Z': { status: 'assigned', region: 4584 },
    '2026-11-27T23:10:00Z': { status: 'not_yet_edited' },
  };

  const regionOf = vi.fn(
    (flare: Pick<XrayFlare, 'beginTime' | 'satellite'>) => ATTRIBUTION[flare.beginTime],
  );

  type Structured = {
    recentFlares: Record<string, unknown>[];
    activeRegions: unknown[];
    probabilities: unknown[];
    notice?: string;
  };

  function structuredOf(result: ToolResult): Structured {
    expect(result.isError).toBeFalsy();
    return result.structuredContent as Structured;
  }

  /** Every `content[]` text block joined — format()'s block and the enrichment trailer's. */
  function textOf(result: ToolResult): string {
    return (result.content ?? [])
      .map((block) => (block as { text?: string }).text ?? '')
      .join('\n');
  }

  /** The rendered flare-event lines, in row order. */
  function flareLines(text: string): string[] {
    const section = text.split('### Flare Events\n')[1] ?? '';
    return section.split('\n').filter((line) => line.startsWith('- '));
  }

  beforeEach(() => {
    vi.resetAllMocks();
    regionOf.mockImplementation((flare) => ATTRIBUTION[flare.beginTime]);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-28T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('defaults include_source_region to false and accepts only a boolean', () => {
    expect(getSolarActivity.input.parse({}).include_source_region).toBe(false);
    expect(
      getSolarActivity.input.parse({ include_source_region: true }).include_source_region,
    ).toBe(true);
    expect(() => getSolarActivity.input.parse({ include_source_region: 'true' })).toThrow();
  });

  it('reads no edited events and keeps exactly the nine flare keys when the input is omitted', async () => {
    const getFlareSourceRegions = vi.fn();
    useSvc({ getXrayFlares: vi.fn().mockResolvedValue(FLARES), getFlareSourceRegions });

    const omitted = await runToolContract(getSolarActivity, { flare_hours: 168 });

    expect(getFlareSourceRegions).not.toHaveBeenCalled();
    const structured = structuredOf(omitted);
    expect(structured.recentFlares.map((row) => Object.keys(row))).toEqual([
      FLARE_KEYS,
      FLARE_KEYS,
      FLARE_KEYS,
    ]);
    expect(structured.notice).toBeUndefined();
    const lines = flareLines(textOf(omitted));
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line.endsWith('| GOES-18')).toBe(true);
    expect(textOf(omitted)).not.toContain('Region:');
  });

  it('answers include_source_region=false byte-identically to the input omitted, reading no edited events', async () => {
    const getFlareSourceRegions = vi.fn();
    useSvc({ getXrayFlares: vi.fn().mockResolvedValue(FLARES), getFlareSourceRegions });

    const omitted = await runToolContract(getSolarActivity, { flare_hours: 168 });
    const disabled = await runToolContract(getSolarActivity, {
      flare_hours: 168,
      include_source_region: false,
    });

    expect(disabled.isError).toBeFalsy();
    expect(JSON.stringify(disabled)).toBe(JSON.stringify(omitted));
    expect(getFlareSourceRegions).not.toHaveBeenCalled();
  });

  it('tags each flare with its source region and status on both surfaces when the input is true', async () => {
    const getFlareSourceRegions = vi.fn().mockResolvedValue({ status: 'available', regionOf });
    useSvc({ getXrayFlares: vi.fn().mockResolvedValue(FLARES), getFlareSourceRegions });

    const result = await runToolContract(getSolarActivity, {
      flare_hours: 168,
      include_source_region: true,
    });

    expect(getFlareSourceRegions).toHaveBeenCalledTimes(1);
    expect(regionOf.mock.calls.map(([flare]) => [flare.satellite, flare.beginTime])).toEqual([
      [18, '2026-11-27T10:48:00Z'],
      [18, '2026-11-27T18:41:00Z'],
      [18, '2026-11-27T23:10:00Z'],
    ]);
    const structured = structuredOf(result);
    expect(
      structured.recentFlares.map(({ sourceRegion, sourceRegionStatus }) => ({
        sourceRegion,
        sourceRegionStatus,
      })),
    ).toEqual([
      { sourceRegion: null, sourceRegionStatus: 'unassigned' },
      { sourceRegion: 4584, sourceRegionStatus: 'assigned' },
      { sourceRegion: null, sourceRegionStatus: 'not_yet_edited' },
    ]);
    expect(structured.recentFlares[0]!).toMatchObject({ beginTime: FLARES[0]!.beginTime });
    expect(Object.keys(structured.recentFlares[0]!)).toEqual([
      ...FLARE_KEYS,
      'sourceRegion',
      'sourceRegionStatus',
    ]);
    expect(structured.notice).toBeUndefined();

    const lines = flareLines(textOf(result));
    expect(lines).toHaveLength(3);
    expect(lines[0]!.endsWith('| GOES-18 | Region: none credited yet')).toBe(true);
    expect(lines[1]!.endsWith('| GOES-18 | Region: AR4584')).toBe(true);
    expect(lines[2]!.endsWith('| GOES-18 | Region: not yet edited')).toBe(true);
  });

  it.each([
    { reason: 'feed_unavailable', guidance: 'Retry in 30–60 seconds' },
    { reason: 'feed_moved', guidance: 'Retrying will not help' },
  ])(
    'omits the region fields, keeps the rest of the answer, and says why when the edited feed is $reason',
    async ({ reason, guidance }) => {
      useSvc({
        getXrayFlares: vi.fn().mockResolvedValue(FLARES),
        getSolarProbabilities: vi.fn().mockResolvedValue(mockForecast),
        getSolarRegions: vi.fn().mockResolvedValue([mockRegion]),
        getFlareSourceRegions: vi.fn().mockResolvedValue({ status: 'unavailable', reason }),
      });

      const result = await runToolContract(getSolarActivity, {
        flare_hours: 168,
        include_source_region: true,
      });

      const structured = structuredOf(result);
      expect(structured.recentFlares.map((row) => Object.keys(row))).toEqual([
        FLARE_KEYS,
        FLARE_KEYS,
        FLARE_KEYS,
      ]);
      expect(structured.recentFlares.map((row) => row.maxClass)).toEqual(['B4.4', 'C3.9', 'B3.0']);
      expect(structured.activeRegions).toHaveLength(1);
      expect(structured.probabilities).toHaveLength(2);
      expect(structured.notice).toContain('Source-region attribution is unavailable');
      expect(structured.notice).toContain(guidance);
      const text = textOf(result);
      expect(text).not.toContain('Region:');
      expect(text).toContain('Source-region attribution is unavailable');
      expect(text).toContain(guidance);
      expect(text).toContain('**AR3782**');
    },
  );

  it('joins an empty flare window and an attribution failure into one notice', async () => {
    // Two hours past the newest fixture flare, so a 1-hour window holds none.
    vi.setSystemTime(new Date('2026-11-28T01:10:00Z'));
    useSvc({
      getXrayFlares: vi.fn().mockResolvedValue(FLARES),
      getFlareSourceRegions: vi
        .fn()
        .mockResolvedValue({ status: 'unavailable', reason: 'feed_unavailable' }),
    });

    const result = await runToolContract(getSolarActivity, {
      flare_hours: 1,
      include_source_region: true,
    });

    const structured = structuredOf(result);
    expect(structured.recentFlares).toHaveLength(0);
    expect(structured.notice).toContain('No flare events began in the requested 1-hour window');
    expect(structured.notice).toContain('the newest flare the feed carries is B3.0');
    expect(structured.notice).toContain('Source-region attribution is unavailable');
    const text = textOf(result);
    expect(text).toContain('No flare events began in the requested 1-hour window');
    expect(text).toContain('Source-region attribution is unavailable');
  });

  it('adds no attribution notice to an empty window when the lookup answered', async () => {
    vi.setSystemTime(new Date('2026-11-28T01:10:00Z'));
    useSvc({
      getXrayFlares: vi.fn().mockResolvedValue(FLARES),
      getFlareSourceRegions: vi.fn().mockResolvedValue({ status: 'available', regionOf }),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({ flare_hours: 1, include_source_region: true });
    await getSolarActivity.handler(input, ctx);

    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toContain('No flare events began in the requested 1-hour window');
    expect(notice).not.toContain('Source-region attribution');
  });

  it('fails the call when the lookup rejects, as it does only on caller cancellation', async () => {
    const cancelled = new DOMException('The operation was aborted.', 'AbortError');
    useSvc({
      getXrayFlares: vi.fn().mockResolvedValue(FLARES),
      getFlareSourceRegions: vi.fn().mockRejectedValue(cancelled),
    });

    const ctx = createMockContext({ errors: getSolarActivity.errors });
    const input = getSolarActivity.input.parse({ flare_hours: 168, include_source_region: true });

    await expect(getSolarActivity.handler(input, ctx)).rejects.toBe(cancelled);
  });
});

describe('getSolarActivity electron flux (#68)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-13T17:15:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps exact GOES thresholds on both surfaces', async () => {
    useSvc({
      getProtonFlux: vi.fn().mockResolvedValue([makeProtonReading(10)]),
      getElectronFlux: vi
        .fn()
        .mockResolvedValue([makeElectronReading('2026-12-13T17:10:00Z', 1000)]),
      getXrayFlux: vi.fn().mockResolvedValue([makeXrayReading(0, 1e-5)]),
      getXrayFlares: vi
        .fn()
        .mockResolvedValue([makeFlare(0, { peakFluxWm2: 1e-5, maxClass: 'M1.0' })]),
    });
    const result = await runToolContract(getSolarActivity, { electron_hours: 168 });
    expect(result.structuredContent).toMatchObject({
      latestProton: { fluxPfu: 10, sScale: 1 },
      latestElectron: { fluxPfu: 1000 },
      electronWindow: { maxPfu: 1000, minutesAbove1000: 5 },
      latestXray: { fluxWm2: '1.0e-5 W/m²', fluxWm2Value: 1e-5, flareClassFull: 'M1.0' },
      recentFlares: [{ peakFluxWm2: 1e-5, rScale: 1 }],
    });
    const text = contentText(result);
    expect(text).toContain('10 pfu | **S1**');
    expect(text).toContain('1000 pfu (alert threshold 1000 pfu)');
    expect(text).toContain('**≥1000 pfu:** 5 min');
    expect(text).toContain('1.0e-5 W/m² (raw 0.00001)');
    expect(text).toContain('0.00001 W/m² — **R1**');
  });

  it('validates electron_hours as an optional integer in 1–168', () => {
    expect(getSolarActivity.input.parse({}).electron_hours).toBeUndefined();
    for (const valid of [1, 24, 25, 72, 73, 168]) {
      expect(getSolarActivity.input.parse({ electron_hours: valid }).electron_hours).toBe(valid);
    }
    for (const invalid of [0, -1, 169, 1.5, '24', Number.NaN, null]) {
      expect(() => getSolarActivity.input.parse({ electron_hours: invalid })).toThrow();
    }
  });

  it.each([
    { hours: undefined, expectedSpan: '1-day' },
    { hours: 1, expectedSpan: '1-day' },
    { hours: 24, expectedSpan: '1-day' },
    { hours: 25, expectedSpan: '3-day' },
    { hours: 72, expectedSpan: '3-day' },
    { hours: 73, expectedSpan: '7-day' },
    { hours: 168, expectedSpan: '7-day' },
  ])(
    'calls getElectronFlux once with span=$expectedSpan when electron_hours=$hours',
    async ({ hours, expectedSpan }) => {
      const getElectronFlux = vi
        .fn()
        .mockResolvedValue([makeElectronReading('2026-12-13T17:10:00Z', 1212.0919189453125)]);
      useSvc({ getElectronFlux });

      const result = await runToolContract(
        getSolarActivity,
        hours === undefined ? {} : { electron_hours: hours },
      );

      expect(result.isError).toBeFalsy();
      expect(getElectronFlux).toHaveBeenCalledTimes(1);
      expect(getElectronFlux.mock.calls[0]?.[1]).toBe(expectedSpan);
      const structured = result.structuredContent as Record<string, unknown>;
      expect(structured.latestElectron).toEqual({
        timeTag: '2026-12-13T17:10:00Z',
        fluxPfu: 1212,
        energy: '>=2 MeV',
        satellite: 19,
        alertThresholdPfu: 1000,
      });
      if (hours === undefined) {
        expect('electronWindow' in structured).toBe(false);
      } else {
        expect(structured.electronWindow).toBeDefined();
      }
    },
  );

  it.each([
    [999.96, 999.9, 0],
    [999.9999999999999, 999.9, 0],
    [1000.04, 1000, 5],
    [0.09999999999999999, 0, 0],
    [0.1, 0.1, 0],
  ])('displays %s pfu as %s with %s minutes above threshold', async (raw, displayed, minutes) => {
    useSvc({
      getElectronFlux: vi
        .fn()
        .mockResolvedValue([makeElectronReading('2026-12-13T17:10:00Z', raw)]),
    });
    const result = await runToolContract(getSolarActivity, { electron_hours: 1 });
    expect(result.structuredContent).toMatchObject({
      latestElectron: { fluxPfu: displayed },
      electronWindow: { maxPfu: displayed, minutesAbove1000: minutes },
    });
    const text = contentText(result);
    expect(text).toContain(`**Flux:** ${displayed} pfu`);
    expect(text).toContain(`**Window Peak:** ${displayed} pfu`);
    expect(text).toContain(`**≥1000 pfu:** ${minutes} min`);
  });

  it('evaluates >=1000 threshold and peak on raw flux before truncation', async () => {
    // 999.99 beats 999.96 even though both display as 999.9.
    useSvc({
      getElectronFlux: vi
        .fn()
        .mockResolvedValue([
          makeElectronReading('2026-12-13T16:55:00Z', 999.96),
          makeElectronReading('2026-12-13T17:00:00Z', 999.99),
          makeElectronReading('2026-12-13T17:05:00Z', 323.14),
        ]),
    });

    const result = await runToolContract(getSolarActivity, { electron_hours: 1 });
    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      latestElectron: Record<string, unknown>;
      electronWindow: Record<string, unknown>;
    };
    expect(structured.latestElectron).toEqual({
      timeTag: '2026-12-13T17:05:00Z',
      fluxPfu: 323.1,
      energy: '>=2 MeV',
      satellite: 19,
      alertThresholdPfu: 1000,
    });
    expect(structured.electronWindow).toEqual({
      observedMinutes: 15,
      gapMinutes: 0,
      firstReading: '2026-12-13T16:55:00Z',
      lastReading: '2026-12-13T17:05:00Z',
      maxPfu: 999.9,
      maxTime: '2026-12-13T17:00:00Z',
      minutesAbove1000: 0,
      firstAbove1000: null,
      lastAbove1000: null,
    });
    const text = contentText(result);
    expect(text).toContain('**Window Peak:** 999.9 pfu at 2026-12-13T17:00:00Z');
    expect(text).toContain('**≥1000 pfu:** 0 min (none ≥1000 pfu)');
    expect(text).not.toMatch(/null|undefined|NaN/);
  });

  it('counts an exact 1000 pfu reading and does not bridge feed gaps', async () => {
    // The 25-minute jump skips four slots. Three qualifying readings count for 15 minutes.
    useSvc({
      getElectronFlux: vi
        .fn()
        .mockResolvedValue([
          makeElectronReading('2026-12-13T16:25:00Z', 1000),
          makeElectronReading('2026-12-13T16:30:00Z', 3254.369140625),
          makeElectronReading('2026-12-13T16:55:00Z', 4),
          makeElectronReading('2026-12-13T17:00:00Z', 4647.54),
        ]),
    });

    const result = await runToolContract(getSolarActivity, { electron_hours: 2 });
    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as { electronWindow: Record<string, unknown> };
    expect(structured.electronWindow).toEqual({
      observedMinutes: 20,
      gapMinutes: 20,
      firstReading: '2026-12-13T16:25:00Z',
      lastReading: '2026-12-13T17:00:00Z',
      maxPfu: 4647.5,
      maxTime: '2026-12-13T17:00:00Z',
      minutesAbove1000: 15,
      firstAbove1000: '2026-12-13T16:25:00Z',
      lastAbove1000: '2026-12-13T17:00:00Z',
    });
    const text = contentText(result);
    expect(text).toContain('**Window Peak:** 4647.5 pfu at 2026-12-13T17:00:00Z');
    expect(text).toContain('**≥1000 pfu:** 15 min (2026-12-13T16:25:00Z to 2026-12-13T17:00:00Z)');
  });

  it('preserves a 0 pfu reading in a quiet window without treating 0 as missing', async () => {
    useSvc({
      getElectronFlux: vi.fn().mockResolvedValue([makeElectronReading('2026-12-13T17:10:00Z', 0)]),
    });

    const result = await runToolContract(getSolarActivity, { electron_hours: 1 });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      latestElectron: {
        timeTag: '2026-12-13T17:10:00Z',
        fluxPfu: 0,
        energy: '>=2 MeV',
        satellite: 19,
        alertThresholdPfu: 1000,
      },
      electronWindow: {
        observedMinutes: 5,
        gapMinutes: 0,
        firstReading: '2026-12-13T17:10:00Z',
        lastReading: '2026-12-13T17:10:00Z',
        maxPfu: 0,
        maxTime: '2026-12-13T17:10:00Z',
        minutesAbove1000: 0,
        firstAbove1000: null,
        lastAbove1000: null,
      },
    });
    const text = contentText(result);
    expect(text).toContain('**Flux:** 0 pfu (alert threshold 1000 pfu)');
    expect(text).toContain('**Window Peak:** 0 pfu at 2026-12-13T17:10:00Z');
    expect(text).toContain('5 min observed, 0 min missing');
    expect(text).toContain('none ≥1000 pfu');
    expect(text).not.toMatch(/null|undefined|NaN/);
  });

  it('returns null latestElectron and empty electronWindow when feed has no valid readings', async () => {
    useSvc({ getElectronFlux: vi.fn().mockResolvedValue([]) });

    const result = await runToolContract(getSolarActivity, { electron_hours: 24 });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      latestElectron: null,
      electronWindow: {
        observedMinutes: 0,
        gapMinutes: 0,
        firstReading: null,
        lastReading: null,
        maxPfu: null,
        maxTime: null,
        minutesAbove1000: 0,
        firstAbove1000: null,
        lastAbove1000: null,
      },
    });
    const text = contentText(result);
    expect(text).toContain('### Electron Flux (≥2 MeV)');
    expect(text).toContain('Unavailable (no ≥2 MeV electron reading)');
    expect(text).toContain(
      '**Window Peak:** none (no readings in window) | **≥1000 pfu:** 0 min (no readings available)',
    );
    expect(text).toContain('0 min observed, 0 min missing');
    expect(text).not.toContain('none ≥1000 pfu');
    expect(text).not.toMatch(/null|undefined|NaN/);
  });

  it('keeps latestElectron while returning an empty electronWindow when all readings predate the cutoff', async () => {
    // Now is 17:15Z, electron_hours=1 -> cutoff is 16:15Z; reading is 16:14:59.999Z.
    useSvc({
      getElectronFlux: vi
        .fn()
        .mockResolvedValue([makeElectronReading('2026-12-13T16:14:59.999Z', 2500)]),
    });

    const result = await runToolContract(getSolarActivity, { electron_hours: 1 });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      latestElectron: {
        timeTag: '2026-12-13T16:14:59.999Z',
        fluxPfu: 2500,
        alertThresholdPfu: 1000,
      },
      electronWindow: {
        observedMinutes: 0,
        gapMinutes: 0,
        firstReading: null,
        lastReading: null,
        maxPfu: null,
        maxTime: null,
        minutesAbove1000: 0,
        firstAbove1000: null,
        lastAbove1000: null,
      },
    });
    const text = contentText(result);
    expect(text).toContain('**Flux:** 2500 pfu (alert threshold 1000 pfu)');
    expect(text).toContain('**Window Peak:** none (no readings in window)');
    expect(text).not.toContain('none ≥1000 pfu');
    expect(text).not.toMatch(/null|undefined|NaN/);
  });

  it('slices electronWindow inclusively by epoch millis across DST transitions', async () => {
    // 2026-03-08T10:30:00Z is 30 min after spring-forward in America/Los_Angeles.
    // 1-hour cutoff is exactly 09:30:00Z.
    vi.setSystemTime(new Date('2026-03-08T10:30:00Z'));
    useSvc({
      getElectronFlux: vi
        .fn()
        .mockResolvedValue([
          makeElectronReading('2026-03-08T09:29:59Z', 9000),
          makeElectronReading('2026-03-08T09:30:00Z', 1500),
          makeElectronReading('2026-03-08T10:00:00Z', 800),
        ]),
    });

    const springResult = await runToolContract(getSolarActivity, { electron_hours: 1 });
    expect(springResult.isError).toBeFalsy();
    expect(springResult.structuredContent).toMatchObject({
      electronWindow: {
        maxPfu: 1500,
        maxTime: '2026-03-08T09:30:00Z',
        minutesAbove1000: 5,
        firstAbove1000: '2026-03-08T09:30:00Z',
        lastAbove1000: '2026-03-08T09:30:00Z',
      },
    });

    // 2026-11-01T09:30:00Z is 30 min after fall-back in America/Los_Angeles.
    // 1-hour cutoff is 08:30:00Z (not 07:30:00Z).
    vi.setSystemTime(new Date('2026-11-01T09:30:00Z'));
    useSvc({
      getElectronFlux: vi
        .fn()
        .mockResolvedValue([
          makeElectronReading('2026-11-01T08:00:00Z', 5000),
          makeElectronReading('2026-11-01T08:30:00Z', 600),
        ]),
    });

    const fallResult = await runToolContract(getSolarActivity, { electron_hours: 1 });
    expect(fallResult.isError).toBeFalsy();
    expect(fallResult.structuredContent).toMatchObject({
      electronWindow: {
        maxPfu: 600,
        maxTime: '2026-11-01T08:30:00Z',
        minutesAbove1000: 0,
        firstAbove1000: null,
        lastAbove1000: null,
      },
    });
  });
});
