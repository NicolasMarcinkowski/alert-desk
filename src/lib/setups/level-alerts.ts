/**
 * Alertes de niveaux des setups — mapping PUR (aucune I/O).
 *
 * Pour chaque setup ouvert, le scanner maintient des règles d'alerte prix
 * natives (PRICE_ABOVE/BELOW) sur les niveaux à surveiller : le moteur les
 * évalue sur CHAQUE tick websocket → notification à la seconde, là où le
 * scanner ne repasse qu'en fin de séance. Le scanner crée/supprime ces règles
 * par réconciliation (marqueur `managedBy: "setups"` dans params).
 *
 * Quels niveaux selon l'état :
 *  - SIGNALED + level_cross : le niveau d'ENTRÉE (le franchissement est
 *    l'événement à saisir) — stop/target n'ont de sens qu'une fois en position ;
 *  - SIGNALED + signal_close : stop + target1 (la position est modélisée dès
 *    la clôture du signal) ;
 *  - SIGNALED + next_open : rien (l'entrée est l'ouverture du lendemain —
 *    stop/target1 s'arment au passage en ACTIVE) ;
 *  - ACTIVE : stop + target1.
 *
 * NB : pour S5 (sortie Connors), target1 est la SMA5 figée au signal — la
 * sortie réelle est mobile ; l'alerte est une approximation utile, la mesure
 * d'issue fait foi.
 */

export type LevelRole = "entry" | "stop" | "target1";

export interface DesiredLevelAlert {
  role: LevelRole;
  type: "PRICE_ABOVE" | "PRICE_BELOW";
  threshold: number;
}

export interface LevelAlertInput {
  direction: "CALL" | "PUT";
  state: string; // SIGNALED | ACTIVE (les autres états ne gardent aucune alerte)
  entryMode: string;
  entry: number;
  stop: number;
  target1: number;
}

export function desiredLevelAlerts(setup: LevelAlertInput): DesiredLevelAlert[] {
  const up = setup.direction === "CALL";
  const stopAlert: DesiredLevelAlert = {
    role: "stop",
    type: up ? "PRICE_BELOW" : "PRICE_ABOVE",
    threshold: setup.stop,
  };
  const targetAlert: DesiredLevelAlert = {
    role: "target1",
    type: up ? "PRICE_ABOVE" : "PRICE_BELOW",
    threshold: setup.target1,
  };

  if (setup.state === "ACTIVE") return [stopAlert, targetAlert];
  if (setup.state !== "SIGNALED") return [];

  switch (setup.entryMode) {
    case "level_cross":
      return [
        {
          role: "entry",
          type: up ? "PRICE_ABOVE" : "PRICE_BELOW",
          threshold: setup.entry,
        },
      ];
    case "signal_close":
      return [stopAlert, targetAlert];
    default:
      // next_open : l'entrée est l'ouverture du lendemain, rien à surveiller
      return [];
  }
}
