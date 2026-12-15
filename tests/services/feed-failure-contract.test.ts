/**
 * @fileoverview Wire-shape tests for the SWPC feed-failure error contract: every
 * upstream failure class must reach the client as a declared reason
 * (`feed_unavailable` or `feed_moved`) with the contract recovery hint on both
 * client surfaces, the feed path in `data`, and an unchanged attempt count.
 *
 * Seam: the real `SpaceWeatherService` and the real `withRetry` loop run, with only
 * `globalThis.fetch` stubbed, and the tool definitions are driven through
 * `runToolContract` so the assertions read the same `CallToolResult` a client gets.
 * The two existing seams cannot cover this — `tests/tools/*.tool.test.ts` mock the
 * whole service module, and `tests/services/space-weather-service.test.ts` replaces
 * `withRetry` with a pass-through, so neither the classification nor the retry loop
 * executes there.
 *
 * @module tests/services/feed-failure-contract.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAlerts } from '@/mcp-server/tools/definitions/get-alerts.tool.js';
import { getAuroraForecast } from '@/mcp-server/tools/definitions/get-aurora-forecast.tool.js';
import { getConditions } from '@/mcp-server/tools/definitions/get-conditions.tool.js';
import { getHfAbsorption } from '@/mcp-server/tools/definitions/get-hf-absorption.tool.js';
import { getKpIndex } from '@/mcp-server/tools/definitions/get-kp-index.tool.js';
import { getSolarActivity } from '@/mcp-server/tools/definitions/get-solar-activity.tool.js';
import { getSolarWind } from '@/mcp-server/tools/definitions/get-solar-wind.tool.js';
import { initSpaceWeatherService } from '@/services/space-weather/space-weather-service.js';
import { OVATION_SNAPSHOT_SLICE } from '../fixtures/ovation-snapshot-slice.js';
import { SWPC_DISCUSSION } from '../fixtures/swpc-discussion.js';
import {
  SWPC_ATTRIBUTION_FLARES,
  SWPC_EDITED_OTHER_EVENTS,
  SWPC_EDITED_XRA_EVENTS,
} from '../fixtures/swpc-edited-events.js';

/** The `CallToolResult` a client receives — the MCP SDK type, via the runner's own return. */
type ToolResult = Awaited<ReturnType<typeof runToolContract>>;

const BASE_URL = 'https://services.swpc.noaa.gov';

const SCALES_PATH = '/products/noaa-scales.json';
const DISCUSSION_PATH = '/text/discussion.txt';
const KP_OBSERVED_PATH = '/products/noaa-planetary-k-index.json';
const KP_FORECAST_PATH = '/products/noaa-planetary-k-index-forecast.json';
const KP_ESTIMATED_1M_PATH = '/json/planetary_k_index_1m.json';
const KP_OUTLOOK_PATH = '/text/27-day-outlook.txt';
const KP_DAILY_PATH = '/text/daily-geomagnetic-indices.txt';
const AURORA_PATH = '/json/ovation_aurora_latest.json';
const WIND_PATH = '/json/rtsw/rtsw_wind_1m.json';
const XRAY_PATH = '/json/goes/primary/xrays-6-hour.json';
const FLARES_PATH = '/json/goes/primary/xray-flares-7-day.json';
const F107_PATH = '/json/f107_cm_flux.json';
const ELECTRONS_1D_PATH = '/json/goes/primary/integral-electrons-1-day.json';
const ELECTRONS_3D_PATH = '/json/goes/primary/integral-electrons-3-day.json';
const ELECTRONS_7D_PATH = '/json/goes/primary/integral-electrons-7-day.json';
const ALERTS_PATH = '/products/alerts.json';

const SWPC_OUTLOOK_27D = [
  ':Product: 27-day Space Weather Outlook Table 27DO.txt',
  ':Issued: 2026 Dec 07 0344 UTC',
  '#   UTC      Radio Flux   Planetary   Largest',
  '#  Date       10.7 cm      A Index    Kp Index',
  '2026 Dec 31     120          10          3',
  '2027 Jan 01     115           8          3',
].join('\n');

const SWPC_DAILY_INDICES = [
  ':Product: Daily Geomagnetic Data          DGD.txt',
  ':Issued: 1530 UT 17 Sep 2026',
  '#  Date        A     K-indices        A     K-indices        A     K-indices',
  '2026 09 01     5  2 2 1 0 3 1 1 1    10  2 2 2 1 4 3 2 1     7   3.00  2.67  1.33  0.67  2.00  1.67  1.67  1.33',
  '2026 09 17    -1  0 0 0 0 0-1-1-1    -1  0 0 0 0 0-1-1-1     2   2.00  0.33  0.00  0.00  0.00 -1.00 -1.00 -1.00',
].join('\n');

/**
 * A minimal valid body per feed path, so a case can fail exactly one feed and every
 * other feed the tool composes still succeeds — which is what makes the stubbed
 * fetch call count an attempt count for the path under test.
 *
 * A string value is served as a plain-text response and anything else as JSON, because
 * the discussion product is text: routing it through `Response.json` would deliver a
 * quoted JSON string whose `:Issued:` line no longer starts a line, and the path would
 * fail its shape guard while pretending to succeed.
 */
const FEED_BODIES: Record<string, unknown> = {
  [SCALES_PATH]: {
    '0': {
      DateStamp: '2026-09-17',
      TimeStamp: '12:00:00',
      G: { Scale: '0', Text: 'none', Prob: null },
      R: { Scale: '0', Text: 'none', MinorProb: null, MajorProb: null },
      S: { Scale: '0', Text: 'none', Prob: null },
    },
  },
  [DISCUSSION_PATH]: SWPC_DISCUSSION,
  [KP_OBSERVED_PATH]: [{ time_tag: '2026-09-17T00:00:00', Kp: 2, a_running: 5, station_count: 8 }],
  [KP_ESTIMATED_1M_PATH]: [
    { time_tag: '2026-09-17T11:57:00', kp_index: 2, estimated_kp: 2.0, kp: '2Z' },
  ],
  [KP_OUTLOOK_PATH]: SWPC_OUTLOOK_27D,
  [KP_DAILY_PATH]: SWPC_DAILY_INDICES,
  [KP_FORECAST_PATH]: [
    { time_tag: '2026-09-17T03:00:00', kp: 2, observed: 'predicted', noaa_scale: null },
  ],
  [AURORA_PATH]: {
    'Observation Time': '2026-09-17T12:00:00Z',
    'Forecast Time': '2026-09-17T12:30:00Z',
    'Data Format': '[Longitude, Latitude, Aurora]',
    coordinates: [[0, 0, 0]],
  },
  [WIND_PATH]: [],
  '/json/rtsw/rtsw_mag_1m.json': [],
  [XRAY_PATH]: [],
  [FLARES_PATH]: [],
  [F107_PATH]: [],
  '/json/solar_probabilities.json': [],
  '/json/goes/primary/integral-protons-plot-3-day.json': [],
  [ELECTRONS_1D_PATH]: [],
  [ELECTRONS_3D_PATH]: [],
  [ELECTRONS_7D_PATH]: [],
  '/json/solar_regions.json': [],
  [ALERTS_PATH]: [],
};

/** How the stub answers the path under test. */
type FeedFailure = (init: RequestInit | undefined) => Promise<Response>;

/** Non-OK HTTP response, the shape `fetchWithTimeout` maps to a status-coded error. */
function httpStatus(status: number, statusText?: string): FeedFailure {
  return () =>
    Promise.resolve(
      new Response('upstream error page', {
        status,
        ...(statusText ? { statusText } : {}),
      }),
    );
}

/** HTTP 200 carrying an arbitrary body — an unparseable payload or an HTML page. */
function body200(text: string, headers?: Record<string, string>): FeedFailure {
  return () => Promise.resolve(new Response(text, { status: 200, ...(headers && { headers }) }));
}

/** A transport-level failure, as `fetch` itself raises it. */
function networkError(): FeedFailure {
  return () => Promise.reject(new TypeError('fetch failed'));
}

/** A peer that never answers, so only the client-side deadline ends the exchange. */
function noAnswer(): FeedFailure {
  return (init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    });
}

/** Aborts the caller's signal on the first request, then never answers. */
function abortCaller(controller: AbortController): FeedFailure {
  return (init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      controller.abort();
    });
}

let fetchCalls: string[] = [];
const realFetch = globalThis.fetch;

/**
 * The SWPC path a request is for, or the whole URL when it is not a SWPC request.
 * Compared on the parsed origin rather than a string prefix: a prefix test also
 * matches a lookalike host (`https://services.swpc.noaa.gov.example/...`), which would
 * route an off-origin request to a stubbed feed body.
 */
function swpcPath(url: string): string {
  const parsed = URL.parse(url);
  return parsed?.origin === BASE_URL ? `${parsed.pathname}${parsed.search}` : url;
}

/** Route every SWPC path to its valid body, and `targetPath` to `failure`. */
function installFetch(targetPath: string, failure: FeedFailure): void {
  fetchCalls = [];
  globalThis.fetch = vi.fn((input: unknown, init?: RequestInit) => {
    const url = String(input);
    fetchCalls.push(url);
    const path = swpcPath(url);
    if (path === targetPath) return failure(init);
    const known = FEED_BODIES[path];
    if (known === undefined) return Promise.reject(new Error(`Unstubbed SWPC path: ${path}`));
    return Promise.resolve(
      typeof known === 'string'
        ? new Response(known, { status: 200, headers: { 'content-type': 'text/plain' } })
        : Response.json(known),
    );
  }) as unknown as typeof globalThis.fetch;
}

/** Stubbed requests for one feed path — the attempt count the retry loop actually made. */
function attemptsFor(targetPath: string): number {
  return fetchCalls.filter((url) => url.endsWith(targetPath)).length;
}

type ToolErrorEnvelope = {
  code: number;
  message: string;
  data?: Record<string, unknown> | undefined;
};

/** The `structuredContent.error` surface, asserted to be present. */
function errorOf(result: ToolResult): ToolErrorEnvelope {
  expect(result.isError).toBe(true);
  const structured = result.structuredContent as { error?: ToolErrorEnvelope } | undefined;
  expect(structured?.error).toBeDefined();
  return structured?.error as ToolErrorEnvelope;
}

/** The `content[]` surface format()-only clients read. */
function textOf(result: ToolResult): string {
  return (result.content?.[0] as { text?: string } | undefined)?.text ?? '';
}

/** Every `content[]` text block joined — format()'s block and the enrichment trailer's. */
function allTextOf(result: ToolResult): string {
  return (result.content ?? []).map((block) => (block as { text?: string }).text ?? '').join('\n');
}

/** The recovery string a definition declares for `reason` — the contract, not a copy. */
function declaredRecovery(
  definition: { errors?: readonly { reason: string; recovery: string }[] | undefined },
  reason: string,
): string {
  const entry = definition.errors?.find((candidate) => candidate.reason === reason);
  expect(entry, `contract entry for ${reason}`).toBeDefined();
  return entry?.recovery as string;
}

