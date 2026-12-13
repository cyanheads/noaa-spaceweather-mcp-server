/**
 * @fileoverview NOAA Space Weather Prediction Center (SWPC) feed client.
 * Wraps keyless public JSON feeds from services.swpc.noaa.gov, normalizes the
 * diverse feed shapes (array-of-objects, keyed objects) into clean typed domain
 * records, and exposes per-feed methods used by all tools.
 * @module services/space-weather/space-weather-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode, McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { fetchWithTimeout, type RequestContext, withRetry } from '@cyanheads/mcp-ts-core/utils';
import type {
  AuroraForecastData,
  ElectronFeedSpan,
  ElectronFlux,
  F107Observation,
  FeedFailureReason,
  FlareRegionAttribution,
  ForecastDiscussion,
  KpDailyIndicesResult,
  KpEstimated1mResult,
  KpForecast,
  KpObservation,
  KpOutlook,
  KpOutlookDay,
  NoaaScalesData,
  NoaaScalesPeriod,
  ProtonFlux,
  SolarProbabilities,
  SolarRegion,
  SolarWindMag,
  SolarWindPlasma,
  SpaceWeatherAlert,
  XrayFlare,
  XrayFlux,
} from './types.js';

// ── Constants ──────────────────────────────────────────────────────────────

const BASE_URL = 'https://services.swpc.noaa.gov';
const FETCH_TIMEOUT_MS = 15_000;

/**
 * One wall-clock budget for a feed's whole retry ladder — every attempt, backoff, and
 * honored `Retry-After`. Four {@link FETCH_TIMEOUT_MS} attempts plus backoff run ~67 s
 * against an upstream that accepts the connection and never answers, past a client's
 * 60 s request timeout, so the caller saw a transport timeout instead of the classified
 * `feed_unavailable`. 45 s leaves 15 s for the error to cross the transport, and still
 * fits three hung attempts or the full four-attempt ladder of a fast failure (~7 s).
 * Feeds a tool composes run their ladders in parallel, so the budget bounds the call.
 */
const RETRY_DEADLINE_MS = 45_000;

/**
 * Build the SWPC User-Agent from the running server version so it tracks
 * package.json instead of a hardcoded release that silently drifts on each bump.
 * Product token and contact URL are fixed; only the version is dynamic.
 */
function buildUserAgent(version: string): string {
  return `noaa-spaceweather-mcp-server/${version} (github.com/cyanheads/noaa-spaceweather-mcp-server)`;
}

/** Missing/fill value used in many SWPC feeds for sensor failures. */
const FILL_VALUE = -9999;

// ── NOAA scale helpers ──────────────────────────────────────────────────────

/**
 * Maps a Kp value (0–9) to its NOAA G-scale level (0–5). Shared with the
 * get-kp-index tool.
 *
 * SWPC publishes Kp in thirds and starts each G level at that level's "minus"
 * value, so G1 begins at 5− (4.67) rather than 5. Rounding to thirds
 * (`Math.round(kp * 3)`) maps every spelling of a third — 4.67, 4.66 — onto one
 * integer, which makes the bands exact integer comparisons instead of float
 * compares needing a tuned epsilon per band. The top boundary follows the NOAA
 * scales page, which gives G4 as "Kp = 8, including a 9-" and G5 as "Kp = 9": 8.67
 * is G4 and only 9.00 is G5.
 */
export function kpToGScale(kp: number): number {
  const thirds = Math.round(kp * 3);
  if (thirds >= 27) return 5; // 9.00
  if (thirds >= 23) return 4; // 7.67
  if (thirds >= 20) return 3; // 6.67
  if (thirds >= 17) return 2; // 5.67
  if (thirds >= 14) return 1; // 4.67
  return 0;
}

/** One geomagnetic-latitude band of the aurora reachability table. */
export interface AuroraBand {
  /** Equatorward edge of the band, in degrees of geomagnetic latitude. */
  geomagneticLatitude: number;
  /** NOAA G level that reaches this band; 0 means inside the quiet-time oval. */
  gScale: number;
  /** Kp floor at which that G level begins; 0 inside the oval. */
  minKp: number;
}

/**
 * Typical aurora reach by geomagnetic latitude, keyed on NOAA G level, ordered
 * poleward-first. The single table for the whole server: aurora-latitude guidance
 * on the Kp tools and the Kp threshold the aurora tool reports for a location both
 * read it, so the two can no longer state different thresholds for one place.
 *
 * Latitudes for G2–G5 are the NOAA scales page figures, which give where each
 * level's aurora is typically seen, not hard limits. The 60° G1 row is this
 * server's interpolation between that page's G2 row and the oval edge — the page
 * states no G1 latitude. The 65° row is not a storm level at all: it is the
 * quiet-time equatorward edge of the auroral oval, where aurora needs no elevated
 * Kp. Below the 40° G5 row the table assigns no level: that lies beyond the typical
 * G5 band, though an exceptional storm has carried aurora well past it (Puerto Rico,
 * 27° magnetic latitude, May 2024).
 *
 * Each Kp floor is its level's "minus" third — the value at which SWPC starts the
 * level, per {@link kpToGScale} — except G5, which begins at a whole Kp 9.
 */
export const AURORA_BANDS: readonly AuroraBand[] = [
  { geomagneticLatitude: 65, gScale: 0, minKp: 0 },
  { geomagneticLatitude: 60, gScale: 1, minKp: 4.67 },
  { geomagneticLatitude: 55, gScale: 2, minKp: 5.67 },
  { geomagneticLatitude: 50, gScale: 3, minKp: 6.67 },
  { geomagneticLatitude: 45, gScale: 4, minKp: 7.67 },
  { geomagneticLatitude: 40, gScale: 5, minKp: 9.0 },
];

/**
 * Resolve the aurora band a geomagnetic latitude sits in, north or south. Returns
 * null equatorward of the 40° G5 edge, beyond the typical G5 band.
 */
export function auroraBandForGeomagneticLatitude(geomagneticLatitude: number): AuroraBand | null {
  const abs = Math.abs(geomagneticLatitude);
  return AURORA_BANDS.find((band) => abs >= band.geomagneticLatitude) ?? null;
}

/** Returns aurora visibility latitude guidance for a G-scale level. */
function gScaleToAuroraLatitude(gScale: number): string {
  // G0 is "no storm", not the 65° oval row that also carries gScale 0.
  const band = gScale > 0 ? AURORA_BANDS.find((b) => b.gScale === gScale) : undefined;
  return band
    ? `Aurora possible to ~${band.geomagneticLatitude}° geomagnetic latitude`
    : 'No significant aurora expected at mid-latitudes';
}

// ── Shared fetch helper ─────────────────────────────────────────────────────

/**
 * Matches a JSON string literal, or a bare non-finite numeric token outside one.
 * The string alternative comes first so a quoted value or a key name is consumed
 * whole and never rewritten — including one whose text contains "NaN".
 */
const NON_FINITE_TOKEN_RE = /"(?:[^"\\]|\\.)*"|-?\bInfinity\b|\bNaN\b/g;

/**
 * Replace bare `NaN` / `Infinity` / `-Infinity` tokens in numeric value positions
 * with JSON `null`, leaving every quoted string byte-identical. SWPC emits these
 * non-standard tokens for a failed sensor reading, which is what `null` already
 * means to {@link parseNum}.
 */
function nullOutNonFiniteTokens(text: string): string {
  return text.replace(NON_FINITE_TOKEN_RE, (match) => (match.startsWith('"') ? match : 'null'));
}

/** Parse JSON, returning null instead of throwing so a caller can try a repair. */
function tryParseJson<T>(text: string): { value: T } | null {
  try {
    return { value: JSON.parse(text) as T };
  } catch {
    return null;
  }
}

/**
 * Wire-shaped feed failure: `reason` lets the framework fill the recovery hint from the
 * calling tool's contract, `path` names the feed on every class (an HTTP-origin error
 * carries a status but no path of its own), and `data` from the underlying rejection is
 * preserved so `status`, `statusText`, `retryAfter`, `retryAttempts`, and `available`
 * survive. Its `recovery` is the exception: the framework's own hints (a redirect loop's,
 * an `invalid_url`'s) tell the caller to change a request URL these tools never take, and
 * a hint on the error outranks the contract's, so it would replace the one the caller can
 * act on.
 *
 * Both reasons map to `ServiceUnavailable`: the failure is upstream, and no 3xx or 4xx
 * from these keyless feeds can be caused by caller input. `feed_moved` also carries
 * `retryable: false`, so a caller — or any outer retry — can see that re-attempting a
 * path SWPC no longer serves cannot succeed.
 */
function feedFailure(
  reason: FeedFailureReason,
  message: string,
  path: string,
  data?: Record<string, unknown>,
  cause?: unknown,
): McpError {
  const { recovery: _upstreamRecovery, ...upstream } = data ?? {};
  return new McpError(
    JsonRpcErrorCode.ServiceUnavailable,
    message,
    {
      ...upstream,
      ...(reason === 'feed_moved' ? { retryable: false } : {}),
      path,
      reason,
    },
    cause !== undefined ? { cause } : undefined,
  );
}

/**
 * The codes the framework's retry predicate treats as transient — the ones `withRetry`
 * re-attempts unless the rejection carries `data.retryable: false`. A rejection carrying
 * any other code, or that flag, failed on its first attempt, and re-sending the request
 * gets the same answer.
 */
const RETRIED_CODES: ReadonlySet<JsonRpcErrorCode> = new Set([
  JsonRpcErrorCode.ServiceUnavailable,
  JsonRpcErrorCode.Timeout,
  JsonRpcErrorCode.RateLimited,
]);

/**
 * Which reason an upstream rejection belongs to, or null when it is not a feed failure
 * at all and must pass through untouched.
 *
 * An `McpError` the framework does not retry — a code outside the transient set, or
 * `data.retryable: false` — failed on its first attempt and will fail the same way on
 * the next, so it is `feed_moved`. That covers a 4xx the framework treats as permanent
 * — the feed path itself no longer resolves, and these tools take no upstream
 * identifier, so nothing a caller sent can produce one (#21 was SWPC deleting a feed
 * outright) — a redirect the client cannot follow: a 300 or 304, or a redirect status
 * with no `Location` (each `InvalidRequest`), and a `Location` onto a non-HTTP target or
 * a chain past `fetchWithTimeout`'s hop limit (each `ValidationError`) — and a 501,
 * which keeps `ServiceUnavailable` but is the one status the framework flags
 * `retryable: false`, since the upstream declares the method absent. Keying on the
 * retry verdict rather than a status range is what keeps `feed_moved` synonymous with
 * "failed on the first attempt": a 408 or 425 is a 4xx the framework classifies as
 * `Timeout` and retries, so it belongs with the transient set. Everything else — any
 * other 5xx, 429, network error, client deadline, the
 * ladder's {@link RETRY_DEADLINE_MS} expiring (a `Timeout` carrying
 * `retry_deadline_exceeded` and no status), unparseable or HTML body, and a throw that
 * is no `McpError`, which the framework also retries — clears on its own and stays
 * retryable.
 */
