/**
 * @fileoverview The headline Kp both Kp-reading tools report: the latest observed
 * bin with a value, plus the time tags of the bins the feed left without one, and
 * the rendering of those tags.
 * @module services/space-weather/kp-headline
 */

import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import type {
  FeedFailureReason,
  KpEstimated1mResult,
  KpObservation,
  MeasuredKpObservation,
} from './types.js';

/** Render upstream time tags as one comma-separated, Markdown-inert run. */
export function timeTagList(tags: readonly string[]): string {
  return tags.map((tag) => escapeMarkdownInline(tag)).join(', ');
}

/** Headline Kp fields; the four scalars are null together when no bin has a value. */
export interface KpHeadline {
  auroraLatitude: string | null;
  currentGScale: number | null;
  currentKp: number | null;
  /** Start of the 3-hour bin `currentKp` was measured in. */
  currentKpTimeTag: string | null;
  /** Time tags of the bins without a Kp value, oldest first. */
  kpUnavailableBins: string[];
}

/** Provisional 1-minute estimated Kp fields; all three are null together when unavailable. */
export interface KpEstimated1mFields {
  estimatedGScale: number | null;
  estimatedKp: number | null;
  estimatedKpTimeTag: string | null;
}

const ESTIMATED_KP_UNAVAILABLE: Record<FeedFailureReason, string> = {
  feed_unavailable:
    "Provisional 1-minute estimated Kp is unavailable: SWPC's 1-minute Kp feed failed or timed out. Retry in 30–60 seconds.",
  feed_moved:
    "Provisional 1-minute estimated Kp is unavailable: SWPC's 1-minute Kp feed no longer answers at its path or in its documented shape. Retrying will not help.",
};

const ESTIMATED_KP_EMPTY =
  "Provisional 1-minute estimated Kp is unavailable: SWPC's 1-minute Kp feed returned no usable readings.";

/**
 * Project the 1-minute estimated Kp service result onto the three output fields shared
 * by both Kp-reading tools, plus an enrichment notice when unavailable or empty.
 */
export function kpEstimated1mFields(result: KpEstimated1mResult): {
  fields: KpEstimated1mFields;
  notice: string | null;
} {
  if (result.status === 'available') {
    return {
      fields: {
        estimatedKp: result.observation.estimatedKp,
        estimatedKpTimeTag: result.observation.timeTag,
        estimatedGScale: result.observation.gScale,
      },
      notice: null,
    };
  }
  return {
    fields: {
      estimatedKp: null,
      estimatedKpTimeTag: null,
      estimatedGScale: null,
    },
    notice:
      result.status === 'empty' ? ESTIMATED_KP_EMPTY : ESTIMATED_KP_UNAVAILABLE[result.reason],
  };
}

/** Render the provisional 1-minute estimated Kp line; each field renders on its own. */
export function formatEstimatedKpLine(fields: KpEstimated1mFields): string {
  return [
    `**1-min Estimated Kp (provisional):** ${fields.estimatedKp ?? 'unavailable'}`,
    fields.estimatedGScale === null ? '' : ` (G${fields.estimatedGScale})`,
    fields.estimatedKpTimeTag === null
      ? ''
      : `, at ${escapeMarkdownInline(fields.estimatedKpTimeTag)}`,
  ].join('');
}

/**
 * Split observed bins (oldest first, as SWPC serves them) into the bins with a Kp
 * value and the time tags of those without, and take the headline from the latest
 * bin with a value — so a trailing gap leaves the last measurement standing instead
 * of reading as Kp 0. The caller scopes `bins` to its window first.
 */
export function kpHeadline(bins: readonly KpObservation[]): {
  headline: KpHeadline;
  measured: MeasuredKpObservation[];
} {
  const measured: MeasuredKpObservation[] = [];
  const kpUnavailableBins: string[] = [];
  for (const bin of bins) {
    if (bin.kp === null) kpUnavailableBins.push(bin.timeTag);
    else measured.push(bin);
  }
  const latest = measured.at(-1);
  return {
    measured,
    headline: {
      currentKp: latest?.kp ?? null,
      currentGScale: latest?.gScale ?? null,
      auroraLatitude: latest?.auroraLatitude ?? null,
      currentKpTimeTag: latest?.timeTag ?? null,
      kpUnavailableBins,
    },
  };
}
