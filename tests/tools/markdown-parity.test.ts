/**
 * @fileoverview CommonMark text parity for upstream strings in tool output.
 * @module tests/tools/markdown-parity.test
 */

import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { getAlerts } from '@/mcp-server/tools/definitions/get-alerts.tool.js';
import { getAuroraForecast } from '@/mcp-server/tools/definitions/get-aurora-forecast.tool.js';
import { getConditions } from '@/mcp-server/tools/definitions/get-conditions.tool.js';
import { getHfAbsorption } from '@/mcp-server/tools/definitions/get-hf-absorption.tool.js';
import { getKpIndex } from '@/mcp-server/tools/definitions/get-kp-index.tool.js';
import { getSolarActivity } from '@/mcp-server/tools/definitions/get-solar-activity.tool.js';
import { getSolarWind } from '@/mcp-server/tools/definitions/get-solar-wind.tool.js';

const markdown = new MarkdownIt('commonmark');
type Token = ReturnType<typeof markdown.parse>[number];
const text = 'A*p* [watch](https://example.com) <b>NOAA</b> &copy;';
const multiline = `${text}\n\n\`\`\`\n- retain this line\n  and its indentation\n`;

/** Read the text a CommonMark client sees, retaining hard and soft line breaks. */
function visibleText(tokens: Token[]): string {
  return tokens
    .map((token) => {
      if (token.children) return visibleText(token.children);
      if (token.type === 'softbreak' || token.type === 'hardbreak') return '\n';
      if (token.type === 'text' || token.type === 'code_inline') return token.content;
      if (token.type === 'fence' || token.type === 'code_block') return token.content;
      if (token.block && token.nesting === -1) return '\n';
      return '';
    })
    .join('');
}

/** Assert the raw output remains unchanged while its rendered text stays literal. */
function assertLiteral(
  output: object,
  format: () => readonly { type: string; text?: string }[],
  values: readonly string[],
): void {
  const before = JSON.stringify(output);
  const content = format();
  const tokens = markdown.parse(content.map((block) => block.text ?? '').join('\n'), {});
  const rendered = visibleText(tokens);
  const pending = [...tokens];
  while (pending.length > 0) {
    const token = pending.pop()!;
    expect(['link_open', 'html_inline', 'code_inline', 'fence', 'code_block']).not.toContain(
      token.type,
    );
    if (token.children) pending.push(...token.children);
  }
  for (const value of values) expect(rendered).toContain(value);
  // A repeated body value must not conceal a malformed copy in the heading.
  expect(rendered).not.toContain('heading line\\\n');
  expect(JSON.stringify(output)).toBe(before);
}

