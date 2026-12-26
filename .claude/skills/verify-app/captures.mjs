// Captures d'écran par le protocole de débogage de Chrome (sans dépendance).
// usage : node shot.mjs <port> <fichier-cookie> <plan.json>
import { readFileSync, writeFileSync } from "node:fs";
const [port, cookieFile, planFile] = process.argv.slice(2);
const cookie = readFileSync(cookieFile, "utf8");
const shots = JSON.parse(readFileSync(planFile, "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const shot of shots) {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.addEventListener("message", (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    else if (msg.method) events.push(msg.method);
  });
  const send = (method, params = {}) => new Promise((resolve) => { pending.set(++id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  await send("Page.enable");
  await send("Network.enable");
  await send("Network.setCookie", { name: "authjs.session-token", value: cookie, url: "http://localhost:3002" });
  await send("Emulation.setDeviceMetricsOverride", { width: shot.w, height: shot.h, deviceScaleFactor: 1, mobile: shot.w < 600 });
  await send("Page.navigate", { url: "http://localhost:3002" + shot.path });
  for (let i = 0; i < 60 && !events.includes("Page.loadEventFired"); i++) await sleep(250);
  await sleep(shot.wait ?? 1800);
  for (const step of shot.steps ?? []) {
    if (step.fetch) await fetch(step.fetch.url, step.fetch.init);
    if (step.js) {
      const r = await send("Runtime.evaluate", { expression: step.js, awaitPromise: true, returnByValue: true });
      if (r.result?.exceptionDetails) console.log("  JS:", JSON.stringify(r.result.exceptionDetails).slice(0, 300));
      else if (r.result?.result?.value !== undefined) console.log("  →", JSON.stringify(r.result.result.value).slice(0, 400));
    }
    await sleep(step.wait ?? 600);
  }
  const metrics = (await send("Page.getLayoutMetrics")).result;
  const height = shot.full ? Math.min(Math.ceil(metrics.cssContentSize.height), 2600) : shot.h;
  const png = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: shot.w, height, scale: 1 } });
  writeFileSync(shot.out, Buffer.from(png.result.data, "base64"));
  const errors = await send("Runtime.evaluate", { expression: "document.title + ' | ' + document.body.innerText.length + ' caractères'", returnByValue: true });
  console.log(shot.path, "→", shot.out.split("/").pop(), `${shot.w}×${height}`, "|", errors.result?.result?.value);
  await send("Page.close");
  ws.close();
}
