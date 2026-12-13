/**
 * @fileoverview Tests for the shared Kp headline pick (#55): the latest observed bin
 * with a value heads both Kp-reading tools, and every bin without one is listed.
 * @module tests/services/kp-headline.test
 */

import { describe, expect, it } from 'vitest';
import {
  formatEstimatedKpLine,
  kpEstimated1mFields,
  kpHeadline,
} from '@/services/space-weather/kp-headline.js';
import type { KpObservation } from '@/services/space-weather/types.js';

const QUIET = 'No significant aurora expected at mid-latitudes';

function measured(timeTag: string, kp: number, gScale = 0, auroraLatitude = QUIET): KpObservation {
  return {
    timeTag,
    kp,
    gScale,
    auroraLatitude,
    aRunning: null,
    stationCount: 8,
    source: 'noaa-planetary-k-index',
  };
}

function gap(timeTag: string): KpObservation {
  return {
    timeTag,
    kp: null,
    gScale: null,
    auroraLatitude: null,
    aRunning: null,
    stationCount: null,
    source: 'noaa-planetary-k-index',
  };
}

const NULL_HEADLINE = {
  currentKp: null,
  currentGScale: null,
  auroraLatitude: null,
  currentKpTimeTag: null,
};

describe('kpHeadline', () => {
  it('returns a null headline and no gaps for no bins', () => {
    expect(kpHeadline([])).toEqual({
      measured: [],
      headline: { ...NULL_HEADLINE, kpUnavailableBins: [] },
    });
  });

  it('heads with the latest measured bin past interior and trailing gaps, listing every gap in order', () => {
    const bins = [
      measured('2026-11-29T00:00:00Z', 2),
      gap('2026-11-29T03:00:00Z'),
      measured('2026-11-29T06:00:00Z', 5, 1, 'Aurora possible to ~60° geomagnetic latitude'),
      gap('2026-11-29T09:00:00Z'),
      gap('2026-11-29T12:00:00Z'),
    ];

    const { headline, measured: kept } = kpHeadline(bins);

    expect(headline).toEqual({
      currentKp: 5,
      currentGScale: 1,
      auroraLatitude: 'Aurora possible to ~60° geomagnetic latitude',
      currentKpTimeTag: '2026-11-29T06:00:00Z',
      kpUnavailableBins: ['2026-11-29T03:00:00Z', '2026-11-29T09:00:00Z', '2026-11-29T12:00:00Z'],
    });
    expect(kept.map((bin) => bin.timeTag)).toEqual([
      '2026-11-29T00:00:00Z',
      '2026-11-29T06:00:00Z',
    ]);
  });

  it('returns a null headline when every bin is a gap', () => {
    expect(kpHeadline([gap('2026-11-29T00:00:00Z'), gap('2026-11-29T03:00:00Z')])).toEqual({
      measured: [],
      headline: {
        ...NULL_HEADLINE,
        kpUnavailableBins: ['2026-11-29T00:00:00Z', '2026-11-29T03:00:00Z'],
      },
    });
  });

  it('keeps a measured Kp 0 as the headline value, not as missing', () => {
    expect(
      kpHeadline([measured('2026-11-29T00:00:00Z', 3), measured('2026-11-29T03:00:00Z', 0)]),
    ).toMatchObject({
      headline: {
        currentKp: 0,
        currentGScale: 0,
        auroraLatitude: QUIET,
        currentKpTimeTag: '2026-11-29T03:00:00Z',
        kpUnavailableBins: [],
      },
    });
  });
});

describe('kpEstimated1mFields & formatEstimatedKpLine (#66)', () => {
  it('projects an available reading including quiet Kp 0 with no notice', () => {
    const { fields, notice } = kpEstimated1mFields({
      status: 'available',
      observation: { timeTag: '2026-12-13T17:17:00Z', estimatedKp: 0, gScale: 0 },
    });

    expect(fields).toEqual({
      estimatedKp: 0,
      estimatedKpTimeTag: '2026-12-13T17:17:00Z',
      estimatedGScale: 0,
    });
    expect(notice).toBeNull();
    expect(formatEstimatedKpLine(fields)).toBe(
      '**1-min Estimated Kp (provisional):** 0 (G0), at 2026-12-13T17:17:00Z',
    );
  });

  it('projects an empty feed as all-null fields with an empty-feed notice', () => {
    const { fields, notice } = kpEstimated1mFields({ status: 'empty' });

    expect(fields).toEqual({
      estimatedKp: null,
      estimatedKpTimeTag: null,
      estimatedGScale: null,
    });
    expect(notice).toContain('no usable readings');
    expect(formatEstimatedKpLine(fields)).toBe('**1-min Estimated Kp (provisional):** unavailable');
  });

  it('splits unavailable notices on retryability (feed_unavailable vs feed_moved)', () => {
    const transient = kpEstimated1mFields({ status: 'unavailable', reason: 'feed_unavailable' });
    const permanent = kpEstimated1mFields({ status: 'unavailable', reason: 'feed_moved' });

    expect(transient.fields).toEqual({
      estimatedKp: null,
      estimatedKpTimeTag: null,
      estimatedGScale: null,
    });
    expect(transient.notice).toContain('Retry in 30–60 seconds');
    expect(permanent.notice).toContain('Retrying will not help');
  });

  it('escapes Markdown special characters in estimatedKpTimeTag', () => {
    const line = formatEstimatedKpLine({
      estimatedKp: 4.67,
      estimatedGScale: 1,
      estimatedKpTimeTag: '2026-12-13 [bad](https://example.com)',
    });
    expect(line).toContain('4.67 (G1)');
    expect(line).not.toContain('[bad](https://example.com)');
  });
});