describe('upstream text renders literally under CommonMark', () => {
  it.each([
    getSolarActivity,
    getSolarWind,
    getKpIndex,
    getConditions,
    getHfAbsorption,
    getAuroraForecast,
  ])('preserves raw notice text for $name', (definition) => {
    const render = definition.enrichmentTrailer!.notice!.render!;
    const output = { notice: multiline };
    assertLiteral(output, () => [{ type: 'text', text: render(multiline) }], [multiline]);
  });

  it('keeps D-RAP recovery, messages and warnings literal', () => {
    const output = getHfAbsorption.output.parse({
      requestedLatitude: 0,
      requestedLongitude: 0,
      gridLatitude: 1,
      gridLongitude: -2,
      frequencyMHz: 1.5,
      validTime: '2026-12-15T11:52:00Z',
      recoveryTime: `Estimate ${text}`,
      xrayMessage: `X message ${text}`,
      xrayWarning: `X warning ${text}`,
      protonMessage: `P message ${text}`,
      protonWarning: `P warning ${text}`,
    });
    assertLiteral(
      output,
      () => getHfAbsorption.format!(output),
      ['Estimate', 'X message', 'X warning', 'P message', 'P warning'].map(
        (label) => `${label} ${text}`,
      ),
    );
  });

  it('preserves alert metadata and a multiline message containing a fence', () => {
    const output = getAlerts.output.parse({
      alerts: [
        {
          productId: `Product heading line\n${text}`,
          messageCode: text,
          productType: 'Warning',
          level: 1,
          noaaScale: text,
          cancelled: false,
          serialNumber: text,
          phenomenon: text,
          issueDatetime: text,
          validFrom: text,
          validTo: text,
          thresholdReachedAt: '2026-10-24T22:15:00Z',
          predictedDays: [{ date: '2026-10-25', level: 'None' }],
          message: multiline,
        },
      ],
      totalCount: 1,
      activeOnly: true,
      fetchedAt: '2026-10-25T00:00:00Z',
    });
    assertLiteral(output, () => getAlerts.format!(output), [
      `Product heading line\n${text}`,
      multiline,
    ]);
  });

  it('preserves scale descriptions and multiline forecast discussion', () => {
    const level = { scale: 1, label: 'G1', text: `Scale ${text}` };
    const output = getConditions.output.parse({
      observedAt: `Observed heading line\n${text}`,
      currentKp: 5,
      currentGScale: 1,
      auroraLatitude: 'Aurora possible',
      currentKpTimeTag: `Bin ${text}`,
      estimatedKp: 5.33,
      estimatedKpTimeTag: `Est ${text}`,
      estimatedGScale: 1,
      kpUnavailableBins: [`Gap ${text}`],
      yesterday: { date: `Yesterday heading line\n${text}`, G: level, R: level, S: level },
      today: { G: level, R: level, S: level },
      forecast: [],
      summary: text,
      discussion: {
        issued: null,
        sections: [
          { topic: text, summary: `Summary ${multiline}`, forecast: `Forecast ${multiline}` },
        ],
      },
    });
    assertLiteral(output, () => getConditions.format!(output), [
      `Observed heading line\n${text}`,
      `Bin ${text}`,
      `Est ${text}`,
      `Gap ${text}`,
      `Yesterday heading line\n${text}`,
      `Scale ${text}`,
      `Summary ${multiline}`,
      `Forecast ${multiline}`,
    ]);
  });

  it('preserves Kp forecast labels supplied by the feed', () => {
    const output = getKpIndex.output.parse({
      observed: [
        {
          timeTag: `Obs ${text}`,
          kp: 5,
          gScale: 1,
          gLabel: 'G1',
          auroraLatitude: 'Aurora possible',
          source: 'noaa-planetary-k-index',
        },
      ],
      forecast: [
        {
          timeTag: '2026-10-25T00:00:00Z',
          kp: 5,
          observed: `Observed ${text}`,
          noaaScale: `Scale ${text}`,
          gScale: 1,
          gLabel: 'G1',
        },
      ],
      currentKp: 5,
      currentGScale: 1,
      auroraLatitude: 'Aurora possible',
      currentKpTimeTag: `Bin ${text}`,
      estimatedKp: 5.33,
      estimatedKpTimeTag: `Est ${text}`,
      estimatedGScale: 1,
      kpUnavailableBins: [`Gap ${text}`],
      forecastUnavailableBins: [`Forecast gap ${text}`],
      observedCount: 1,
      outlook: {
        issued: `Issued ${text}`,
        days: [
          {
            date: `Date ${text}`,
            largestKp: 5,
            gScale: 1,
            apIndex: 20,
            f107Sfu: 120,
          },
        ],
      },
    });
    assertLiteral(output, () => getKpIndex.format!(output), [
      `Obs ${text}`,
      `Observed ${text}`,
      `Scale ${text}`,
      `Bin ${text}`,
      `Est ${text}`,
      `Gap ${text}`,
      `Forecast gap ${text}`,
      `Issued ${text}`,
      `Date ${text}`,
    ]);
  });

  it('preserves OVATION time strings', () => {
    const output = getAuroraForecast.output.parse({
      observationTime: `Observation ${text}`,
      forecastTime: `Forecast ${text}`,
      localLookup: null,
      gridPointCount: 1,
      topAuroraPercent: 10,
      topAuroraRegion: '67°N, 20°W',
    });
    assertLiteral(output, () => getAuroraForecast.format!(output), [
      `Observation ${text}`,
      `Forecast ${text}`,
    ]);
  });

  it('preserves solar flare, proton, radio-flux and region text', () => {
    const output = getSolarActivity.output.parse({
      latestXray: null,
      recentXray: [],
      recentFlares: [
        {
          beginTime: text,
          maxTime: text,
          endTime: text,
          beginClass: text,
          maxClass: `Peak ${text}`,
          endClass: text,
          peakFluxWm2: 0.00001,
          rScale: 1,
          satellite: 18,
        },
      ],
      f107: {
        observedTime: text,
        fluxSfu: 100,
        ninetyDayMeanSfu: null,
        reportingSchedule: `Report ${text}`,
      },
      probabilities: [],
      polarCapAbsorption: `Polar ${text}`,
      latestProton: { timeTag: text, fluxPfu: 10, sScale: 1, energy: `Energy ${text}` },
      latestElectron: {
        timeTag: `ElectronTime ${text}`,
        fluxPfu: 1212.1,
        energy: `Electron ${text}`,
        satellite: 19,
        alertThresholdPfu: 1000,
      },
      electronWindow: {
        firstReading: `FirstReading ${text}`,
        lastReading: `LastReading ${text}`,
        observedMinutes: 15,
        gapMinutes: 5,
        maxPfu: 4681.1,
        maxTime: `MaxTime ${text}`,
        minutesAbove1000: 15,
        firstAbove1000: `FirstAbove ${text}`,
        lastAbove1000: `LastAbove ${text}`,
      },
      sScale: 1,
      sScaleText: 'S1 minor radiation storm',
      activeRegions: [
        {
          region: 1,
          location: `Location ${text}`,
          latitude: text,
          spotClass: text,
          magClass: text,
          numberSpots: 1,
          areaMillionths: 1,
          firstObserved: text,
          observedDate: text,
          cFlareCount: 0,
          mFlareCount: 0,
          xFlareCount: 0,
          cFlareProbability: 0,
          mFlareProbability: 0,
          xFlareProbability: 0,
          protonProbability: 0,
        },
      ],
      fetchedAt: '2026-10-25T00:00:00Z',
    });
    assertLiteral(output, () => getSolarActivity.format!(output), [
      `Peak ${text}`,
      `Report ${text}`,
      `Polar ${text}`,
      `FirstReading ${text}`,
      `LastReading ${text}`,
      `Energy ${text}`,
      `ElectronTime ${text}`,
      `Electron ${text}`,
      `MaxTime ${text}`,
      `FirstAbove ${text}`,
      `LastAbove ${text}`,
      `Location ${text}`,
    ]);
  });

  it('preserves spacecraft identifiers in solar wind records', () => {
    const plasma = {
      timeTag: '2026-10-25T00:00:00Z',
      source: `Plasma heading line\n${text}`,
      densityPerCm3: 1,
      speedKmS: 400,
      temperatureK: 10000,
    };
    const mag = {
      timeTag: '2026-10-25T00:00:00Z',
      source: `Mag ${text}`,
      bxGsm: 1,
      byGsm: 2,
      bzGsm: -3,
      bt: 4,
    };
    const output = getSolarWind.output.parse({
      plasma: [plasma],
      mag: [mag],
      latestPlasma: plasma,
      latestMag: mag,
      bzStatus: 'Southward',
      plasmaCount: 1,
      magCount: 1,
      bzMinInWindow: -3,
      bzMinTimeTag: null,
      bzSouthMinutesInWindow: 1,
      bzMinutesInWindow: 1,
      plasmaWindowStart: `Plasma start ${text}`,
      magWindowStart: `Mag start ${text}`,
      speedMaxInWindow: 400,
      speedMaxTimeTag: null,
      densityMaxInWindow: 1,
      btMaxInWindow: 4,
      latestFeedPlasmaTime: null,
      latestFeedMagTime: null,
      feedStalenessHours: null,
    });
    assertLiteral(output, () => getSolarWind.format!(output), [
      `Plasma heading line\n${text}`,
      `Mag ${text}`,
      `Plasma start ${text}`,
      `Mag start ${text}`,
    ]);
  });
});
