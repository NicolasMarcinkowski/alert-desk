/* Contrôle de la prime estimée d'un plan : garde-fous, estimation, niveaux de sortie, mesure d'écart (pur). */
import {
  entryIv,
  estimatePremium,
  lastEstimateDay,
  medianAbs,
  premiumExitAlerts,
  premiumLevels,
  recalibratedIv,
  spotAt,
  yearsToExpiry,
} from "../../src/lib/plans/estimate.ts";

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
const r3 = (v: number | null) => (v === null ? null : Math.round(v * 1e3) / 1e3);

// Samedi 26 déc. 2026, 21:00 UTC : 21 jours pile avant la clôture du 16 janv. 2027
const NOW = Date.UTC(2026, 11, 26, 21, 0);
const call = { putCall: "CALL" as const, strike: 150, expiry: "2027-01-16" };
const ctx = { spot: 151.2, today: "2026-12-26", earnings: null, nowMs: NOW };
const known = (date: string | null) => ({ known: true, date, horizonDays: 45 });

check("21 jours avant l'échéance", r3(yearsToExpiry("2027-01-16", NOW) * 365), 21);
check("après l'échéance : jamais négatif", yearsToExpiry("2026-12-01", NOW), 0);

// Référence : call 150, cours 151,20, 21 jours, 40 % → 6,3821
const iv = entryIv({ ...call, entryPremium: 6.3821 }, ctx);
check("volatilité figée à l'entrée", "iv" in iv ? r3(iv.iv) : iv, 0.4);
const reason = (patch: object, c: object = {}) => {
  const r = entryIv({ ...call, entryPremium: 6.3821, ...patch }, { ...ctx, ...c });
  return "reason" in r ? r.reason : "estimable";
};
check("échéance à 6 jours", reason({ expiry: "2027-01-01" }), "échéance à moins de 7 jours");
check("échéance à 7 jours pile : estimable", reason({ expiry: "2027-01-02", entryPremium: 3.962 }), "estimable");
check("sans cours", reason({}, { spot: null }), "cours du sous-jacent indisponible");
check("date de résultats inconnue", reason({}, { earnings: { known: false, date: null, horizonDays: 45 } }), "date de résultats inconnue");
check("résultats avant l'échéance", reason({}, { earnings: known("2027-01-12") }), "résultats publiés avant l'échéance");
check("résultats le jour de l'échéance", reason({}, { earnings: known("2027-01-16") }), "résultats publiés avant l'échéance");
check("résultats après l'échéance : estimable", reason({}, { earnings: known("2027-01-28") }), "estimable");
check("aucune publication sur l'horizon : estimable", reason({}, { earnings: known(null) }), "estimable");
// 83 jours d'échéance : au-delà des 45 jours du calendrier
check("échéance au-delà du calendrier", reason({ expiry: "2027-03-19", entryPremium: 12 }, { earnings: known(null) }), "calendrier de résultats connu sur 45 jours seulement");
// Call 150 payé 0,50 alors que le cours est à 160 : sous la valeur intrinsèque de 10
check("prime sous la valeur intrinsèque", reason({ entryPremium: 0.5 }, { spot: 160 }), "prime incohérente avec le cours du sous-jacent");
// Call 170, cours 151,20, 40 % → prime 0,825, delta 0,12
check("contrat loin de la monnaie", reason({ strike: 170, entryPremium: 0.825 }), "contrat trop loin de la monnaie pour une estimation fiable");
// Call 158 → delta 0,34 : juste sous le seuil de 0,35
check("delta 0,34 : refusé", reason({ strike: 158, entryPremium: 3.1258 }), "contrat trop loin de la monnaie pour une estimation fiable");
// Put 595, cours 602,14, 18 % → prime 7,1302, delta −0,38 : accepté
const put = entryIv({ putCall: "PUT", strike: 595, expiry: "2027-01-16", entryPremium: 7.1302 }, { ...ctx, spot: 602.14 });
check("put proche de la monnaie", "iv" in put ? r3(put.iv) : put, 0.18);

// --- Estimation en continu, volatilité figée à 40 %
check("au cours d'entrée : la prime payée", r3(estimatePremium(call, 0.4, 151.2, NOW)), 6.382);
check("cours à 160", r3(estimatePremium(call, 0.4, 160, NOW)), 12.222);
check("cours à 144", r3(estimatePremium(call, 0.4, 144, NOW)), 3.126);
// Une semaine plus tard, même cours : il reste 14 jours, la prime a fondu
check("14 jours restants", r3(estimatePremium(call, 0.4, 151.2, NOW + 7 * 86_400_000)), 5.33);
// Samedi 9 janv. à 21:00 UTC : 7 jours calendaires, dernière estimation
check("7 jours restants : encore estimée", r3(estimatePremium(call, 0.4, 151.2, NOW + 14 * 86_400_000)), 3.962);
// Dimanche 10 janv. (6 jours) : l'estimation s'arrête
check("6 jours restants : plus d'estimation", estimatePremium(call, 0.4, 151.2, NOW + 15 * 86_400_000), null);
check("cours invalide", estimatePremium(call, 0.4, 0, NOW), null);
check("dernier jour de surveillance des sorties sur prime", lastEstimateDay("2027-01-16"), "2027-01-09");

