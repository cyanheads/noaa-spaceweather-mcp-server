/**
 * @fileoverview Domain types for NOAA Space Weather Prediction Center feeds.
 * @module services/space-weather/types
 */

/**
 * Declared failure reasons every tool's `errors[]` exposes for an upstream feed failure.
 * Splits on whether retrying can help: `feed_unavailable` is transient, `feed_moved` is
 * permanent (4xx/501/unfollowable redirect or a body not in its documented shape).
 */
export type FeedFailureReason = 'feed_unavailable' | 'feed_moved';

// ── NOAA Scale types ───────────────────────────────────────────────────────

/**
 * A single NOAA storm scale entry (R, S, or G) for one period.
 *
 * SWPC publishes the latest observed R/S/G levels and forecasts G levels and R/S
 * probabilities. A null level means no usable level was issued. Zero is an observed
 * or forecast level in its own right.
 */
export interface NoaaScaleEntry {
  /** Storm scale category: R (radio blackout), S (solar radiation), G (geomagnetic). */
  category: 'R' | 'S' | 'G';
  /**
   * Probability of a major event (%), or null when upstream issued none. R only —
   * SWPC's `MajorProb`, the chance of R3 or greater.
   */
  majorProb: number | null;
  /**
   * Probability of a minor event (%), or null when upstream issued none. Carries
   * SWPC's `MinorProb` for R (R1–R2) and its single `Prob` for S (S1 or greater)
   * and G.
   */
  minorProb: number | null;
  /**
   * Storm scale level, a whole number 0–5, or null when upstream issues no usable level
   * for this period.
   */
  scale: number | null;
  /**
   * Human-readable descriptor, e.g. "moderate"; SWPC's literal "none" at level 0.
   * Null when upstream issues no level for this period.
   */
  text: string | null;
}

/** NOAA storm scales for one period. */
export interface NoaaScalesPeriod {
  /** Date string for this period, e.g. "2026-06-04". */
  date: string;
  /** Geomagnetic storm scale (G). */
  G: NoaaScaleEntry;
  /**
   * The period's `date` and `time` as one explicit ISO 8601 UTC instant, e.g.
   * "2026-06-04T15:00:00Z". Empty string when the feed omits either half.
   */
  observedAt: string;
  /** Radio blackout scale (R). */
  R: NoaaScaleEntry;
  /** Solar radiation storm scale (S). */
  S: NoaaScaleEntry;
  /** UTC time stamp, e.g. "15:00:00". */
  time: string;
}

/** All NOAA storm scale periods from the feed. */
export interface NoaaScalesData {
  /**
   * SWPC's 3-day forecast (keys "1", "2", "3"), oldest first. The series opens on
   * today — key "1" repeats key "0"'s `DateStamp` — and runs through the next two
   * UTC days.
   */
  forecast: NoaaScalesPeriod[];
  /** Latest observed R/S/G levels (key "0"). */
  today: NoaaScalesPeriod;
  /**
   * Rolling 24-hour observed R/S/G maxima (key "-1"), or null when the key is absent.
   * The date stamp and feed generation clock do not identify the window boundaries
   * or when a maximum was observed.
   */
  yesterday: NoaaScalesPeriod | null;
}

// ── Forecast Discussion types ──────────────────────────────────────────────

/** One topic section of the SWPC Forecast Discussion product. */
export interface ForecastDiscussionSection {
  /**
   * Forecast text for the next three days, from the section's ".Forecast..." block.
   * Null when the section carries no such block.
   */
  forecast: string | null;
  /**
   * Past-24-hour summary, from the section's ".24 hr Summary..." block. Null when
   * the block carries no text.
   */
  summary: string | null;
  /** Section heading, e.g. "Solar Activity", "Geospace". */
  topic: string;
}

/**
 * The SWPC Forecast Discussion — the forecaster-written narrative behind the storm
 * scales. Parsed from the `/text/discussion.txt` product.
 */
export interface ForecastDiscussion {
  /**
   * Issue time as ISO 8601 UTC, from the product's ":Issued:" line. Falls back to
   * that line's raw text when it does not match the SWPC datetime shape, and is null
   * when the product carries no such line at all — a body with topic sections but no
   * issue line still parses, and there is nothing to derive a time from. HTTP
   * `Last-Modified` is not issuance time and is never read for this.
   */
  issued: string | null;
  /** One entry per topic section, in product order. */
  sections: ForecastDiscussionSection[];
}

