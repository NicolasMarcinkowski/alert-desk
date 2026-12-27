import { prisma } from "@/lib/db/client";

type Limits = { daily: number; monthly: number };
class Exhausted extends Error {}

// Les deux compteurs sont réservés dans le même ordre et la même transaction.
// Si le jour est plein, l'incrément mensuel est annulé. Une paire est indivisible.
export async function reserveReviews(limits: Limits, count: 1 | 2, now: number) {
  if (count > limits.daily || count > limits.monthly) return false;
  const iso = new Date(now).toISOString();
  try {
    await prisma.$transaction(async (tx) => {
      const month = await tx.$executeRaw`
        INSERT INTO app.opportunity_budget (month, calls) VALUES (${iso.slice(0, 7)}, ${count})
        ON CONFLICT (month) DO UPDATE SET calls = opportunity_budget.calls + EXCLUDED.calls
        WHERE opportunity_budget.calls + EXCLUDED.calls <= ${limits.monthly}`;
      if (!month) throw new Exhausted();
      const day = await tx.$executeRaw`
        INSERT INTO app.opportunity_daily_budget (day, calls) VALUES (${iso.slice(0, 10)}, ${count})
        ON CONFLICT (day) DO UPDATE SET calls = opportunity_daily_budget.calls + EXCLUDED.calls
        WHERE opportunity_daily_budget.calls + EXCLUDED.calls <= ${limits.daily}`;
      if (!day) throw new Exhausted();
    });
    return true;
  } catch (error) {
    if (error instanceof Exhausted) return false;
    throw error;
  }
}
