/**
 * @fileoverview Longitude differences for global SWPC grids.
 * @module services/space-weather/longitude-delta
 */

/** Signed angular separation between two longitudes, in degrees, in [−180, 180). */
export function longitudeDelta(a: number, b: number): number {
  return ((((a - b + 180) % 360) + 360) % 360) - 180;
}
