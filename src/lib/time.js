export const nowIso = () => new Date().toISOString();
export const addMinutes = (iso, minutes) => new Date(new Date(iso).getTime() + minutes * 60000).toISOString();
export const minutesBetween = (a, b) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60000);
export const isPast = (iso) => iso != null && new Date(iso).getTime() <= Date.now();

/** Deterministic 0..1 from a string, so a replayed order looks the same every time. */
export function seededUnit(seed, salt = '') {
  let h = 2166136261 >>> 0;
  const s = `${seed}:${salt}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h % 100000) / 100000;
}
