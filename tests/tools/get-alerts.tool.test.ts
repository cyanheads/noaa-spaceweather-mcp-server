/**
 * @fileoverview Tests for the noaa_spaceweather_get_alerts tool.
 * @module tests/tools/get-alerts.tool.test
 */

import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpaceWeatherAlert } from '@/services/space-weather/types.js';
import {
  type RawAlertRecord,
  WARK04_EXTENSION_PAIR,
  WARK04_ORPHAN_EXTENSION,
  WARK04_SHORTENING_EXTENSION,
  WARK04_TWELVE_EXTENSION_CHAIN,
  WARK04_TWO_EXTENSION_CHAIN,
  WARK05_REUSED_SERIAL_EXTENSION,
  WARPX1_CANCELLED_EXTENSION_CHAIN,
} from '../fixtures/swpc-alert-extensions.js';

vi.mock('@/services/space-weather/space-weather-service.js', () => ({
  getSpaceWeatherService: vi.fn(),
}));

import { getAlerts } from '@/mcp-server/tools/definitions/get-alerts.tool.js';
import { getSpaceWeatherService } from '@/services/space-weather/space-weather-service.js';

const mockGetSpaceWeatherService = vi.mocked(getSpaceWeatherService);

function makeAlert(overrides: Partial<SpaceWeatherAlert> = {}): SpaceWeatherAlert {
  return {
    productId: 'K04W',
    messageCode: 'WARK04',
    productType: 'Warning',
    // WARK04 states no NOAA scale — K4 sits below the G-scale — so level is 0 (#18).
    level: 0,
    noaaScale: null,
    cancelled: false,
    cancelsSerialNumber: null,
    cancelsOriginalIssueDatetime: null,
    continuesSerialNumber: null,
    serialNumber: '5359',
    supersedes: false,
    issueDatetime: '2026-06-04T12:00:00Z',
    message: 'Geomagnetic K-index of 4 expected.',
    phenomenon: 'Geomagnetic',
    thresholdReachedAt: null,
    predictedDays: [],
    validFrom: '2026-06-04T12:00:00Z',
    // Default to a still-in-force window so active_only tests that don't target
    // validTo aren't dropped by the elapsed-validity filter (regression #12).
    validTo: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

/** Sum of every per-reason exclusion count on an enrichment payload. */
function excludedTotal(enrichment: Record<string, unknown>): number {
  const counts = enrichment.exclusions as Record<string, number> | undefined;
  return counts ? Object.values(counts).reduce((sum, n) => sum + n, 0) : 0;
}

type ToolResult = Awaited<ReturnType<typeof runToolContract>>;

/** `messageCode/serialNumber` of every returned record, in result order. */
function returned(result: ToolResult): string[] {
  const { alerts } = result.structuredContent as { alerts: SpaceWeatherAlert[] };
  return alerts.map((a) => `${a.messageCode}/${a.serialNumber}`);
}

/** The `content[]` surface as one searchable string. */
function contentText(result: ToolResult): string {
  return JSON.stringify(result.content);
}

describe('alert continuation chains', () => {
  const now = '2026-11-21T17:00:00Z';
  function electronAlert(overrides: Partial<SpaceWeatherAlert>): SpaceWeatherAlert {
    return makeAlert({
      productType: 'Alert',
      messageCode: 'ALTEF3',
      productId: 'EF3A',
      issueDatetime: '2026-11-15T05:16:57.317Z',
      validTo: null,
      ...overrides,
    });
  }
  const chain = [
    electronAlert({
      serialNumber: '3778',
      issueDatetime: '2026-11-17T08:48:14.700Z',
      message: 'Continuation of Serial Number: 3777',
      continuesSerialNumber: '3777',
    }),
    electronAlert({
      serialNumber: '3777',
      issueDatetime: '2026-11-16T06:28:16.430Z',
      message: 'Continuation of Serial Number: 3776',
      continuesSerialNumber: '3776',
    }),
    electronAlert({ serialNumber: '3776', message: 'Earlier alert' }),
  ];

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    useAlerts(chain);
  });

  afterEach(() => vi.useRealTimers());

  function useAlerts(alerts: SpaceWeatherAlert[]) {
    mockGetSpaceWeatherService.mockReturnValue({
      getAlerts: vi.fn().mockResolvedValue(alerts),
    } as never);
  }

  it('returns every linked record in the maximum history window with no exclusion trailer', async () => {
    const result = await runToolContract(getAlerts, { active_only: false, max_age_hours: 720 });
    expect(result.structuredContent).toMatchObject({
      alerts: [{ serialNumber: '3778' }, { serialNumber: '3777' }, { serialNumber: '3776' }],
    });
    expect(result.structuredContent).not.toHaveProperty('exclusions');
    expect(JSON.stringify(result.content)).toContain('Earlier alert');
    expect(JSON.stringify(result.content)).not.toContain('**Excluded:**');
  });

  it('returns only the head of a three-record continuation chain and explains the exclusions', async () => {
    const result = await runToolContract(getAlerts, { max_age_hours: 720 });
    expect(result.structuredContent).toMatchObject({
      totalCount: 1,
      alerts: [{ serialNumber: '3778' }],
      exclusions: { continued: 2 },
    });
    expect(JSON.stringify(result.content)).toContain('**Excluded:** 2 continued');
    expect(JSON.stringify(result.content)).not.toContain('Earlier alert');
  });

  it('resolves independent same-code chains in unordered feed data', async () => {
    useAlerts([
      electronAlert({ serialNumber: '3774' }),
      ...chain,
      electronAlert({
        serialNumber: '3775',
        continuesSerialNumber: '3774',
        issueDatetime: '2026-11-18T00:00:00Z',
      }),
      electronAlert({ serialNumber: '3780' }),
    ]);
    const result = await runToolContract(getAlerts, { max_age_hours: 720 });
    expect(result.structuredContent).toMatchObject({
      totalCount: 3,
      alerts: [{ serialNumber: '3778' }, { serialNumber: '3775' }, { serialNumber: '3780' }],
      exclusions: { continued: 3 },
    });
  });

  it.each([
    ['missing', []],
    ['ambiguous', [electronAlert({ serialNumber: '3776' }), chain[2]!]],
    [
      'same-time',
      [electronAlert({ serialNumber: '3776', issueDatetime: chain[1]!.issueDatetime })],
    ],
    ['later', [electronAlert({ serialNumber: '3776', issueDatetime: chain[0]!.issueDatetime })]],
    ['cross-code', [electronAlert({ serialNumber: '3776', messageCode: 'ALTPX1' })]],
    ['non-Alert', [electronAlert({ serialNumber: '3776', productType: 'Warning' })]],
  ] as const)('keeps a continuation and any %s targets', async (_label, targets) => {
    useAlerts([chain[1]!, ...targets]);
    const result = await runToolContract(getAlerts, { max_age_hours: 720 });
    expect(result.structuredContent).toMatchObject({ totalCount: 1 + targets.length });
    expect(result.structuredContent).not.toHaveProperty('exclusions');
  });

  it('resolves a uniquely earlier serial even when it repeats after the continuation', async () => {
    useAlerts([
      electronAlert({ serialNumber: '3776', issueDatetime: chain[0]!.issueDatetime }),
      chain[1]!,
      chain[2]!,
    ]);
    const result = await runToolContract(getAlerts, { max_age_hours: 720 });
    expect(result.structuredContent).toMatchObject({
      totalCount: 2,
      alerts: [
        { serialNumber: '3776', issueDatetime: '2026-11-17T08:48:14.700Z' },
        { serialNumber: '3777' },
      ],
      exclusions: { continued: 1 },
    });
  });

  it('never uses validFrom to disambiguate a CONTINUED ALERT with multiple earlier candidates (#62)', async () => {
    const sharedValidFrom = '2026-11-15T05:00:00Z';
    useAlerts([
      electronAlert({
        serialNumber: '3777',
        issueDatetime: '2026-11-16T06:28:16.430Z',
        continuesSerialNumber: '3776',
        validFrom: sharedValidFrom,
      }),
      electronAlert({
        serialNumber: '3776',
        issueDatetime: '2026-11-15T05:16:57.317Z',
        validFrom: sharedValidFrom,
      }),
      electronAlert({
        serialNumber: '3776',
        issueDatetime: '2026-11-12T05:16:57.317Z',
        validFrom: '2026-11-12T05:00:00Z',
      }),
    ]);
    const result = await runToolContract(getAlerts, { max_age_hours: 720 });
    expect(result.structuredContent).toMatchObject({ totalCount: 3 });
    expect(result.structuredContent).not.toHaveProperty('exclusions');
  });

  it('keeps replacement when the chain head expires, with agedOut and cancelledBySerial precedence', async () => {
    useAlerts([
      { ...chain[0]!, validTo: '2026-11-20T00:00:00Z' },
      { ...chain[1]!, validTo: '2026-11-23T00:00:00Z' },
      chain[2]!,
      electronAlert({
        serialNumber: '3780',
        cancelled: true,
        cancelsSerialNumber: '3777',
        issueDatetime: '2026-11-21T00:00:00Z',
      }),
    ]);
    const result = await runToolContract(getAlerts, { max_age_hours: 120 });
    expect(result.structuredContent).toMatchObject({
      totalCount: 0,
      alerts: [],
      exclusions: {
        agedOut: 1,
        cancelledBySerial: 1,
        cancellationRecord: 1,
        continued: 0,
        validityElapsed: 1,
      },
    });
    expect(JSON.stringify(result.content)).toContain('_No active alerts._');
  });

  it('uses continuation before elapsed validity even when the chain head was cancelled', async () => {
    useAlerts([
      chain[1]!,
      { ...chain[2]!, validTo: '2026-11-16T00:00:00Z' },
      electronAlert({
        serialNumber: '3780',
        cancelled: true,
        cancelsSerialNumber: '3777',
        issueDatetime: '2026-11-21T00:00:00Z',
      }),
    ]);
    const result = await runToolContract(getAlerts, { max_age_hours: 720 });
    expect(result.structuredContent).toMatchObject({
      totalCount: 0,
      exclusions: { continued: 1, cancelledBySerial: 1, cancellationRecord: 1, validityElapsed: 0 },
    });
  });

  it('keeps the existing input limits', () => {
    expect(getAlerts.input.safeParse({ max_age_hours: 721 }).success).toBe(false);
    expect(getAlerts.input.safeParse({ max_age_hours: 0 }).success).toBe(false);
    expect(getAlerts.input.safeParse({ active_only: 'false' }).success).toBe(false);
  });
});

