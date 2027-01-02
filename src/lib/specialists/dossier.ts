/**
 * Spécialistes par titre — dossier figé d'un événement (PUR).
 *
 * Le dossier est la photo du titre à l'instant où le Radar a détecté le
 * signal : tout ce qu'il contient était connu de l'app à cet instant, et il
 * ne change plus. Il est construit une fois, gardé avec son empreinte, et
 * remis À L'IDENTIQUE aux deux auteurs — aucun ne voit l'avis de l'autre, ni
 * ses propres avis passés (écartés de la première comparaison).
 *
 * Rien de futur n'y entre : une bougie doit être TERMINÉE à la coupure, une
 * actualité publiée ET observée avant elle, la photo d'options antérieure au
 * jour du signal. Une donnée absente est dite absente — « source
 * indisponible » n'est jamais confondu avec « aucun article », ni « date
 * inconnue » avec « aucune date ». Les prix sont des chaînes à décimales
 * fixes : le dossier relu donne la même empreinte.
 *
 * Les titres de presse sont des données non fiables. Ils sont ramenés à une
 * ligne bornée, leurs liens ne sont ni chargés ni montrés au modèle, et aucun
 * secret, identifiant d'utilisateur, portefeuille ou cotation privée n'entre
 * dans un dossier.
 */

import { createHash } from "node:crypto";
import type { Bar } from "@/lib/marketdata/bars";
import { nyDay, nyMinute } from "@/lib/marketdata/ny-time";
import type { SignalFacts } from "./admission";
import { NO_EARNINGS, plain } from "./facts";
import { PROTOCOL, PROTOCOL_VERSION } from "./protocol";

const STEP_MS = 300_000;

export interface StoredFact {
  id: string;
  kind: string;
  source: string;
  refKey: string;
  revision: number;
  publishedAt: number | null;
  firstSeenAt: number;
  excerpt: string;
}

export interface StoredRead {
  kind: string;
  observedAt: number;
  ok: boolean;
}

/** Photo nightly des options (`options_snapshots`), valeurs en chaînes décimales. */
export interface OptionsPhoto {
  dataDate: string;
  capturedAt: number;
  atmIv: string | null;
  putCallOi: string | null;
  putCallVol: string | null;
  callWall: string | null;
  putWall: string | null;
  maxPain: string | null;
}

export interface DossierInput {
  symbol: string;
  detectedAt: number;
  entryAt: number;
  signal: SignalFacts;
  /** Régime figé à la détection par la mesure des issues ; null s'il n'a pas été inscrit */
  regime: string | null;
  /** Étiquettes du Radar figées au signal (accord des horizons, force relative) */
  labels: { agreeingMinutes?: unknown; relative30mPct?: unknown } | null;
  /** Bougies de 5 min du titre : la séance en cours et la précédente au moins */
  bars: readonly Bar[];
  facts: readonly StoredFact[];
  reads: readonly StoredRead[];
  options: OptionsPhoto | null;
}

export interface Dossier {
  protocol: number;
  symbol: string;
  direction: 1 | -1;
  horizon: string;
  /** Heure de coupure : rien de postérieur n'est dans le dossier */
  cutoff: string;
  entryAt: string;
  signal: {
    figures: string[];
    minutes: number;
    score: number;
    volume: string;
    pressure: string;
    price: string;
    vwap: string;
  };
  market: { regime: string | null; relative30mPct: string | null; agreeingMinutes: number[] };
  levels: {
    sessionHigh: string;
    sessionLow: string;
    openingHigh: string | null;
    openingLow: string | null;
    previousClose: string | null;
    previousHigh: string | null;
    previousLow: string | null;
    invalidation: string;
    changePct: string | null;
  };
  bars: { t: string; o: string; h: string; l: string; c: string; v: number }[];
  news: {
    /** LUE : la source a répondu juste avant la coupure ; INDISPONIBLE : la liste peut être incomplète */
    source: "LUE" | "INDISPONIBLE";
    /** Dernier essai de lecture de la source avant la coupure, réussi ou non */
    readAt: string | null;
    /** Ce dernier essai a-t-il abouti ? null : la source n'a jamais été interrogée */
    readOk: boolean | null;
    items: {
      id: string;
      factId: string;
      revision: number;
      source: string;
      publishedAt: string;
      seenAt: string;
      title: string;
    }[];
  };
  earnings: { state: "DATE" | "AUCUNE" | "INCONNUE"; date: string | null; seenAt: string | null };
  options: Omit<OptionsPhoto, "capturedAt"> | null;
}

