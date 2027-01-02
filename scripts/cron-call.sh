#!/bin/sh
# ─────────────────────────────────────────────────────────────
# Appelle une route cron d'Alert Desk. Lancé par le conteneur planificateur
# (infra/scheduler) ; utilisable aussi à la main depuis le NAS.
#
# Le secret vient de la variable CRON_SECRET, sinon du .env du dossier de
# déploiement. Il est passé à curl par l'entrée standard : il n'apparaît ni
# dans la crontab ni dans la liste des processus.
#
# Usage : cron-call.sh intraday|setups|nightly
#         cron-call.sh backup exit=<code de sortie de backup.sh>
#
# Config par variables d'env (défauts = à la main sur le NAS) :
#   ALERT_DESK_DIR  dossier de déploiement   (déf. /volume1/docker/alert-desk)
#   ALERT_DESK_URL  adresse de l'app         (déf. http://127.0.0.1:3020)
#   LOG_DIR         dossier du journal       (déf. $ALERT_DESK_DIR/logs)
# ─────────────────────────────────────────────────────────────
set -eu

JOB="${1:-}"
QUERY="${2:-}"
case "$JOB" in
  intraday | setups | nightly) QUERY="" ;;
  backup)
    case "$QUERY" in
      exit=[0-9] | exit=[0-9][0-9] | exit=[0-9][0-9][0-9]) ;;
      *) QUERY="exit=999" ;;
    esac
    ;;
  *)
    echo "usage: $0 intraday|setups|nightly|backup [exit=N]" >&2
    exit 2
    ;;
esac

DIR="${ALERT_DESK_DIR:-/volume1/docker/alert-desk}"
URL="${ALERT_DESK_URL:-http://127.0.0.1:3020}"
LOG_DIR="${LOG_DIR:-$DIR/logs}"
LOG="$LOG_DIR/cron.log"
mkdir -p "$LOG_DIR"

SECRET="${CRON_SECRET:-}"
if [ -z "$SECRET" ] && [ -r "$DIR/.env" ]; then
  SECRET="$(sed -n 's/^CRON_SECRET=//p' "$DIR/.env" | head -n 1 | tr -d '"\r')"
fi
if [ -z "$SECRET" ]; then
  echo "$(date '+%F %T') $JOB ÉCHEC : CRON_SECRET introuvable" >> "$LOG"
  exit 3
fi

BODY="$(mktemp)"
trap 'rm -f "$BODY"' EXIT
START="$(date +%s)"
CODE="$(printf 'header = "Authorization: Bearer %s"\n' "$SECRET" |
  curl -sS -K - -m 1500 -o "$BODY" -w '%{http_code}' "$URL/api/cron/$JOB${QUERY:+?$QUERY}" 2>> "$LOG")" || CODE="000"
DURATION=$(($(date +%s) - START))

# Une ligne par appel, réponse tronquée (les routes cron ne renvoient aucun secret).
echo "$(date '+%F %T') $JOB HTTP $CODE ${DURATION}s $(head -c 400 "$BODY" | tr '\n' ' ')" >> "$LOG"

# Journal borné.
if [ "$(wc -l < "$LOG")" -gt 5000 ]; then
  tail -n 2500 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi

[ "$CODE" = "200" ]
