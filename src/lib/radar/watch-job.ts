import { stepLabel, stepName, reachedOrPassed } from "@/lib/notify/milestones";
import { prisma } from "@/lib/db/client";
import { chainOnce } from "@/lib/options/contract-quote";
import { currentChain, matchesContract } from "@/lib/options/quote-validity";
import { change, money, displayContract, drainNotices, identify, pnlIcon } from "@/lib/notify/follow";
import { entryQuote, radarStep } from "./watch";
import type { RadarWatch } from "@/generated/prisma";

async function advance(w: RadarWatch, now: number) {
  const start = w.started.getTime();
  let ask = w.entryAsk === null ? NaN : Number(w.entryAsk);
  let entryBid = w.entryBid === null ? null : Number(w.entryBid);
  const invalid = w.invalid === null ? null : Number(w.invalid);
  let stopAt = w.stopAt;
  const step = (q: Parameters<typeof radarStep>[7]) => radarStep(start, now,
    w.observed?.getTime() ?? 0, w.milestone, w.right, invalid, ask, q, stopAt?.getTime(), entryBid);
  let result = step(null);
  if (!result) {
    const chain = await chainOnce(w.symbol,Date.parse(w.expiry)/1000);
    if (!chain || chain.expiry!==w.expiry || !currentChain(chain.marketTimeMs, now)) return;
    const time = chain.marketTimeMs;
    if (time <= Math.max(start,w.observed?.getTime() ?? 0) || !(chain.spot>0)) return;
    const leg = (w.right==="CALL"?chain.calls:chain.puts).find(l=>l.standardContract===w.contract);
    // Pas d'entrée tant qu'aucune chaîne datée après la détection n'a coté le contrat
    if (!Number.isFinite(ask)) {
      const entry = leg && leg.strike === Number(w.strike) &&
        matchesContract(w.symbol,w.expiry,w.right,leg.strike,w.contract) ? entryQuote(start,time,leg) : null;
      if (!entry) return;
      const set = await prisma.radarWatch.updateMany({where:{signalId:w.signalId,entryAsk:null},
        data:{entryAsk:entry.ask.toFixed(6),entryAt:new Date(entry.at),entryBid:entry.bid?.toFixed(6) ?? null}});
      if (!set.count) return;
      ask = entry.ask;
      entryBid = entry.bid;
    }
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
    // Entrée sans acheteur : la première cotation suivante avec acheteur devient
    // la référence des paliers négatifs (jamais une valeur reconstituée)
    if (entryBid === null) {
      const set = await prisma.radarWatch.updateMany({where:{signalId:w.signalId,entryBid:null},
        data:{entryBid:leg.bid!.toFixed(6)}});
      if (!set.count) return;
      entryBid = leg.bid!;
    }
    result = step({time,bid:leg.bid!,spot:chain.spot});
  }
  if (!result) return;
  const {quote,outcome,milestone,level} = result;
  const ref = "radar:"+w.signalId;
  const stage = outcome ? "CLOSE" : stepName(level);
  const status = !quote ? "⚠️ SUIVI INCOMPLET" :
    outcome ? "CLOSE "+pnlIcon(quote.bid-ask)+" "+change(ask,quote.bid) : "UPDATE "+stepLabel(level);
  const reason = outcome==="STOP"?"🛑 Invalidation observée":outcome==="TIME"?"⏱ Fin du suivi à 1 h":
    outcome?(!Number.isFinite(ask)?"Aucune entrée cotée après la détection":
      stopAt?"Invalidation observée, revente non cotée":"Aucune sortie mesurable"):"Position simulée ouverte";
  const card = identify(ref, {
    title:status+" · "+displayContract(w.contract),
    description:quote ? money(ask)+" → "+money(quote.bid)+" acheteur · **"+change(ask,quote.bid)+" brut**\n"+reason
      +"\nEntrée : première cotation datée après le signal"
      +(!outcome && level<0 && entryBid!==null ? "\nPalier mesuré depuis l’acheteur à l’entrée ("+money(entryBid)+")" : "") : reason,
    color:outcome?0x9278db:0xf0b741,
    footer:{text:"Radar · Simulation à l’essai · Yahoo différé, heure du titre"},
    timestamp:new Date(quote?.time??now).toISOString(),
  });
  const queued = await prisma.$transaction(async tx => {
    const changed = await tx.radarWatch.updateMany({
      where:{signalId:w.signalId,outcome:null,observed:w.observed},
      data:{milestone,outcome,observed:quote?new Date(quote.time):undefined,bid:quote?.bid.toFixed(6)},
    });
    if (!changed.count || (!outcome && (!level || (level>0 && level<=w.milestone)))) return false;
    const sent = await tx.discordNotice.findMany({where:{ref},
      select:{userId:true,route:true,stage:true,status:true}});
    const users = sent.filter(u=>u.stage==="OPEN" && u.status==="SENT" &&
      (outcome || !reachedOrPassed(stage,sent.filter(s=>s.userId===u.userId).map(s=>s.stage))));
    if (!users.length) return false;
    await tx.discordNotice.createMany({
      data:users.map(({userId,route})=>({userId,route,ref,card,stage,status:"READY"})),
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