// ── Kp index types ─────────────────────────────────────────────────────────

/** SWPC feed an observed 3-hour Kp bin came from. */
export type KpObservationSource = 'noaa-planetary-k-index' | 'daily-geomagnetic-indices';

/** Fields every observed Kp bin carries, with or without a Kp value. */
interface KpObservationBin {
  /** Running mean of geomagnetic activity. */
  aRunning: number | null;
  /** SWPC feed this observed bin came from. */
  source: KpObservationSource;
  /** Number of stations contributing. */
  stationCount: number | null;
  /** ISO 8601 time tag for the start of the 3-hour interval. */
  timeTag: string;
}

/** An observed Kp bin the feed gave a value for. */
export interface MeasuredKpObservation extends KpObservationBin {
  /** Aurora latitude guidance for this Kp level, e.g. "Aurora possible to ~55°". */
  auroraLatitude: string;
  /** Corresponding NOAA G-scale level (0–5). */
  gScale: number;
  /** Kp value 0–9; 0 is a measured quiet bin. */
  kp: number;
}

/**
 * An observed Kp bin the feed carried no value for: the Kp was absent, null,
 * unparseable, a bare `NaN` token, or the -9999 / -1.00 fill. Nothing is derived from it.
 */
export interface UnavailableKpObservation extends KpObservationBin {
  auroraLatitude: null;
  gScale: null;
  kp: null;
}

/** One observed Kp bin, discriminated on whether `kp` carries a value. */
export type KpObservation = MeasuredKpObservation | UnavailableKpObservation;

/**
 * One provisional 1-minute estimated planetary Kp reading from
 * `/json/planetary_k_index_1m.json`. Provisional — the official planetary Kp is the
 * completed 3-hour bin, and this reading is distinct from the forecast feed's
 * `"estimated"` 3-hour projection for the bin in progress.
 */
export interface KpEstimated1mObservation {
  /** Provisional 1-minute estimated Kp value (0–9, in thirds). */
  estimatedKp: number;
  /** NOAA G-scale level (0–5) derived from `estimatedKp` via `kpToGScale`. */
  gScale: number;
  /** ISO 8601 UTC observation time. */
  timeTag: string;
}

/**
 * Best-effort read of SWPC's 1-minute estimated Kp feed: the newest usable reading,
 * `empty` when the feed answered in shape with no usable reading, or `unavailable`
 * with the declared failure reason (`feed_unavailable` vs `feed_moved`).
 */
export type KpEstimated1mResult =
  | { status: 'available'; observation: KpEstimated1mObservation }
  | { status: 'empty' }
  | { status: 'unavailable'; reason: FeedFailureReason };

/**
 * Best-effort read of SWPC's 30-day Daily Geomagnetic Data text product
 * (`/text/daily-geomagnetic-indices.txt`): 3-hour planetary Kp bins oldest-first, or
 * `unavailable` with the declared failure reason so callers keep the ~7-day JSON series.
 */
export type KpDailyIndicesResult =
  | { status: 'available'; observations: KpObservation[] }
  | { status: 'unavailable'; reason: FeedFailureReason };

/** One UTC day in SWPC's weekly 27-day Space Weather Outlook Table. */
export interface KpOutlookDay {
  /** Predicted planetary A index (non-negative integer). */
  apIndex: number;
  /** UTC calendar date, e.g. "2026-12-07". */
  date: string;
  /** Predicted 10.7 cm solar radio flux in sfu (non-negative integer). */
  f107Sfu: number;
  /** NOAA G-scale level (0–5) derived from `largestKp` via `kpToGScale`. */
  gScale: number;
  /** Predicted daily largest whole-number Kp (0–9). */
  largestKp: number;
}

/**
 * SWPC's weekly 27-day Space Weather Outlook Table (`/text/27-day-outlook.txt`).
 * Published weekly with 27 inclusive UTC rows starting on its issue day, returned
 * as published (past dates included).
 */
export interface KpOutlook {
  /** Daily outlook rows in product order. */
  days: KpOutlookDay[];
  /**
   * Issue time as ISO 8601 UTC from the `:Issued:` directive; raw trimmed text when
   * unparseable, or null when the directive is absent.
   */
  issued: string | null;
}

