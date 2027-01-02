/**
 * Escalier intraday — machine à trois marches (PUR).
 *
 * Remplace l'alerte unique « après coup » du radar par un suivi en direct
 * d'un NIVEAU connu d'avance :
 *   1. EN FORMATION : le cours s'approche du niveau, dans son sens ;
 *   2. DÉCLENCHÉ    : il le franchit, constaté sur une transaction en direct ;
 *   3. SUIVI        : ÉCHOUÉ dès qu'une minute se termine de l'autre côté du
 *                     niveau ; sinon TIENT, constaté à échéances fixes.
 * Un escalier annoncé se termine toujours par un état lisible : tient, échoué,
 * ou SANS SUITE (franchissement non constaté, suivi impossible faute de cours
 * récent, niveau jamais franchi).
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
  /** Minutes après le franchissement où l'on constate que le niveau tient */
  checks: { OPENING: [10, 20], PREVIOUS_DAY: [10, 20] },
  /** Un contrôle se fait sur un cours de moins de 90 s… */
  checkMaxStaleMs: 90_000,
  /** …et au plus 3 minutes après son heure : au-delà, le suivi est interrompu, pas inventé */
  checkGraceMs: 180_000,
  /** La « veille » ne date jamais de plus de 5 jours (week-end et jour férié compris) */
  previousMaxDays: 5,
} as const;

export type LevelKind = "OPENING" | "PREVIOUS_DAY";
export type Stage = "FORMING" | "TRIGGERED" | "HELD" | "FAILED" | "CLOSED";
/** Pourquoi un escalier annoncé s'arrête sans verdict */
export type CloseReason = "unseen" | "stale" | "untriggered";

export interface Tick {
  symbol: string;
  price: number;
  /** Horodatage de la transaction, epoch ms */
  ts: number;
}

export interface StairEvent {
  /** Voir `stairId` */
  id: string;
  symbol: string;
  day: string;
  kind: LevelKind;
  direction: 1 | -1;
  level: number;
  stage: Stage;
  price: number;
  at: number;
  /** Franchissement auquel se rapportent TRIGGERED, HELD, FAILED et CLOSED après déclenchement */
  triggeredAt?: number;
  triggerPrice?: number;
  /** Rang du constat (1, 2…) et minutes écoulées depuis le franchissement, pour HELD et FAILED */
  check?: number;
  afterMinutes?: number;
  /** Échec constaté entre deux contrôles : une minute s'est terminée de l'autre côté du niveau */
  early?: boolean;
  /** Dernier état de l'escalier */
  final?: boolean;
  reason?: CloseReason;
}

/** Identité stable d'un escalier : version, jour, titre, niveau, sens. */
export const stairId = (day: string, symbol: string, kind: LevelKind, direction: 1 | -1) =>
  `esc:${VERSION}:${day}:${symbol}:${kind}:${direction > 0 ? "H" : "B"}`;

interface Stair {
  kind: LevelKind;
  direction: 1 | -1;
  level: number;
  formed: boolean;
  /** Instant de la mise en formation */
  formedAt: number | null;
  triggeredAt: number | null;
  triggerPrice: number | null;
  checksDone: number;
  done: boolean;
}

interface Tape {
  day: string;
  /** Minute du premier cours vu : la séance a-t-elle été suivie depuis l'ouverture ? */
  firstMinute: number;
  lastTs: number;
  lastPrice: number;
  lastMinute: number;
  /** Dernier cours de chaque minute NY */
  closes: Map<number, number>;
  high: number;
  low: number;
  openingHigh: number;
  openingLow: number;
  stairs: Stair[];
  openingArmed: boolean;
  previousArmed: boolean;
  typical: { minute: number; value: number | null };
}

export interface Clock {
  /** Jour de bourse NY (yyyy-mm-dd) et minute de la journée NY d'un instant */
  day(ms: number): string;
  minute(ms: number): number;
  /** Minute de clôture de la séance ce jour-là */
  closeMinute(day: string): number;
}

