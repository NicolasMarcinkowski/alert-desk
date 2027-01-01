import { premiumStep } from "@/lib/notify/milestones";
import { nyDay } from "@/lib/marketdata/ny-time";
import { sessionClose } from "@/lib/ideas/calendar";

const minute = 60_000;
export type Observation = {time:number; bid:number; spot:number};
export function radarStep(start:number, now:number, previous:number, milestone:number,
                          right:string, invalid:number|null, ask:number, q:Observation|null, stopAt?:number) {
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
  const reached = premiumStep(ask, q.bid);
  return {outcome,milestone:Math.max(milestone,reached),level:reached,quote:q};
}
