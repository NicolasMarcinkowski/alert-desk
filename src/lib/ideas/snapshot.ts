/**
 * Idées IA — photo du marché transmise au modèle (fonctions PURES).
 *
 * Une ligne par titre de l'univers, calculée sur les bougies journalières
 * terminées, complétée par trois mesures d'options de la dernière photo
 * nocturne quand elle existe. Le modèle ne voit rien d'autre : ni la base, ni
 * le portefeuille.
 */

import { atr, highest, lowest, rsi, sma } from "@/lib/indicators";
import type { Bar } from "@/lib/marketdata/bars";

/** Clôtures nécessaires pour la moyenne 200 jours et les variations. */
export const MIN_BARS = 201;

export interface SymbolSnapshot {
  symbol: string;
  etf: boolean;
  /** Dernière clôture */
  close: number;
  /** Variations en % sur 1, 5 et 20 séances */
  d1: number;
  d5: number;
  d20: number;
  /** Écart de la clôture aux moyennes 20, 50 et 200 jours, en % */
  vsSma20: number;
  vsSma50: number;
  vsSma200: number;
  rsi14: number;
  /** ATR 14 jours, en dollars */
  atr: number;
  high20: number;
  low20: number;
  /** Prochains résultats : date, « aucune » sur l'horizon connu, ou « inconnue » */
  earnings: string;
  /** Volatilité implicite à la monnaie de l'échéance la plus proche, en % ; null si inconnue */
  ivAtm: number | null;
  /** Rang de cette volatilité sur un an, 0 à 100 ; null avant 60 séances d'historique */
  ivRank: number | null;
  /** Rapport put/call en positions ouvertes ; null si inconnu */
  putCall: number | null;
}

/** Mesures d'options d'un titre, tirées de la photo nocturne (`options_snapshots`). */
export interface OptionsContext {
  /** Volatilité implicite à la monnaie, en décimal (0,32 = 32 %) */
  atmIv: number | null;
  ivRank: number | null;
  putCallOi: number | null;
}

const pct = (a: number, b: number) => ((a - b) / b) * 100;
const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** Ligne d'un titre, ou null si l'historique est trop court ou incomplet. */
export function symbolSnapshot(
  symbol: string,
  etf: boolean,
  bars: Bar[],
  earnings: { known: boolean; date: string | null } | null,
  options: OptionsContext | null = null
): SymbolSnapshot | null {
  if (bars.length < MIN_BARS) return null;
  const closes = bars.map((b) => b.c);
  const n = closes.length;
  const close = closes[n - 1];
  const sma20 = sma(closes, 20);
  const sma50 = sma(closes, 50);
  const sma200 = sma(closes, 200);
  const rsi14 = rsi(closes, 14);
  const atr14 = atr(bars.map((b) => b.h), bars.map((b) => b.l), closes, 14);
  const high20 = highest(bars.map((b) => b.h), 20);
  const low20 = lowest(bars.map((b) => b.l), 20);
  if (
    sma20 === null || sma50 === null || sma200 === null || rsi14 === null ||
    atr14 === null || high20 === null || low20 === null || !(close > 0)
  ) {
    return null;
  }
  return {
    symbol,
    etf,
    close: r2(close),
    d1: r1(pct(close, closes[n - 2])),
    d5: r1(pct(close, closes[n - 6])),
    d20: r1(pct(close, closes[n - 21])),
    vsSma20: r1(pct(close, sma20)),
    vsSma50: r1(pct(close, sma50)),
    vsSma200: r1(pct(close, sma200)),
    rsi14: Math.round(rsi14),
    atr: r2(atr14),
    high20: r2(high20),
    low20: r2(low20),
    earnings: etf ? "sans objet" : !earnings?.known ? "inconnue" : (earnings.date ?? "aucune"),
    ivAtm: options?.atmIv == null ? null : r1(options.atmIv * 100),
    ivRank: options?.ivRank == null ? null : Math.round(options.ivRank),
    putCall: options?.putCallOi == null ? null : r2(options.putCallOi),
  };
}

const COLUMNS = [
  "titre", "clôture", "var1j%", "var5j%", "var20j%", "vsMM20%", "vsMM50%", "vsMM200%",
  "RSI14", "ATR14", "haut20j", "bas20j", "résultats", "IVATM%", "rangIV", "P/C",
] as const;
const UNKNOWN = "n.d.";

/** Tableau texte (séparateur |), une ligne par titre, pour le message au modèle. */
export function snapshotTable(rows: readonly SymbolSnapshot[]): string {
  const lines = rows.map((s) =>
    [
      s.symbol, s.close, s.d1, s.d5, s.d20, s.vsSma20, s.vsSma50, s.vsSma200,
      s.rsi14, s.atr, s.high20, s.low20, s.earnings,
      s.ivAtm ?? UNKNOWN, s.ivRank ?? UNKNOWN, s.putCall ?? UNKNOWN,
    ].join(" | ")
  );
  return [COLUMNS.join(" | "), ...lines].join("\n");
}