/**
 * Run a tool against a stubbed feed failure. Retried classes spend ~7 s of backoff and
 * the client deadline 15 s per attempt, so the fake clock is advanced past the whole
 * budget rather than slowing the suite or loosening `fetchFeed`'s real configuration.
 */
async function callWithFailure(
  definition: Parameters<typeof runToolContract>[0],
  input: Parameters<typeof runToolContract>[1],
  targetPath: string,
  failure: FeedFailure,
  options?: Parameters<typeof runToolContract>[2],
): Promise<ToolResult> {
  installFetch(targetPath, failure);
  const pending = runToolContract(definition, input, options);
  await vi.advanceTimersByTimeAsync(300_000);
  return pending;
}

beforeEach(() => {
  vi.useFakeTimers();
  initSpaceWeatherService({ mcpServerVersion: '0.0.0-test' } as never, {} as never);
});

afterEach(() => {
  vi.useRealTimers();
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('required SWPC products (#71)', () => {
  const products: {
    path: string;
    definition: Parameters<typeof runToolContract>[0];
    input?: Record<string, unknown>;
  }[] = [
    { path: SCALES_PATH, definition: getConditions },
    { path: KP_OBSERVED_PATH, definition: getKpIndex },
    { path: KP_FORECAST_PATH, definition: getKpIndex },
    { path: ALERTS_PATH, definition: getAlerts },
    { path: AURORA_PATH, definition: getAuroraForecast },
    { path: WIND_PATH, definition: getSolarWind },
    { path: '/json/rtsw/rtsw_mag_1m.json', definition: getSolarWind },
    ...[
      XRAY_PATH,
      FLARES_PATH,
      F107_PATH,
      ELECTRONS_1D_PATH,
      '/json/solar_probabilities.json',
      '/json/goes/primary/integral-protons-plot-3-day.json',
    ].map((path) => ({ path, definition: getSolarActivity })),
    {
      path: '/json/solar_regions.json',
      definition: getSolarActivity,
      input: { include_regions: true },
    },
    { path: ELECTRONS_3D_PATH, definition: getSolarActivity, input: { electron_hours: 48 } },
    { path: ELECTRONS_7D_PATH, definition: getSolarActivity, input: { electron_hours: 168 } },
  ];
  it.each(
    products.flatMap((product) =>
      ['null', '{"error":"unavailable"}', '[{}]'].map((body) => ({ ...product, body })),
    ),
  )(
    '$path rejects $body once with its declared recovery',
    async ({ path, definition, input, body }) => {
      const result = await callWithFailure(definition, input ?? {}, path, body200(body));
      const hint = declaredRecovery(definition, 'feed_moved');
      expect(errorOf(result)).toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'feed_moved', path, retryable: false, recovery: { hint } },
      });
      expect(textOf(result)).toContain(`Recovery: ${hint}`);
      expect(textOf(result)).toContain('(reason feed_moved · not retryable)');
      expect(attemptsFor(path)).toBe(1);
    },
  );
});

describe('strict 3-hour values (#72)', () => {
  beforeEach(() => vi.setSystemTime(new Date('2026-09-17T12:00:00Z')));

  it.each([getKpIndex, getConditions])(
    '$name reports only valid Kp observations',
    async (definition) => {
      const gap = { time_tag: '2026-09-17T09:00:00', Kp: '5junk' };
      installFetch(
        KP_OBSERVED_PATH,
        body200(JSON.stringify([{ time_tag: '2026-09-17T06:00:00', Kp: 3.33 }, gap])),
      );
      const result = await runToolContract(definition, {});
      expect(result.structuredContent).toMatchObject({
        currentKp: 3.33,
        currentGScale: 0,
        currentKpTimeTag: '2026-09-17T06:00:00Z',
        kpUnavailableBins: ['2026-09-17T09:00:00Z'],
      });
      expect(textOf(result)).toContain('**Current Kp:** 3.33');
      expect(textOf(result)).toContain('bins without a value:** 2026-09-17T09:00:00Z');
      installFetch(KP_OBSERVED_PATH, body200(JSON.stringify([{ ...gap, Kp: -1 }])));
      const missing = await runToolContract(definition, {});
      expect(missing.structuredContent).toMatchObject({
        currentKp: null,
        currentGScale: null,
        auroraLatitude: null,
        currentKpTimeTag: null,
        kpUnavailableBins: ['2026-09-17T09:00:00Z'],
      });
      expect(textOf(missing)).toContain('**Current Kp:** unavailable');
    },
  );

  it('lists only forward gaps, with no derived scale', async () => {
    installFetch(
      KP_FORECAST_PATH,
      body200(
        JSON.stringify([
          { time_tag: '2026-09-17T09:00:00', observed: 'observed', kp: 99 },
          { time_tag: '2026-09-17T12:00:00', observed: 'estimated', kp: '5junk' },
          { time_tag: '2026-09-17T15:00:00', observed: 'predicted', kp: 99 },
          { time_tag: '2026-09-17T18:00:00', observed: 'predicted', kp: '8.67' },
        ]),
      ),
    );
    const result = await runToolContract(getKpIndex, {});
    expect(result.structuredContent).toMatchObject({
      forecast: [{ kp: 8.67, gScale: 4 }],
      forecastUnavailableBins: ['2026-09-17T12:00:00Z', '2026-09-17T15:00:00Z'],
    });
    expect(textOf(result)).toContain('**Forecast bins without a value:**');
    for (const hour of ['12', '15']) {
      expect(textOf(result)).toContain(`2026-09-17T${hour}:00:00Z`);
      expect(textOf(result)).not.toContain(`2026-09-17T${hour}:00:00Z: Kp`);
    }
    expect(textOf(result)).toContain('Kp 8.67 | G-scale 4');
  });
});

describe('feed failure classification by upstream failure class', () => {
  const HTTP_CASES: {
    label: string;
    status: number;
    statusText?: string;
    reason: 'feed_moved' | 'feed_unavailable';
    attempts: number;
  }[] = [
    { label: '404', status: 404, statusText: 'Not Found', reason: 'feed_moved', attempts: 1 },
    { label: '410', status: 410, reason: 'feed_moved', attempts: 1 },
    { label: '401', status: 401, reason: 'feed_moved', attempts: 1 },
    { label: '403', status: 403, reason: 'feed_moved', attempts: 1 },
    { label: '400', status: 400, reason: 'feed_moved', attempts: 1 },
    { label: '415', status: 415, reason: 'feed_moved', attempts: 1 },
    { label: '422', status: 422, reason: 'feed_moved', attempts: 1 },
    { label: '409', status: 409, reason: 'feed_moved', attempts: 1 },
    // A 4xx the framework classifies as Timeout and retries, so it belongs with the
    // transient set — labelling it feed_moved would claim one attempt after four.
    { label: '408', status: 408, reason: 'feed_unavailable', attempts: 4 },
    { label: '425', status: 425, reason: 'feed_unavailable', attempts: 4 },
    { label: '429', status: 429, reason: 'feed_unavailable', attempts: 4 },
    { label: '500', status: 500, reason: 'feed_unavailable', attempts: 4 },
    { label: '502', status: 502, reason: 'feed_unavailable', attempts: 4 },
    {
      label: '503',
      status: 503,
      statusText: 'Service Unavailable',
      reason: 'feed_unavailable',
      attempts: 4,
    },
    { label: '504', status: 504, reason: 'feed_unavailable', attempts: 4 },
  ];

  it.each(HTTP_CASES)(
    'HTTP $label carries $reason as ServiceUnavailable in $attempts attempt(s)',
    async ({ status, statusText, reason, attempts }) => {
      const result = await callWithFailure(
        getAlerts,
        {},
        ALERTS_PATH,
        httpStatus(status, statusText),
      );
      const error = errorOf(result);
      const hint = declaredRecovery(getAlerts, reason);

      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data?.reason).toBe(reason);
      expect(error.data?.recovery).toEqual({ hint });
      expect(textOf(result)).toContain(`Recovery: ${hint}`);
      expect(error.data?.path).toBe(ALERTS_PATH);
      expect(error.data?.status).toBe(status);
      if (statusText) expect(error.data?.statusText).toBe(statusText);

      expect(attemptsFor(ALERTS_PATH)).toBe(attempts);
      if (attempts > 1) expect(error.data?.retryAttempts).toBe(attempts);
      else expect(error.data?.retryAttempts).toBeUndefined();
    },
  );

  it('keeps the upstream Retry-After hint on a retried 429', async () => {
    const result = await callWithFailure(getAlerts, {}, ALERTS_PATH, () =>
      Promise.resolve(new Response('slow down', { status: 429, headers: { 'retry-after': '2' } })),
    );
    const error = errorOf(result);

    expect(error.data?.reason).toBe('feed_unavailable');
    expect(error.data?.retryAfter).toBe('2');
    expect(attemptsFor(ALERTS_PATH)).toBe(4);
  });

  it('classifies a transport-level network error as feed_unavailable with the feed path', async () => {
    const result = await callWithFailure(getSolarWind, {}, WIND_PATH, networkError());
    const error = errorOf(result);
    const hint = declaredRecovery(getSolarWind, 'feed_unavailable');

    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBe('feed_unavailable');
    expect(error.data?.recovery).toEqual({ hint });
    expect(textOf(result)).toContain(`Recovery: ${hint}`);
    expect(error.data?.path).toBe(WIND_PATH);
    expect(error.data?.retryAttempts).toBe(4);
    expect(attemptsFor(WIND_PATH)).toBe(4);
  });

  it('classifies the client-side fetch deadline as feed_unavailable', async () => {
    const result = await callWithFailure(getKpIndex, {}, KP_OBSERVED_PATH, noAnswer());
    const error = errorOf(result);

    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBe('feed_unavailable');
    expect(error.data?.path).toBe(KP_OBSERVED_PATH);
    // The retry deadline cuts the third 15 s attempt short, so a fourth never starts.
    expect(error.data?.retryAttempts).toBe(3);
    expect(attemptsFor(KP_OBSERVED_PATH)).toBe(3);
  });

  it('classifies an unparseable JSON body as feed_unavailable', async () => {
    const result = await callWithFailure(getAlerts, {}, ALERTS_PATH, body200('{"not valid json'));
    const error = errorOf(result);
    const hint = declaredRecovery(getAlerts, 'feed_unavailable');

    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBe('feed_unavailable');
    expect(error.data?.recovery).toEqual({ hint });
    expect(textOf(result)).toContain(`Recovery: ${hint}`);
    expect(error.data?.path).toBe(ALERTS_PATH);
    expect(error.data?.retryAttempts).toBe(4);
    expect(attemptsFor(ALERTS_PATH)).toBe(4);
  });

  it('classifies an HTML body served as 200 as feed_unavailable', async () => {
    const result = await callWithFailure(
      getSolarActivity,
      {},
      XRAY_PATH,
      body200('<!DOCTYPE html><html><body>429</body></html>', { 'content-type': 'text/html' }),
    );
    const error = errorOf(result);

    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBe('feed_unavailable');
    expect(error.data?.path).toBe(XRAY_PATH);
    expect(error.data?.retryAttempts).toBe(4);
    expect(attemptsFor(XRAY_PATH)).toBe(4);
  });

  it('classifies the scales feed missing key "0" as feed_moved in one attempt', async () => {
    const result = await callWithFailure(getConditions, {}, SCALES_PATH, () =>
      Promise.resolve(Response.json({ '1': FEED_BODIES[SCALES_PATH] })),
    );
    const error = errorOf(result);
    const hint = declaredRecovery(getConditions, 'feed_moved');

    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBe('feed_moved');
    expect(error.data?.recovery).toEqual({ hint });
    expect(textOf(result)).toContain(`Recovery: ${hint}`);
    expect(error.data?.path).toBe(SCALES_PATH);
    // The diagnostic listing of the keys the feed did carry survives the enrichment.
    expect(error.data?.available).toEqual(['1']);
    expect(attemptsFor(SCALES_PATH)).toBe(1);
  });
});