describe('SWPC feed replays', () => {
  type ServiceModule = typeof import('@/services/space-weather/space-weather-service.js');

  /**
   * The real feed client, so a replay runs captured records through the service's parser
   * before the handler filters them; only the network edge is stubbed.
   */
  let RealService: ServiceModule['SpaceWeatherService'];

  beforeAll(async () => {
    ({ SpaceWeatherService: RealService } = await vi.importActual<ServiceModule>(
      '@/services/space-weather/space-weather-service.js',
    ));
  });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Serve `records` as the alerts feed, with the clock frozen at `now`. */
  function replay(records: readonly RawAlertRecord[], now: string): void {
    vi.setSystemTime(new Date(now));
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json(records))),
    );
    mockGetSpaceWeatherService.mockReturnValue(
      new RealService({ mcpServerVersion: '0.0.0-test' } as never, {} as never),
    );
  }

  it('returns only the extension of a Warning still in force, and both under active_only=false', async () => {
    replay(WARK04_EXTENSION_PAIR, '2026-11-19T02:00:00Z');

    const active = await runToolContract(getAlerts, {});
    expect(returned(active)).toEqual(['WARK04/5457']);
    expect(active.structuredContent).toMatchObject({ totalCount: 1, exclusions: { continued: 1 } });
    expect(excludedTotal(active.structuredContent as Record<string, unknown>)).toBe(1);
    expect(contentText(active)).toContain('**Excluded:** 1 continued');
    expect(contentText(active)).toContain('**Serial:** 5457');
    expect(contentText(active)).not.toContain('**Serial:** 5456');

    const history = await runToolContract(getAlerts, { active_only: false });
    expect(returned(history)).toEqual(['WARK04/5457', 'WARK04/5456']);
    expect(history.structuredContent).not.toHaveProperty('exclusions');
    expect(contentText(history)).toContain('**Serial:** 5456');
    expect(contentText(history)).not.toContain('**Excluded:**');
  });

  it('returns only the head of a two-extension chain, counting a predecessor already ended as continued', async () => {
    // 5451 ended Nov 09 1800 UTC; 5452 runs to Nov 10 0600 and 5453 to 1200.
    replay(WARK04_TWO_EXTENSION_CHAIN, '2026-11-10T03:30:00Z');

    const result = await runToolContract(getAlerts, {});
    expect(returned(result)).toEqual(['WARK04/5453']);
    expect(result.structuredContent).toMatchObject({
      exclusions: { continued: 2, validityElapsed: 0 },
    });
    expect(contentText(result)).toContain('**Excluded:** 2 continued');
  });

  it('walks a twelve-extension chain to its head, inside and past the lookback window', async () => {
    // Just after 5169 was issued: 5168 still runs to Nov 29 2359 UTC, every earlier link has ended.
    replay(WARK04_TWELVE_EXTENSION_CHAIN, '2025-11-29T23:57:00Z');

    const wide = await runToolContract(getAlerts, { max_age_hours: 720 });
    expect(returned(wide)).toEqual(['WARK04/5169']);
    expect(wide.structuredContent).toMatchObject({
      exclusions: { continued: 12, validityElapsed: 0 },
    });

    // Under the default 48 h window, the nine links issued before it with ended windows age
    // out first, as the window always does; the three issued inside it count as continued.
    const recent = await runToolContract(getAlerts, {});
    expect(returned(recent)).toEqual(['WARK04/5169']);
    expect(recent.structuredContent).toMatchObject({
      exclusions: { agedOut: 9, continued: 3, validityElapsed: 0 },
    });
  });

  it('keeps a predecessor excluded after the extension that shortened it has ended', async () => {
    // 5140 is valid until Nov 06 1800 UTC; the 5139 it extends ran to Nov 07 0000.
    replay(WARK04_SHORTENING_EXTENSION, '2025-11-06T19:00:00Z');

    const result = await runToolContract(getAlerts, {});
    expect(result.structuredContent).toMatchObject({
      totalCount: 0,
      alerts: [],
      exclusions: { continued: 1, validityElapsed: 1 },
    });
    expect(contentText(result)).toContain('**Excluded:** 1 continued, 1 validityElapsed');
    expect(contentText(result)).toContain('_No active alerts._');
  });

  it('cancels the newest extension by serial and leaves its predecessors continued', async () => {
    // 572 names serial 571 but restates the issue time of 569, the chain's first record.
    // 571 itself runs to Jul 24 2359 UTC, so only the cancellation can remove it.
    replay(WARPX1_CANCELLED_EXTENSION_CHAIN, '2024-07-24T12:00:00Z');

    const result = await runToolContract(getAlerts, {});
    expect(result.structuredContent).toMatchObject({
      totalCount: 0,
      exclusions: { cancellationRecord: 1, cancelledBySerial: 1, continued: 2, validityElapsed: 0 },
    });
    expect(contentText(result)).toContain(
      '**Excluded:** 1 cancellationRecord, 1 cancelledBySerial, 2 continued',
    );
  });

  it('lets an extension whose predecessor has left the feed stand alone', async () => {
    replay(WARK04_ORPHAN_EXTENSION, '2025-05-03T18:00:00Z');

    const result = await runToolContract(getAlerts, {});
    expect(returned(result)).toEqual(['WARK04/4949']);
    expect(result.structuredContent).not.toHaveProperty('exclusions');
    expect(contentText(result)).not.toContain('**Excluded:**');
  });

  it('disambiguates a reused Warning serial by unique validFrom match (#62)', async () => {
    // WARK05 2171 went out on Jan 12 (Valid From Jan 12 2245) and again on Jan 16
    // (Valid From Jan 16 1525); extension 2172 restates Jan 16 1525.
    replay(WARK05_REUSED_SERIAL_EXTENSION, '2026-01-16T20:50:00Z');

    const active = await runToolContract(getAlerts, {});
    expect(returned(active)).toEqual(['WARK05/2172']);
    expect(active.structuredContent).toMatchObject({
      totalCount: 1,
      exclusions: { agedOut: 1, continued: 1, validityElapsed: 0 },
    });
    expect(contentText(active)).toContain('**Excluded:** 1 agedOut, 1 continued');
    expect(contentText(active)).toContain('**Serial:** 2172');
    expect(contentText(active)).not.toContain('**Serial:** 2171');

    const wide = await runToolContract(getAlerts, { max_age_hours: 720 });
    expect(returned(wide)).toEqual(['WARK05/2172']);
    expect(wide.structuredContent).toMatchObject({
      totalCount: 1,
      exclusions: { agedOut: 0, continued: 1, validityElapsed: 1 },
    });

    const history = await runToolContract(getAlerts, { active_only: false, max_age_hours: 720 });
    expect(returned(history)).toEqual(['WARK05/2172', 'WARK05/2171', 'WARK05/2171']);
    expect(history.structuredContent).not.toHaveProperty('exclusions');
  });

  it('walks a two-extension chain rooted on a reused Warning serial (#62)', async () => {
    const secondExtension: RawAlertRecord = {
      product_id: 'K05W',
      issue_datetime: '2026-01-17 02:30:00.000',
      message:
        'Space Weather Message Code: WARK05\r\nSerial Number: 2173\r\nIssue Time: 2026 Jan 17 0230 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 5 expected\r\nExtension to Serial Number: 2172\r\nValid From: 2026 Jan 16 1525 UTC\r\nNow Valid Until: 2026 Jan 17 0900 UTC\r\nWarning Condition: Persistence\r\n',
    };
    replay([secondExtension, ...WARK05_REUSED_SERIAL_EXTENSION], '2026-01-17T03:30:00Z');

    const active = await runToolContract(getAlerts, {});
    expect(returned(active)).toEqual(['WARK05/2173']);
    expect(active.structuredContent).toMatchObject({
      totalCount: 1,
      exclusions: { agedOut: 1, continued: 2, validityElapsed: 0 },
    });

    const wide = await runToolContract(getAlerts, { max_age_hours: 720 });
    expect(returned(wide)).toEqual(['WARK05/2173']);
    expect(wide.structuredContent).toMatchObject({
      totalCount: 1,
      exclusions: { agedOut: 0, continued: 2, validityElapsed: 1 },
    });
  });

  it('keeps a Valid-From-matched predecessor continued when its extension head is cancelled (#62)', async () => {
    const cancelHead: RawAlertRecord = {
      product_id: 'K05W',
      issue_datetime: '2026-01-16 22:00:00.000',
      message:
        'Space Weather Message Code: WARK05\r\nSerial Number: 2173\r\nIssue Time: 2026 Jan 16 2200 UTC\r\n\r\nCANCEL WARNING: Geomagnetic K-index of 5 expected\r\nCancel Serial Number: 2172\r\nOriginal Issue Time: 2026 Jan 16 1523 UTC\r\n',
    };
    replay([cancelHead, ...WARK05_REUSED_SERIAL_EXTENSION], '2026-01-16T22:10:00Z');

    const active = await runToolContract(getAlerts, {});
    expect(active.structuredContent).toMatchObject({
      totalCount: 0,
      alerts: [],
      exclusions: {
        agedOut: 1,
        cancellationRecord: 1,
        cancelledBySerial: 1,
        continued: 1,
        validityElapsed: 0,
      },
    });
    expect(contentText(active)).toContain('_No active alerts._');
  });

  describe('on parsed records', () => {
    const now = '2026-11-19T02:00:00Z';
    const extension = makeAlert({
      serialNumber: '5457',
      issueDatetime: '2026-11-19T01:18:16.670Z',
      continuesSerialNumber: '5456',
      validTo: '2026-11-19T09:00:00Z',
    });
    const target = (overrides: Partial<SpaceWeatherAlert> = {}) =>
      makeAlert({
        serialNumber: '5456',
        issueDatetime: '2026-11-19T00:41:06.337Z',
        validTo: '2026-11-19T03:00:00Z',
        ...overrides,
      });

    function serve(alerts: SpaceWeatherAlert[]): void {
      vi.setSystemTime(new Date(now));
      mockGetSpaceWeatherService.mockReturnValue({
        getAlerts: vi.fn().mockResolvedValue(alerts),
      } as never);
    }

    it('excludes the unique strictly earlier same-code Warning an extension names', async () => {
      serve([extension, target()]);
      const result = await runToolContract(getAlerts, {});
      expect(returned(result)).toEqual(['WARK04/5457']);
      expect(result.structuredContent).toMatchObject({ exclusions: { continued: 1 } });
    });

    it('links a unique earlier Warning without requiring validFrom equality and ignores later serial reuse (#62)', async () => {
      serve([
        target({
          serialNumber: '5456',
          issueDatetime: '2026-11-19T01:45:00Z',
          validFrom: '2026-11-19T01:40:00Z',
        }),
        { ...extension, validFrom: null },
        target({ validFrom: '2026-11-19T00:40:00Z' }),
      ]);
      const result = await runToolContract(getAlerts, {});
      expect(returned(result)).toEqual(['WARK04/5456', 'WARK04/5457']);
      expect(result.structuredContent).toMatchObject({
        totalCount: 2,
        alerts: [
          { serialNumber: '5456', issueDatetime: '2026-11-19T01:45:00Z' },
          { serialNumber: '5457' },
        ],
        exclusions: { continued: 1 },
      });
    });

    it.each([
      ['missing', extension, []],
      [
        'ambiguous (tied validFrom)',
        extension,
        [target(), target({ issueDatetime: '2026-11-18T22:00:00Z' })],
      ],
      [
        'ambiguous (zero validFrom match)',
        { ...extension, validFrom: '2026-11-19T00:40:00Z' },
        [
          target({ validFrom: '2026-11-18T12:00:00Z' }),
          target({ issueDatetime: '2026-11-18T22:00:00Z', validFrom: '2026-11-18T21:00:00Z' }),
        ],
      ],
      [
        'ambiguous (extension validFrom is null)',
        { ...extension, validFrom: null },
        [
          target({ validFrom: null }),
          target({ issueDatetime: '2026-11-18T22:00:00Z', validFrom: '2026-11-18T21:00:00Z' }),
        ],
      ],
      ['same-time', extension, [target({ issueDatetime: extension.issueDatetime })]],
      ['later', extension, [target({ issueDatetime: '2026-11-19T01:30:00Z' })]],
      ['cross-code', extension, [target({ messageCode: 'WARK05' })]],
      ['non-Warning', extension, [target({ productType: 'Alert' })]],
      ['independent same-code', extension, [target({ serialNumber: '5455' })]],
    ] as const)('keeps an extension and any %s targets', async (_label, ext, targets) => {
      serve([ext, ...targets]);
      const result = await runToolContract(getAlerts, {});
      expect(result.structuredContent).toMatchObject({ totalCount: 1 + targets.length });
      expect(result.structuredContent).not.toHaveProperty('exclusions');
    });
  });

  describe('Watch outlook and threshold crossings (#80)', () => {
    const watch = (days: string): RawAlertRecord => ({
      product_id: 'A20F',
      issue_datetime: '2026-12-01 15:20:00',
      message: `Space Weather Message Code: WATA20\r\nSerial Number: 1141\r\nWATCH: Geomagnetic Storm Category G1 Predicted\nHighest Storm Level Predicted by Day:\n${days}`,
    });

    it.each([
      'Dec ???: G1 ',
      'Dec 123: G1\n',
      '??: G1 ',
      'Dec XX: G1\n',
      'Dec N/A: G1 ',
      '??? ??: G1 ',
    ])('keeps later Watch days in force after an unreadable date %j', async (prefix) => {
      const days = `${prefix}Dec 03: None Dec 04: G2\nPotential Impacts: Dec 05: G5\nDec 06: G3`;
      replay([watch(days)], '2026-12-04T00:00:00Z');
      const result = await runToolContract(getAlerts, {});
      expect(result.structuredContent).toMatchObject({
        alerts: [
          {
            predictedDays: [
              { date: '2026-12-03', level: 'None' },
              { date: '2026-12-04', level: 'G2' },
            ],
            validTo: '2026-12-05T00:00:00Z',
          },
        ],
      });
      expect(contentText(result)).toContain('**Predicted days:** 2026-12-03 None | 2026-12-04 G2');
    });

    it('ends the outlook at a prose field even when its last word is short', async () => {
      replay([watch('Dec 02: G1\nIssued at: Dec 03: G5')], '2026-12-02T01:00:00Z');
      const result = await runToolContract(getAlerts, {});
      expect(result.structuredContent).toMatchObject({
        alerts: [{ validTo: '2026-12-03T00:00:00Z' }],
      });
      expect(contentText(result)).toContain('**Valid To:** 2026-12-03T00:00:00Z');
    });

    it('accepts a level immediately after the day separator', async () => {
      replay([watch('Dec 02:G1 Dec 03:None')], '2026-12-02T01:00:00Z');
      const result = await runToolContract(getAlerts, {});
      expect(result.structuredContent).toMatchObject({
        alerts: [{ validTo: '2026-12-03T00:00:00Z' }],
      });
      expect(contentText(result)).toContain('**Predicted days:** 2026-12-02 G1 | 2026-12-03 None');
    });

    it('keeps a quiet trailing day in the message without extending the storm window', async () => {
      const days = 'Dec 02:  G1 (Minor)   Dec 03:  None (Below G1)';
      replay([watch(days)], '2026-12-03T00:00:01Z');
      const active = await runToolContract(getAlerts, {});
      expect(active.structuredContent).toMatchObject({
        alerts: [],
        exclusions: { validityElapsed: 1 },
      });
      expect(contentText(active)).toContain('**Excluded:** 1 validityElapsed');
      const history = await runToolContract(getAlerts, { active_only: false });
      expect(history.structuredContent).toMatchObject({
        alerts: [{ validTo: '2026-12-03T00:00:00Z', message: expect.stringContaining(days) }],
      });
      expect(contentText(history)).toContain('**Valid To:** 2026-12-03T00:00:00Z');
    });

    it('expires after the last known storm and preserves unknown and quiet days in history', async () => {
      replay(
        [watch('Dec 02: G1 (Minor) Dec 03: ??? Dec 04: None (Below G1)')],
        '2026-12-03T00:00:01Z',
      );
      const active = await runToolContract(getAlerts, {});
      expect(active.structuredContent).toMatchObject({
        alerts: [],
        exclusions: { validityElapsed: 1 },
      });
      expect(contentText(active)).toContain('**Excluded:** 1 validityElapsed');
      const history = await runToolContract(getAlerts, { active_only: false, max_age_hours: 720 });
      expect(history.structuredContent).toMatchObject({
        alerts: [
          {
            thresholdReachedAt: null,
            predictedDays: [
              { date: '2026-12-02', level: 'G1' },
              { date: '2026-12-03', level: null },
              { date: '2026-12-04', level: 'None' },
            ],
            validTo: '2026-12-03T00:00:00Z',
          },
        ],
      });
      expect(contentText(history)).toContain(
        '**Predicted days:** 2026-12-02 G1 | 2026-12-03 unknown | 2026-12-04 None',
      );
    });

    it('exposes only each record’s own crossing, even across an electron continuation', async () => {
      replay(
        [
          {
            product_id: 'EF3A',
            issue_datetime: '2026-11-29 13:38:38.850',
            message:
              'Space Weather Message Code: ALTEF3\nSerial Number: 3779\nALERT: Electron flux\nThreshold Reached: 2026 Nov 29 1320 UTC',
          },
          {
            product_id: 'EF3A',
            issue_datetime: '2026-11-30 09:32:00',
            message:
              'Space Weather Message Code: ALTEF3\nSerial Number: 3780\nCONTINUED ALERT: Electron flux\nContinuation of Serial Number: 3779\nBegin Time: 2026 Nov 29 1320 UTC',
          },
        ],
        '2026-11-30T10:00:00Z',
      );
      const history = await runToolContract(getAlerts, { active_only: false });
      expect(history.structuredContent).toMatchObject({
        alerts: [
          { thresholdReachedAt: '2026-11-29T13:20:00Z', predictedDays: [], validTo: null },
          { thresholdReachedAt: null, validFrom: '2026-11-29T13:20:00Z', predictedDays: [] },
        ],
      });
      expect(contentText(history)).toContain('**Threshold reached:** 2026-11-29T13:20:00Z');
      const active = await runToolContract(getAlerts, {});
      expect(active.structuredContent).toMatchObject({
        alerts: [{ serialNumber: '3780', thresholdReachedAt: null }],
        exclusions: { continued: 1 },
      });
      expect(contentText(active)).not.toContain('**Threshold reached:** 2026-11-29');
      expect(contentText(active)).toContain('**Threshold reached:** unknown');
      expect(contentText(active)).toContain('**Predicted days:** []');
    });
  });

  describe('K-index alert synoptic period expiry (#65)', () => {
    const LIVE_DEC12_SAMPLE: readonly RawAlertRecord[] = [
      {
        product_id: 'K04A',
        issue_datetime: '2026-12-12 05:23:33.830',
        message:
          'Space Weather Message Code: ALTK04\r\nSerial Number: 2700\r\nIssue Time: 2026 Dec 12 0523 UTC\r\n\r\nALERT: Geomagnetic K-index of 4 \nThreshold Reached: 2026 Dec 12 0523 UTC\nSynoptic Period: 0300-0600\nActive Warning: YES\nComment: \r\n',
      },
      {
        product_id: 'K04W',
        issue_datetime: '2026-12-12 05:22:00.837',
        message:
          'Space Weather Message Code: WARK04\r\nSerial Number: 5463\r\nIssue Time: 2026 Dec 12 0522 UTC\r\n\r\nWARNING: Geomagnetic K-index of 4 expected \nValid From: 2026 Dec 12 0521 UTC\nValid To: 2026 Dec 12 1500 UTC\nWarning Conditions: Onset\nComment: \r\n',
      },
      {
        product_id: 'TIVA',
        issue_datetime: '2026-12-12 02:25:36.583',
        message:
          'Space Weather Message Code: ALTTP4\r\nSerial Number: 721\r\nIssue Time: 2026 Dec 12 0225 UTC\r\n\r\nALERT: Type IV Radio Emission \nBegin Time: 2026 Dec 12 0100 UTC\nComment: ',
      },
      {
        product_id: 'TIIA',
        issue_datetime: '2026-12-12 00:47:01.560',
        message:
          'Space Weather Message Code: ALTTP2\r\nSerial Number: 1536\r\nIssue Time: 2026 Dec 12 0047 UTC\r\n\r\nALERT: Type II Radio Emission \nBegin Time: 2026 Dec 12 0035 UTC\nEstimate Velocity: 1161 km/s\nComment: ',
      },
    ];

    const LIVE_NOV28_SAMPLE: readonly RawAlertRecord[] = [
      {
        // Issued 3m58s after its 1800-2100 synoptic period ended (validTo < issueDatetime).
        product_id: 'K05A',
        issue_datetime: '2026-11-28 21:03:58.637',
        message:
          'Space Weather Message Code: ALTK05\r\nSerial Number: 2064\r\nIssue Time: 2026 Nov 28 2103 UTC\r\n\r\nALERT: Geomagnetic K-index of 5 \nThreshold Reached: 2026 Nov 28 2059 UTC\nSynoptic Period: 1800-2100\nActive Warning: YES\nNoaa Scale: G1 - Minor\nComment: \r\n',
      },
      {
        product_id: 'K04A',
        issue_datetime: '2026-11-28 01:17:48.273',
        message:
          'Space Weather Message Code: ALTK04\r\nSerial Number: 2699\r\nIssue Time: 2026 Nov 28 0117 UTC\r\n\r\nALERT: Geomagnetic K-index of 4 \nThreshold Reached: 2026 Nov 28 0105 UTC\nSynoptic Period: 0000-0300\nActive Warning: YES\nComment: \r\n',
      },
      {
        product_id: 'K05W',
        issue_datetime: '2026-11-28 19:25:01.183',
        message:
          'Space Weather Message Code: WARK05\r\nSerial Number: 2277\r\nIssue Time: 2026 Nov 28 1925 UTC\r\n\r\nWARNING: Geomagnetic K-index of 5 expected \nValid From: 2026 Nov 28 1922 UTC\nValid To: 2026 Nov 29 0600 UTC\nWarning Conditions: Onset\nNoaa Scale: G1 - Minor\n',
      },
      {
        product_id: 'EF3A',
        issue_datetime: '2026-11-29 13:38:38.850',
        message:
          'Space Weather Message Code: ALTEF3\r\nSerial Number: 3779\r\nIssue Time: 2026 Nov 29 1338 UTC\r\n\r\nALERT: Electron 2MeV Integral Flux exceeded 1,000pfu \nThreshold Reached: 2026 Nov 29 1320 UTC\nStation: GOES-19\nComment: ',
      },
    ];

    it('keeps ALTK04 active through now === validTo and excludes it as validityElapsed once now > validTo', async () => {
      // Exact end boundary: 06:00:00Z — ALTK04 2700 is still active and renders Valid To.
      replay(LIVE_DEC12_SAMPLE, '2026-12-12T06:00:00Z');
      const atEnd = await runToolContract(getAlerts, {});
      expect(returned(atEnd)).toEqual(['ALTK04/2700', 'WARK04/5463', 'ALTTP4/721', 'ALTTP2/1536']);
      expect(atEnd.structuredContent).toMatchObject({
        totalCount: 4,
        alerts: [
          { messageCode: 'ALTK04', serialNumber: '2700', validTo: '2026-12-12T06:00:00Z' },
          { messageCode: 'WARK04', serialNumber: '5463', validTo: '2026-12-12T15:00:00Z' },
          { messageCode: 'ALTTP4', serialNumber: '721', validTo: null },
          { messageCode: 'ALTTP2', serialNumber: '1536', validTo: null },
        ],
      });
      expect(atEnd.structuredContent).not.toHaveProperty('exclusions');
      expect(contentText(atEnd)).toContain('**Valid To:** 2026-12-12T06:00:00Z');

      // 1 second past synoptic end: ALTK04 drops as validityElapsed; Warning and open Alerts stay.
      vi.setSystemTime(new Date('2026-12-12T06:00:01Z'));
      const afterEnd = await runToolContract(getAlerts, {});
      expect(returned(afterEnd)).toEqual(['WARK04/5463', 'ALTTP4/721', 'ALTTP2/1536']);
      expect(afterEnd.structuredContent).toMatchObject({
        totalCount: 3,
        exclusions: { validityElapsed: 1 },
      });
      expect(contentText(afterEnd)).toContain('**Excluded:** 1 validityElapsed');

      // 2026-12-13 17:20Z: both ALTK04 and WARK04 drop as validityElapsed; ALTTP4/ALTTP2 stay active.
      vi.setSystemTime(new Date('2026-12-13T17:20:00Z'));
      const nextDay = await runToolContract(getAlerts, {});
      expect(returned(nextDay)).toEqual(['ALTTP4/721', 'ALTTP2/1536']);
      expect(nextDay.structuredContent).toMatchObject({
        totalCount: 2,
        exclusions: { validityElapsed: 2 },
      });
    });

    it('drops ALTK05 as validityElapsed even when validTo precedes issueDatetime, and returns it in history', async () => {
      replay(LIVE_NOV28_SAMPLE, '2026-12-02T04:13:59Z');

      const active = await runToolContract(getAlerts, { max_age_hours: 120 });
      expect(returned(active)).toEqual(['ALTEF3/3779']);
      expect(active.structuredContent).toMatchObject({
        totalCount: 1,
        exclusions: { validityElapsed: 3 },
      });
      expect(contentText(active)).toContain('**Excluded:** 3 validityElapsed');

      const history = await runToolContract(getAlerts, { active_only: false, max_age_hours: 120 });
      expect(returned(history)).toEqual([
        'ALTK05/2064',
        'ALTK04/2699',
        'WARK05/2277',
        'ALTEF3/3779',
      ]);
      expect(history.structuredContent).toMatchObject({
        alerts: [
          { messageCode: 'ALTK05', serialNumber: '2064', validTo: '2026-11-28T21:00:00Z' },
          { messageCode: 'ALTK04', serialNumber: '2699', validTo: '2026-11-28T03:00:00Z' },
          { messageCode: 'WARK05', serialNumber: '2277', validTo: '2026-11-29T06:00:00Z' },
          { messageCode: 'ALTEF3', serialNumber: '3779', validTo: null },
        ],
      });
      expect(history.structuredContent).not.toHaveProperty('exclusions');
      expect(contentText(history)).toContain('**Valid To:** 2026-11-28T21:00:00Z');
      expect(contentText(history)).toContain('**Valid To:** 2026-11-28T03:00:00Z');
    });
  });
});

