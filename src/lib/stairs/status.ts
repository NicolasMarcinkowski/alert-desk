/**
 * Escalier intraday — est-il actif, tourne-t-il vraiment ? Sans base ni
 * réseau : lu par le radar et les Opportunités avant de se taire sur Discord.
 */

/** Sans transaction en direct depuis ce délai, l'escalier ne « parle » plus : les autres reprennent la parole */
const SPEAKING_MS = 5 * 60_000;

const globalRef = globalThis as unknown as { __alertDeskStairsStatus?: { lastTickAt: number } };
const status = () => (globalRef.__alertDeskStairsStatus ??= { lastTickAt: 0 });

/**
 * Actif par défaut en production seulement (comme le radar) ;
 * `STAIRS_ENABLED=1` l'active en dev, `STAIRS_DISABLED=1` le coupe partout.
 */
export function stairsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.STAIRS_DISABLED === "1") return false;
  return env.NODE_ENV === "production" || env.STAIRS_ENABLED === "1";
}

/** Une transaction en direct vient d'être passée à la machine. */
export function noteStairTick(now: number): void {
  status().lastTickAt = now;
}

/** Activé ET nourri : une transaction en direct a été traitée il y a moins de 5 minutes. */
export function stairsSpeaking(now: number): boolean {
  return stairsEnabled() && now - status().lastTickAt <= SPEAKING_MS;
}