/**
 * The discussion product is the one non-JSON fetch on the surface. It rides the same
 * retry-plus-classify funnel as every JSON feed, so the same two reasons must reach the
 * wire from it with the same attempt counts — a second fetch path with its own error
 * handling would surface an unclassified failure instead (#32).
 *
 * Reached only with `include_discussion: true`; the `{}` cases above never fetch it.
 */
describe('forecast discussion text path rides the feed-failure contract', () => {
  it('produces feed_moved on a permanent 4xx, in one attempt', async () => {
    const result = await callWithFailure(
      getConditions,
      { include_discussion: true },
      DISCUSSION_PATH,
      httpStatus(404, 'Not Found'),
    );
    const error = errorOf(result);
    const hint = declaredRecovery(getConditions, 'feed_moved');

    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBe('feed_moved');
    expect(error.data?.recovery).toEqual({ hint });
    expect(textOf(result)).toContain(`Recovery: ${hint}`);
    expect(error.data?.path).toBe(DISCUSSION_PATH);
    expect(error.data?.status).toBe(404);
    expect(attemptsFor(DISCUSSION_PATH)).toBe(1);
    // The scales feed answered normally — only the text path failed.
    expect(attemptsFor(SCALES_PATH)).toBe(1);
  });

  it('produces feed_unavailable on a 503, after the full retry budget', async () => {
    const result = await callWithFailure(
      getConditions,
      { include_discussion: true },
      DISCUSSION_PATH,
      httpStatus(503, 'Service Unavailable'),
    );
    const error = errorOf(result);
    const hint = declaredRecovery(getConditions, 'feed_unavailable');

    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBe('feed_unavailable');
    expect(error.data?.recovery).toEqual({ hint });
    expect(textOf(result)).toContain(`Recovery: ${hint}`);
    expect(error.data?.path).toBe(DISCUSSION_PATH);
    expect(error.data?.retryAttempts).toBe(4);
    expect(attemptsFor(DISCUSSION_PATH)).toBe(4);
  });

  it('classifies an HTML body served as 200 as feed_unavailable', async () => {
    const result = await callWithFailure(
      getConditions,
      { include_discussion: true },
      DISCUSSION_PATH,
      body200('<!DOCTYPE html><html><body>429</body></html>', { 'content-type': 'text/html' }),
    );
    const error = errorOf(result);

    expect(error.data?.reason).toBe('feed_unavailable');
    expect(error.data?.path).toBe(DISCUSSION_PATH);
    expect(attemptsFor(DISCUSSION_PATH)).toBe(4);
  });

  it('classifies a plain-text body that is not the product as feed_moved in one attempt', async () => {
    const result = await callWithFailure(
      getConditions,
      { include_discussion: true },
      DISCUSSION_PATH,
      body200('Service temporarily unavailable. Please try later.\n', {
        'content-type': 'text/plain',
      }),
    );
    const error = errorOf(result);
    const hint = declaredRecovery(getConditions, 'feed_moved');

    expect(error.data?.reason).toBe('feed_moved');
    expect(error.data?.retryable).toBe(false);
    expect(error.data?.recovery).toEqual({ hint });
    expect(textOf(result)).toContain(`Recovery: ${hint}`);
    expect(error.data?.path).toBe(DISCUSSION_PATH);
    // The shape guard runs outside the retry loop, so a break no retry can fix
    // costs one upstream attempt — the same as the scales feed losing key "0".
    expect(attemptsFor(DISCUSSION_PATH)).toBe(1);
  });

  it('succeeds through the real service when every feed answers', async () => {
    installFetch('__none__', httpStatus(500));
    const result = await runToolContract(getConditions, { include_discussion: true });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      discussion?: { issued?: string; sections?: { topic: string }[] };
      observedAt?: string;
    };
    expect(structured.observedAt).toBe('2026-09-17T12:00:00Z');
    expect(structured.discussion?.issued).toBe('2026-09-17T12:30:00Z');
    expect(structured.discussion?.sections?.map((s) => s.topic)).toEqual([
      'Solar Activity',
      'Energetic Particle',
      'Solar Wind',
      'Geospace',
    ]);
    expect(attemptsFor(DISCUSSION_PATH)).toBe(1);
  });

  it('never fetches the discussion product when include_discussion is absent', async () => {
    installFetch('__none__', httpStatus(500));
    const result = await runToolContract(getConditions, {});

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { discussion?: unknown }).discussion).toBeNull();
    expect(attemptsFor(DISCUSSION_PATH)).toBe(0);
  });
});

/**
 * Key "-1" read through the real service and the full tool contract: the previous UTC
 * day survives output-schema validation and reaches both client surfaces (#34).
 */
describe('get_conditions observed maxima through the real service (#34, #49)', () => {
  const MAXIMA = {
    DateStamp: '2026-09-16',
    TimeStamp: '12:00:00',
    G: { Scale: '1', Text: 'minor' },
    R: { Scale: '0', Text: 'none', MinorProb: null, MajorProb: null },
    S: { Scale: '0', Text: 'none', Prob: null },
  };

  it('distinguishes latest observations from rolling maxima on both surfaces', async () => {
    installFetch(SCALES_PATH, () =>
      Promise.resolve(
        Response.json({
          '-1': MAXIMA,
          ...(FEED_BODIES[SCALES_PATH] as Record<string, unknown>),
        }),
      ),
    );
    const result = await runToolContract(getConditions, {});

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as { yesterday: unknown };
    expect(structured.yesterday).toEqual({
      date: '2026-09-16',
      G: { scale: 1, text: 'minor', label: 'G1' },
      R: { scale: 0, text: 'none', label: 'R0' },
      S: { scale: 0, text: 'none', label: 'S0' },
    });
    expect(getConditions.output.parse(result.structuredContent).today).toMatchObject({
      G: { scale: 0, label: 'G0' },
    });
    expect(getConditions.output.shape.yesterday.description).toContain('rolling 24-hour');
    expect(getConditions.output.shape.today.description).toContain('Latest observed');
    expect(textOf(result)).toContain('### 24-Hour Observed Maxima\n');
    expect(textOf(result)).toContain('**SWPC date stamp:** 2026-09-16');
    expect(textOf(result)).toContain('### Latest Observed\n');
    expect(textOf(result)).toContain('G1 (scale 1) minor');
  });

  it('reports null on both surfaces when the feed carries no key "-1"', async () => {
    installFetch('__none__', httpStatus(500));
    const result = await runToolContract(getConditions, {});

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { yesterday: unknown }).yesterday).toBeNull();
    expect(textOf(result)).toContain('24-hour observed maxima are unavailable');
  });

  /** The maxima section of `content[]`, up to the latest levels. */
  function maximaSection(result: ToolResult): string {
    const text = textOf(result);
    return text.slice(
      text.indexOf('### 24-Hour Observed Maxima'),
      text.indexOf('### Latest Observed'),
    );
  }

  /** Serve the default scales body with `maxima` as key "-1". */
  function serveMaxima(maxima: unknown): void {
    installFetch(SCALES_PATH, () =>
      Promise.resolve(
        Response.json({
          '-1': maxima,
          ...(FEED_BODIES[SCALES_PATH] as Record<string, unknown>),
        }),
      ),
    );
  }

  it('reports the issued maxima beside an unissued one on both surfaces (#57)', async () => {
    serveMaxima({
      DateStamp: '2026-11-28',
      TimeStamp: '17:53:00',
      G: { Scale: '0', Text: 'none' },
      R: { Scale: '2', Text: 'moderate' },
      S: { Scale: null, Text: null },
    });
    const result = await runToolContract(getConditions, {});

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { yesterday: unknown }).yesterday).toEqual({
      date: '2026-11-28',
      G: { scale: 0, text: 'none', label: 'G0' },
      R: { scale: 2, text: 'moderate', label: 'R2' },
      S: { scale: null, text: null, label: null },
    });
    expect(maximaSection(result)).toContain('**SWPC date stamp:** 2026-11-28');
    expect(maximaSection(result)).toContain('**Radio Blackout (R):** R2 (scale 2) moderate');
    expect(maximaSection(result)).toContain('**Solar Radiation (S):** Not issued');
  });

  it('reads a key "-1" scale that is not a whole number 0–5 as unissued, never an error (#57)', async () => {
    serveMaxima({
      DateStamp: '2026-11-28',
      TimeStamp: '17:53:00',
      G: { Scale: '1', Text: 'minor' },
      R: { Scale: '2.5', Text: 'moderate' },
      S: { Scale: '0', Text: 'none' },
    });
    const result = await runToolContract(getConditions, {});

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      yesterday: {
        G: { scale: 1, label: 'G1' },
        R: { scale: null, text: null, label: null },
        S: { scale: 0, label: 'S0' },
      },
    });
    expect(maximaSection(result)).toContain('**Radio Blackout (R):** Not issued');
    expect(textOf(result)).not.toContain('R2.5');
    expect(textOf(result)).not.toContain('scale 2.5');
  });

  it('renders every issued "none" descriptor as written in an all-quiet snapshot (#61)', async () => {
    const quiet = {
      DateStamp: '2026-11-28',
      TimeStamp: '18:28:00',
      G: { Scale: '0', Text: 'none' },
      R: { Scale: '0', Text: 'none', MinorProb: null, MajorProb: null },
      S: { Scale: '0', Text: 'none', Prob: null },
    };
    installFetch(SCALES_PATH, () =>
      Promise.resolve(
        Response.json({
          '-1': quiet,
          '0': { ...quiet, DateStamp: '2026-11-29' },
          '1': {
            ...quiet,
            DateStamp: '2026-11-29',
            R: { Scale: null, Text: null, MinorProb: '5', MajorProb: '1' },
            S: { Scale: null, Text: null, Prob: '1' },
          },
        }),
      ),
    );
    const result = await runToolContract(getConditions, {});
    const text = textOf(result);

    expect(result.isError).toBeFalsy();
    // Seven issued "none" descriptors: three maxima, three latest levels, one forecast G.
    expect(JSON.stringify(result.structuredContent).match(/"text":"none"/g)).toHaveLength(7);
    expect(text.match(/\(scale 0\) none/g)).toHaveLength(7);
    expect(text).toContain('**Geomagnetic (G):** G0 (scale 0) none');
    expect(text).toContain('**2026-11-29:** G0 (scale 0) none | R: 5% R1–R2, 1% R3+ | S: 1% S1+');
    expect(text).not.toContain('(scale 0) —');
  });
});

