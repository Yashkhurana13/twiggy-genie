import { describe, expect, it } from 'vitest';
import { cartEta, distanceKm, travelMinutes } from '@/core/eta';

describe('distanceKm', () => {
  it('returns zero for the same point', () => {
    expect(distanceKm({ lat: 12.97, lng: 77.59 }, { lat: 12.97, lng: 77.59 })).toBe(0);
  });

  it('measures a one-degree arc in either direction', () => {
    const a = { lat: 0, lng: 0 };
    const b = { lat: 0, lng: 1 };
    expect(distanceKm(a, b)).toBeCloseTo(111.195, 2);
    expect(distanceKm(b, a)).toBeCloseTo(111.195, 2);
    expect(distanceKm(a, { lat: 1, lng: 0 })).toBeCloseTo(111.195, 2);
  });

  it('uses latitude when measuring longitude and crosses the date line', () => {
    expect(distanceKm({ lat: 60, lng: 0 }, { lat: 60, lng: 1 })).toBeCloseTo(55.597, 2);
    expect(distanceKm({ lat: 0, lng: 179 }, { lat: 0, lng: -179 })).toBeCloseTo(222.39, 2);
    expect(distanceKm({ lat: 0, lng: 0 }, { lat: 0, lng: 180 })).toBeCloseTo(20015.087, 2);
  });
});

it.each([[0, 0], [1, 3], [5, 12], [10.1, 25], [25, 60]])('travelMinutes(%s) rounds up to %s at 25 km/h', (km, minutes) => {
  expect(travelMinutes(km)).toBe(minutes);
});

it('adds only the longest prep time to travel, without mutating prep times', () => {
  const prep = [10, 30, 20];
  expect(cartEta(prep, 5)).toBe(42);
  expect(prep).toEqual([10, 30, 20]);
  expect(cartEta([15], 0)).toBe(15);
  expect(cartEta([], 0)).toBe(0);
});
