/**
 * Indicateurs techniques — fonctions PURES (aucune I/O, aucun état).
 *
 * Elles opèrent sur des séries de clôtures/valeurs déjà ordonnées du plus
 * ancien au plus récent. Chacune renvoie `null` si la série est trop courte
 * pour un calcul valide (l'alerte reste alors dormante plutôt que de tirer
 * sur une valeur fausse).
 *
 * Convention : pour réagir en intraséance, l'appelant passe la clôture du
 * jour en cours remplacée par le dernier cours live (voir l'évaluateur).
 */

/** Moyenne mobile simple sur les `period` dernières valeurs. */
export function sma(values: number[], period: number): number | null {
  if (period <= 0 || values.length < period) return null;
  let sum = 0;
  for (let i = values.length - period; i < values.length; i++) sum += values[i];
  return sum / period;
}

/**
 * Moyenne mobile exponentielle (dernière valeur de la série EMA).
 * Amorçage par la SMA des `period` premières valeurs, puis lissage α=2/(p+1).
 */
export function ema(values: number[], period: number): number | null {
  if (period <= 0 || values.length < period) return null;
  const k = 2 / (period + 1);
  let e = 0;
  for (let i = 0; i < period; i++) e += values[i];
  e /= period;
  for (let i = period; i < values.length; i++) {
    e = values[i] * k + e * (1 - k);
  }
  return e;
}

/**
 * RSI de Wilder sur `period` (14 par défaut). Renvoie une valeur dans [0,100],
 * ou `null` si moins de `period + 1` valeurs (il faut `period` variations).
 */
export function rsi(values: number[], period = 14): number | null {
  if (period <= 0 || values.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  // Première moyenne : sur les `period` premières variations
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gain += diff;
    else loss -= diff;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  // Lissage de Wilder pour le reste de la série
  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const up = diff > 0 ? diff : 0;
    const down = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + up) / period;
    avgLoss = (avgLoss * (period - 1) + down) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

/** Plus-haut des `lookback` dernières valeurs (typiquement des highs). */
export function highest(values: number[], lookback: number): number | null {
  if (lookback <= 0 || values.length < lookback) return null;
  let max = -Infinity;
  for (let i = values.length - lookback; i < values.length; i++) {
    if (values[i] > max) max = values[i];
  }
  return max;
}

/** Plus-bas des `lookback` dernières valeurs (typiquement des lows). */
export function lowest(values: number[], lookback: number): number | null {
  if (lookback <= 0 || values.length < lookback) return null;
  let min = Infinity;
  for (let i = values.length - lookback; i < values.length; i++) {
    if (values[i] < min) min = values[i];
  }
  return min;
}

/**
 * ATR de Wilder sur `period` (14 par défaut). Les trois séries doivent être
 * alignées (même longueur, mêmes séances) ; il faut `period + 1` bougies car
 * le true range consomme la clôture précédente.
 * TR = max(h−l, |h−close précédent|, |l−close précédent|).
 */
export function atr(
  highs: number[],
  lows: number[],
  closes: number[],
  period = 14
): number | null {
  const n = closes.length;
  if (period <= 0 || highs.length !== n || lows.length !== n || n < period + 1) {
    return null;
  }
  const tr = (i: number) =>
    Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
  // Première moyenne : sur les `period` premiers true ranges
  let a = 0;
  for (let i = 1; i <= period; i++) a += tr(i);
  a /= period;
  // Lissage de Wilder pour le reste de la série (même schéma que rsi)
  for (let i = period + 1; i < n; i++) {
    a = (a * (period - 1) + tr(i)) / period;
  }
  return a;
}

/**
 * Écart-type (population, diviseur n) des `period` dernières valeurs.
 * `period` ≥ 2 requis — un écart-type sur une valeur n'a pas de sens.
 */
export function stdev(values: number[], period: number): number | null {
  if (period <= 1 || values.length < period) return null;
  let sum = 0;
  for (let i = values.length - period; i < values.length; i++) sum += values[i];
  const mean = sum / period;
  let sq = 0;
  for (let i = values.length - period; i < values.length; i++) {
    sq += (values[i] - mean) ** 2;
  }
  return Math.sqrt(sq / period);
}

/**
 * Volatilité réalisée annualisée (×√252) des log-rendements sur les `period`
 * dernières variations — il faut donc `period + 1` clôtures. Sert de proxy de
 * régime de volatilité (ex. RV20 vs RV60) tant qu'aucun historique d'IV
 * n'est persisté. `null` si une clôture est ≤ 0 (série corrompue).
 */
export function realizedVol(closes: number[], period: number): number | null {
  if (period <= 1 || closes.length < period + 1) return null;
  const returns: number[] = [];
  for (let i = closes.length - period; i < closes.length; i++) {
    if (closes[i - 1] <= 0 || closes[i] <= 0) return null;
    returns.push(Math.log(closes[i] / closes[i - 1]));
  }
  const sd = stdev(returns, period);
  return sd === null ? null : sd * Math.sqrt(252);
}

/**
 * Séquence de variations STRICTEMENT monotones en fin de série, signée :
 * +N = les N dernières variations sont toutes des hausses, −N des baisses.
 * Convention figée : une égalité casse la séquence (renvoie 0 si la dernière
 * variation est nulle) — ne pas assouplir, les stratégies de fade en dépendent.
 */
export function streak(values: number[]): number | null {
  if (values.length < 2) return null;
  const dir = Math.sign(values[values.length - 1] - values[values.length - 2]);
  if (dir === 0) return 0;
  let count = 0;
  for (let i = values.length - 1; i >= 1; i--) {
    if (Math.sign(values[i] - values[i - 1]) !== dir) break;
    count++;
  }
  return dir * count;
}
