/** Notifications uniquement. Une marche ne déclenche jamais une vente. */
export function premiumStep(entry: number, bid: number): number {
  if (![entry, bid].every(Number.isFinite) || !(entry > 0 && bid > 0)) return 0;
  const pct = (bid / entry - 1) * 100;
  const steps = pct >= 0 ? [100, 50, 25] : [75, 50, 25];
  const level = steps.find(n => Math.abs(pct) + 1e-8 >= n);
  return level ? Math.sign(pct) * level : 0;
}

export const stepName = (n: number) => (n > 0 ? "UP" : "DOWN") + Math.abs(n);
export const stepLabel = (n: number) => (n > 0 ? "🟢 +" : "🔴 ") + n + " %";

export function reachedOrPassed(stage: string, previous: string[]) {
  if (previous.includes("CLOSE")) return true;
  if (stage === "EXIT") return previous.includes("EXIT");
  if (previous.includes("EXIT")) return true;
  const side = stage.startsWith("UP") ? "UP" : "DOWN";
  const level = Number(stage.slice(side.length));
  return previous.some(s => s.startsWith(side) && Number(s.slice(side.length)) >= level);
}
