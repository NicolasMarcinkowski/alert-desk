/* Pour les essais de routes hors de Next : remplace le seul module `@/lib/auth`
 * (Auth.js, qui exige `next/headers`). Il ne sert qu'à `requireSession` ; les
 * routes admin et cron s'authentifient par jeton (`validateAuthToken`), qui
 * reste celui du dépôt. La session rendue est celle que l'essai pose dans
 * `globalThis.__testSession` (null par défaut : non connecté).
 * À passer APRÈS alias-loader.mjs sur la ligne de commande : Node applique le
 * dernier --loader en premier. */
export function resolve(specifier, context, next) {
  if (specifier === "@/lib/auth") {
    return {
      url: "data:text/javascript,export const auth = async () => globalThis.__testSession ?? null;",
      shortCircuit: true,
    };
  }
  return next(specifier, context);
}