const pct = (a: number, b: number) => (a / b - 1) * 100;

/**
 * Extrêmes de la dernière séance terminée avant `day` (yyyy-mm-dd), parmi des
 * bougies journalières ; null si elle manque ou date de trop loin — un relevé
 * resté en arrière ne doit pas passer pour « la veille ».
 */
export function previousSession(
  bars: readonly { t: number; h: number; l: number }[],
  day: string
): { high: number; low: number } | null {
  const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);
  const last = bars.filter((b) => dayOf(b.t) < day).at(-1);
  if (!last) return null;
  const age = (Date.parse(day) - Date.parse(dayOf(last.t))) / 86_400_000;
  return age <= STAIRS.previousMaxDays && last.h > last.l && last.l > 0 ? { high: last.h, low: last.l } : null;
}

export class StairMachine {
  private tapes = new Map<string, Tape>();
  private previous = new Map<string, { day: string; high: number; low: number }>();
  private blocked = new Set<string>();

  constructor(private clock: Clock) {}

  /** Extrêmes de la séance précédente, fournis par l'appelant avant ou pendant la séance `day`. */
  setPreviousDay(symbol: string, day: string, high: number, low: number): void {
    if (high > low && low > 0) this.previous.set(symbol, { day, high, low });
  }

  /**
   * Escaliers déjà écrits avant un redémarrage : jamais réarmés ni rejoués
   * (leur suite n'a pas été observée). À appeler avant les premiers cours.
   */
  block(ids: Iterable<string>): void {
    for (const id of ids) this.blocked.add(id);
  }

  /**
   * Reste-t-il sur ce titre un escalier à annoncer ou à suivre aujourd'hui, avec
   * un cours reçu depuis moins de `maxSilenceMs` ? Faux tant que rien n'est armé
   * (avant la fin de l'ouverture sans extrêmes de la veille, séance prise en
   * route, ouverture incomplète) et quand tous les escaliers du titre sont finis.
   */
  live(symbol: string, now: number, maxSilenceMs: number): boolean {
    const tape = this.tapes.get(symbol);
    return (
      !!tape &&
      tape.day === this.clock.day(now) &&
      now - tape.lastTs <= maxSilenceMs &&
      tape.stairs.some((s) => !s.done)
    );
  }

  /**
   * L'escalier parle-t-il de ce titre en ce moment : un escalier déclenché et
   * encore suivi, ou mis en formation depuis moins de `formingMs`, avec un cours
   * reçu depuis moins de `maxSilenceMs` ? Un niveau seulement armé, loin du
   * cours, n'en fait pas partie, ni une formation restée sans franchissement.
   */
  engaged(symbol: string, now: number, maxSilenceMs: number, formingMs: number): boolean {
    const tape = this.tapes.get(symbol);
    return (
      !!tape &&
      tape.day === this.clock.day(now) &&
      now - tape.lastTs <= maxSilenceMs &&
      tape.stairs.some(
        (s) =>
          !s.done &&
          (s.triggeredAt !== null || (s.formedAt !== null && now - s.formedAt <= formingMs))
      )
    );
  }

  /** Mouvement typique sur 5 minutes : médiane des 20 fenêtres précédentes (les 5 dernières minutes exclues). */
  private typical(tape: Tape, minute: number): number | null {
    if (tape.typical.minute === minute) return tape.typical.value;
    const end = minute - 1;
    let value: number | null = null;
    const moves: number[] = [];
    for (let i = 5; i < 25; i++) {
      const first = tape.closes.get(end - i - 5);
      const last = tape.closes.get(end - i);
      if (!first || !last) break;
      moves.push(Math.abs(pct(last, first)));
    }
    if (moves.length === 20) {
      moves.sort((a, b) => a - b);
      value = (moves[9] + moves[10]) / 2;
    }
    tape.typical = { minute, value };
    return value;
  }