export type DossierResult = { ok: true; dossier: Dossier } | { ok: false; missing: string };

const fixed = (value: number, digits = 2) => value.toFixed(digits);
const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Assemble le dossier. Rend `ok: false` si la donnée technique indispensable
 * manque (bougies du signal absentes de la mémoire) : l'événement est alors
 * écarté AVANT tout appel.
 */
export function buildDossier(input: DossierInput): DossierResult {
  const { symbol, detectedAt: cutoff, signal } = input;
  const day = nyDay(cutoff);
  const done = [...input.bars]
    .filter((b) => b.t + STEP_MS <= cutoff && [b.o, b.h, b.l, b.c, b.v].every(Number.isFinite))
    .sort((a, b) => a.t - b.t);
  const session = done.filter((b) => nyDay(b.t) === day);
  if (!session.length) return { ok: false, missing: "aucune bougie de la séance en mémoire" };

  const candle = session.filter((b) => b.t >= signal.end - signal.minutes * 60_000 && b.t < signal.end);
  if (candle.length !== signal.minutes / 5) {
    return { ok: false, missing: "bougie du signal incomplète en mémoire" };
  }
  const invalidation =
    signal.direction > 0 ? Math.min(...candle.map((b) => b.l)) : Math.max(...candle.map((b) => b.h));

  const earlier = done.filter((b) => nyDay(b.t) < day);
  const previousDay = earlier.length ? nyDay(earlier[earlier.length - 1].t) : null;
  const previous = earlier.filter((b) => nyDay(b.t) === previousDay);
  const previousClose = previous.length ? previous[previous.length - 1].c : null;
  const opening = session.filter((b) => nyMinute(b.t) < 600);

  const relative = input.labels?.relative30mPct;
  const agreeing = input.labels?.agreeingMinutes;

  // Actualités : dernière révision connue À LA COUPURE de chaque article,
  // publiée et observée avant elle. Une révision vue plus tard n'existe pas encore.
  const latest = new Map<string, StoredFact>();
  for (const fact of input.facts) {
    if (fact.kind !== "NEWS" || fact.firstSeenAt > cutoff) continue;
    const current = latest.get(fact.refKey);
    if (!current || fact.revision > current.revision) latest.set(fact.refKey, fact);
  }
  const news = [...latest.values()]
    .filter(
      (f): f is StoredFact & { publishedAt: number } =>
        f.publishedAt !== null && f.publishedAt <= cutoff && cutoff - f.publishedAt <= PROTOCOL.news.windowMs
    )
    .sort((a, b) => b.publishedAt - a.publishedAt || a.refKey.localeCompare(b.refKey))
    .slice(0, PROTOCOL.news.max);
  const lastRead = lastReadBefore(input.reads, "NEWS", cutoff);
  const newsRead = lastRead !== null && lastRead.ok && cutoff - lastRead.observedAt <= PROTOCOL.newsStaleMs;

  // Résultats : le dernier relevé RÉUSSI du calendrier fait foi — un échec passager ne fait pas
  // oublier une date lue la veille (pour la presse, c'est l'état de la source à l'instant qui compte).
  const earningsRead = lastReadBefore(
    input.reads.filter((r) => r.ok),
    "EARNINGS",
    cutoff
  );
  const earningsFact = input.facts
    .filter((f) => f.kind === "EARNINGS" && f.firstSeenAt <= cutoff)
    .sort((a, b) => b.revision - a.revision)[0];
  // Une date n'est dite connue que si le calendrier a répondu récemment ; une
  // date déjà passée sans relevé plus récent est une date inconnue.
  let earnings: Dossier["earnings"] = { state: "INCONNUE", date: null, seenAt: null };
  if (
    earningsFact &&
    earningsRead?.ok &&
    cutoff - earningsRead.observedAt <= PROTOCOL.earningsStaleMs
  ) {
    const seenAt = iso(earningsRead.observedAt);
    if (earningsFact.excerpt === NO_EARNINGS) earnings = { state: "AUCUNE", date: null, seenAt };
    else if (earningsFact.excerpt >= day) earnings = { state: "DATE", date: earningsFact.excerpt, seenAt };
  }

  const photo = input.options;
  const options =
    photo && photo.dataDate < day && photo.capturedAt <= cutoff
      ? {
          dataDate: photo.dataDate,
          atmIv: photo.atmIv,
          putCallOi: photo.putCallOi,
          putCallVol: photo.putCallVol,
          callWall: photo.callWall,
          putWall: photo.putWall,
          maxPain: photo.maxPain,
        }
      : null;

  const dossier: Dossier = {
    protocol: PROTOCOL_VERSION,
    symbol,
    direction: signal.direction,
    horizon: PROTOCOL.horizon,
    cutoff: iso(cutoff),
    entryAt: iso(input.entryAt),
    signal: {
      figures: [...signal.figures],
      minutes: signal.minutes,
      score: signal.score,
      volume: fixed(signal.volume),
      pressure: fixed(signal.pressure),
      price: fixed(signal.price),
      vwap: fixed(signal.vwap),
    },
    market: {
      regime: input.regime && input.regime !== "UNKNOWN" ? input.regime : null,
      relative30mPct: typeof relative === "number" && Number.isFinite(relative) ? fixed(relative) : null,
      agreeingMinutes: Array.isArray(agreeing)
        ? agreeing.filter((m): m is number => m === 5 || m === 15 || m === 60)
        : [],
    },
    levels: {
      sessionHigh: fixed(Math.max(...session.map((b) => b.h))),
      sessionLow: fixed(Math.min(...session.map((b) => b.l))),
      openingHigh: opening.length === 6 ? fixed(Math.max(...opening.map((b) => b.h))) : null,
      openingLow: opening.length === 6 ? fixed(Math.min(...opening.map((b) => b.l))) : null,
      previousClose: previousClose === null ? null : fixed(previousClose),
      previousHigh: previous.length ? fixed(Math.max(...previous.map((b) => b.h))) : null,
      previousLow: previous.length ? fixed(Math.min(...previous.map((b) => b.l))) : null,
      invalidation: fixed(invalidation),
      changePct: previousClose ? fixed((signal.price / previousClose - 1) * 100) : null,
    },
    bars: session.slice(-PROTOCOL.bars).map((b) => ({
      t: iso(b.t),
      o: fixed(b.o),
      h: fixed(b.h),
      l: fixed(b.l),
      c: fixed(b.c),
      v: Math.round(b.v),
    })),
    news: {
      source: newsRead ? "LUE" : "INDISPONIBLE",
      readAt: lastRead ? iso(lastRead.observedAt) : null,
      readOk: lastRead ? lastRead.ok : null,
      items: news.map((f, i) => ({
        id: `A${i + 1}`,
        factId: f.id,
        revision: f.revision,
        source: plain(f.source, 50),
        publishedAt: iso(f.publishedAt),
        seenAt: iso(f.firstSeenAt),
        title: plain(f.excerpt, PROTOCOL.news.titleChars),
      })),
    },
    earnings,
    options,
  };

  // Borne de taille : on retire d'abord les bougies les plus anciennes, puis
  // les actualités les plus anciennes. Un dossier qui ne tient toujours pas
  // n'est pas envoyé.
  while (renderBrief(dossier).length > PROTOCOL.maxBriefChars) {
    if (dossier.bars.length > 3) dossier.bars.shift();
    else if (dossier.news.items.length) dossier.news.items.pop();
    else return { ok: false, missing: "dossier trop long pour la consigne" };
  }
  return { ok: true, dossier };
}

