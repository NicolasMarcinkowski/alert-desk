import { Candles } from "./candles";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import {
  currentStrategy,
  symbols,
  type Snapshot,
  type EventData,
} from "@/lib/radar/patterns";
import { Card } from "@/components/ui/Card";
import { FreshnessBadge, type Freshness } from "@/components/ui/FreshnessBadge";
import { Refresh } from "./refresh";

export const dynamic = "force-dynamic";
const frames = [
  [5, "5 min"],
  [15, "15 min"],
  [60, "1 h"],
  [390, "1 jour"],
] as const;
const stamp = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});
// La direction d'une figure est un statut → accent (hausse) / ambre (baisse),
// cf. invariant DA. Les résultats mesurés se lisent dans le Laboratoire.
const directionTone = (d: number) => (d > 0 ? "text-accent" : "text-warn");
// Yahoo 5 min = potentiellement différé ; relevé de plus de 10 min = figé.
const SCAN_FRESH_MS = 10 * 60000;

async function subscribe(form: FormData) {
  "use server";
  const userId = (await auth())?.user.id;
  if (!userId) throw Error("Session expirée");
  const flags = {
    telegram: form.has("telegram"),
    discord: form.has("discord"),
  };
  await prisma.radarSubscription.upsert({
    where: { userId },
    create: { userId, ...flags },
    update: flags,
  });
  revalidatePath("/radar");
}

