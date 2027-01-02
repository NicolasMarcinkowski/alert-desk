/**
 * Plans suivis — règles PURES (aucune I/O).
 *
 * Un plan = une option que l'utilisateur déclare avoir achetée en suivant une
 * idée, avec ses sorties prévues sur le cours du SOUS-JACENT. Le moteur
 * d'alertes surveille ces niveaux à chaque tick. Rien n'est estimé sur la
 * prime ici : sous `BROKER_ORDERS_BELOW_DTE` jours d'échéance, elle bouge
 * trop vite pour une alerte lue à la main et les sorties se posent chez le
 * courtier.
 */

import { formatOptionName } from "@/lib/utils/format";

export const BROKER_ORDERS_BELOW_DTE = 7;
/** Écart maximal entre la déclaration et l'ouverture du trade importé. */
export const MATCH_WINDOW_MS = 24 * 3_600_000;

export const PLAN_ORIGINS = ["SETUP", "ALERT", "MANUAL"] as const;
export type PlanOrigin = (typeof PLAN_ORIGINS)[number];
export type PutCall = "CALL" | "PUT";

export interface PlanDraft {
  origin: PlanOrigin;
  /** setups.id ou alert_events.id ; null pour une saisie libre */
  originId: string | null;
  /** Sous-jacent */
  symbol: string;
  putCall: PutCall;
  strike: number;
  /** yyyy-mm-dd */
  expiry: string;
  quantity: number;
  /** Prime payée, par action */
  entryPremium: number;
  targetSpot: number | null;
  stopSpot: number | null;
  /** yyyy-mm-dd */
  exitBy: string | null;
  /** Sorties sur la prime ESTIMÉE, en % de la prime payée (voir `estimate.ts`) */
  premiumTargetPct: number | null;
  premiumStopPct: number | null;
}

/** Ticker du sous-jacent, déjà mis en majuscules. */
export const SYMBOL_PATTERN = /^[A-Z0-9.\-]{1,12}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function isDay(v: unknown): v is string {
  if (typeof v !== "string" || !DAY.test(v)) return false;
  const ms = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === v;
}

/** Jours calendaires de `from` à `to` (yyyy-mm-dd). */
export function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000
  );
}

function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/**
 * Date limite proposée : 21 jours avant l'échéance pour un contrat d'au moins
 * 30 jours (consigne du playbook), sinon la veille de l'échéance. Aucune pour
 * un contrat qui expire le jour même ou le lendemain.
 */
export function defaultExitBy(expiry: string, today: string): string | null {
  const dte = daysBetween(today, expiry);
  if (dte >= 30) return addDays(expiry, -21);
  if (dte >= 2) return addDays(expiry, -1);
  return null;
}

/** `sessions` séances de bourse après `day`, converties en jours calendaires (arrondi au-dessus). */
export function afterSessions(day: string, sessions: number): string {
  return addDays(day, Math.ceil((sessions * 7) / 5));
}

export function needsBrokerOrders(expiry: string, today: string): boolean {
  return daysBetween(today, expiry) < BROKER_ORDERS_BELOW_DTE;
}

/** Fin de la séance d'échéance : 22:00 UTC, après la clôture US été comme hiver. */
export function alertExpiry(expiry: string): Date {
  return new Date(`${expiry}T22:00:00Z`);
}

export function planLabel(plan: {
  symbol: string;
  expiry: string;
  strike: number;
  putCall: PutCall;
}): string {
  return formatOptionName({
    underlyingSymbol: plan.symbol,
    expiry: new Date(`${plan.expiry}T00:00:00Z`),
    strike: plan.strike,
    putCall: plan.putCall,
  });
}

function positive(v: unknown, max: number): number | null {
  const n = typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n > 0 && n < max ? n : null;
}

/**
 * Valide et normalise une déclaration. `spot` = dernier cours connu du
 * sous-jacent (null si aucun) : un niveau du mauvais côté du cours ferait
 * partir son alerte à la première cotation.
 */
