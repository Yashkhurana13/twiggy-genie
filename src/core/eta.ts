export type Point = { lat: number; lng: number };

export function distanceKm(a: Point, b: Point): number {
  const radians = Math.PI / 180;
  const latDifference = (b.lat - a.lat) * radians;
  const lngDifference = (b.lng - a.lng) * radians;
  const haversine = Math.sin(latDifference / 2) ** 2
    + Math.cos(a.lat * radians) * Math.cos(b.lat * radians) * Math.sin(lngDifference / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, haversine)));
}

export function travelMinutes(km: number): number {
  return Math.ceil(km / 25 * 60);
}

export function cartEta(prepMinutes: number[], km: number): number {
  return Math.max(0, ...prepMinutes) + travelMinutes(km);
}
