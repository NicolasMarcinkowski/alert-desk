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

/** true du lundi au vendredi à New York (jours fériés non connus). */
export function nyWeekday(ms: number): boolean {
  const dow = new Date(`${nyDay(ms)}T12:00:00Z`).getUTCDay();
  return dow >= 1 && dow <= 5;
}

/** Minute de la journée à New York (9:30 → 570, 16:00 → 960). */
export function nyMinute(ms: number): number {
  const [h, m] = NY_HM.format(ms).split(":").map(Number);
  return h * 60 + m;
}

export const SESSION_OPEN_MINUTE = 570;
export const SESSION_CLOSE_MINUTE = 960;

// Clôtures anticipées des actions US (13:00 à New York),
// https://www.nyse.com/markets/hours-calendars — à compléter chaque année.
const SHORT_SESSION_DAYS: ReadonlySet<string> = new Set([
  "2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03",
  "2028-11-24", "2029-07-03", "2029-11-23", "2029-12-24",
]);

/** Minute de clôture de la séance régulière ce jour-là (jours fériés non connus). */
export function sessionCloseMinute(day: string): number {
  return SHORT_SESSION_DAYS.has(day) ? 780 : SESSION_CLOSE_MINUTE;
}
/**
 * Minutes NY auxquelles la DERNIÈRE bougie 5 min d'une séance peut se terminer :
 *  - 960 (16:00) : séance normale, dernière bougie 15:55 ;
 *  - 780 (13:00) : demi-séance, dernière bougie 12:55 ;
 *  - 785 (13:05) : demi-séance où Yahoo ajoute une bougie horodatée 13:00 —
 *    le fixing de clôture (constaté sur la séance du 27 nov. 2026).
 * Un flux qui s'arrête ailleurs est tronqué, pas clos.
 */
export const SESSION_END_MINUTES: ReadonlySet<number> = new Set([960, 780, 785]);

/**
 * Nombres de bougies 5 min d'une séance complète : 78 (normale), 42 ou 43
 * (demi-séance, sans ou avec la bougie de fixing de 13:00).
 */
export const COMPLETE_SESSION_BAR_COUNTS: ReadonlySet<number> = new Set([78, 42, 43]);
