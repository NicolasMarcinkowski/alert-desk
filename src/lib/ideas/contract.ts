import { delta, impliedVol, price } from "@/lib/options/black-scholes";
import { feeCents, openFill, type Leg } from "@/lib/paper/execution";
import { PAPER_RULES } from "@/lib/paper/rules";

export function expiries(epochs: number[], day: string) {
  return [...new Set(epochs)].sort((a,b) => a-b).filter(e => {
    const days = (e*1000 - Date.parse(day))/86400000;
    return days >= 30 && days <= 60;
  }).slice(0,3);
}

// Suivi v2. Scénarios à sept jours calendaires, IV du milieu constante.
// Le ratio compare deux scénarios, sans attribuer de probabilité à chacun.
export function rankContracts(legs: Leg[], spot: number, days: number, call: boolean,
                              target: number, stop: number) {
  const candidates = [];
  if (!(days >= 30 && days <= 60 && spot > 0) ||
      !(call ? target > spot && spot > stop : target < spot && spot < stop)) return [];
  for (const leg of legs) {
    const { bid, ask, strike, contract } = leg;
    if (!contract || !bid || !ask || ![bid,ask,strike].every(Number.isFinite) || strike <= 0 ||
        Math.abs(strike/spot-1) > 0.2) continue;
    const fill = openFill({bid, ask, contracts:1, cashCents:Number.MAX_SAFE_INTEGER});
    if (!fill.ok || !fill.priceCents) continue;
    const iv = impliedVol((ask+bid)/2, spot, strike, days/365, 0, call);
    if (!iv) continue;
    const sensitivity = Math.abs(delta(spot, strike, days/365, 0, iv, call));
    if (!(sensitivity >= 0.45 && sensitivity <= 0.75)) continue;
    const net = (s:number) => Math.max(0,
      price(s,strike,(days-7)/365,0,iv,call) - (ask-bid)/2) * PAPER_RULES.multiplier +
      (fill.cashDeltaCents - feeCents(1))/100;
    const gain = net(target), loss = -net(stop);
    if (gain > 0 && loss > 0) candidates.push({leg, score:gain/loss, iv, sensitivity});
  }
  return candidates.sort((a,b) => b.score-a.score);
}
