/**
 * Escalier intraday — machine à trois marches (PUR).
 *
 * Remplace l'alerte unique « après coup » du radar par un suivi en direct
 * d'un NIVEAU connu d'avance :
 *   1. EN FORMATION : le cours s'approche du niveau, dans son sens ;
 *   2. DÉCLENCHÉ    : il le franchit, constaté sur une transaction en direct ;
 *   3. SUIVI        : à échéances fixes après le franchissement, « tient » si
 *                     le cours est resté de l'autre côté, « échoué » sinon.
 *
 * Deux familles de niveaux en version 1, toutes deux connues AVANT le
 * franchissement : la fourchette des 30 premières minutes et les extrêmes de
 * la veille. Paramètres FIGÉS (`STAIRS`) : les retoucher incrémente `VERSION`,
 * les résultats ne se mélangent pas. Rien ici ne prouve un avantage : c'est
 * un dispositif d'observation, à l'essai.
 *
 * Entrée : des transactions en direct (cours, horodatage) et l'horloge.
 * Aucune I/O, aucun appel réseau ; l'heure vient toujours de l'appelant.
 */

export const VERSION = 1;

export const STAIRS = {
  /** Fin de la fourchette d'ouverture, minute de la journée à New York (10:00) */
  openingEnd: 600,
  sessionOpen: 570,
  /** Pas de nouvelle marche dans la dernière heure : le suivi doit tenir dans la séance */
  lastStartBeforeClose: 60,
  /** « En formation » : à moins de cette distance du niveau, en multiples du mouvement typique sur 5 min */
  nearTypical: 1,
  /** …et jamais plus loin que ce pourcentage, quel que soit le titre */
  nearMaxPct: 0.35,
  /** Un trou de flux plus long ne peut pas servir à constater un franchissement */
  maxGapMs: 5_000,
  /** Minutes après le franchissement où l'on regarde si le niveau tient */
  checks: { OPENING: [10, 20], PREVIOUS_DAY: [10, 20] },
} as const;

export type LevelKind = "OPENING" | "PREVIOUS_DAY";
export type Stage = "FORMING" | "TRIGGERED" | "HELD" | "FAILED";

export interface Tick {
  symbol: string;
  price: number;
  /** Horodatage de la transaction, epoch ms */
  ts: number;
}

export interface StairEvent {
  /** Identité stable d'un escalier : jour, titre, niveau, sens */
  id: string;
  symbol: string;
  day: string;
  kind: LevelKind;
  direction: 1 | -1;
  level: number;
  stage: Stage;
  price: number;
  at: number;
  /** Rang du contrôle (1, 2…) et minutes écoulées depuis le franchissement, pour HELD et FAILED */
  check?: number;
  afterMinutes?: number;
  /** Dernier contrôle de la série : verdict final */
  final?: boolean;
}

interface Stair {
  kind: LevelKind;
  direction: 1 | -1;
  level: number;
  formed: boolean;
  triggeredAt: number | null;
  checksDone: number;
  done: boolean;
}

interface Tape {
  day: string;
  lastTs: number;
  lastPrice: number;
  /** Dernier cours de chaque minute NY */
  closes: Map<number, number>;
  openingHigh: number;
  openingLow: number;
  stairs: Stair[];
  openingArmed: boolean;
  previousArmed: boolean;
}

export interface Clock {
  /** Jour de bourse NY (yyyy-mm-dd) et minute de la journée NY d'un instant */
  day(ms: number): string;
  minute(ms: number): number;
  /** Minute de clôture de la séance ce jour-là */
  closeMinute(day: string): number;
}

const pct = (a: number, b: number) => (a / b - 1) * 100;

export class StairMachine {
  private tapes = new Map<string, Tape>();
  private previous = new Map<string, { day: string; high: number; low: number }>();

  constructor(private clock: Clock) {}

  /** Extrêmes de la séance précédente, fournis par l'appelant avant ou pendant la séance `day`. */
  setPreviousDay(symbol: string, day: string, high: number, low: number): void {
    if (high > low && low > 0) this.previous.set(symbol, { day, high, low });
  }

  /** Mouvement typique sur 5 minutes : médiane des 20 fenêtres précédentes (les 5 dernières minutes exclues). */
  private typical(tape: Tape, end: number): number | null {
    const moves: number[] = [];
    for (let i = 5; i < 25; i++) {
      const first = tape.closes.get(end - i - 5);
      const last = tape.closes.get(end - i);
      if (!first || !last) return null;
      moves.push(Math.abs(pct(last, first)));
    }
    moves.sort((a, b) => a - b);
    return (moves[9] + moves[10]) / 2;
  }

