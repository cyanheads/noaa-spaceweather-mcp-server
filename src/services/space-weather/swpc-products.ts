/**
 * @fileoverview SWPC JSON row identities and mapped fields. Validate before
 * applying channel, spacecraft, date, or reporting-schedule filters.
 * @module services/space-weather/swpc-products
 */

import { z } from '@cyanheads/mcp-ts-core';

/** SWPC's space- and T-separated tags are UTC even when the trailing Z is absent. */
export function normalizeSwpcTime(value: string): string {
  const iso = value.replace(' ', 'T');
  return iso.endsWith('Z') ? iso : `${iso}Z`;
}

const identifier = z.string().refine((value) => value.trim().length > 0);
const timestamp = z.string().transform(normalizeSwpcTime).pipe(z.iso.datetime());
const offsetTimestamp = z.iso.datetime({ offset: true });

/** A missing clock leaves freshness unknown. Keep explicit offsets for the UTC conversion. */
export function swpcInstant(value: string): Date | null {
  const iso = value.replace(' ', 'T');
  const parsed = offsetTimestamp.safeParse(
    /[+-]\d\d:\d\d$/.test(iso) ? iso : normalizeSwpcTime(iso),
  );
  return parsed.success ? new Date(parsed.data) : null;
}

// A malformed measurement does not invalidate a row with a usable identity.
const measurement = z.union([z.number(), z.string()]).nullish().catch(null);
const spacecraft = { time_tag: timestamp, active: z.boolean(), source: identifier };
const region = { observed_date: z.iso.date(), region: z.number() };

const scale = z
  .object({
    // Required and supplementary levels have different rules in getNoaaScales.
    Scale: z.unknown().optional(),
    Text: z.string().nullish().catch(null),
    MajorProb: measurement,
    MinorProb: measurement,
    Prob: measurement,
  })
  .nullish()
  .catch(null);
const period = z
  .object({
    DateStamp: z.string().nullish(),
    TimeStamp: z.string().nullish(),
    G: scale,
    R: scale,
    S: scale,
  })
  .nullish();

/** Accept additional fields and preserve the original keys for missing-period diagnostics. */
export const swpcProducts = {
  scales: z.looseObject({
    '-1': period.catch(null),
    '0': period,
    '1': period,
    '2': period,
    '3': period,
  }),
  aurora: z.object({
    'Forecast Time': z.string().nullish(),
    'Observation Time': z.string().nullish(),
    coordinates: z.unknown(),
  }),
  alert: z.object({
    issue_datetime: timestamp,
    message: identifier,
    product_id: z.string().nullish(),
  }),
  observed: z.object({
    time_tag: timestamp,
    Kp: z.unknown().optional(),
    a_running: measurement,
    station_count: measurement,
  }),
  forecast: z.object({
    time_tag: timestamp,
    kp: z.unknown().optional(),
    observed: identifier,
    noaa_scale: z.string().nullish(),
  }),
  plasma: z.object({
    ...spacecraft,
    proton_density: measurement,
    proton_speed: measurement,
    proton_temperature: measurement,
  }),
  magnetic: z.object({
    ...spacecraft,
    bt: measurement,
    bx_gsm: measurement,
    by_gsm: measurement,
    bz_gsm: measurement,
  }),
  flux: z.object({
    time_tag: timestamp,
    satellite: z.number(),
    energy: identifier,
    flux: measurement,
  }),
  flare: z.object({
    begin_time: timestamp,
    begin_class: identifier,
    satellite: z.number(),
    max_time: timestamp.nullish(),
    end_time: timestamp.nullish(),
    max_class: z.string().nullish(),
    end_class: z.string().nullish(),
    max_xrlong: z.number().nullish(),
  }),
  f107: z.object({
    time_tag: timestamp,
    reporting_schedule: identifier,
    flux: z.number(),
    ninety_day_mean: measurement,
  }),
  region: z.union([
    // An exited region still establishes the archive's most recent date.
    z.object({ ...region, location: z.null() }),
    z.object({
      ...region,
      location: identifier,
      first_date: timestamp,
      area: z.number().nullable(),
      c_xray_events: z.number(),
      m_xray_events: z.number(),
      x_xray_events: z.number(),
      latitude: measurement,
      spot_class: z.string().nullish(),
      mag_class: z.string().nullish(),
      number_spots: z.number().nullish(),
      c_flare_probability: measurement,
      m_flare_probability: measurement,
      x_flare_probability: measurement,
      proton_probability: measurement,
    }),
  ]),
  probabilities: z.object({
    date: z.union([z.iso.date(), timestamp]),
    polar_cap_absorption: z.string().nullish().catch(null),
    c_class_1_day: measurement,
    c_class_2_day: measurement,
    c_class_3_day: measurement,
    m_class_1_day: measurement,
    m_class_2_day: measurement,
    m_class_3_day: measurement,
    x_class_1_day: measurement,
    x_class_2_day: measurement,
    x_class_3_day: measurement,
    '10mev_protons_1_day': measurement,
    '10mev_protons_2_day': measurement,
    '10mev_protons_3_day': measurement,
  }),
};
