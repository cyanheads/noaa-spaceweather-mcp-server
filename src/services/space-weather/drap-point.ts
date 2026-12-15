/**
 * @fileoverview Point lookup in SWPC's global D-RAP frequency table.
 * @module services/space-weather/drap-point
 */
import { z } from '@cyanheads/mcp-ts-core';
import { longitudeDelta } from './longitude-delta.js';

const validUtc = z.iso.datetime();

function decimal(token: string): number {
  return /^[+-]?\d+(?:\.\d+)?$/.test(token) ? Number(token) : Number.NaN;
}

/**
 * Read both axes from the product. Keep the first match on ties and validate
 * even the rows we discard, since a damaged grid can shift the chosen cell.
 * Returns null for an unusable product.
 */
export function parseDrapPoint(text: string, latitude: number, longitude: number) {
  const headers = new Map<string, string>();
  let columns: number[] | undefined;
  let column = 0;
  const latitudes = new Set<number>();
  let nearest: { gridLatitude: number; gridLongitude: number; frequencyMHz: number } | undefined;

  for (const raw of text.split(/[\r\n]/)) {
    const line = raw.trim();
    if (!line || /^-+$/.test(line)) continue;
    if (line.startsWith('#')) {
      const colon = line.indexOf(':');
      if (colon > 0)
        headers.set(line.slice(1, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
      continue;
    }
    if (!columns) {
      columns = line.split(/\s+/).map(decimal);
      if (new Set(columns).size !== columns.length) return null;
      let best = Infinity;
      for (const [index, lon] of columns.entries()) {
        if (!(Math.abs(lon) <= 180)) return null;
        const distance = Math.abs(longitudeDelta(lon, longitude));
        if (distance < best) {
          column = index;
          best = distance;
        }
      }
      continue;
    }

    const divider = line.indexOf('|');
    if (divider < 0) return null;
    const lat = decimal(line.slice(0, divider).trim());
    if (!(Math.abs(lat) <= 90) || latitudes.has(lat)) return null;
    latitudes.add(lat);
    const cells = line
      .slice(divider + 1)
      .trim()
      .split(/\s+/)
      .map(decimal);
    const frequencyMHz = cells[column];
    const gridLongitude = columns[column];
    if (
      frequencyMHz === undefined ||
      gridLongitude === undefined ||
      cells.length !== columns.length ||
      cells.some((value) => !Number.isFinite(value) || value < 0)
    )
      return null;
    if (!nearest || Math.abs(lat - latitude) < Math.abs(nearest.gridLatitude - latitude)) {
      nearest = { gridLatitude: lat, gridLongitude, frequencyMHz };
    }
  }
  const stamp = headers.get('product valid at')?.match(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC$/);
  if (!nearest || !stamp) return null;
  const validTime = validUtc.safeParse(`${stamp[1]}T${stamp[2]}:00Z`);
  if (!validTime.success) return null;
  return {
    ...nearest,
    validTime: validTime.data,
    recoveryTime: headers.get('estimated recovery time') || null,
    xrayMessage: headers.get('x-ray message') || null,
    xrayWarning: headers.get('x-ray warning') || null,
    protonMessage: headers.get('proton message') || null,
    protonWarning: headers.get('proton warning') || null,
  };
}
