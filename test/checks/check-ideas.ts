/* Contrôle des idées IA : photo du marché transmise au modèle et tri de ses propositions (pur). */
import { snapshotTable, symbolSnapshot, type SymbolSnapshot } from "../../src/lib/ideas/snapshot.ts";
import { addSessions, ideaHoldsSymbol, validateIdeas, type ProposedIdea } from "../../src/lib/ideas/validate.ts";
import { ideaNote } from "../../src/lib/ideas/note.ts";
import { ANSWER_JSON_SCHEMA, parseAnswer } from "../../src/lib/ideas/answer.ts";
import { IDEA_PROVIDERS, isIdeaProvider, strategyKey } from "../../src/lib/ideas/providers.ts";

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

// --- Photo : 210 séances, clôture 100 + 0,5 × i (dernière 204,5), haut = clôture + 1, bas = clôture − 1
const bars = Array.from({ length: 210 }, (_, i) => {
  const c = 100 + 0.5 * i;
  return { t: Date.UTC(2026, 0, 1) + i * 86_400_000, o: c, h: c + 1, l: c - 1, c, v: 1000 };
});
// var1j = 0,5/204 ; var5j = 2,5/202 ; var20j = 10/194,5 ; MM20 = 199,75 ; MM50 = 192,25 ; MM200 = 154,75 ;
// hausse continue → RSI 100 ; amplitude vraie = 2 chaque jour → ATR 2 ; plus haut 20 j = 205,5 ; plus bas = 195 − 1
check("ligne d'un titre", symbolSnapshot("NVDA", false, bars, { known: true, date: "2027-02-24" }), {
  symbol: "NVDA", etf: false, close: 204.5, d1: 0.2, d5: 1.2, d20: 5.1,
  vsSma20: 2.4, vsSma50: 6.4, vsSma200: 32.1, rsi14: 100, atr: 2, high20: 205.5, low20: 194,
  earnings: "2027-02-24", ivAtm: null, ivRank: null, putCall: null,
});
// Mesures d'options de la photo nocturne : 32,46 % de volatilité implicite, rang 71,6, put/call 0,8349
check("colonnes d'options", (({ ivAtm, ivRank, putCall }) => ({ ivAtm, ivRank, putCall }))(symbolSnapshot("NVDA", false, bars, null, { atmIv: 0.3246, ivRank: 71.6, putCallOi: 0.8349 })!), { ivAtm: 32.5, ivRank: 72, putCall: 0.83 });
check("rang de volatilité pas encore connu", symbolSnapshot("NVDA", false, bars, null, { atmIv: 0.3, ivRank: null, putCallOi: null })?.ivRank, null);
const earningsOf = (etf: boolean, e: { known: boolean; date: string | null } | null) => symbolSnapshot("X", etf, bars, e)?.earnings;
check("ETF : résultats sans objet", earningsOf(true, null), "sans objet");
check("aucune publication connue sur l'horizon", earningsOf(false, { known: true, date: null }), "aucune");
check("calendrier indisponible", earningsOf(false, { known: false, date: null }), "inconnue");
check("aucune information", earningsOf(false, null), "inconnue");
check("historique trop court (200 séances)", symbolSnapshot("X", false, bars.slice(10), null), null);
check("tableau pour le modèle", snapshotTable([
  symbolSnapshot("SPY", true, bars, null)!,
  symbolSnapshot("QQQ", true, bars, null, { atmIv: 0.185, ivRank: 40, putCallOi: 1.2 })!,
]).split("\n"), [
  "titre | clôture | var1j% | var5j% | var20j% | vsMM20% | vsMM50% | vsMM200% | RSI14 | ATR14 | haut20j | bas20j | résultats | IVATM% | rangIV | P/C",
  "SPY | 204.5 | 0.2 | 1.2 | 5.1 | 2.4 | 6.4 | 32.1 | 100 | 2 | 205.5 | 194 | sans objet | n.d. | n.d. | n.d.",
  "QQQ | 204.5 | 0.2 | 1.2 | 5.1 | 2.4 | 6.4 | 32.1 | 100 | 2 | 205.5 | 194 | sans objet | 18.5 | 40 | 1.2",
]);

