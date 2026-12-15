/**
 * @fileoverview D-RAP wire contract and isolation from solar activity.
 * @module tests/tools/get-hf-absorption.tool.test
 */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getHfAbsorption } from '@/mcp-server/tools/definitions/get-hf-absorption.tool.js';
import { getSolarActivity } from '@/mcp-server/tools/definitions/get-solar-activity.tool.js';
import { initSpaceWeatherService } from '@/services/space-weather/space-weather-service.js';

const product = 'https://services.swpc.noaa.gov/text/drap_global_frequencies.txt';
const point = { latitude: 64.8, longitude: -147.88 };
const table = `# Product Valid At : 2026-12-15 11:41 UTC
# Estimated Recovery Time : No Estimate
#  X-RAY Message : Normal X-ray Background
#  X-RAY Warning :
#  Proton Message :
#  Proton Warning :
# Frequency (MHz) as a function of Latitude and Longitude
   -178 -150 -146 178
---------------------
65 | 1.0 2.0 0.0 4.0
63 | 2.0 3.0 4.0 5.0`;

async function lookup(body: string, coordinates = point) {
  const fetch = vi.fn(async () => new Response(body));
  vi.stubGlobal('fetch', fetch);
  const result = await runToolContract(getHfAbsorption, coordinates);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(product, expect.anything());
  return {
    result,
    text: result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n'),
  };
}

beforeEach(() => {
  initSpaceWeatherService({ mcpServerVersion: '0.0.0-test' } as never, {} as never);
});
afterEach(() => vi.unstubAllGlobals());

describe('D-RAP', () => {
  it('uses the axes in the product, preserving zero, blank headers and the recovery text', async () => {
    const { result, text } = await lookup(table.replaceAll('\n', '\r\n'));
    expect(result.structuredContent).toEqual({
      requestedLatitude: 64.8,
      requestedLongitude: -147.88,
      gridLatitude: 65,
      gridLongitude: -146,
      validTime: '2026-12-15T11:41:00Z',
      frequencyMHz: 0,
      recoveryTime: 'No Estimate',
      xrayMessage: 'Normal X-ray Background',
      xrayWarning: null,
      protonMessage: null,
      protonWarning: null,
    });
    for (const value of [
      '64.8',
      '-147.88',
      '65',
      '-146',
      '2026-12-15T11:41:00Z',
      '0 MHz',
      '1 dB',
      'No Estimate',
      'Normal X-ray Background',
    ])
      expect(text).toContain(value);
    expect(text).toContain('Proton warning:** null');
  });

  it.each([-180, 180])('wraps longitude %i and resolves ties in table order', async (longitude) => {
    const { result } = await lookup(table, { latitude: 64, longitude });
    expect(result.structuredContent).toMatchObject({
      gridLatitude: 65,
      gridLongitude: -178,
      frequencyMHz: 1,
    });
  });

  it('keeps both warnings alongside a numeric result and repeats them in the notice', async () => {
    const body = table
      .replace('X-RAY Warning :', 'X-RAY Warning : X gap')
      .replace('Proton Warning :', 'Proton Warning : P gap')
      .replace('No Estimate', '25 minutes');
    const { result, text } = await lookup(body, { latitude: 63, longitude: 179 });
    expect(result.structuredContent).toMatchObject({
      frequencyMHz: 5,
      recoveryTime: '25 minutes',
      xrayWarning: 'X gap',
      protonWarning: 'P gap',
      notice: expect.stringMatching(/X gap.*P gap/),
    });
    expect(text.match(/X gap/g)).toHaveLength(2);
    expect(text.match(/P gap/g)).toHaveLength(2);
  });

  it.each([
    {},
    { longitude: 0 },
    { latitude: 0 },
    { ...point, latitude: 90.01 },
    { ...point, latitude: -91 },
    { ...point, longitude: 181 },
    { ...point, longitude: -181 },
  ])('rejects %j before fetching', async (input) => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const definition: Parameters<typeof runToolContract>[0] = getHfAbsorption;
    expect((await runToolContract(definition, input)).isError).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['missing time', table.slice(table.indexOf('\n'))],
    ['invalid date', table.replace('12-15', '02-30')],
    ['invalid time', table.replace('11:41', '24:00')],
    ['no table', table.slice(0, table.indexOf('   -178'))],
    ['bad axis', table.replace('-178', '181')],
    ['bad latitude', table.replace('63 |', '94 |')],
    ['short row', table.replace(' 5.0', '')],
    ['nonnumeric cell', table.replace('5.0', '5junk')],
    ['non-decimal cell', table.replace('5.0', '0x50')],
    ['negative cell', table.replace('5.0', '-1')],
    ['duplicate row', table.replace('63 |', '65 |')],
    ['duplicate column', table.replace('-150', '-146')],
    ['extra cell', `${table} 0.0`],
  ] as const)(
    'reports %s as a permanent shape failure even outside the lookup',
    async (_, body) => {
      const { result, text } = await lookup(body);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          data: {
            reason: 'feed_moved',
            retryable: false,
            path: '/text/drap_global_frequencies.txt',
          },
        },
      });
      expect(text).toContain('feed_moved');
      expect(text).toContain('Retrying will not help');
    },
  );

  it('keeps solar activity independent of the D-RAP product', async () => {
    const fetch = vi.fn(async () => Response.json([]));
    vi.stubGlobal('fetch', fetch);
    const result = await runToolContract(getSolarActivity, { include_regions: true });
    expect(result.isError).toBeFalsy();
    expect(fetch).toHaveBeenCalledTimes(7);
    expect(fetch).not.toHaveBeenCalledWith(product, expect.anything());
  });
});