function feedFailureReason(error: unknown): FeedFailureReason | null {
  if (!(error instanceof McpError)) return 'feed_unavailable';
  if (error.code === JsonRpcErrorCode.RequestCancelled) return null;
  return RETRIED_CODES.has(error.code) && error.data?.retryable !== false
    ? 'feed_unavailable'
    : 'feed_moved';
}

/** Matches a body whose first markup is an HTML document rather than feed content. */
const HTML_BODY_RE = /^\s*<(!DOCTYPE\s+html|html[\s>])/i;

/** Per-call retry override for best-effort side feeds (omitted = full ladder). */
interface FeedFetchOptions {
  /** Override `withRetry`'s retry count (`0` = 1 attempt, no retries). */
  maxRetries?: number;
}

/**
 * The single funnel every feed call passes through — JSON or plain text — so it is also
 * the one place a rejection is classified against the tools' declared error contract.
 * A second fetch path with its own retry and error handling would lose `data.reason`,
 * `data.path`, and the contract recovery hint.
 *
 * Classification sits **outside** the `withRetry` boundary on purpose. Both reasons
 * surface as `ServiceUnavailable`, which is in the framework's transient set — rewriting
 * the code inside the retry closure would turn a permanent 404 into four attempts and
 * seven seconds spent on a feed SWPC no longer serves. Out here the retry decision has
 * already been made from the upstream code, so attempt counts are untouched.
 *
 * The ladder runs under {@link RETRY_DEADLINE_MS}. `run` receives the attempt's signal —
 * the deadline composed with `ctx.signal` — and must thread it into the request, or an
 * expiry landing mid-attempt waits out that request's own timeout first. A caller abort
 * still outranks the deadline and passes through unclassified.
 */
function withFeedClassification<T>(
  path: string,
  ctx: Context,
  run: (reqCtx: RequestContext, signal: AbortSignal) => Promise<T>,
  options?: FeedFetchOptions,
): Promise<T> {
  // Cast ctx to RequestContext for framework utils — Context is structurally
  // compatible but lacks the index signature the type expects.
  const reqCtx = ctx as unknown as RequestContext;
  return withRetry((attempt) => run(reqCtx, attempt.signal), {
    operation: `fetchFeed:${path}`,
    context: reqCtx,
    baseDelayMs: 1000,
    deadlineMs: RETRY_DEADLINE_MS,
    signal: ctx.signal,
    ...(options?.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
  }).catch((error: unknown) => {
    // The caller withdrew the request; nothing about the feed failed.
    if (ctx.signal.aborted) throw error;
    const reason = feedFailureReason(error);
    if (reason === null) throw error;
    throw feedFailure(
      reason,
      error instanceof Error ? error.message : `SWPC feed request failed for ${path}.`,
      path,
      error instanceof McpError ? error.data : undefined,
      error,
    );
  });
}

/**
 * One request for `path`, returning the body as text. `signal` is the retry attempt's —
 * the ladder's deadline composed with the caller's abort — so either one cancels the
 * request in flight, body read included.
 */
async function requestBody(
  path: string,
  reqCtx: RequestContext,
  signal: AbortSignal,
  userAgent: string,
): Promise<string> {
  const response = await fetchWithTimeout(`${BASE_URL}${path}`, FETCH_TIMEOUT_MS, reqCtx, {
    signal,
    headers: { 'User-Agent': userAgent },
  });
  return response.text();
}

/** Fetch and parse a JSON feed, through the shared retry-plus-classify funnel. */
function fetchFeed<T>(
  path: string,
  ctx: Context,
  userAgent: string,
  options?: FeedFetchOptions,
): Promise<T> {
  return withFeedClassification(
    path,
    ctx,
    async (reqCtx, signal) => {
      const text = await requestBody(path, reqCtx, signal, userAgent);
      if (HTML_BODY_RE.test(text)) {
        throw serviceUnavailable(
          `SWPC feed returned HTML instead of JSON — likely rate-limited or unavailable.`,
          { path },
        );
      }
      try {
        return JSON.parse(text) as T;
      } catch (err) {
        // A bare NaN/Infinity token is a lexical error: the parse aborts before any
        // value exists, so a reviver can never reach it. Repair only a body that has
        // already failed — the happy path never pays for the scan, and these bodies
        // reach 4.5 MB.
        const repaired = nullOutNonFiniteTokens(text);
        if (repaired !== text) {
          const parsed = tryParseJson<T>(repaired);
          if (parsed) return parsed.value;
        }
        throw serviceUnavailable(
          `Failed to parse SWPC feed JSON from ${path}.`,
          { path },
          { cause: err },
        );
      }
    },
    options,
  );
}

/**
 * Fetch a plain-text SWPC product, through the same funnel as {@link fetchFeed}. The
 * HTML guard applies unchanged: an HTML body from these paths is the rate-limited or
 * unavailable page, not a product, and it clears on its own.
 *
 * Whether the body is the *shape* the product is documented to have is checked by the
 * caller, after this resolves — the same placement as the scales feed's missing-`"0"`
 * check, and for the same reason: a `feed_moved` raised in here would be a
 * `ServiceUnavailable` inside the retry closure and cost four attempts on a break no
 * retry can fix.
 */
function fetchText(
  path: string,
  ctx: Context,
  userAgent: string,
  options?: FeedFetchOptions,
): Promise<string> {
  return withFeedClassification(
    path,
    ctx,
    async (reqCtx, signal) => {
      const text = await requestBody(path, reqCtx, signal, userAgent);
      if (HTML_BODY_RE.test(text)) {
        throw serviceUnavailable(
          `SWPC product returned HTML instead of text — likely rate-limited or unavailable.`,
          { path },
        );
      }
      return text;
    },
    options,
  );
}

/**
 * Run a best-effort side-feed fetch: rethrow caller cancellation untouched, and convert
 * every other failure into a logged `{ status: 'unavailable', reason }` result so the
 * caller keeps its primary answer.
 */
async function fetchBestEffort<T>(
  path: string,
  ctx: Context,
  warningMessage: string,
  run: () => Promise<T>,
): Promise<
  | { ok: true; value: T }
  | { ok: false; result: { status: 'unavailable'; reason: FeedFailureReason } }
> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    // The caller withdrew the request: a cancellation, never a degraded answer.
    if (ctx.signal.aborted) throw error;
    const reason: FeedFailureReason =
      error instanceof McpError && error.data?.reason === 'feed_moved'
        ? 'feed_moved'
        : 'feed_unavailable';
    ctx.log.warning(warningMessage, {
      path,
      reason,
      error: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, result: { status: 'unavailable', reason } };
  }
}

// ── Normalization helpers ───────────────────────────────────────────────────

/** Normalize CRLF and lone CR line endings to LF. */
function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** Parse an optional measurement or probability, preserving missing values as null. */
function parseNum(s: string | number | null | undefined): number | null {
  if (s == null) return null;
  const n = typeof s === 'string' ? parseFloat(s) : s;
  if (!Number.isFinite(n) || n === FILL_VALUE) return null;
  return n;
}

/** A complete decimal value, including the signed and scientific spellings accepted by parseFloat. */
const DECIMAL_SCALE_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * A NOAA scale level: a whole number 0–5, as a JSON number or a complete decimal
 * string. Null for any other `Scale` value, null and absent included.
 */
function scaleLevel(value: unknown): number | null {
  const level =
    typeof value === 'string' && DECIMAL_SCALE_RE.test(value.trim()) ? Number(value) : value;
  return typeof level === 'number' && Number.isInteger(level) && level >= 0 && level <= 5
    ? level
    : null;
}

/**
 * Normalize a SWPC time tag string to explicit ISO 8601 UTC (always ends in 'Z').
 * SWPC emits two Z-less shapes: solar-wind and alert bodies use space-separated
 * "YYYY-MM-DD HH:MM:SS.mmm", while the Kp feeds use T-separated
 * "YYYY-MM-DDTHH:MM:SS". Neither carries a UTC designator, so `new Date(tag)`
 * interprets them as local time and corrupts all time-based filtering.
 * Short-circuits only when the value already ends in 'Z' (or isn't a string);
 * otherwise swaps the date/time space for 'T' (a no-op when already 'T'-separated)
 * and appends 'Z'.
 */
function normalizeSwpcTime(tag: string): string {
  if (typeof tag !== 'string' || tag.endsWith('Z')) return tag;
  return `${tag.replace(' ', 'T')}Z`;
}

/**
 * Comparator ordering records oldest-first on one explicit-UTC ISO 8601 field —
 * lexicographic compare is chronological once every tag ends in 'Z'.
 *
 * Every series this service emits is oldest-first regardless of the order upstream
 * serves it — the RTSW and F10.7 feeds both serve newest-first — so ordering is an
 * invariant of the domain types rather than an accident of the feed. Each series names
 * its own key: solar-wind records carry `timeTag`, a flare event carries no tag of its
 * own and keys on `beginTime` (the feed's `time_tag` equals `begin_time` on every
 * record), and an F10.7 report keys on `observedTime`.
 */
function byIsoAscending<K extends string>(
  key: K,
): (a: Record<K, string>, b: Record<K, string>) => number {
  return (a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);
}

/** Three-letter month abbreviations used in SWPC product datetime lines. */
const SWPC_MONTHS = new Map<string, string>([
  ['jan', '01'],
  ['feb', '02'],
  ['mar', '03'],
  ['apr', '04'],
  ['may', '05'],
  ['jun', '06'],
  ['jul', '07'],
  ['aug', '08'],
  ['sep', '09'],
  ['oct', '10'],
  ['nov', '11'],
  ['dec', '12'],
]);

/**
 * Parse a SWPC product datetime ("2026 Jun 14 0600 UTC") to ISO 8601 UTC
 * ("2026-06-14T06:00:00Z"). SWPC alert/warning bodies use this "YYYY Mon DD
 * HHMM UTC" shape, which `new Date()` cannot parse. Returns null when the input
 * doesn't match, so callers can fall back to the raw text.
 */
