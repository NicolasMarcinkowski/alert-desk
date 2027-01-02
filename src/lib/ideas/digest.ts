import { nyDay } from "@/lib/marketdata/ny-time";
import { isTradingDay, sessionClose } from "./calendar";

export function digestDay(now: number) {
  const day = nyDay(now);
  return isTradingDay(day) && now >= sessionClose(day) + 3600000 ? day : null;
}

type Row = {
  idea: { provider: string; symbol: string; direction: string; run: { promptVersion: number } };
  version: number; state: string; optionState: string;
  entryAt: Date | null; exitAt: Date | null; sellAt: Date | null; buyAt: Date | null;
  netPct: unknown; optionNet: unknown;
};

const signed = (n: number) => (n > 0 ? "+" : "") + n.toFixed(2).replace(".", ",");
const reasons: Record<string,string> = { TARGET: "objectif", STOPPED: "stop", TIME_STOP: "délai" };

/**
 * Longueur maximale du bilan par canal : Telegram accepte 4 096 caractères,
 * Discord 2 000 dans `content` (au-delà, HTTP 400 et le bilan est perdu).
 */
export const DIGEST_LIMITS = { telegram: 3900, discord: 2000 } as const;
const MORE = "\nSuite dans Signaux › Idées IA";

/** Bilan du soir, coupé proprement à une fin de ligne sous `maxLength`. */
export function digestText(day: string, rows: Row[], maxLength: number = DIGEST_LIMITS.telegram) {
  const today = (d: Date | null) => d && nyDay(d.getTime()) === day;
  const groups = new Map<string,string[]>();
  for (const r of rows) {
    const {provider, symbol, direction, run} = r.idea;
    const items = [];
    if (today(r.entryAt)) items.push("entrée titre");
    if (today(r.exitAt) && r.netPct != null)
      items.push((reasons[r.state] ?? "sortie") + " " + signed(Number(r.netPct)) + " %");
    if (r.state === "OPEN") items.push("titre ouvert");
    if (today(r.buyAt)) items.push("achat option");
    if (today(r.sellAt) && r.optionNet != null) items.push("option vendue " + signed(Number(r.optionNet)) + " $");
    if (r.optionState === "OPEN") items.push(r.exitAt ? "option en attente de revente" : "option ouverte");
    if (today(r.entryAt) && ["NO_ASK","MISSED"].includes(r.optionState)) items.push("achat option non mesuré");
    if (today(r.exitAt) && r.optionState === "NO_BID") items.push("revente non cotée");
    if (!items.length) continue;
    const key = (provider === "claude" ? "Claude" : "Codex") + " v" + run.promptVersion + " · suivi " + r.version;
    const lines = groups.get(key) ?? [];
    lines.push(symbol + (direction === "CALL" ? " ↑ " : " ↓ ") + items.join(" · "));
    groups.set(key, lines);
  }
  if (!groups.size) return null;
  const parts = ["Bilan IA à l’essai · " + day + " (New York)", "Simulation · résultats nets des sorties du jour"];
  for (const [key, lines] of groups) parts.push("",key,...lines);
  const text = parts.join("\n");
  return text.length <= maxLength ? text : text.slice(0,text.lastIndexOf("\n",maxLength - 50)) + MORE;
}
