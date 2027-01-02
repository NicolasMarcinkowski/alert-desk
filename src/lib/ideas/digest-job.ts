import { prisma } from "@/lib/db/client";
import { dispatchToUser } from "@/lib/notify/dispatch";
import { DIGEST_LIMITS, digestDay, digestText } from "./digest";

export async function sendIdeaDigests(now = Date.now(), dispatch = dispatchToUser) {
  const day = digestDay(now);
  if (!day) return;
  const eligible = {
    ideaDigest: true,
    // Discord (salon de la catégorie « idées IA ») ou Telegram : ce que l'utilisateur a configuré
    notificationChannels: { some: { enabled: true } },
    OR: [{ideaDigestDay: null}, {ideaDigestDay: {lt: day}}],
  };
  const users = await prisma.user.findMany({where: eligible, select: {id:true}});
  if (!users.length) return;
  const since = {gte: new Date(day)};
  const rows = await prisma.ideaTracking.findMany({
    where: {origin:"LIVE", OR:[{state:"OPEN"},{optionState:"OPEN"},{entryAt:since},
      {exitAt:since},{buyAt:since},{sellAt:since}]},
    include:{idea:{select:{provider:true,symbol:true,direction:true,run:{select:{promptVersion:true}}}}},
    orderBy:{idea:{createdAt:"asc"}},
  });
  // Un texte par canal : Discord refuse un message de plus de 2 000 caractères
  const telegram = digestText(day,rows,DIGEST_LIMITS.telegram);
  const discord = digestText(day,rows,DIGEST_LIMITS.discord);
  if (!telegram || !discord) return;
  for (const {id} of users) {
    try {
      const claimed = await prisma.user.updateMany({where:{id,...eligible}, data:{ideaDigestDay:day}});
      if (!claimed.count) continue;
      const [byTelegram, byDiscord] = await Promise.all([
        dispatch(id,{telegram:true,discord:false},telegram,"ideas"),
        dispatch(id,{telegram:false,discord:true},discord,"ideas"),
      ]);
      if (!byTelegram.telegram?.ok && !byDiscord.discord?.ok) console.error("[ideas] bilan IA non confirmé");
    } catch { console.error("[ideas] échec du bilan IA"); }
  }
}
