#!/bin/sh
# ─────────────────────────────────────────────────────────────
# Sonde de santé Docker d'Alert Desk : localhost → 127.0.0.1 (à lancer sur le NAS).
#
# Dans l'image, localhost se résout d'abord en ::1 alors que Next n'écoute
# qu'en IPv4 : Docker affichait « unhealthy » sur un site qui répondait.
# Le Compose principal du NAS n'est pas livré par le workflow (il porte des
# réglages locaux) : ce script n'y change QUE l'adresse de la sonde, après
# sauvegarde, avec les mêmes fichiers Compose que deploy.yml (passerelle IBKR
# et lanceur IA compris s'ils sont en service).
#
# Depuis le poste, sans rien copier sur le NAS (status | apply | rollback) :
#   ssh <nas> 'cd /volume1/docker/alert-desk && sh -s status' < scripts/healthcheck-ipv4.sh
#
#   status     lecture seule : fichier, conteneur, derniers contrôles, révision de l'image
#   apply      sauvegarde, corrige, valide, recrée app, attend 3 contrôles réussis
#   rollback   remet la dernière sauvegarde (ou celle donnée en argument) et recrée app
#
# Seul le conteneur app est recréé (coupure de quelques secondes, migrations
# rejouées à vide). Config par variables d'env :
#   MAIN_COMPOSE   fichier Compose principal     (déf. docker-compose.prod.yaml)
#   APP_CONTAINER  nom du conteneur de l'app     (déf. alert-desk-app)
#   CHECKS         contrôles réussis attendus    (déf. 3)
#   WAIT_SECONDS   attente maximale              (déf. 240)
# ─────────────────────────────────────────────────────────────
set -eu

MAIN_COMPOSE="${MAIN_COMPOSE:-docker-compose.prod.yaml}"
APP_CONTAINER="${APP_CONTAINER:-alert-desk-app}"
CHECKS="${CHECKS:-3}"
WAIT_SECONDS="${WAIT_SECONDS:-240}"
POLL_SECONDS="${POLL_SECONDS:-5}"

OLD="http://localhost:3000/login"
NEW="http://127.0.0.1:3000/login"

# docker ne lit jamais l'entrée standard : le script peut lui-même y arriver (sh -s).
dk() { docker "$@" < /dev/null; }

count() { grep -c -F "$1" "$MAIN_COMPOSE" || true; }

inspect() { dk inspect --format "$1" "$APP_CONTAINER" 2>/dev/null || true; }

# Contrôles réussis d'affilée jusqu'au plus récent (Docker garde les 5 derniers, du plus ancien au plus récent).
streak() {
  ok=0
  for code in $(inspect '{{range .State.Health.Log}}{{.ExitCode}} {{end}}'); do
    if [ "$code" = 0 ]; then ok=$((ok + 1)); else ok=0; fi
  done
  echo "$ok"
}

status() {
  if [ "$(count "$OLD")" -gt 0 ]; then
    echo "[sonde] fichier : localhost (à corriger)"
  elif [ "$(count "$NEW")" -gt 0 ]; then
    echo "[sonde] fichier : 127.0.0.1"
  else
    echo "[sonde] fichier : sonde /login introuvable"
  fi
  state="$(inspect '{{.State.Health.Status}}')"
  if [ -z "$state" ]; then
    echo "[sonde] conteneur $APP_CONTAINER : absent ou sans sonde"
    return
  fi
  echo "[sonde] conteneur : $state · $(streak) contrôle(s) réussi(s) d'affilée · codes récents : $(inspect '{{range .State.Health.Log}}{{.ExitCode}} {{end}}')"
  echo "[sonde] sonde en service : $(inspect '{{json .Config.Healthcheck.Test}}')"
  echo "[sonde] révision de l'image : $(inspect '{{index .Config.Labels "org.opencontainers.image.revision"}}')"
}

recreate() {
  # --no-deps : seul app est recréé, la base et les autres services ne sont pas touchés.
  dk compose "$@" up -d --no-deps app
  waited=0
  while [ "$waited" -le "$WAIT_SECONDS" ]; do
    if [ "$(inspect '{{.State.Health.Status}}')" = healthy ] && [ "$(streak)" -ge "$CHECKS" ]; then
      echo "[sonde] OK : healthy sur $CHECKS contrôles d'affilée"
      return 0
    fi
    sleep "$POLL_SECONDS"
    waited=$((waited + POLL_SECONDS))
  done
  echo "[sonde] pas $CHECKS contrôles réussis en ${WAIT_SECONDS} s" >&2
  status >&2
  return 1
}

