/**
 * Greeks Black-Scholes — fonctions PURES (aucune I/O).
 *
 * Gamma et delta se dérivent d'une IV connue (chaîne d'options) ; `price` et
 * `impliedVol` servent à estimer la prime d'un contrat suivi depuis le cours
 * du sous-jacent. Modèle sans dividende (approximation acceptable à courte
 * échéance ; le dividende décale surtout le niveau, pas la forme).
 *
 * Conventions : S=sous-jacent, K=strike, T=années jusqu'à expiration,
 * r=taux sans risque (décimal), sigma=IV (décimal, ex. 0.18 pour 18 %).
 */

/** Densité de la loi normale centrée réduite. */
function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

/** Fonction de répartition normale (approximation Abramowitz-Stegun 7.1.26). */
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp(-0.5 * x * x);
  const p =
    d *
    t *
    (0.31938153 +
      t *
        (-0.356563782 +
          t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - p : p;
}

function d1(S: number, K: number, T: number, r: number, sigma: number): number {
  return (
    (Math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / (sigma * Math.sqrt(T))
  );
}

/**
 * Gamma : sensibilité du delta au sous-jacent (identique call/put).
 * Renvoie 0 pour des entrées dégénérées (T, sigma, S ≤ 0).
 */
export function gamma(
  S: number,
  K: number,
  T: number,
  r: number,
  sigma: number
): number {
  if (S <= 0 || K <= 0 || T <= 0 || sigma <= 0) return 0;
  const denom = S * sigma * Math.sqrt(T);
  if (denom === 0) return 0;
  return normPdf(d1(S, K, T, r, sigma)) / denom;
}

/** Delta (call ou put). */
export function delta(
  S: number,
  K: number,
  T: number,
  r: number,
  sigma: number,
  isCall: boolean
): number {
  if (S <= 0 || K <= 0 || T <= 0 || sigma <= 0) {
    // À l'échéance / dégénéré : delta binaire selon la monnaie
    const itm = isCall ? S > K : S < K;
    return itm ? (isCall ? 1 : -1) : 0;
  }
  const nd1 = normCdf(d1(S, K, T, r, sigma));
  return isCall ? nd1 : nd1 - 1;
}

/**
 * Prix Black-Scholes (call ou put). Entrées dégénérées (T ou sigma ≤ 0) :
 * valeur intrinsèque.
 */
export function price(
  S: number,
  K: number,
  T: number,
  r: number,
  sigma: number,
  isCall: boolean
): number {
  if (S <= 0 || K <= 0) return 0;
  if (T <= 0 || sigma <= 0) return Math.max(0, isCall ? S - K : K - S);
  const a = d1(S, K, T, r, sigma);
  const b = a - sigma * Math.sqrt(T);
  const discK = K * Math.exp(-r * T);
  return isCall
    ? S * normCdf(a) - discK * normCdf(b)
    : discK * normCdf(-b) - S * normCdf(-a);
}

/** Bornes de recherche de la volatilité implicite (1 % à 500 %). */
const IV_MIN = 0.01;
const IV_MAX = 5;

/**
 * Volatilité implicite d'une prime, par dichotomie (le prix croît avec la
 * volatilité). `null` si la prime sort des bornes atteignables : sous la
 * valeur intrinsèque, ou au-delà de ce que donne 500 % de volatilité.
 */
export function impliedVol(
  premium: number,
  S: number,
  K: number,
  T: number,
  r: number,
  isCall: boolean
): number | null {
  if (premium <= 0 || S <= 0 || K <= 0 || T <= 0) return null;
  if (premium < price(S, K, T, r, IV_MIN, isCall)) return null;
  if (premium > price(S, K, T, r, IV_MAX, isCall)) return null;
  let lo = IV_MIN;
  let hi = IV_MAX;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (price(S, K, T, r, mid, isCall) < premium) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
