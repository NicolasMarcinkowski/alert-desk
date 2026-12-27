/**
 * Salons Discord d'un utilisateur et destination de chaque catégorie (serveur).
 * Toutes les fonctions prennent l'identifiant de l'utilisateur de la session
 * et ne lisent ni n'écrivent que SES lignes. Les règles sont dans routing.ts, pur.
 *
 * Aucune URL de webhook ne sort d'ici : l'écran ne reçoit que des noms, des
 * dates d'essai et un résultat filtré.
 */

import { Prisma } from "@/generated/prisma";
import { open, seal } from "@/lib/crypto";
import { prisma } from "@/lib/db/client";
import { sendDiscord } from "./discord";
import {
  CATEGORIES,
  MAX_DESTINATIONS,
  routeChange,
  testOutcome,
  validLabel,
  validWebhook,
  type Category,
  type Route,
  type RouteMode,
} from "./routing";

export interface SalonView {
  /** "default" pour le salon par défaut, sinon l'identifiant du salon dédié */
  id: string;
  label: string;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  /** Catégories dirigées vers ce salon dédié */
  usedBy: Category[];
}

export interface DiscordSettings {
  /** Salon par défaut (le webhook d'avant), s'il est configuré */
  defaultSalon: SalonView | null;
  salons: SalonView[];
  routes: Record<Category, Route>;
}

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const webhookOf = (sealed: string): string | null => {
  try {
    return (JSON.parse(open(sealed)) as { webhookUrl?: string }).webhookUrl ?? null;
  } catch {
    return null;
  }
};

export async function getDiscordSettings(userId: string): Promise<DiscordSettings> {
  const [channel, salons, routes] = await Promise.all([
    prisma.notificationChannel.findUnique({ where: { userId_type: { userId, type: "DISCORD" } } }),
    prisma.notificationDestination.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    prisma.notificationRoute.findMany({ where: { userId } }),
  ]);
  const routeOf = (category: Category): Route => {
    const row = routes.find((r) => r.category === category);
    return row ? { mode: row.mode as RouteMode, destinationId: row.destinationId } : { mode: "DEFAULT", destinationId: null };
  };
  return {
    defaultSalon: channel && {
      id: "default",
      label: "Salon par défaut",
      lastTestAt: channel.lastTestAt?.toISOString() ?? null,
      lastTestOk: channel.lastTestOk,
      usedBy: [],
    },
    salons: salons.map((s) => ({
      id: s.id,
      label: s.label,
      lastTestAt: s.lastTestAt?.toISOString() ?? null,
      lastTestOk: s.lastTestOk,
      usedBy: CATEGORIES.map((c) => c.key).filter((key) => routes.some((r) => r.category === key && r.destinationId === s.id)),
    })),
    routes: Object.fromEntries(CATEGORIES.map((c) => [c.key, routeOf(c.key)])) as Record<Category, Route>,
  };
}

/** Ajoute un salon dédié. Le même webhook ne s'enregistre pas deux fois : un message n'arrive jamais en double par deux noms. */
export async function createDestination(
  userId: string,
  input: { label?: unknown; webhookUrl?: unknown }
): Promise<Result<{ id: string }>> {
  const label = validLabel(input.label);
  if (!label) return { ok: false, error: "nom du salon : 1 à 40 caractères, sans adresse" };
  const webhookUrl = validWebhook(input.webhookUrl);
  if (!webhookUrl) return { ok: false, error: "URL de webhook Discord invalide" };
  const [channel, salons] = await Promise.all([
    prisma.notificationChannel.findUnique({ where: { userId_type: { userId, type: "DISCORD" } } }),
    prisma.notificationDestination.findMany({ where: { userId } }),
  ]);
  if (salons.length >= MAX_DESTINATIONS) return { ok: false, error: `${MAX_DESTINATIONS} salons au plus` };
  if (salons.some((s) => s.label.toLowerCase() === label.toLowerCase())) {
    return { ok: false, error: "un salon porte déjà ce nom" };
  }
  const known = [channel, ...salons].flatMap((row) => (row ? [webhookOf(row.configEncrypted)] : []));
  if (known.includes(webhookUrl)) return { ok: false, error: "ce webhook est déjà enregistré" };
  try {
    const row = await prisma.notificationDestination.create({
      data: { userId, label, configEncrypted: seal(JSON.stringify({ webhookUrl })) },
      select: { id: true },
    });
    return { ok: true, id: row.id };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { ok: false, error: "un salon porte déjà ce nom" };
    }
    throw e;
  }
}

/** Supprime un salon dédié de l'utilisateur. Refusé tant qu'une catégorie y est dirigée : aucun message ne change de salon en silence. */
export async function deleteDestination(userId: string, id: string): Promise<Result> {
  const salon = await prisma.notificationDestination.findFirst({
    where: { id, userId },
    select: { routes: { select: { category: true } } },
  });
  if (!salon) return { ok: false, error: "salon inconnu" };
  if (salon.routes.length > 0) {
    const names = salon.routes.map((r) => CATEGORIES.find((c) => c.key === r.category)?.label ?? r.category);
    return { ok: false, error: `salon encore utilisé par : ${names.join(", ")}. Change d'abord leur destination.` };
  }
  await prisma.notificationDestination.deleteMany({ where: { id, userId } });
  return { ok: true };
}

/** Fixe la destination d'une catégorie. Le salon dédié doit appartenir à l'utilisateur. */
export async function setRoute(
  userId: string,
  input: { category?: unknown; mode?: unknown; destinationId?: unknown; acknowledged?: unknown }
): Promise<Result> {
  const owned = await prisma.notificationDestination.findMany({ where: { userId }, select: { id: true } });
  const change = routeChange(input, new Set(owned.map((s) => s.id)));
  if (!change.ok) return change;
  const key = { userId_category: { userId, category: change.category } };
  if (change.mode === "DEFAULT") {
    await prisma.notificationRoute.deleteMany({ where: { userId, category: change.category } });
    return { ok: true };
  }
  const data = {
    mode: change.mode,
    destinationId: change.destinationId,
    acknowledgedAt: change.mode === "DEDICATED" && input.acknowledged === true ? new Date() : null,
  };
  await prisma.notificationRoute.upsert({
    where: key,
    create: { userId, category: change.category, ...data },
    update: data,
  });
  return { ok: true };
}

const TEST_TEXT = "ALERT DESK — essai de ce salon. Si ce message est là, la destination fonctionne.";

/** Essai d'UN salon de l'utilisateur, à sa demande. Rend un résultat filtré et l'heure de l'essai. */
export async function testDestination(
  userId: string,
  which: unknown
): Promise<Result<{ accepted: boolean; text: string; at: string }>> {
  if (typeof which !== "string") return { ok: false, error: "salon inconnu" };
  const row =
    which === "default"
      ? await prisma.notificationChannel.findUnique({ where: { userId_type: { userId, type: "DISCORD" } } })
      : await prisma.notificationDestination.findFirst({ where: { id: which, userId } });
  if (!row) return { ok: false, error: "salon inconnu" };
  const url = webhookOf(row.configEncrypted);
  const outcome = url ? testOutcome(await sendDiscord(url, TEST_TEXT)) : { ok: false, text: "Configuration illisible : enregistre de nouveau le webhook" };
  const at = new Date();
  const data = { lastTestAt: at, lastTestOk: outcome.ok };
  if (which === "default") await prisma.notificationChannel.updateMany({ where: { userId, type: "DISCORD" }, data });
  else await prisma.notificationDestination.updateMany({ where: { id: which, userId }, data });
  return { ok: true, accepted: outcome.ok, text: outcome.text, at: at.toISOString() };
}
