/* Pilote d'avis IA des Opportunités : modes explicites, plafonds bornés, événements admissibles, bilan, second message (pur). */
import {
  adviceReport, aiSettings, DEFAULT_DAILY_MAX, DEFAULT_MONTHLY_MAX, DEFAULT_TIMEOUT_MS, eligibility, HARD_MONTHLY_MAX,
} from "../../src/lib/opportunities/advice.ts";
import { parseReview } from "../../src/lib/opportunities/analysis.ts";
import { adviceMessage } from "../../src/lib/opportunities/delivery.ts";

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

// --- Modes : aucun appel sans choix explicite, jamais sans la clé dédiée
const mode = (env: Record<string, string>) => aiSettings(env).mode;
check("rien de configuré : suivi local", mode({}), "local");
check("clé seule : suivi local, et c'est dit", [mode({ OPPORTUNITIES_RUNNER_TOKEN: "k" }), aiSettings({ OPPORTUNITIES_RUNNER_TOKEN: "k" }).note?.startsWith("liaison configurée, mode non choisi")], ["local", true]);
check("mode demandé sans jeton interne : suivi local", [mode({ OPPORTUNITIES_AI_MODE: "avis" }), aiSettings({ OPPORTUNITIES_AI_MODE: "avis" }).note], ["local", "mode demandé sans jeton interne : aucun appel"]);
check("avis ponctuel", mode({ OPPORTUNITIES_RUNNER_TOKEN: "k", OPPORTUNITIES_AI_MODE: " Avis " }), "avis");
check("expérience comparative", mode({ OPPORTUNITIES_RUNNER_TOKEN: "k", OPPORTUNITIES_AI_MODE: "experience" }), "experience");
check("mode inconnu : suivi local", mode({ OPPORTUNITIES_RUNNER_TOKEN: "k", OPPORTUNITIES_AI_MODE: "tout" }), "local");
check("la clé d'un autre module n'active rien", mode({ OPPORTUNITIES_OPENAI_KEY: "k", RADAR_OPENAI_KEY: "k", ANTHROPIC_API_KEY: "k", OPPORTUNITIES_AI_MODE: "avis" }), "local");

// --- Plafonds et délai : valeurs initiales, bornes dures, saisie illisible = défaut
const s0 = aiSettings({});
check("valeurs initiales", [s0.dailyMax, s0.monthlyMax, s0.timeoutMs], [DEFAULT_DAILY_MAX, DEFAULT_MONTHLY_MAX, DEFAULT_TIMEOUT_MS]);
check("valeurs initiales chiffrées", [DEFAULT_DAILY_MAX, DEFAULT_MONTHLY_MAX, DEFAULT_TIMEOUT_MS], [30, 400, 8000]);
const s1 = aiSettings({ OPPORTUNITIES_AI_DAILY_MAX: "5", OPPORTUNITIES_AI_MONTHLY_MAX: "90", OPPORTUNITIES_AI_TIMEOUT_MS: "2500" });
check("réglages lus", [s1.dailyMax, s1.monthlyMax, s1.timeoutMs], [5, 90, 2500]);
const s2 = aiSettings({ OPPORTUNITIES_AI_DAILY_MAX: "100000", OPPORTUNITIES_AI_MONTHLY_MAX: "999999", OPPORTUNITIES_AI_TIMEOUT_MS: "60000" });
check("bornes dures : jamais plus que le calcul de coût", [s2.dailyMax, s2.monthlyMax, s2.timeoutMs], [500, HARD_MONTHLY_MAX, 8000]);
const s3 = aiSettings({ OPPORTUNITIES_AI_DAILY_MAX: "-3", OPPORTUNITIES_AI_MONTHLY_MAX: "beaucoup", OPPORTUNITIES_AI_TIMEOUT_MS: "1e9" });
check("saisie illisible : valeur initiale", [s3.dailyMax, s3.monthlyMax, s3.timeoutMs], [30, 400, 8000]);
check("zéro : plafond fermé, pas de défaut", aiSettings({ OPPORTUNITIES_AI_DAILY_MAX: "0" }).dailyMax, 0);
// Coût au plafond initial : 5 000 jetons d'entrée au plus, 300 en sortie, 0,10 $ et 0,50 $ par million
const perCall = (5_000 * 0.1 + 300 * 0.5) / 1e6;
check("coût mensuel au plafond initial, en dollars", Math.round(DEFAULT_MONTHLY_MAX * perCall * 100) / 100, 0.26);

