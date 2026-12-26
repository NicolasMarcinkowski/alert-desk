/* Contrôle du report des annotations du journal quand un trip en remplace un autre. */
import { inheritAnnotations } from "../../src/lib/sync/annotations.ts";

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

const empty = { strategy: null, tags: [], notes: null, rating: null };
const donor = { strategy: "Repli MM20", tags: ["swing", "nvda"], notes: "entrée trop tôt", rating: 3 };

check("héritier vierge : tout est repris", inheritAnnotations(empty, donor), donor);
check("donneur vierge : rien à faire", inheritAnnotations(donor, empty), null);
check("deux vierges : rien à faire", inheritAnnotations(empty, empty), null);
check("annotations identiques : rien à faire", inheritAnnotations(donor, { ...donor }), null);
// Ce que l'utilisateur a déjà saisi sur l'héritier prime ; notes ajoutées, tags unis
check(
  "héritier déjà annoté",
  inheritAnnotations({ strategy: "Cassure", tags: ["nvda"], notes: "ajout", rating: null }, donor),
  { strategy: "Cassure", tags: ["nvda", "swing"], notes: "ajout\nentrée trop tôt", rating: 3 }
);
check(
  "seul un tag manque",
  inheritAnnotations({ ...donor, tags: ["swing"] }, donor),
  { ...donor, tags: ["swing", "nvda"] }
);
// L'API du journal refuse plus de 10 tags : l'union s'y tient, ceux de l'héritier d'abord
const eight = ["a", "b", "c", "d", "e", "f", "g", "h"];
check(
  "union plafonnée à 10 tags",
  inheritAnnotations({ ...empty, tags: eight }, { ...empty, tags: ["h", "i", "j", "k", "l"] })?.tags,
  [...eight, "i", "j"]
);
check(
  "héritier déjà à 10 tags : rien à faire",
  inheritAnnotations({ ...donor, tags: [...eight, "i", "j"] }, { ...donor, tags: ["k"] }),
  null
);

if (failures) {
  console.error(`${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("Annotations : tous les contrôles passent.");
