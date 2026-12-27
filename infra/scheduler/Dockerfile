# Planificateur d'Alert Desk : crond (busybox), pg_dump de la même version que
# la base, et curl pour appeler les routes cron sans exposer le secret.
FROM postgres:18-alpine
RUN apk add --no-cache curl
COPY crontab /etc/crontabs/root
ENTRYPOINT []
CMD ["crond", "-f", "-l", "8"]
