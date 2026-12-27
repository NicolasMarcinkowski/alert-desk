/**
 * Brief du matin — envoi, lancé par le moteur à chaque rafraîchissement.
 * Une fois par jour de bourse et par utilisateur, entre 8 h 45 et l'ouverture
 * de New York, à ceux qui l'ont activé et ont un canal de notification. Rien
 * n'est envoyé s'il n'y a rien à dire.
 */

import { prisma } from "@/lib/db/client";
import {
  nyDay,
  nyMinute,
  nyWeekday,
  SESSION_OPEN_MINUTE,
} from "@/lib/marketdata/ny-time";
import { dispatchToUser } from "@/lib/notify/dispatch";
import { briefMessage, buildBrief } from "./brief";
import { briefInput } from "./context";

/** 8 h 45 à New York : 45 minutes avant l'ouverture. */
export const BRIEF_MINUTE = 525;

export async function sendMorningBriefs(now = Date.now()): Promise<void> {
  if (!nyWeekday(now)) return;
  const minute = nyMinute(now);
  if (minute < BRIEF_MINUTE || minute >= SESSION_OPEN_MINUTE) return;

  const today = nyDay(now);
  const notSentToday = [{ briefSentDay: null }, { briefSentDay: { not: today } }];
  const users = await prisma.user.findMany({
    where: {
      morningBrief: true,
      OR: notSentToday,
      notificationChannels: { some: { enabled: true } },
    },
    select: { id: true },
  });

  for (const { id } of users) {
    try {
      const lines = buildBrief((await briefInput(id, now)).input);
      // Réservation atomique du jour : un seul envoi, même si deux passes se chevauchent
      const claimed = await prisma.user.updateMany({
        where: { id, OR: notSentToday },
        data: { briefSentDay: today },
      });
      if (claimed.count === 0 || lines.length === 0) continue;
      void dispatchToUser(id, { telegram: true, discord: true }, briefMessage(lines), "brief").catch(
        (e) => console.error(`[brief] envoi ${id}:`, e)
      );
    } catch (e) {
      console.error(`[brief] ${id}:`, e);
    }
  }
}