  private has(tape: Tape, kind: LevelKind, direction: 1 | -1): boolean {
    return tape.stairs.some((s) => s.kind === kind && s.direction === direction);
  }

  private add(tape: Tape, symbol: string, kind: LevelKind, direction: 1 | -1, level: number): void {
    if (this.has(tape, kind, direction) || this.blocked.has(stairId(tape.day, symbol, kind, direction))) return;
    tape.stairs.push({ kind, direction, level, formed: false, formedAt: null, triggeredAt: null, triggerPrice: null, checksDone: 0, done: false });
  }

  private arm(tape: Tape, symbol: string, minute: number, price: number): void {
    if (!tape.openingArmed && minute >= STAIRS.openingEnd && tape.openingHigh > tape.openingLow) {
      // La fourchette n'est retenue que si chaque minute de l'ouverture a été vue
      let complete = true;
      for (let m = STAIRS.sessionOpen; m < STAIRS.openingEnd; m++) {
        if (!tape.closes.has(m)) complete = false;
      }
      tape.openingArmed = true;
      if (complete) {
        this.add(tape, symbol, "OPENING", 1, tape.openingHigh);
        this.add(tape, symbol, "OPENING", -1, tape.openingLow);
      }
    }
    const prev = this.previous.get(symbol);
    if (!tape.previousArmed && prev && prev.day === tape.day) {
      tape.previousArmed = true;
      // « Connu d'avance » se vérifie : la séance doit avoir été suivie depuis
      // l'ouverture, et le niveau ne pas avoir déjà été dépassé aujourd'hui.
      if (tape.firstMinute <= STAIRS.sessionOpen + 1) {
        if (Math.max(tape.high, price) < prev.high) this.add(tape, symbol, "PREVIOUS_DAY", 1, prev.high);
        if (Math.min(tape.low, price) > prev.low) this.add(tape, symbol, "PREVIOUS_DAY", -1, prev.low);
      }
    }
  }

  private event(symbol: string, tape: Tape, s: Stair, stage: Stage, price: number, at: number, extra: Partial<StairEvent> = {}): StairEvent {
    return {
      id: stairId(tape.day, symbol, s.kind, s.direction),
      symbol,
      day: tape.day,
      kind: s.kind,
      direction: s.direction,
      level: s.level,
      stage,
      price,
      at,
      ...(s.triggeredAt !== null && s.triggerPrice !== null
        ? { triggeredAt: s.triggeredAt, triggerPrice: s.triggerPrice }
        : {}),
      ...extra,
    };
  }