/** One Kp forecast point. */
export interface KpForecast {
  /** Forecasted Kp value; null when the feed carried none for the bin. */
  kp: number | null;
  /** NOAA scale string, e.g. "G1", or null when not available. */
  noaaScale: string | null;
  /** "observed" or "predicted". */
  observed: string;
  /** ISO 8601 time tag. */
  timeTag: string;
}

// ── Aurora / OVATION types ─────────────────────────────────────────────────

/** OVATION aurora forecast metadata. */
export interface AuroraForecastMeta {
  /** Forecast valid time, e.g. "2026-06-04T15:02:00Z". */
  forecastTime: string;
  /** Observation time, e.g. "2026-06-04T14:32:00Z". */
  observationTime: string;
}

/** Aurora probability for a single grid cell. */
export interface AuroraGridPoint {
  /** Aurora probability 0–100. */
  auroraPercent: number;
  /** Latitude −90–90. */
  latitude: number;
  /** Longitude −179–180: the feed's 0–359 normalized, so there is a 180 column and no −180 one. */
  longitude: number;
}

/** Full OVATION aurora forecast. */
export interface AuroraForecastData {
  /** Grid of aurora probability points (1° resolution). */
  grid: AuroraGridPoint[];
  meta: AuroraForecastMeta;
}

// ── Solar wind types ───────────────────────────────────────────────────────

/**
 * One real-time plasma measurement from the spacecraft SWPC currently flags as
 * active in the RTSW feed. Records are ordered oldest-first.
 */
export interface SolarWindPlasma {
  /** Proton density in particles/cm³. Null when missing. */
  densityPerCm3: number | null;
  /**
   * Reporting spacecraft as named by the feed, e.g. "SOLAR1", "ACE", "IMAP".
   * Upstream controls this set, so it is an open string rather than a union.
   */
  source: string;
  /** Solar wind speed in km/s. Null when missing. */
  speedKmS: number | null;
  /** Proton temperature in Kelvin. Null when missing. */
  temperatureK: number | null;
  /** ISO 8601 time tag. */
  timeTag: string;
}

/**
 * One real-time magnetic field measurement from the spacecraft SWPC currently
 * flags as active in the RTSW feed. Records are ordered oldest-first.
 */
export interface SolarWindMag {
  /** Total field magnitude Bt (nT). Null when missing. */
  bt: number | null;
  /** Bx component in GSM coordinates (nT). Null when missing. */
  bxGsm: number | null;
  /** By component in GSM coordinates (nT). Null when missing. */
  byGsm: number | null;
  /** Bz component in GSM coordinates (nT). Null when missing. */
  bzGsm: number | null;
  /**
   * Reporting spacecraft as named by the feed, e.g. "SOLAR1", "ACE", "IMAP".
   * Upstream controls this set, so it is an open string rather than a union.
   */
  source: string;
  /** ISO 8601 time tag. */
  timeTag: string;
}

// ── Solar activity types ───────────────────────────────────────────────────

/** One GOES X-ray flux reading; a feed record without a finite flux is not one. */
export interface XrayFlux {
  /** Energy band descriptor. */
  energy: string;
  /** Flux in W/m² (the "0.1-0.8nm" long channel); finite, zero and negative included. */
  fluxWm2: number;
  /** Satellite number. */
  satellite: number;
  /** ISO 8601 time tag. */
  timeTag: string;
}

/**
 * One discrete GOES X-ray flare event.
 *
 * Every class is read from the feed, never derived: SWPC publishes `begin_class`,
 * `max_class`, and `end_class` with their magnitudes already stated. The record is
 * published at onset — `time_tag` equals `begin_time` on every record — so a flare
 * still in progress has no decay time or class yet and both read null. SWPC also
 * publishes some completed flares with `max_time`, `max_class`, and `max_xrlong` all
 * null; the peak fields carry those nulls rather than an invented peak.
 *
 * The feed's `max_ratio` / `max_ratio_time` are not mapped, and neither is
 * `current_int_xrlong`: it is an *integrated* flux running about four decades above
 * the peak, so reading it as a peak or a class would misreport the flare by orders
 * of magnitude.
 */