  private arm(tape: Tape, symbol: string, minute: number): void {
    if (!tape.openingArmed && minute >= STAIRS.openingEnd && tape.openingHigh > tape.openingLow) {
      // La fourchette n'est retenue que si chaque minute de l'ouverture a été vue
      let complete = true;
      for (let m = STAIRS.sessionOpen; m < STAIRS.openingEnd; m++) {
        if (!tape.closes.has(m)) complete = false;
      }
      tape.openingArmed = true;
      if (complete) {
        tape.stairs.push(
          { kind: "OPENING", direction: 1, level: tape.openingHigh, formed: false, triggeredAt: null, checksDone: 0, done: false },
          { kind: "OPENING", direction: -1, level: tape.openingLow, formed: false, triggeredAt: null, checksDone: 0, done: false }
        );
      }
    }
    const prev = this.previous.get(symbol);
    if (!tape.previousArmed && prev && prev.day === tape.day && minute >= STAIRS.sessionOpen) {
      tape.previousArmed = true;
      // Un niveau déjà dépassé à l'armement n'est pas « connu d'avance » : il est écarté
      if (tape.lastPrice < prev.high) {
        tape.stairs.push({ kind: "PREVIOUS_DAY", direction: 1, level: prev.high, formed: false, triggeredAt: null, checksDone: 0, done: false });
      }
      if (tape.lastPrice > prev.low) {
        tape.stairs.push({ kind: "PREVIOUS_DAY", direction: -1, level: prev.low, formed: false, triggeredAt: null, checksDone: 0, done: false });
      }
    }
  }

  private event(symbol: string, tape: Tape, s: Stair, stage: Stage, price: number, at: number, extra: Partial<StairEvent> = {}): StairEvent {
    return {
      id: `esc:${VERSION}:${tape.day}:${symbol}:${s.kind}:${s.direction > 0 ? "H" : "B"}`,
      symbol,
      day: tape.day,
      kind: s.kind,
      direction: s.direction,
      level: s.level,
      stage,
      price,
      at,
      ...extra,
    };
  }

  /**
   * Une transaction en direct. Rend les marches franchies à cet instant
   * (souvent aucune). Une transaction antérieure à la précédente est ignorée.
   */
  observe(tick: Tick): StairEvent[] {
    const { symbol, price, ts } = tick;
    if (!(price > 0) || !Number.isFinite(price)) return [];
    const day = this.clock.day(ts);
    const minute = this.clock.minute(ts);
    const close = this.clock.closeMinute(day);
    if (minute < STAIRS.sessionOpen || minute >= close) return [];

    let tape = this.tapes.get(symbol);
    if (tape && ts < tape.lastTs) return [];
    if (!tape || tape.day !== day) {
      tape = {
        day, lastTs: ts, lastPrice: price, closes: new Map(),
        openingHigh: 0, openingLow: Infinity, stairs: [], openingArmed: false, previousArmed: false,
      };
      this.tapes.set(symbol, tape);
    }
    const gap = ts - tape.lastTs;
    const before = tape.lastPrice;
    this.arm(tape, symbol, minute);
    tape.lastTs = ts;
    tape.lastPrice = price;
    tape.closes.set(minute, price);
    if (minute < STAIRS.openingEnd) {
      tape.openingHigh = Math.max(tape.openingHigh, price);
      tape.openingLow = Math.min(tape.openingLow, price);
    }

    const events: StairEvent[] = [];
    const typical = this.typical(tape, minute - 1);
    for (const s of tape.stairs) {
      if (s.done) continue;
      const beyond = (price - s.level) * s.direction;
      if (s.triggeredAt === null) {
        if (minute >= close - STAIRS.lastStartBeforeClose) continue;
        if (beyond > 0) {
          // Franchissement : il faut l'avoir VU, pas le découvrir après un trou de flux
          const seen = gap <= STAIRS.maxGapMs && (before - s.level) * s.direction <= 0;
          if (!seen) {
            s.done = true;
            continue;
          }
          s.triggeredAt = ts;
          events.push(this.event(symbol, tape, s, "TRIGGERED", price, ts));
          continue;
        }
        if (!s.formed && typical !== null) {
          const distance = Math.abs(pct(s.level, price));
          const near = Math.min(STAIRS.nearTypical * typical, STAIRS.nearMaxPct);
          const earlier = tape.closes.get(minute - 5);
          const approaching = earlier !== undefined && (price - earlier) * s.direction > 0;
          if (distance <= near && approaching) {
            s.formed = true;
            events.push(this.event(symbol, tape, s, "FORMING", price, ts));
          }
        }
        continue;
      }
      events.push(...this.checks(symbol, tape, s, price, ts));
    }
    return events;
  }

  /** Contrôles échus pour un escalier déclenché, au cours `price` connu à `now`. */
  private checks(symbol: string, tape: Tape, s: Stair, price: number, now: number): StairEvent[] {
    const out: StairEvent[] = [];
    const plan = STAIRS.checks[s.kind];
    while (!s.done && s.checksDone < plan.length && now >= s.triggeredAt! + plan[s.checksDone] * 60_000) {
      const held = (price - s.level) * s.direction > 0;
      const rank = s.checksDone + 1;
      s.checksDone = rank;
      const final = !held || rank === plan.length;
      if (final) s.done = true;
      out.push(
        this.event(symbol, tape, s, held ? "HELD" : "FAILED", price, now, {
          check: rank,
          afterMinutes: plan[rank - 1],
          final,
        })
      );
    }
    return out;
  }

  /**
   * Passage d'horloge sans transaction : fait jouer les contrôles échus avec
   * le dernier cours connu de chaque titre (un titre calme ne doit pas laisser
   * un suivi en suspens).
   */
  flush(now: number): StairEvent[] {
    const events: StairEvent[] = [];
    for (const [symbol, tape] of this.tapes) {
      if (this.clock.day(now) !== tape.day) continue;
      for (const s of tape.stairs) {
        if (!s.done && s.triggeredAt !== null) {
          events.push(...this.checks(symbol, tape, s, tape.lastPrice, now));
        }
      }
    }
    return events;
  }
}