function parseSwpcDatetime(raw: string): string | null {
  const m = raw.trim().match(/^(\d{4})\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4})\s+UTC$/);
  if (!m) return null;
  const [, year, monthAbbr, dayRaw, hhmm] = m;
  if (!(year && monthAbbr && dayRaw && hhmm)) return null;
  const month = SWPC_MONTHS.get(monthAbbr.toLowerCase());
  if (!month) return null;
  const day = dayRaw.padStart(2, '0');
  return `${year}-${month}-${day}T${hhmm.slice(0, 2)}:${hhmm.slice(2, 4)}:00Z`;
}

/**
 * Validate a calendar date (rejecting impossible dates like Feb 30 or Apr 31) and
 * format it as `YYYY-MM-DD`, or null when invalid.
 */
function formatValidUtcDate(year: number, month: number, day: number): string | null {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() + 1 !== month || d.getUTCDate() !== day) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Parse a provisional 1-minute estimated Kp value in `[0, 9]`, treating `0` as a valid
 * quiet measurement and rejecting null, NaN, `-9999`, negatives, values `> 9`, and
 * non-numeric types.
 */
function parseValidEstimatedKp(value: unknown): number | null {
  if (value == null) return null;
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && DECIMAL_SCALE_RE.test(value.trim())
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(n) || n < 0 || n > 9) return null;
  return n === 0 ? 0 : n;
}

// ── Kp 1-minute / 27-day outlook / daily indices parsing ───────────────────

/** Shape check for `/json/planetary_k_index_1m.json`: array of objects carrying non-blank `time_tag`. */
const KpEstimated1mFeedSchema = z.array(z.looseObject({ time_tag: z.string().regex(/\S/) }));

/**
 * One data row of `/text/27-day-outlook.txt`: `YYYY Mon DD  F107  Ap  Kp`.
 * Anchored and linear — every `\s+` sits between disjoint character classes.
 */
const OUTLOOK_ROW_RE = /^(\d{4})\s+([A-Za-z]{3})\s+(\d{1,2})\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)$/;

/**
 * Parse SWPC's 27-day Space Weather Outlook Table (`/text/27-day-outlook.txt`).
 * Returns null when the body carries zero valid forecast rows, which the caller raises
 * as `feed_moved` outside `fetchText` so a shape break costs one attempt.
 */
function parseKpOutlook(raw: string): KpOutlook | null {
  const body = normalizeLineEndings(raw);
  const issuedRaw = body.match(ISSUED_LINE_RE)?.[1]?.trim();
  const days: KpOutlookDay[] = [];

  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(':')) continue;
    const m = trimmed.match(OUTLOOK_ROW_RE);
    if (!m) continue;
    const [, yearRaw, monthAbbr, dayRaw, f107Raw, apRaw, kpRaw] = m;
    if (!(yearRaw && monthAbbr && dayRaw && f107Raw && apRaw && kpRaw)) continue;
    const monthStr = SWPC_MONTHS.get(monthAbbr.toLowerCase());
    if (!monthStr) continue;
    const date = formatValidUtcDate(Number(yearRaw), Number(monthStr), Number(dayRaw));
    if (!date) continue;
    const f107Sfu = Number(f107Raw);
    const apIndex = Number(apRaw);
    const largestKp = Number(kpRaw);
    if (f107Sfu < 0 || apIndex < 0 || largestKp < 0 || largestKp > 9) continue;
    days.push({
      date,
      largestKp,
      gScale: kpToGScale(largestKp),
      apIndex,
      f107Sfu,
    });
  }

  if (days.length === 0) return null;

  return {
    issued: issuedRaw ? (parseSwpcDatetime(issuedRaw) ?? issuedRaw) : null,
    days,
  };
}

/** Date prefix + remainder of a `/text/daily-geomagnetic-indices.txt` row. Anchored, linear. */
const DAILY_INDICES_ROW_RE = /^(\d{4})\s+(\d{1,2})\s+(\d{1,2})\s+(.+)$/;

/** One numeric planetary K-index token in `daily-geomagnetic-indices.txt` (e.g. `0.67`, `-1.00`). */
const DAILY_KP_TOKEN_RE = /^-?\d+(?:\.\d+)?$/;

/**
 * Parse SWPC's 30-day Daily Geomagnetic Data product (`/text/daily-geomagnetic-indices.txt`)
 * into oldest-first 3-hour planetary Kp bins.
 *
 * Fredericksburg and College station columns (`%2d`) merge when `-1` appears (e.g.
 * `0 0 0 0 0-1-1-1`), reducing the total token count on a row, while the planetary K-index
 * column (`%6.2f`) always retains leading whitespace. Reading the date prefix and the last
 * 8 whitespace-separated tokens handles both intact and merged station columns cleanly.
 * Negative tokens (`-1.00`) map to `kp: null` (missing); rows with any token `> 9` or
 * non-numeric are skipped. Returns null when zero valid rows parse.
 */
function parseKpDailyIndices(raw: string): KpObservation[] | null {
  const body = normalizeLineEndings(raw);
  const observations: KpObservation[] = [];

  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(':')) continue;
    const m = trimmed.match(DAILY_INDICES_ROW_RE);
    if (!m) continue;
    const [, yearRaw, monthRaw, dayRaw, rest] = m;
    if (!(yearRaw && monthRaw && dayRaw && rest)) continue;
    const date = formatValidUtcDate(Number(yearRaw), Number(monthRaw), Number(dayRaw));
    if (!date) continue;

    const restTokens = rest.split(/\s+/);
    // At minimum planetary A + 8 planetary Kp values follow the date.
    if (restTokens.length < 9) continue;
    const kpTokens = restTokens.slice(-8);

    const parsedValues: (number | null)[] = [];
    for (const token of kpTokens) {
      if (!DAILY_KP_TOKEN_RE.test(token)) break;
      const n = Number(token);
      if (!Number.isFinite(n) || n > 9) break;
      parsedValues.push(n < 0 ? null : n === 0 ? 0 : n);
    }
    if (parsedValues.length !== 8) continue;

    for (let slot = 0; slot < 8; slot++) {
      const hour = String(slot * 3).padStart(2, '0');
      const bin = {
        timeTag: `${date}T${hour}:00:00Z`,
        aRunning: null,
        stationCount: null,
        source: 'daily-geomagnetic-indices' as const,
      };
      const kp = parsedValues[slot] ?? null;
      if (kp === null) {
        observations.push({ ...bin, kp: null, gScale: null, auroraLatitude: null });
      } else {
        const gScale = kpToGScale(kp);
        observations.push({ ...bin, kp, gScale, auroraLatitude: gScaleToAuroraLatitude(gScale) });
      }
    }
  }

  if (observations.length === 0) return null;
  return observations.sort(byIsoAscending('timeTag'));
}

// ── Forecast Discussion parsing ─────────────────────────────────────────────

/** Matches the ":Issued:" directive of a SWPC text product and captures its value. */
const ISSUED_LINE_RE = /^:Issued:\s*(.+)$/im;

/**
 * Opens a topic section. Every section of the discussion leads with this block, so it
 * is the anchor the section scan keys on — the heading itself is an unprefixed line
 * with nothing to distinguish it from body prose except its position above this.
 */
const SUMMARY_HEADER_RE = /^\.\s*24\s*hr\s+summary/i;

/** Opens the forecast block inside a topic section. */
const FORECAST_HEADER_RE = /^\.forecast/i;

/** Any block header — what ends the preceding block's text. */
const BLOCK_HEADER_RE = /^\./;

/**
 * True for a line that could be a topic heading: SWPC writes headings unprefixed,
 * while every other structural line carries a ":directive", "#comment", or ".header"
 * marker.
 */
function isTopicHeading(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed.length > 0 &&
    !trimmed.startsWith(':') &&
    !trimmed.startsWith('#') &&
    !trimmed.startsWith('.')
  );
}

/**
 * The text of one block, from its header to the next header or the section's end.
 * Interior blank lines survive — a summary can run several paragraphs, so splitting on
 * one would truncate it — and the padding at either end does not. Null when the block
 * is absent or carries no text.
 */
function blockText(lines: readonly string[], headerRe: RegExp): string | null {
  const start = lines.findIndex((line) => headerRe.test(line));
  if (start === -1) return null;
  const collected: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (BLOCK_HEADER_RE.test(line)) break;
    collected.push(line);
  }
  while (collected[0]?.trim() === '') collected.shift();
  while (collected.at(-1)?.trim() === '') collected.pop();
  return collected.length > 0 ? collected.join('\n') : null;
}

/**
 * Parse the SWPC Forecast Discussion product into its topic sections. Returns null
 * when the body carries no topic section at all, which the caller reports as a shape
 * break rather than passing off as a discussion with nothing in it: the sections are
 * the product, and an ":Issued:" line is no evidence of one — every SWPC text product
 * opens with that directive, so a body carrying it and no section is as likely to be a
 * different product served on this path as an empty discussion. An absent issue line
 * alongside real sections is the opposite case and parses, with `issued` null.
 *
 * Sections are located from their ".24 hr Summary..." headers: the last non-blank line
 * above one is the topic heading, and the section runs from there to the next topic
 * heading. Scanning for unprefixed lines directly would also match every line of body
 * prose.
 */
function parseForecastDiscussion(raw: string): ForecastDiscussion | null {
  const body = normalizeLineEndings(raw);
  const lines = body.split('\n');
  const issuedRaw = body.match(ISSUED_LINE_RE)?.[1]?.trim();

  const starts: { topic: string; topicIndex: number }[] = [];
  lines.forEach((line, index) => {
    if (!SUMMARY_HEADER_RE.test(line)) return;
    for (let above = index - 1; above >= 0; above--) {
      const candidate = lines[above] ?? '';
      if (candidate.trim().length === 0) continue;
      // The first non-blank line above decides: anything marked as a directive,
      // comment, or another block header means this block opens no new section.
      if (isTopicHeading(candidate)) starts.push({ topic: candidate.trim(), topicIndex: above });
      break;
    }
  });

  if (starts.length === 0) return null;

  return {
    // The ":Issued:" value is the same "YYYY Mon DD HHMM UTC" shape the alert bodies
    // use; fall back to its raw text when it does not match, as the alert parsing does.
    issued: issuedRaw === undefined ? null : (parseSwpcDatetime(issuedRaw) ?? issuedRaw),
    sections: starts.map(({ topic, topicIndex }, position) => {
      const end = starts[position + 1]?.topicIndex ?? lines.length;
      const sectionLines = lines.slice(topicIndex + 1, end);
      return {
        topic,
        summary: blockText(sectionLines, SUMMARY_HEADER_RE),
        forecast: blockText(sectionLines, FORECAST_HEADER_RE),
      };
    }),
  };
}

