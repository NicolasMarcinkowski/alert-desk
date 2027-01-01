import { prisma } from "@/lib/db/client";
import { watchRadar } from "@/lib/radar/watch-job";
import { allowed, drainNotices, money, notice, displayContract, change } from "./follow";

const reasons:Record<string,string> = {
  AI:"Décision IA", STOP:"Stop", STOPPED:"Stop", TARGET:"Objectif", DATE:"Date limite",
  TIME_STOP:"Date limite", EXPIRY:"Échéance", NO_BID:"Revente non cotée", MISSING:"Données incomplètes",
};

export async function positionNotices(now:number) {
  const users = await prisma.user.findMany({where:{aiIdeas:true,email:{in:allowed(),mode:"insensitive"},
    OR:[{notificationChannels:{some:{enabled:true,type:"DISCORD"}}},
      {notificationRoutes:{some:{category:"ideas",mode:"DEDICATED"}}}]},select:{id:true}});
  if (!users.length) return;
  const since = {gte:new Date(now-86400000),lte:new Date(now)};
  async function send(ref:string, source:string, contract:string, at:Date, entry:number, quantity:number,
                      exit?:{reason:string;price:number|null;net:number|null}) {
    if (!exit && now-at.getTime()>45*60000) return;
    const status = !exit?"OPEN":exit.net===null?"SUIVI INCOMPLET":"CLOSE";
    const value = exit?.net;
    const card = {
      title:status+" · "+displayContract(contract),
      description:quantity+" × "+money(entry)+(exit?.price!=null?" → "+money(exit.price)+" ("+change(entry,exit.price)+" brut)":"")+
        (value!=null?" · **"+(value>0?"+":"")+money(value)+" net**":"")+
        (exit?"\n"+(reasons[exit.reason]??exit.reason):""),
      footer:{text:source+" · Simulation à l’essai · FIGÉ"},timestamp:at.toISOString(),
      color:exit?0x9278db:0x4299ed,
    };
    for (const u of users) {
      try { await notice(u.id,ref,exit?"CLOSE":"OPEN",card); }
      catch { console.warn("[discord] suivi de position indisponible"); }
    }
  }
  const fresh = {...since,gte:new Date(now-45*60000)};
  const fills = await prisma.paperFill.findMany({where:{outcome:"EXECUTED", OR:[{filledAt:fresh},{filledAt:since,closesFillId:{not:null}}]},
    include:{portfolio:true,order:true},orderBy:{filledAt:"asc"}});
  for (const f of fills) {
    const open = f.closesFillId ? await prisma.paperFill.findUnique({where:{id:f.closesFillId}}) : f;
    if (!open?.contract || !open.price || !open.contracts) continue;
    await send("paper:"+open.id,"Gestion libre · "+f.portfolio.provider,open.contract,f.filledAt,
      Number(open.price),open.contracts,f.closesFillId ? {reason:f.note?.includes("intrinsèque")?"Règlement à l’échéance":f.order.origin,price:f.price==null?null:Number(f.price),
        net:Number(open.cashDelta)+Number(f.cashDelta)} : undefined);
  }
  const rows = await prisma.ideaTracking.findMany({where:{origin:"LIVE",buyAt:{not:null},
    OR:[{buyAt:fresh},{sellAt:since},{optionEndedAt:since},{exitAt:since,optionState:"NO_BID"}]},include:{idea:true}});
  for (const r of rows) {
    if (!r.buyAt || !r.buyAsk || !r.contract) continue;
    const exit = r.sellAt ?? r.optionEndedAt ?? (r.optionState==="NO_BID"?r.exitAt:null);
    if (!exit && r.optionState!=="OPEN") continue;
    await send("idea:"+r.ideaId,"Idée · "+r.idea.provider,r.contract,exit??r.buyAt,Number(r.buyAsk),1,
      exit?{reason:r.sellAt?r.state:r.optionState,price:r.sellBid==null?null:Number(r.sellBid),
        net:r.optionNet==null?null:Number(r.optionNet)}:undefined);
  }
}

const shared = globalThis as typeof globalThis & {__discordPositions?:boolean};
export async function followPositions(now=Date.now()) {
  if (shared.__discordPositions) return;
  shared.__discordPositions=true;
  try {
    const results = await Promise.allSettled([watchRadar(now),positionNotices(now)]);
    if (results.some(r=>r.status==="rejected")) console.warn("[discord] suivi partiellement indisponible");
    await drainNotices();
  } catch { console.warn("[discord] file de suivi indisponible"); } finally { shared.__discordPositions=false; }
}
