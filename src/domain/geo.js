/** City centroids, used when a profile only knows its city name. */
export const CITY_CENTROIDS = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  bangalore: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  'new delhi': { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  pune: { lat: 18.5204, lng: 73.8567 },
};

export const CITIES = Object.keys(CITY_CENTROIDS).filter((c) => c !== 'bangalore' && c !== 'new delhi')
  .map((c) => c.replace(/\b\w/g, (m) => m.toUpperCase()));

export function centroidFor(city) {
  if (!city) return null;
  const key = String(city).trim().toLowerCase();
  return CITY_CENTROIDS[key] ?? null;
}

export function normaliseCity(city) {
  if (!city) return null;
  const key = String(city).trim().toLowerCase();
  if (key === 'bangalore') return 'Bengaluru';
  if (key === 'new delhi') return 'Delhi';
  const hit = CITIES.find((c) => c.toLowerCase() === key);
  return hit ?? String(city).trim().replace(/\b\w/g, (m) => m.toUpperCase());
}

const EARTH_RADIUS_KM = 6371;

export function haversineKm(a, b) {
  if (!a || !b) return null;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Travel time model. A delivery rider in Indian traffic averages ~18 km/h door to
 * door, plus a fixed 4 minutes of pickup faff. Not a real routing engine - see
 * ARCHITECTURE.md, "what does not work".
 */
export function travelMinutes(distanceKm) {
  if (distanceKm == null) return 12;
  return Math.max(3, Math.round(4 + (distanceKm / 18) * 60));
}

export function etaMinutes(dishPrepMinutes, distanceKm) {
  return dishPrepMinutes + travelMinutes(distanceKm);
}

/** Parse "10:00-23:00" or "18:00-02:00" and decide if the restaurant is open now. */
export function isWithinOpenHours(openHours, at = new Date()) {
  if (!openHours || !openHours.includes('-')) return true;
  const [fromRaw, toRaw] = openHours.split('-').map((s) => s.trim());
  const toMin = (s) => {
    const [h, m] = s.split(':').map(Number);
    return h * 60 + (m || 0);
  };
  const from = toMin(fromRaw);
  const to = toMin(toRaw);
  const minutes = at.getHours() * 60 + at.getMinutes();
  if (from === to) return true;
  if (from < to) return minutes >= from && minutes < to;
  return minutes >= from || minutes < to; // wraps midnight
}
