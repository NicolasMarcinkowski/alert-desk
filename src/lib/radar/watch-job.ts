import { prisma } from "@/lib/db/client";
import { chainOnce } from "@/lib/options/contract-quote";
import { currentChain, matchesContract } from "@/lib/options/quote-validity";
import { change, money, displayContract, drainNotices } from "@/lib/notify/follow";
import { radarStep } from "./watch";
import type { RadarWatch } from "@/generated/prisma";

async function advance(w: RadarWatch, now: number) {
  const start = w.started.getTime();
  const ask = Number(w.ask);
  const invalid = w.invalid === null ? null : Number(w.invalid);
  let stopAt = w.stopAt;
  const step = (q: Parameters<typeof radarStep>[7]) => radarStep(start, now,
    w.observed?.getTime() ?? 0, w.milestone, w.right, invalid, ask, q, stopAt?.getTime());
  let result = step(null);
  if (!result) {
    const chain = await chainOnce(w.symbol,Date.parse(w.expiry)/1000);
    if (!chain || chain.expiry!==w.expiry || !currentChain(chain.marketTimeMs, now)) return;
    const time = chain.marketTimeMs;
    if (time <= Math.max(start,w.observed?.getTime() ?? 0) || !(chain.spot>0)) return;
    const leg = (w.right==="CALL"?chain.calls:chain.puts).find(l=>l.standardContract===w.contract);
    const validBid = leg?.bid && leg.strike === Number(w.strike) &&
      matchesContract(w.symbol,w.expiry,w.right,leg.strike,w.contract) &&
      (leg.ask==null || leg.ask>=leg.bid);
    // Mémoriser l'invalidation même si le bid disparaît juste à cet instant.
    if (!stopAt && time <= start+3600000 && invalid !== null &&
        (w.right==="CALL" ? chain.spot<invalid : chain.spot>invalid)) {
      stopAt = new Date(time);
      await prisma.radarWatch.updateMany({where:{signalId:w.signalId,stopAt:null},data:{stopAt}});
    }
    if (!validBid) return;
    result = step({time,bid:leg.bid!,spot:chain.spot});
  }
  if (!result) return;
  const {quote,outcome,milestone} = result;
  const ref = "radar:"+w.signalId;
  const status = outcome==="INCOMPLETE"?"SUIVI INCOMPLET":outcome?"CLOSE":"UPDATE";
  const reason = outcome==="STOP"?"Invalidation observée":outcome==="TIME"?"Fin du suivi à 1 h":
    outcome?(stopAt?"Invalidation observée, revente non cotée":"Aucune sortie mesurable"):"Palier atteint";
  const card = {
    title:status+" · "+displayContract(w.contract),
    description:quote ? money(ask)+" → "+money(quote.bid)+" acheteur · **"+change(ask,quote.bid)+"**\n"+reason+" · brut hors frais" : reason,
    color:outcome?0x9278db:0xf0b741,
    footer:{text:"Radar · Simulation à l’essai · Yahoo différé, heure du titre"},
    timestamp:new Date(quote?.time??now).toISOString(),
  };
  const queued = await prisma.$transaction(async tx => {
    const changed = await tx.radarWatch.updateMany({
      where:{signalId:w.signalId,outcome:null,observed:w.observed},
      data:{milestone,outcome,observed:quote?new Date(quote.time):undefined,bid:quote?.bid.toFixed(6)},
    });
    if (!changed.count || (!outcome && milestone===w.milestone)) return false;
    const users = await tx.discordNotice.findMany({where:{ref,stage:"OPEN",status:"SENT"},
      select:{userId:true,route:true}});
    if (!users.length) return false;
    await tx.discordNotice.createMany({
      data:users.map(u=>({...u,ref,card,stage:outcome?"CLOSE":"UP"+milestone,status:"READY"})),
      skipDuplicates:true,
    });
    return true;
  });
  if (queued) await drainNotices(ref);
}

export async function watchRadar(now:number) {
  const rows = await prisma.radarWatch.findMany({where:{outcome:null}});
  for (const w of rows) {
    try { await advance(w,now); } catch { console.warn("[radar] suivi indisponible",w.symbol); }
  }
}