function lastReadBefore(reads: readonly StoredRead[], kind: string, cutoff: number): StoredRead | null {
  let last: StoredRead | null = null;
  for (const read of reads) {
    if (read.kind !== kind || read.observedAt > cutoff) continue;
    if (!last || read.observedAt > last.observedAt) last = read;
  }
  return last;
}

/** Écriture canonique : clés triées, pour ne pas dépendre de l'ordre rendu par la base (jsonb le change). */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(source).sort().map((key) => [key, canonical(source[key])]));
  }
  return value;
}

/** Empreinte du dossier : le même dossier, relu de la base ou non, donne la même. */
export function dossierHash(dossier: Dossier): string {
  return createHash("sha256").update(JSON.stringify(canonical(dossier))).digest("hex");
}

const NY_CLOCK = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const clock = (isoTime: string) => NY_CLOCK.format(new Date(isoTime));
const hm = (isoTime: string) => clock(isoTime).slice(0, 5);
const fr = (value: string) => value.replace(".", ",");
const signed = (value: string) => (value.startsWith("-") ? "−" + fr(value.slice(1)) : "+" + fr(value));

const REGIMES: Record<string, string> = {
  BULL_LOW_VOL: "haussier, volatilité basse",
  BULL_HIGH_VOL: "haussier, volatilité élevée",
  BEAR_LOW_VOL: "baissier, volatilité basse",
  BEAR_HIGH_VOL: "baissier, volatilité élevée",
};

