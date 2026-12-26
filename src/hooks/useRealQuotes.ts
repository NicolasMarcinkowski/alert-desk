"use client";

import { useEffect, useState } from "react";

export interface RealQuoteView {
  bid: number;
  ask: number;
  /** Milieu de fourchette, null si la fourchette est trop large pour s'y fier */
  mid: number | null;
}

const POLL_MS = 5_000;

/**
 * Primes réelles des contrats suivis (passerelle IBKR), par symbole OCC.
 * Relevées toutes les 5 secondes tant que l'onglet est visible ; un appel en
 * échec ou un onglet masqué vide le résultat, et l'affichage retombe sur la
 * prime estimée plutôt que de garder une cotation vieillie.
 */
export function useRealQuotes(enabled: boolean): Record<string, RealQuoteView> {
  const [quotes, setQuotes] = useState<Record<string, RealQuoteView>>({});

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      let next: Record<string, RealQuoteView> = {};
      try {
        const res = await fetch("/api/plans/quotes", { cache: "no-store" });
        if (res.ok) next = await res.json();
      } catch {
        // serveur injoignable : pas de cotation
      }
      if (alive) setQuotes(next);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void load();
      else setQuotes({});
    };
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled]);

  return quotes;
}