// --- Séances de validité (week-ends sautés) : lundi 28 déc. + 2 = mercredi 30 ; vendredi 8 janv. + 2 = mardi 12
check("deux séances après un lundi", addSessions("2026-12-28", 2), "2026-12-30");
check("deux séances après un vendredi", addSessions("2027-01-08", 2), "2027-01-12");
check("zéro séance", addSessions("2026-12-28", 0), "2026-12-28");

// --- Tri des propositions : NVDA clôture 150, ATR 4 ; SPY (ETF) clôture 600, ATR 6
const snap = (symbol: string, close: number, atr: number, etf: boolean, earnings: string): SymbolSnapshot => ({
  symbol, etf, close, d1: 0, d5: 0, d20: 0, vsSma20: 0, vsSma50: 0, vsSma200: 0, rsi14: 50, atr, high20: close, low20: close, earnings, ivAtm: null, ivRank: null, putCall: null,
});
const snapshots = new Map([
  ["NVDA", snap("NVDA", 150, 4, false, "aucune")],
  ["SPY", snap("SPY", 600, 6, true, "sans objet")],
  ["AAPL", snap("AAPL", 250, 5, false, "2027-01-15")],
  ["MSFT", snap("MSFT", 480, 8, false, "inconnue")],
  ["AMD", snap("AMD", 120, 3, false, "2027-01-20")],
  ["TSLA", snap("TSLA", 400, 10, false, "aucune")],
]);
const today = "2026-12-28";
const ctx = { today, snapshots, openSymbols: new Set<string>() };
const thesis = "Cassure du plus haut de 20 jours au-dessus des moyennes ; tort sous 148.";
// Entrée à 0,5 ATR, stop à 1 ATR, objectif à 1,5 fois le risque, 3 séances
const call: ProposedIdea = { symbol: "NVDA", direction: "CALL", entryLevel: 152, stopSpot: 148, targetSpot: 158, validDays: 3, thesis };

check("call valide", validateIdeas([call], ctx), {
  kept: [{ ...call, validUntil: "2026-12-30", spotAtCreation: 150 }],
  rejected: [],
});
const put: ProposedIdea = { symbol: "nvda", direction: "PUT", entryLevel: 148, stopSpot: 152, targetSpot: 142, validDays: 1, thesis };
check("put valide, titre normalisé, valable le jour même", validateIdeas([put], ctx).kept.map((i) => [i.symbol, i.validUntil]), [["NVDA", "2026-12-28"]]);

const reason = (patch: Partial<ProposedIdea>, c = ctx) => validateIdeas([{ ...call, ...patch }], c).rejected[0]?.reason ?? "retenue";
check("titre hors univers", reason({ symbol: "ZZZZ" }), "titre hors de l'univers suivi");
check("niveau non numérique", reason({ entryLevel: NaN }), "niveaux invalides");
check("validité de 6 séances", reason({ validDays: 6 }), "validité hors de 1 à 5 séances");
check("validité non entière", reason({ validDays: 2.5 }), "validité hors de 1 à 5 séances");
check("call : entrée sous la clôture", reason({ entryLevel: 149 }), "niveau d'entrée déjà franchi");
check("put : entrée au-dessus de la clôture", reason({ direction: "PUT", entryLevel: 151, stopSpot: 155, targetSpot: 145 }), "niveau d'entrée déjà franchi");
// 160 = 2,5 ATR au-dessus de 150
check("entrée trop loin", reason({ entryLevel: 160, stopSpot: 156, targetSpot: 166 }), "entrée à 2.5 ATR de la clôture (0.1 à 2 attendus)");
check("stop du mauvais côté", reason({ stopSpot: 153 }), "stop du mauvais côté de l'entrée");
// stop à 151 = 0,25 ATR sous l'entrée
check("stop trop serré", reason({ stopSpot: 151 }), "stop à 0.3 ATR de l'entrée (0.5 à 3 attendus)");
// stop à 138 = 3,5 ATR
check("stop trop large", reason({ stopSpot: 138, targetSpot: 170 }), "stop à 3.5 ATR de l'entrée (0.5 à 3 attendus)");
check("objectif du mauvais côté", reason({ targetSpot: 151 }), "objectif du mauvais côté de l'entrée");
// objectif à 2 pour un risque de 4
check("gain inférieur au risque", reason({ targetSpot: 154 }), "gain visé de 0.5 fois le risque (au moins 1)");
check("gain égal au risque : accepté", reason({ targetSpot: 156 }), "retenue");
check("date de résultats inconnue", reason({ symbol: "MSFT", entryLevel: 484, stopSpot: 476, targetSpot: 496 }), "date de résultats inconnue");
// AAPL publie le 15 janv. : 18 jours après le 28 déc.
check("résultats dans 18 jours", reason({ symbol: "AAPL", entryLevel: 252, stopSpot: 247, targetSpot: 260 }), "résultats dans les 21 jours");
// AMD publie le 20 janv. : 23 jours
check("résultats dans 23 jours : accepté", reason({ symbol: "AMD", entryLevel: 121, stopSpot: 118, targetSpot: 126 }), "retenue");
check("ETF : pas de contrôle de résultats", reason({ symbol: "SPY", entryLevel: 603, stopSpot: 597, targetSpot: 612 }), "retenue");
check("thèse trop courte", reason({ thesis: "Ça monte." }), "thèse trop courte ou trop longue");
check("thèse avec un lien", reason({ thesis: "Voir https://exemple.test pour le détail de cette idée." }), "thèse contenant un lien");
check("idée déjà ouverte sur le titre", reason({}, { ...ctx, openSymbols: new Set(["NVDA"]) }), "idée déjà ouverte ou encore suivie sur ce titre");

