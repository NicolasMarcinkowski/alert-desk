import { createHash } from "node:crypto";

/** Repère d'affichage seulement. La déduplication utilise toujours la clé entière. */
export function signalCode(ref: string) {
  const prefix = ref.startsWith("radar:") ? "R" : ref.startsWith("idea:") ? "IA" : "P";
  return "#" + prefix + "-" + createHash("sha256").update(ref).digest("hex").slice(0, 7).toUpperCase();
}