function age(fromIso: string, toIso: string): string {
  const seconds = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 1000));
  if (seconds < 120) return `${seconds} s`;
  if (seconds < 7200) return `${Math.round(seconds / 60)} min`;
  return `${Math.round(seconds / 3600)} h`;
}

/**
 * Texte remis au modèle. Chaque bloc citable porte un identifiant entre
 * crochets (S signal, M marché, N niveaux, B bougies, A1… actualités,
 * R résultats, O options) : la réponse doit dire lesquels elle a utilisés.
 */
export function renderBrief(d: Dossier): string {
  const up = d.direction > 0;
  const lines: string[] = [
    `DOSSIER ${d.symbol}`,
    `Signal de ${up ? "HAUSSE" : "BAISSE"} retenu par le Radar le ${nyDay(Date.parse(d.cutoff))} à ${clock(d.cutoff)}, heure de New York.`,
    `Question : suivrais-tu ce signal pendant 1 h, à partir de l'ouverture de la bougie de ${hm(d.entryAt)} ?`,
    "",
    `[S] Signal : ${d.signal.figures.join(" + ")}, bougies de ${d.signal.minutes} min, score ${d.signal.score} sur 100, ` +
      `volume ${fr(d.signal.volume)} fois celui du même créneau, pression ${fr(d.signal.pressure)} (de −1 à +1), ` +
      `cours ${fr(d.signal.price)}, VWAP ${fr(d.signal.vwap)}.`,
  ];

  const market = [`régime ${d.market.regime ? (REGIMES[d.market.regime] ?? "inconnu") : "inconnu"}`];
  market.push(
    d.market.relative30mPct === null
      ? "force relative face au SPY : non mesurée"
      : `force relative sur 30 min face au SPY : ${signed(d.market.relative30mPct)} point`
  );
  market.push(
    d.market.agreeingMinutes.length
      ? `horizons dans le même sens : ${d.market.agreeingMinutes.join(", ")} min`
      : "aucun autre horizon dans le même sens"
  );
  lines.push(`[M] Marché : ${market.join(" ; ")}.`);

  const l = d.levels;
  const levels = [`plus haut de séance ${fr(l.sessionHigh)}`, `plus bas de séance ${fr(l.sessionLow)}`];
  levels.push(
    l.openingHigh && l.openingLow
      ? `fourchette des 30 premières minutes ${fr(l.openingLow)} à ${fr(l.openingHigh)}`
      : "fourchette d'ouverture incomplète"
  );
  levels.push(
    l.previousClose && l.previousHigh && l.previousLow
      ? `séance précédente : clôture ${fr(l.previousClose)}, haut ${fr(l.previousHigh)}, bas ${fr(l.previousLow)}`
      : "séance précédente absente de la mémoire"
  );
  levels.push(`niveau qui invalide le signal ${fr(l.invalidation)}`);
  if (l.changePct) levels.push(`variation depuis la clôture précédente ${signed(l.changePct)} %`);
  lines.push(`[N] Niveaux : ${levels.join(" ; ")}.`);

  lines.push("[B] Bougies de 5 min terminées (heure de New York, ouverture, haut, bas, clôture, volume) :");
  for (const b of d.bars) lines.push(`${hm(b.t)} ${fr(b.o)} ${fr(b.h)} ${fr(b.l)} ${fr(b.c)} ${b.v}`);
  lines.push("");

  // « Lue » seulement si elle a répondu : un essai sans réponse n'est pas une lecture
  const read = !d.news.readAt
    ? "source jamais lue"
    : d.news.readOk
      ? `${d.news.source === "LUE" ? "source lue" : "dernière lecture"} il y a ${age(d.news.readAt, d.cutoff)}`
      : `dernier essai sans réponse il y a ${age(d.news.readAt, d.cutoff)}`;
  if (d.news.items.length) {
    lines.push(
      d.news.source === "LUE"
        ? `Actualités connues à la détection (${read}) :`
        : `Actualités : source indisponible à la détection (${read}), liste peut-être incomplète. Déjà connues :`
    );
    for (const n of d.news.items) {
      lines.push(`[${n.id}] publiée il y a ${age(n.publishedAt, d.cutoff)} · ${n.source} · « ${n.title} »`);
    }
  } else {
    lines.push(
      d.news.source === "LUE"
        ? `Actualités : aucun article connu sur les 72 dernières heures (${read}).`
        : `Actualités : source indisponible à la détection (${read}) — on ne sait pas s'il y a des articles.`
    );
  }

  if (d.earnings.state === "DATE") lines.push(`[R] Résultats : prochaine publication le ${d.earnings.date}.`);
  else if (d.earnings.state === "AUCUNE") lines.push("[R] Résultats : aucune publication annoncée sur 45 jours.");
  else lines.push("Résultats : date inconnue.");

  const o = d.options;
  if (o) {
    const parts = [
      o.atmIv && `volatilité implicite à la monnaie ${fr(fixed(Number(o.atmIv) * 100, 1))} %`,
      o.putCallOi && `rapport put/call des positions ouvertes ${fr(fixed(Number(o.putCallOi)))}`,
      o.putCallVol && `rapport put/call du volume ${fr(fixed(Number(o.putCallVol)))}`,
      o.callWall && `mur de calls ${fr(fixed(Number(o.callWall)))}`,
      o.putWall && `mur de puts ${fr(fixed(Number(o.putWall)))}`,
      o.maxPain && `point de douleur ${fr(fixed(Number(o.maxPain)))}`,
    ].filter(Boolean);
    lines.push(
      parts.length
        ? `[O] Options, photo de la séance du ${o.dataDate} : ${parts.join(", ")}.`
        : "Options : photo sans mesure exploitable."
    );
  } else {
    lines.push("Options : aucune photo disponible.");
  }
  return lines.join("\n");
}

