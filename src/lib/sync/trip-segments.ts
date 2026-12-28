/**
 * Découpage des exécutions d'un instrument en round-trips (cycles à plat) —
 * fonction pure. Seules les quantités décident du trip auquel appartient un
 * fill ; les sommes (P&L, frais) restent dans round-trips.ts.
 *
 * `initialQuantity` = quantité détenue AVANT le premier fill connu (position
 * antérieure à l'historique importé, déduite du plus ancien relevé de
 * positions). Sans elle, la première vente d'un titre déjà détenu ouvrait un
 * faux trade SHORT et décalait tous les suivants d'un cran.
 *
 * Quantités exactes : entiers en dix-millièmes (colonnes Decimal(18,4)),
 * échangés en texte décimal pour ne dépendre d'aucune bibliothèque.
 *
 * Limite connue : un fill qui traverse zéro (vendre plus que détenu) ne coupe
 * pas le trip en deux ; il continue jusqu'au prochain retour à plat.
 */

export interface SegmentFill {
  id: string;
  dedupeKey: string;
  side: "BUY" | "SELL";
  /** Toujours positive, texte décimal ("100", "0.5") */
  quantity: string;
  tradeTime: Date;
}

export interface TripSegment {
  /** dedupeKey du premier fill connu = identité stable du trip */
  openExecutionKey: string;
  direction: "LONG" | "SHORT";
  /** Date du premier fill connu (pas l'ouverture réelle si `openedBeforeHistory`) */
  openedAt: Date;
  closedAt: Date | null;
  /** Plus grande quantité détenue pendant le trip, positive, texte décimal */
  maxQuantity: string;
  /** La position existait avant le premier fill connu */
  openedBeforeHistory: boolean;
  fillIds: string[];
}

export interface FillPlacement {
  /** Index du trip dans `trips` */
  trip: number;
  /** Quantité signée détenue avant et après le fill, texte décimal */
  before: string;
  after: string;
}

const SCALE = 4;
// BigInt() et non des littéraux : la cible de compilation du projet est antérieure à ES2020
const ZERO = BigInt(0);
const UNIT = BigInt(10 ** SCALE);

/** Texte décimal → dix-millièmes. Refuse ce qui n'est pas un décimal à 4 chiffres au plus. */
export function toUnits(value: string): bigint {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!m) throw new Error(`Quantité illisible : « ${value} »`);
  const fraction = (m[3] ?? "").replace(/0+$/, "");
  if (fraction.length > SCALE) {
    throw new Error(`Quantité trop précise : « ${value} »`);
  }
  const units = BigInt(m[2]) * UNIT + BigInt(fraction.padEnd(SCALE, "0") || "0");
  return m[1] === "-" ? -units : units;
}

const abs = (n: bigint) => (n < ZERO ? -n : n);

/** Dix-millièmes → texte décimal sans zéros inutiles ("-0.5", "100"). */
export function fromUnits(units: bigint): string {
  const magnitude = abs(units);
  const fraction = (magnitude % UNIT).toString().padStart(SCALE, "0").replace(/0+$/, "");
  const text = fraction ? `${magnitude / UNIT}.${fraction}` : `${magnitude / UNIT}`;
  return units < ZERO ? `-${text}` : text;
}

/**
 * `fills` : exécutions d'UN instrument, dans l'ordre chronologique.
 * Rend les trips et, pour chaque fill (même ordre), son trip et la quantité
 * détenue avant et après lui.
 */
export function segmentTrips(
  fills: SegmentFill[],
  initialQuantity = "0"
): { trips: TripSegment[]; placements: FillPlacement[] } {
  const trips: TripSegment[] = [];
  const placements: FillPlacement[] = [];
  let running = toUnits(initialQuantity);
  let current = -1;
  let max = ZERO;

  for (const fill of fills) {
    const quantity = toUnits(fill.quantity);
    const signed = fill.side === "BUY" ? quantity : -quantity;
    const before = running;
    running += signed;

    if (current < 0) {
      // Pas de trip en cours : soit on part de zéro, soit la position vient
      // d'avant l'historique — son sens est alors celui de la quantité déjà
      // détenue, pas celui du fill (qui peut être une clôture).
      const inherited = before !== ZERO;
      const basis = inherited ? before : running !== ZERO ? running : signed;
      max = inherited ? abs(before) : ZERO;
      current = trips.length;
      trips.push({
        openExecutionKey: fill.dedupeKey,
        direction: basis < ZERO ? "SHORT" : "LONG",
        openedAt: fill.tradeTime,
        closedAt: null,
        maxQuantity: "0",
        openedBeforeHistory: inherited,
        fillIds: [],
      });
    }

    const trip = trips[current];
    trip.fillIds.push(fill.id);
    if (abs(running) > max) max = abs(running);
    trip.maxQuantity = fromUnits(max);
    placements.push({
      trip: current,
      before: fromUnits(before),
      after: fromUnits(running),
    });

    if (running === ZERO) {
      trip.closedAt = fill.tradeTime;
      current = -1;
    }
  }

  return { trips, placements };
}
