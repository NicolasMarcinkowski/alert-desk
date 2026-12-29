/**
 * Idées IA — état réel de chaque fournisseur avant l'ouverture (PUR, aucune I/O).
 *
 * Trois choses distinctes, jamais confondues à l'écran :
 *  - l'inscription de l'utilisateur (reçoit-il les alertes d'entrée ?) ;
 *  - l'état de chaque fournisseur : par quelle voie il est appelé, le lanceur
 *    donne-t-il signe de vie, sa ligne de commande est-elle connectée ;
 *  - le résultat du dernier passage : analyse faite ou non, idées retenues ou non.
 *
 * Une seule voie par fournisseur, fixée par la configuration et jamais par un
 * échec : Claude passe par l'API si `ANTHROPIC_API_KEY` existe, sinon par le
 * lanceur sur abonnement ; Codex toujours par le lanceur. Un passage en échec
 * sur abonnement n'est donc jamais rejoué sur une API payante.
 *
 * Un contact du lanceur prouve qu'il tourne, pas qu'un modèle peut répondre :
 * seule une analyse aboutie le prouve.
 *
 * Contrôlé dans test/checks/check-ideas-status.ts.
 */

import { nyDay, nyMinute, SESSION_OPEN_MINUTE } from "@/lib/marketdata/ny-time";
import { isTradingDay } from "./calendar";
import { IDEA_PROVIDERS, PROVIDER_LABELS, type IdeaProvider } from "./providers";

/** 7 h 30 à New York : les clôtures de la veille sont complètes, le brief part à 8 h 45. */
export const IDEAS_MINUTE = 450;
/** Essais par jour et par fournisseur, comptés en base : un redémarrage ne les remet pas à zéro. */
export const MAX_ATTEMPTS_PER_DAY = 3;
/** Un essai réservé qui n'a rien rapporté après ce délai est tenu pour abandonné (appel borné à 5 min). */
export const CLAIM_TTL_MS = 10 * 60_000;
/**
 * Le lanceur consulte l'app toutes les 5 minutes, plus la durée de ses appels
 * (5 min au plus par fournisseur) : au-delà de 16 minutes de silence, le contact est perdu.
 */
export const CONTACT_MAX_SILENCE_MS = 16 * 60_000;

const MINUTE_MS = 60_000;

// ── Créneau ──────────────────────────────────────────────────

/** Créneau du passage : jours de semaine, de 7 h 30 à l'ouverture de New York. */
export function inWindow(now: number): boolean {
  const minute = nyMinute(now);
  return isTradingDay(nyDay(now)) && minute >= IDEAS_MINUTE && minute < SESSION_OPEN_MINUTE;
}

/** L'instant du même jour new-yorkais où l'horloge de New York marque `minute`. */
function atNyMinute(ms: number, minute: number): number {
  let t = Math.floor(ms / MINUTE_MS) * MINUTE_MS;
  // Deux ajustements : un changement d'heure entre les deux instants décale le premier d'une heure
  t += (minute - nyMinute(t)) * MINUTE_MS;
  t += (minute - nyMinute(t)) * MINUTE_MS;
  return t;
}

export interface IdeasWindow {
  start: number;
  end: number;
  /** Le créneau est ouvert à l'instant demandé */
  open: boolean;
}

/** Créneau en cours, sinon le prochain. */
export function nextWindow(now: number): IdeasWindow {
  const length = (SESSION_OPEN_MINUTE - IDEAS_MINUTE) * MINUTE_MS;
  let start = atNyMinute(now, IDEAS_MINUTE);
  if (isTradingDay(nyDay(start)) && now < start + length) {
    return { start, end: start + length, open: now >= start };
  }
  for (let i = 0; i < 7; i++) {
    start = atNyMinute(start + 24 * 60 * MINUTE_MS, IDEAS_MINUTE);
    if (isTradingDay(nyDay(start))) break;
  }
  return { start, end: start + length, open: false };
}

const PARIS_DAY = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  weekday: "long",
  day: "numeric",
  month: "long",
});
const PARIS_HM = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  hourCycle: "h23",
  hour: "numeric",
  minute: "2-digit",
});