describe('get_conditions periods and unissued scale levels (#47, #49)', () => {
  const latest = {
    DateStamp: '2026-10-21',
    TimeStamp: '05:37:00',
    G: { Scale: '0', Text: 'none' },
    R: { Scale: '0', Text: 'none' },
    S: { Scale: '0', Text: 'none' },
  };
  const forecast = {
    ...latest,
    DateStamp: '2026-10-22',
    G: { Scale: '2', Text: 'moderate' },
    R: { Scale: null, Text: null, MinorProb: '5', MajorProb: '1' },
    S: { Scale: null, Text: null, Prob: '1' },
  };

  it.each([
    ['G', 'Geomagnetic'],
    ['R', 'Radio Blackout'],
    ['S', 'Solar Radiation'],
  ] as const)(
    'returns the rest of the snapshot when the latest %s level is unissued',
    async (category, name) => {
      vi.setSystemTime(new Date('2026-10-21T05:37:00Z'));
      const result = await callWithFailure(
        getConditions,
        { include_discussion: true },
        SCALES_PATH,
        () =>
          Promise.resolve(
            Response.json({
              '-1': { ...latest, DateStamp: '2026-10-20', G: { Scale: '1', Text: 'minor' } },
              '0': { ...latest, [category]: { Scale: null } },
              '2': forecast,
              '3': { ...forecast, DateStamp: '2026-10-23', G: { Scale: null, Text: 'none' } },
            }),
          ),
      );

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        observedAt: '2026-10-21T05:37:00Z',
        currentKp: 2,
        yesterday: { date: '2026-10-20', G: { label: 'G1', scale: 1 } },
        today: { [category]: { scale: null, text: null, label: null } },
        summary:
          'Latest NOAA scale observations are incomplete. G2 moderate geomagnetic storm forecast for 2026-10-22.',
        discussion: { sections: expect.any(Array) },
        forecast: [
          {
            date: '2026-10-22',
            G: { label: 'G2', scale: 2 },
            R: { minorProbPercent: 5, majorProbPercent: 1 },
            S: { probPercent: 1 },
          },
          {
            date: '2026-10-23',
            G: { scale: null, text: null, label: null },
            R: { minorProbPercent: 5 },
            S: { probPercent: 1 },
          },
        ],
      });
      expect(textOf(result)).toContain(`**${name} (${category}):** Not issued`);
      expect(textOf(result)).toContain('G: Not issued | R: 5% R1–R2, 1% R3+ | S: 1% S1+');
      expect(textOf(result)).toContain('### SWPC Forecast Discussion');
      expect(attemptsFor(SCALES_PATH)).toBe(1);
    },
  );

  it.each([
    ['missing latest scale', { '0': { ...latest, G: { Text: 'none' } } }, 'G', '0'],
    ['malformed latest scale', { '0': { ...latest, R: { Scale: '1oops' } } }, 'R', '0'],
    ['fractional latest scale', { '0': { ...latest, S: { Scale: 1.5 } } }, 'S', '0'],
    [
      'malformed forecast scale',
      { '0': latest, '2': { ...forecast, G: { Scale: 'bad' } } },
      'G',
      '2',
    ],
  ])('distinguishes %s from an unissued level', async (_name, body, category, key) => {
    const result = await callWithFailure(getConditions, {}, SCALES_PATH, () =>
      Promise.resolve(Response.json(body)),
    );
    const error = errorOf(result);
    const hint = declaredRecovery(getConditions, 'feed_moved');

    expect(error.message).toContain(category);
    expect(error.message).toContain(`"${key}"`);
    expect(error.data).toMatchObject({
      reason: 'feed_moved',
      path: SCALES_PATH,
      retryable: false,
      recovery: { hint },
    });
    expect(textOf(result)).toContain(`Recovery: ${hint}`);
    expect(attemptsFor(SCALES_PATH)).toBe(1);
  });

  /**
   * Forecast R/S levels are supplementary, unlike a forecast G: one that is not a whole
   * number 0–5 reads as unissued beside its probabilities, not as `feed_moved`.
   */
  it('reads a forecast R scale that is not a whole number 0–5 as unissued', async () => {
    const result = await callWithFailure(getConditions, {}, SCALES_PATH, () =>
      Promise.resolve(
        Response.json({
          '0': latest,
          '2': {
            ...forecast,
            R: { Scale: '2.5', Text: 'moderate', MinorProb: '5', MajorProb: '1' },
          },
        }),
      ),
    );

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      forecast: [
        {
          date: '2026-10-22',
          R: { scale: null, text: null, label: null, minorProbPercent: 5, majorProbPercent: 1 },
        },
      ],
    });
    expect(textOf(result)).toContain(
      '**2026-10-22:** G2 (scale 2) moderate | R: 5% R1–R2, 1% R3+ |',
    );
    expect(textOf(result)).not.toContain('R2.5');
    expect(attemptsFor(SCALES_PATH)).toBe(1);
  });
});

/**
 * `get_solar_activity` composes six feeds; the flare-event and F10.7 feeds are the
 * two newest. The `TOOLS` table below exercises one path per tool, so these cases
 * are the only contract coverage those two paths have — and the tool keeps
 * `Promise.all`, so either of them failing must fail the whole call rather than
 * degrading to a null field a caller cannot tell from "no data".
 */
describe('the solar-activity flare and F10.7 feeds ride the feed-failure contract (#31)', () => {
  const FEEDS: { label: string; path: string }[] = [
    { label: 'the flare-event feed', path: FLARES_PATH },
    { label: 'the F10.7 feed', path: F107_PATH },
  ];

  it.each(FEEDS)(
    '$label produces feed_moved on a permanent 4xx, in one attempt',
    async ({ path }) => {
      const result = await callWithFailure(
        getSolarActivity,
        {},
        path,
        httpStatus(404, 'Not Found'),
      );
      const error = errorOf(result);
      const hint = declaredRecovery(getSolarActivity, 'feed_moved');

      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data?.reason).toBe('feed_moved');
      expect(error.data?.retryable).toBe(false);
      expect(error.data?.recovery).toEqual({ hint });
      expect(textOf(result)).toContain(`Recovery: ${hint}`);
      expect(error.data?.path).toBe(path);
      expect(attemptsFor(path)).toBe(1);
    },
  );

  it.each(FEEDS)(
    '$label produces feed_unavailable after the full retry budget',
    async ({ path }) => {
      const result = await callWithFailure(
        getSolarActivity,
        {},
        path,
        httpStatus(503, 'Service Unavailable'),
      );
      const error = errorOf(result);
      const hint = declaredRecovery(getSolarActivity, 'feed_unavailable');

      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data?.reason).toBe('feed_unavailable');
      expect(error.data?.recovery).toEqual({ hint });
      expect(textOf(result)).toContain(`Recovery: ${hint}`);
      expect(error.data?.path).toBe(path);
      expect(error.data?.retryAttempts).toBe(4);
      expect(attemptsFor(path)).toBe(4);
    },
  );

  it('answers from every composed feed when none of them fails', async () => {
    installFetch('__none__', httpStatus(500));
    const result = await runToolContract(getSolarActivity, { flare_hours: 168 });

    expect(result.isError).toBeFalsy();
    expect(attemptsFor(FLARES_PATH)).toBe(1);
    expect(attemptsFor(F107_PATH)).toBe(1);
    expect(attemptsFor(XRAY_PATH)).toBe(1);
    expect(attemptsFor(ELECTRONS_1D_PATH)).toBe(1);
    expect(attemptsFor(ELECTRONS_3D_PATH)).toBe(0);
    expect(attemptsFor(ELECTRONS_7D_PATH)).toBe(0);
    expect(fetchCalls).toHaveLength(7);
  });
});

describe('the solar-activity electron feeds ride the feed-failure contract (#68)', () => {
  const ELECTRON_CASES: {
    label: string;
    args: Record<string, unknown>;
    path: string;
  }[] = [
    { label: 'default 1-day electron feed', args: {}, path: ELECTRONS_1D_PATH },
    {
      label: '3-day electron feed (electron_hours=48)',
      args: { electron_hours: 48 },
      path: ELECTRONS_3D_PATH,
    },
    {
      label: '7-day electron feed (electron_hours=168)',
      args: { electron_hours: 168 },
      path: ELECTRONS_7D_PATH,
    },
  ];

  it.each(ELECTRON_CASES)(
    '$label produces feed_moved on a permanent 4xx, in one attempt',
    async ({ args, path }) => {
      const result = await callWithFailure(
        getSolarActivity,
        args,
        path,
        httpStatus(404, 'Not Found'),
      );
      const error = errorOf(result);
      const hint = declaredRecovery(getSolarActivity, 'feed_moved');

      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data?.reason).toBe('feed_moved');
      expect(error.data?.retryable).toBe(false);
      expect(error.data?.recovery).toEqual({ hint });
      expect(textOf(result)).toContain(`Recovery: ${hint}`);
      expect(error.data?.path).toBe(path);
      expect(attemptsFor(path)).toBe(1);
    },
  );

  it.each(ELECTRON_CASES)(
    '$label produces feed_unavailable after the full retry budget',
    async ({ args, path }) => {
      const result = await callWithFailure(
        getSolarActivity,
        args,
        path,
        httpStatus(503, 'Service Unavailable'),
      );
      const error = errorOf(result);
      const hint = declaredRecovery(getSolarActivity, 'feed_unavailable');

      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data?.reason).toBe('feed_unavailable');
      expect(error.data?.recovery).toEqual({ hint });
      expect(textOf(result)).toContain(`Recovery: ${hint}`);
      expect(error.data?.path).toBe(path);
      expect(error.data?.retryAttempts).toBe(4);
      expect(attemptsFor(path)).toBe(4);
    },
  );

  it('fetches only the 7-day electron feed (7 total requests) when electron_hours=168', async () => {
    installFetch('__none__', httpStatus(500));
    const result = await runToolContract(getSolarActivity, { electron_hours: 168 });

    expect(result.isError).toBeFalsy();
    expect(attemptsFor(ELECTRONS_7D_PATH)).toBe(1);
    expect(attemptsFor(ELECTRONS_1D_PATH)).toBe(0);
    expect(attemptsFor(ELECTRONS_3D_PATH)).toBe(0);
    expect(fetchCalls).toHaveLength(7);
  });

  it('produces feed_moved in one attempt on a non-array 200 electron JSON body', async () => {
    const result = await callWithFailure(
      getSolarActivity,
      {},
      ELECTRONS_1D_PATH,
      body200('{"error":"maintenance"}'),
    );
    const error = errorOf(result);
    const hint = declaredRecovery(getSolarActivity, 'feed_moved');

    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBe('feed_moved');
    expect(error.data?.retryable).toBe(false);
    expect(error.data?.recovery).toEqual({ hint });
    expect(textOf(result)).toContain(`Recovery: ${hint}`);
    expect(error.data?.path).toBe(ELECTRONS_1D_PATH);
    expect(attemptsFor(ELECTRONS_1D_PATH)).toBe(1);
  });
});

