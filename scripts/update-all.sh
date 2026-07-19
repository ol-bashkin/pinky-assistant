#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

# Backup databases before update
for inst in instances/*/; do
  name=$(basename "$inst")
  [[ "$name" == "template" ]] && continue
  db="${inst}data/memory.db"
  mkdir -p "backups"
  [[ -f "$db" ]] && cp "$db" "backups/${name}_memory_$(date +%Y%m%d_%H%M%S).db"
  # ротация: храним последние 10 бэкапов на инстанс
  ls -1t "backups/${name}_memory_"*.db 2>/dev/null | tail -n +11 | xargs -r rm --
done

# Rebuild and restart each instance
for inst in instances/*/; do
  name=$(basename "$inst")
  [[ "$name" == "template" ]] && continue
  echo "Updating instance: $name"
  # --env-file делает переменные инстанса (WEBHOOK_PORT) видимыми для
  # интерполяции compose-файла; env_file внутри сервиса этого не даёт
  INSTANCE="$name" docker compose --env-file "instances/$name/.env" up -d bot
done
