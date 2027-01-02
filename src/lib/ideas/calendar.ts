import { nyDay, nyMinute, SESSION_OPEN_MINUTE, sessionCloseMinute } from "@/lib/marketdata/ny-time";

// NYSE, communiqué du 23 décembre 2025. Actualiser avant fin 2028.
const closed = new Set([
  "2026-01-01","2026-01-19","2026-02-16","2026-04-03","2026-05-25",
  "2026-06-19","2026-07-03","2026-09-07","2026-11-26","2026-12-25",
  "2027-01-01","2027-01-18","2027-02-15","2027-03-26","2027-05-31",
  "2027-06-18","2027-07-05","2027-09-06","2027-11-25","2027-12-24",
  "2028-01-17","2028-02-21","2028-04-14","2028-05-29","2028-06-19",
  "2028-07-04","2028-09-04","2028-11-23","2028-12-25",
]);
export function isTradingDay(day: string) {
  const dow = new Date(day).getUTCDay();
  return dow > 0 && dow < 6 && !closed.has(day);
}

export function sessionClose(day: string) {
  const noon = Date.parse(day + "T12:00:00Z");
  return noon + (sessionCloseMinute(day) - nyMinute(noon)) * 60000;
}

/** L'instant tombe-t-il dans la séance régulière de New York (jours fériés et demi-séances compris) ? */
export function inRegularSession(ms: number) {
  const day = nyDay(ms);
  const minute = nyMinute(ms);
  return isTradingDay(day) && minute >= SESSION_OPEN_MINUTE && minute < sessionCloseMinute(day);
}

/**
 * Séance dont la clôture de la veille fait foi à cet instant : le jour de bourse
 * NY à partir de 9 h 31, `null` avant (ou un jour sans séance). Avant
 * l'ouverture, un fournisseur rend encore pour « clôture précédente » celle de
 * l'avant-veille : la relire à ce moment fausserait la variation du jour.
 */
export function primingSessionDay(ms: number): string | null {
  const day = nyDay(ms);
  return isTradingDay(day) && nyMinute(ms) > SESSION_OPEN_MINUTE ? day : null;
}
