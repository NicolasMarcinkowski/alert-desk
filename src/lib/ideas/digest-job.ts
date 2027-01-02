import { prisma } from "@/lib/db/client";
import { dispatchToUser } from "@/lib/notify/dispatch";
import { digestDay, digestText } from "./digest";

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
  const text = digestText(day,rows);
  if (!text) return;
  for (const {id} of users) {
    try {
      const claimed = await prisma.user.updateMany({where:{id,...eligible}, data:{ideaDigestDay:day}});
      if (!claimed.count) continue;
      const result = await dispatch(id,{telegram:true,discord:true},text,"ideas");
      if (!result.telegram?.ok && !result.discord?.ok) console.error("[ideas] bilan IA non confirmé");
    } catch { console.error("[ideas] échec du bilan IA"); }
  }
}
