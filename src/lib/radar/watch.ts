import { premiumStep } from "@/lib/notify/milestones";
import { nyDay } from "@/lib/marketdata/ny-time";
import { sessionClose } from "@/lib/ideas/calendar";

const minute = 60_000;
export type Observation = {time:number; bid:number; spot:number};
/** `entryBid` : acheteur à l'entrée, référence des paliers négatifs (null : aucun palier négatif). */
export function radarStep(start:number, now:number, previous:number, milestone:number,
                          right:string, invalid:number|null, ask:number, q:Observation|null, stopAt?:number,
                          entryBid:number|null = null) {
  const close = sessionClose(nyDay(start));
  const end = Math.min(start+60*minute,close);
  const due = Math.min(end, stopAt ?? end);
  if (now > due+30*minute) return {outcome:"INCOMPLETE",milestone,level:0,quote:null};
  if (!q || !(q.time > Math.max(previous,start) && q.time <= Math.min(close,now)) ||
      now-q.time > 25*minute || !(q.spot>0 && q.bid>0 && ask>0) ||
      ![q.spot,q.bid,ask].every(Number.isFinite)) return null;
  if (q.time > due + 5*minute || (stopAt && q.time < stopAt)) return null;
  const stopped = !!stopAt || (q.time <= end && invalid !== null &&
    (right==="CALL" ? q.spot < invalid : q.spot > invalid));
  const outcome = stopped ? "STOP" : q.time>=end ? "TIME" : null;
  const reached = premiumStep(ask, q.bid, entryBid);
  return {outcome,milestone:Math.max(milestone,reached),level:reached,quote:q};
}

/**
 * Entrée simulée du suivi : la prime vendeur de la PREMIÈRE chaîne datée après
 * la détection. La prime affichée à l'annonce vient d'une chaîne Yahoo datée
 * d'environ 15 minutes plus tôt : mesurer depuis elle créditait au suivi le
 * mouvement même qui avait fait naître le signal.
 */
export function entryQuote(start: number, chainTime: number, leg: {ask?: number|null; bid?: number|null} | undefined) {
  const ask = leg?.ask;
  if (!(chainTime > start) || typeof ask !== "number" || !Number.isFinite(ask) || !(ask > 0)) return null;
  if (typeof leg?.bid === "number" && leg.bid > ask) return null;
  // L'acheteur du même instant sert de référence aux paliers négatifs
  const bid = typeof leg?.bid === "number" && Number.isFinite(leg.bid) && leg.bid > 0 ? leg.bid : null;
  return {ask, bid, at: chainTime};
}
