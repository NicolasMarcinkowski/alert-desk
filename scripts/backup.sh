#!/bin/sh
# ─────────────────────────────────────────────────────────────
# Sauvegarde Postgres d'Alert Desk. Lancée chaque nuit par le conteneur
# planificateur (infra/scheduler) ; utilisable aussi à la main depuis le NAS.
#
# Dump au format custom (-Fc, restaurable finement par pg_restore) compressé,
# vérifié, avec rotation. Les données irremplaçables (annotations du journal,
# ordres saisis manuellement) ne vivent QUE dans Postgres : sans ce backup,
# une panne de disque = perte totale.
#
# Config par variables d'env (défauts = prod NAS) :
#   DB_CONTAINER   nom du conteneur Postgres      (déf. alert-desk-db)
#   DB_HOST        si défini : pg_dump par le réseau vers cet hôte, mot de
#                  passe dans PGPASSWORD (cas du conteneur planificateur)
#   BACKUP_DIR     dossier de destination         (déf. /volume1/backups/alert-desk)
#   RETENTION_DAYS suppression au-delà de N jours  (déf. 30)
#   POSTGRES_USER / POSTGRES_DB : lus depuis ./.env s'il existe, sinon l'env.
#
# À la main depuis le NAS :
#   cd /volume1/docker/alert-desk && BACKUP_DIR=./backups sh scripts/backup.sh
# ─────────────────────────────────────────────────────────────
set -eu
umask 077

# Charge POSTGRES_* depuis le .env du compose s'il est présent.
if [ -f ./.env ]; then
  # shellcheck disable=SC1091
  . ./.env
fi

DB_CONTAINER="${DB_CONTAINER:-alert-desk-db}"
BACKUP_DIR="${BACKUP_DIR:-/volume1/backups/alert-desk}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"

: "${POSTGRES_USER:?POSTGRES_USER manquant (env ou .env)}"
: "${POSTGRES_DB:?POSTGRES_DB manquant (env ou .env)}"

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d_%H%M%S)"
FILE="$BACKUP_DIR/alert-desk_${STAMP}.dump.gz"

# Le dump passe par un fichier provisoire : un pg_dump interrompu ne doit pas
# laisser une archive tronquée qui passerait pour valide.
PART="$FILE.part"
dump() {
  if [ -n "${DB_HOST:-}" ]; then
    pg_dump -Fc -h "$DB_HOST" -U "$POSTGRES_USER" "$POSTGRES_DB"
  else
    docker exec "$DB_CONTAINER" pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"
  fi
}

if [ -n "${DB_HOST:-}" ]; then FROM="hôte $DB_HOST"; else FROM="conteneur $DB_CONTAINER"; fi
echo "[backup] $(date '+%F %T') dump de $POSTGRES_DB ($FROM) → $FILE"
if ! dump > "$PART"; then
  echo "[backup] ÉCHEC : pg_dump en erreur" >&2
  rm -f "$PART"
  exit 1
fi
gzip -c "$PART" > "$FILE"
rm -f "$PART"

# Intégrité : l'archive gzip doit être valide et non vide.
if ! gzip -t "$FILE" 2>/dev/null; then
  echo "[backup] ÉCHEC : archive corrompue, suppression de $FILE" >&2
  rm -f "$FILE"
  exit 1
fi
SIZE="$(wc -c < "$FILE")"
if [ "$SIZE" -lt 1000 ]; then
  echo "[backup] ÉCHEC : dump suspicieusement petit ($SIZE octets)" >&2
  rm -f "$FILE"
  exit 1
fi

# Lancé par root dans le conteneur : rend le fichier au propriétaire du dossier.
if [ "$(id -u)" = "0" ]; then
  chown "$(stat -c '%u:%g' "$BACKUP_DIR")" "$FILE"
fi

# Rotation : supprime les dumps plus vieux que RETENTION_DAYS.
find "$BACKUP_DIR" -name 'alert-desk_*.dump.gz' -mtime +"$RETENTION_DAYS" -delete
find "$BACKUP_DIR" -name 'alert-desk_*.dump.gz.part' -mtime +1 -delete

echo "[backup] OK ($SIZE octets) — rétention ${RETENTION_DAYS} j"