/** Parse a product code prefix to a product type. */
function parseProductType(id: string): SpaceWeatherAlert['productType'] {
  const upper = id.toUpperCase();
  if (upper.startsWith('WAR')) return 'Warning';
  if (upper.startsWith('WAT')) return 'Watch';
  if (upper.startsWith('ALT')) return 'Alert';
  if (upper.startsWith('SUM')) return 'Summary';
  return 'Other';
}

/**
 * Matches the NOAA scale stated in a product body, e.g. "NOAA Scale: G1 - Minor".
 * Deliberately neither case-sensitive nor line-anchored: SWPC emits both
 * "NOAA Scale:" and "Noaa Scale:", and sometimes glues correction prose straight
 * onto the label with no line break ("...valid until 12/2100 UTC.NOAA Scale: G1 -
 * Minor"), which a `^`-anchored pattern would silently miss.
 */
const NOAA_SCALE_RE = /noaa\s+scale:\s*([GRS]\d)/i;

/**
 * Matches the storm category in a Watch headline, e.g. "WATCH: Geomagnetic Storm
 * Category G2 Predicted". The A-index watch products carry this instead of a
 * "NOAA Scale:" line. The literal "Category" is required so this cannot match the
 * per-day "Jul 03:  G2 (Moderate)" outlook lines further down the same body.
 */
const CATEGORY_RE = /category\s+([GRS]\d)/i;

/**
 * Matches a cancellation headline. SWPC cancels a product by issuing a fresh record
 * under the same message code with a "CANCEL <type>:" headline, so this must be
 * evaluated per record — a single code cycles between in-force and cancelled within
 * minutes. "EXTENDED"/"CONTINUED" headlines mean the opposite (still in force) and
 * deliberately do not match; the line anchor keeps the "Cancel Serial Number:" field
 * carried by every cancellation from triggering it.
 */
const CANCEL_RE = /^CANCEL\s+(?:WARNING|WATCH|ALERT):/im;

/**
 * Matches the record's own serial number. Line-anchored on purpose: every cancellation,
 * extension, and continuation also carries a "<prefix> Serial Number:" field naming a
 * *different* record, and an unanchored pattern would read one of those as this
 * record's own serial.
 */
const SERIAL_RE = /^Serial\s+Number:\s*(\S+)/im;

/** Matches the serial a cancellation names as its target. */
const CANCEL_SERIAL_RE = /^Cancel\s+Serial\s+Number:\s*(\S+)/im;

/**
 * A record names the predecessor it replaces only through a headline and that headline's
 * own serial line: an Alert continuation, or a Warning extension. Either line under any
 * other headline, the other link's headline included, establishes nothing.
 */
const CONTINUED_ALERT_RE = /^CONTINUED[ \t]+ALERT:/im;
const CONTINUED_SERIAL_RE = /^Continuation[ \t]+of[ \t]+Serial[ \t]+Number:[ \t]*(\S+)/im;
const EXTENDED_WARNING_RE = /^EXTENDED[ \t]+WARNING:/im;
const EXTENDED_SERIAL_RE = /^Extension[ \t]+to[ \t]+Serial[ \t]+Number:[ \t]*(\S+)/im;

/** The serial of the predecessor a continuation or extension names; null for any other record. */
function parseContinuesSerial(message: string): string | null {
  if (CONTINUED_ALERT_RE.test(message)) return message.match(CONTINUED_SERIAL_RE)?.[1] ?? null;
  if (EXTENDED_WARNING_RE.test(message)) return message.match(EXTENDED_SERIAL_RE)?.[1] ?? null;
  return null;
}

/**
 * Matches the issue time a cancellation restates for its target. Only a cancellation
 * carries this line, so it never collides with the record's own "Issue Time:".
 */
const ORIGINAL_ISSUE_TIME_RE = /^Original\s+Issue\s+Time:\s*([^\r\n]+)/im;

/**
 * Matches the supersede claim every in-force Watch carries ("THIS SUPERSEDES ANY/ALL
 * PRIOR WATCHES IN EFFECT"). Line-anchored and keyed on the opening words so a body
 * mentioning the word in prose cannot trigger it.
 */
const SUPERSEDES_RE = /^THIS\s+SUPERSEDES\b/im;

/**
 * Matches the header above a Watch's per-day storm outlook, consuming the rest of its
 * line so the entry scan starts on the first day line. A cancellation states its days
 * under "Cancelled Level Predicted:", which deliberately does not match — that list
 * describes what was called off, not a period the product covers.
 */
const PREDICTED_DAY_HEADER_RE = /^Highest\s+Storm\s+Level\s+Predicted\s+by\s+Day:[^\n]*\n/im;

/**
 * Matches one "<Mon> <DD>:  <Level> (<Descriptor>)" entry of a predicted-day line.
 * The colon must follow the day with no space: the cancellation list writes
 * "Sep 08  : None (Bellow G1)", a second guard against parsing one.
 */
const PREDICTED_DAY_ENTRY_RE = /\b([A-Za-z]{3})\s+(\d{1,2}):\s+(\S+)/g;

/** The level SWPC writes for a day it forecasts no storm on. */
const NO_STORM_LEVEL = 'none';

/**
 * Matches a K-index Alert's "Threshold Reached:" line ("YYYY Mon DD HHMM UTC").
 * Line-anchored with bounded tokens and horizontal whitespace only so backtracking
 * stays linear and matches never cross a line break.
 */
const THRESHOLD_REACHED_RE =
  /^Threshold[ \t]+Reached:[ \t]*(\d{4})[ \t]+([A-Za-z]{3})[ \t]+(\d{1,2})[ \t]+(\d{4})[ \t]+UTC[ \t]*$/im;

/**
 * Matches a K-index Alert's "Synoptic Period:" line ("HHMM-HHMM", optional trailing
 * "UTC" emitted in older SWPC bulletins). Line-anchored with fixed-width digit groups
 * for linear-time matching.
 */
const SYNOPTIC_PERIOD_RE =
  /^Synoptic[ \t]+Period:[ \t]*(\d{2})(\d{2})-(\d{2})(\d{2})(?:[ \t]+UTC)?[ \t]*$/im;

/**
 * Extract the NOAA scale a product body states, e.g. "G1", "R2", "S1". Prefers the
 * explicit "NOAA Scale:" label and falls back to a Watch headline's "Category G<n>".
 * Returns null for products carrying neither — K4 warnings sit below the G-scale, and
 * radio-burst/electron-flux alerts sit outside the NOAA scales entirely.
 */
function parseNoaaScale(message: string): string | null {
  const m = message.match(NOAA_SCALE_RE) ?? message.match(CATEGORY_RE);
  return m?.[1]?.toUpperCase() ?? null;
}

/**
 * Fallback phenomenon for products whose body states no NOAA scale, keyed on the
 * message code's core (the characters after the WAR/WAT/ALT/SUM prefix). Order
 * matters: "SUD" (Geomagnetic Sudden Impulse) must be matched before the bare "S"
 * solar-radiation branch it would otherwise fall into.
 */
function phenomenonFromCode(code: string): string {
  const core = code.toUpperCase().slice(3);
  if (core.startsWith('SUD')) return 'Geomagnetic';
  // A-index storm watches (A20/A30/A50) are geomagnetic-storm products keyed on a
  // predicted A-index, not aurora bulletins.
  if (/^[AGK]\d/.test(core)) return 'Geomagnetic';
  if (core.startsWith('X') || core.startsWith('R')) return 'Radio Blackout';
  if (core.startsWith('PX') || core.startsWith('S')) return 'Solar Radiation';
  return 'Space Weather';
}

/**
 * Resolve the phenomenon from the NOAA scale letter the body states — it names the
 * product's domain directly — falling back to the message code when there is none.
 */
function parsePhenomenon(code: string, scale: string | null): string {
  switch (scale?.[0]) {
    case 'G':
      return 'Geomagnetic';
    case 'R':
      return 'Radio Blackout';
    case 'S':
      return 'Solar Radiation';
    default:
      return phenomenonFromCode(code);
  }
}

/**
 * Resolve the NOAA scale level (0–5) from the scale the body states. K-index-suffixed
 * codes carrying no scale line convert through {@link kpToGScale} (K4 sits below the
 * G-scale, so it resolves to 0). Everything else falls back to 0, meaning "no NOAA
 * scale" — a code's numeric suffix is not a severity: it encodes flux thresholds
 * ("EF3"), radio-burst types ("TP2"), and wavelengths ("10R").
 */
function parseLevel(code: string, scale: string | null): number {
  if (scale) return Number(scale.slice(1));
  const kIndex = code.toUpperCase().match(/^(?:WAR|ALT)K(\d{2})$/)?.[1];
  return kIndex ? kpToGScale(Number(kIndex)) : 0;
}

/**
 * Extract a validity datetime from the first message line matching `labelRe`
 * (capture group 1 = the datetime text), normalized to ISO 8601 UTC. Falls back
 * to the raw trimmed text when it doesn't match the SWPC datetime shape, and
 * returns null when no line matches.
 */
function parseValidity(message: string, labelRe: RegExp): string | null {
  const value = message.match(labelRe)?.[1]?.trim();
  if (!value) return null;
  return parseSwpcDatetime(value) ?? value;
}

/**
 * Derive a validity end from a Watch's "Highest Storm Level Predicted by Day:" list,
 * as ISO 8601 UTC. No `WAT*` product carries a validity label, so this list is the
 * only thing in the body that states how far the Watch reaches — without it, every
 * Watch's end reads as unknown and an elapsed-end filter can never drop one.
 *
 * The end is the *end* of the last listed UTC day whose level is not "None", expressed
 * as the start of the following day. A trailing "None" day forecasts quiet rather than
 * extending coverage, so taking the last listed day instead over-extends by a full day
 * on most live Watches; a list that is "None" throughout covers nothing and yields null.
 *
 * The list states no year. It is taken from `issueDatetime`, rolled forward for a
 * January day listed by a December Watch — the only boundary a forward-looking
 * three-day outlook can cross.
 *
 * Returns null when the body carries no such list, when its days are all quiet, or when
 * the issue time cannot be read (there is then no year to resolve the days against).
 */
