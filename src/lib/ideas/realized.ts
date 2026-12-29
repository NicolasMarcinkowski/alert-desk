interface Trade {
  status: string;
  realizedPnl: unknown;
  commissions: unknown;
  pnlConfirmed: boolean;
  account: { userId: string; broker: string };
  instrument: { currency: string };
  executions: { commissionCurrency: string; commission: unknown; ibkrCodes: string | null }[];
}

/** Même convention que le journal. Aucune conversion FX implicite. */
export function realizedUsd(userId: string, t: Trade | null): number | null {
    if (!t || t.account.userId !== userId || t.status !== "CLOSED" || t.realizedPnl === null ||
        t.instrument.currency !== "USD" || (t.account.broker === "IBKR" && !t.pnlConfirmed) ||
        !t.executions.length || t.executions.some(e =>
          (Number(e.commission) !== 0 && e.commissionCurrency !== "USD") ||
          /(^|[;, ])(Ex|A)($|[;, ])/.test(e.ibkrCodes ?? ""))) return null;
    return Number(t.realizedPnl) - Number(t.commissions);
}