# Tout le travail est dans une fonction : le shell lit le script en entier avant d'agir,
# même s'il le reçoit par son entrée standard ou si la copie est tronquée.
main() {
  MODE="${1:-status}"
  CHOSEN_BACKUP="${2:-}"

  if [ ! -f "$MAIN_COMPOSE" ]; then
    echo "[sonde] $MAIN_COMPOSE introuvable — lance le script depuis le dossier du Compose" >&2
    exit 2
  fi

  # Mêmes fichiers que le workflow : sans eux, app perdrait les volumes de la passerelle.
  set -- -f "$MAIN_COMPOSE"
  if [ -f ibkr.env ]; then set -- "$@" -f infra/ibkr/compose.yaml; fi
  if [ -f ai-runner.env ]; then set -- "$@" -f infra/ai-runner/compose.yaml; fi

  case "$MODE" in
    status)
      status
      ;;

    apply)
      olds="$(count "$OLD")"
      if [ "$olds" -gt 1 ]; then
        echo "[sonde] $olds lignes en localhost dans $MAIN_COMPOSE : cas imprévu, rien n'est modifié" >&2
        exit 3
      fi
      if [ "$olds" -eq 0 ] && [ "$(count "$NEW")" -eq 0 ]; then
        echo "[sonde] sonde /login introuvable dans $MAIN_COMPOSE : rien n'est modifié" >&2
        exit 3
      fi
      if ! dk compose "$@" config --quiet; then
        echo "[sonde] Compose refuse déjà le fichier actuel : rien n'est modifié" >&2
        exit 1
      fi
      if [ "$olds" -eq 1 ]; then
        BACKUP="$MAIN_COMPOSE.bak-$(date +%Y%m%d-%H%M%S)"
        cp -p "$MAIN_COMPOSE" "$BACKUP"
        sed "s#$OLD#$NEW#" "$BACKUP" > "$MAIN_COMPOSE.tmp"
        # Une seule ligne doit différer : une ancienne, une nouvelle.
        changed="$(diff "$BACKUP" "$MAIN_COMPOSE.tmp" | grep -c '^[<>]' || true)"
        if [ "$changed" -ne 2 ]; then
          rm -f "$MAIN_COMPOSE.tmp"
          echo "[sonde] correction inattendue ($changed lignes) : rien n'est modifié" >&2
          exit 3
        fi
        # cat plutôt que mv : le fichier garde son propriétaire et ses droits.
        cat "$MAIN_COMPOSE.tmp" > "$MAIN_COMPOSE"
        rm -f "$MAIN_COMPOSE.tmp"
        if ! dk compose "$@" config --quiet; then
          cat "$BACKUP" > "$MAIN_COMPOSE"
          echo "[sonde] Compose refuse le fichier corrigé : sauvegarde remise, rien n'est relancé" >&2
          exit 1
        fi
        echo "[sonde] $MAIN_COMPOSE corrigé — sauvegarde : $BACKUP"
      else
        echo "[sonde] $MAIN_COMPOSE déjà en 127.0.0.1 — vérification du conteneur"
      fi
      recreate "$@" || {
        echo "[sonde] retour arrière : relancer ce script avec rollback" >&2
        exit 1
      }
      ;;

    rollback)
      BACKUP="$CHOSEN_BACKUP"
      if [ -z "$BACKUP" ]; then
        # Horodatage dans le nom : le tri alphabétique donne la plus récente.
        BACKUP="$(ls -1 "$MAIN_COMPOSE".bak-* 2>/dev/null | sort | tail -n 1)"
      fi
      if [ -z "$BACKUP" ] || [ ! -f "$BACKUP" ]; then
        echo "[sonde] aucune sauvegarde $MAIN_COMPOSE.bak-* : rien n'est modifié" >&2
        exit 2
      fi
      cat "$BACKUP" > "$MAIN_COMPOSE"
      echo "[sonde] $BACKUP remis en place"
      dk compose "$@" config --quiet
      dk compose "$@" up -d --no-deps app
      status
      ;;

    *)
      echo "usage: healthcheck-ipv4.sh [status|apply|rollback [sauvegarde]]" >&2
      exit 2
      ;;
  esac
}

main "$@"