export function parsePlan(
  body: unknown,
  ctx: { today: string; spot: number | null }
): { plan: PlanDraft } | { error: string } {
  if (!body || typeof body !== "object") return { error: "corps JSON attendu" };
  const b = body as Record<string, unknown>;

  const origin = PLAN_ORIGINS.find((o) => o === b.origin);
  if (!origin) return { error: "origine invalide" };
  const originId =
    typeof b.originId === "string" && b.originId.length > 0 && b.originId.length <= 64
      ? b.originId
      : null;
  if ((origin === "MANUAL") !== (originId === null)) {
    return { error: "originId requis pour un signal ou une alerte, interdit sinon" };
  }

  const symbol = typeof b.symbol === "string" ? b.symbol.trim().toUpperCase() : "";
  if (!SYMBOL_PATTERN.test(symbol)) return { error: "symbole invalide" };
  const putCall = b.putCall === "CALL" || b.putCall === "PUT" ? b.putCall : null;
  if (!putCall) return { error: "call ou put requis" };
  const strike = positive(b.strike, 1e9);
  if (strike === null) return { error: "strike invalide" };
  if (!isDay(b.expiry)) return { error: "échéance invalide" };
  const expiry = b.expiry;
  if (expiry < ctx.today) return { error: "échéance déjà passée" };
  const quantity = positive(b.quantity, 100_001);
  if (quantity === null || !Number.isInteger(quantity)) {
    return { error: "nombre de contrats invalide" };
  }
  const entryPremium = positive(b.entryPremium, 1e6);
  if (entryPremium === null) return { error: "prime payée invalide" };

  const level = (v: unknown): number | null | undefined =>
    v === null || v === undefined || v === "" ? null : (positive(v, 1e9) ?? undefined);
  const targetSpot = level(b.targetSpot);
  const stopSpot = level(b.stopSpot);
  if (targetSpot === undefined) return { error: "objectif invalide" };
  if (stopSpot === undefined) return { error: "stop invalide" };

  const up = putCall === "CALL";
  // Vrai si `level` est du côté favorable de `ref` (au-dessus pour un call)
  const beyond = (level: number, ref: number) => (up ? level > ref : level < ref);
  if (targetSpot !== null && stopSpot !== null && !beyond(targetSpot, stopSpot)) {
    return {
      error: up
        ? "pour un call, l'objectif doit être au-dessus du stop"
        : "pour un put, l'objectif doit être en dessous du stop",
    };
  }
  if (ctx.spot !== null) {
    if (targetSpot !== null && !beyond(targetSpot, ctx.spot)) {
      return { error: `objectif déjà franchi (cours ${ctx.spot})` };
    }
    if (stopSpot !== null && !beyond(ctx.spot, stopSpot)) {
      return { error: `stop déjà franchi (cours ${ctx.spot})` };
    }
  }

  let exitBy: string | null = null;
  if (b.exitBy !== null && b.exitBy !== undefined && b.exitBy !== "") {
    if (!isDay(b.exitBy)) return { error: "date limite invalide" };
    if (b.exitBy < ctx.today || b.exitBy > expiry) {
      return { error: "la date limite doit tomber entre aujourd'hui et l'échéance" };
    }
    exitBy = b.exitBy;
  }

  const pct = (v: unknown, max: number): number | null | undefined =>
    v === null || v === undefined || v === "" ? null : (positive(v, max) ?? undefined);
  const premiumTargetPct = pct(b.premiumTargetPct, 1000.000001);
  const premiumStopPct = pct(b.premiumStopPct, 100);
  if (premiumTargetPct === undefined) return { error: "gain visé sur la prime invalide" };
  if (premiumStopPct === undefined) {
    return { error: "perte acceptée sur la prime invalide (moins de 100 %)" };
  }

  return {
    plan: {
      origin,
      originId,
      symbol,
      putCall,
      strike,
      expiry,
      quantity,
      entryPremium,
      targetSpot,
      stopSpot,
      exitBy,
      premiumTargetPct,
      premiumStopPct,
    },
  };
}

export interface ExitAlert {
  role: "target" | "stop" | "premiumTarget" | "premiumStop";
  type: "PRICE_ABOVE" | "PRICE_BELOW";
  threshold: number;
  /** Consigne ajoutée au message de l'alerte */
  note: string;
}

/** Alertes de sortie d'un plan, sur le cours du sous-jacent. */
export function exitAlerts(plan: PlanDraft): ExitAlert[] {
  const up = plan.putCall === "CALL";
  const label = planLabel(plan);
  const alerts: ExitAlert[] = [];
  if (plan.targetSpot !== null) {
    alerts.push({
      role: "target",
      type: up ? "PRICE_ABOVE" : "PRICE_BELOW",
      threshold: plan.targetSpot,
      note: `Plan ${label} : objectif atteint, vendre`,
    });
  }
  if (plan.stopSpot !== null) {
    alerts.push({
      role: "stop",
      type: up ? "PRICE_BELOW" : "PRICE_ABOVE",
      threshold: plan.stopSpot,
      note: `Plan ${label} : stop touché, sortir`,
    });
  }
  return alerts;
}

/**
 * Trade importé à rattacher à un plan : celui ouvert le plus près de la
 * déclaration, dans la fenêtre. `null` si aucun. Un trade déjà clos avant la
 * déclaration n'est pas celui que l'on déclare détenir (aller-retour de la
 * veille sur le même contrat) : le retenir fermerait le plan et éteindrait
 * ses alertes avant même l'import du nouvel achat.
 *
 * Renforcement d'une position déjà détenue : l'achat ajouté ne crée pas de
 * nouveau trade, celui de la position reste ouvert depuis bien avant la
 * déclaration. Une fois la fenêtre passée sans trade plus proche (`now` ≥
 * déclaration + fenêtre : le nouvel achat, s'il ouvrait son propre trade,
 * serait importé), le trade ouvert avant la déclaration et encore ouvert à
 * cet instant est retenu. Sans `now`, fenêtre seule.
 */
export function pickRoundTrip(
  declaredAt: number,
  candidates: { id: string; openedAt: number; closedAt?: number | null }[],
  now?: number
): string | null {
  const held = now !== undefined && now >= declaredAt + MATCH_WINDOW_MS;
  let best: { id: string; gap: number } | null = null;
  for (const c of candidates) {
    if (c.closedAt != null && c.closedAt < declaredAt) continue;
    const gap = Math.abs(c.openedAt - declaredAt);
    const eligible = gap <= MATCH_WINDOW_MS || (held && c.openedAt <= declaredAt);
    if (eligible && (!best || gap < best.gap)) best = { id: c.id, gap };
  }
  return best?.id ?? null;
}
