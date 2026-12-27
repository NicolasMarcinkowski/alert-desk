/* Opportunités : message d'une cassure publique, conduite après chaque tentative d'envoi, délais médians et 95e centile (pur). */
import { fromError, fromResponse, retryAfterMs } from "../../src/lib/notify/outcome.ts";
import { afterAttempt, breakoutMessage, channelDelays, delayStats, type DeliveryTimes } from "../../src/lib/opportunities/delivery.ts";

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

// --- Message : titre, sens, niveau, cours figé et son heure, mention « à l'essai »
// 8 juil. 2026 14:01:02 UTC = 10:01:02 à New York (heure d'été)
const at = Date.parse("2026-07-08T14:01:02Z");
check("cassure haussière", breakoutMessage({ symbol: "NVDA", direction: 1, level: 102 }, { price: 103.456, at }).split("\n"), [
  "À l’essai · NVDA · cassure haussière",
  "Niveau 102,00 $ encore franchi à +1 min · cours 103,46 $ · FIGÉ à 10:01:02 à New York",
  "Filtre local favorable · simulation sur le sous-jacent, pas une recommandation · voir Opportunités",
]);
// 5 janv. 2027 15:30:00 UTC = 10:30:00 à New York (heure d'hiver)
check("cassure baissière, heure d'hiver", breakoutMessage({ symbol: "SPY", direction: -1, level: 598.5 }, { price: 597.9, at: Date.parse("2027-01-05T15:30:00Z") }).split("\n").slice(0, 2), [
  "À l’essai · SPY · cassure baissière",
  "Niveau 598,50 $ encore franchi à +1 min · cours 597,90 $ · FIGÉ à 10:30:00 à New York",
]);

// --- Réponse du service
check("accepté (204)", fromResponse(204, "", null), { ok: true, status: 204 });
check("webhook supprimé (404)", fromResponse(404, "Unknown Webhook", null), { ok: false, status: 404, error: "HTTP 404: Unknown Webhook" });
check("429 Discord : attente en secondes dans le corps", fromResponse(429, '{"message":"You are being rate limited.","retry_after":0.529,"global":false}', "1").retryAfterMs, 529);
check("429 Telegram : parameters.retry_after", retryAfterMs('{"ok":false,"error_code":429,"parameters":{"retry_after":5}}', null), 5000);
check("429 sans corps JSON : en-tête", retryAfterMs("trop de requêtes", "2"), 2000);
check("429 sans indication", retryAfterMs("{}", null), undefined);
check("attente négative ignorée", retryAfterMs('{"retry_after":-1}', null), undefined);
check("erreur 5xx : issue inconnue", fromResponse(503, "", null).uncertain, true);
check("délai dépassé : issue inconnue", fromError(new DOMException("The operation was aborted due to timeout", "TimeoutError")).uncertain, true);
check("connexion refusée : pas parti", fromError(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } })).uncertain, false);
check("coupure en cours d'échange : issue inconnue", fromError(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } })).uncertain, true);

// --- Après une tentative : on ne retente que si le message n'est PAS parti
check("accepté", afterAttempt({ ok: true, status: 204 }, 1), { status: "ACCEPTED" });
check("429, première tentative : attendre ce que dit le service", afterAttempt({ ok: false, status: 429, retryAfterMs: 200 }, 1), { retryInMs: 200 });
check("429 sans indication : une seconde", afterAttempt({ ok: false, status: 429 }, 1), { retryInMs: 1000 });
check("429 encore à la seconde tentative", afterAttempt({ ok: false, status: 429, retryAfterMs: 200 }, 2), { status: "RATE_LIMITED" });
check("429 avec une minute d'attente : trop tard pour servir", afterAttempt({ ok: false, status: 429, retryAfterMs: 60_000 }, 1), { status: "RATE_LIMITED" });
check("délai dépassé : jamais renvoyé", afterAttempt({ ok: false, uncertain: true }, 1), { status: "UNKNOWN" });
check("5xx : jamais renvoyé", afterAttempt({ ok: false, status: 502, uncertain: true }, 1), { status: "UNKNOWN" });
check("404 : refusé, pas de nouvelle tentative", afterAttempt({ ok: false, status: 404 }, 1), { status: "REFUSED" });
check("service injoignable : une nouvelle tentative", afterAttempt({ ok: false, uncertain: false }, 1), { retryInMs: 1000 });
check("toujours injoignable", afterAttempt({ ok: false, uncertain: false }, 2), { status: "UNREACHABLE" });

// --- Délais : médiane et 95e centile (rang le plus proche), effectif toujours rendu
check("quatre valeurs", delayStats([400, 100, 300, 200]), { n: 4, median: 250, p95: 400 });
check("une valeur", delayStats([42]), { n: 1, median: 42, p95: 42 });
// 1..20 : médiane (10 + 11) / 2 ; rang ⌈0,95 × 20⌉ = 19
check("vingt valeurs", delayStats(Array.from({ length: 20 }, (_, i) => i + 1)), { n: 20, median: 10.5, p95: 19 });
// 1..100 : rang 95
check("cent valeurs", delayStats(Array.from({ length: 100 }, (_, i) => i + 1))?.p95, 95);
check("aucune valeur", delayStats([]), null);

const row = (o: Partial<DeliveryTimes>): DeliveryTimes => ({ channel: "discord", status: "ACCEPTED", tickAt: 0, detectedAt: 120, confirmedAt: 60_200, attemptedAt: 60_230, acceptedAt: 60_480, ...o });
const [telegram, discord] = channelDelays([
  row({}), // 120 · 60 080 · 30 · 250 · total 60 480
  row({ detectedAt: 80, confirmedAt: 60_100, attemptedAt: 60_140, acceptedAt: 60_940 }), // 80 · 60 020 · 40 · 800 · total 60 940
  row({ status: "UNKNOWN", acceptedAt: null }),
  row({ channel: "telegram", status: "RATE_LIMITED", acceptedAt: null }),
]);
check("Discord : issues comptées, délais sur les seuls acceptés", [discord.total, discord.counts, discord.steps], [3, { ACCEPTED: 2, UNKNOWN: 1 }, {
  feed: { n: 2, median: 100, p95: 120 },
  confirm: { n: 2, median: 60_050, p95: 60_080 },
  queue: { n: 2, median: 35, p95: 40 },
  service: { n: 2, median: 525, p95: 800 },
  total: { n: 2, median: 60_710, p95: 60_940 },
}]);
check("Telegram : aucun accepté, aucun délai inventé", [telegram.total, telegram.counts, telegram.steps.total], [1, { RATE_LIMITED: 1 }, null]);

if (failures > 0) {
  console.error(`\n${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("\nEnvoi des cassures : tous les contrôles passent");
