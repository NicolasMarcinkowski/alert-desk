/* Routage des notifications Discord par catégorie : destination, saisie, confirmation des catégories privées, résultat d'essai (pur). */
import {
  CATEGORIES, categoryOfRule, discordTarget, isCategory, PRIVATE, routeChange, testOutcome, validLabel, validWebhook,
} from "../../src/lib/notify/routing.ts";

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

// --- Catégories : celles des messages réellement produits, deux privées
check("catégories", CATEGORIES.map((c) => c.key), ["alerts", "brief", "signals", "ideas", "opportunities", "radar"]);
check("privées : alertes et plans, brief (risque, positions)", [...PRIVATE], ["alerts", "brief"]);
check("alerte créée à la main", categoryOfRule(undefined), "alerts");
check("sortie d'un plan suivi", categoryOfRule("plans"), "alerts");
check("entrée d'une idée IA", categoryOfRule("ideas"), "ideas");
check("niveau d'un signal", categoryOfRule("setups"), "signals");
check("catégorie inconnue", [isCategory("incidents"), isCategory("radar")], [false, true]);

// --- Destination : jamais de repli d'un salon vers un autre
const A = { target: "https://discord.com/api/webhooks/1/defaut" };
const salons = new Map([["s1", { target: "https://discord.com/api/webhooks/2/radar" }], ["s2", { error: "config illisible" }]]);
check("sans choix : salon par défaut (comportement d'avant)", discordTarget(undefined, A, salons), { kind: "send", target: A.target });
check("choix explicite du salon par défaut", discordTarget({ mode: "DEFAULT", destinationId: null }, A, salons), { kind: "send", target: A.target });
check("salon dédié", discordTarget({ mode: "DEDICATED", destinationId: "s1" }, A, salons), { kind: "send", target: "https://discord.com/api/webhooks/2/radar" });
check("catégorie désactivée : silence", discordTarget({ mode: "OFF", destinationId: null }, A, salons), { kind: "off" });
check("salon dédié illisible : échec, pas le salon par défaut", discordTarget({ mode: "DEDICATED", destinationId: "s2" }, A, salons), { kind: "error", error: "config illisible" });
check("salon dédié disparu : échec, pas le salon par défaut", discordTarget({ mode: "DEDICATED", destinationId: "parti" }, A, salons), { kind: "error", error: "salon dédié introuvable" });
check("salon dédié sans identifiant", discordTarget({ mode: "DEDICATED", destinationId: null }, A, salons).kind, "error");
check("aucun salon par défaut", discordTarget(undefined, undefined, salons), { kind: "none" });
check("salon par défaut illisible", discordTarget(undefined, { error: "config illisible" }, salons), { kind: "error", error: "config illisible" });

// --- Saisie
check("nom nettoyé", validLabel("  Radar   intraday "), "Radar intraday");
check("nom vide", validLabel("   "), null);
check("nom de 41 caractères", validLabel("x".repeat(41)), null);
check("adresse à la place du nom", validLabel("https://discord.com/api/webhooks/1/abc"), null);
const HOOK = "https://discord.com/api/webhooks/123456789012345678/AbCdEfGhIjKlMnOpQrStUvWxYz_0123456789-abcdefghijklmnopqrstuvwxyzABCDEF";
check("webhook Discord", validWebhook(` ${HOOK} `), HOOK);
check("autre hôte", validWebhook(HOOK.replace("discord.com", "discord.com.exemple.invalid")), null);
check("http simple", validWebhook(HOOK.replace("https:", "http:")), null);
check("chemin en plus (pas d'injection de paramètres)", validWebhook(HOOK + "?wait=true"), null);

// --- Changement de destination : mes salons seulement, confirmation pour une catégorie privée
const mine = new Set(["s1"]);
check("vers le salon par défaut", routeChange({ category: "radar", mode: "DEFAULT" }, mine), { ok: true, category: "radar", mode: "DEFAULT", destinationId: null });
check("désactivée", routeChange({ category: "ideas", mode: "OFF", destinationId: "s1" }, mine), { ok: true, category: "ideas", mode: "OFF", destinationId: null });
check("vers un de mes salons", routeChange({ category: "radar", mode: "DEDICATED", destinationId: "s1" }, mine), { ok: true, category: "radar", mode: "DEDICATED", destinationId: "s1" });
check("vers le salon d'un autre", routeChange({ category: "radar", mode: "DEDICATED", destinationId: "s9" }, mine), { ok: false, error: "salon inconnu" });
check("catégorie privée sans confirmation", routeChange({ category: "alerts", mode: "DEDICATED", destinationId: "s1" }, mine).ok, false);
check("confirmation qui n'est pas un vrai oui", routeChange({ category: "brief", mode: "DEDICATED", destinationId: "s1", acknowledged: "true" }, mine).ok, false);
check("catégorie privée confirmée", routeChange({ category: "alerts", mode: "DEDICATED", destinationId: "s1", acknowledged: true }, mine).ok, true);
check("catégorie inventée", routeChange({ category: "incidents", mode: "OFF" }, mine), { ok: false, error: "catégorie inconnue" });
check("mode inventé", routeChange({ category: "radar", mode: "ALL" }, mine).ok, false);

// --- Résultat d'un essai : ni URL ni message brut
check("accepté", testOutcome({ ok: true, status: 204 }), { ok: true, text: "Accepté par Discord" });
const refused = testOutcome({ ok: false, status: 404, error: `HTTP 404: {"message":"Unknown Webhook"} ${HOOK}` });
check("webhook supprimé", refused, { ok: false, text: "Webhook introuvable : il a peut-être été supprimé dans Discord" });
check("l'adresse ne sort pas", /discord\.com|Unknown Webhook/.test(JSON.stringify(refused)), false);
check("limité", testOutcome({ ok: false, status: 429 }).text, "Discord limite les envois : réessaie dans un instant");
check("délai dépassé", testOutcome({ ok: false, uncertain: true, error: "The operation was aborted due to timeout" }).text, "Pas de réponse confirmée de Discord");
check("injoignable", testOutcome({ ok: false, uncertain: false, error: "fetch failed" }).text, "Discord injoignable");
check("autre code", testOutcome({ ok: false, status: 400, error: "HTTP 400: …" }).text, "Échec (HTTP 400)");

if (failures > 0) {
  console.error(`\n${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("\nRoutage Discord : tous les contrôles passent");
