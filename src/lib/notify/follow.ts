import { createHash } from "node:crypto";
import { prisma } from "@/lib/db/client";
import { userChannels } from "./dispatch";
import { editDiscordMessage, postDiscordMessage, type DiscordCard } from "./discord";

export const money = (v:number) => v.toFixed(2).replace(".",",") + " $";
export const change = (a:number,b:number) => (b>a?"+":"") + ((b/a-1)*100).toFixed(1).replace(".",",") + " %";

export function displayContract(occ:string) {
  const match = /^([A-Z.]+)(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/.exec(occ);
  if (!match) return occ;
  const [,symbol,year,month,day,side,strike] = match;
  const k = (Number(strike)/1000).toLocaleString("fr-FR",{maximumFractionDigits:3});
  return symbol+" "+k+" "+(side==="C"?"CALL":"PUT")+" · "+day+"/"+month+"/20"+year;
}

export async function notice(userId:string, ref:string, stage:string, card:DiscordCard) {
  const key = {userId,ref,stage};
  const existing = await prisma.discordNotice.findUnique({where:{userId_ref_stage:key}});
  if (existing) return;
  const opening = stage === "OPEN" ? null : await prisma.discordNotice.findUnique({
    where:{userId_ref_stage:{userId,ref,stage:"OPEN"}},
  });
  const channel = (await userChannels(userId,ref.startsWith("radar:")?"radar":"ideas")).discord;
  if (!channel || !("target" in channel)) return;
  const hook = channel.target;
  const route = createHash("sha256").update(hook).digest("hex");
  if (opening && opening.route !== route) return;
  const created = await prisma.discordNotice.createMany({
    data:[{...key,route,card:{...card}}],skipDuplicates:true,
  });
  if (!created.count) return;
  const linked = opening?.link ? {...card,description:card.description+"\n[Voir l’annonce initiale]("+opening.link+")"} : card;
  let posted = await postDiscordMessage(hook,"",linked,stage==="OPEN");
  // Seul un refus explicite pour quota justifie de réémettre.
  if (posted.status===429 && (posted.retryAfterMs ?? 1000)<=10000) {
    await new Promise(resolve=>setTimeout(resolve,posted.retryAfterMs ?? 1000));
    posted = await postDiscordMessage(hook,"",linked,stage==="OPEN");
  }
  await prisma.discordNotice.update({where:{userId_ref_stage:key},data:{
    messageId:posted.messageId,link:posted.link,status:posted.ok?"SENT":posted.uncertain?"UNKNOWN":"FAILED",
  }});
  if (!posted.ok) console.warn("[discord] suivi non confirmé",posted.status);
  if (opening?.messageId) {
    const original = opening.card as unknown as DiscordCard;
    const updated = {...original,color:card.color,
      description:original.description+"\n\n**"+card.title+"**\n"+card.description};
    const edited = await editDiscordMessage(hook,opening.messageId,"",updated);
    if (!edited.ok) console.warn("[discord] carte initiale non actualisée",edited.status);
  }
}