export default async function Radar({
  searchParams,
}: {
  searchParams: Promise<{ m?: string }>;
}) {
  const params = await searchParams;
  const minutes = frames.find(([n]) => String(n) === params.m)?.[0] ?? 15;
  const userId = (await auth())!.user.id;
  const [storedScans, events, prefs, channels] = await Promise.all([
    prisma.radarScan.findMany({ where: { symbol: { in: [...symbols] } } }),
    prisma.radarSignal.findMany({ orderBy: { detected: "desc" }, take: 40 }),
    prisma.radarSubscription.findUnique({ where: { userId } }),
    prisma.notificationChannel.findMany({
      where: { userId, enabled: true },
      select: { type: true },
    }),
  ]);
  const now = new Date().getTime();
  const scans = storedScans.filter((scan) => currentStrategy(scan.payload));
  const rows = scans
    .flatMap((scan) => {
      const data = scan.payload as Snapshot;
      const frame = data.frames.find((f) => f.minutes === minutes);
      return frame?.last
        ? [
            {
              symbol: scan.symbol,
              news: data.news.filter((a) => now - a.time < 86400000),
              newsOk: data.newsOk,
              ...frame,
              last: frame.last,
            },
          ]
        : [];
    })
    .sort(
      (a, b) => b.last.score - a.last.score || a.symbol.localeCompare(b.symbol),
    );
  const missing = symbols.filter((s) => !rows.some((r) => r.symbol === s));
  const lastScan = scans.length
    ? Math.max(...scans.map((s) => s.updated.getTime()))
    : 0;
  const freshness: Freshness | null = !lastScan
    ? null
    : now - lastScan < SCAN_FRESH_MS
      ? "delayed"
      : "stale";

  return (
    <div className="space-y-5">
      <Refresh />
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Radar de marché</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-soft">
            <span>
              Actions et ETF américains · Horaires de Paris · Yahoo 5 min ·{" "}
              {lastScan
                ? "Dernier relevé le " + stamp.format(lastScan)
                : "En attente du premier relevé"}
            </span>
            {freshness && <FreshnessBadge kind={freshness} />}
          </p>
        </div>
        <nav
          className="flex rounded-xl border border-edge bg-surface p-1"
          aria-label="Durée des bougies"
        >
          {frames.map(([m, label]) => (
            <Link
              key={m}
              href={`/radar?m=${m}`}
              aria-current={m === minutes ? "page" : undefined}
              className="rounded-lg px-3 py-2 text-sm text-ink-soft hover:text-ink aria-[current=page]:bg-accent/15 aria-[current=page]:text-accent"
            >
              {label}
            </Link>
          ))}
        </nav>
      </header>
      {missing.length > 0 && (
        <p role="status" className="text-xs text-warn">
          Historique en attente ou indisponible · {missing.join(", ")}
        </p>
      )}
      <Card
        title="Figures et volumes"
        subtitle="Score technique sur 100 · Ouvre une ligne pour voir les niveaux et les actualités."
      >
        <div className="divide-y divide-edge">
          {rows.map(({ symbol, last: b, news, newsOk, candles }) => (
            <details key={symbol} className="group">
              <summary className="grid cursor-pointer grid-cols-[1fr_auto] items-center gap-2 rounded-lg py-3 hover:bg-surface-2 sm:grid-cols-[100px_1fr_100px_110px_80px]">
                <div>
                  <strong>{symbol}</strong>
                  <p className="font-mono text-xs text-ink-soft">
                    {b.price.toFixed(2)} $
                  </p>
                </div>
                <div className="text-sm">
                  <span
                    className={
                      b.patterns.length
                        ? directionTone(b.direction)
                        : "text-ink-soft"
                    }
                  >
                    {b.patterns.length
                      ? (b.direction > 0 ? "↑ " : "↓ ") + b.patterns.join(" · ")
                      : "Aucune figure"}
                  </span>
                  <p className="text-xs text-ink-soft">{stamp.format(b.end)}</p>
                </div>
                <span className="font-mono text-xs">
                  Vol. {b.volume ? "×" + b.volume.toFixed(2) : "—"}
                </span>
                <div className="hidden sm:block">
                  <div className="h-1.5 overflow-hidden rounded bg-edge">
                    <div
                      className="h-full rounded bg-accent"
                      style={{ width: b.score + "%" }}
                    />
                  </div>
                </div>
                <span className="text-right font-mono text-sm">
                  {b.score}
                  <span className="text-xs text-ink-soft">/100</span>
                  <span
                    aria-hidden="true"
                    className="ml-1 inline-block text-accent group-open:rotate-180"
                  >
                    ⌄
                  </span>
                </span>
              </summary>
              <div className="space-y-2 rounded-lg bg-bg p-4 text-xs text-ink-soft">
                <p>
                  Clôture dans la fourchette de la bougie ·{" "}
                  {Math.round((b.pressure + 1) * 50)} %{" "}
                  {minutes !== 390 &&
                    " · VWAP estimé " + b.vwap.toFixed(2) + " $"}
                </p>
                <Candles bars={candles} />
                {news.map((a) => (
                  <a
                    key={a.url}
                    href={a.url}
                    target="_blank"
                    rel="noreferrer"
                    className="block text-accent hover:underline"
                  >
                    {stamp.format(a.time)} · {a.headline} ↗
                  </a>
                ))}
                {!news.length && (
                  <p>
                    {newsOk
                      ? "Aucun titre sur 24 h"
                      : "Actualités indisponibles"}
                  </p>
                )}
              </div>
            </details>
          ))}
        </div>
        <details className="mt-3 text-xs leading-5 text-ink-soft">
          <summary className="cursor-pointer text-accent">
            Comment lire le score ?
          </summary>
          Une figure vaut 35 points, plusieurs 45. Un volume relatif de 1,5 ou 2
          fois la moyenne du même créneau des dix séances précédentes ajoute 20
          ou 30 points (minimum cinq observations). Une clôture dans le quart
          extrême dans le sens de la bougie ajoute 15 points, le bon côté du
          VWAP estimé ajoute 10 points. Le score mesure des conditions
          techniques. Il ne donne ni probabilité de réussite ni mesure directe
          des ordres acheteurs. Les bougies horaires commencent à l’ouverture US
          et excluent la dernière demi-heure. La vue quotidienne utilise les
          séances complètes de 6 h 30.
        </details>
      </Card>
      <Card
        title="Signaux observés"
        subtitle="Score ≥ 80 en séance américaine · 40 derniers signaux"
        actions={
          <Link className="text-xs text-accent" href="/labo?source=RADAR">
            Résultats mesurés →
          </Link>
        }
      >
        {!events.length && (
          <p className="text-sm text-ink-soft">
            En attente d’un score ≥ 80 pendant la séance américaine, avant la
            dernière heure.
          </p>
        )}
        {events.map((row) => {
          const b = row.payload as EventData;
          return (
            <article
              key={row.id}
              className="space-y-2 border-b border-edge py-3 text-sm"
            >
              <p>
                <strong>{row.symbol}</strong> · {stamp.format(row.detected)} ·{" "}
                {b.minutes} min · {b.direction > 0 ? "↑" : "↓"}{" "}
                {b.patterns.join(" + ")} · {b.score}/100
              </p>
              {b.news[0] && (
                <a
                  href={b.news[0].url}
                  className="block text-xs text-accent"
                  target="_blank"
                  rel="noreferrer"
                >
                  {b.news[0].headline} ↗
                </a>
              )}
              {row.analysis && (
                <p className="text-sm text-ink-soft">
                  Analyse IA · {row.analysis}
                </p>
              )}
            </article>
          );
        })}
      </Card>
      <Card
        title="Notifications du radar"
        subtitle="Un message par signal. Aucun ordre transmis."
      >
        <form
          action={subscribe}
          className="flex flex-wrap items-center gap-5 text-sm"
        >
          {(["telegram", "discord"] as const).map((name) => (
            <label key={name} className="flex items-center gap-2 capitalize">
              <input
                type="checkbox"
                name={name}
                defaultChecked={prefs?.[name] ?? false}
                disabled={!channels.some((c) => c.type === name.toUpperCase())}
              />
              {name}
            </label>
          ))}
          <button className="cursor-pointer rounded-lg bg-accent px-4 py-2 font-semibold text-bg">
            Enregistrer
          </button>
          <Link href="/reglages?tab=notifs" className="text-accent">
            Configurer les canaux →
          </Link>
        </form>
      </Card>
    </div>
  );
}
