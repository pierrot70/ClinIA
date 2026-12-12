#!/usr/bin/env bash
# Usage: bash tunnel.sh user@host coolify-service-uuid
set -euo pipefail
host="${1:-}"
service="${2:-}"
if [[ ! "$host" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_@.-]*$ || ! "$service" =~ ^[a-z0-9]{12,40}$ ]]; then
  echo "Usage: bash tunnel.sh user@host coolify-service-uuid" >&2
  exit 2
fi
options=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=8)
address=$(ssh "${options[@]}" "$host" "docker inspect -f '{{range .NetworkSettings.Networks}}{{println .IPAddress}}{{end}}' entree-$service")
if [[ ! "$address" =~ ^(10\.[0-9]+|172\.(1[6-9]|2[0-9]|3[01])|192\.168)\.[0-9]+\.[0-9]+$ ]]; then
  echo "Adresse interne absente ou ambiguë, ouverture annulée." >&2
  exit 1
fi
echo "Grafana ClinIA · https://grafana-clinia.localhost:13300/ · Ctrl+C pour fermer le tunnel"
exec ssh "${options[@]}" -o ExitOnForwardFailure=yes -o ServerAliveInterval=45 \
  -N -T -L "127.0.0.1:13300:$address:8443" "$host"