// --- Niveaux de sortie sur la prime payée 5,30 : +100 % = 10,60 ; −50 % = 2,65
check("gain visé et perte acceptée", premiumLevels(5.3, 100, 50), { target: 10.6, stop: 2.65 });
check("gain seul", premiumLevels(5.3, 60, null), { target: 8.48, stop: null });
check("aucune sortie sur prime", premiumLevels(5.3, null, null), { target: null, stop: null });

// --- Alertes de sortie sur prime : règles de prix sur la valeur estimée
const draft = {
  origin: "MANUAL", originId: null, symbol: "NVDA", ...call, quantity: 2, entryPremium: 5.3,
  targetSpot: null, stopSpot: null, exitBy: null, premiumTargetPct: 100, premiumStopPct: 50,
};
check("deux règles sur prime", premiumExitAlerts(draft as never), [
  { role: "premiumTarget", type: "PRICE_ABOVE", threshold: 10.6, note: "Plan NVDA 16 JAN 27 150 C : gain visé sur la prime atteint, vendre" },
  { role: "premiumStop", type: "PRICE_BELOW", threshold: 2.65, note: "Plan NVDA 16 JAN 27 150 C : perte acceptée sur la prime atteinte, sortir" },
]);
check("aucune sortie sur prime demandée", premiumExitAlerts({ ...draft, premiumTargetPct: null, premiumStopPct: null } as never), []);

// --- Mesure d'écart : cours du sous-jacent à l'instant de la cotation d'option
const T = Date.UTC(2027, 0, 4, 15, 0);
const history = [{ ts: T - 120_000, last: 150 }, { ts: T - 30_000, last: 151 }, { ts: T + 70_000, last: 152 }];
check("point le plus proche", spotAt(history, T, 90_000), 151);
check("hors tolérance", spotAt(history, T + 300_000, 90_000), null);
check("historique vide", spotAt([], T, 90_000), null);
check("médiane des écarts absolus (impair)", medianAbs([-4, 10, 2]), 4);
check("médiane (pair)", medianAbs([-4, 10, 2, -20]), 7);
check("aucune mesure", medianAbs([]), null);

// --- Recalage de la volatilité sur une cotation de clôture
// Lundi 28 déc. 2026, 16 h à New York : 19 jours avant la clôture du 16 janv.
// Références (Black-Scholes à taux nul) : call 150, cours 151,20, milieu 5,30 → 34,12 % ; put 150, cours 148, milieu 6,00 → 36,40 %
const CLOSE = Date.UTC(2026, 11, 28, 21, 0);
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const recal = (quote: object, current = 0.4, contract: object = call) => {
  const r = recalibratedIv(contract as typeof call, { bid: 5.2, ask: 5.4, spot: 151.2, atMs: CLOSE, ...quote }, current);
  return "iv" in r ? r4(r.iv) : r.reason;
};
check("recalage sur le milieu de fourchette", recal({}), 0.3412);
check("recalage d'un put", recal({ bid: 5.9, ask: 6.1, spot: 148 }, 0.4, { ...call, putCall: "PUT" }), 0.364);
// Fourchette de 0,74 pour un milieu de 5,30 : 14 %
check("fourchette de 14 % : acceptée", recal({ bid: 4.93, ask: 5.67 }), 0.3412);
// Fourchette de 1,00 pour un milieu de 5,30 : 19 %
check("fourchette de 19 % : refusée", recal({ bid: 4.8, ask: 5.8 }), "fourchette trop large (19 % du milieu)");
check("pas d'acheteur", recal({ bid: null }), "fourchette absente");
check("vendeur sous l'acheteur", recal({ bid: 5.4, ask: 5.2 }), "fourchette absente");
// Milieu 1,00 sous la valeur intrinsèque de 1,20
check("cotation sous la valeur intrinsèque", recal({ bid: 0.95, ask: 1.05 }), "cotation incohérente avec le cours du sous-jacent");
check("cours du sous-jacent absent", recal({ spot: 0 }), "cours du sous-jacent indisponible");
// 34,12 % contre 80 % : rapport 0,43 ; contre 17 % : 2,007 ; contre 17,1 % : 1,995
check("volatilité divisée par plus de deux", recal({}, 0.8), "volatilité hors bornes par rapport à la précédente");
check("volatilité plus que doublée", recal({}, 0.17), "volatilité hors bornes par rapport à la précédente");
check("juste sous le double : acceptée", recal({}, 0.171), 0.3412);
// Lundi 11 janv. : 5 jours avant l'échéance
check("à moins de 7 jours : plus de recalage", recal({ atMs: Date.UTC(2027, 0, 11, 21, 0) }), "échéance à moins de 7 jours");

if (failures) {
  console.error(`${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("Prime estimée : tous les contrôles passent.");
