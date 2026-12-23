/* Contrôle de jobState (état d'une tâche planifiée d'après ses battements). */
import { jobState, maxSilenceMs, MAX_IDLE_MS } from "../../src/lib/ops/job-status.ts";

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

const H = 3_600_000;
// Mercredi 4 mars 2026 12:00 UTC (milieu de semaine) ; lundi 9 mars 2026 08:00 UTC
const WED = Date.UTC(2026, 2, 4, 12);
const MON = Date.UTC(2026, 2, 9, 8);
check("jour de test = mercredi / lundi", [new Date(WED).getUTCDay(), new Date(MON).getUTCDay()], [3, 1]);

check("silence toléré en semaine", maxSilenceMs(WED) / H, 26);
check("silence toléré autour du week-end", maxSilenceMs(MON) / H, 74);

check("jamais vue", jobState(null, WED), "never");
check("ligne vide", jobState({ lastCallAt: null, lastOkAt: null, lastErrorAt: null }, WED), "never");
check("ok", jobState({ lastCallAt: WED - H, lastOkAt: WED - 2 * H, lastErrorAt: null }, WED), "ok");
// Plus aucun appel depuis 27 h en semaine → le cron ne tourne plus
check("en retard (27 h, semaine)", jobState({ lastCallAt: WED - 27 * H, lastOkAt: WED - 27 * H, lastErrorAt: null }, WED), "late");
// Lundi matin : dernier appel vendredi 21:00 UTC = 59 h plus tôt → toléré
check("week-end toléré (59 h)", jobState({ lastCallAt: MON - 59 * H, lastOkAt: MON - 59 * H, lastErrorAt: null }, MON), "ok");
check("en retard même après un week-end (75 h)", jobState({ lastCallAt: MON - 75 * H, lastOkAt: MON - 75 * H, lastErrorAt: null }, MON), "late");
// Dernier passage en échec, après le dernier succès
check("erreur", jobState({ lastCallAt: WED - H, lastOkAt: WED - 20 * H, lastErrorAt: WED - H }, WED), "error");
check("erreur sans aucun succès", jobState({ lastCallAt: WED - H, lastOkAt: null, lastErrorAt: WED - H }, WED), "error");
// Un succès postérieur efface l'erreur
check("erreur réparée", jobState({ lastCallAt: WED - H, lastOkAt: WED - H, lastErrorAt: WED - 5 * H }, WED), "ok");
// Appelée toutes les 15 min mais aucun travail depuis 6 jours (fenêtre mal réglée)
check("sans travail récent", jobState({ lastCallAt: WED - 600_000, lastOkAt: WED - MAX_IDLE_MS - H, lastErrorAt: null }, WED), "idle");
check("appelée, jamais de travail", jobState({ lastCallAt: WED - 600_000, lastOkAt: null, lastErrorAt: null }, WED), "idle");
// « En retard » prime sur « erreur » : une tâche qui n'est plus appelée du tout
check("retard prime sur erreur", jobState({ lastCallAt: WED - 30 * H, lastOkAt: null, lastErrorAt: WED - 30 * H }, WED), "late");

if (failures) {
  console.error(`${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("Tous les contrôles job-status passent.");