/** Identifiants que la réponse a le droit de citer. */
export function citableIds(d: Dossier): string[] {
  const ids = ["S", "M", "N", "B", ...d.news.items.map((n) => n.id)];
  if (d.earnings.state !== "INCONNUE") ids.push("R");
  if (d.options) ids.push("O");
  return ids;
}

/**
 * Ce que la réponse a le droit de reprendre tel quel : les valeurs chiffrées
 * des blocs du dossier (signal, marché, niveaux, bougies, options, nombres des
 * titres de presse), les échelles écrites dans le texte (100, 30 min, 72 h,
 * 45 jours, 1 h = 60 min, le nombre de bougies montrées), et les heures et
 * dates du dossier, reconnues comme des jetons entiers (« 10:05 »,
 * « 2027-01-27 ») pour ne pas être lues comme des nombres.
 */
export function knownNumbers(d: Dossier): { values: number[]; percents: number[]; tokens: string[] } {
  const num = (value: string) => Number(value.replace(",", "."));
  const of = (value: string | null | undefined) => (value == null ? [] : [Math.abs(Number(value))]);
  const inText = (text: string) => (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map(num);
  const o = d.options;
  // La volatilité implicite est montrée en pourcentage à une décimale
  const percents = [...of(d.levels.changePct), ...(o?.atmIv ? [Number((Number(o.atmIv) * 100).toFixed(1))] : [])];
  const titles = d.news.items.map((n) => n.title);
  const values = [
    ...Array.from({ length: Math.max(d.bars.length, 3) }, (_, i) => i + 1),
    100,
    30,
    45,
    60,
    72,
    d.signal.minutes,
    d.signal.score,
    ...d.signal.figures.flatMap(inText),
    ...of(d.signal.volume),
    ...of(d.signal.pressure),
    ...of(d.signal.price),
    ...of(d.signal.vwap),
    ...of(d.market.relative30mPct),
    ...d.market.agreeingMinutes,
    ...Object.values(d.levels).flatMap(of),
    ...d.bars.flatMap((b) => [b.o, b.h, b.l, b.c].flatMap(of)),
    ...titles.flatMap(inText),
    ...of(o?.putCallOi),
    ...of(o?.putCallVol),
    ...of(o?.callWall),
    ...of(o?.putWall),
    ...of(o?.maxPain),
    ...percents,
  ];
  const tokens = [
    hm(d.cutoff),
    clock(d.cutoff),
    hm(d.entryAt),
    ...d.bars.map((b) => hm(b.t)),
    d.cutoff.slice(0, 10),
    ...(d.earnings.date ? [d.earnings.date] : []),
    ...(o ? [o.dataDate] : []),
  ];
  return {
    values: values.filter(Number.isFinite),
    percents: [...percents, ...titles.flatMap((t) => (t.match(/\d+(?:[.,]\d+)?(?=\s?%)/g) ?? []).map(num))].filter(Number.isFinite),
    tokens: [...new Set(tokens)].sort((a, b) => b.length - a.length),
  };
}