export interface XrayFlare {
  /** GOES class with magnitude at onset, e.g. "B4.2". */
  beginClass: string;
  /** ISO 8601 UTC onset time. */
  beginTime: string;
  /** GOES class with magnitude at decay; null while the flare is still in progress. */
  endClass: string | null;
  /** ISO 8601 UTC decay time; null while the flare is still in progress. */
  endTime: string | null;
  /**
   * Peak GOES class with magnitude, e.g. "M5.2" — SWPC's `max_class`, as published;
   * null when SWPC recorded no peak.
   */
  maxClass: string | null;
  /** ISO 8601 UTC time of peak flux; null when SWPC recorded no peak. */
  maxTime: string | null;
  /**
   * Peak long-channel (0.1–0.8 nm) flux in W/m² — SWPC's `max_xrlong`; null when SWPC
   * recorded no peak.
   */
  peakFluxWm2: number | null;
  /** GOES satellite number the record came from. */
  satellite: number;
}

/**
 * The NOAA region SWPC's edited events credit one flare to. `unassigned` is SWPC's own
 * edited record naming no region (or records at the same key naming different ones).
 * `not_yet_edited` is not a verdict: the edited feed lags the flare feed by hours, so a
 * flare with no edited record yet can still be credited later.
 */
export type FlareSourceRegion =
  { status: 'assigned'; region: number } | { status: 'unassigned' } | { status: 'not_yet_edited' };

/**
 * Flare source-region attribution read from SWPC's edited-events feed: a lookup when the
 * feed answered in its documented shape, otherwise the declared reason it did not —
 * `feed_unavailable` for a failure that clears on its own (5xx, 429, timeout, an HTML or
 * unparseable body), `feed_moved` for a permanent 4xx or a body not in the documented
 * shape, which no retry fixes.
 */
export type FlareRegionAttribution =
  | {
      status: 'available';
      /** Attribute one flare by its own satellite's edited record for its onset minute. */
      regionOf: (flare: Pick<XrayFlare, 'beginTime' | 'satellite'>) => FlareSourceRegion;
    }
  | { status: 'unavailable'; reason: FeedFailureReason };

/**
 * One daily F10.7 solar radio flux report, measured at 2800 MHz by the Penticton
 * Radio Observatory (NRC Canada).
 *
 * The feed carries three reports per UTC day (Morning, Noon, Afternoon) and only
 * the Noon record carries a 90-day mean — it is also the value SWPC's own one-value
 * summary product reports for the day. The observation can be up to ~24 h old, so
 * `observedTime` rides with the value rather than being read as "now".
 */
export interface F107Observation {
  /** 10.7 cm solar radio flux in solar flux units (sfu). */
  fluxSfu: number;
  /** 90-day mean flux in sfu; null when the selected record carries none. */
  ninetyDayMeanSfu: number | null;
  /** ISO 8601 UTC observation time, normalized from the feed's Z-less tag. */
  observedTime: string;
  /** Which of the three daily reports this is: "Morning", "Noon", or "Afternoon". */
  reportingSchedule: string;
}

/**
 * Active solar region (NOAA active region).
 *
 * The four probability fields cover the UTC day *after* {@link SolarRegion.observedDate},
 * not that date: SWPC heads the block "Region Flare Probabilities for <day+1>" over a
 * `:Reg_Prob: <day>` table, and the JSON feed's `observed_date` is the `:Reg_Prob:`
 * date. Read alongside `observedDate` in the same record, they otherwise look like
 * same-day figures.
 *
 * The three flare counts are the opposite: same-day tallies of the flares SWPC
 * attributed to this region on `observedDate` itself, updated during the day.
 *
 * A spotless region (plage) arrives with `area`, `spot_class`, `number_spots`, and
 * `mag_class` all null together: `areaMillionths` is null, and the morphology fields
 * read `''` / 0 / `''`.
 *
 * A probability SWPC did not publish is null, never 0: a 0 is a forecast.
 */
export interface SolarRegion {
  /**
   * Sunspot area in millionths of the solar hemisphere; null for a spotless region.
   */
  areaMillionths: number | null;
  /** C-class flares SWPC attributed to this region on `observedDate`. */
  cFlareCount: number;
  /** C-class flare probability (%), for the UTC day after `observedDate`; null when unpublished. */
  cFlareProbability: number | null;
  /** ISO 8601 UTC time SWPC first recorded this region. */
  firstObserved: string;
  /** Heliographic latitude, e.g. "N17". */
  latitude: string;
  /** Heliographic location, e.g. "N17E47". */
  location: string;
  /** Magnetic class; empty for a spotless region. */
  magClass: string;
  /** M-class flares SWPC attributed to this region on `observedDate`. */
  mFlareCount: number;
  /** M-class flare probability (%), for the UTC day after `observedDate`; null when unpublished. */
  mFlareProbability: number | null;
  /** Number of sunspots; 0 for a spotless region. */
  numberSpots: number;
  /** UTC observation date; the probability fields cover the following day. */
  observedDate: string;
  /** Proton event probability (%), for the UTC day after `observedDate`; null when unpublished. */
  protonProbability: number | null;
  /** NOAA active region number. */
  region: number;
  /** Spot classification; empty for a spotless region. */
  spotClass: string;
  /** X-class flares SWPC attributed to this region on `observedDate`. */
  xFlareCount: number;
  /** X-class flare probability (%), for the UTC day after `observedDate`; null when unpublished. */
  xFlareProbability: number | null;
}

