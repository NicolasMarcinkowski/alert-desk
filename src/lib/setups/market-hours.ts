/**
 * Clôture réelle du marché US en UTC — 20:00 pendant l'heure d'été US (DST),
 * 21:00 sinon. Le scanner de setups doit tourner dans les dernières minutes
 * de séance : une fenêtre UTC fixe serait fausse la moitié de l'année.
 *
 * Règle DST US : du 2ᵉ dimanche de mars au 1ᵉʳ dimanche de novembre.
 * La comparaison se fait en jour calendaire — l'imprécision des heures de
 * bascule (2h du matin heure de l'Est) est sans effet sur une décision prise
 * en fin d'après-midi.
 */

function nthSundayOfMonthUtc(year: number, month: number, nth: number): number {
  const first = Date.UTC(year, month, 1);
  const firstDow = new Date(first).getUTCDay(); // 0 = dimanche
  const firstSunday = 1 + ((7 - firstDow) % 7);
  return Date.UTC(year, month, firstSunday + (nth - 1) * 7);
}

/** true si l'heure d'été US est active à cette date (comparaison en jour UTC). */
export function isUsDst(now: Date): boolean {
  const year = now.getUTCFullYear();
  const start = nthSundayOfMonthUtc(year, 2, 2); // 2ᵉ dimanche de mars
  const end = nthSundayOfMonthUtc(year, 10, 1); // 1ᵉʳ dimanche de novembre
  const day = Date.UTC(year, now.getUTCMonth(), now.getUTCDate());
  return day >= start && day < end;
}

/** Clôture US du jour, en minutes UTC depuis minuit (1200 en DST, 1260 sinon). */
export function usMarketCloseUtcMinutes(now: Date): number {
  return isUsDst(now) ? 20 * 60 : 21 * 60;
}

/**
 * true si `now` est un jour de semaine dans les `windowMinutes` dernières
 * minutes de la séance US (bougie du jour quasi complète — le moment où les
 * signaux EOD se valident). Ne connaît pas les jours fériés : c'est le
 * scanner qui s'en protège (garde « séance du jour absente des bougies »
 * avant toute évaluation).
 */
export function isWithinCloseWindow(now: Date, windowMinutes = 20): boolean {
  const day = now.getUTCDay();
  if (day === 0 || day === 6) return false;
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const close = usMarketCloseUtcMinutes(now);
  return minutes >= close - windowMinutes && minutes <= close;
}