// ── Un titre reste tenu tant que le suivi de l'idée entrée n'est pas soldé (PROMPT_VERSION 5) ──
{
  const live = (state: string, optionState = "WAITING", origin = "LIVE") => ({ origin, state, optionState });
  check("entrée encore surveillée", ideaHoldsSymbol({ validUntil: today, tracking: null }, today), true);
  // Défaut constaté : idée valable jusqu'au 28, entrée le 28, position tenue jusqu'à cinq séances après
  check("fenêtre d'entrée passée, position du suivi ouverte", ideaHoldsSymbol({ validUntil: "2026-12-24", tracking: live("OPEN", "OPEN") }, today), true);
  check("titre soldé, option en attente de revente", ideaHoldsSymbol({ validUntil: "2026-12-24", tracking: live("TARGET", "OPEN") }, today), true);
  check("suivi pas encore mis à jour après la fenêtre", ideaHoldsSymbol({ validUntil: "2026-12-24", tracking: live("WAITING") }, today), true);
  check("suivi soldé : titre libre", ideaHoldsSymbol({ validUntil: "2026-12-24", tracking: live("STOPPED", "CLOSED") }, today), false);
  check("jamais entrée : titre libre", ideaHoldsSymbol({ validUntil: "2026-12-24", tracking: live("NO_ENTRY", "NO_ENTRY") }, today), false);
  check("rejeu (BACKFILL) : ne tient pas le titre", ideaHoldsSymbol({ validUntil: "2026-12-24", tracking: live("OPEN", "OPEN", "BACKFILL") }, today), false);
  check("sans suivi, fenêtre passée : titre libre", ideaHoldsSymbol({ validUntil: "2026-12-24", tracking: null }, today), false);
}

// Lot : deux idées sur NVDA, puis trois autres titres → la 2e NVDA et la 4e idée valide sont écartées
const tsla: ProposedIdea = { ...call, symbol: "TSLA", entryLevel: 405, stopSpot: 395, targetSpot: 420 };
const spy: ProposedIdea = { ...call, symbol: "SPY", entryLevel: 603, stopSpot: 597, targetSpot: 612 };
const amd: ProposedIdea = { ...call, symbol: "AMD", entryLevel: 121, stopSpot: 118, targetSpot: 126 };
const batch = validateIdeas([call, { ...call, entryLevel: 153 }, tsla, spy, amd], ctx);
check("au plus trois idées, une par titre", [batch.kept.map((i) => i.symbol), batch.rejected], [
  ["NVDA", "TSLA", "SPY"],
  [{ symbol: "NVDA", reason: "idée déjà ouverte ou encore suivie sur ce titre" }, { symbol: "AMD", reason: "au-delà de 3 idées" }],
]);
check("liste vide : rien à faire", validateIdeas([], ctx), { kept: [], rejected: [] });