function parsePredictedDayEnd(message: string, issueDatetime: string): string | null {
  const header = message.match(PREDICTED_DAY_HEADER_RE);
  if (header?.index === undefined) return null;

  const issueMs = Date.parse(issueDatetime);
  if (Number.isNaN(issueMs)) return null;
  const issued = new Date(issueMs);

  let lastStormDay: { month: number; day: number } | null = null;
  // Day entries sit on the line(s) directly after the header, with no blank line before
  // whatever follows them (a live Watch runs straight into its supersede line), so the
  // scan stops at the first line carrying no entry rather than at a paragraph break.
  for (const line of message.slice(header.index + header[0].length).split('\n')) {
    const entries = [...line.matchAll(PREDICTED_DAY_ENTRY_RE)];
    if (entries.length === 0) break;
    for (const [, monthAbbr, dayRaw, level] of entries) {
      if (!(monthAbbr && dayRaw && level)) continue;
      const month = SWPC_MONTHS.get(monthAbbr.toLowerCase());
      if (!month || level.toLowerCase() === NO_STORM_LEVEL) continue;
      lastStormDay = { month: Number(month), day: Number(dayRaw) };
    }
  }
  if (!lastStormDay) return null;

  const year =
    issued.getUTCMonth() + 1 === 12 && lastStormDay.month === 1
      ? issued.getUTCFullYear() + 1
      : issued.getUTCFullYear();
  // Date.UTC rolls a day past the month's length into the next month — and a December
  // 32nd into the next year — so the day-after arithmetic needs no calendar guard.
  const end = new Date(Date.UTC(year, lastStormDay.month - 1, lastStormDay.day + 1));
  // Match the label-parsed values, which carry no milliseconds.
  return end.toISOString().replace(/\.000Z$/, 'Z');
}

/**
 * Derive a validity end from a K-index Alert's "Synoptic Period:" (`HHMM-HHMM`,
 * optional trailing `UTC`) anchored to the UTC calendar date of its "Threshold
 * Reached:" line, as ISO 8601 UTC without milliseconds.
 *
 * The date comes from "Threshold Reached:" rather than `issueDatetime`: SWPC can issue
 * an Alert minutes after its synoptic period ends (crossing UTC midnight on
 * `2100-2400`), so reading the issue date would over-extend by 24 hours. `24:00` rolls
 * to `00:00:00Z` the next UTC day via `Date.UTC` (handling month, year, and leap-year
 * boundaries). Returns null when either line is absent, the calendar date wraps (e.g.
 * Feb 30), the threshold clock is out of range, or the period bounds are invalid or not
 * strictly increasing.
 */
function parseSynopticPeriodEnd(message: string): string | null {
  const threshold = message.match(THRESHOLD_REACHED_RE);
  const period = message.match(SYNOPTIC_PERIOD_RE);
  if (!(threshold && period)) return null;

  const [, yearRaw, monthAbbr, dayRaw, thresholdTimeRaw] = threshold;
  const [, startHRaw, startMRaw, endHRaw, endMRaw] = period;
  if (
    !(
      yearRaw &&
      monthAbbr &&
      dayRaw &&
      thresholdTimeRaw &&
      startHRaw &&
      startMRaw &&
      endHRaw &&
      endMRaw
    )
  ) {
    return null;
  }

  const monthStr = SWPC_MONTHS.get(monthAbbr.toLowerCase());
  if (!monthStr) return null;

  const year = Number(yearRaw);
  const month = Number(monthStr);
  const day = Number(dayRaw);
  const thresholdH = Number(thresholdTimeRaw.slice(0, 2));
  const thresholdM = Number(thresholdTimeRaw.slice(2, 4));
  if (thresholdH > 23 || thresholdM > 59) return null;
  if (!formatValidUtcDate(year, month, day)) return null;

  const startH = Number(startHRaw);
  const startM = Number(startMRaw);
  const endH = Number(endHRaw);
  const endM = Number(endMRaw);

  const validStart = startH <= 23 && startM <= 59;
  const validEnd = (endH === 24 && endM === 0) || (endH <= 23 && endM <= 59);
  if (!validStart || !validEnd) return null;

  const startMinutes = startH * 60 + startM;
  const endMinutes = endH * 60 + endM;
  if (endMinutes <= startMinutes) return null;

  const end = new Date(Date.UTC(year, month - 1, day, endH, endM));
  return end.toISOString().replace(/\.000Z$/, 'Z');
}

// ── Raw feed types ─────────────────────────────────────────────────────────

/**
 * One category entry of a `noaa-scales.json` period. Which fields are present varies
 * by category and period. R and S forecast entries carry probabilities with null
 * levels. The latest observations and forecast G may also have unissued levels.
 */
interface RawScaleEntry {
  MajorProb?: string | number | null;
  MinorProb?: string | number | null;
  Prob?: string | number | null;
  Scale: string | number | null;
  Text: string | null;
}

interface RawScalesPeriod {
  DateStamp: string;
  G: RawScaleEntry;
  R: RawScaleEntry;
  S: RawScaleEntry;
  TimeStamp: string;
}

/** A bin can arrive with its Kp absent, null, or a bare `NaN` (repaired to null). */
interface RawKpObserved {
  a_running: number | string | null;
  Kp?: number | string | null;
  station_count: number | string | null;
  time_tag: string;
}

interface RawKpForecast {
  kp?: number | string | null;
  noaa_scale: string | null;
  observed: string;
  time_tag: string;
}

interface RawAuroraFeed {
  coordinates: [number, number, number][];
  'Data Format': string;
  'Forecast Time': string;
  'Observation Time': string;
}

/**
 * One record of the RTSW (Real-Time Solar Wind) plasma feed. The feed interleaves
 * every reporting spacecraft — only records with `active: true` come from the one
 * SWPC currently treats as authoritative. Numeric fields arrive as numbers.
 * Fields the tools don't map (alpha particles, GSE/GSM velocity vectors, per-sensor
 * quality flags) are omitted from this type.
 */
interface RawRtswWind {
  active: boolean;
  proton_density: number | null;
  proton_speed: number | null;
  proton_temperature: number | null;
  source: string;
  time_tag: string;
}

/**
 * One record of the RTSW magnetic field feed. Same interleaved-spacecraft shape as
 * {@link RawRtswWind}; `bt`/`b*_gsm` names already match the domain type.
 */
interface RawRtswMag {
  active: boolean;
  bt: number | null;
  bx_gsm: number | null;
  by_gsm: number | null;
  bz_gsm: number | null;
  source: string;
  time_tag: string;
}

/**
 * One record of the GOES X-ray flux feed. `flux` reads null when SWPC sent a bare `NaN`
 * token, which `fetchFeed` repairs to null (#25).
 */
interface RawXrayFlux {
  energy: string;
  flux: number | null;
  observed_flux: number;
  satellite: number;
  time_tag: string;
}

/**
 * One record of the GOES X-ray flare feed — one discrete flare event, published at
 * onset. All twelve keys are present on every record, so sparsity arrives as `null`
 * rather than an absent key — the decay pair while a flare is in progress, and the peak
 * triple on a completed flare SWPC recorded no peak for. `max_ratio`, `max_ratio_time`,
 * and `current_int_xrlong` are carried by the feed but deliberately unmapped (see
 * {@link XrayFlare}).
 */
interface RawXrayFlare {
  begin_class: string;
  begin_time: string;
  end_class: string | null;
  end_time: string | null;
  max_class: string | null;
  max_time: string | null;
  max_xrlong: number | null;
  satellite: number;
  time_tag: string;
}

/**
 * An edited-events `begin_datetime` down to its minute: a date, then a T- or
 * space-separated `HH:MM`. Anchored, one line, fixed-width — the shape of
 * {@link DECIMAL_SCALE_RE} — and run on one short feed field, never on caller text.
 */
const EDITED_BEGIN_MINUTE_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;

/**
 * The edited-events feed (`/json/edited_events.json`): one array interleaving several
 * event types (`XRA`, `FLA`, `RSP`, `RBR`, `DSF`), 30 keys each. Only `type` is read
 * off every record; the GOES X-ray (`XRA`) records are parsed again by
 * {@link EditedXraSchema}.
 */
const EditedEventsSchema = z.array(z.looseObject({ type: z.string() }));

/**
 * The fields of one edited `XRA` record that attribution reads: `observatory` is the GOES
 * satellite (`G18`, `G19`), `begin_datetime` Z-less UTC, and `region` the NOAA region
 * SWPC credited, or null when it credited none.
 */
const EditedXraSchema = z.object({
  observatory: z.string(),
  begin_datetime: z.string().regex(EDITED_BEGIN_MINUTE_RE),
  region: z.number().int().nullable(),
});

/**
 * The key a flare and its edited `XRA` record share: the GOES satellite and the UTC onset
 * minute. Both times arrive explicit-UTC ISO 8601, so the minute is the first 16
 * characters — no `Date` parse, which would read SWPC's Z-less tag as local time.
 */
function flareRegionKey(observatory: string, beginIso: string): string {
  return `${observatory}|${beginIso.slice(0, 16)}`;
}

/**
 * One record of the F10.7 cm radio flux feed. Three per UTC day; `avg_begin_date`,
 * `ninety_day_mean`, and `rec_count` are populated only on the Noon record.
 * `frequency` is 2800 on every record and is not mapped.
 */
interface RawF107 {
  flux: number;
  ninety_day_mean: number | null;
  reporting_schedule: string;
  time_tag: string;
}

/**
 * One record of the solar regions feed. `area`, `spot_class`, `number_spots`, and
 * `mag_class` are null together on a spotless region; the three `*_xray_events` counts
 * and `first_date` (T-separated, no `Z`) are populated on every record. Fields the tool
 * does not map (`extent`, `mag_string`, `status`, the impulse and proton tallies,
 * Carrington longitudes) are omitted from this type.
 */
interface RawSolarRegion {
  area: number | null;
  c_flare_probability: number | string | null;
  c_xray_events: number;
  first_date: string;
  // latitude and longitude are returned as bare integers in the live feed
  // (e.g. 17, -5), not as heliographic strings like "N17", "S05".
  // Both can be null in tombstone entries for recently-exited regions.
  latitude: number | string | null;
  location: string | null;
  longitude: number | string | null;
  m_flare_probability: number | string | null;
  m_xray_events: number;
  mag_class: string | null;
  number_spots: number | null;
  observed_date: string;
  proton_probability: number | string | null;
  region: number;
  spot_class: string | null;
  x_flare_probability: number | string | null;
  x_xray_events: number;
}

/**
 * One entry of the solar probabilities archive. A probability SWPC did not publish
 * arrives as null, or as an absent key for a day-two or day-three column.
 */
