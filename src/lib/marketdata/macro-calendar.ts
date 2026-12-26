/**
 * Calendrier des annonces macro américaines suivies par le bandeau de séance
 * et le brief du matin — données et fonctions PURES.
 *
 * Dates 2027 recopiées des calendriers officiels le 26 décembre 2026 :
 *  - inflation (CPI) : bls.gov/schedule/news_release/cpi.htm, 8 h 30 à New York ;
 *  - emploi (Employment Situation) : bls.gov/schedule/news_release/empsit.htm, 8 h 30 ;
 *  - Fed (FOMC) : federalreserve.gov/monetarypolicy/fomccalendars.htm, second
 *    jour de la réunion ; 14 h est l'heure habituelle du communiqué, et la Fed
 *    donne ces dates comme provisoires jusqu'à la réunion précédente.
 * À compléter chaque fin d'année : passé la dernière date, plus rien ne
 * s'affiche (jamais de date inventée).
 */

import { nyDay, nyMinute } from "./ny-time";

export type MacroKind = "CPI" | "EMPLOI" | "FOMC";

export interface MacroEvent {
  kind: MacroKind;
  /** Jour à New York, yyyy-mm-dd */
  day: string;
  /** Minute de la journée à New York (8 h 30 → 510) */
  minute: number;
  /** Instant de l'annonce, epoch ms */
  at: number;
}

export const MACRO_LABELS: Record<MacroKind, { short: string; long: string }> = {
  CPI: { short: "Inflation", long: "inflation US" },
  EMPLOI: { short: "Emploi", long: "emploi US" },
  FOMC: { short: "Fed", long: "décision de la Fed" },
};

const SCHEDULE: Record<MacroKind, { minute: number; days: readonly string[] }> = {
  CPI: {
    minute: 510,
    days: [
      "2027-01-13", "2027-02-11", "2027-03-10", "2027-04-13", "2027-05-12", "2027-06-10",
      "2027-07-14", "2027-08-11", "2027-09-14", "2027-10-14", "2027-11-10", "2027-12-10",
    ],
  },
  EMPLOI: {
    minute: 510,
    days: [
      "2027-01-08", "2027-02-05", "2027-03-05", "2027-04-02", "2027-05-07", "2027-06-04",
      "2027-07-02", "2027-08-06", "2027-09-03", "2027-10-08", "2027-11-05", "2027-12-03",
    ],
  },
  FOMC: {
    minute: 840,
    days: [
      "2027-01-27", "2027-03-17", "2027-04-28", "2027-06-09",
      "2027-07-28", "2027-09-15", "2027-10-27", "2027-11-17",
    ],
  },
};

/** Instant UTC d'une heure murale de New York (heure d'été gérée par l'horloge NY). */
function nyInstant(day: string, minute: number): number {
  // New York est à UTC−5 en hiver, UTC−4 en été : on essaie l'hiver, on corrige si besoin.
  const winter = Date.parse(`${day}T00:00:00Z`) + (minute + 300) * 60_000;
  return nyMinute(winter) === minute ? winter : winter - 3_600_000;
}

export const MACRO_EVENTS: readonly MacroEvent[] = (Object.keys(SCHEDULE) as MacroKind[])
  .flatMap((kind) =>
    SCHEDULE[kind].days.map((day) => ({
      kind,
      day,
      minute: SCHEDULE[kind].minute,
      at: nyInstant(day, SCHEDULE[kind].minute),
    }))
  )
  .sort((a, b) => a.at - b.at);

/** Une annonce reste affichée pendant le quart d'heure qui la suit. */
const GRACE_MS = 15 * 60_000;

/** Jour de semaine suivant (yyyy-mm-dd) ; les jours fériés ne sont pas connus. */
function nextWeekday(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  do {
    d.setUTCDate(d.getUTCDate() + 1);
  } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

/**
 * Annonces proches, dans l'ordre : celles du jour (à New York) qui ne sont pas
 * passées et celles du jour de bourse suivant.
 */
export function upcomingMacroEvents(nowMs: number): MacroEvent[] {
  const until = nextWeekday(nyDay(nowMs));
  return MACRO_EVENTS.filter((e) => e.at + GRACE_MS >= nowMs && e.day <= until);
}

const formatters = new Map<string, { day: Intl.DateTimeFormat; time: Intl.DateTimeFormat; weekday: Intl.DateTimeFormat }>();

/**
 * Heure d'une annonce pour le lecteur : « 14:30 » si elle tombe aujourd'hui
 * dans son fuseau, « jeu. 14:30 » sinon. Fuseau de l'appareil par défaut.
 */
export function macroWhen(atMs: number, nowMs: number, timeZone?: string): string {
  const key = timeZone ?? "";
  let f = formatters.get(key);
  if (!f) {
    f = {
      day: new Intl.DateTimeFormat("fr-CA", { timeZone, dateStyle: "short" }),
      time: new Intl.DateTimeFormat("fr-FR", { timeZone, hour: "2-digit", minute: "2-digit" }),
      weekday: new Intl.DateTimeFormat("fr-FR", { timeZone, weekday: "short" }),
    };
    formatters.set(key, f);
  }
  const time = f.time.format(atMs);
  return f.day.format(atMs) === f.day.format(nowMs) ? time : `${f.weekday.format(atMs)} ${time}`;
}