  /** Arrêt sans verdict. N'est annoncé que si l'escalier l'avait été (formation ou franchissement). */
  private close(symbol: string, tape: Tape, s: Stair, reason: CloseReason, price: number, at: number): StairEvent[] {
    s.done = true;
    return s.formed || s.triggeredAt !== null
      ? [this.event(symbol, tape, s, "CLOSED", price, at, { reason, final: true })]
      : [];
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
        day, firstMinute: minute, lastTs: ts, lastPrice: price, lastMinute: minute, closes: new Map(),
        high: price, low: price, openingHigh: 0, openingLow: Infinity,
        stairs: [],
        openingArmed: false, previousArmed: false, typical: { minute: -1, value: null },
      };
      this.tapes.set(symbol, tape);
    }
    const gap = ts - tape.lastTs;
    const before = tape.lastPrice;
    const finished = minute > tape.lastMinute ? { close: tape.lastPrice, at: tape.lastTs } : null;
    this.arm(tape, symbol, minute, price);
    tape.lastTs = ts;
    tape.lastPrice = price;
    tape.lastMinute = minute;
    tape.closes.set(minute, price);
    tape.high = Math.max(tape.high, price);
    tape.low = Math.min(tape.low, price);
    if (minute < STAIRS.openingEnd) {
      tape.openingHigh = Math.max(tape.openingHigh, price);
      tape.openingLow = Math.min(tape.openingLow, price);
    }

    const events: StairEvent[] = [];
    const lastHour = minute >= close - STAIRS.lastStartBeforeClose;
    for (const s of tape.stairs) {
      if (s.done) continue;
      const beyond = (price - s.level) * s.direction;
      if (s.triggeredAt === null) {
        if (lastHour) {
          events.push(...this.close(symbol, tape, s, "untriggered", price, ts));
          continue;
        }
        if (beyond > 0) {
          // Franchissement : il faut l'avoir VU, pas le découvrir après un trou de flux
          const seen = gap <= STAIRS.maxGapMs && (before - s.level) * s.direction <= 0;
          if (!seen) {
            events.push(...this.close(symbol, tape, s, "unseen", price, ts));
            continue;
          }
          s.triggeredAt = ts;
          s.triggerPrice = price;
          events.push(this.event(symbol, tape, s, "TRIGGERED", price, ts));
          continue;
        }
        if (!s.formed) {
          const typical = this.typical(tape, minute);
          if (typical === null) continue;
          const distance = Math.abs(pct(s.level, price));
          const near = Math.min(STAIRS.nearTypical * typical, STAIRS.nearMaxPct);
          const earlier = tape.closes.get(minute - 5);
          const approaching = earlier !== undefined && (price - earlier) * s.direction > 0;
          if (distance <= near && approaching) {
            s.formed = true;
            s.formedAt = ts;
            events.push(this.event(symbol, tape, s, "FORMING", price, ts));
          }
        }
        continue;
      }
      // Une minute vient de se terminer de l'autre côté du niveau, après le franchissement : échec, tout de suite
      if (finished && finished.at >= s.triggeredAt && (finished.close - s.level) * s.direction <= 0) {
        s.done = true;
        events.push(
          this.event(symbol, tape, s, "FAILED", finished.close, ts, {
            check: s.checksDone + 1,
            afterMinutes: Math.max(1, Math.round((ts - s.triggeredAt) / 60_000)),
            early: true,
            final: true,
          })
        );
        continue;
      }
      events.push(...this.checks(symbol, tape, s, price, ts, true));
    }
    return events;
  }

  /** Constats échus pour un escalier déclenché, au cours `price` connu à `now`. */
  private checks(symbol: string, tape: Tape, s: Stair, price: number, now: number, fresh: boolean): StairEvent[] {
    const out: StairEvent[] = [];
    const plan = STAIRS.checks[s.kind];
    while (!s.done && s.checksDone < plan.length) {
      const due = s.triggeredAt! + plan[s.checksDone] * 60_000;
      if (now < due) break;
      if (now > due + STAIRS.checkGraceMs) {
        // Heure du constat passée sans cours utilisable : on ne l'invente pas
        out.push(...this.close(symbol, tape, s, "stale", price, now));
        break;
      }
      if (!fresh) break; // on attend un cours récent, dans la limite du délai de grâce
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
   * Passage d'horloge sans transaction : fait jouer les constats échus quand le
   * dernier cours est récent, et ferme ce qui ne peut plus aboutir (suivi sans
   * cours depuis trop longtemps, niveau jamais franchi avant la dernière heure).
   */
  flush(now: number): StairEvent[] {
    const events: StairEvent[] = [];
    for (const [symbol, tape] of this.tapes) {
      if (this.clock.day(now) !== tape.day) continue;
      const lastHour = this.clock.minute(now) >= this.clock.closeMinute(tape.day) - STAIRS.lastStartBeforeClose;
      const fresh = now - tape.lastTs <= STAIRS.checkMaxStaleMs;
      for (const s of tape.stairs) {
        if (s.done) continue;
        if (s.triggeredAt !== null) {
          events.push(...this.checks(symbol, tape, s, tape.lastPrice, now, fresh));
        } else if (lastHour) {
          events.push(...this.close(symbol, tape, s, "untriggered", tape.lastPrice, now));
        }
      }
    }
    return events;
  }
}