/** « 13 h 30 », heure de Paris. */
export function parisTime(ms: number): string {
  const parts = PARIS_HM.formatToParts(ms);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${Number(part("hour"))} h ${part("minute")}`;
}

/**
 * Le créneau dit à l'heure de Paris. L'écart avec New York n'est pas constant :
 * 13 h 30 – 15 h 30 d'ordinaire, 12 h 30 – 14 h 30 les semaines de mars et de
 * fin octobre où un seul des deux pays a changé d'heure.
 */
export function windowLabel(window: IdeasWindow): string {
  if (window.open) return `en cours jusqu'à ${parisTime(window.end)}, heure de Paris`;
  return `${PARIS_DAY.format(window.start)}, de ${parisTime(window.start)} à ${parisTime(window.end)}, heure de Paris`;
}

// ── Échecs ───────────────────────────────────────────────────

export type FailureKind =
  /** Refus explicite du service : limite d'usage atteinte */
  | "limit"
  /** Plus de crédits supplémentaires sur le compte, sans refus de limite */
  | "credits"
  /** Accès refusé par le service (compte, droits) */
  | "denied"
  /** Connexion absente ou expirée */
  | "auth"
  | "timeout"
  /** Ligne de commande absente, service injoignable */
  | "unavailable"
  /** Réponse illisible ou hors schéma */
  | "format"
  | "other";

const FAILURE_PATTERNS: [FailureKind, RegExp][] = [
  // L'ordre compte : « usage limit … purchase more credits » est d'abord un refus de limite
  ["limit", /usage limit|limit reached|hit your limit|rate limit|limite de débit|session limit|weekly limit|hour limit|too many requests|\b429\b/i],
  ["credits", /credit|billing|payment|insufficient.quota|extra usage/i],
  ["limit", /quota/i],
  ["auth", /not logged in|\/login|log ?in again|login required|sign in|unauthori[sz]ed|unauthenticated|\b401\b|authenticat|api key|oauth|token.{0,20}expir|expir.{0,20}token|refresh token|credentials|clé \w+ refusée/i],
  ["denied", /\b403\b|forbidden|access denied|permission|not allowed|not permitted|suspended|disabled|deactivated|banned/i],
  ["timeout", /interrompu|timed? ?out|timeout|délai/i],
  ["unavailable", /introuvable|non lancé|enoent|injoignable|unreachable|overloaded|unavailable|\b5\d\d\b|connection|network|econn|enotfound|eai_again|fetch failed|socket/i],
  ["format", /illisible|non conforme|incompl[eè]te|sch[eé]ma|json|parse/i],
];

/** Nature d'un échec d'après le message du fournisseur. Le message lui-même n'est jamais affiché. */
export function classifyFailure(error: string | null | undefined): FailureKind {
  if (!error) return "other";
  return FAILURE_PATTERNS.find(([, pattern]) => pattern.test(error))?.[0] ?? "other";
}

/** Un nouvel essai le même jour a-t-il un sens ? Jamais après un refus du service ou faute de crédits. */
export const RETRYABLE: Record<FailureKind, boolean> = {
  limit: false,
  credits: false,
  denied: false,
  auth: true,
  timeout: true,
  unavailable: true,
  format: true,
  other: true,
};

export const FAILURE_LABELS: Record<FailureKind, string> = {
  limit: "limite d'usage atteinte, le service a refusé la demande",
  credits: "plus de crédits supplémentaires sur le compte",
  denied: "accès refusé par le service",
  auth: "connexion absente ou expirée",
  timeout: "pas de réponse dans le délai",
  unavailable: "service ou ligne de commande indisponible",
  format: "réponse illisible ou hors format",
  other: "échec sans motif reconnu",
};

// ── Un passage est-il à faire ? ──────────────────────────────

export type RunStatus = "PENDING" | "DONE" | "REFUSED" | "ERROR";

export interface RunFacts {
  /** Jour de bourse du passage (yyyy-mm-dd, New York) */
  day: string;
  status: RunStatus;
  /** Début du dernier essai (epoch ms) */
  startedAt: number;
  attempts: number;
  error: string | null;
  proposed: number;
  kept: number;
  model: string;
}

