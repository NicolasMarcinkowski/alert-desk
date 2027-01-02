import { activePortfolios, loadState } from "@/lib/paper/store";
import { currentChain, matchesContract } from "@/lib/options/quote-validity";
import { chainOnce } from "@/lib/options/contract-quote";
import { isTradingDay, sessionClose } from "@/lib/ideas/calendar";
import { nyDay } from "@/lib/marketdata/ny-time";
import { sessionOpen } from "@/lib/outcomes/measure";
import { premiumStep, stepLabel, stepName } from "./milestones";
import type { DiscordCard } from "./discord";
import { prisma } from "@/lib/db/client";
import { watchRadar } from "@/lib/radar/watch-job";
import { allowed, drainNotices, money, notice, displayContract, change, pnlIcon } from "./follow";

const reasons:Record<string,string> = {
  AI:"Décision IA", STOP:"🛑 Stop atteint", STOPPED:"🛑 Stop atteint", TARGET:"🎯 Objectif atteint", DATE:"Date limite",
  TIME_STOP:"Date limite", EXPIRY:"Échéance", NO_BID:"Revente non cotée", MISSING:"Données incomplètes",
};

export async function positionNotices(now:number) {
  const users = await prisma.user.findMany({where:{aiIdeas:true,email:{in:allowed(),mode:"insensitive"},
    OR:[{notificationChannels:{some:{enabled:true,type:"DISCORD"}}},
      {notificationRoutes:{some:{category:"ideas",mode:"DEDICATED"}}}]},select:{id:true}});
  if (!users.length) return;
  const since = {gte:new Date(now-86400000),lte:new Date(now)};
  async function publish(ref:string, stage:string, card:DiscordCard) {
    for (const u of users) {
      try { await notice(u.id,ref,stage,card); }
      catch { console.warn("[discord] suivi de position indisponible"); }
    }
  }

  async function observe(ref:string, source:string, symbol:string, right:string, expiry:string,
    contract:string, entry:number, entryBid:number|null, bought:Date, pending?:{at:Date; reason:string}) {
    const label = displayContract(contract);
    if (pending) {
      if (pending.at < since.gte || pending.at > since.lte) return;
      return publish(ref,"EXIT",{
        title:"UPDATE · "+(reasons[pending.reason] ?? pending.reason)+" · "+label,
        description:"Entrée "+money(entry)+" · Vente simulée en attente de cotation",
        footer:{text:source+" · À l’essai · FIGÉ"}, color:0xf0b741,
        timestamp:pending.at.toISOString(),
      });
    }
    const day = nyDay(now);
    if (!isTradingDay(day) || now < sessionOpen(day) || now > sessionClose(day)+25*60000 ||
        day > expiry || bought.getTime() >= now || !(entry>0)) return;
    const chain = await chainOnce(symbol,Date.parse(expiry)/1000);
    if (!chain || chain.expiry!==expiry || !currentChain(chain.marketTimeMs,now) ||
        chain.marketTimeMs <= bought.getTime()) return;
    const leg = (right==="CALL"?chain.calls:chain.puts).find(l=>l.standardContract===contract);
    if (!leg?.bid || (leg.ask!=null && leg.bid>leg.ask) ||
        !matchesContract(symbol,expiry,right,leg.strike,contract)) return;
    const level = premiumStep(entry,leg.bid,entryBid);
    if (!level) return;
    await publish(ref,stepName(level),{
      title:"UPDATE "+stepLabel(level)+" · "+label,
      description:money(entry)+" → "+money(leg.bid)+" acheteur · **"+change(entry,leg.bid)+" brut**\nPosition simulée ouverte"+
        (level<0&&entryBid!==null?"\nPalier mesuré depuis l’acheteur à l’entrée ("+money(entryBid)+")":""),
      footer:{text:source+" · À l’essai · Yahoo différé, heure du titre"},color:0xf0b741,
      timestamp:new Date(chain.marketTimeMs).toISOString(),
    });
  }

  async function send(ref:string, source:string, contract:string, at:Date, entry:number, quantity:number,
                      exit?:{reason:string;price:number|null;net:number|null}, levels?:string) {
    if (!exit && now-at.getTime()>45*60000) return;
    const status = !exit?"🔵 OPEN":exit.net===null?"⚠️ SUIVI INCOMPLET":"CLOSE "+pnlIcon(exit.net);
    const value = exit?.net;
    const card = {
      title:status+" · "+displayContract(contract),
      description:quantity+" × "+money(entry)+(exit?.price!=null?" → "+money(exit.price)+" ("+change(entry,exit.price)+" brut)":"")+
        (value!=null?" · **"+(value>0?"+":"")+money(value)+" net**":"")+
        (exit?"\n"+(reasons[exit.reason]??exit.reason):levels?"\n"+levels:""),
      footer:{text:source+" · Simulation à l’essai · FIGÉ"},timestamp:at.toISOString(),
      color:exit?0x9278db:0x4299ed,
    };
    await publish(ref,exit?"CLOSE":"OPEN",card);
  }
  const levels = (symbol:string,target:unknown,stop:unknown) => target && stop
    ? symbol+" · 🎯 Objectif "+money(Number(target))+" · 🛑 Stop "+money(Number(stop)) : "";
  const fresh = {...since,gte:new Date(now-45*60000)};
  const fills = await prisma.paperFill.findMany({where:{outcome:"EXECUTED", OR:[{filledAt:fresh},{filledAt:since,closesFillId:{not:null}}]},
    include:{portfolio:true,order:true},orderBy:{filledAt:"asc"}});
  for (const f of fills) {
    const open = f.closesFillId ? await prisma.paperFill.findUnique({where:{id:f.closesFillId}}) : f;
    if (!open?.contract || !open.price || !open.contracts) continue;
    await send("paper:"+open.id,"Gestion libre · "+f.portfolio.provider,open.contract,f.filledAt,
      Number(open.price),open.contracts,f.closesFillId ? {reason:f.note?.includes("intrinsèque")?"Règlement à l’échéance":f.order.origin,price:f.price==null?null:Number(f.price),
        net:Number(open.cashDelta)+Number(f.cashDelta)} : undefined, levels(f.order.symbol,f.order.targetSpot,f.order.stopSpot));
  }
  const rows = await prisma.ideaTracking.findMany({where:{origin:"LIVE",buyAt:{not:null},
    OR:[{optionState:"OPEN"},{buyAt:fresh},{sellAt:since},{optionEndedAt:since},{exitAt:since,optionState:"NO_BID"}]},include:{idea:true}});
  for (const r of rows) {
    if (!r.buyAt || !r.buyAsk || !r.contract) continue;
    const exit = r.sellAt ?? r.optionEndedAt ?? (r.optionState==="NO_BID"?r.exitAt:null);
    if (!exit && r.optionState!=="OPEN") continue;
    const source = "Idée · "+r.idea.provider;
    if (exit || !r.exitAt) await send("idea:"+r.ideaId,source,r.contract,exit??r.buyAt,Number(r.buyAsk),1,
      exit?{reason:r.sellAt?r.state:r.optionState,price:r.sellBid==null?null:Number(r.sellBid),
        net:r.optionNet==null?null:Number(r.optionNet)}:undefined, levels(r.idea.symbol,r.idea.targetSpot,r.idea.stopSpot));
    if (!exit && r.expiry) await observe("idea:"+r.ideaId,source,r.idea.symbol,r.idea.direction,r.expiry,
      r.contract,Number(r.buyAsk),r.buyBid==null?null:Number(r.buyBid),r.buyAt,
      r.exitAt?{at:r.exitAt,reason:r.state}:undefined);
  }

  for (const portfolio of await activePortfolios()) {
    const {positions,pending} = await loadState(portfolio);
    for (const p of positions) {
      const order = pending.find(o => o.closesFillId===p.fillId && o.action==="CLOSE");
      await observe("paper:"+p.fillId,"Gestion libre · "+portfolio.provider,p.symbol,p.right,
        p.expiry,p.contract,p.priceCents/100,p.entryBidCents===null?null:p.entryBidCents/100,p.openedAt,
        order?{at:order.decidedAt,reason:order.origin}:undefined);
    }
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
