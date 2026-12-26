/* État des fournisseurs des idées IA : créneau à l'heure de Paris, nature des échecs, décision de passage, états affichés (pur). */
import {
  classifyFailure, dueDecision, inWindow, nextWindow, parseRunnerDeclaration, providerStates,
  runDecision, runResult, windowLabel, type IdeasFacts, type RunFacts,
} from "../../src/lib/ideas/status.ts";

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
const utc = (iso: string) => Date.parse(iso + "Z");
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16);

// --- Créneau : 7 h 30 – 9 h 30 à New York, jours de semaine
// Hiver (EST, UTC−5) : 12:30–14:30 UTC. Lundi 28 déc. 2026.
check("ouvert à 7 h 30 NY", inWindow(utc("2026-12-28T12:30")), true);
check("fermé à 7 h 29 NY", inWindow(utc("2026-12-28T12:29")), false);
check("fermé à 9 h 30 NY", inWindow(utc("2026-12-28T14:30")), false);
check("fermé le samedi", inWindow(utc("2026-12-26T13:00")), false);

// Samedi 26 déc. 22:50 UTC → lundi 28, 12:30–14:30 UTC, soit 13 h 30 – 15 h 30 à Paris (CET, UTC+1)
let w = nextWindow(utc("2026-12-26T22:50"));
check("prochain créneau depuis un samedi", [iso(w.start), iso(w.end), w.open], ["2026-12-28T12:30", "2026-12-28T14:30", false]);
check("libellé d'hiver", windowLabel(w), "lundi 28 décembre, de 13 h 30 à 15 h 30, heure de Paris");
// En cours : lundi 13:00 UTC
w = nextWindow(utc("2026-12-28T13:00"));
check("créneau en cours", [iso(w.start), w.open, windowLabel(w)], ["2026-12-28T12:30", true, "en cours jusqu'à 15 h 30, heure de Paris"]);
// Juste après la fermeture : le lendemain mardi
check("après 9 h 30 NY, le lendemain", iso(nextWindow(utc("2026-12-28T14:30")).start), "2026-12-29T12:30");
// Vendredi après le créneau : lundi suivant
check("vendredi soir, lundi", iso(nextWindow(utc("2027-01-01T20:00")).start), "2027-01-04T12:30");

// Décalage : les États-Unis passent à l'heure d'été le 14 mars 2027, l'Europe le 28.
// Lundi 15 mars : 7 h 30 EDT (UTC−4) = 11:30 UTC = 12 h 30 à Paris (CET).
w = nextWindow(utc("2027-03-13T23:00"));
check("semaine de mars à cinq heures d'écart", [iso(w.start), windowLabel(w)], ["2027-03-15T11:30", "lundi 15 mars, de 12 h 30 à 14 h 30, heure de Paris"]);
// Après le 28 mars, les deux à l'heure d'été : 11:30 UTC = 13 h 30 à Paris (CEST)
w = nextWindow(utc("2027-03-28T20:00"));
check("retour à six heures d'écart", [iso(w.start), windowLabel(w)], ["2027-03-29T11:30", "lundi 29 mars, de 13 h 30 à 15 h 30, heure de Paris"]);
// L'Europe revient à l'heure d'hiver le 31 oct. 2027, les États-Unis le 7 nov. : lundi 1er nov., 11:30 UTC = 12 h 30 (CET)
w = nextWindow(utc("2027-10-31T20:00"));
check("semaine de novembre à cinq heures d'écart", [iso(w.start), windowLabel(w)], ["2027-11-01T11:30", "lundi 1 novembre, de 12 h 30 à 14 h 30, heure de Paris"]);
// Lundi 8 nov. : EST, 12:30 UTC = 13 h 30
check("après le 7 novembre", iso(nextWindow(utc("2027-11-07T20:00")).start), "2027-11-08T12:30");

// --- Nature des échecs : le message brut n'est jamais affiché, seulement classé
check("limite d'usage (refus explicite)", classifyFailure("You’ve hit your usage limit."), "limit");
check("limite avec offre de crédits : d'abord un refus", classifyFailure("You've hit your usage limit. Purchase more credits or try again at 3pm"), "limit");
check("plus de crédits supplémentaires", classifyFailure("You're out of extra usage · resets 3pm"), "credits");
check("solde de crédits", classifyFailure("Your credit balance is too low"), "credits");
check("quota insuffisant du compte : des crédits, pas un refus de limite", classifyFailure("insufficient_quota"), "credits");
check("quota sans autre précision : tenu pour une limite", classifyFailure("quota exceeded"), "limit");
check("non connecté", classifyFailure("Not logged in · Please run /login"), "auth");
check("clé refusée", classifyFailure("clé ANTHROPIC_API_KEY refusée par l'API"), "auth");
check("accès refusé", classifyFailure("403 Forbidden: account suspended"), "denied");
check("délai", classifyFailure("interrompu (SIGKILL)"), "timeout");
check("commande absente", classifyFailure("codex introuvable ou non lancé : spawn codex ENOENT"), "unavailable");
check("hors schéma", classifyFailure("réponse du modèle non conforme au schéma"), "format");
check("sans motif", classifyFailure(null), "other");

