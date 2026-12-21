/* Contrôle numérique du parseur de bougies Yahoo (pur). */
import { parseChartBars } from "../../src/lib/marketdata/bars.ts";

let failures = 0;
function check(label: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures++;
    console.error(`FAIL ${label}:\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
  } else {
    console.log(`ok   ${label}`);
  }
}

const DAY = 24 * 60 * 60; // secondes (format Yahoo)
const T0 = Math.floor(Date.UTC(2026, 0, 5, 14, 30) / 1000); // lun 5 janv. 14:30 UTC

function payload(ts: number[], q: Record<string, (number | null)[]>) {
  return { chart: { result: [{ timestamp: ts, indicators: { quote: [q] } }] } };
}

// 1. Cas nominal : 3 séances propres
{
  const bars = parseChartBars(
    payload([T0, T0 + DAY, T0 + 2 * DAY], {
      open: [10, 11, 12],
      high: [10.5, 11.5, 12.5],
      low: [9.5, 10.5, 11.5],
      close: [10.2, 11.2, 12.2],
      volume: [100, 200, 300],
    })
  );
  check("nominal: 3 bougies", bars?.length, 3);
  check("nominal: t en millisecondes", bars?.[0].t, T0 * 1000);
  check("nominal: ohlcv", [bars?.[2].o, bars?.[2].h, bars?.[2].l, bars?.[2].c, bars?.[2].v], [12, 12.5, 11.5, 12.2, 300]);
}

// 2. Séance sans close → sautée
{
  const bars = parseChartBars(
    payload([T0, T0 + DAY], { close: [10, null], volume: [100, 100] })
  );
  check("close null sautée", bars?.length, 1);
}

// 3. o/h/l manquants → remplacés par le close ; volume manquant → 0
{
  const bars = parseChartBars(payload([T0], { close: [10] }));
  check("fallbacks o/h/l/v", [bars?.[0].o, bars?.[0].h, bars?.[0].l, bars?.[0].v], [10, 10, 10, 0]);
}

// 4. Glitch : séance du jour dupliquée (deux timestamps le même jour UTC)
//    → on garde la DERNIÈRE entrée
{
  const bars = parseChartBars(
    payload([T0, T0 + DAY, T0 + DAY + 3600], {
      open: [10, 11, 11.1],
      high: [10.5, 11.2, 11.9],
      low: [9.5, 10.8, 10.9],
      close: [10.2, 11.0, 11.7],
      volume: [100, 50, 220],
    })
  );
  check("dédoublonnage: 2 bougies", bars?.length, 2);
  check("dédoublonnage: la dernière gagne", [bars?.[1].c, bars?.[1].v], [11.7, 220]);
}

// 5. Réponses malformées → null
{
  check("payload vide", parseChartBars({}), null);
  check("result sans quote", parseChartBars({ chart: { result: [{ timestamp: [T0] }] } }), null);
  check("aucune bougie valide", parseChartBars(payload([T0], { close: [null] })), null);
}

if (failures > 0) {
  console.error(`\n${failures} échec(s)`);
  process.exit(1);
}
console.log("\nTous les contrôles parseChartBars passent.");