interface RawSolarProbs {
  '10mev_protons_1_day': number | string | null;
  '10mev_protons_2_day'?: number | string | null;
  '10mev_protons_3_day'?: number | string | null;
  c_class_1_day: number | string | null;
  c_class_2_day?: number | string | null;
  c_class_3_day?: number | string | null;
  date: string;
  m_class_1_day: number | string | null;
  m_class_2_day?: number | string | null;
  m_class_3_day?: number | string | null;
  x_class_1_day: number | string | null;
  x_class_2_day?: number | string | null;
  x_class_3_day?: number | string | null;
}

/** One record of the GOES integral proton feed; `flux` is null where `fetchFeed` repaired a `NaN`. */
interface RawProtonFlux {
  energy: string;
  flux: number | null;
  satellite: number;
  time_tag: string;
}

/** One record of the GOES integral electron feed; `flux` is null where `fetchFeed` repaired a `NaN`. */
interface RawElectronFlux {
  energy: string;
  flux: number | null;
  satellite: number;
  time_tag: string;
}

interface RawAlert {
  issue_datetime: string;
  message: string;
  product_id: string;
}

// ── SpaceWeatherService ─────────────────────────────────────────────────────

/** NOAA SWPC public feeds client. Initialized once; accessed via accessor. */
export class SpaceWeatherService {
  /**
   * SWPC User-Agent, built once from the injected server version so it tracks
   * package.json instead of a hardcoded release.
   */
  private readonly userAgent: string;

  // storage is accepted per the service contract but unused by this keyless,
  // stateless feed client; config supplies only the server version for the UA.
  constructor(config: AppConfig, _storage: StorageService) {
    this.userAgent = buildUserAgent(config.mcpServerVersion);
  }

  // ── NOAA Scales ────────────────────────────────────────────────────────

  /** Fetch latest observed levels, rolling 24-hour observed maxima, and the 3-day forecast. */
  async getNoaaScales(ctx: Context): Promise<NoaaScalesData> {
    const path = '/products/noaa-scales.json';
    const raw = await fetchFeed<Record<string, RawScalesPeriod>>(path, ctx, this.userAgent);

    // A required level slot carries a whole number 0–5 or an explicit null; anything
    // else is a shape break, not an unissued level.
    const requiredScale = (
      value: unknown,
      key: '0' | '1' | '2' | '3',
      category: 'G' | 'R' | 'S',
    ): number | null => {
      if (value === null) return null;
      const level = scaleLevel(value);
      if (level !== null) return level;
      const problem = value === undefined ? 'a missing' : 'an invalid';
      throw feedFailure(
        'feed_moved',
        `SWPC scales feed has ${problem} ${category} Scale field in key "${key}".`,
        path,
      );
    };
    /** A descriptor belongs to an issued level; an unissued one carries none. */
    const descriptor = (scale: number | null, entry: RawScaleEntry | undefined) =>
      scale === null ? null : (entry?.Text ?? null);
    const normalizePeriod = (r: RawScalesPeriod, key?: '0' | '1' | '2' | '3'): NoaaScalesPeriod => {
      // Key "0" and forecast G levels are required. Key "-1" and forecast R/S levels are
      // supplementary: one that fails the level check is unissued and never fails the call.
      const g = key === undefined ? scaleLevel(r.G?.Scale) : requiredScale(r.G?.Scale, key, 'G');
      const rLevel = key === '0' ? requiredScale(r.R?.Scale, key, 'R') : scaleLevel(r.R?.Scale);
      const s = key === '0' ? requiredScale(r.S?.Scale, key, 'S') : scaleLevel(r.S?.Scale);
      return {
        date: r.DateStamp ?? '',
        time: r.TimeStamp ?? '',
        // The feed splits the period stamp across two Z-less fields; joined they are the
        // space-separated shape normalizeSwpcTime() exists for, and every other
        // timestamp this service emits is explicit ISO 8601 UTC.
        observedAt:
          r.DateStamp && r.TimeStamp ? normalizeSwpcTime(`${r.DateStamp} ${r.TimeStamp}`) : '',
        G: {
          category: 'G',
          scale: g,
          text: descriptor(g, r.G),
          minorProb: parseNum(r.G?.Prob),
          majorProb: null,
        },
        R: {
          category: 'R',
          scale: rLevel,
          text: descriptor(rLevel, r.R),
          minorProb: parseNum(r.R?.MinorProb),
          majorProb: parseNum(r.R?.MajorProb),
        },
        S: {
          category: 'S',
          scale: s,
          text: descriptor(s, r.S),
          minorProb: parseNum(r.S?.Prob),
          majorProb: null,
        },
      };
    };

    const today = raw['0'];
    // The feed answered, but not with the shape it is documented to have — the same
    // class of break as a path that no longer resolves, and equally unfixable by a retry.
    if (!today)
      throw feedFailure('feed_moved', 'SWPC scales feed missing key "0" (latest observed).', path, {
        available: Object.keys(raw),
      });

    // Key "-1" is supplemental and may be absent.
    const yesterday = raw['-1'];

    return {
      yesterday: yesterday ? normalizePeriod(yesterday) : null,
      today: normalizePeriod(today, '0'),
      forecast: (['1', '2', '3'] as const).flatMap((key) => {
        const period = raw[key];
        return period == null ? [] : [normalizePeriod(period, key)];
      }),
    };
  }

  // ── Forecast Discussion ─────────────────────────────────────────────────

  /**
   * Fetch the SWPC Forecast Discussion — the forecaster-written narrative explaining
   * what is driving the storm scales, split into its topic sections.
   */
  async getForecastDiscussion(ctx: Context): Promise<ForecastDiscussion> {
    const path = '/text/discussion.txt';
    const text = await fetchText(path, ctx, this.userAgent);

    const discussion = parseForecastDiscussion(text);
    // The product answered, but not with the shape it is documented to have — the same
    // class of break as the scales feed losing its "0" key, and equally unfixable by a
    // retry. Raised out here rather than inside fetchText so it costs one attempt.
    if (!discussion)
      throw feedFailure('feed_moved', 'SWPC forecast discussion carried no topic section.', path, {
        bytes: text.length,
      });

    return discussion;
  }

  // ── Kp Index ────────────────────────────────────────────────────────────

  /** Fetch observed Kp index history (~7-day JSON product). */
  async getKpObserved(ctx: Context): Promise<KpObservation[]> {
    const raw = await fetchFeed<RawKpObserved[]>(
      '/products/noaa-planetary-k-index.json',
      ctx,
      this.userAgent,
    );
    return raw.map((r): KpObservation => {
      const bin = {
        timeTag: normalizeSwpcTime(r.time_tag),
        aRunning: parseNum(r.a_running),
        stationCount: parseNum(r.station_count),
        source: 'noaa-planetary-k-index' as const,
      };
      // A bin without a value stays a bin without a value: reading it as Kp 0 would
      // report a measured quiet G0 for an interval nothing was measured in.
      const kp = parseNum(r.Kp);
      if (kp === null) return { ...bin, kp: null, gScale: null, auroraLatitude: null };
      const gScale = kpToGScale(kp);
      return { ...bin, kp, gScale, auroraLatitude: gScaleToAuroraLatitude(gScale) };
    });
  }

  /**
   * Fetch provisional 1-minute estimated planetary Kp (`/json/planetary_k_index_1m.json`).
   *
   * Best-effort side feed (`maxRetries: 0`): rejects only on caller cancellation so a 503,
   * timeout, or shape break degrades in one attempt and leaves the official 3-hour Kp and
   * scales intact. Shape validation runs outside `fetchFeed`.
   */
  async getKpEstimated1m(ctx: Context): Promise<KpEstimated1mResult> {
    const path = '/json/planetary_k_index_1m.json';
    const fetched = await fetchBestEffort(
      path,
      ctx,
      'SWPC 1-minute Kp feed unavailable; estimatedKp omitted',
      () => fetchFeed<unknown>(path, ctx, this.userAgent, { maxRetries: 0 }),
    );
    if (!fetched.ok) return fetched.result;

    const parsed = KpEstimated1mFeedSchema.safeParse(fetched.value);
    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      ctx.log.warning('SWPC 1-minute Kp feed not in documented shape; estimatedKp omitted', {
        path,
        reason: 'feed_moved',
        issue: issue?.message,
        at: issue?.path,
      });
      return { status: 'unavailable', reason: 'feed_moved' };
    }

    let newest: { estimatedKp: number; timeTag: string } | null = null;
    for (const record of parsed.data) {
      const kp = parseValidEstimatedKp(record.estimated_kp);
      if (kp === null) continue;
      const timeTag = normalizeSwpcTime(record.time_tag);
      if (newest === null || timeTag >= newest.timeTag) {
        newest = { estimatedKp: kp, timeTag };
      }
    }

    if (newest === null) {
      ctx.log.warning('SWPC 1-minute Kp feed carried no usable readings', {
        path,
        recordCount: parsed.data.length,
      });
      return { status: 'empty' };
    }