check(
  "consigne de l'alerte d'entrée",
  ideaNote({ direction: "CALL", symbol: "NVDA", targetSpot: 158, stopSpot: 148 }, "Codex"),
  `NVDA · Hausse du titre · Codex à l’essai\nObjectif 158,00 $ · Stop 148,00 $\nHistorique insuffisant pour juger l’objectif.\nAucun contrat d’option sélectionné. Aucun ordre passé.`
);

// --- Auteurs et réponse reçue du lanceur externe
check("auteurs", [IDEA_PROVIDERS, isIdeaProvider("codex"), isIdeaProvider("gemini"), isIdeaProvider(undefined)], [["claude", "codex"], true, false, false]);
check("une clé de mesure par auteur", [strategyKey("claude"), strategyKey("codex")], ["idee_ia_claude", "idee_ia_codex"]);
const answer = { summary: "Marché haussier.", ideas: [call] };
// La réponse lue reprend les champs dans l'ordre du schéma
const read = { summary: "Marché haussier.", ideas: [{ symbol: "NVDA", direction: "CALL", entryLevel: 152, targetSpot: 158, stopSpot: 148, validDays: 3, thesis }], opens: [], closes: [] };
check("réponse conforme", parseAnswer(answer), read);
check("aucune idée : conforme", parseAnswer({ summary: "Rien ne se détache.", ideas: [] }), { summary: "Rien ne se détache.", ideas: [], opens: [], closes: [] });
check("champs en trop ignorés", parseAnswer({ ...answer, note: "x", ideas: [{ ...call, confidence: 0.9 }] }), read);
const bad = (patch: object) => parseAnswer({ ...answer, ideas: [{ ...call, ...patch }] });
check("réponses refusées", [
  parseAnswer(null), parseAnswer("texte"), parseAnswer([answer]), parseAnswer({ ideas: [] }), parseAnswer({ summary: "x", ideas: "aucune" }),
  bad({ direction: "LONG" }), bad({ entryLevel: "152" }), bad({ thesis: 3 }), bad({ validDays: null }), bad({ symbol: undefined }),
  parseAnswer({ summary: "x".repeat(2001), ideas: [] }), parseAnswer({ summary: "x", ideas: Array(21).fill(call) }),
], Array(12).fill(null));
// Le schéma donné aux lignes de commande exige exactement les champs lus par parseAnswer
check("schéma : champs exigés", [ANSWER_JSON_SCHEMA.required, [...ANSWER_JSON_SCHEMA.properties.ideas.items.required].sort(), ANSWER_JSON_SCHEMA.properties.ideas.items.additionalProperties], [["summary", "ideas", "opens", "closes"], Object.keys(call).sort(), false]);
// Ordres du portefeuille simulé : mêmes exigences, listes absentes = listes vides
const buy = { symbol: "NVDA", right: "CALL", expiryDays: 14, moneyness: "OTM1", contracts: 1, stopSpot: 144, targetSpot: 160, exitDays: 5, reason: "cassure" };
const sell = { position: "P1", reason: "objectif proche" };
check("ordres lus", parseAnswer({ ...answer, opens: [{ ...buy, extra: 1 }], closes: [sell] }), { ...read, opens: [buy], closes: [sell] });
const badOrder = (patch: object) => parseAnswer({ ...answer, opens: [{ ...buy, ...patch }], closes: [] });
check("ordres refusés", [
  badOrder({ right: "LONG" }), badOrder({ moneyness: "OTM3" }), badOrder({ contracts: "1" }), badOrder({ stopSpot: null }), badOrder({ reason: 3 }),
  parseAnswer({ ...answer, opens: "aucun" }), parseAnswer({ ...answer, closes: [{ position: 1, reason: "x" }] }), parseAnswer({ ...answer, opens: Array(21).fill(buy) }),
], Array(8).fill(null));
check("schéma : champs exigés des ordres", [[...ANSWER_JSON_SCHEMA.properties.opens.items.required].sort(), [...ANSWER_JSON_SCHEMA.properties.closes.items.required].sort()], [Object.keys(buy).sort(), Object.keys(sell).sort()]);

if (failures) {
  console.error(`${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("Idées IA : tous les contrôles passent.");