describe('getAlerts', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('returns active alerts filtered to Warning/Watch/Alert when active_only=true', async () => {
    const recent = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(); // 2h ago
    const alerts: SpaceWeatherAlert[] = [
      makeAlert({ productType: 'Warning', issueDatetime: recent }),
      makeAlert({
        productId: 'SUMS',
        productType: 'Summary',
        phenomenon: 'Space Weather',
        issueDatetime: recent,
      }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true });
    const result = await getAlerts.handler(input, ctx);

    expect(result.totalCount).toBe(1);
    expect(result.alerts[0]!.productType).toBe('Warning');
    expect(result.alerts.every((a) => a.productType !== 'Summary')).toBe(true);
  });

  it('active_only=true drops expired-validTo Warnings but keeps future and null-validTo products (regression #12)', async () => {
    const recentIssue = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(); // 2h ago, within window
    const expiredValidTo = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString(); // elapsed 1h ago
    const futureValidTo = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(); // in force 6h more
    const alerts: SpaceWeatherAlert[] = [
      // Warning already expired — must be excluded despite a recent issue time.
      makeAlert({
        productId: 'EXPW',
        messageCode: 'WARK04',
        productType: 'Warning',
        issueDatetime: recentIssue,
        validTo: expiredValidTo,
      }),
      // Warning still in force — must be kept.
      makeAlert({
        productId: 'FUTW',
        messageCode: 'WARK05',
        productType: 'Warning',
        issueDatetime: recentIssue,
        validTo: futureValidTo,
      }),
      // Watch whose body states no end and whose predicted-day list yielded none
      // (an all-None outlook) — nothing says it has finished, so it is kept.
      makeAlert({
        productId: 'NULW',
        messageCode: 'WATA50',
        productType: 'Watch',
        level: 3,
        noaaScale: 'G3',
        issueDatetime: recentIssue,
        validFrom: null,
        validTo: null,
      }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true, max_age_hours: 48 });
    const result = await getAlerts.handler(input, ctx);

    const ids = result.alerts.map((a) => a.productId);
    expect(ids).not.toContain('EXPW'); // expired validTo excluded
    expect(ids).toContain('FUTW'); // future validTo kept
    expect(ids).toContain('NULW'); // null validTo within recency window kept
    expect(result.totalCount).toBe(2);
  });

  it('active_only=true keeps a Warning whose validTo is unparseable rather than dropping it (regression #12)', async () => {
    const recentIssue = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(); // 2h ago, within window
    const alerts: SpaceWeatherAlert[] = [
      // parseValidity falls back to raw upstream text when a validity line fails the
      // strict SWPC datetime regex, so validTo can be prose Date cannot parse
      // (getTime() → NaN). An "active" query must not silently drop an in-force
      // warning whose end time it cannot read.
      makeAlert({
        productId: 'RAWW',
        messageCode: 'WARK04',
        productType: 'Warning',
        issueDatetime: recentIssue,
        validTo: 'until further notice',
      }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true, max_age_hours: 48 });
    const result = await getAlerts.handler(input, ctx);

    expect(result.alerts.map((a) => a.productId)).toContain('RAWW');
    expect(result.totalCount).toBe(1);
  });

  it('active_only=true excludes cancellation notices (regression #19)', async () => {
    const recentIssue = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const alerts: SpaceWeatherAlert[] = [
      // A cancellation keeps the cancelled product's own type and carries no validity
      // window, so neither the productType nor the elapsed-validTo check excludes it.
      makeAlert({
        productId: 'K05W',
        messageCode: 'WARK05',
        productType: 'Warning',
        level: 1,
        noaaScale: 'G1',
        cancelled: true,
        issueDatetime: recentIssue,
        validFrom: null,
        validTo: null,
      }),
      // Cancelled Alerts must drop too — a predicate keyed on Warnings alone misses these.
      makeAlert({
        productId: 'EF3A',
        messageCode: 'ALTEF3',
        productType: 'Alert',
        phenomenon: 'Space Weather',
        cancelled: true,
        issueDatetime: recentIssue,
        validFrom: null,
        validTo: null,
      }),
      // In-force Warning with the same shape — kept.
      makeAlert({
        productId: 'K06W',
        messageCode: 'WARK06',
        productType: 'Warning',
        level: 2,
        noaaScale: 'G2',
        issueDatetime: recentIssue,
        validFrom: null,
        validTo: null,
      }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true, max_age_hours: 720 });
    const result = await getAlerts.handler(input, ctx);

    expect(result.alerts.map((a) => a.productId)).toEqual(['K06W']);
    expect(result.alerts.every((a) => !a.cancelled)).toBe(true);
    expect(result.totalCount).toBe(1);
  });

  it('active_only=false returns cancellations, flagged (regression #19)', async () => {
    const recentIssue = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const alerts: SpaceWeatherAlert[] = [
      makeAlert({
        productId: 'K05W',
        messageCode: 'WARK05',
        cancelled: true,
        issueDatetime: recentIssue,
        validTo: null,
      }),
      makeAlert({ productId: 'K06W', messageCode: 'WARK06', issueDatetime: recentIssue }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: false });
    const result = await getAlerts.handler(input, ctx);

    expect(result.totalCount).toBe(2);
    expect(result.alerts.find((a) => a.productId === 'K05W')!.cancelled).toBe(true);
    expect(result.alerts.find((a) => a.productId === 'K06W')!.cancelled).toBe(false);
  });

  it('active_only=true drops only the cancelled record of a code that flips (regression #19)', async () => {
    // The live feed cycles a single code CONTINUED → CANCEL → CONTINUED within minutes,
    // so filtering must be per record: cancelling by message code would wrongly drop the
    // in-force records either side of the cancellation. The cancellation names serial
    // 3709, so that record drops and the later 3711 survives under the same code.
    const t = (minsAgo: number) => new Date(Date.now() - minsAgo * 60 * 1000).toISOString();
    const firstIssue = t(30);
    const alerts: SpaceWeatherAlert[] = [
      // Earlier record under the same code with a serial the cancellation does not name —
      // a cancellation resolves to one target, so this must survive alongside the later one.
      makeAlert({
        productId: 'EF3A-pre',
        messageCode: 'ALTEF3',
        productType: 'Alert',
        serialNumber: '3708',
        issueDatetime: t(35),
        validTo: null,
      }),
      makeAlert({
        productId: 'EF3A-a',
        messageCode: 'ALTEF3',
        productType: 'Alert',
        serialNumber: '3709',
        issueDatetime: firstIssue,
        validTo: null,
      }),
      makeAlert({
        productId: 'EF3A-b',
        messageCode: 'ALTEF3',
        productType: 'Alert',
        cancelled: true,
        serialNumber: '3710',
        cancelsSerialNumber: '3709',
        cancelsOriginalIssueDatetime: firstIssue,
        issueDatetime: t(26),
        validTo: null,
      }),
      // Continuation of the cancelled serial — a link, never a cancellation.
      makeAlert({
        productId: 'EF3A-c',
        messageCode: 'ALTEF3',
        productType: 'Alert',
        serialNumber: '3711',
        issueDatetime: t(25),
        validTo: null,
      }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true });
    const result = await getAlerts.handler(input, ctx);

    // Per record, never per code: only the named serial and the cancellation itself go,
    // leaving the in-force records on both sides of the cancellation.
    expect(result.alerts.map((a) => a.productId)).toEqual(['EF3A-pre', 'EF3A-c']);
  });

  it('active_only=true drops a product a later record cancels by serial, future validTo and all', async () => {
    const t = (minsAgo: number) => new Date(Date.now() - minsAgo * 60 * 1000).toISOString();
    const futureValidTo = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    const originalIssue = t(60);
    const alerts: SpaceWeatherAlert[] = [
      // Warning whose own end has not passed — only the cancellation naming it can drop it.
      makeAlert({
        productId: 'K05W',
        messageCode: 'WARK05',
        serialNumber: '2249',
        issueDatetime: originalIssue,
        validTo: futureValidTo,
      }),
      makeAlert({
        productId: 'K05W-cancel',
        messageCode: 'WARK05',
        cancelled: true,
        serialNumber: '2250',
        cancelsSerialNumber: '2249',
        cancelsOriginalIssueDatetime: originalIssue,
        issueDatetime: t(10),
        validTo: null,
      }),
      // Same serial under a different message code — serials are per-code counters,
      // so this record is untouched by that cancellation.
      makeAlert({
        productId: 'K04W',
        messageCode: 'WARK04',
        serialNumber: '2249',
        issueDatetime: originalIssue,
        validTo: futureValidTo,
      }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true });
    const result = await getAlerts.handler(input, ctx);

    expect(result.alerts.map((a) => a.productId)).toEqual(['K04W']);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.exclusions).toMatchObject({ cancelledBySerial: 1, cancellationRecord: 1 });
  });

  it('cancels the reissue the Original Issue Time names when a serial repeats in a code', async () => {
    // SWPC reuses a serial within a code on a corrected reissue, so the serial alone is
    // ambiguous; "Original Issue Time:" is what picks the record the cancellation means.
    const t = (minsAgo: number) => new Date(Date.now() - minsAgo * 60 * 1000).toISOString();
    const firstIssue = t(600);
    const alerts: SpaceWeatherAlert[] = [
      makeAlert({
        productId: 'A30F-first',
        messageCode: 'WATA30',
        productType: 'Watch',
        serialNumber: '280',
        issueDatetime: firstIssue,
        validTo: null,
      }),
      makeAlert({
        productId: 'A30F-corrected',
        messageCode: 'WATA30',
        productType: 'Watch',
        serialNumber: '280',
        issueDatetime: t(500),
        validTo: null,
      }),
      makeAlert({
        productId: 'A30F-cancel',
        messageCode: 'WATA30',
        productType: 'Watch',
        cancelled: true,
        serialNumber: '282',
        cancelsSerialNumber: '280',
        cancelsOriginalIssueDatetime: firstIssue,
        issueDatetime: t(10),
        validTo: null,
      }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true, max_age_hours: 720 });
    const result = await getAlerts.handler(input, ctx);

    expect(result.alerts.map((a) => a.productId)).toEqual(['A30F-corrected']);
  });

  it('excludes products older than max_age_hours once nothing keeps them in force', async () => {
    const recent = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(); // 2h ago
    const old = new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString(); // 72h ago
    const elapsed = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(); // ended 24h ago
    const alerts: SpaceWeatherAlert[] = [
      makeAlert({ productId: 'RECW', productType: 'Warning', issueDatetime: recent }),
      // Issued outside the window with an end that has already passed — nothing in the
      // feed says it is still in force, so the window is what drops it.
      makeAlert({
        productId: 'OLDW',
        productType: 'Warning',
        issueDatetime: old,
        validTo: elapsed,
      }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true, max_age_hours: 48 });
    const result = await getAlerts.handler(input, ctx);

    expect(result.alerts.map((a) => a.productId)).toEqual(['RECW']);
    expect(getEnrichment(ctx).exclusions).toMatchObject({ agedOut: 1 });
  });

  it('active_only=true keeps a Watch whose last storm day has not ended, however old the issue', async () => {
    // max_age_hours bounds how far back to look for candidates; it is not itself a
    // statement about whether a product is in force (the 48 h default would otherwise
    // drop a Watch hours before the storm day it forecasts finishes).
    const old = new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString();
    const futureEnd = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    const alerts: SpaceWeatherAlert[] = [
      makeAlert({
        productId: 'A20F',
        messageCode: 'WATA20',
        productType: 'Watch',
        level: 1,
        noaaScale: 'G1',
        serialNumber: '1125',
        issueDatetime: old,
        validFrom: null,
        validTo: futureEnd,
      }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true, max_age_hours: 48 });
    const result = await getAlerts.handler(input, ctx);

    expect(result.alerts.map((a) => a.productId)).toEqual(['A20F']);
    expect(getEnrichment(ctx).exclusions).toBeUndefined();
  });

  it('active_only=false cuts at exactly max_age_hours, future validity end or not', async () => {
    // The recency override belongs to the in-force question. With active_only=false the
    // window is a literal history window and must not be widened by it.
    const old = new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString();
    const futureEnd = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    const alerts: SpaceWeatherAlert[] = [
      makeAlert({
        productId: 'A20F',
        messageCode: 'WATA20',
        productType: 'Watch',
        issueDatetime: old,
        validTo: futureEnd,
      }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: false, max_age_hours: 48 });
    const result = await getAlerts.handler(input, ctx);

    expect(result.totalCount).toBe(0);
  });

  it('active_only=true drops a Watch whose last storm day has ended, inside the window or not', async () => {
    const recent = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const elapsedEnd = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString();
    const alerts: SpaceWeatherAlert[] = [
      makeAlert({
        productId: 'A20F',
        messageCode: 'WATA20',
        productType: 'Watch',
        issueDatetime: recent,
        validFrom: null,
        validTo: elapsedEnd,
      }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true, max_age_hours: 48 });
    const result = await getAlerts.handler(input, ctx);

    expect(result.totalCount).toBe(0);
    expect(getEnrichment(ctx).exclusions).toMatchObject({ validityElapsed: 1 });
  });

  it('active_only=true keeps only the newest record carrying the supersede line, across codes', async () => {
    // The line says any and all prior watches, and the live products are sequential
    // revisions of one three-day forecast — scoping the rule per message code returns
    // two conflicting outlooks for the same day.
    const t = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 60 * 60 * 1000).toISOString();
    const futureEnd = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    const watch = (productId: string, messageCode: string, hoursAgo: number) =>
      makeAlert({
        productId,
        messageCode,
        productType: 'Watch',
        supersedes: true,
        issueDatetime: t(hoursAgo),
        validFrom: null,
        validTo: futureEnd,
      });
    const alerts: SpaceWeatherAlert[] = [
      watch('A20F-new', 'WATA20', 2),
      watch('A20F-old', 'WATA20', 30),
      watch('A30F-old', 'WATA30', 20),
      // A Watch carrying no supersede line — same product class as the three above, so
      // only the line separates it from them, and this rule must not touch it.
      makeAlert({
        productId: 'A30F-no-line',
        messageCode: 'WATA30',
        productType: 'Watch',
        issueDatetime: t(3),
        validFrom: null,
        validTo: futureEnd,
      }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true, max_age_hours: 720 });
    const result = await getAlerts.handler(input, ctx);

    expect(result.alerts.map((a) => a.productId).sort()).toEqual(['A20F-new', 'A30F-no-line']);
    expect(getEnrichment(ctx).exclusions).toMatchObject({ superseded: 2 });
  });

  it('does not let a record with an unreadable issue time win the supersede comparison', async () => {
    // A record whose issue_datetime the feed omitted reaches the handler as "Z" — what
    // normalizeSwpcTime() emits for an empty value — which Date.parse reads as NaN. Every
    // "newer than" comparison against NaN is false, so an unseeded reduce would leave that
    // record standing as the newest carrier and supersede both genuine Watches behind it.
    const t = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 60 * 60 * 1000).toISOString();
    const futureEnd = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    const watch = (productId: string, issueDatetime: string) =>
      makeAlert({
        productId,
        messageCode: 'WATA20',
        productType: 'Watch',
        supersedes: true,
        issueDatetime,
        validFrom: null,
        // A future end keeps it out of the aged-out branch, so the supersede rule is the
        // only thing deciding which of the three survives.
        validTo: futureEnd,
      });
    const alerts: SpaceWeatherAlert[] = [
      watch('A20F-undated', 'Z'),
      watch('A20F-old', t(20)),
      watch('A20F-new', t(2)),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true, max_age_hours: 720 });
    const result = await getAlerts.handler(input, ctx);

    // The newest readable carrier is the one in force; the undated record sorts oldest.
    expect(result.alerts.map((a) => a.productId)).toEqual(['A20F-new']);
    expect(getEnrichment(ctx).exclusions).toMatchObject({ superseded: 2 });
  });

  it('attributes every excluded record to one reason, summing with the returned set', async () => {
    const t = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 60 * 60 * 1000).toISOString();
    const futureEnd = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    const elapsedEnd = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString();
    const targetIssue = t(2);
    const alerts: SpaceWeatherAlert[] = [
      // Returned.
      makeAlert({ productId: 'KEEP', issueDatetime: t(1), validTo: futureEnd }),
      // agedOut — outside the window with nothing holding it in force.
      makeAlert({ productId: 'AGED', issueDatetime: t(100), validTo: elapsedEnd }),
      // productType — a Summary is never in force.
      makeAlert({
        productId: 'SUMS',
        productType: 'Summary',
        phenomenon: 'Space Weather',
        issueDatetime: t(1),
      }),
      // cancellationRecord — the cancellation itself.
      makeAlert({
        productId: 'CANC',
        messageCode: 'WARK05',
        cancelled: true,
        serialNumber: '2250',
        cancelsSerialNumber: '2249',
        cancelsOriginalIssueDatetime: targetIssue,
        issueDatetime: t(1),
        validTo: null,
      }),
      // validityElapsed — inside the window, own end already passed.
      makeAlert({ productId: 'ENDD', issueDatetime: t(1), validTo: elapsedEnd }),
      // cancelledBySerial — named by CANC above.
      makeAlert({
        productId: 'TARG',
        messageCode: 'WARK05',
        serialNumber: '2249',
        issueDatetime: targetIssue,
        validTo: futureEnd,
      }),
      // superseded — older of two supersede-line carriers.
      makeAlert({
        productId: 'SUP-old',
        messageCode: 'WATA20',
        productType: 'Watch',
        supersedes: true,
        issueDatetime: t(5),
        validTo: futureEnd,
      }),
      makeAlert({
        productId: 'SUP-new',
        messageCode: 'WATA20',
        productType: 'Watch',
        supersedes: true,
        issueDatetime: t(2),
        validTo: futureEnd,
      }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true, max_age_hours: 48 });
    const result = await getAlerts.handler(input, ctx);

    expect(result.alerts.map((a) => a.productId).sort()).toEqual(['KEEP', 'SUP-new']);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.exclusions).toEqual({
      agedOut: 1,
      productType: 1,
      cancellationRecord: 1,
      validityElapsed: 1,
      cancelledBySerial: 1,
      superseded: 1,
      continued: 0,
    });
    // Every record the feed offered is either returned or attributed exactly once.
    expect(excludedTotal(enrichment) + result.totalCount).toBe(alerts.length);
  });

  it('attributes a stale-and-replaced record to the replacement, not to elapsed validity', async () => {
    // The overlap the live feed always produces: a superseded Watch has normally
    // outlived its own forecast days too, and a cancelled product's window has usually
    // closed by the time anyone asks. Ranking elapsed validity first would report the
    // whole Watch chain as merely stale and never say a newer forecast replaced it.
    const t = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 60 * 60 * 1000).toISOString();
    const elapsedEnd = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
    const futureEnd = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    const targetIssue = t(40);
    const alerts: SpaceWeatherAlert[] = [
      // Superseded AND elapsed.
      makeAlert({
        productId: 'A20F-old',
        messageCode: 'WATA20',
        productType: 'Watch',
        supersedes: true,
        issueDatetime: t(30),
        validTo: elapsedEnd,
      }),
      makeAlert({
        productId: 'A20F-new',
        messageCode: 'WATA20',
        productType: 'Watch',
        supersedes: true,
        issueDatetime: t(2),
        validTo: futureEnd,
      }),
      // Cancelled by serial AND elapsed.
      makeAlert({
        productId: 'K05W',
        messageCode: 'WARK05',
        serialNumber: '2249',
        issueDatetime: targetIssue,
        validTo: elapsedEnd,
      }),
      makeAlert({
        productId: 'K05W-cancel',
        messageCode: 'WARK05',
        cancelled: true,
        serialNumber: '2250',
        cancelsSerialNumber: '2249',
        cancelsOriginalIssueDatetime: targetIssue,
        issueDatetime: t(1),
        validTo: null,
      }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true, max_age_hours: 720 });
    const result = await getAlerts.handler(input, ctx);

    expect(result.alerts.map((a) => a.productId)).toEqual(['A20F-new']);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.exclusions).toMatchObject({
      superseded: 1,
      cancelledBySerial: 1,
      cancellationRecord: 1,
      validityElapsed: 0,
    });
    expect(excludedTotal(enrichment) + result.totalCount).toBe(alerts.length);
  });

  it('echoes the applied window under active_only=true and emits no counts when nothing is filtered', async () => {
    const recent = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString();
    const svc = { getAlerts: vi.fn().mockResolvedValue([makeAlert({ issueDatetime: recent })]) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true, max_age_hours: 12 });
    await getAlerts.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.appliedWindowHours).toBe(12);
    expect(new Date(enrichment.appliedCutoff as string).getTime()).toBeLessThan(Date.now());
    expect(enrichment.exclusions).toBeUndefined();
  });

  it('emits no window echo or exclusion counts under active_only=false', async () => {
    const recent = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString();
    const alerts: SpaceWeatherAlert[] = [
      makeAlert({ issueDatetime: recent }),
      makeAlert({ productId: 'SUMS', productType: 'Summary', issueDatetime: recent }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: false });
    await getAlerts.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.exclusions).toBeUndefined();
    expect(enrichment.appliedWindowHours).toBeUndefined();
    expect(enrichment.appliedCutoff).toBeUndefined();
  });

  it('includes alerts whose issueDatetime shares the cutoff calendar date (regression #6)', async () => {
    // Simulate the bug: an alert issued 35h ago on the cutoff's calendar date was silently
    // dropped because string comparison treated space-separated "2026-06-06 22:11:17" as
    // less than the ISO cutoff "2026-06-06T..." (space 0x20 < T 0x54).
    // The service now normalizes to ISO 8601, so the handler receives an ISO string and
    // must compare it correctly as a Date.
    const hoursAgo35 = new Date(Date.now() - 35 * 60 * 60 * 1000).toISOString();
    const hoursAgo2 = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const alerts: SpaceWeatherAlert[] = [
      makeAlert({ productType: 'Watch', issueDatetime: hoursAgo35 }), // should be included at 48h window
      makeAlert({ productType: 'Warning', issueDatetime: hoursAgo2 }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: true, max_age_hours: 48 });
    const result = await getAlerts.handler(input, ctx);

    // Both alerts are within the 48h window; both must be returned.
    expect(result.totalCount).toBe(2);
    expect(result.alerts.some((a) => a.issueDatetime === hoursAgo35)).toBe(true);
  });

  it('respects max_age_hours=720 to return every alert in the feed window', async () => {
    const old = new Date(Date.now() - 500 * 60 * 60 * 1000).toISOString(); // 500h ago
    const alerts: SpaceWeatherAlert[] = [makeAlert({ productType: 'Warning', issueDatetime: old })];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: false, max_age_hours: 720 });
    const result = await getAlerts.handler(input, ctx);

    expect(result.totalCount).toBe(1);
  });

  it('returns all products when active_only=false', async () => {
    const recent = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString(); // 1h ago
    const alerts: SpaceWeatherAlert[] = [
      makeAlert({ productType: 'Warning', issueDatetime: recent }),
      makeAlert({
        productId: 'SUMS',
        productType: 'Summary',
        phenomenon: 'Space Weather',
        issueDatetime: recent,
      }),
      makeAlert({
        productId: 'K07A',
        messageCode: 'ALTK07',
        productType: 'Alert',
        level: 3,
        noaaScale: 'G3',
        issueDatetime: recent,
      }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({ active_only: false });
    const result = await getAlerts.handler(input, ctx);

    expect(result.totalCount).toBe(3);
    expect(result.alerts.some((a) => a.productType === 'Summary')).toBe(true);
  });

  it('populates fetchedAt with an ISO timestamp', async () => {
    const recent = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString(); // 1h ago
    const svc = { getAlerts: vi.fn().mockResolvedValue([makeAlert({ issueDatetime: recent })]) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({});
    const result = await getAlerts.handler(input, ctx);

    expect(() => new Date(result.fetchedAt)).not.toThrow();
    expect(new Date(result.fetchedAt).getFullYear()).toBeGreaterThan(2000);
  });

  it('returns empty alerts array when feed has no products', async () => {
    const svc = { getAlerts: vi.fn().mockResolvedValue([]) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const input = getAlerts.input.parse({});
    const result = await getAlerts.handler(input, ctx);

    expect(result.totalCount).toBe(0);
    expect(result.alerts).toHaveLength(0);
  });

  it('states an empty result differently per active_only, on both surfaces', async () => {
    // The rendered line and the notice are the two halves of the same answer; a request
    // that was not scoped to in-force products must not be reported as if it were.
    const svc = { getAlerts: vi.fn().mockResolvedValue([]) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const activeCtx = createMockContext({ errors: getAlerts.errors });
    const activeResult = await getAlerts.handler(
      getAlerts.input.parse({ active_only: true }),
      activeCtx,
    );
    const allCtx = createMockContext({ errors: getAlerts.errors });
    const allResult = await getAlerts.handler(
      getAlerts.input.parse({ active_only: false }),
      allCtx,
    );

    // structuredContent — the enrichment notice rides here alongside the domain fields.
    const activeNotice = getEnrichment(activeCtx).notice as string;
    const allNotice = getEnrichment(allCtx).notice as string;
    expect(activeNotice).not.toBe(allNotice);
    expect(activeNotice).toContain('active');
    expect(allNotice).not.toContain('active');

    // content[] — format() renders the same distinction for clients that read only text.
    const activeText = (getAlerts.format!(activeResult)[0] as { text: string }).text;
    const allText = (getAlerts.format!(allResult)[0] as { text: string }).text;
    expect(activeText).toContain('_No active alerts._');
    expect(allText).not.toContain('_No active alerts._');
    expect(allText).toContain('requested window');
  });

  it('formats output with alert details', () => {
    const output = {
      alerts: [
        {
          productId: 'K05W',
          messageCode: 'WARK05',
          productType: 'Warning' as const,
          level: 1,
          noaaScale: 'G1',
          cancelled: false,
          serialNumber: '2249',
          phenomenon: 'Geomagnetic',
          issueDatetime: '2026-06-04T12:00:00Z',
          predictedDays: [],
          thresholdReachedAt: null,
          validFrom: '2026-06-04T12:00:00Z',
          validTo: '2026-06-04T23:59:00Z',
          message: 'K-index of 5 expected.',
        },
      ],
      totalCount: 1,
      activeOnly: true,
      fetchedAt: '2026-06-04T15:00:00.000Z',
    };
    const blocks = getAlerts.format!(output);
    const text = (blocks[0] as { text: string }).text;
    expect(text).toContain('Warning');
    expect(text).toContain('Geomagnetic');
    expect(text).toContain('WARK05'); // full message code
    expect(text).toContain('K05W'); // short feed ID
    expect(text).toContain('K-index of 5 expected.');
    expect(text).toContain('**Total:** 1');
    // The scale letter rides alongside the numeric level; clients that render only
    // content[] must not lose it (#18).
    expect(text).toContain('**Level:** 1 (G1)');
    // The serial is what makes a cancellation or continuation link navigable, so a
    // content[]-only client needs it too.
    expect(text).toContain('2249');
    expect(text).not.toContain('CANCELLED');
  });

  it('format marks cancellations and spells out a scale-less product (#18, #19)', () => {
    const output = {
      alerts: [
        {
          productId: 'EF3A',
          messageCode: 'ALTEF3',
          productType: 'Alert' as const,
          level: 0,
          noaaScale: null,
          cancelled: true,
          serialNumber: null,
          phenomenon: 'Space Weather',
          issueDatetime: '2026-07-07T05:06:59Z',
          predictedDays: [],
          thresholdReachedAt: null,
          validFrom: null,
          validTo: null,
          message: 'CANCEL ALERT: Electron 2MeV Integral Flux exceeded 1000pfu',
        },
      ],
      totalCount: 1,
      activeOnly: false,
      fetchedAt: '2026-07-07T06:00:00.000Z',
    };
    const text = (getAlerts.format!(output)[0] as { text: string }).text;

    // A cancellation keeps its original product type, so the heading is the only place
    // a content[]-only client can learn it is not in force.
    expect(text).toContain('[Alert · CANCELLED]');
    // A bare "Level: 0" reads as calm; it must say the product states no scale.
    expect(text).toContain('**Level:** 0 (no NOAA scale)');
  });

  it('exposes the serial number on every returned record', async () => {
    const recent = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString();
    const alerts: SpaceWeatherAlert[] = [
      makeAlert({ productId: 'K05W', serialNumber: '2249', issueDatetime: recent }),
      // A body with no "Serial Number:" line carries null rather than a stand-in.
      makeAlert({ productId: 'NOSN', serialNumber: null, issueDatetime: recent }),
    ];
    const svc = { getAlerts: vi.fn().mockResolvedValue(alerts) };
    mockGetSpaceWeatherService.mockReturnValue(svc as never);

    const ctx = createMockContext({ errors: getAlerts.errors });
    const result = await getAlerts.handler(getAlerts.input.parse({}), ctx);

    expect(result.alerts.map((a) => a.serialNumber)).toEqual(['2249', null]);
  });
});