    return {
      status: 'available',
      observation: {
        timeTag: newest.timeTag,
        estimatedKp: newest.estimatedKp,
        gScale: kpToGScale(newest.estimatedKp),
      },
    };
  }

  /**
   * Fetch SWPC's 30-day Daily Geomagnetic Data text product
   * (`/text/daily-geomagnetic-indices.txt`) for `window_days > 7`.
   *
   * Best-effort side feed (`maxRetries: 0`): rejects only on caller cancellation so a 503,
   * timeout, or shape break degrades in one attempt and leaves the ~7-day JSON series
   * intact with an enrichment notice.
   */
  async getKpDailyIndices(ctx: Context): Promise<KpDailyIndicesResult> {
    const path = '/text/daily-geomagnetic-indices.txt';
    const fetched = await fetchBestEffort(
      path,
      ctx,
      'SWPC daily geomagnetic indices unavailable; falling back to JSON history',
      () => fetchText(path, ctx, this.userAgent, { maxRetries: 0 }),
    );
    if (!fetched.ok) return fetched.result;

    const observations = parseKpDailyIndices(fetched.value);
    if (!observations) {
      ctx.log.warning('SWPC daily geomagnetic indices carried no valid rows', {
        path,
        reason: 'feed_moved',
        bytes: fetched.value.length,
      });
      return { status: 'unavailable', reason: 'feed_moved' };
    }

    return { status: 'available', observations };
  }

  /**
   * Fetch SWPC's weekly 27-day Space Weather Outlook Table (`/text/27-day-outlook.txt`).
   * Required leg when explicitly requested (`include_outlook: true`): uses the full retry
   * ladder and raises `feed_moved` in one attempt if the body carries zero valid rows.
   */
  async getKpOutlook(ctx: Context): Promise<KpOutlook> {
    const path = '/text/27-day-outlook.txt';
    const text = await fetchText(path, ctx, this.userAgent);

    const outlook = parseKpOutlook(text);
    if (!outlook) {
      throw feedFailure('feed_moved', 'SWPC 27-day outlook carried no valid forecast rows.', path, {
        bytes: text.length,
      });
    }

    return outlook;
  }

  /** Fetch Kp 3-day forecast. */
  async getKpForecast(ctx: Context): Promise<KpForecast[]> {
    const raw = await fetchFeed<RawKpForecast[]>(
      '/products/noaa-planetary-k-index-forecast.json',
      ctx,
      this.userAgent,
    );
    return raw.map((r) => ({
      timeTag: normalizeSwpcTime(r.time_tag),
      kp: parseNum(r.kp),
      observed: r.observed,
      noaaScale: r.noaa_scale ?? null,
    }));
  }

  // ── OVATION Aurora ──────────────────────────────────────────────────────

  /** Fetch the latest OVATION aurora forecast grid. */
  async getAuroraForecast(ctx: Context): Promise<AuroraForecastData> {
    const raw = await fetchFeed<RawAuroraFeed>(
      '/json/ovation_aurora_latest.json',
      ctx,
      this.userAgent,
    );
    return {
      meta: {
        observationTime: raw['Observation Time'] ?? '',
        forecastTime: raw['Forecast Time'] ?? '',
      },
      grid: (raw.coordinates ?? []).map(([lon, lat, aurora]) => ({
        // OVATION grid uses 0–360 longitude. Normalize so user coordinates (WGS84
        // standard −180..180) map to the same range for nearest-grid-point search.
        // The result runs −179..180: the 180 column stays put and there is no −180
        // column, so the search has to compare longitudes with an antimeridian wrap
        // rather than a raw difference.
        longitude: lon > 180 ? lon - 360 : lon,
        latitude: lat,
        auroraPercent: aurora,
      })),
    };
  }

  // ── Solar Wind ──────────────────────────────────────────────────────────

  /**
   * Fetch solar wind plasma from the RTSW feed (roughly the last 24 hours at
   * 1-minute cadence). Keeps only the spacecraft SWPC flags active — the feed
   * interleaves every reporting spacecraft, and `overall_quality` is uniformly 0,
   * so `active` is the only discriminating signal.
   */
  async getSolarWindPlasma(ctx: Context): Promise<SolarWindPlasma[]> {
    const raw = await fetchFeed<RawRtswWind[]>('/json/rtsw/rtsw_wind_1m.json', ctx, this.userAgent);
    return raw
      .filter((r) => r.active)
      .map((r) => ({
        timeTag: normalizeSwpcTime(r.time_tag),
        source: r.source,
        densityPerCm3: parseNum(r.proton_density),
        speedKmS: parseNum(r.proton_speed),
        temperatureK: parseNum(r.proton_temperature),
      }))
      .sort(byIsoAscending('timeTag'));
  }

  /**
   * Fetch solar wind magnetic field from the RTSW feed (roughly the last 24 hours
   * at 1-minute cadence). Filtered to the active spacecraft like
   * {@link SpaceWeatherService.getSolarWindPlasma}.
   */
  async getSolarWindMag(ctx: Context): Promise<SolarWindMag[]> {
    const raw = await fetchFeed<RawRtswMag[]>('/json/rtsw/rtsw_mag_1m.json', ctx, this.userAgent);
    return raw
      .filter((r) => r.active)
      .map((r) => ({
        timeTag: normalizeSwpcTime(r.time_tag),
        source: r.source,
        bxGsm: parseNum(r.bx_gsm),
        byGsm: parseNum(r.by_gsm),
        bzGsm: parseNum(r.bz_gsm),
        bt: parseNum(r.bt),
      }))
      .sort(byIsoAscending('timeTag'));
  }

  // ── Solar Activity ──────────────────────────────────────────────────────

  /**
   * Fetch GOES X-ray flux (6-hour, long-channel 0.1-0.8nm only).
   *
   * The 6-hour feed's records are byte-identical to the newest 710 of the 7-day
   * feed — same seven keys, same two energy channels, same 1-minute cadence, same
   * newest time tag — so the past-hour slice its only caller takes is the same 61
   * records either way, for ~4.36 MB less per call.
   *
   * A reading without a finite flux (null, a repaired `NaN`, or the fill value) is
   * dropped rather than passed on: it has no class to report, and the series' last
   * element is read as the latest reading. Zero and negative readings are real and stay.
   */
  async getXrayFlux(ctx: Context): Promise<XrayFlux[]> {
    const raw = await fetchFeed<RawXrayFlux[]>(
      '/json/goes/primary/xrays-6-hour.json',
      ctx,
      this.userAgent,
    );
    return raw.flatMap((r) => {
      const fluxWm2 = parseNum(r.flux);
      return r.energy === '0.1-0.8nm' && fluxWm2 !== null
        ? [{ timeTag: r.time_tag, satellite: r.satellite, fluxWm2, energy: r.energy }]
        : [];
    });
  }

  /**
   * Fetch discrete GOES X-ray flare events (rolling 7 days), oldest-first.
   *
   * Classes are read as published, not derived from the flux. Ordering is
   * normalized here rather than depending on upstream's, the same as the solar-wind
   * series: it makes oldest-first an invariant of the domain type instead of an
   * accident of the feed.
   */
  async getXrayFlares(ctx: Context): Promise<XrayFlare[]> {
    const raw = await fetchFeed<RawXrayFlare[]>(
      '/json/goes/primary/xray-flares-7-day.json',
      ctx,
      this.userAgent,
    );
    return raw
      .map((r) => ({
        beginTime: normalizeSwpcTime(r.begin_time),
        maxTime: r.max_time == null ? null : normalizeSwpcTime(r.max_time),
        endTime: r.end_time == null ? null : normalizeSwpcTime(r.end_time),
        beginClass: r.begin_class,
        maxClass: r.max_class ?? null,
        endClass: r.end_class ?? null,
        peakFluxWm2: r.max_xrlong ?? null,
        satellite: r.satellite,
      }))
      .sort(byIsoAscending('beginTime'));
  }

  /**
   * Fetch SWPC's edited events and index their GOES X-ray (`XRA`) records for flare
   * source-region attribution, or report why attribution is unavailable.
   *
   * A flare matches the record from its own satellite (`G<satellite>`) beginning in the
   * same UTC minute, never another satellite's: GOES-19 records an onset a minute or two
   * off GOES-18 on about a third of flares, so a minute-only key would pair the wrong
   * record. Records sharing a key that name different regions read as unassigned.
   *
   * This is an opt-in side lookup, so it rejects only on caller cancellation. Every other
   * failure resolves as `unavailable` with a logged warning, so the caller keeps its
   * primary answer: `feed_unavailable` or `feed_moved` from the shared funnel, and
   * `feed_moved` for a body not in the documented shape. The shape check runs out here,
   * after the funnel, so a break no retry can fix costs one attempt.
   */
  async getFlareSourceRegions(ctx: Context): Promise<FlareRegionAttribution> {
    const path = '/json/edited_events.json';
    const fetched = await fetchBestEffort(
      path,
      ctx,
      'SWPC edited events unavailable; flare source regions omitted',
      () => fetchFeed<unknown>(path, ctx, this.userAgent),
    );
    if (!fetched.ok) return fetched.result;

    const unexpectedShape = (error: z.ZodError): FlareRegionAttribution => {
      const [issue] = error.issues;
      ctx.log.warning(
        'SWPC edited events not in the documented shape; flare source regions omitted',
        {
          path,
          reason: 'feed_moved',
          issue: issue?.message,
          at: issue?.path,
        },
      );
      return { status: 'unavailable', reason: 'feed_moved' };
    };
    const records = EditedEventsSchema.safeParse(fetched.value);
    if (!records.success) return unexpectedShape(records.error);

    const regionsByKey = new Map<string, number | null>();
    for (const record of records.data) {
      if (record.type !== 'XRA') continue;
      const xra = EditedXraSchema.safeParse(record);
      if (!xra.success) return unexpectedShape(xra.error);
      const { observatory, begin_datetime, region } = xra.data;
      const key = flareRegionKey(observatory, normalizeSwpcTime(begin_datetime));
      regionsByKey.set(
        key,
        regionsByKey.has(key) && regionsByKey.get(key) !== region ? null : region,
      );
    }

    return {
      status: 'available',
      regionOf: ({ satellite, beginTime }) => {
        const key = flareRegionKey(`G${satellite}`, beginTime);
        if (!regionsByKey.has(key)) return { status: 'not_yet_edited' };
        const region = regionsByKey.get(key);
        return region == null ? { status: 'unassigned' } : { status: 'assigned', region };
      },
    };
  }

  /**
   * Fetch the latest daily F10.7 solar radio flux report, or null when the feed
   * carries no Noon record.
   *
   * The newest record is not the answer: the feed serves three reports per UTC day
   * and its index 0 is often that day's Afternoon report, while SWPC's own one-value
   * summary product reports the Noon one — which is also the only schedule carrying
   * `ninety_day_mean`. Selection is by time among the Noon records, so it does not
   * depend on the order upstream serves.
   */
  async getF107(ctx: Context): Promise<F107Observation | null> {
    const raw = await fetchFeed<RawF107[]>('/json/f107_cm_flux.json', ctx, this.userAgent);
    const noonReports = raw
      .filter((r) => r.reporting_schedule === 'Noon')
      .map((r) => ({
        observedTime: normalizeSwpcTime(r.time_tag),
        fluxSfu: r.flux,
        ninetyDayMeanSfu: parseNum(r.ninety_day_mean),
        reportingSchedule: r.reporting_schedule,
      }))
      .sort(byIsoAscending('observedTime'));
    // Sorted oldest-first, so the last element is the latest Noon report. Ordered by
    // time rather than read off a position: the feed serves newest-first today, and
    // its index 0 is usually that day's Morning or Afternoon report.
    return noonReports.at(-1) ?? null;
  }

  /** Fetch active solar regions (most recent observed date only). */
  async getSolarRegions(ctx: Context): Promise<SolarRegion[]> {
    const raw = await fetchFeed<RawSolarRegion[]>('/json/solar_regions.json', ctx, this.userAgent);
    // The feed contains ~30 days of region history in reverse-chrono order.
    // Filter to the most recent observed_date to return only currently active regions.
    const mostRecentDate = raw.length > 0 ? raw[0]?.observed_date : null;
    return raw
      .filter(
        // most recent date only, skip tombstones
        (r): r is RawSolarRegion & { location: string } =>
          r.location != null && r.observed_date === mostRecentDate,
      )
      .map((r) => {
        // latitude is a bare integer in the live feed (e.g. 17, -5).
        // Normalize to heliographic string ("N17", "S05") to match the declared output type.
        const latNum = typeof r.latitude === 'number' ? r.latitude : parseFloat(String(r.latitude));
        const latStr = Number.isFinite(latNum)
          ? `${latNum >= 0 ? 'N' : 'S'}${String(Math.abs(latNum)).padStart(2, '0')}`
          : String(r.latitude ?? '');
        return {
          observedDate: r.observed_date,
          region: r.region,
          latitude: latStr,
          location: r.location,
          spotClass: r.spot_class ?? '',
          numberSpots: r.number_spots ?? 0,
          magClass: r.mag_class ?? '',
          areaMillionths: r.area,
          cFlareCount: r.c_xray_events,
          mFlareCount: r.m_xray_events,
          xFlareCount: r.x_xray_events,
          firstObserved: normalizeSwpcTime(r.first_date),
          // A probability SWPC left unpublished stays null: a 0 would read as a forecast.
          cFlareProbability: parseNum(r.c_flare_probability),
          mFlareProbability: parseNum(r.m_flare_probability),
          xFlareProbability: parseNum(r.x_flare_probability),
          protonProbability: parseNum(r.proton_probability),
        };
      });
  }

  /** Fetch solar flare probabilities (3-day forward outlook from the latest issued entry). */
  async getSolarProbabilities(ctx: Context): Promise<SolarProbabilities[]> {
    const raw = await fetchFeed<RawSolarProbs[]>(
      '/json/solar_probabilities.json',
      ctx,
      this.userAgent,
    );
    // The feed is a 30-entry reverse-chrono archive of daily forecasts.
    // Each entry embeds a 3-day outlook via _1_day / _2_day / _3_day columns.
    // Take only the most recent entry (index 0) and expand its 3-day outlook
    // into three records, advancing the date by 0, 1, and 2 days respectively.
    const latest = raw[0];
    if (!latest) return [];
    // Normalize to UTC: the date field is "2026-06-04T00:00:00" without a 'Z',
    // so new Date() would interpret it as local time. Append 'Z' to force UTC.
    const rawDate = latest.date.endsWith('Z') ? latest.date : `${latest.date}Z`;
    // Advance the epoch by whole UTC days. `setDate`/`getDate` read the process
    // timezone's calendar, so a window crossing a DST transition there shifts the
    // emitted instant by the offset change — duplicating one forecast day at a
    // spring-forward and dropping every date off midnight UTC at a fall-back.
    const baseMs = new Date(rawDate).getTime();
    return [0, 1, 2].map((dayOffset) => {
      const date = new Date(baseMs + dayOffset * 86_400_000);
      const suffix = dayOffset === 0 ? '1_day' : dayOffset === 1 ? '2_day' : '3_day';
      // Parse each probability once, then expose it under both the legacy
      // date-specific name and the date-neutral alias (#16) so the two never drift.
      // A value SWPC did not publish — null, or a day column the entry omits — stays
      // null under both names: a 0 would read as a forecaster's assessment.
      const cClass = parseNum(latest[`c_class_${suffix}` as keyof RawSolarProbs]);
      const mClass = parseNum(latest[`m_class_${suffix}` as keyof RawSolarProbs]);
      const xClass = parseNum(latest[`x_class_${suffix}` as keyof RawSolarProbs]);
      const protons = parseNum(latest[`10mev_protons_${suffix}` as keyof RawSolarProbs]);
      return {
        date: date.toISOString(),
        cClass1Day: cClass,
        cClassProbability: cClass,
        mClass1Day: mClass,
        mClassProbability: mClass,
        xClass1Day: xClass,
        xClassProbability: xClass,
        protons1Day: protons,
        protonEventProbability: protons,
      };
    });
  }

  /**
   * Fetch GOES integral proton flux (3-day, ≥10 MeV channel).
   *
   * A record without a finite flux (null, a repaired `NaN`, or the fill value) is
   * dropped, so the series' last element — the reading the S level is classified
   * from — is the newest one SWPC actually measured, however old.
   */
  async getProtonFlux(ctx: Context): Promise<ProtonFlux[]> {
    const raw = await fetchFeed<RawProtonFlux[]>(
      '/json/goes/primary/integral-protons-plot-3-day.json',
      ctx,
      this.userAgent,
    );
    return raw.flatMap((r) => {
      const fluxPfu = parseNum(r.flux);
      return r.energy === '>=10 MeV' && fluxPfu !== null
        ? [{ timeTag: r.time_tag, satellite: r.satellite, fluxPfu, energy: r.energy }]
        : [];
    });
  }

  /**
   * Fetch GOES primary integral electron flux (≥2 MeV channel) for the chosen span,
   * ordered oldest-first.
   *
   * Keeps only `>=2 MeV` records with a finite, non-negative flux (dropping `null`,
   * repaired `NaN`/`Infinity`, `-9999`, and negative sensor fills while preserving `0`).
   * The `1-day` and `3-day` feeds are byte-identical tails of `7-day`, so callers pick
   * one span per request and derive both latest reading and window stats from it.
   */
  async getElectronFlux(ctx: Context, span: ElectronFeedSpan = '1-day'): Promise<ElectronFlux[]> {
    const path = `/json/goes/primary/integral-electrons-${span}.json`;
    const raw = await fetchFeed<unknown>(path, ctx, this.userAgent);
    if (!Array.isArray(raw)) {
      throw feedFailure('feed_moved', 'SWPC electron flux feed did not return an array.', path);
    }
    return raw
      .flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return [];
        const r = entry as Partial<RawElectronFlux>;
        const fluxPfu = parseNum(r.flux);
        if (
          r.energy !== '>=2 MeV' ||
          typeof r.time_tag !== 'string' ||
          !r.time_tag.trim() ||
          typeof r.satellite !== 'number' ||
          !Number.isFinite(r.satellite) ||
          fluxPfu === null ||
          fluxPfu < 0
        ) {
          return [];
        }
        return [
          {
            timeTag: normalizeSwpcTime(r.time_tag),
            satellite: r.satellite,
            fluxPfu: fluxPfu === 0 ? 0 : fluxPfu,
            energy: r.energy,
          },
        ];
      })
      .sort(byIsoAscending('timeTag'));
  }

  // ── Alerts ──────────────────────────────────────────────────────────────

  /** Fetch SWPC alerts, watches, and warnings. */
  async getAlerts(ctx: Context): Promise<SpaceWeatherAlert[]> {
    const raw = await fetchFeed<RawAlert[]>('/products/alerts.json', ctx, this.userAgent);
    return raw.map((r) => {
      const id = r.product_id ?? '';
      // Normalize line endings once: every parse below reads this text, and it is the
      // body callers receive.
      const message = normalizeLineEndings(r.message ?? '').trim();
      // The product_id field in the feed is a 4-char abbreviated code (e.g. "K04W").
      // The full message code (e.g. "WARK04") lives in the message body as:
      //   "Space Weather Message Code: WARK04"
      // Use the full message code for type/phenomenon/level parsing; it carries
      // the WAR/WAT/ALT/SUM prefix the parser needs.
      const msgCodeMatch = message.match(/Space\s+Weather\s+Message\s+Code:\s*(\S+)/i);
      const msgCode = msgCodeMatch?.[1] ?? id;
      // The body's NOAA scale drives both level and phenomenon — the message code's
      // suffix and prefix shape misreport both for most live products.
      const noaaScale = parseNoaaScale(message);
      // Normalize SWPC's space-separated datetime ("2026-06-06 22:11:17") to ISO 8601 so
      // downstream Date comparisons work correctly (the SpaceWeatherAlert.issueDatetime
      // contract says ISO 8601; raw feed values break string comparisons with ISO cutoffs).
      // The predicted-day derivation below also reads it, for the year its days omit.
      const issueDatetime = normalizeSwpcTime(r.issue_datetime ?? '');
      const productType = parseProductType(msgCode);
      const cancelled = CANCEL_RE.test(message);
      return {
        productId: id,
        messageCode: msgCode,
        productType,
        level: parseLevel(msgCode, noaaScale),
        noaaScale,
        cancelled,
        serialNumber: message.match(SERIAL_RE)?.[1] ?? null,
        cancelsSerialNumber: message.match(CANCEL_SERIAL_RE)?.[1] ?? null,
        cancelsOriginalIssueDatetime: parseValidity(message, ORIGINAL_ISSUE_TIME_RE),
        continuesSerialNumber: parseContinuesSerial(message),
        supersedes: SUPERSEDES_RE.test(message),
        issueDatetime,
        message,
        phenomenon: parsePhenomenon(msgCode, noaaScale),
        // Validity window parsed from the message body, normalized to ISO 8601.
        // SWPC labels it differently per product: Warnings/Watches use "Valid
        // From/To", extended Warnings restate the expiry as "Now Valid Until",
        // and Alerts/Summaries use "Begin/End Time". Products with no such line
        // keep null.
        validFrom: parseValidity(message, /(?:Valid\s+From|Begin\s+Time):\s*([^\r\n]+)/i),
        // A Watch carries no end label, so fall back to its per-day storm outlook;
        // a non-cancelled K-index Alert falls back to its synoptic period end on the
        // Threshold Reached UTC date. A stated label always wins over derivation.
        validTo:
          parseValidity(message, /(?:Valid\s+To|Now\s+Valid\s+Until|End\s+Time):\s*([^\r\n]+)/i) ??
          parsePredictedDayEnd(message, issueDatetime) ??
          (!cancelled && productType === 'Alert' ? parseSynopticPeriodEnd(message) : null),
      };
    });
  }
}

// ── Init / accessor ─────────────────────────────────────────────────────────

let _service: SpaceWeatherService | undefined;

/** Initialize the SpaceWeatherService singleton. Call once in setup(). */
export function initSpaceWeatherService(config: AppConfig, storage: StorageService): void {
  _service = new SpaceWeatherService(config, storage);
}

/** Access the initialized SpaceWeatherService singleton. */
export function getSpaceWeatherService(): SpaceWeatherService {
  if (!_service)
    throw new Error(
      'SpaceWeatherService not initialized — call initSpaceWeatherService() in setup()',
    );
  return _service;
}