export type IdeasRoute = "api" | "runner";

/** Voie d'appel d'un fournisseur : fixée par la configuration, jamais par un échec. */
export function routeOf(provider: IdeaProvider, apiKey: boolean): IdeasRoute {
  return provider === "claude" && apiKey ? "api" : "runner";
}

export type RunDecision =
  | { next: "claim"; detail: string }
  | { next: "wait" | "stop"; code: "running" | "done" | "blocked" | "exhausted"; detail: string };

/** Que faire du passage du jour : le reprendre, attendre, ou s'arrêter là. */
export function runDecision(
  run: Pick<RunFacts, "status" | "startedAt" | "attempts" | "error"> | null,
  now: number
): RunDecision {
  if (!run) return { next: "claim", detail: "passage à faire" };
  if (run.status === "DONE" || run.status === "REFUSED") {
    return { next: "stop", code: "done", detail: "passage déjà fait aujourd'hui" };
  }
  const stale = run.status === "PENDING" && now - run.startedAt >= CLAIM_TTL_MS;
  if (run.status === "PENDING" && !stale) {
    return { next: "wait", code: "running", detail: "passage en cours" };
  }
  if (run.status === "ERROR" && !RETRYABLE[classifyFailure(run.error)]) {
    return {
      next: "stop",
      code: "blocked",
      detail: `${FAILURE_LABELS[classifyFailure(run.error)]} : aucun nouvel essai aujourd'hui`,
    };
  }
  if (run.attempts >= MAX_ATTEMPTS_PER_DAY) {
    return {
      next: "stop",
      code: "exhausted",
      detail: `${MAX_ATTEMPTS_PER_DAY} essais déjà faits aujourd'hui`,
    };
  }
  return {
    next: "claim",
    detail: stale ? "passage resté sans réponse, à relancer" : "passage en échec, à relancer",
  };
}

export const OUTSIDE_WINDOW = "hors créneau (jours de semaine, de 7 h 30 à 9 h 30 à New York)";
export const NO_SUBSCRIBER = "aucun utilisateur n'a activé les idées IA";

/** Réponse à la consultation du lanceur : un passage de ce fournisseur est-il à faire maintenant ? */
export function dueDecision(input: {
  now: number;
  provider: IdeaProvider;
  /** Qui demande : le lanceur sur abonnement ou le mode API de l'app */
  caller: IdeasRoute;
  apiKey: boolean;
  subscribers: number;
  /** Passage du jour de bourse en cours, s'il existe */
  run: Pick<RunFacts, "status" | "startedAt" | "attempts" | "error"> | null;
}): { due: boolean; detail: string } {
  if (!inWindow(input.now)) return { due: false, detail: OUTSIDE_WINDOW };
  if (input.subscribers === 0) return { due: false, detail: NO_SUBSCRIBER };
  if (routeOf(input.provider, input.apiKey) !== input.caller) {
    return {
      due: false,
      detail:
        input.caller === "runner"
          ? `${PROVIDER_LABELS[input.provider]} passe par la clé d'API du serveur : le lanceur ne l'appelle pas`
          : `${PROVIDER_LABELS[input.provider]} passe par le lanceur sur abonnement : l'API n'est pas appelée`,
    };
  }
  const decision = runDecision(input.run, input.now);
  return { due: decision.next === "claim", detail: decision.detail };
}

// ── État affiché ─────────────────────────────────────────────

/** Dernier signe de vie du lanceur pour un fournisseur. */
export interface RunnerContact {
  lastSeenAt: number;
  /** Connexion de la ligne de commande d'après sa propre commande d'état ; null si le lanceur ne l'a pas dit */
  login: boolean | null;
  loginCheckedAt: number | null;
  /** Fournisseurs que ce lanceur dit servir (`AI_PROVIDERS`) ; null s'il ne l'a pas dit */
  serves: IdeaProvider[] | null;
}

/** Une vérification de connexion plus vieille n'apprend plus rien. */
const LOGIN_MAX_AGE_MS = 24 * 3_600_000;

