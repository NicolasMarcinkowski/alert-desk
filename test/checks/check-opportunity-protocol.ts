/* Protocole d'évaluation de l'avis IA et des actualités : tableau de cas calculés à la main, échantillon insuffisant non concluant (pur). */
import { readFileSync } from "node:fs";
import { VERSION } from "../../src/lib/opportunities/detector.ts";
import {
  clusteredMean, evaluateQ1, evaluateQ2, PROTOCOL, t975, type EvaluationRow, type Protocol,
} from "../../src/lib/opportunities/protocol.ts";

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
const r6 = (x: number | null | undefined) => (x === null || x === undefined ? x : Math.round(x * 1e6) / 1e6);

// --- Gel : le protocole porte sur la version en service ; le changer crée un nouveau protocole
check("version gelée = version du détecteur", PROTOCOL.strategyVersion, VERSION);
check("échantillon prospectif pas encore ouvert", PROTOCOL.startDay, null);
const source = readFileSync(new URL("../../src/lib/opportunities/protocol.ts", import.meta.url), "utf8");
check("lecture seule : ni base, ni écriture", /prisma|\.update\(|\.create\(|\.upsert\(|\.delete\(/.test(source), false);

// --- Student 0,975
check("t(1), t(2), t(10), t(30)", [t975(1), t975(2), t975(10), t975(30)], [12.706, 4.303, 2.228, 2.042]);
// Au-delà de 30 degrés, développement de Cornish-Fisher : écart < 0,001 aux valeurs de référence (39 : 2,022691 ; 60 : 2,000298 ; 120 : 1,979930)
check("t(39), t(60), t(120) à 0,001 près", [[39, 2.022691], [60, 2.000298], [120, 1.97993]].map(([df, ref]) => Math.abs(t975(df) - ref) < 0.001), [true, true, true]);

// --- Cas calculés à la main. Trois séances : lun. 1, mar. 2, mer. 3 févr. 2027, détection 10 h à New York,
//     entrée simulée cinq minutes plus tard. Échantillon prospectif ouvert le 1er février.
const P: Protocol = { ...PROTOCOL, startDay: "2027-02-01" };
const at = (day: number, minute = 0) => Date.UTC(2027, 1, day, 15, minute);
const MIN = 60_000;
function ev(symbol: string, day: number, r: number | null, o: Partial<EvaluationRow> & { verdict?: string; late?: boolean } = {}): EvaluationRow {
  const detectedAt = at(day);
  const entryAt = detectedAt + 5 * MIN;
  const { verdict, late, ...rest } = o;
  return {
    symbol, detectedAt, userId: null, strategyVersion: 3, filterPassed: true,
    analysisState: "DONE",
    analysis: verdict ? { verdict, reason: "Test.", risk: "Risque.", mode: "avis" } : { mode: "avis" },
    analyzedAt: late ? entryAt : detectedAt + 1200,
    outcome: { origin: "LIVE", horizon: "1h", executionVersion: 1, status: r === null ? "INSUFFICIENT_DATA" : "RESOLVED", entryAt: r === null ? null : entryAt, netReturnPct: r },
    ...rest,
  };
}
const q1Rows: EvaluationRow[] = [
  ev("NVDA", 1, 1.0, { verdict: "WATCH" }),                         // retenue, gagnante : écart 0
  ev("AMD", 1, -0.6, { verdict: "DISCARD" }),                       // abstention sur une perdante : écart +0,6
  ev("TSLA", 2, 0.4, { verdict: "WAIT" }),                          // abstention sur une gagnante : écart −0,4
  ev("META", 2, -0.2, { verdict: "WATCH" }),                        // retenue, perdante : écart 0
  ev("AAPL", 3, 0.8, { verdict: "WATCH", late: true }),             // avis reçu à l'entrée : exclu
  ev("MSFT", 3, null, { verdict: "WATCH" }),                        // prix absent : exclu, ni perte ni abstention
  ev("AMZN", 3, -0.5, { analysisState: "TIMEOUT", analysis: { mode: "avis", lateMs: 9400 }, analyzedAt: null }), // délai dépassé, réponse tardive
  ev("GOOGL", 3, 0.3, { verdict: "DISCARD" }),                      // abstention sur une gagnante : écart −0,3
  ev("AVGO", 3, 0.5, { analysisState: "ERROR", analysis: { mode: "avis" }, analyzedAt: null }),
  ev("NFLX", 3, 0.5, { analysisState: "LIMIT_DAY", analysis: { mode: "avis" }, analyzedAt: null }),
  ev("PLTR", 3, 0.5, { analysisState: "OFF", analysis: { mode: "local" }, analyzedAt: null }),
  // Hors champ : fiche privée, rejeu, filtre défavorable — exploratoires : avant l'ouverture, autre version
  ev("ARM", 2, 5.0, { verdict: "WATCH", userId: "u1" }),
  ev("TSM", 2, 5.0, { verdict: "WATCH", outcome: { origin: "BACKFILL", horizon: "1h", executionVersion: 1, status: "RESOLVED", entryAt: at(2, 5), netReturnPct: 5 } }),
  ev("JPM", 2, 5.0, { verdict: "WATCH", filterPassed: false }),
  { ...ev("XOM", 2, 5.0, { verdict: "WATCH" }), detectedAt: Date.UTC(2027, 0, 29, 15) },
  ev("MU", 2, 5.0, { verdict: "WATCH", strategyVersion: 2 }),
];
const q1 = evaluateQ1(q1Rows, P);
check("Q1 · effectifs", [q1.included, q1.exploratory, q1.withOutcome, q1.valid, q1.sessions, q1.abstentions], [11, 2, 10, 5, 3, 3]);
check("Q1 · exclusions rapportées à part", [q1.excluded, q1.lateAnswers], [{ absent: 1, late: 1, timeout: 1, failure: 1, limit: 1, notAsked: 1 }, 1]);
check("Q1 · couverture 5 / 10", q1.coverage, 0.5);
// Filtre : (1,0 − 0,6 + 0,4 − 0,2 + 0,3) / 5 = 0,18 ; IA : (1,0 + 0 + 0 − 0,2 + 0) / 5 = 0,16 ; écart −0,02
check("Q1 · moyennes par événement", [r6(q1.localMean), r6(q1.aiMean), r6(q1.difference?.mean)], [0.18, 0.16, -0.02]);
// Écarts 0, +0,6 | −0,4, 0 | −0,3 ; centrés sur −0,02 : séances 0,64, −0,36, −0,28 ; Σ² = 0,6176 ;
// × 3/2 = 0,9264 ; √ = 0,962497 ; / 5 = 0,192499 ; t(2) = 4,303 → ± 0,828325
check("Q1 · incertitude par séance", [r6(q1.difference?.se), r6(q1.difference?.low), r6(q1.difference?.high)], [0.192499, -0.848325, 0.808325]);
check("Q1 · réussite avec dénominateurs", [q1.localHit, q1.aiHit], [{ positive: 3, retained: 5 }, { positive: 1, retained: 2 }]);
check("Q1 · concentration", q1.topSymbol, { symbol: "AMD", share: 0.2 });
check("Q1 · on ne sait pas encore", q1.decision, {
  verdict: "UNKNOWN",
  reasons: ["3 séance(s) sur 40 requises", "5 événements valides sur 60 requis", "couverture 50 % < 80 %"],
});

// --- Q2 : avec et sans actualités, mêmes événements
const exp = (symbol: string, day: number, r: number | null, withNews: string, witness: string | null, o: { witnessLate?: boolean; mode?: string; newsStatus?: string } = {}) => {
  const row = ev(symbol, day, r, { verdict: withNews });
  const entryAt = at(day, 5);
  row.analysis = {
    verdict: withNews, reason: "Test.", risk: "Risque.", mode: o.mode ?? "experience", newsStatus: o.newsStatus ?? "ok", newsUsed: 1,
    ...(witness ? { withoutNews: { verdict: witness, reason: "Témoin.", risk: "Risque." }, controlAt: new Date(o.witnessLate ? entryAt : at(day) + 1500).toISOString() } : {}),
  };
  return row;
};
const q2 = evaluateQ2([
  exp("NVDA", 1, 1.0, "WATCH", "WATCH"),     // d'accord : écart 0
  exp("AMD", 1, -0.6, "DISCARD", "WATCH"),   // désaccord : 0 − (−0,6) = +0,6
  exp("TSLA", 2, 0.4, "WATCH", "WAIT"),      // désaccord : 0,4 − 0 = +0,4
  exp("META", 2, -0.2, "WAIT", "WAIT"),      // deux abstentions : 0
  exp("AAPL", 3, 0.8, "WATCH", "WATCH", { witnessLate: true }), // témoin reçu à l'entrée
  exp("GOOGL", 3, 0.3, "WATCH", null),       // témoin manquant
  exp("AMZN", 3, null, "WATCH", "WATCH"),    // prix absent
  exp("AVGO", 3, 0.9, "WATCH", "DISCARD", { mode: "avis" }),       // hors expérience
  exp("NFLX", 3, 0.9, "WATCH", "DISCARD", { newsStatus: "none" }), // sans actualité : pas de paire
], P);
check("Q2 · effectifs", [q2.eligible, q2.withOutcome, q2.validPairs, q2.sessions, q2.disagreements], [7, 6, 4, 2, 2]);
check("Q2 · exclusions", [q2.excluded.absent, q2.excluded.witnessLate, q2.excluded.witnessMissing], [1, 1, 1]);
check("Q2 · couverture 4 / 6", r6(q2.coverage), 0.666667);
// Avec : (1,0 + 0 + 0,4 + 0) / 4 = 0,35 ; sans : (1,0 − 0,6 + 0 + 0) / 4 = 0,10 ; écart 0,25
check("Q2 · moyennes", [r6(q2.withNewsMean), r6(q2.withoutNewsMean), r6(q2.difference?.mean)], [0.35, 0.1, 0.25]);
// Centrés : séance 1 (−0,25 + 0,35) = 0,10 ; séance 2 (0,15 − 0,25) = −0,10 ; Σ² 0,02 × 2 = 0,04 ; √ 0,2 / 4 = 0,05 ; t(1) 12,706 → ± 0,6353
check("Q2 · incertitude par séance", [r6(q2.difference?.se), r6(q2.difference?.low), r6(q2.difference?.high)], [0.05, -0.3853, 0.8853]);
check("Q2 · réussite avec dénominateurs", [q2.withNewsHit, q2.withoutNewsHit], [{ positive: 2, retained: 2 }, { positive: 1, retained: 2 }]);
check("Q2 · coût de huit appels au plus", [q2.calls, r6(q2.costUsd)], [8, 0.0052]);
check("Q2 · on ne sait pas encore", q2.decision, {
  verdict: "UNKNOWN",
  reasons: ["2 séance(s) sur 40 requises", "4 paires valides sur 40 requis", "couverture 67 % < 80 %"],
});

// --- Protocole non ouvert : rien n'est jugé, tout est exploratoire
const closed = evaluateQ1(q1Rows, PROTOCOL);
check("non commencé", [closed.decision.verdict, closed.included, closed.exploratory], ["NOT_STARTED", 0, 13]);

// --- Grands échantillons construits pour trancher, et ce qui les rend non concluants
const SYMBOLS = ["SPY", "QQQ", "AAPL", "NVDA", "MSFT", "AMZN", "META", "GOOGL", "AMD", "TSLA", "PLTR", "AVGO", "NFLX", "ARM", "TSM", "JPM", "XOM", "MU", "COIN", "IWM"];
const day = (k: number) => Date.UTC(2027, 2, 1 + k, 15);
function sample(sessions: number, perSession: (k: number) => [number, string][], symbolOf = (k: number, i: number) => SYMBOLS[(2 * k + i) % 20]): EvaluationRow[] {
  return Array.from({ length: sessions }, (_, k) => perSession(k).map(([r, verdict], i) => ({
    ...ev(symbolOf(k, i), 1, r, { verdict }), detectedAt: day(k), analyzedAt: day(k) + 1200,
    outcome: { origin: "LIVE", horizon: "1h", executionVersion: 1, status: "RESOLVED", entryAt: day(k) + 5 * MIN, netReturnPct: r },
  }))).flat();
}
const Pm: Protocol = { ...PROTOCOL, startDay: "2027-03-01" };
// L'IA écarte une perdante par séance : écarts 0 et +1 ou +1,5 → moyenne 0,625, borne basse ≈ 0,585
const gain = (k: number): [number, string][] => [[1, "WATCH"], [-(1 + (k % 2) * 0.5), "DISCARD"]];
const big = evaluateQ1(sample(40, gain), Pm);
check("40 séances, 80 événements : apport", [big.decision.verdict, big.sessions, big.valid, r6(big.difference?.mean)], ["GAIN", 40, 80, 0.625]);
check("même effet sur 39 séances : on ne sait pas encore", evaluateQ1(sample(39, gain), Pm).decision.verdict, "UNKNOWN");
check("même effet, 25 événements sans réponse : couverture 76 %, on ne sait pas encore", (() => {
  const timeouts = sample(25, () => [[0.5, "WATCH"]]).map((row) => ({ ...row, analysisState: "TIMEOUT", analysis: { mode: "avis" }, analyzedAt: null }));
  const d = evaluateQ1([...sample(40, gain), ...timeouts], Pm);
  return [d.decision.verdict, r6(d.coverage), d.decision.reasons];
})(), ["UNKNOWN", 0.761905, ["couverture 76 % < 80 %"]]);
check("même effet, un seul titre : on ne sait pas encore", evaluateQ1(sample(40, gain, () => "NVDA"), Pm).decision, { verdict: "UNKNOWN", reasons: ["un titre pèse 100 % > 40 %"] });
// L'IA retient les gagnantes nettes et écarte des miettes de ±0,02 : écart moyen 0, borne haute ≈ 0,003 < 0,05
const flat = (k: number): [number, string][] => [[0.4, "WATCH"], [k % 2 ? 0.02 : -0.02, "DISCARD"]];
const none = evaluateQ1(sample(40, flat), Pm);
check("pas d'apport utile", [none.decision.verdict, r6(none.difference?.mean), (none.difference?.high ?? 1) < 0.05], ["NO_GAIN", 0, true]);
// Un écart réel mais incertain : l'intervalle contient 0 et le seuil
const noisy = evaluateQ1(sample(40, (k) => [[1, "WATCH"], [k % 2 ? -2 : 1.8, "DISCARD"]]), Pm);
check("intervalle à cheval : on ne sait pas encore", noisy.decision, { verdict: "UNKNOWN", reasons: ["l'intervalle contient 0 et le seuil d'intérêt"] });
check("intervalle par séance : une seule séance, pas d'intervalle", clusteredMean([{ day: "a", value: 1 }, { day: "a", value: 2 }]), { n: 2, sessions: 1, mean: 1.5, se: null, low: null, high: null });

if (failures > 0) {
  console.error(`\n${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("\nProtocole d'évaluation : tous les contrôles passent");
