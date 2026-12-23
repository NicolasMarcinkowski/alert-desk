/* Contrôle du moteur d'étude des règles (lot 3) : statistiques, tests
 * multiples, règles systématiques, causalité et non-chevauchement. */
import {
  benjaminiHochberg,
  normalCdf,
  runStudy,
  wilson,
  STUDY_PROTOCOL,
} from "../../src/lib/rules/study.ts";
import { SYSTEMATIC_RULES } from "../../src/lib/rules/systematic.ts";
import { detectorStrategy, barsWithLive, PLANS } from "../../src/lib/rules/plan.ts";
import type { RuleDefinition } from "../../src/lib/rules/types.ts";
import { pullbackReference, rsi2Reference } from "../../src/lib/rules/reference-plans.ts";
import { pullbackEma20 } from "../../src/lib/setups/strategies.ts";
import type { StrategyInput } from "../../src/lib/setups/strategies.ts";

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
const near = (x: number | null | undefined, y: number, eps = 1e-4) =>
  x !== null && x !== undefined && Math.abs(x - y) < eps;

// --- Statistiques de base (valeurs de référence connues)
// Wilson 95 % pour 50 succès sur 100 : [0,4038 ; 0,5962]
const w = wilson(50, 100)!;
check("Wilson 50/100", [near(w[0], 0.4038, 5e-4), near(w[1], 0.5962, 5e-4)], [true, true]);
check("Wilson sans donnée", wilson(0, 0), null);
check("Φ(0) = 0,5", near(normalCdf(0), 0.5, 1e-6), true);
check("Φ(1,96) ≈ 0,975", near(normalCdf(1.96), 0.975, 1e-3), true);
check("Φ(−1,96) ≈ 0,025", near(normalCdf(-1.96), 0.025, 1e-3), true);

// --- Benjamini-Hochberg à 5 % : p = 0,001 / 0,02 / 0,03 / 0,2 → seuils
// 0,0125 / 0,025 / 0,0375 / 0,05 → les trois premières sont retenues.
check("BH retient 3 sur 4", [...benjaminiHochberg([0.2, 0.001, 0.03, 0.02], 0.05)].sort(), [1, 2, 3]);
// Une hypothèse non testée (null) ne compte pas dans la famille : m = 2,
// seuils 0,025 / 0,05 → 0,02 retenue, 0,06 non.
check("BH ignore les non testées", [...benjaminiHochberg([null, 0.06, 0.02], 0.05)], [2]);
// Piège classique : 0,04 seule sur 5 hypothèses ne passe pas (seuil 0,01)
check("BH : 0,04 parmi 5 ne passe pas", [...benjaminiHochberg([0.04, 0.5, 0.6, 0.7, 0.8], 0.05)], []);

// --- Règles systématiques : cas positif et négatif en bougies synthétiques
const DAY = 86_400_000;
const T0 = Date.UTC(2020, 0, 6, 14, 30);
const flat = (n: number, price = 100, v = 1000) =>
  Array.from({ length: n }, (_, i) => ({ t: T0 + i * DAY, o: price, h: price + 1, l: price - 1, c: price, v }));
