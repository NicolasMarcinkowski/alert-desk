import { Candles } from "./candles";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { maxCalls, monthKey } from "@/lib/radar/analysis";
import {
  currentStrategy,
  strategyVersion,
  symbols,
  type Snapshot,
  type EventData,
  type Stats,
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
const percent = (n: number) => (n > 0 ? "+" : "") + n.toFixed(2) + " %";
// Vert/rouge réservés aux résultats (P&L simulé) ; la direction d'une figure
// est un statut → accent (hausse) / ambre (baisse), cf. invariant DA.
const tone = (n: number) =>
  n > 0 ? "text-gain" : n < 0 ? "text-loss" : "text-ink-soft";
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
  const [storedScans, events, prefs, budget, channels] = await Promise.all([
    prisma.radarScan.findMany({ where: { symbol: { in: [...symbols] } } }),
    prisma.radarSignal.findMany({ orderBy: { detected: "desc" }, take: 40 }),
    prisma.radarSubscription.findUnique({ where: { userId } }),
    prisma.radarBudget.findUnique({ where: { month: monthKey() } }),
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
  const stats: Stats = {};
  for (const row of rows)
    for (const [name, value] of Object.entries(row.stats)) {
      const item = (stats[name] ??= { n: 0, wins: 0, sum: 0 });
      item.n += value.n;
      item.wins += value.wins;
      item.sum += value.sum;
    }
  const ranking = Object.entries(stats).sort(
    ([, a], [, b]) =>
      Number(b.n >= 30) - Number(a.n >= 30) || b.sum / b.n - a.sum / a.n,
  );
  const articles = rows
    .flatMap((r) => r.news.map((a) => ({ ...a, symbol: r.symbol })))
    .filter((a) => now - a.time < 86400000)
    .sort((a, b) => b.time - a.time);
  const recent = rows.filter(
    (r) => now - r.last.end < minutes * 60000 + 300000,
  );
  const missing = symbols.filter((s) => !rows.some((r) => r.symbol === s));
  const usage = budget?.calls ?? 0;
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
            <span>Actions et ETF américains · Horaires de Paris · Yahoo 5 min · Radar {strategyVersion}</span>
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
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          [
            "Titres analysés",
            rows.length + " / " + symbols.length,
            scans.length
              ? "Dernier relevé le " +
                stamp.format(Math.max(...scans.map((s) => s.updated.getTime())))
              : "En attente du premier relevé",
          ],
          [
            "Figures à surveiller",
            String(rows.filter((r) => r.last.score >= 80).length),
            recent.length
              ? "Dernière bougie de chaque titre"
              : "Données historiques uniquement",
          ],
          [
            "Analyse IA",
            process.env.RADAR_OPENAI_KEY
              ? usage + " / " + maxCalls
              : "Désactivée",
            process.env.RADAR_OPENAI_KEY
              ? "Appels réservés ce mois · budget 10 $"
              : "Détection technique disponible sans IA",
          ],
        ].map(([label, value, detail]) => (
          <div
            key={label}
            className="rounded-xl border border-edge bg-linear-to-br from-surface-2 to-surface p-4"
          >
            <p className="text-xs font-medium text-ink-soft">{label}</p>
            <p className="my-1 text-xl font-semibold tabular-nums">{value}</p>
            <p className="text-xs text-ink-soft">{detail}</p>
          </div>
        ))}
      </div>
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
      <div className="grid gap-4 xl:grid-cols-2">
        <Card
          title="Actualités sur 24 h"
          subtitle="Finnhub · Une nouvelle proche du signal ne prouve pas sa cause."
        >
          {!articles.length && (
            <p className="text-sm text-ink-soft">
              {rows.some((r) => r.newsOk)
                ? "Aucune actualité récente."
                : "Flux indisponible ou clé Finnhub absente."}
            </p>
          )}
          {articles
            .filter((a, i) => articles.findIndex((x) => x.url === a.url) === i)
            .slice(0, 6)
            .map((a) => (
              <a
                className="mb-4 block text-sm hover:text-accent"
                key={a.url}
                href={a.url}
                target="_blank"
                rel="noreferrer"
              >
                <p className="mb-1 text-xs text-ink-soft">
                  <strong className="text-accent">{a.symbol}</strong> ·{" "}
                  {stamp.format(a.time)} · {a.source}
                </p>
                {a.headline} ↗
              </a>
            ))}
        </Card>
        <Card
          title="Comparatif des figures"
          subtitle="Simulation sur un mois · Score ≥ 80 · Horizon 1 heure"
        >
          {ranking.length > 0 ? (
            <table className="w-full text-right text-xs">
              <thead className="text-ink-soft">
                <tr>
                  <th className="text-left">Figure</th>
                  <th>Cas</th>
                  <th>Positifs</th>
                  <th>Moyenne</th>
                </tr>
              </thead>
              <tbody>
                {ranking.map(([name, r]) => (
                  <tr key={name} className="border-t border-edge">
                    <td className="py-3 text-left">{name}</td>
                    <td>{r.n}</td>
                    <td>{Math.round((100 * r.wins) / r.n)} %</td>
                    <td className={tone(r.sum)}>{percent(r.sum / r.n)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-sm text-ink-soft">
              {minutes === 390
                ? "Sélectionne une durée intrajournalière pour comparer les résultats à une heure."
                : "Aucun cas mesurable sur cette période."}
            </p>
          )}
          <p className="mt-4 text-xs leading-5 text-ink-soft">
            Entrée à l’ouverture suivante, sortie après 12 bougies de 5 min dans
            la même séance. Les groupes de moins de 30 cas sont placés en fin de
            tableau. Coût simulé de 0,10 % aller-retour. Les observations
            peuvent se chevaucher. Échantillon exploratoire, sans filtre
            d’actualité ni validation hors échantillon.
          </p>
        </Card>
      </div>
      <Card
        title="Signaux observés"
        subtitle="Après activation du radar · Toutes durées intrajournalières · 40 derniers signaux"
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
                {b.patterns.join(" + ")} · {b.score}/100 · {b.strategyVersion ?? "Non versionné"}
              </p>
              <p className="text-xs text-ink-soft">
                Simulation à 1 h depuis la première bougie après détection ·{" "}
                {row.result === null
                  ? "En attente ou données insuffisantes"
                  : percent(Number(row.result))}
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
        subtitle="Signaux de simulation uniquement. Aucun ordre transmis."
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