/**
 * Ce que le lanceur déclare de lui-même en consultant l'app, lu strictement :
 * un oui/non, une date plausible, une liste de fournisseurs connus. Rien
 * d'autre n'est gardé — ni texte libre, ni compte, ni message d'erreur.
 */
export function parseRunnerDeclaration(
  value: unknown,
  now: number
): Pick<RunnerContact, "login" | "loginCheckedAt" | "serves"> {
  const v = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const login = typeof v.login === "boolean" ? v.login : null;
  const checked = typeof v.loginCheckedAt === "string" ? Date.parse(v.loginCheckedAt) : NaN;
  const plausible = Number.isFinite(checked) && checked <= now + 5 * MINUTE_MS && checked >= now - LOGIN_MAX_AGE_MS;
  const serves = Array.isArray(v.providers)
    ? IDEA_PROVIDERS.filter((p) => (v.providers as unknown[]).includes(p))
    : null;
  return {
    // Une connexion dont on ignore quand elle a été vérifiée n'est pas un fait
    login: plausible ? login : null,
    loginCheckedAt: plausible && login !== null ? checked : null,
    serves,
  };
}

export interface IdeasFacts {
  /** `ANTHROPIC_API_KEY` présente sur le serveur */
  apiKey: boolean;
  /** Utilisateurs inscrits aux idées IA */
  subscribers: number;
  contacts: Partial<Record<IdeaProvider, RunnerContact>>;
  /** Dernier passage de chaque fournisseur, quel que soit son résultat */
  lastRuns: Partial<Record<IdeaProvider, RunFacts>>;
  /** Dernière analyse aboutie de chaque fournisseur */
  lastSuccess: Partial<Record<IdeaProvider, RunFacts>>;
}

/** Un passage tel qu'il s'affiche : la nature de l'échec, jamais le message du fournisseur. */
export type RunView = Omit<RunFacts, "error"> & { failure: FailureKind | null };

function runView(run: RunFacts | null): RunView | null {
  if (!run) return null;
  const { error, ...rest } = run;
  return { ...rest, failure: run.status === "ERROR" ? classifyFailure(error) : null };
}

export type ProviderCode =
  | "off"
  | "disabled"
  | "lost"
  | "login"
  | "no_subscriber"
  | "running"
  | "done"
  | "declined"
  | "blocked"
  | "failed"
  | "ready";