const rule = (key: string) => SYSTEMATIC_RULES.find((r) => r.key === key)!;
{
  // 254 séances plates (plus haut 101), puis clôture à 102 → nouveau plus haut d'un an
  const bars = flat(254);
  bars.push({ t: T0 + 254 * DAY, o: 100, h: 103, l: 100, c: 102, v: 1000 });
  check("plus haut 52 semaines : détecté", rule("plus_haut_52s").detect(bars), true);
  // le lendemain, encore au-dessus : ce n'est plus la PREMIÈRE clôture au-dessus
  const next = [...bars, { t: T0 + 255 * DAY, o: 102, h: 105, l: 102, c: 104, v: 1000 }];
  check("plus haut 52 semaines : pas de redite le lendemain", rule("plus_haut_52s").detect(next), false);
  check("plus haut 52 semaines : historique trop court", rule("plus_haut_52s").detect(bars.slice(-100)), false);
}
{
  // Gap +4 %, volume ×3, clôture dans la moitié haute → détecté
  const bars = flat(30);
  bars.push({ t: T0 + 30 * DAY, o: 104, h: 108, l: 103, c: 107, v: 3000 });
  check("bond sur volume : détecté", rule("gap_volume").detect(bars), true);
  const weakVolume = [...flat(30), { t: T0 + 30 * DAY, o: 104, h: 108, l: 103, c: 107, v: 1500 }];
  check("bond sur volume : volume insuffisant", rule("gap_volume").detect(weakVolume), false);
  const faded = [...flat(30), { t: T0 + 30 * DAY, o: 104, h: 108, l: 100, c: 101, v: 3000 }];
  check("bond sur volume : clôture en bas de bougie", rule("gap_volume").detect(faded), false);
  const smallGap = [...flat(30), { t: T0 + 30 * DAY, o: 102, h: 108, l: 101, c: 107, v: 3000 }];
  check("bond sur volume : gap de 2 % seulement", rule("gap_volume").detect(smallGap), false);
}
{
  // 200 séances à 100 puis hausse régulière : la moyenne 50 finit par croiser la 200
  const bars = flat(200);
  let crossed = -1;
  for (let i = 0; i < 60 && crossed < 0; i++) {
    const p = 100 + (i + 1);
    bars.push({ t: T0 + (200 + i) * DAY, o: p, h: p + 1, l: p - 1, c: p, v: 1000 });
    if (rule("croix_doree").detect(bars)) crossed = i;
  }
  check("croix dorée : se produit dès la première hausse", crossed, 0);
  const after = [...bars, { t: T0 + 300 * DAY, o: 150, h: 151, l: 149, c: 150, v: 1000 }];
  check("croix dorée : un seul jour de croisement", rule("croix_doree").detect(after), false);
  check("croix de la mort : pas en hausse", rule("croix_de_la_mort").detect(bars), false);
}

// --- Plan commun : la bougie du jour est obligatoire, niveaux en ATR
{
  const bars = flat(40).map((b, i) => ({ ...b, h: 101 + (i % 2), l: 99 }));
  const today = bars[bars.length - 1];
  const input: StrategyInput = {
    symbol: "TEST", etf: true, bars, live: 100, options: null, ivRank: null,
    earnings: { known: true, date: null }, now: today.t + 3_600_000,
  };
  check("bougie du jour présente", barsWithLive(input)?.length, 40);
  check("bougie du jour absente → pas d'évaluation", barsWithLive({ ...input, now: today.t + 2 * DAY }), null);
  const always = detectorStrategy({ key: "toujours", direction: "CALL", minBars: 5, detect: () => true, plan: "COURT" });
  const signal = always(input);
  const ok = signal !== null && !("skipped" in signal);
  check("détecteur → signal complet", ok, true);
  if (ok && signal && !("skipped" in signal)) {
    const atr = signal.atrAtSignal;
    check("plan COURT : stop à 1,5 ATR, objectif à 3 ATR, 10 séances, entrée ancrée",
      [near(signal.entry - signal.stop, PLANS.COURT.stopAtr * atr, 0.011), near(signal.target1 - signal.entry, PLANS.COURT.targetAtr * atr, 0.011), signal.timeStopDays, signal.entryMode],
      [true, true, 10, "next_open_anchored"]);
  }
  const put = detectorStrategy({ key: "toujours_put", direction: "PUT", minBars: 5, detect: () => true, plan: "SUIVI" })(input);
  if (put !== null && !("skipped" in put)) {
    check("plan SUIVI en baisse : stop au-dessus, objectif en dessous, 20 séances",
      [put.stop > put.entry, put.target1 < put.entry, put.timeStopDays], [true, true, 20]);
  }
}

// --- Plans de référence : mêmes niveaux que la règle, sans ses filtres
{
  // 30 séances closes parfaitement plates : clôture 100, haut 101, bas 99.
  // ATR14 = 2 (amplitude constante), EMA20 = 100, plus-haut de la veille 101,
  // plus-bas 5 jours 99. Entrée = max(101 × 1,0005 ; 100) = 101,0505 → 101,05 ;
  // stop = 99 − 0,5 × 2 = 98 ; R = 3,0505 ; objectif = 101,0505 + 1,5 × 3,0505 = 105,62625 → 105,63.
  const bars = flat(31);
  const today = bars[bars.length - 1];
  const input: StrategyInput = {
    symbol: "TEST", etf: true, bars, live: 100, options: null, ivRank: null,
    earnings: { known: true, date: null }, now: today.t + 3_600_000,
  };
  const ref = pullbackReference(input);
  const ok = ref !== null && !("skipped" in ref);
  check("référence du repli : plan calculé", ok, true);
  if (ref !== null && !("skipped" in ref)) {
    check("référence du repli : niveaux à la main", [ref.entry, ref.stop, ref.target1, ref.entryMode, ref.entryWindowDays, ref.timeStopDays], [101.05, 98, 105.63, "level_cross", 3, 10]);
  }
  // Sur ces mêmes bougies la RÈGLE, elle, ne signale rien (pas de tendance haussière établie)
  check("la règle filtre là où la référence ne filtre pas", pullbackEma20(input), { skipped: "historique de bougies insuffisant (il faut ~220 séances)" });
  const rsi = rsi2Reference(input);
  if (rsi !== null && !("skipped" in rsi)) {
    check("référence RSI 2 : clôture, stop à 1 ATR, sortie SMA5", [rsi.entry, rsi.stop, rsi.entryMode, rsi.exitRule, rsi.timeStopDays], [100, 98, "signal_close", "close_above_sma5", 5]);
  }
  check("référence RSI 2 : ETF uniquement", rsi2Reference({ ...input, etf: false }), null);
}