/**
 * One wall-clock budget across the whole retry ladder (#41). Four 15 s attempts plus
 * backoff ran ~67 s against an upstream that accepts the connection and never answers,
 * so a client with a 60 s request timeout saw a transport timeout instead of the
 * declared `feed_unavailable` and its recovery hint.
 *
 * Timing is read off the fake clock at the moment the tool call settles, so each case
 * measures the real `withRetry` loop and the real `fetchWithTimeout` deadline.
 */
describe('the retry funnel answers inside one wall-clock budget (#41)', () => {
  /** A client's request timeout — the bound the classified error has to beat. */
  const CLIENT_TIMEOUT_MS = 60_000;

  /** Run a tool against a stubbed failure and time it on the fake clock. */
  async function timedCall(
    definition: Parameters<typeof runToolContract>[0],
    input: Parameters<typeof runToolContract>[1],
    targetPath: string,
    failure: FeedFailure,
  ): Promise<{ elapsedMs: number; result: ToolResult }> {
    installFetch(targetPath, failure);
    const startedAt = Date.now();
    let settledAt = Number.NaN;
    const pending = runToolContract(definition, input).then((result) => {
      settledAt = Date.now();
      return result;
    });
    await vi.advanceTimersByTimeAsync(300_000);
    const result = await pending;
    return { elapsedMs: settledAt - startedAt, result };
  }

  /** {@link noAnswer}, recording the signal each attempt's request carried. */
  function recordingNoAnswer(signals: AbortSignal[]): FeedFailure {
    return (init) => {
      if (init?.signal) signals.push(init.signal);
      return noAnswer()(init);
    };
  }

  it('returns feed_unavailable with its recovery hint before a 60 s client timeout on a hung feed', async () => {
    const signals: AbortSignal[] = [];
    const { elapsedMs, result } = await timedCall(
      getKpIndex,
      {},
      KP_OBSERVED_PATH,
      recordingNoAnswer(signals),
    );
    const error = errorOf(result);
    const hint = declaredRecovery(getKpIndex, 'feed_unavailable');

    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBe('feed_unavailable');
    expect(error.data?.recovery).toEqual({ hint });
    expect(textOf(result)).toContain(`Recovery: ${hint}`);
    expect(error.data?.path).toBe(KP_OBSERVED_PATH);

    // The budget the ladder ran under rides the error, with headroom under a client timeout.
    const deadlineMs = error.data?.deadlineMs as number;
    expect(deadlineMs).toBeGreaterThan(0);
    expect(deadlineMs).toBeLessThanOrEqual(CLIENT_TIMEOUT_MS - 10_000);
    expect(elapsedMs).toBeLessThan(CLIENT_TIMEOUT_MS);

    // The third attempt is cut off by the deadline itself rather than by its own 15 s
    // timeout (~48 s): only an aborted in-flight request settles this close to it.
    expect(elapsedMs).toBeLessThanOrEqual(deadlineMs + 50);
    expect(error.data?.retryAttempts).toBe(3);
    expect(attemptsFor(KP_OBSERVED_PATH)).toBe(3);
    expect(signals).toHaveLength(3);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it('bounds a ladder that fails fast once and then hangs, counting from the first attempt', async () => {
    let calls = 0;
    const { elapsedMs, result } = await timedCall(getAlerts, {}, ALERTS_PATH, (init) => {
      calls += 1;
      return calls === 1 ? httpStatus(503)(init) : noAnswer()(init);
    });
    const error = errorOf(result);

    expect(error.data?.reason).toBe('feed_unavailable');
    expect(error.data?.recovery).toEqual({ hint: declaredRecovery(getAlerts, 'feed_unavailable') });
    const deadlineMs = error.data?.deadlineMs as number;
    // Unbounded, the fourth attempt would run to its own timeout at ~52 s.
    expect(elapsedMs).toBeLessThanOrEqual(deadlineMs + 50);
    expect(elapsedMs).toBeLessThan(CLIENT_TIMEOUT_MS);
    expect(attemptsFor(ALERTS_PATH)).toBe(4);
    expect(error.data?.retryAttempts).toBe(4);
  });

  it('bounds the plain-text discussion path by the same budget', async () => {
    const { elapsedMs, result } = await timedCall(
      getConditions,
      { include_discussion: true },
      DISCUSSION_PATH,
      noAnswer(),
    );
    const error = errorOf(result);

    expect(error.data?.reason).toBe('feed_unavailable');
    expect(error.data?.path).toBe(DISCUSSION_PATH);
    expect(textOf(result)).toContain(
      `Recovery: ${declaredRecovery(getConditions, 'feed_unavailable')}`,
    );
    expect(elapsedMs).toBeLessThanOrEqual((error.data?.deadlineMs as number) + 50);
    // The scales feed answered once, unaffected.
    expect(attemptsFor(SCALES_PATH)).toBe(1);
  });

  it('stops honoring a Retry-After that would outlast the budget, keeping the upstream hint', async () => {
    const { elapsedMs, result } = await timedCall(getAlerts, {}, ALERTS_PATH, () =>
      Promise.resolve(new Response('slow down', { status: 429, headers: { 'retry-after': '30' } })),
    );
    const error = errorOf(result);

    expect(error.data?.reason).toBe('feed_unavailable');
    expect(error.data?.retryAfter).toBe('30');
    // One 30 s wait fits the budget; the second would not, so the ladder stops there.
    expect(attemptsFor(ALERTS_PATH)).toBe(2);
    expect(elapsedMs).toBeLessThan(CLIENT_TIMEOUT_MS);
  });

  it('keeps a fast failure at four attempts and its backoff-only timing', async () => {
    const { elapsedMs, result } = await timedCall(getAlerts, {}, ALERTS_PATH, httpStatus(503));
    const error = errorOf(result);

    expect(error.data?.reason).toBe('feed_unavailable');
    expect(error.data?.retryAttempts).toBe(4);
    expect(attemptsFor(ALERTS_PATH)).toBe(4);
    // Three backoffs of 1, 2, and 4 s, each within ±25% jitter.
    expect(elapsedMs).toBeGreaterThanOrEqual(5_250);
    expect(elapsedMs).toBeLessThanOrEqual(8_750);
  });
});

describe('fail-fast and neighbouring-error regressions', () => {
  it('spends exactly one upstream attempt on a 404, a 403, and the missing-key case', async () => {
    const notFound = await callWithFailure(getAlerts, {}, ALERTS_PATH, httpStatus(404));
    expect(errorOf(notFound).data?.reason).toBe('feed_moved');
    expect(attemptsFor(ALERTS_PATH)).toBe(1);

    const forbidden = await callWithFailure(getAlerts, {}, ALERTS_PATH, httpStatus(403));
    expect(errorOf(forbidden).data?.reason).toBe('feed_moved');
    expect(attemptsFor(ALERTS_PATH)).toBe(1);

    const missingKey = await callWithFailure(getConditions, {}, SCALES_PATH, () =>
      Promise.resolve(Response.json({ '2': FEED_BODIES[SCALES_PATH] })),
    );
    expect(errorOf(missingKey).data?.reason).toBe('feed_moved');
    expect(attemptsFor(SCALES_PATH)).toBe(1);
  });

  it('leaves a caller abort as RequestCancelled with no declared reason', async () => {
    const controller = new AbortController();
    const result = await callWithFailure(getSolarWind, {}, WIND_PATH, abortCaller(controller), {
      context: { signal: controller.signal },
    });
    const error = errorOf(result);

    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(error.data?.reason).toBeUndefined();
    expect(error.data?.recovery).toBeUndefined();
    expect(textOf(result)).not.toContain('Recovery:');
    expect(attemptsFor(WIND_PATH)).toBe(1);
  });

  it('leaves the invalid_coordinates path untouched', async () => {
    installFetch(AURORA_PATH, httpStatus(500));
    const result = await runToolContract(getAuroraForecast, { latitude: 47.6 });
    const error = errorOf(result);
    const hint = declaredRecovery(getAuroraForecast, 'invalid_coordinates');

    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.data?.reason).toBe('invalid_coordinates');
    expect(error.data?.recovery).toEqual({ hint });
    expect(textOf(result)).toContain(`Recovery: ${hint}`);
    // The coordinate check runs before any feed call.
    expect(attemptsFor(AURORA_PATH)).toBe(0);
  });
});

/**
 * The aurora local lookup through the real service and the full tool contract: the raw
 * feed's 0–359 longitudes are normalized before the nearest-cell and poleward scans,
 * the new darkness and horizon fields survive output-schema validation, and
 * `format()` carries them to `content[]`. The feed body is a slice of a live draw.
 */
describe('get_aurora_forecast local lookup through the real service (#36, #37)', () => {
  beforeEach(() => vi.setSystemTime(new Date(OVATION_SNAPSHOT_SLICE['Forecast Time'])));

  type LocalLookup = {
    auroraPercent: number;
    darkness: string;
    gridLongitude: number;
    horizonDistanceKm: number | null;
    horizonMaxLatitude: number | null;
    horizonMaxPercent: number | null;
    sunElevationDeg: number;
    verdict: string;
  };

  function lookupOf(result: ToolResult): LocalLookup {
    expect(result.isError).toBeFalsy();
    return (result.structuredContent as { localLookup: LocalLookup }).localLookup;
  }

  it('reports a dark sky and the horizon reading 984 km north of an empty overhead cell', async () => {
    installFetch(AURORA_PATH, () => Promise.resolve(Response.json(OVATION_SNAPSHOT_SLICE)));
    const result = await runToolContract(getAuroraForecast, { latitude: 58.15, longitude: 8 });
    const l = lookupOf(result);

    expect(l.darkness).toBe('dark');
    expect(l.sunElevationDeg).toBeLessThan(-12);
    expect(l.auroraPercent).toBe(0);
    expect(l.gridLongitude).toBe(8);
    expect(l.horizonMaxPercent).toBe(11);
    expect(l.horizonMaxLatitude).toBe(67);
    expect(l.horizonDistanceKm).toBe(984);
    expect(l.verdict).toContain(
      '0% overhead; 11% about 984 km north — aurora may be visible low on the northern horizon.',
    );

    const text = textOf(result);
    expect(text).toContain(`${l.sunElevationDeg}°`);
    expect(text).toContain('(dark)');
    expect(text).toContain('11% at 67° latitude, 984 km away');
    expect(text).toContain(l.verdict);
    expect(attemptsFor(AURORA_PATH)).toBe(1);
  });

  it('reports daylight at a sunlit cell the model reads non-zero', async () => {
    installFetch(AURORA_PATH, () => Promise.resolve(Response.json(OVATION_SNAPSHOT_SLICE)));
    const result = await runToolContract(getAuroraForecast, { latitude: -64, longitude: 157 });
    const l = lookupOf(result);

    expect(l.darkness).toBe('day');
    expect(l.sunElevationDeg).toBeGreaterThan(0);
    expect(l.auroraPercent).toBeGreaterThan(0);
    expect(l.horizonMaxPercent).not.toBeNull();
    expect(l.verdict).toMatch(/^Not visible — daylight at the forecast time/);
    expect(l.verdict).not.toMatch(/%|overhead/);
    expect(textOf(result)).toContain('(day)');
  });

  it('produces feed_moved in one attempt when a coordinate lookup finds no Forecast Time', async () => {
    const { 'Forecast Time': _dropped, ...withoutForecastTime } = OVATION_SNAPSHOT_SLICE;
    const result = await callWithFailure(
      getAuroraForecast,
      { latitude: 58.15, longitude: 8 },
      AURORA_PATH,
      () => Promise.resolve(Response.json(withoutForecastTime)),
    );
    const error = errorOf(result);
    const hint = declaredRecovery(getAuroraForecast, 'feed_moved');

    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBe('feed_moved');
    expect(error.data?.recovery).toEqual({ hint });
    expect(textOf(result)).toContain(`Recovery: ${hint}`);
    expect(textOf(result)).toContain('Forecast Time');
    expect(attemptsFor(AURORA_PATH)).toBe(1);
  });
});

describe('contract reachability across the tool surface', () => {
  const TOOLS: {
    name: string;
    definition: Parameters<typeof runToolContract>[0];
    path: string;
    input?: Parameters<typeof runToolContract>[1];
  }[] = [
    { name: 'noaa_spaceweather_get_conditions', definition: getConditions, path: SCALES_PATH },
    { name: 'noaa_spaceweather_get_kp_index', definition: getKpIndex, path: KP_OBSERVED_PATH },
    {
      name: 'noaa_spaceweather_get_aurora_forecast',
      definition: getAuroraForecast,
      path: AURORA_PATH,
    },
    { name: 'noaa_spaceweather_get_solar_wind', definition: getSolarWind, path: WIND_PATH },
    { name: 'noaa_spaceweather_get_solar_activity', definition: getSolarActivity, path: XRAY_PATH },
    { name: 'noaa_spaceweather_get_alerts', definition: getAlerts, path: ALERTS_PATH },
    {
      name: 'noaa_spaceweather_get_hf_absorption',
      definition: getHfAbsorption,
      path: '/text/drap_global_frequencies.txt',
      input: { latitude: 0, longitude: 0 },
    },
  ];

  it.each(TOOLS)(
    '$name produces feed_moved on the wire',
    async ({ definition, path, input = {} }) => {
      const result = await callWithFailure(definition, input, path, httpStatus(404, 'Not Found'));
      const error = errorOf(result);
      const hint = declaredRecovery(definition, 'feed_moved');

      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data?.reason).toBe('feed_moved');
      expect(error.data?.retryable).toBe(false);
      expect(error.data?.recovery).toEqual({ hint });
      expect(textOf(result)).toContain(`Recovery: ${hint}`);
      expect(textOf(result)).toContain('(reason feed_moved · not retryable)');
      expect(error.data?.path).toBe(path);
      expect(attemptsFor(path)).toBe(1);
    },
  );

  /**
   * The service throws `feed_unavailable` without a `retryable` of its own; the
   * contract entry's `retryable: true` reaches the wire at the handler boundary, on
   * `data` and as the closing trailer's `retryable` term.
   */
  it.each(TOOLS)(
    '$name produces feed_unavailable on the wire',
    async ({ definition, path, input = {} }) => {
      const result = await callWithFailure(
        definition,
        input,
        path,
        httpStatus(503, 'Service Unavailable'),
      );
      const error = errorOf(result);
      const hint = declaredRecovery(definition, 'feed_unavailable');

      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data?.reason).toBe('feed_unavailable');
      expect(error.data?.retryable).toBe(true);
      expect(error.data?.recovery).toEqual({ hint });
      expect(textOf(result)).toContain(`Recovery: ${hint}`);
      expect(textOf(result)).toContain('(reason feed_unavailable · retryable)');
      expect(error.data?.path).toBe(path);
      expect(error.data?.retryAttempts).toBe(4);
      expect(attemptsFor(path)).toBe(4);
    },
  );

  it('gives the two feed reasons opposite retry guidance on every tool', () => {
    for (const { definition } of TOOLS) {
      const unavailable = definition.errors?.find((e) => e.reason === 'feed_unavailable');
      const moved = definition.errors?.find((e) => e.reason === 'feed_moved');

      expect(unavailable?.retryable).toBe(true);
      expect(moved?.retryable).toBe(false);
      expect(unavailable?.recovery).toMatch(/retry/i);
      expect(moved?.recovery).toMatch(/will not help/i);
      expect(moved?.recovery).not.toBe(unavailable?.recovery);
    }
  });
});

