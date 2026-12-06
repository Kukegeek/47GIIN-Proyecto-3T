#!/usr/bin/env bash
# ==============================================================================
# TTTRUCKS-48 (Subtarea 2 de TTTRUCKS-46)
# Despliegue reproducible de la plantilla de seguridad Nginx (X-Origin-Secret)
# en el VPS Dokploy sin credenciales hardcodeadas.
#
# NOTA: Script reproducible de referencia; la configuración ya está aplicada en
#       producción. No ejecutar contra producción sin ventana planificada.
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEMPLATE_LOCAL="${SCRIPT_DIR}/nginx/templates/default.conf.template"
VPS_HOST="${VPS_HOST:?Debe definir la variable de entorno VPS_HOST}"
VPS_USER="${VPS_USER:-root}"
VPS_PORT="${VPS_PORT:-22}"
REMOTE_TEMPLATE_DIR="${REMOTE_TEMPLATE_DIR:-/opt/osrm/nginx/templates}"

if [ ! -f "${TEMPLATE_LOCAL}" ]; then
  echo "ERROR: No se encuentra la plantilla local ${TEMPLATE_LOCAL}" >&2
  exit 1
fi

echo ">>> Copiando plantilla de seguridad Nginx hacia ${VPS_USER}@${VPS_HOST}:${REMOTE_TEMPLATE_DIR}/ ..."
ssh -p "${VPS_PORT}" "${VPS_USER}@${VPS_HOST}" "mkdir -p '${REMOTE_TEMPLATE_DIR}'"
scp -P "${VPS_PORT}" "${TEMPLATE_LOCAL}" "${VPS_USER}@${VPS_HOST}:${REMOTE_TEMPLATE_DIR}/default.conf.template"

echo ">>> Reiniciando contenedor osrm-gateway y validando sintaxis Nginx..."
ssh -p "${VPS_PORT}" "${VPS_USER}@${VPS_HOST}" "docker restart osrm-gateway && docker exec osrm-gateway nginx -t"

echo "Plantilla Nginx X-Origin-Secret actualizada y verificada correctamente."