// --- Reprise d'un passage (trois essais, jamais après un refus du service)
const T = utc("2026-12-28T13:00");
const run = (o: Partial<RunFacts>): RunFacts => ({ day: "2026-12-28", status: "ERROR", startedAt: T - 60_000, attempts: 1, error: "interrompu (SIGKILL)", proposed: 0, kept: 0, model: "m", ...o });
check("aucun passage", runDecision(null, T).next, "claim");
check("abouti", runDecision(run({ status: "DONE", error: null }), T), { next: "stop", code: "done", detail: "passage déjà fait aujourd'hui" });
check("réservé il y a 1 min", runDecision(run({ status: "PENDING", error: null }), T), { next: "wait", code: "running", detail: "passage en cours" });
check("réservé il y a 10 min : abandonné", runDecision(run({ status: "PENDING", error: null, startedAt: T - 600_000 }), T), { next: "claim", detail: "passage resté sans réponse, à relancer" });
check("échec passager, 1er essai", runDecision(run({}), T), { next: "claim", detail: "passage en échec, à relancer" });
check("échec passager, 3e essai", runDecision(run({ attempts: 3 }), T), { next: "stop", code: "exhausted", detail: "3 essais déjà faits aujourd'hui" });
check("limite d'usage dès le 1er essai", runDecision(run({ error: "usage limit" }), T).next, "stop");

// --- Consultation du lanceur
const ask = (o: Partial<Parameters<typeof dueDecision>[0]>) => dueDecision({ now: T, provider: "claude", caller: "runner", apiKey: false, subscribers: 1, run: null, ...o });
check("dû", ask({}), { due: true, detail: "passage à faire" });
check("hors créneau", ask({ now: utc("2026-12-28T15:00") }).due, false);
check("aucun inscrit", ask({ subscribers: 0 }), { due: false, detail: "aucun utilisateur n'a activé les idées IA" });
check("Claude par clé d'API : le lanceur ne l'appelle pas", ask({ apiKey: true }), { due: false, detail: "Claude passe par la clé d'API du serveur : le lanceur ne l'appelle pas" });
check("Codex reste au lanceur même avec une clé", ask({ apiKey: true, provider: "codex" }).due, true);
check("l'API n'appelle jamais Codex", ask({ apiKey: true, provider: "codex", caller: "api" }).due, false);
check("sans clé, l'API n'appelle pas Claude", ask({ caller: "api" }).due, false);

// --- Déclaration du lanceur, lue strictement
check("déclaration complète", parseRunnerDeclaration({ login: true, loginCheckedAt: "2026-12-28T12:58:00.000Z", providers: ["codex", "autre", "claude"], compte: "x@y" }, T), { login: true, loginCheckedAt: utc("2026-12-28T12:58"), serves: ["claude", "codex"] });
check("ancien lanceur muet", parseRunnerDeclaration(undefined, T), { login: null, loginCheckedAt: null, serves: null });
check("date dans le futur : ignorée", parseRunnerDeclaration({ login: true, loginCheckedAt: "2026-12-29T12:00:00Z" }, T).login, null);
check("texte à la place d'un oui/non", parseRunnerDeclaration({ login: "oui", loginCheckedAt: "2026-12-28T12:58:00Z" }, T).login, null);

// --- États affichés
const NOW = utc("2026-12-26T22:50"); // samedi, hors créneau
const seen = (minutesAgo: number, login: boolean | null = true, serves: ("claude" | "codex")[] | null = ["claude", "codex"]) => ({ lastSeenAt: NOW - minutesAgo * 60_000, login, loginCheckedAt: login === null ? null : NOW - 600_000, serves });
const facts = (o: Partial<IdeasFacts>): IdeasFacts => ({ apiKey: false, subscribers: 1, contacts: {}, lastRuns: {}, lastSuccess: {}, ...o });
const brief = (f: IdeasFacts, now = NOW) => providerStates(f, now).map((p) => [p.provider, p.route, p.code, p.solicited]);

