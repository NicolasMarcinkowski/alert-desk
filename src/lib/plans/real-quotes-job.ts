/**
 * Prime réelle des plans suivis — échanges avec la passerelle IBKR, lancés
 * par le moteur. Deux fichiers sur des volumes partagés (voir
 * `infra/ibkr/README.md`) : l'app écrit les contrats des plans ouverts du
 * titulaire, la passerelle écrit leurs cotations. Sans `IBKR_OWNER_EMAIL`,
 * ou sans passerelle installée, rien ne se passe.
 */

import { readFile, rename, writeFile } from "node:fs/promises";
import { prisma } from "@/lib/db/client";
import { parseOptionQuotes, wantedFile, wantedOptions } from "@/lib/marketdata/ibkr-options";
import { trackRealQuote } from "./estimate-tracker";
import { quoteMid, setRealQuotes } from "./real-quotes";

const quotesPath = () => process.env.IBKR_QUOTES_FILE ?? "/quotes/market.json";
const wantedPath = () => process.env.IBKR_WANTED_FILE ?? "/wanted/options.json";
const OWNER_TTL_MS = 600_000;

interface JobState {
  owner: { email: string; id: string | null; at: number } | null;
  /** Dernier contenu écrit pour la passerelle */
  written: string | null;
  /** Symbole OCC → sous-jacent, pour les contrats demandés */
  contracts: Map<string, string>;
  /** Symbole OCC → horodatage de la dernière cotation déjà traitée */
  seen: Map<string, number>;
}
const globalRef = globalThis as unknown as { __alertDeskRealQuotesJob?: JobState };
const state = () =>
  (globalRef.__alertDeskRealQuotesJob ??= {
    owner: null,
    written: null,
    contracts: new Map(),
    seen: new Map(),
  });

/** Utilisateur titulaire de l'abonnement IBKR, `null` si la passerelle n'est pas configurée. */
export async function ibkrOwnerId(): Promise<string | null> {
  const email = process.env.IBKR_OWNER_EMAIL?.trim().toLowerCase();
  if (!email) return null;
  const s = state();
  if (s.owner && s.owner.email === email && Date.now() - s.owner.at < OWNER_TTL_MS) {
    return s.owner.id;
  }
  const user = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { id: true },
  });
  s.owner = { email, id: user?.id ?? null, at: Date.now() };
  return s.owner.id;
}

/** Écrit pour la passerelle les contrats des plans ouverts du titulaire (seulement s'ils ont changé). */
export async function syncWantedOptions(): Promise<void> {
  const ownerId = await ibkrOwnerId();
  if (!ownerId) return;
  const plans = await prisma.tradePlan.findMany({
    where: { userId: ownerId, state: "OPEN" },
    orderBy: { declaredAt: "asc" },
    select: { occSymbol: true, symbol: true, strike: true, expiry: true, putCall: true },
  });
  const options = wantedOptions(
    plans.map((p) => ({
      occSymbol: p.occSymbol,
      symbol: p.symbol,
      expiry: p.expiry.toISOString().slice(0, 10),
      strike: Number(p.strike),
      putCall: p.putCall,
    }))
  );
  const s = state();
  s.contracts = new Map(options.map((o) => [o.key, o.symbol]));
  const text = wantedFile(options);
  if (text === s.written) return;
  const file = wantedPath();
  try {
    // Écriture puis renommage : la passerelle ne lit jamais un fichier à moitié écrit
    await writeFile(`${file}.tmp`, text);
    await rename(`${file}.tmp`, file);
    s.written = text;
  } catch (e) {
    // Dossier absent = passerelle non installée : rien à écrire, pas une erreur
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}

/**
 * Relève les cotations de la passerelle. Rend les sous-jacents dont un
 * contrat suivi vient de recevoir une cotation nouvelle : le moteur réévalue
 * aussitôt leurs sorties sur prime.
 */
export async function pollRealQuotes(now = Date.now()): Promise<string[]> {
  const ownerId = await ibkrOwnerId();
  if (!ownerId) {
    setRealQuotes(null, new Map());
    return [];
  }
  const s = state();
  let text: string;
  try {
    text = await readFile(quotesPath(), "utf8");
  } catch {
    // Passerelle absente ou en cours de démarrage
    setRealQuotes(ownerId, new Map());
    return [];
  }
  const quotes = new Map(
    [...parseOptionQuotes(text, now)].filter(([key]) => s.contracts.has(key))
  );
  setRealQuotes(ownerId, quotes);

  const moved = new Set<string>();
  for (const [key, quote] of quotes) {
    if (s.seen.get(key) === quote.ts) continue;
    s.seen.set(key, quote.ts);
    moved.add(s.contracts.get(key)!);
    const mid = quoteMid(quote);
    if (mid !== null) trackRealQuote(ownerId, key, mid, quote.ts);
  }
  for (const key of s.seen.keys()) if (!s.contracts.has(key)) s.seen.delete(key);
  return [...moved];
}

/** Diagnostic admin agrégé. Aucun contrat, cours ou identifiant du titulaire. */
export async function gatewayHealth(now = Date.now()) {
  const s = state();
  const configured = !!process.env.IBKR_OWNER_EMAIL?.trim();
  const ownerFound = configured && !!s.owner?.id;
  const requested = s.contracts.size;
  const text = await readFile(quotesPath(), "utf8").catch(() => null);
  const quotes = parseOptionQuotes(text ?? "", now);
  const fresh = [...quotes.keys()].filter(key => s.contracts.has(key)).length;
  return { configured, ownerFound, requested, snapshotReadable: text !== null, fresh };
}
