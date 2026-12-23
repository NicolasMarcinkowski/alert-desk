/**
 * Horloge de la séance US (New York), DST géré par Intl — fonctions PURES
 * partagées par la mesure des issues, le régime et le stockage des bougies.
 */

const NY_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const NY_HM = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
});

/** Jour de bourse (New York) au format yyyy-mm-dd. */
export function nyDay(ms: number): string {
  return NY_DAY.format(ms);
}

/** Minute de la journée à New York (9:30 → 570, 16:00 → 960). */
export function nyMinute(ms: number): number {
  const [h, m] = NY_HM.format(ms).split(":").map(Number);
  return h * 60 + m;
}

export const SESSION_OPEN_MINUTE = 570;
export const SESSION_CLOSE_MINUTE = 960;
/** Fins de séance régulière possibles : 16:00, ou 13:00 les demi-séances. */
export const SESSION_END_MINUTES: ReadonlySet<number> = new Set([960, 780]);
