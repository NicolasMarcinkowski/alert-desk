/**
 * Portefeuille simulé des idées IA — règles et contrôle des décisions (PUR).
 *
 * Chaque auteur (Claude, Codex) gère un portefeuille fictif d'options parti de
 * 1 000 €. L'essai n'a de valeur que si rien ne peut être arrangé après coup :
 * ces règles sont FIGÉES. Les retoucher, c'est incrémenter `PAPER_VERSION` —
 * les vies commencées gardent leur version, les résultats ne se mélangent pas.
 */

// V1 figée indépendamment du calendrier des idées conditionnelles.
const DAY_MS = 86_400_000;
const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** `n` séances après `day`, week-ends sautés (jours fériés non connus). */
function addSessions(day: string, n: number): string {
  let ms = utc(day);
  for (let left = n; left > 0; ) {
    ms += DAY_MS;
    const dow = new Date(ms).getUTCDay();
    if (dow !== 0 && dow !== 6) left--;
  }
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Version 2 (3 janv. 2027) : un achat n'est pas exécuté si le cours du titre
 * a déjà atteint le stop ou l'objectif au moment de la cotation retenue ; les
 * règles d'exécution du 1er janv. (règlement d'échéance sur la clôture du
 * jour, plus de repli « sans acheteur à l'échéance », cours différés admis
 * pour constater un stop, contrat au prix d'exercice non conforme refusé)
 * entrent ici dans une version. Les vies v1 ne prennent plus d'achat : leurs
 * positions se soldent par leurs sorties automatiques, puis la vie se ferme.
 */
export const PAPER_VERSION = 2;

/** Motif de fin d'une vie soldée parce que les règles ont changé. */
export const RETIRED_REASON = "règles remplacées";

export const PAPER_RULES = {
  startCapitalEur: 1000,
  maxOpensPerDay: 3,
  maxContracts: 10,
  minExpiryDays: 1,
  maxExpiryDays: 60,
  /** Séances de détention au plus, celle de l'achat comprise */
  maxExitDays: 30,
  /** Dollars par contrat et par ordre, 1 $ au minimum (barème d'un courtier en ligne) */
  feePerContractCents: 65,
  minFeeCents: 100,
  multiplier: 100,
  /**
   * Les cotations d'options de Yahoo ont 15 minutes de retard : un ordre ne
   * s'exécute que 20 minutes après la décision (et après l'ouverture), pour
   * que le prix retenu soit postérieur à la décision.
   */
  quoteDelayMinutes: 20,
  /** Fourchette au-delà de laquelle une cotation n'est pas un prix d'achat réaliste (part du milieu) */
  maxSpreadOfMid: 0.5,
  /** Sorties par date limite ou échéance : dans la dernière demi-heure de séance */
  lastMinutes: 30,
  /** Dollars. En dessous, sans position ni ordre, plus rien n'est achetable : faillite */
  bankruptBelowCents: 2500,
  maxReasonLength: 240,
} as const;

export const MONEYNESS = ["ITM1", "ATM", "OTM1", "OTM2"] as const;
export type Moneyness = (typeof MONEYNESS)[number];
export type Right = "CALL" | "PUT";

/** Ouverture demandée par le modèle. */
export interface ProposedOpen {
  symbol: string;
  right: Right;
  /** Échéance : la première à au moins N jours */
  expiryDays: number;
  moneyness: Moneyness;
  contracts: number;
  /** Niveaux du SOUS-JACENT qui déclenchent la revente */
  stopSpot: number;
  targetSpot: number;
  /** Séances de détention au plus, celle de l'achat comprise */
  exitDays: number;
  reason: string;
}

/** Clôture demandée par le modèle : `position` est le repère donné dans l'état du portefeuille (« #P-1A2B3C4 »). */
export interface ProposedClose {
  position: string;
  reason: string;
}

export interface ValidOpen extends ProposedOpen {
  /** Jour NY de la revente au plus tard */
  exitBy: string;
}

export interface DecisionContext {
  /** Jour de bourse NY de la décision */
  today: string;
  /** Dernière clôture connue des titres autorisés */
  lastClose: ReadonlyMap<string, number>;
  /** Positions ouvertes : repère STABLE affiché au modèle (dérivé de l'exécution d'ouverture) → exécution */
  positions: readonly { ref: string; fillId: string; symbol: string }[];
  /** Sous-jacents d'ouvertures encore en attente */
  pendingSymbols: ReadonlySet<string>;
  /** Positions dont une clôture attend déjà son exécution */
  closingFillIds: ReadonlySet<string>;
}

export interface Decision {
  opens: ValidOpen[];
  closes: { fillId: string; symbol: string; reason: string }[];
  /** Ordres écartés au contrôle : ils sont enregistrés avec leur motif */
  rejected: { order: ProposedOpen | ProposedClose; reason: string }[];
}

const whole = (n: unknown, min: number, max: number): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;
const level = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

/**
 * Repère comparé sans « # », espaces ni casse : le modèle peut recopier
 * « #P-1A2B3C4 » ou « p-1a2b3c4 ». Un repère n'est jamais un numéro d'ordre :
 * un règlement entre la consigne et la réponse ne décale rien.
 */
const refKey = (ref: string) => ref.trim().replace(/^#/, "").toUpperCase();

/**
 * Le cours du titre a-t-il déjà atteint un niveau de sortie ? Un achat dont
 * la sortie serait constatée dès l'exécution n'est pas passé.
 */
export function levelAlreadyReached(
  right: Right,
  spot: number,
  stopSpot: number,
  targetSpot: number
): "STOP" | "TARGET" | null {
  if (!(spot > 0) || !Number.isFinite(spot)) return null;
  if (right === "CALL" ? spot <= stopSpot : spot >= stopSpot) return "STOP";
  if (right === "CALL" ? spot >= targetSpot : spot <= targetSpot) return "TARGET";
  return null;
}

function openRefusal(o: ProposedOpen, ctx: DecisionContext, taken: Set<string>): string | null {
  const R = PAPER_RULES;
  const last = ctx.lastClose.get(o.symbol);
  if (last === undefined) return "titre hors de la liste suivie";
  if (o.right !== "CALL" && o.right !== "PUT") return "sens inconnu";
  if (!MONEYNESS.includes(o.moneyness)) return "rang de prix d'exercice inconnu";
  if (!whole(o.expiryDays, R.minExpiryDays, R.maxExpiryDays)) {
    return `échéance hors de ${R.minExpiryDays} à ${R.maxExpiryDays} jours`;
  }
  if (!whole(o.contracts, 1, R.maxContracts)) return `nombre de contrats hors de 1 à ${R.maxContracts}`;
  if (!whole(o.exitDays, 1, R.maxExitDays)) return `durée hors de 1 à ${R.maxExitDays} séances`;
  if (!level(o.stopSpot) || !level(o.targetSpot)) return "stop ou objectif illisible";
  const ordered =
    o.right === "CALL"
      ? o.stopSpot < last && last < o.targetSpot
      : o.targetSpot < last && last < o.stopSpot;
  if (!ordered) return "stop et objectif du mauvais côté de la dernière clôture";
  if (taken.has(o.symbol)) return "une position ou un ordre existe déjà sur ce titre";
  return null;
}

/**
 * Trie la décision du jour. Rien n'est corrigé à la place du modèle : un ordre
 * hors règles est écarté tel quel, avec son motif.
 */
export function validateDecision(
  opens: readonly ProposedOpen[],
  closes: readonly ProposedClose[],
  ctx: DecisionContext
): Decision {
  const decision: Decision = { opens: [], closes: [], rejected: [] };
  const clip = (reason: string) => reason.trim().slice(0, PAPER_RULES.maxReasonLength);

  // Les clôtures d'abord : elles ne libèrent pas le titre le jour même (la
  // revente n'est pas encore exécutée quand l'achat suivant partirait).
  const closing = new Set(ctx.closingFillIds);
  for (const c of closes) {
    const wanted = refKey(c.position);
    const position = wanted ? ctx.positions.find((p) => refKey(p.ref) === wanted) : undefined;
    if (!position) {
      decision.rejected.push({ order: c, reason: "repère de position inconnu ou position déjà soldée" });
    } else if (closing.has(position.fillId)) {
      decision.rejected.push({ order: c, reason: "clôture déjà demandée" });
    } else {
      closing.add(position.fillId);
      decision.closes.push({ fillId: position.fillId, symbol: position.symbol, reason: clip(c.reason) });
    }
  }

  const taken = new Set<string>([...ctx.positions.map((p) => p.symbol), ...ctx.pendingSymbols]);
  for (const raw of opens) {
    const o = { ...raw, symbol: raw.symbol.trim().toUpperCase() };
    const refusal =
      decision.opens.length >= PAPER_RULES.maxOpensPerDay
        ? `au plus ${PAPER_RULES.maxOpensPerDay} ouvertures par jour`
        : openRefusal(o, ctx, taken);
    if (refusal) {
      decision.rejected.push({ order: raw, reason: refusal });
      continue;
    }
    taken.add(o.symbol);
    decision.opens.push({
      ...o,
      reason: clip(o.reason),
      exitBy: addSessions(ctx.today, o.exitDays - 1),
    });
  }
  return decision;
}
