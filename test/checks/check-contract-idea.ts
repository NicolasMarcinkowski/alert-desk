/* Contrôle du contrat proposé avec un signal intraday (échéance, prix
 * d'exercice, mouvement nécessaire pour un multiple) et du message du radar. */
import { price } from "../../src/lib/options/black-scholes.ts";
import { contractIdea, ideaExpiry, moveForMultiple } from "../../src/lib/options/contract-idea.ts";
import { radarMessage } from "../../src/lib/radar/message.ts";

let failures = 0;
function check(label: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) {
    failures++;
    console.error(`FAIL ${label}:\n  got  ${g}\n  want ${w}`);
  } else {
    console.log(`ok   ${label}`);
  }
}
const round = (n: number | null, d = 2) => (n === null ? null : Math.round(n * 10 ** d) / 10 ** d);
const HOUR = 1 / (24 * 365);

// ── Mouvement nécessaire pour un multiple ──
// À une heure de l'échéance, tout se joue sur la valeur intrinsèque : un call
// 100 payé 1 $ vaut 3 $ quand le titre est à 103, soit +3 %.
check("call, valeur intrinsèque : ×3 à +3 %", round(moveForMultiple({ right: "CALL", spot: 100, strike: 100, years: HOUR, iv: 0.3, premium: 1, multiple: 3, afterYears: HOUR })), 3);
// Un put 100 payé 2 $ vaut 4 $ quand le titre est à 96, soit −4 %.
check("put, valeur intrinsèque : ×2 à −4 %", round(moveForMultiple({ right: "PUT", spot: 100, strike: 100, years: HOUR, iv: 0.3, premium: 2, multiple: 2, afterYears: HOUR })), -4);
// Avec du temps restant : le résultat doit redonner le multiple quand on reprice
const day = { right: "CALL" as const, spot: 677, strike: 678, years: 1.25 / 365, iv: 0.18, afterYears: HOUR };
const premium = price(day.spot, day.strike, day.years, 0, day.iv, true);
const x2 = moveForMultiple({ ...day, premium, multiple: 2 })!;
const x3 = moveForMultiple({ ...day, premium, multiple: 3 })!;
check("le cours trouvé redonne bien ×2", round(price(day.spot * (1 + x2 / 100), day.strike, day.years - HOUR, 0, day.iv, true) / premium, 3), 2);
check("×3 demande plus que ×2, tous deux à la hausse", [x2 > 0, x3 > x2], [true, true]);
check("multiple hors d'atteinte (plus de 50 % de mouvement)", moveForMultiple({ ...day, premium, multiple: 1000 }), null);
check("entrées inutilisables", [moveForMultiple({ ...day, premium: 0, multiple: 2 }), moveForMultiple({ ...day, premium, iv: 0, multiple: 2 }), moveForMultiple({ ...day, premium, multiple: 1 })], [null, null, null]);

// ── Choix du contrat ──
const at = (d: string) => Date.parse(`${d}T00:00:00Z`) / 1000;
check("échéance : pas celle du jour, la suivante", ideaExpiry([at("2026-12-28"), at("2026-12-29"), at("2027-01-04")], "2026-12-28"), at("2026-12-29"));
check("aucune échéance à venir", ideaExpiry([at("2026-12-28")], "2026-12-28"), null);
const legs = [675, 676, 677, 678, 679].map((strike) => ({ contract: `X${strike}`, strike, bid: 1.7, ask: 1.85 }));
const now = Date.parse("2026-12-28T15:15:00Z");
const up = contractIdea({ direction: 1, spot: 677.01, expiry: "2026-12-29", legs, now })!;
check("hausse : call un rang au-dessus de la monnaie, au prix vendeur", [up.right, up.strike, up.ask, up.expiry], ["CALL", 678, 1.85, "2026-12-29"]);
check("deux multiples calculés, croissants", [up.moves.map((m) => m.multiple), up.moves[0].pct! > 0, up.moves[1].pct! > up.moves[0].pct!], [[2, 3], true, true]);
const down = contractIdea({ direction: -1, spot: 677.01, expiry: "2026-12-29", legs, now })!;
check("baisse : put un rang sous la monnaie, mouvements négatifs", [down.right, down.strike, down.moves[0].pct! < 0], ["PUT", 676, true]);
check("contrat sans prix vendeur : pas de proposition", contractIdea({ direction: 1, spot: 677.01, expiry: "2026-12-29", legs: legs.map((l) => ({ ...l, ask: null })), now }), null);
check("rang hors de la chaîne : pas de proposition", contractIdea({ direction: 1, spot: 679.4, expiry: "2026-12-29", legs, now }), null);

// ── Message ──
const idea = { right: "CALL" as const, expiry: "2026-12-29", strike: 678, ask: 1.85, moves: [{ multiple: 2, pct: 0.61 }, { multiple: 3, pct: 1.07 }] };
check(
  "message complet",
  radarMessage({ symbol: "QQQ", direction: 1, patterns: ["Cassure ouverture"], minutes: 5, price: 677.01, volume: 4.5, invalid: 675.8, contract: idea }),
  "QQQ · Option CALL (hausse) · à l’essai\nPrix d’exercice 678,00 $ · Échéance 29/12/2026\nPrime vendeur 1,85 $ · 185,00 $ pour 100 actions hors frais (~15 min)\nQQQ à 677,01 $ (FIGÉ) · Casse le plus haut des 30 premières minutes · Volume 4,5 fois la moyenne à cette heure\nScénario invalidé si QQQ passe sous 675,80 $\nPrime estimée à 1 h, volatilité stable · ×2 pour +0,61 % sur QQQ · ×3 pour +1,07 % sur QQQ"
);
check(
  "baisse sans contrat coté",
  radarMessage({ symbol: "TSLA", direction: -1, patterns: ["Cassure 20 bougies"], minutes: 5, price: 381.07, volume: 1.5, invalid: 382.4, contract: null }),
  "TSLA · Baisse du titre · à l’essai · Aucun contrat coté\nTSLA à 381,07 $ (FIGÉ) · Casse son plus bas des 20 dernières bougies de 5 min · Volume 1,5 fois la moyenne à cette heure\nScénario invalidé si TSLA passe au-dessus de 382,40 $"
);
check(
  "put, deux figures, un seul multiple atteignable",
  radarMessage({ symbol: "META", direction: -1, patterns: ["Franchissement VWAP", "Sortie de compression"], minutes: 15, price: 726.75, volume: 1.6, invalid: null, contract: { right: "PUT", expiry: "2027-01-02", strike: 722.5, ask: 0.91, moves: [{ multiple: 2, pct: -0.84 }, { multiple: 3, pct: null }] } }),
  "META · Option PUT (baisse) · à l’essai\nPrix d’exercice 722,50 $ · Échéance 02/01/2027\nPrime vendeur 0,91 $ · 91,00 $ pour 100 actions hors frais (~15 min)\nMETA à 726,75 $ (FIGÉ) · Repasse sous son prix moyen du jour et sort par le bas d'une fourchette étroite · Volume 1,6 fois la moyenne à cette heure\nPrime estimée à 1 h, volatilité stable · ×2 pour −0,84 % sur META"
);
check("figure inconnue : son nom, tel quel", radarMessage({ symbol: "SPY", direction: 1, patterns: ["Figure nouvelle"], minutes: 5, price: 737, volume: 2, invalid: null, contract: null }).split("\n")[1], "SPY à 737,00 $ (FIGÉ) · Figure nouvelle · Volume 2,0 fois la moyenne à cette heure");

if (failures > 0) {
  console.error(`\n${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("\nContrat proposé et message du radar : tous les contrôles passent.");