// --- Étude : causalité, non-chevauchement, verdict d'une règle sans avantage
{
  // 900 séances d'une marche déterministe (pas de hasard : générateur congruentiel)
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  let price = 100;
  const bars = Array.from({ length: 900 }, (_, i) => {
    const o = price;
    const c = Math.max(5, o * (1 + (rnd() - 0.49) * 0.03));
    price = c;
    return { t: T0 + i * DAY, o, h: Math.max(o, c) * 1.005, l: Math.min(o, c) * 0.995, c, v: 1000 + Math.floor(rnd() * 500) };
  });
  const calls: { now: number; last: number; len: number; future: boolean }[] = [];
  const spied: RuleDefinition = {
    key: "espion", label: "Espion", theorem: "Entre chaque jour possible.", family: "tendance",
    direction: "CALL", plan: "COURT", referenceKind: "identique",
    fn: (input) => {
      const last = input.bars[input.bars.length - 1];
      calls.push({ now: input.now!, last: last.t, len: input.bars.length, future: input.bars.some((b) => b.t > input.now!) });
      return detectorStrategy({ key: "espion", direction: "CALL", minBars: 5, detect: () => true, plan: "COURT" })(input);
    },
  };
  const never: RuleDefinition = { ...spied, key: "jamais", label: "Jamais", fn: () => null };
  const [study, empty] = await runStudy([spied, never], [{ symbol: "TEST", etf: true, bars }], bars);
  check("causalité : aucune bougie postérieure à l'instant évalué", calls.some((c) => c.future), false);
  check("causalité : la dernière bougie est celle du jour évalué", calls.every((c) => c.now - c.last === 6 * 3_600_000), true);
  check("fenêtre plafonnée comme le scanner", Math.max(...calls.map((c) => c.len)) <= STUDY_PROTOCOL.windowBars, true);
  // Non-chevauchement : la règle « signale » à chaque appel, donc chaque appel
  // ouvre un trade ; les jours où une position est ouverte ne sont pas évalués.
  check("non-chevauchement : bien moins d'appels que de séances", calls.length < 300, true);
  const gaps = calls.slice(1).map((c, i) => Math.round((c.now - calls[i].now) / DAY));
  check("non-chevauchement : au moins 4 jours entre deux signaux (1 séance + 3 jours de calme)", Math.min(...gaps) >= 4, true);
  check("signaux = trades + annulés + ouverts", study.signals, study.overall.n + study.cancelled + study.open);
  // Une règle qui entre n'importe quand EST la référence : son avantage doit être petit
  check("entrée quelconque : avantage proche de zéro", Math.abs(study.overall.edgeR ?? 9) < 0.15, true);
  check("entrée quelconque : jamais validée", study.verdict !== "VALIDEE", true);
  check("échantillon final = 2 dernières années", study.holdoutFrom, new Date(bars[899].t - 730 * DAY).toISOString().slice(0, 10));
  check("règle muette : aucun cas, non concluante, sans rang", [empty.overall.n, empty.verdict, empty.rank], [0, "NON_CONCLUANTE", null]);
  check("règle muette : la raison est dite", empty.reasons.length > 0, true);
  check("qualité de référence reportée", [study.reference, study.referenceMismatches], ["identique", 0]);
  // Même règle, déclarée avec une référence seulement approchée : jamais validée, et la raison est donnée
  const [approx] = await runStudy([{ ...spied, key: "approx", referenceKind: "approchée" }], [{ symbol: "TEST", etf: true, bars }], bars);
  check("référence approchée : jamais validée", [approx.verdict !== "VALIDEE", approx.reasons.some((r) => r.includes("approchée"))], [true, true]);
}

if (failures) {
  console.error(`${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("Tous les contrôles rules-study passent.");
