import type { Bar } from "@/lib/marketdata/bars";
import type { CandleRule } from "./types";

// Convention figée : six clôtures avant la première bougie de la figure.
// Variation nette opposée au signal et au moins trois des cinq mouvements
// dans ce sens. Les ventes sont le miroir exact des achats.
type Candle = Pick<Bar, "o" | "h" | "l" | "c">;
function pair(
  n: number,
  test: (xs: Candle[]) => boolean,
  ...names: [[string, string, string], [string, string, string]]
): CandleRule[] {
  return names.map(([key, label, theorem], i) => ({
    key,
    label,
    theorem,
    family: "chandelier",
    direction: i ? "PUT" : "CALL",
    minBars: 6 + n,
    detect(bars) {
      if (bars.length < 6 + n) return false;
      const tail = bars.slice(-6 - n);
      if (
        !tail.every(
          ({ o, h, l, c, t }, j) =>
            [o, h, l, c, t].every(Number.isFinite) &&
            l > 0 &&
            l <= Math.min(o, c) &&
            h >= Math.max(o, c) &&
            (!j || t > tail[j - 1].t),
        )
      )
        return false;
      const xs = i
        ? tail.map(({ o, h, l, c }) => ({ o: -o, h: -l, l: -h, c: -c }))
        : tail;
      if (
        xs[5].c >= xs[0].c ||
        xs.slice(1, 6).filter((b, j) => b.c < xs[j].c).length < 3
      )
        return false;
      const pattern = xs.slice(6);
      return pattern.every((b) => b.h > b.l) && test(pattern);
    },
  }));
}
const body = (b: Candle) => Math.abs(b.c - b.o);
// Corps long à partir de 60 % de l'amplitude de la séance.
const long = (b: Candle) => body(b) >= 0.6 * (b.h - b.l);
export const CANDLE_RULES: readonly CandleRule[] = [
  // Corps non nul, mèche basse >= 2 corps, haute <= 1/2 corps, couleur libre.
  ...pair(
    1,
    ([b]) =>
      body(b) > 0 &&
      Math.min(b.o, b.c) - b.l >= 2 * body(b) &&
      b.h - Math.max(b.o, b.c) <= body(b) / 2,
    [
      "hammer",
      "Marteau",
      "Après une baisse, le rebond depuis le plus bas du jour pourrait annoncer une reprise.",
    ],
    [
      "shooting_star",
      "Étoile filante",
      "Après une hausse, le recul depuis le sommet du jour pourrait annoncer une baisse.",
    ],
  ),
  // Corps opposés, recouvrement complet et dépassement strict sur un bord.
  ...pair(
    2,
    ([a, b]) => a.c < a.o && b.o <= a.c && b.c >= a.o && body(b) > body(a),
    [
      "bullish_engulfing",
      "Englobante haussière",
      "Les acheteurs effacent toute la baisse de la veille et pourraient garder la main.",
    ],
    [
      "bearish_engulfing",
      "Englobante baissière",
      "Les vendeurs effacent toute la hausse de la veille et pourraient garder la main.",
    ],
  ),
  // Petit corps détaché sous le premier, puis reprise au-delà du milieu.
  ...pair(
    3,
    ([a, b, c]) =>
      long(a) &&
      a.c < a.o &&
      body(b) <= body(a) / 3 &&
      Math.max(b.o, b.c) < a.c &&
      long(c) &&
      c.c > c.o &&
      c.c > (a.o + a.c) / 2,
    [
      "morning_star",
      "Étoile du matin",
      "Après une forte baisse et une pause, le rebond du troisième jour pourrait se prolonger.",
    ],
    [
      "evening_star",
      "Étoile du soir",
      "Après une forte hausse et une pause, le recul du troisième jour pourrait se prolonger.",
    ],
  ),
  // Trois longs corps, clôtures dans le quart supérieur, ouvertures dans le corps précédent.
  ...pair(
    3,
    (xs) =>
      xs.every(
        (b, j) =>
          long(b) &&
          b.c > b.o &&
          b.h - b.c <= (b.h - b.l) / 4 &&
          (!j || (b.o > xs[j - 1].o && b.o < xs[j - 1].c && b.c > xs[j - 1].c)),
      ),
    [
      "three_white_soldiers",
      "Trois soldats blancs",
      "Trois hausses consécutives après un recul pourraient marquer le début d’une reprise.",
    ],
    [
      "three_black_crows",
      "Trois corbeaux noirs",
      "Trois baisses consécutives après une hausse pourraient annoncer un recul durable.",
    ],
  ),
  // Ouverture sous le plus bas, reprise de plus de la moitié, sans englober.
  ...pair(
    2,
    ([a, b]) =>
      long(a) && a.c < a.o && b.o < a.l && b.c > (a.o + a.c) / 2 && b.c < a.o,
    [
      "piercing_line",
      "Pénétrante",
      "Malgré une ouverture en baisse, les acheteurs récupèrent plus de la moitié du recul et pourraient poursuivre le rebond.",
    ],
    [
      "dark_cloud_cover",
      "Couverture en nuage noir",
      "Malgré une ouverture en hausse, les vendeurs effacent plus de la moitié du gain et pourraient accentuer le recul.",
    ],
  ),
  // Petit corps opposé strictement intérieur, au plus la moitié du premier.
  ...pair(
    2,
    ([a, b]) =>
      long(a) &&
      a.c < a.o &&
      b.c > b.o &&
      b.o > a.c &&
      b.c < a.o &&
      body(b) <= body(a) / 2,
    [
      "bullish_harami",
      "Harami haussier",
      "Une petite hausse après une forte baisse pourrait annoncer la fin du recul.",
    ],
    [
      "bearish_harami",
      "Harami baissier",
      "Une petite baisse après une forte hausse pourrait annoncer la fin de la progression.",
    ],
  ),
];
