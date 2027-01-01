import { prisma } from "@/lib/db/client";
import { chainOnce } from "@/lib/options/contract-quote";
import { change, money, notice } from "@/lib/notify/follow";
import { radarStep } from "./watch";
import type { RadarWatch } from "@/generated/prisma";

async function advance(w:RadarWatch, now:number) {
  const start = w.started.getTime();
  const ask = Number(w.ask);
  const step = (q:Parameters<typeof radarStep>[7]) => radarStep(start,now,w.observed?.getTime() ?? 0,
    w.milestone,w.right,w.invalid===null?null:Number(w.invalid),ask,q);
  let result = step(null);
  if (!result) {
    const chain = await chainOnce(w.symbol,Date.parse(w.expiry)/1000);
    if (!chain || chain.expiry!==w.expiry || !chain.marketTimeMs) return;
    const leg = (w.right==="CALL"?chain.calls:chain.puts).find(l=>l.standardContract===w.contract);
    if (!leg?.bid || (leg.ask!=null && leg.ask<leg.bid)) return;
    result = step({time:chain.marketTimeMs,bid:leg.bid,spot:chain.spot});
  }
  if (!result) return;
  const {quote,outcome,milestone} = result;
  const changed = await prisma.radarWatch.updateMany({
    where:{signalId:w.signalId,outcome:null,observed:w.observed},
    data:{milestone,outcome,observed:quote?new Date(quote.time):undefined,bid:quote?.bid.toFixed(6)},
  });
  if (!changed.count || (!outcome && milestone===w.milestone)) return;
  const ref = "radar:"+w.signalId;
  const users = await prisma.discordNotice.findMany({where:{ref,stage:"OPEN",status:"SENT",
    user:{radarSubscription:{is:{discord:true}},email:{in:allowed(),mode:"insensitive"}}},select:{userId:true}});
  const status = outcome==="INCOMPLETE"?"SUIVI INCOMPLET":outcome?"CLOSE":"UPDATE";
  const reason = outcome==="STOP"?"Invalidation observée":outcome==="TIME"?"Fin du suivi à 1 h":outcome?"Aucune sortie mesurable":"Palier atteint";
  const card = {
    title:status+" · "+w.symbol+" "+money(Number(w.strike))+" "+w.right+" · "+w.expiry.split("-").reverse().join("/"),
    description:quote ? money(ask)+" → "+money(quote.bid)+" acheteur · **"+change(ask,quote.bid)+"**\n"+reason+" · brut hors frais" : reason,
    color:outcome?0x9278db:0xf0b741,
    footer:{text:"Radar · Simulation à l’essai · Yahoo différé ~15 min"},
    timestamp:new Date(quote?.time??now).toISOString(),
  };
  const deliveries = await Promise.allSettled(users.map(u=>notice(u.userId,ref,outcome?"CLOSE":"UP"+milestone,card)));
  if (deliveries.some(d=>d.status==="rejected")) console.warn("[radar] suivi non livré",w.symbol);
}

export const allowed = () => (process.env.ALLOWED_EMAILS??"").split(",").map(s=>s.trim()).filter(Boolean);

export async function watchRadar(now:number) {
  const rows = await prisma.radarWatch.findMany({where:{outcome:null}});
  for (const w of rows) {
    try { await advance(w,now); } catch { console.warn("[radar] suivi indisponible",w.symbol); }
  }
}