/** One SWPC archive row supplies both outlooks. No eligible row yields null and []. */
export interface SolarForecast {
  /** SWPC's 24-hour PCAF text, null when absent. The archive gives no exact issue time. */
  polarCapAbsorption: string | null;
  /** The three UTC days following the archive date. */
  probabilities: SolarProbabilities[];
}

/**
 * Flare probability forecast for one day. Each probability is exposed under both
 * a legacy date-specific name (`*1Day`) and a date-neutral alias — the latter
 * reads correctly for every forecast date, not just day one (#16). The two
 * always carry the same value, null included: a probability SWPC did not publish
 * is null, never 0.
 */
export interface SolarProbabilities {
  /** Probability of a C-class flare (%). */
  cClass1Day: number | null;
  /** Probability of a C-class flare (%). Date-neutral alias of cClass1Day. */
  cClassProbability: number | null;
  /** Forecast date. */
  date: string;
  /** Probability of an M-class flare (%). */
  mClass1Day: number | null;
  /** Probability of an M-class flare (%). Date-neutral alias of mClass1Day. */
  mClassProbability: number | null;
  /** Probability of a ≥10 MeV proton event (%). Date-neutral alias of protons1Day. */
  protonEventProbability: number | null;
  /** Probability of ≥10 MeV proton event (%). */
  protons1Day: number | null;
  /** Probability of an X-class flare (%). */
  xClass1Day: number | null;
  /** Probability of an X-class flare (%). Date-neutral alias of xClass1Day. */
  xClassProbability: number | null;
}

/** One integral proton flux reading from GOES; a feed record without a finite flux is not one. */
export interface ProtonFlux {
  /** Energy channel, e.g. ">=10 MeV". */
  energy: string;
  /** Flux in particle flux units (pfu); finite. */
  fluxPfu: number;
  /** Satellite number. */
  satellite: number;
  /** ISO 8601 time tag. */
  timeTag: string;
}

/** Rolling span selector for the GOES primary ≥2 MeV integral electron feeds. */
export type ElectronFeedSpan = '1-day' | '3-day' | '7-day';

/**
 * One integral electron flux reading from GOES (≥2 MeV channel), ordered oldest-first.
 * Records without a finite non-negative flux (null, repaired `NaN`/`Infinity`, `-9999`,
 * or negative fills) are excluded by the service.
 */
export interface ElectronFlux {
  /** Energy channel, e.g. ">=2 MeV". */
  energy: string;
  /** Flux in particle flux units (pfu); finite and ≥ 0. */
  fluxPfu: number;
  /** Satellite number. */
  satellite: number;
  /** ISO 8601 UTC time tag. */
  timeTag: string;
}

// ── Alert types ────────────────────────────────────────────────────────────

/** Storm levels printed in SWPC Watch outlooks, including explicitly quiet days. */
export const WATCH_LEVELS = ['G1', 'G2', 'G3', 'G4', 'G5', 'None'] as const;

