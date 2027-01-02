import { signalCode } from "./reference";
import { canBeSuperseded, reachedOrPassed } from "./milestones";
import type { DiscordNotice } from "@/generated/prisma";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db/client";
import { userChannels } from "./dispatch";
import { editDiscordMessage, postDiscordMessage, type DiscordCard } from "./discord";

export const money = (v:number) => v.toFixed(2).replace(".",",") + " $";
export const change = (a:number,b:number) => (b>a?"+":"") + ((b/a-1)*100).toFixed(1).replace(/\.0$/,"").replace(".",",") + " %";
export const pnlIcon = (value:number) => value > 0 ? "🟢" : value < 0 ? "🔴" : "⚪";
export function identify(ref:string, card:DiscordCard) {
  return {...card,footer:{text:signalCode(ref)+" · "+card.footer.text}};
}

export function displayContract(occ:string) {
  const match = /^([A-Z.]+)(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/.exec(occ);
  if (!match) return occ;
  const [,symbol,year,month,day,side,strike] = match;
  const k = (Number(strike)/1000).toLocaleString("fr-FR",{maximumFractionDigits:3});
  return symbol+" "+k+" "+(side==="C"?"CALL":"PUT")+" · "+day+"/"+month+"/20"+year;
}

export const allowed = () => (process.env.ALLOWED_EMAILS ?? "").split(",").map(s => s.trim()).filter(Boolean);

const hashRoute = (url: string) => createHash("sha256").update(url).digest("hex");
const keyOf = ({userId, ref, stage}: DiscordNotice) => ({userId, ref, stage});
const minute = 60_000;

async function destination(userId: string, ref: string) {
  const discord = (await userChannels(userId, ref.startsWith("radar:") ? "radar" : "ideas")).discord;
  return discord && "target" in discord ? discord.target : null;
}

export async function notice(userId: string, ref: string, stage: string, card: DiscordCard) {
  const key = { userId, ref, stage };
  if (await prisma.discordNotice.findUnique({ where: { userId_ref_stage: key } })) return;
  if (stage !== "CLOSE" && stage !== "OPEN") {
    const prior = await prisma.discordNotice.findMany({where:{userId,ref},select:{stage:true}});
    if (reachedOrPassed(stage, prior.map(p=>p.stage))) return;
  }
  const hook = await destination(userId, ref);
  if (!hook) return;
  const [row] = await prisma.discordNotice.createManyAndReturn({
    data: [{...key, route:hashRoute(hook), card:identify(ref,card), status:"READY"}], skipDuplicates:true,
  });
  if (row) await deliver(row);
}

function subscribed(userId:string, ref:string) {
  const radar = ref.startsWith("radar:");
  return prisma.user.findFirst({
    where:{id:userId, email:{in:allowed(),mode:"insensitive"},
      ...(radar ? {radarSubscription:{is:{discord:true}}} : {aiIdeas:true})},
    select:{id:true},
  });
}

async function deliver(row: DiscordNotice) {
  const key = keyOf(row);
  const { userId, ref, stage } = key;
  const radar = ref.startsWith("radar:");
  const update = (status:string) => prisma.discordNotice.updateMany({
    where:{...key, status:"READY"}, data:{status},
  });
  const ttl = (stage === "CLOSE" ? 1440 : radar ? 5 : 45) * minute;
  if (Date.now() - row.createdAt.getTime() > ttl) return update("EXPIRED");
  const opening = stage === "OPEN" ? null : await prisma.discordNotice.findUnique({
    where:{userId_ref_stage:{userId,ref,stage:"OPEN"}},
  });
  if (opening?.status === "READY" || opening?.status === "PENDING") return;
  // Une carte OPEN qui attend une nouvelle tentative n'est jamais remplacée
  // par un palier créé entre-temps : c'est le palier qui l'attend.
  if (canBeSuperseded(stage)) {
    const later = await prisma.discordNotice.findFirst({where:{userId,ref,
      OR:[{stage:"CLOSE"},{stage:{not:"OPEN"},createdAt:{gt:row.createdAt}}]}});
    if (later) return update("SUPERSEDED");
  }
  const eligible = await subscribed(userId,ref);
  const hook = eligible && await destination(userId,ref);
  if (!hook || hashRoute(hook)!==row.route || (opening && opening.route!==row.route))
    return update("CANCELLED");
  // Une réservation interrompue après ce point peut déjà avoir été reçue.
  const claim = await prisma.discordNotice.updateMany({
    where:{...key,status:"READY",attempts:row.attempts},
    data:{status:"PENDING",attempts:{increment:1},retryAt:new Date(Date.now()+2*minute)},
  });
  if (!claim.count) return;
  const card = row.card as unknown as DiscordCard;
  const linked = opening?.link
    ? {...card,description:card.description+"\n[Voir l’annonce initiale]("+opening.link+")"}
    : card;
  const posted = await postDiscordMessage(hook,"",linked,stage==="OPEN");
  const retry = !posted.ok && row.attempts < 3 &&
    (posted.status===429 || (posted.status===undefined && posted.uncertain===false));
  const saved = await prisma.discordNotice.update({
    where:{userId_ref_stage:key},
    data:{
      messageId:posted.messageId, link:posted.link,
      status:posted.ok?"SENT":retry?"READY":posted.uncertain?"UNKNOWN":"FAILED",
      retryAt:retry ? new Date(Date.now()+Math.max(minute,posted.retryAfterMs ?? 0)) : null,
      editPending:!!opening?.messageId && !retry,
    },
  });
  if (saved.editPending) await editOriginal(saved);
}

async function editOriginal(row: DiscordNotice) {
  const { userId, ref } = row;
  const where = {userId_ref_stage:keyOf(row)};
  const done = () => prisma.discordNotice.update({where,data:{editPending:false}});
  const original = await prisma.discordNotice.findUnique({
    where:{userId_ref_stage:{userId,ref,stage:"OPEN"}},
  });
  if (!original?.messageId || Date.now()-row.createdAt.getTime()>86400000) return done();
  const newer = await prisma.discordNotice.findFirst({
    where:{userId,ref,createdAt:{gt:row.createdAt},stage:{not:"OPEN"}},
  });
  if (newer) return done();
  if (!await subscribed(userId,ref)) return done();
  const hook = await destination(userId,ref);
  if (!hook || hashRoute(hook)!==original.route) return done();
  const first = original.card as unknown as DiscordCard;
  const card = row.card as unknown as DiscordCard;
  const edited = await editDiscordMessage(hook,original.messageId,"",{
    ...first,color:card.color,description:first.description+"\n\n**"+card.title+"**\n"+card.description,
  });
  if (edited.ok || [401,403,404].includes(edited.status ?? 0)) return done();
  await prisma.discordNotice.update({where,data:{
    retryAt:new Date(Date.now()+Math.max(5*minute,edited.retryAfterMs ?? 0)),
  }});
}

export async function drainNotices(ref?:string) {
  const now = new Date();
  // Une interruption entre POST et l'enregistrement de la réponse est ambiguë.
  await prisma.discordNotice.updateMany({
    where:{ref,status:"PENDING",OR:[{retryAt:{lte:now}},{retryAt:null,createdAt:{lt:new Date(+now-2*minute)}}]},
    data:{status:"UNKNOWN",retryAt:null},
  });
  const rows = await prisma.discordNotice.findMany({
    where:{ref,AND:[{OR:[{status:"READY"},{editPending:true}]},{OR:[{retryAt:null},{retryAt:{lte:now}}]}]},
    orderBy:{createdAt:"asc"},take:100,
  });
  for (const row of rows) {
    try {
      if (row.editPending) await editOriginal(row);
      else await deliver(row);
    } catch { console.warn("[discord] reprise différée",row.stage); }
  }
}
