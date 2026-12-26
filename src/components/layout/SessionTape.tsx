"use client";

import { useSyncExternalStore } from "react";
import { useLiveQuotes } from "@/hooks/useLiveQuotes";
import { FreshnessBadge, marketFreshness } from "@/components/ui/FreshnessBadge";
import { Stamp } from "@/components/ui/Stamp";
import {
  nyMinute,
  nyWeekday,
  SESSION_CLOSE_MINUTE,
  SESSION_OPEN_MINUTE,
} from "@/lib/marketdata/ny-time";
import { TAPE_SYMBOLS } from "@/lib/marketdata/tape";
import { MACRO_LABELS, macroWhen, upcomingMacroEvents } from "@/lib/marketdata/macro-calendar";

// Minute courante, relue toutes les 15 s ; null côté serveur (pas d'horloge au rendu).
const subscribe = (onChange: () => void) => {
  const id = setInterval(onChange, 15_000);
  return () => clearInterval(id);
};
const currentMinute = () => Math.floor(Date.now() / 60_000);
const noClock = () => null;

/**
 * Bandeau de séance : état de la séance US, annonce macro du jour ou du
 * lendemain (heure de l'appareil), heure de New York (NY), SPY et QQQ en
 * direct, régime de marché. Ne connaît pas les jours fériés.
 */
export function SessionTape({ regime }: { regime: string | null }) {
  const { quotes, connected } = useLiveQuotes();
  const minuteStamp = useSyncExternalStore(subscribe, currentMinute, noClock);
  const now = minuteStamp === null ? null : minuteStamp * 60_000;

  const minute = now === null ? null : nyMinute(now);
  const open =
    now !== null &&
    minute !== null &&
    nyWeekday(now) &&
    minute >= SESSION_OPEN_MINUTE &&
    minute < SESSION_CLOSE_MINUTE;
  const clock =
    minute === null
      ? "--:--"
      : `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

  const macro = now === null ? null : (upcomingMacroEvents(now)[0] ?? null);

  // Chaque élément n'apparaît que si le bandeau a la place de l'afficher en
  // entier : les seuils suivent la largeur du conteneur, pas celle de l'écran.
  // Une annonce proche passe devant le reste, qui se décale d'autant.
  const reveal = macro
    ? {
        clock: "hidden @min-[350px]:inline",
        quotes: ["hidden @min-[510px]:inline-flex", "hidden @min-[680px]:inline-flex"],
        regime: "hidden @min-[930px]:inline",
      }
    : {
        clock: "hidden @min-[200px]:inline",
        quotes: ["hidden @min-[350px]:inline-flex", "hidden @min-[520px]:inline-flex"],
        regime: "hidden @min-[770px]:inline",
      };

  return (
    <div className="@container min-w-0 flex-1">
      <div className="flex items-center gap-x-4 overflow-hidden whitespace-nowrap font-mono text-xs text-ink-soft">
      {now !== null && (
        <Stamp tone={open ? "accent" : "mute"}>{open ? "Séance ouverte" : "Séance fermée"}</Stamp>
      )}
      {macro && now !== null && (
        <span
          className="hidden text-warn @min-[285px]:inline"
          title={`Annonce macro : ${MACRO_LABELS[macro.kind].long}, heure de cet appareil`}
        >
          {MACRO_LABELS[macro.kind].short} {macroWhen(macro.at, now)}
        </span>
      )}
      <span className={reveal.clock}>
        NY <span className="text-ink">{clock}</span>
      </span>
      {TAPE_SYMBOLS.map((symbol, i) => {
        const quote = quotes[symbol];
        const freshness = marketFreshness(quote, false, connected);
        if (!quote) return null;
        return (
          <span key={symbol} className={`items-center gap-1.5 ${reveal.quotes[i] ?? reveal.quotes[1]}`}>
            {symbol}{" "}
            <span className="tabular-nums text-ink">
              {quote.last.toLocaleString("fr-FR", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </span>
            {freshness && <FreshnessBadge kind={freshness} />}
          </span>
        );
      })}
      {regime && (
        <span className={reveal.regime}>
          Régime <span className="text-ink">{regime}</span>
        </span>
      )}
      </div>
    </div>
  );
}