/**
 * A redirect the client cannot follow comes back identical on every retry, so it is a
 * permanent failure. `fetchWithTimeout` follows a 301, 302, 303, 307, or 308 carrying a
 * `Location` itself; what reaches the classifier is a chain it gave up on — past its hop
 * limit (`too_many_redirects`) or onto a non-HTTP target (`invalid_url`), both
 * `ValidationError` — or a final 3xx it never follows: a 300, a 304, or a redirect status
 * with no `Location`, each `InvalidRequest`. None is retried, so each must reach the wire
 * as `feed_moved`, not retryable, with the contract hint rather than the framework's own,
 * which tells the caller to change a URL it never chose.
 *
 * A 501 is the one status the framework marks `retryable: false` while keeping a code in
 * the transient set (`ServiceUnavailable`): the upstream declares the method absent, so
 * `withRetry` fails it at once. It belongs with the same reason, not with the retried 5xx.
 */
describe('a failure the framework will not retry classifies as feed_moved', () => {
  /** Where the target path's first response redirects to. */
  const hopUrl = (path: string): string => `${BASE_URL}${path}?hop`;

  /** A bodiless redirect response; `location` omitted sends no `Location` header. */
  function redirect(status: number, location?: string): FeedFailure {
    return () =>
      Promise.resolve(
        new Response(null, { status, ...(location !== undefined && { headers: { location } }) }),
      );
  }

  let hops = 0;

  /**
   * Route `targetPath` through one 301 to {@link hopUrl}, which `hop` answers. Requests to
   * the hop URL are counted apart from `targetPath`'s, so `attemptsFor(targetPath)` stays
   * the attempt count however many hops each attempt follows.
   */
  function installHop(targetPath: string, hop: FeedFailure): void {
    installFetch(targetPath, redirect(301, hopUrl(targetPath)));
    const routed = globalThis.fetch;
    hops = 0;
    globalThis.fetch = ((input: unknown, init?: RequestInit) => {
      if (String(input) !== hopUrl(targetPath)) return routed(input as never, init);
      hops += 1;
      return hop(init);
    }) as unknown as typeof globalThis.fetch;
  }

  /** Run a tool against whatever fetch stub is installed, past the whole retry budget. */
  async function settle(
    definition: Parameters<typeof runToolContract>[0],
    options?: Parameters<typeof runToolContract>[2],
  ): Promise<ToolResult> {
    const pending = runToolContract(definition, {}, options);
    await vi.advanceTimersByTimeAsync(300_000);
    return pending;
  }

  /** The wire shape every non-retried failure must take on `get_alerts`. */
  function expectFeedMoved(result: ToolResult, status: number | undefined): void {
    const error = errorOf(result);
    const hint = declaredRecovery(getAlerts, 'feed_moved');
    const text = textOf(result);

    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBe('feed_moved');
    expect(error.data?.retryable).toBe(false);
    expect(error.data?.recovery).toEqual({ hint });
    expect(text).toContain(`Recovery: ${hint}`);
    expect(text).toContain('(reason feed_moved · not retryable');
    expect(error.data?.path).toBe(ALERTS_PATH);
    expect(error.data?.status).toBe(status);
    expect(attemptsFor(ALERTS_PATH)).toBe(1);
    expect(error.data?.retryAttempts).toBeUndefined();
  }

  it('classifies a self-redirect loop past the hop limit, after following the chain', async () => {
    installHop(ALERTS_PATH, redirect(302, hopUrl(ALERTS_PATH)));
    const result = await settle(getAlerts);

    expectFeedMoved(result, undefined);
    expect(hops).toBeGreaterThan(1);
  });

  it.each([
    {
      label: 'a 300 carrying a Location',
      status: 300,
      failure: redirect(300, hopUrl(ALERTS_PATH)),
    },
    { label: 'a 304', status: 304, failure: redirect(304) },
    { label: 'a 301 with no Location', status: 301, failure: redirect(301) },
    {
      label: 'a 302 onto a non-HTTP target',
      status: undefined,
      failure: redirect(302, 'ftp://services.swpc.noaa.gov/products/alerts.json'),
    },
  ])(
    'classifies $label as feed_moved, not retryable, in one attempt',
    async ({ status, failure }) => {
      installFetch(ALERTS_PATH, failure);
      expectFeedMoved(await settle(getAlerts), status);
    },
  );

  it('classifies a 501, which the framework marks not retryable, as feed_moved in one attempt', async () => {
    installFetch(ALERTS_PATH, httpStatus(501, 'Not Implemented'));
    expectFeedMoved(await settle(getAlerts), 501);
  });

  it('keeps a retried 503 as feed_unavailable, retryable, after four attempts', async () => {
    installFetch(ALERTS_PATH, httpStatus(503, 'Service Unavailable'));
    const result = await settle(getAlerts);
    const error = errorOf(result);
    const hint = declaredRecovery(getAlerts, 'feed_unavailable');

    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.data?.reason).toBe('feed_unavailable');
    expect(error.data?.retryable).toBe(true);
    expect(error.data?.recovery).toEqual({ hint });
    expect(textOf(result)).toContain(`Recovery: ${hint}`);
    expect(textOf(result)).toContain('(reason feed_unavailable · retryable');
    expect(error.data?.status).toBe(503);
    expect(attemptsFor(ALERTS_PATH)).toBe(4);
    expect(error.data?.retryAttempts).toBe(4);
  });

  it('follows a 301 onto a feed that answers, with no failure', async () => {
    installHop(ALERTS_PATH, () => Promise.resolve(Response.json([])));
    const result = await settle(getAlerts);

    expect(result.isError).toBeFalsy();
    expect(hops).toBe(1);
    expect(attemptsFor(ALERTS_PATH)).toBe(1);
  });

  it.each([
    { status: 404, reason: 'feed_moved', retryable: false, attempts: 1 },
    { status: 503, reason: 'feed_unavailable', retryable: true, attempts: 4 },
  ])(
    'classifies a followed 301 ending in $status by the status it ended on',
    async ({ status, reason, retryable, attempts }) => {
      installHop(ALERTS_PATH, httpStatus(status));
      const result = await settle(getAlerts);
      const error = errorOf(result);
      const hint = declaredRecovery(getAlerts, reason);

      expect(error.data?.reason).toBe(reason);
      expect(error.data?.retryable).toBe(retryable);
      expect(error.data?.recovery).toEqual({ hint });
      expect(textOf(result)).toContain(`Recovery: ${hint}`);
      expect(error.data?.status).toBe(status);
      expect(attemptsFor(ALERTS_PATH)).toBe(attempts);
      expect(hops).toBe(attempts);
    },
  );

  it('leaves a caller abort mid-chain as RequestCancelled with no declared reason', async () => {
    const controller = new AbortController();
    installHop(ALERTS_PATH, abortCaller(controller));
    const result = await settle(getAlerts, { context: { signal: controller.signal } });
    const error = errorOf(result);

    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(error.data?.reason).toBeUndefined();
    expect(error.data?.recovery).toBeUndefined();
    expect(attemptsFor(ALERTS_PATH)).toBe(1);
  });
});