check("premier démarrage sans clé ni lanceur", brief(facts({})), [["claude", "none", "off", false], ["codex", "none", "off", false]]);
check("premier contact du lanceur, avant tout passage", brief(facts({ contacts: { claude: seen(2), codex: seen(2) } })), [["claude", "runner", "ready", true], ["codex", "runner", "ready", true]]);
const first = providerStates(facts({ contacts: { claude: seen(2), codex: seen(2, null) } }), NOW);
check("connecté : en attente du créneau", [first[0].title, first[0].tone, first[0].result], ["En attente du créneau", "accent", "Aucune analyse effectuée à ce jour."]);
check("connexion non déclarée : pas présentée comme prête", [first[1].title, first[1].tone, first[1].login], ["En contact, connexion non vérifiée", "mute", { state: "unknown", checkedAt: null }]);
check("contact perdu après 17 min", brief(facts({ contacts: { claude: seen(17), codex: seen(17) } })), [["claude", "runner", "lost", true], ["codex", "runner", "lost", true]]);
check("encore en contact à 16 min", providerStates(facts({ contacts: { claude: seen(16) } }), NOW)[0].code, "ready");
check("aucun inscrit", brief(facts({ subscribers: 0, contacts: { claude: seen(1), codex: seen(1) } })), [["claude", "runner", "no_subscriber", true], ["codex", "runner", "no_subscriber", true]]);
check("ligne de commande déconnectée", providerStates(facts({ contacts: { claude: seen(1, false), codex: seen(1) } }), NOW).map((p) => p.code), ["login", "ready"]);
check("Claude retiré de AI_PROVIDERS : désactivé, pas en panne", brief(facts({ contacts: { claude: seen(600), codex: seen(1, true, ["codex"]) } })), [["claude", "runner", "disabled", false], ["codex", "runner", "ready", true]]);
check("clé d'API : Claude facturé, Codex sur abonnement", providerStates(facts({ apiKey: true, contacts: { codex: seen(1) } }), NOW).map((p) => [p.route, p.routeLabel, p.code]), [["api", "clé d'API, facturée à l'usage", "ready"], ["runner", "abonnement, par le lanceur du NAS", "ready"]]);

// Jour de passage : lundi 28 déc., 13:00 UTC (créneau ouvert)
const mid = (o: Partial<IdeasFacts>) => facts({ contacts: { claude: { ...seen(1), lastSeenAt: T - 60_000, loginCheckedAt: T - 120_000 }, codex: { ...seen(1), lastSeenAt: T - 60_000, loginCheckedAt: T - 120_000 } }, ...o });
const quota = run({ error: "You’ve hit your usage limit." });
const done = run({ status: "DONE", error: null, proposed: 3, kept: 1 });
const day = providerStates(mid({ lastRuns: { claude: done, codex: quota }, lastSuccess: { claude: done } }), T);
check("quota épuisé chez Codex, Claude a fait son analyse", day.map((p) => [p.code, p.result]), [
  ["done", "Analyse faite : 3 idées proposées, 1 retenue."],
  ["blocked", "Aucune analyse effectuée : limite d'usage atteinte, le service a refusé la demande (essai 1 sur 3)."],
]);
check("le message brut du fournisseur ne sort pas", JSON.stringify(day).includes("hit your usage"), false);
// Dernière analyse aboutie, dite avec les mêmes mots que le dernier passage — seulement quand ce sont deux jours différents
const older = { ...done, day: "2026-12-23", kept: 0 };
check("analyse aboutie plus ancienne que le dernier passage", providerStates(mid({ lastRuns: { codex: quota }, lastSuccess: { codex: older } }), T)[1].successResult, "Analyse faite : 3 idées proposées, aucune retenue par les contrôles.");
check("même jour : pas de redite", day[0].successResult, null);
check("nature de l'échec seule", day[1].lastRun?.failure, "limit");
check("dû dans le créneau", providerStates(mid({}), T)[0].title, "Passage attendu dans ce créneau");
check("essai en cours", providerStates(mid({ lastRuns: { claude: run({ status: "PENDING", error: null }) } }), T)[0].code, "running");
check("échec passager : nouvel essai prévu", providerStates(mid({ lastRuns: { claude: run({}) } }), T)[0].code, "failed");
check("un échec de la veille ne bloque pas aujourd'hui", providerStates(mid({ lastRuns: { codex: { ...quota, day: "2026-12-24" } } }), T)[1].code, "ready");

// « aucune idée retenue » n'est pas « aucune analyse effectuée »
check("analyse sans proposition", runResult(run({ status: "DONE", error: null }), T), "Analyse faite : le modèle n'a proposé aucune idée.");
check("analyse, rien de retenu", runResult(run({ status: "DONE", error: null, proposed: 2, kept: 0 }), T), "Analyse faite : 2 idées proposées, aucune retenue par les contrôles.");
check("aucune analyse", runResult(null, T), "Aucune analyse effectuée à ce jour.");
check("demande déclinée", runResult(run({ status: "REFUSED", error: "sans motif" }), T), "Aucune analyse : le modèle a décliné la demande.");

if (failures > 0) {
  console.error(`\n${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("\nÉtat des idées IA : tous les contrôles passent");