// --- Événements admissibles
const base = { mode: "avis" as const, owner: null, filterPassed: true as boolean | null, sinceDetectionMs: 40, newsCount: 2 };
check("cassure commune, filtre favorable", eligibility(base), { ask: true, control: false });
check("filtre non favorable : appel évité", eligibility({ ...base, filterPassed: false }), { ask: false, state: "SKIPPED" });
check("filtre incomplet : appel évité", eligibility({ ...base, filterPassed: null }), { ask: false, state: "SKIPPED" });
check("alerte privée, filtre défavorable : son titulaire a consenti", eligibility({ ...base, owner: "u1", filterPassed: false }), { ask: true, control: false });
check("détection traitée trop tard", eligibility({ ...base, sinceDetectionMs: 10_000 }), { ask: false, state: "LATE" });
check("suivi local", eligibility({ ...base, mode: "local" }), { ask: false, state: "OFF" });
check("expérience : témoin sur une cassure commune avec actualités", eligibility({ ...base, mode: "experience" }), { ask: true, control: true });
check("expérience sans actualité : pas de témoin", eligibility({ ...base, mode: "experience", newsCount: 0 }), { ask: true, control: false });
check("expérience, fiche privée : jamais de témoin", eligibility({ ...base, mode: "experience", owner: "u1" }), { ask: true, control: false });

// --- Avis : conclusion, argument contraire, données manquantes ; anciennes fiches lisibles
const v3 = { verdict: "WAIT", reason: "Cassure sans volume.", risk: "Retour sous le niveau.", missing: "Volume de la séance." };
check("avis complet", parseReview(v3), v3);
check("avis d'avant la version 3", parseReview({ verdict: "WATCH", reason: "Mouvement", risk: "Repli" }), { verdict: "WATCH", reason: "Mouvement", risk: "Repli" });
check("données manquantes avec un lien", parseReview({ ...v3, missing: "voir https://x.example" }), null);
check("données manquantes vides", parseReview({ ...v3, missing: " " }), null);
check("données manquantes d'un autre type", parseReview({ ...v3, missing: 3 }), null);

// --- Second message : l'avis, ce qu'il est, rien d'autre
check("second message", adviceMessage({ symbol: "NVDA" }, v3 as never).split("\n"), [
  "À l’essai · NVDA · avis IA : attendre",
  "Cassure sans volume.",
  "Contre : Retour sous le niveau.",
  "Manque : Volume de la séance.",
  "Avis d’un modèle, non vérifié · pas une recommandation",
]);

// --- Bilan : avis rendus, appels évités par raison, tentatives sans avis, retards, délai de l'avis
const row = (state: string, answerMs: number | null = null, lateMs: number | null = null) => ({ state, answerMs, lateMs });
const report = adviceReport([
  row("DONE", 1200), row("DONE", 800), row("DONE", 3000), row("DONE", 1000),
  row("OFF"), row("SKIPPED"), row("SKIPPED"), row("LATE"), row("LIMIT_DAY"), row("LIMIT_MONTH"), row("LIMIT"),
  row("TIMEOUT", null, 9400), row("TIMEOUT"), row("ERROR"), row("PENDING"),
]);
check("bilan", report, {
  events: 15,
  given: 4,
  avoided: { local: 1, filter: 2, lateStart: 1, dayLimit: 1, monthLimit: 2 },
  failed: { timeout: 2, error: 1 },
  lateAnswers: 1,
  pending: 1,
  // 800, 1000, 1200, 3000 : médiane (1000 + 1200) / 2 ; rang ⌈0,95 × 4⌉ = 4
  answer: { n: 4, median: 1100, p95: 3000 },
});
check("bilan vide", adviceReport([]).answer, null);

if (failures > 0) {
  console.error(`\n${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("\nPilote d'avis IA : tous les contrôles passent");
