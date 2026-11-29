/**
 * @fileoverview The headline Kp both Kp-reading tools report: the latest observed
 * bin with a value, plus the time tags of the bins the feed left without one, and
 * the rendering of those tags.
 * @module services/space-weather/kp-headline
 */

import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import type { KpObservation, MeasuredKpObservation } from './types.js';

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