export interface ProviderState {
  provider: IdeaProvider;
  label: string;
  route: IdeasRoute | "none";
  /** Abonnement ou clé d'API : dit qui paie l'appel */
  routeLabel: string;
  code: ProviderCode;
  tone: "accent" | "warn" | "mute";
  title: string;
  /** Appelé chaque matin dès qu'un utilisateur est inscrit */
  solicited: boolean;
  /** Dernière consultation de l'app par le lanceur (voie abonnement) */
  contact: { at: number; fresh: boolean } | null;
  /** Connexion de la ligne de commande (voie abonnement) */
  login: { state: "ok" | "ko" | "unknown"; checkedAt: number | null } | null;
  /** Passage du jour de bourse en cours */
  today: RunView | null;
  lastRun: RunView | null;
  lastSuccess: RunView | null;
  /** Ce que le dernier passage a donné — « aucune analyse » n'est pas « aucune idée retenue » */
  result: string;
  /** Ce que la dernière analyse aboutie a donné, quand ce n'est pas le dernier passage */
  successResult: string | null;
  /** Geste utile, s'il y en a un */
  action: string | null;
}

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? "s" : ""}`;

/** Ce qu'un passage a donné, sans jamais montrer le message brut du fournisseur. */
export function runResult(run: RunFacts | null, now: number): string {
  if (!run) return "Aucune analyse effectuée à ce jour.";
  if (run.status === "DONE") {
    if (run.proposed === 0) return "Analyse faite : le modèle n'a proposé aucune idée.";
    return run.kept === 0
      ? `Analyse faite : ${plural(run.proposed, "idée")} ${run.proposed > 1 ? "proposées" : "proposée"}, aucune retenue par les contrôles.`
      : `Analyse faite : ${plural(run.proposed, "idée")} ${run.proposed > 1 ? "proposées" : "proposée"}, ${run.kept} ${run.kept > 1 ? "retenues" : "retenue"}.`;
  }
  if (run.status === "REFUSED") return "Aucune analyse : le modèle a décliné la demande.";
  if (run.status === "PENDING") {
    return now - run.startedAt < CLAIM_TTL_MS
      ? "Analyse en cours."
      : "Aucune analyse effectuée : l'essai est resté sans réponse.";
  }
  return `Aucune analyse effectuée : ${FAILURE_LABELS[classifyFailure(run.error)]} (essai ${run.attempts} sur ${MAX_ATTEMPTS_PER_DAY}).`;
}

const LOGS = "docker compose -f docker-compose.prod.yaml -f infra/ai-runner/compose.yaml logs --tail 30 ai-runner";

const JOURNAL: Record<IdeasRoute, string> = {
  runner: `Journaux du lanceur sur le NAS : ${LOGS}`,
  api: "Journaux de l'application : lignes [ideas].",
};

/** Le mode API ne rejoue pas seul un appel facturé ; le lanceur réessaie dans le créneau. */
const RETRY: Record<IdeasRoute, string> = {
  runner: `Nouvel essai automatique dans le créneau, ${MAX_ATTEMPTS_PER_DAY} par jour au plus.`,
  api: "Pas de nouvel essai automatique en mode API : relancer à la main (POST /api/admin/ideas) ou attendre le prochain créneau.",
};

function failureAction(kind: FailureKind, provider: IdeaProvider, route: IdeasRoute): string {
  switch (kind) {
    case "limit":
      return "Rien à faire aujourd'hui : reprise au prochain créneau si la limite est levée.";
    case "credits":
      return "Aucun achat n'est fait automatiquement. Vérifier l'usage du compte chez le fournisseur ; reprise au prochain créneau.";
    case "denied":
      return "Vérifier le compte chez le fournisseur avant le prochain créneau.";
    case "auth":
      return loginAction(provider, route);
    case "timeout":
    case "unavailable":
    case "format":
      return RETRY[route];
    default:
      return JOURNAL[route];
  }
}

function loginAction(provider: IdeaProvider, route: IdeasRoute): string {
  if (route === "api") return "Vérifier ANTHROPIC_API_KEY dans le .env du serveur.";
  return provider === "claude"
    ? "Refaire « claude setup-token » et remplacer CLAUDE_CODE_OAUTH_TOKEN dans ai-runner.env."
    : "Reconnecter Codex sur le NAS : run --rm ai-runner codex-login (infra/ai-runner/README.md).";
}

const TITLES: Record<ProviderCode, [ProviderState["tone"], string]> = {
  off: ["mute", "Non branché"],
  disabled: ["mute", "Désactivé sur le lanceur"],
  lost: ["warn", "Contact perdu"],
  login: ["warn", "Connexion à refaire"],
  no_subscriber: ["mute", "Aucun inscrit"],
  running: ["accent", "Analyse en cours"],
  done: ["accent", "Analyse du jour faite"],
  declined: ["warn", "Demande déclinée"],
  blocked: ["warn", "Arrêté pour aujourd'hui"],
  failed: ["warn", "Échec, nouvel essai prévu"],
  ready: ["accent", "En attente du créneau"],
};

/** État de chaque fournisseur, dans l'ordre de `IDEA_PROVIDERS`. */
export function providerStates(facts: IdeasFacts, now: number): ProviderState[] {
  const today = nyDay(now);
  const contacts = Object.values(facts.contacts).filter((c): c is RunnerContact => Boolean(c));
  // Le lanceur le plus récemment vu dit quels fournisseurs il sert
  const latest = contacts.reduce<RunnerContact | null>(
    (best, c) => (!best || c.lastSeenAt > best.lastSeenAt ? c : best),
    null
  );
  const runnerAlive = latest !== null && now - latest.lastSeenAt <= CONTACT_MAX_SILENCE_MS;

  return IDEA_PROVIDERS.map((provider) => {
    const label = PROVIDER_LABELS[provider];
    const contact = facts.contacts[provider] ?? null;
    const lastRun = facts.lastRuns[provider] ?? null;
    const lastSuccess = facts.lastSuccess[provider] ?? null;
    const todayRun = lastRun && lastRun.day === today ? lastRun : null;
    const viaApi = routeOf(provider, facts.apiKey) === "api";
    const fresh = contact !== null && now - contact.lastSeenAt <= CONTACT_MAX_SILENCE_MS;
    // Un lanceur vivant qui ne cite pas ce fournisseur : retiré de AI_PROVIDERS, choix à respecter
    const excluded =
      !fresh && runnerAlive && latest.serves !== null && !latest.serves.includes(provider);
    const route: ProviderState["route"] = viaApi ? "api" : contact || excluded ? "runner" : "none";
    const decision = todayRun ? runDecision(todayRun, now) : null;

    let code: ProviderCode;
    if (decision?.next === "wait") code = "running";
    else if (todayRun?.status === "DONE") code = "done";
    else if (todayRun?.status === "REFUSED") code = "declined";
    else if (route === "none") code = "off";
    else if (!viaApi && excluded) code = "disabled";
    else if (!viaApi && !fresh) code = "lost";
    else if (!viaApi && contact?.login === false) code = "login";
    else if (facts.subscribers === 0) code = "no_subscriber";
    else if (decision?.next === "stop") code = "blocked";
    else if (decision?.next === "claim") code = "failed";
    else code = "ready";

    const failure = todayRun?.status === "ERROR" ? classifyFailure(todayRun.error) : null;
    let [tone, title] = TITLES[code];
    if (code === "ready" && !viaApi && contact?.login !== true) {
      // En contact, mais rien ne dit que la ligne de commande est connectée
      tone = "mute";
      title = "En contact, connexion non vérifiée";
    } else if (code === "ready" && inWindow(now)) {
      title = "Passage attendu dans ce créneau";
    }

    let action: string | null = null;
    if (code === "off") {
      action = runnerAlive
        ? `Le lanceur n'interroge pas l'application pour ${label} : ajouter « ${provider} » à AI_PROVIDERS dans ai-runner.env, puis redéployer.`
        : "Mettre le lanceur en service (infra/ai-runner/README.md) ; sans lui ni clé d'API, aucun modèle n'est appelé.";
    } else if (code === "lost") {
      action = `Vérifier le conteneur ai-runner sur le NAS : ${LOGS}`;
    } else if (code === "login") {
      action = loginAction(provider, "runner");
    } else if (code === "no_subscriber") {
      action = "Cocher « Idées IA à l'essai » dans Réglages › Notifications : sans inscrit, aucun modèle n'est appelé.";
    } else if (code === "blocked" || code === "failed") {
      const routeNow: IdeasRoute = viaApi ? "api" : "runner";
      if (decision?.next === "stop" && decision.code === "exhausted") {
        action = `${MAX_ATTEMPTS_PER_DAY} essais déjà faits aujourd'hui : reprise au prochain créneau. ${JOURNAL[routeNow]}`;
      } else if (failure !== null && (!RETRYABLE[failure] || failure === "auth" || failure === "other")) {
        action = failureAction(failure, provider, routeNow);
      } else {
        action = RETRY[routeNow];
      }
    }

    return {
      provider,
      label,
      route,
      routeLabel:
        route === "api"
          ? "clé d'API, facturée à l'usage"
          : route === "runner"
            ? "abonnement, par le lanceur du NAS"
            : "aucune voie d'appel",
      code,
      tone,
      title,
      solicited: route !== "none" && code !== "disabled",
      contact: viaApi || !contact ? null : { at: contact.lastSeenAt, fresh },
      login:
        viaApi || !contact
          ? null
          : {
              state: contact.login === null ? "unknown" : contact.login ? "ok" : "ko",
              checkedAt: contact.loginCheckedAt,
            },
      today: runView(todayRun),
      lastRun: runView(lastRun),
      lastSuccess: runView(lastSuccess),
      result: runResult(lastRun, now),
      successResult:
        lastSuccess && lastRun && lastSuccess.day !== lastRun.day ? runResult(lastSuccess, now) : null,
      action,
    };
  });
}
