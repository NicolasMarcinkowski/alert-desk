/* Contrôle de la couverture des relevés Activity : fusion des périodes et
 * détection des trous (jours de bourse jamais couverts par un relevé). */
import {
  addCoverage,
  coverageGaps,
  describePeriod,
  mergeCoverage,
  parseCoverage,
} from "../../src/lib/sync/coverage.ts";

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
const p = (from: string, to: string) => ({ from, to });

// ── Fusion ──
check("périodes qui se suivent au jour près", mergeCoverage([p("2026-12-14", "2026-12-17"), p("2026-12-18", "2026-12-20")]), [p("2026-12-14", "2026-12-20")]);
check("chevauchement", mergeCoverage([p("2026-12-01", "2026-12-10"), p("2026-12-05", "2026-12-20")]), [p("2026-12-01", "2026-12-20")]);
check("période contenue dans une autre", mergeCoverage([p("2026-12-01", "2026-12-31"), p("2026-12-10", "2026-12-12")]), [p("2026-12-01", "2026-12-31")]);
check("ordre d'arrivée indifférent", mergeCoverage([p("2026-12-21", "2026-12-25"), p("2026-12-14", "2026-12-17")]), [p("2026-12-14", "2026-12-17"), p("2026-12-21", "2026-12-25")]);
check("changement d'année", mergeCoverage([p("2026-12-28", "2026-12-31"), p("2027-01-01", "2027-01-04")]), [p("2026-12-28", "2027-01-04")]);

// ── Trous ──
// Cas réel du 27 déc. 2026 : relevés du 14 au 17 puis du 21 au 25 → le
// vendredi 18 n'a jamais été importé (les 19 et 20 sont un week-end).
const prod = [p("2026-12-14", "2026-12-17"), p("2026-12-21", "2026-12-25")];
check("vendredi manquant entre deux relevés", coverageGaps(prod), [p("2026-12-18", "2026-12-20")]);
check("un week-end entre deux relevés n'est pas un trou", coverageGaps([p("2026-12-14", "2026-12-18"), p("2026-12-21", "2026-12-25")]), []);
check("une seule période : aucun trou", coverageGaps([p("2026-12-14", "2026-12-17")]), []);
check("aucune période", coverageGaps([]), []);
check("deux trous", coverageGaps([p("2026-11-02", "2026-11-06"), p("2026-11-16", "2026-11-20"), p("2026-12-07", "2026-12-11")]), [p("2026-11-07", "2026-11-15"), p("2026-11-21", "2026-12-06")]);
check("un relevé plus large comble les trous", coverageGaps(addCoverage(prod, p("2026-01-01", "2026-12-25"))), []);
check("ajout du seul jour de bourse manquant", coverageGaps(addCoverage(prod, p("2026-12-18", "2026-12-18"))), []);
// Jour férié isolé : compté comme jour de bourse par défaut, écarté si on fournit le calendrier
const around = [p("2026-12-21", "2026-12-24"), p("2026-12-26", "2026-12-31")];
check("jour férié isolé, sans calendrier", coverageGaps(around), [p("2026-12-25", "2026-12-25")]);
check("jour férié isolé, avec calendrier", coverageGaps(around, (d) => d !== "2026-12-25"), []);

// ── Lecture de la colonne JSON ──
check("valeur absente", parseCoverage(null), []);
check("valeur d'un autre type", parseCoverage("2026-12-14"), []);
check("entrées invalides écartées, le reste fusionné", parseCoverage([{ from: "2026-12-14", to: "2026-12-17" }, { from: "17/12/2026", to: "2026-12-20" }, null, { from: "2026-12-20", to: "2026-12-10" }, { from: "2026-12-18", to: "2026-12-19" }]), [p("2026-12-14", "2026-12-19")]);

// ── Libellés ──
check("un seul jour", describePeriod(p("2026-12-18", "2026-12-18")), "le 18 déc. 2026");
check("plusieurs jours", describePeriod(p("2026-12-18", "2026-12-20")), "du 18 déc. au 20 déc. 2026");
check("à cheval sur deux années", describePeriod(p("2026-12-30", "2027-01-04")), "du 30 déc. 2026 au 4 janv. 2027");

if (failures > 0) {
  console.error(`\n${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("\nCouverture des relevés : tous les contrôles passent.");