/** Parsed SWPC alert/watch/warning. */
export interface SpaceWeatherAlert {
  /**
   * True when this record is a cancellation notice ("CANCEL WARNING:" / "CANCEL WATCH:" /
   * "CANCEL ALERT:" headline) rather than a product in force. SWPC cancels by issuing a
   * new record under the same message code, so this is per-record: the same code cycles
   * between in-force and cancelled. "EXTENDED"/"CONTINUED" records are still in force and
   * are not cancellations.
   */
  cancelled: boolean;
  /**
   * The issue time a cancellation restates for its target ("Original Issue Time:"), as
   * ISO 8601 UTC; null on every other record. SWPC reuses a serial within a message
   * code on a corrected reissue, so this is what disambiguates which record
   * {@link SpaceWeatherAlert.cancelsSerialNumber} names.
   */
  cancelsOriginalIssueDatetime: string | null;
  /**
   * The serial this record cancels ("Cancel Serial Number:"); null when it cancels
   * nothing. Resolves against {@link SpaceWeatherAlert.serialNumber} under this
   * record's own {@link SpaceWeatherAlert.messageCode} — serials are per-code counters,
   * not global identifiers. Extension and continuation links never populate this.
   */
  cancelsSerialNumber: string | null;
  /**
   * The serial of the predecessor this record replaces: "Continuation of Serial Number:" on
   * a "CONTINUED ALERT:" record, "Extension to Serial Number:" on an "EXTENDED WARNING:"
   * record. Null when no link is stated; either line under any other headline counts for
   * nothing. Like {@link SpaceWeatherAlert.cancelsSerialNumber}, it resolves against
   * {@link SpaceWeatherAlert.serialNumber} under this record's own message code.
   */
  continuesSerialNumber: string | null;
  /** ISO 8601 issue datetime. */
  issueDatetime: string;
  /**
   * NOAA scale level 0–5, read from the scale stated in the message body. 0 means the
   * product states no NOAA scale (K4 warnings sit below the G-scale; radio-burst and
   * electron-flux alerts sit outside the scales) — it is not a severity of zero.
   */
  level: number;
  /** Full plain-text message body. */
  message: string;
  /**
   * Full SWPC "Space Weather Message Code" parsed from the message body, e.g.
   * "WARK04", "ALTEF3". Falls back to the short feed ID when the body carries no
   * message-code line.
   */
  messageCode: string;
  /**
   * NOAA scale the body states, e.g. "G1", "R2", "S1"; null when the product states
   * none. Carries the scale letter that the numeric level alone cannot.
   */
  noaaScale: string | null;
  /**
   * Short phenomenon derived from the body's NOAA scale letter, falling back to the
   * message code, e.g. "Geomagnetic", "Radio Blackout", "Solar Radiation".
   */
  phenomenon: string;
  /** UTC Watch dates in bulletin order. Null levels were unreadable, distinct from quiet days. */
  predictedDays: { date: string; level: (typeof WATCH_LEVELS)[number] | null }[];
  /** Short SWPC feed product ID, e.g. "K04W", "EF3A". See messageCode for the full code. */
  productId: string;
  /** Product type derived from the code prefix. */
  productType: 'Warning' | 'Watch' | 'Alert' | 'Summary' | 'Other';
  /**
   * The record's own "Serial Number:" value; null when the body carries no such line.
   * A per-message-code counter, not a globally unique ID — it repeats across codes and
   * within one code on a corrected reissue. It is the key the "Cancel Serial Number:",
   * "Extension to Serial Number:", and "Continuation of Serial Number:" links point at.
   */
  serialNumber: string | null;
  /**
   * True when the body carries the "THIS SUPERSEDES ANY/ALL PRIOR WATCHES IN EFFECT"
   * line — a claim over every earlier record carrying it, not just others under the same
   * message code. A cancellation does not carry the line; it removes its named target
   * through {@link SpaceWeatherAlert.cancelsSerialNumber} instead.
   */
  supersedes: boolean;
  /** ISO 8601 UTC crossing stated by this record, or null without a usable threshold line. */
  thresholdReachedAt: string | null;
  /** Validity-window start as ISO 8601 UTC ("Valid From"/"Begin Time" line), null if absent. */
  validFrom: string | null;
  /**
   * Validity-window end as ISO 8601 UTC, null when nothing in the body states or implies
   * one. Read from a "Valid To" / "Now Valid Until" / "End Time" label when the product
   * carries one. A Watch carries none, so its end is derived from the "Highest Storm
   * Level Predicted by Day:" list instead: the end of the last listed UTC day whose
   * level is G1–G5 (a trailing None day forecasts quiet rather than extending
   * coverage), with the year taken from `issueDatetime`. A cancellation's "Cancelled
   * Level Predicted:" list is a different header and yields nothing. A non-cancelled
   * K-index Alert (`ALTK0n`) carries no end label either, so its end is derived from its
   * "Synoptic Period:" (`HHMM-HHMM`, optional trailing `UTC`; `2400` rolls to `00:00:00Z`
   * the next UTC day) on the UTC date of "Threshold Reached:".
   */
  validTo: string | null;
}
