import type { Candle } from "@/lib/radar/patterns";

const time = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

export function Candles({ bars }: { bars: Candle[] }) {
  if (!bars?.length) return null;
  const high = Math.max(...bars.map((b) => b.h));
  const low = Math.min(...bars.map((b) => b.l));
  const maxVol = Math.max(...bars.map((b) => b.v));
  const y = (n: number) => 118 - (110 * (n - low)) / (high - low || 1);
  return (
    <figure className="max-w-3xl py-3">
      <svg
        viewBox="0 0 640 160"
        role="img"
        aria-label="Dernières bougies et volumes"
      >
        {[high, (high + low) / 2, low].map((n, i) => (
          <g key={i}>
            <path
              d={`M0 ${y(n)}H570`}
              stroke="var(--color-edge)"
              strokeDasharray="4 4"
            />
            <text x="580" y={y(n) + 4} fill="currentColor" fontSize="12">
              {n.toFixed(2)}
            </text>
          </g>
        ))}
        {bars.map((b, i) => {
          const x = ((i + 0.5) * 570) / bars.length;
          // Direction d'une bougie = statut, pas P&L → accent / ambre
          return (
            <g key={b.t} className={b.c >= b.o ? "text-accent" : "text-warn"}>
              <title>
                {time.format(b.end)} · Ouverture {b.o.toFixed(2)} · Haut{" "}
                {b.h.toFixed(2)} · Bas {b.l.toFixed(2)} · Clôture{" "}
                {b.c.toFixed(2)} · Volume {b.v}
              </title>
              <path
                d={`M${x} ${y(b.l)}V${y(b.h)}`}
                stroke="currentColor"
                strokeWidth="1.5"
              />
              <rect
                x={x - 6}
                y={y(Math.max(b.o, b.c))}
                width="12"
                height={Math.max(1, Math.abs(y(b.o) - y(b.c)))}
                fill="currentColor"
              />
              <rect
                x={x - 6}
                y={158 - (b.v / maxVol) * 29}
                height={(b.v / maxVol) * 29}
                width="12"
                fill="currentColor"
                opacity=".5"
              />
            </g>
          );
        })}
      </svg>
      <figcaption className="flex justify-between">
        <span>{time.format(bars[0].t)}</span>
        <span>{time.format(bars[bars.length - 1].end)}</span>
      </figcaption>
    </figure>
  );
}
