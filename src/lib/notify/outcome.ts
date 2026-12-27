/**
 * Issue d'une tentative d'envoi vers Telegram ou Discord — PUR (aucune I/O).
 *
 * Trois cas à ne pas confondre quand un envoi n'aboutit pas :
 *  - le service a répondu non (4xx, 429) : le message n'est PAS parti ;
 *  - le service n'a jamais été joint (nom introuvable, connexion refusée) :
 *    le message n'est PAS parti ;
 *  - délai dépassé, connexion coupée, erreur 5xx : on ne sait pas — le message
 *    a pu être accepté. Le renvoyer risquerait un doublon.
 */

export interface SendResult {
  ok: boolean;
  /** Texte d'erreur pour le journal des alertes (jamais affiché tel quel pour les Opportunités) */
  error?: string;
  /** Code HTTP quand le service a répondu */
  status?: number;
  /** Attente demandée par le service sur un 429, en millisecondes */
  retryAfterMs?: number;
  /** Issue inconnue : le message a pu être accepté */
  uncertain?: boolean;
}

/** Attente demandée sur un 429 : corps JSON (Discord `retry_after`, Telegram `parameters.retry_after`) ou en-tête, en secondes. */
export function retryAfterMs(body: string, header: string | null): number | undefined {
  let seconds: unknown;
  try {
    const json = JSON.parse(body) as { retry_after?: unknown; parameters?: { retry_after?: unknown } };
    seconds = json.retry_after ?? json.parameters?.retry_after;
  } catch {
    // corps non JSON : l'en-tête fait foi
  }
  if (typeof seconds !== "number") seconds = header === null || header === "" ? NaN : Number(header);
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0
    ? Math.ceil(seconds * 1000)
    : undefined;
}

/** Réponse HTTP du service en issue d'envoi. */
export function fromResponse(status: number, body: string, retryAfter: string | null): SendResult {
  if (status >= 200 && status < 300) return { ok: true, status };
  return {
    ok: false,
    status,
    error: `HTTP ${status}: ${body.slice(0, 200)}`,
    ...(status === 429 ? { retryAfterMs: retryAfterMs(body, retryAfter) } : {}),
    ...(status >= 500 ? { uncertain: true } : {}),
  };
}

/** Le service n'a jamais été joint : la requête n'est pas partie. */
const NEVER_SENT = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH"]);

/** Exception de `fetch` en issue d'envoi : sûre de ne pas être partie seulement si la connexion n'a pas eu lieu. */
export function fromError(e: unknown): SendResult {
  const code = (e as { cause?: { code?: unknown } })?.cause?.code;
  const error = e instanceof Error ? e.message : String(e);
  return { ok: false, error, uncertain: !(typeof code === "string" && NEVER_SENT.has(code)) };
}