/**
 * Flare source-region attribution (#60) is an opt-in side lookup on the solar-activity
 * call. With the real service and retry ladder running, every edited-events failure but
 * a caller abort has to leave the primary answer standing, settle inside one ladder's
 * budget, and say why in the notice; a caller abort has to stay a cancellation.
 */
describe('the edited-events side lookup never sinks or stalls the solar-activity answer (#60)', () => {
  const EDITED_PATH = '/json/edited_events.json';
  /** A client's request timeout — the bound the degraded answer has to beat. */
  const CLIENT_TIMEOUT_MS = 60_000;
  /** The per-feed retry ladder's wall-clock budget (#41). */
  const LADDER_BUDGET_MS = 45_000;
  const INPUT = { flare_hours: 168, include_source_region: true };

  type Answer = { recentFlares: Record<string, unknown>[]; notice?: string };

  /** HTTP 200 carrying `body` as JSON. */
  const json =
    (body: unknown): FeedFailure =>
    () =>
      Promise.resolve(Response.json(body));

  /** HTTP 200 carrying `body` after `delayMs` on the fake clock, unless the request aborts first. */
  const slowJson =
    (delayMs: number, body: unknown): FeedFailure =>
    (init) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(Response.json(body)), delayMs);
        init?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(init.signal?.reason);
          },
          { once: true },
        );
      });

  /**
   * Route the edited-events feed to `edited` and the flare feed to the fixture flares,
   * plus any `extra` overrides; every other path answers from FEED_BODIES.
   */
  function installAttribution(edited: FeedFailure, extra: Record<string, FeedFailure> = {}): void {
    installFetch(EDITED_PATH, edited);
    const routed = globalThis.fetch;
    const routes: Record<string, FeedFailure> = {
      [FLARES_PATH]: json(SWPC_ATTRIBUTION_FLARES),
      ...extra,
    };
    globalThis.fetch = ((input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      const route = routes[swpcPath(String(input))];
      if (!route) return routed(input, init);
      fetchCalls.push(String(input));
      return route(init);
    }) as typeof globalThis.fetch;
  }

  function answerOf(result: ToolResult): Answer {
    expect(result.isError).toBeFalsy();
    return result.structuredContent as Answer;
  }

  /** Run the call to completion on the fake clock, timing it from start to settle. */
  async function timedCall(): Promise<{ elapsedMs: number; result: ToolResult }> {
    const startedAt = Date.now();
    let settledAt = Number.NaN;
    const pending = runToolContract(getSolarActivity, INPUT).then((result) => {
      settledAt = Date.now();
      return result;
    });
    await vi.advanceTimersByTimeAsync(300_000);
    const result = await pending;
    return { elapsedMs: settledAt - startedAt, result };
  }

  const hasNoRegionFields = (row: Record<string, unknown>) =>
    !('sourceRegion' in row) && !('sourceRegionStatus' in row);

  beforeEach(() => {
    vi.setSystemTime(new Date('2026-11-29T18:00:00Z'));
  });

  it('attributes real flare records through the real service and retry funnel', async () => {
    installAttribution(json([...SWPC_EDITED_XRA_EVENTS, ...SWPC_EDITED_OTHER_EVENTS]));

    const result = await runToolContract(getSolarActivity, INPUT);
    const { recentFlares, notice } = answerOf(result);

    expect(recentFlares.map((f) => [f.beginTime, f.sourceRegionStatus, f.sourceRegion])).toEqual([
      ['2026-11-27T10:48:00Z', 'unassigned', null],
      ['2026-11-27T16:19:00Z', 'assigned', 4583],
      ['2026-11-27T16:28:00Z', 'assigned', 4583],
      ['2026-11-27T18:06:00Z', 'assigned', 4584],
      ['2026-11-27T18:41:00Z', 'assigned', 4584],
      ['2026-11-29T02:52:00Z', 'unassigned', null],
      ['2026-11-29T05:49:00Z', 'not_yet_edited', null],
    ]);
    expect(notice).toBeUndefined();
    expect(textOf(result)).toContain(
      'began 2026-11-27T18:41:00Z as B5.9 | decayed 2026-11-27T18:53:00Z to C2.1 | GOES-18 | Region: AR4584',
    );
    expect(attemptsFor(EDITED_PATH)).toBe(1);
  });

  it('never requests the edited-events feed with include_source_region off', async () => {
    installAttribution(json(SWPC_EDITED_XRA_EVENTS));

    const result = await runToolContract(getSolarActivity, { flare_hours: 168 });

    expect(answerOf(result).recentFlares.every(hasNoRegionFields)).toBe(true);
    expect(attemptsFor(EDITED_PATH)).toBe(0);
    expect(attemptsFor(FLARES_PATH)).toBe(1);
  });

  it('settles a hung edited-events feed inside one ladder budget with the flares and a notice', async () => {
    const signals: AbortSignal[] = [];
    installAttribution((init) => {
      if (init?.signal) signals.push(init.signal);
      return noAnswer()(init);
    });

    const { elapsedMs, result } = await timedCall();
    const { recentFlares, notice } = answerOf(result);

    expect(elapsedMs).toBeLessThan(CLIENT_TIMEOUT_MS);
    expect(elapsedMs).toBeLessThanOrEqual(LADDER_BUDGET_MS + 50);
    expect(recentFlares).toHaveLength(7);
    expect(recentFlares.every(hasNoRegionFields)).toBe(true);
    expect(notice).toContain('Source-region attribution is unavailable');
    expect(notice).toContain('Retry in 30–60 seconds');
    expect(allTextOf(result)).toContain('Source-region attribution is unavailable');
    expect(allTextOf(result)).not.toContain('Region:');
    expect(attemptsFor(EDITED_PATH)).toBe(3);
    expect(signals).toHaveLength(3);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it('runs the lookup beside the six feeds, so a slow feed and a hung lookup cost one budget', async () => {
    // Awaited after the other feeds, the lookup's 45 s ladder would start at 14 s and
    // settle near 59 s; run in the same Promise.all, the call settles with the ladder.
    installAttribution(noAnswer(), { [XRAY_PATH]: slowJson(14_000, []) });

    const { elapsedMs, result } = await timedCall();

    expect(answerOf(result).notice).toContain('Source-region attribution is unavailable');
    expect(elapsedMs).toBeGreaterThanOrEqual(LADDER_BUDGET_MS - 50);
    expect(elapsedMs).toBeLessThanOrEqual(LADDER_BUDGET_MS + 50);
    expect(attemptsFor(XRAY_PATH)).toBe(1);
  });

  it.each([
    {
      failure: 'a 404',
      serve: httpStatus(404, 'Not Found'),
      attempts: 1,
      guidance: 'Retrying will not help',
    },
    {
      failure: 'a 503',
      serve: httpStatus(503, 'Service Unavailable'),
      attempts: 4,
      guidance: 'Retry in 30–60 seconds',
    },
    {
      failure: 'a body that is not an array',
      serve: json({ events: [] }),
      attempts: 1,
      guidance: 'Retrying will not help',
    },
  ])(
    'answers with the flares and a notice when the edited-events feed returns $failure',
    async ({ serve, attempts, guidance }) => {
      installAttribution(serve);

      const { result } = await timedCall();
      const { recentFlares, notice } = answerOf(result);

      expect(recentFlares).toHaveLength(7);
      expect(recentFlares.every(hasNoRegionFields)).toBe(true);
      expect(notice).toContain('Source-region attribution is unavailable');
      expect(notice).toContain(guidance);
      expect(allTextOf(result)).toContain(guidance);
      expect(attemptsFor(EDITED_PATH)).toBe(attempts);
    },
  );

  it('fails as cancelled, never as a degraded answer, when the caller aborts during a hung lookup', async () => {
    installAttribution(noAnswer());
    const controller = new AbortController();
    const ctx = createMockContext({ signal: controller.signal, errors: getSolarActivity.errors });
    const settled = Promise.resolve(
      getSolarActivity.handler(getSolarActivity.input.parse(INPUT), ctx),
    ).then(
      () => 'resolved',
      (error: unknown) => error,
    );

    // Every required feed has answered; only the lookup's first attempt is still waiting.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(attemptsFor(FLARES_PATH)).toBe(1);
    expect(attemptsFor(EDITED_PATH)).toBe(1);
    controller.abort();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await settled).not.toBe('resolved');
    expect(attemptsFor(EDITED_PATH)).toBe(1);
  });

  it('reaches the wire as RequestCancelled when the caller aborts during a hung lookup', async () => {
    installAttribution(noAnswer());
    const controller = new AbortController();
    const pending = runToolContract(getSolarActivity, INPUT, {
      context: { signal: controller.signal },
    });

    await vi.advanceTimersByTimeAsync(5_000);
    controller.abort();
    await vi.advanceTimersByTimeAsync(1_000);
    const error = errorOf(await pending);

    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(error.data?.reason).toBeUndefined();
  });
});

describe('Kp feeds wire contract: request counts, maxRetries: 0 best-effort degradation, and 27-day outlook (#66, #67, #69)', () => {
  const SINGLE_ATTEMPT_TIMEOUT_MS = 15_000;

  beforeEach(() => {
    vi.setSystemTime(new Date('2026-09-17T12:00:00Z'));
  });

  it('matches exact upstream request counts across default, opt-in outlook, and extended window combinations', async () => {
    installFetch('__none__', httpStatus(500));
    await runToolContract(getKpIndex, {});
    expect(fetchCalls).toHaveLength(3);
    expect(attemptsFor(KP_OUTLOOK_PATH)).toBe(0);
    expect(attemptsFor(KP_DAILY_PATH)).toBe(0);

    installFetch('__none__', httpStatus(500));
    await runToolContract(getKpIndex, { window_days: 7 });
    expect(fetchCalls).toHaveLength(3);
    expect(attemptsFor(KP_DAILY_PATH)).toBe(0);

    installFetch('__none__', httpStatus(500));
    await runToolContract(getKpIndex, { include_outlook: true });
    expect(fetchCalls).toHaveLength(4);
    expect(attemptsFor(KP_OUTLOOK_PATH)).toBe(1);
    expect(attemptsFor(KP_DAILY_PATH)).toBe(0);

    installFetch('__none__', httpStatus(500));
    await runToolContract(getKpIndex, { window_days: 30 });
    expect(fetchCalls).toHaveLength(4);
    expect(attemptsFor(KP_OUTLOOK_PATH)).toBe(0);
    expect(attemptsFor(KP_DAILY_PATH)).toBe(1);

    installFetch('__none__', httpStatus(500));
    await runToolContract(getKpIndex, { window_days: 30, include_outlook: true });
    expect(fetchCalls).toHaveLength(5);
    expect(attemptsFor(KP_OUTLOOK_PATH)).toBe(1);
    expect(attemptsFor(KP_DAILY_PATH)).toBe(1);

    installFetch('__none__', httpStatus(500));
    await runToolContract(getConditions, {});
    expect(fetchCalls).toHaveLength(3);
    expect(attemptsFor(KP_ESTIMATED_1M_PATH)).toBe(1);
    expect(attemptsFor(DISCUSSION_PATH)).toBe(0);
  });

  it.each([
    { tool: getKpIndex, name: 'get_kp_index' },
    { tool: getConditions, name: 'get_conditions' },
  ])(
    '$name degrades 1-minute Kp in 1 attempt on 503, 404, shape break, and 15 s hang (#66)',
    async ({ tool }) => {
      // 503 -> 1 attempt (maxRetries: 0), retryable notice
      installFetch(KP_ESTIMATED_1M_PATH, httpStatus(503, 'Service Unavailable'));
      const res503 = await runToolContract(tool, {});
      expect(res503.isError).toBeFalsy();
      expect((res503.structuredContent as { estimatedKp?: unknown }).estimatedKp).toBeNull();
      expect((res503.structuredContent as { notice?: string }).notice).toContain(
        'Retry in 30–60 seconds',
      );
      expect(allTextOf(res503)).toContain('Retry in 30–60 seconds');
      expect(attemptsFor(KP_ESTIMATED_1M_PATH)).toBe(1);

      // 404 -> 1 attempt, non-retryable notice
      installFetch(KP_ESTIMATED_1M_PATH, httpStatus(404, 'Not Found'));
      const res404 = await runToolContract(tool, {});
      expect(res404.isError).toBeFalsy();
      expect((res404.structuredContent as { notice?: string }).notice).toContain(
        'Retrying will not help',
      );
      expect(attemptsFor(KP_ESTIMATED_1M_PATH)).toBe(1);

      // Non-array shape break -> 1 attempt, feed_moved notice
      installFetch(KP_ESTIMATED_1M_PATH, body200('{"wrong":true}'));
      const resShape = await runToolContract(tool, {});
      expect(resShape.isError).toBeFalsy();
      expect((resShape.structuredContent as { notice?: string }).notice).toContain(
        'Retrying will not help',
      );
      expect(attemptsFor(KP_ESTIMATED_1M_PATH)).toBe(1);

      // Hung request -> settles at FETCH_TIMEOUT_MS (15 s), 1 attempt, signal aborted
      const signals: AbortSignal[] = [];
      installFetch(KP_ESTIMATED_1M_PATH, (init) => {
        if (init?.signal) signals.push(init.signal);
        return noAnswer()(init);
      });
      const startedAt = Date.now();
      let settledAt = Number.NaN;
      const pending = runToolContract(tool, {}).then((r) => {
        settledAt = Date.now();
        return r;
      });
      await vi.advanceTimersByTimeAsync(60_000);
      const resHang = await pending;
      expect(resHang.isError).toBeFalsy();
      expect(settledAt - startedAt).toBeLessThanOrEqual(SINGLE_ATTEMPT_TIMEOUT_MS + 50);
      expect(attemptsFor(KP_ESTIMATED_1M_PATH)).toBe(1);
      expect(signals).toHaveLength(1);
      expect(signals[0]!.aborted).toBe(true);
    },
  );

  it('reaches the wire as RequestCancelled when caller aborts during a hung 1-min Kp request (#66)', async () => {
    installFetch(KP_ESTIMATED_1M_PATH, noAnswer());
    const controller = new AbortController();
    const pending = runToolContract(getConditions, {}, { context: { signal: controller.signal } });

    await vi.advanceTimersByTimeAsync(5_000);
    controller.abort();
    await vi.advanceTimersByTimeAsync(1_000);
    const error = errorOf(await pending);

    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(error.data?.reason).toBeUndefined();
  });

  it('applies full retry contract and 1-attempt shape break to opt-in 27-day outlook (#67)', async () => {
    const res503 = await callWithFailure(
      getKpIndex,
      { include_outlook: true },
      KP_OUTLOOK_PATH,
      httpStatus(503, 'Service Unavailable'),
    );
    expect(errorOf(res503).data?.reason).toBe('feed_unavailable');
    expect(attemptsFor(KP_OUTLOOK_PATH)).toBe(4);

    const res404 = await callWithFailure(
      getKpIndex,
      { include_outlook: true },
      KP_OUTLOOK_PATH,
      httpStatus(404, 'Not Found'),
    );
    expect(errorOf(res404).data?.reason).toBe('feed_moved');
    expect(attemptsFor(KP_OUTLOOK_PATH)).toBe(1);

    const resShape = await callWithFailure(
      getKpIndex,
      { include_outlook: true },
      KP_OUTLOOK_PATH,
      body200(':Product: 27DO\n:Issued: 2026 Dec 07 0344 UTC\n# no rows\n', {
        'content-type': 'text/plain',
      }),
    );
    expect(errorOf(resShape).data?.reason).toBe('feed_moved');
    expect(errorOf(resShape).data?.retryable).toBe(false);
    expect(attemptsFor(KP_OUTLOOK_PATH)).toBe(1);
  });

  it('degrades daily indices in 1 attempt on 503, 404, 0-row body, and hang, and composes notices with #66 (#69)', async () => {
    // The one measured midnight bin splits the missing range. The latest completed bin gets a grace period.
    const gaps =
      '2026-08-18T12:00:00Z to 2026-09-16T21:00:00Z, 2026-09-17T03:00:00Z to 2026-09-17T06:00:00Z';
    // 503 -> 1 attempt, keeps JSON bins + missing-range retryable notice
    installFetch(KP_DAILY_PATH, httpStatus(503, 'Service Unavailable'));
    const res503 = await runToolContract(getKpIndex, { window_days: 30 });
    expect(res503.isError).toBeFalsy();
    expect((res503.structuredContent as { observed: unknown[] }).observed).toHaveLength(1);
    expect((res503.structuredContent as { notice?: string }).notice).toContain(gaps);
    expect(allTextOf(res503)).toContain(gaps);
    expect((res503.structuredContent as { notice?: string }).notice).toContain(
      'Retry in 30–60 seconds',
    );
    expect(attemptsFor(KP_DAILY_PATH)).toBe(1);

    // 0-row shape break -> 1 attempt, non-retryable notice
    installFetch(KP_DAILY_PATH, body200(':Product: DGD\n# empty\n'));
    const resShape = await runToolContract(getKpIndex, { window_days: 30 });
    expect(resShape.isError).toBeFalsy();
    expect((resShape.structuredContent as { notice?: string }).notice).toContain(
      'Retrying will not help',
    );
    expect(attemptsFor(KP_DAILY_PATH)).toBe(1);

    // Both 1-min (503) and daily (404) failing together compose into ONE notice on both surfaces
    installFetch(KP_DAILY_PATH, httpStatus(404, 'Not Found'));
    const routed = globalThis.fetch;
    globalThis.fetch = ((input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      if (swpcPath(String(input)) === KP_ESTIMATED_1M_PATH) {
        fetchCalls.push(String(input));
        return httpStatus(503, 'Service Unavailable')(init);
      }
      return routed(input, init);
    }) as typeof globalThis.fetch;

    const resBoth = await runToolContract(getKpIndex, { window_days: 30 });
    expect(resBoth.isError).toBeFalsy();
    const combinedNotice = (resBoth.structuredContent as { notice?: string }).notice ?? '';
    expect(combinedNotice).toContain('Provisional 1-minute estimated Kp is unavailable');
    expect(combinedNotice).toContain('Extended Kp history is unavailable');
    expect(combinedNotice).toContain('Retrying will not help');
    expect(combinedNotice).toContain(gaps);
    expect(allTextOf(resBoth)).toContain(gaps);
    expect(allTextOf(resBoth)).toContain('Provisional 1-minute estimated Kp is unavailable');
    expect(allTextOf(resBoth)).toContain('Extended Kp history');
    expect(attemptsFor(KP_ESTIMATED_1M_PATH)).toBe(1);
    expect(attemptsFor(KP_DAILY_PATH)).toBe(1);

    // Hung request -> settles at FETCH_TIMEOUT_MS (15 s), 1 attempt, signal aborted
    const signals: AbortSignal[] = [];
    installFetch(KP_DAILY_PATH, (init) => {
      if (init?.signal) signals.push(init.signal);
      return noAnswer()(init);
    });
    const startedAt = Date.now();
    let settledAt = Number.NaN;
    const pendingHang = runToolContract(getKpIndex, { window_days: 30 }).then((r) => {
      settledAt = Date.now();
      return r;
    });
    await vi.advanceTimersByTimeAsync(60_000);
    const resHang = await pendingHang;
    expect(resHang.isError).toBeFalsy();
    expect((resHang.structuredContent as { observed: unknown[] }).observed).toHaveLength(1);
    expect((resHang.structuredContent as { notice?: string }).notice).toContain(
      'Retry in 30–60 seconds',
    );
    expect(settledAt - startedAt).toBeLessThanOrEqual(SINGLE_ATTEMPT_TIMEOUT_MS + 50);
    expect(attemptsFor(KP_DAILY_PATH)).toBe(1);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(true);

    // Caller abort during hung daily indices -> RequestCancelled
    installFetch(KP_DAILY_PATH, noAnswer());
    const controller = new AbortController();
    const pending = runToolContract(
      getKpIndex,
      { window_days: 30 },
      { context: { signal: controller.signal } },
    );
    await vi.advanceTimersByTimeAsync(5_000);
    controller.abort();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(errorOf(await pending).code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});
