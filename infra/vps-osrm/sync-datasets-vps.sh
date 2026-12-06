#!/usr/bin/env bash
# ==============================================================================
# TTTRUCKS-47 (Subtarea 1 de TTTRUCKS-46)
# Sincronización por rsync de los datasets OSRM MLD Plan A compilados hacia
# /opt/osrm/data en el servidor VPS (sin credenciales embebidas en el repositorio).
# ==============================================================================
set -euo pipefail

VPS_HOST="${VPS_HOST:?Debe definir la variable de entorno VPS_HOST (IP o dominio del VPS)}"
VPS_USER="${VPS_USER:-root}"
VPS_PORT="${VPS_PORT:-22}"
LOCAL_DATA_DIR="${LOCAL_DATA_DIR:-/opt/osrm/data}"
REMOTE_DIR="${REMOTE_DIR:-/opt/osrm/data}"
TARGET_REGION="${1:-osrm_a}"

sync_dataset() {
  local folder="$1"
  local label="$2"
  if [ ! -d "${LOCAL_DATA_DIR}/${folder}" ]; then
    echo "AVISO: No existe el directorio local ${LOCAL_DATA_DIR}/${folder}" >&2
    return 1
  fi

  echo ">>> Sincronizando ${label} (${folder}) hacia ${VPS_USER}@${VPS_HOST}:${REMOTE_DIR}/ ..."
  rsync -avz --progress \
    -e "ssh -p ${VPS_PORT} -o StrictHostKeyChecking=accept-new" \
    "${LOCAL_DATA_DIR}/${folder}" \
    "${VPS_USER}@${VPS_HOST}:${REMOTE_DIR}/"
}

echo "=============================================================================="
echo "  SINCRONIZADOR DE DATASETS OSRM MLD PLAN A -> VPS (${VPS_HOST})"
echo "  Objetivo seleccionado: ${TARGET_REGION}"
echo "=============================================================================="

case "${TARGET_REGION}" in
  osrm_a|europe)
    sync_dataset "osrm_a" "Europa / España (Plan A, ~5,60 GB NVMe / 2,68 GB RAM)"
    ;;
  all)
    sync_dataset "osrm_a" "Europa / España (Plan A)"
    sync_dataset "na" "Norteamérica (Plan A)"
    sync_dataset "asia" "Asia (Plan A)"
    sync_dataset "sa" "Sudamérica (Plan A)"
    sync_dataset "af" "África (Plan A)"
    sync_dataset "oc" "Oceanía (Plan A)"
    sync_dataset "ca" "Centroamérica (Plan A)"
    ;;
  na|asia|sa|af|oc|ca)
    sync_dataset "${TARGET_REGION}" "Región ${TARGET_REGION} (Plan A)"
    ;;
  *)
    echo "Uso: $0 [osrm_a|europe|na|asia|sa|af|oc|ca|all]" >&2
    exit 1
    ;;
esac

echo "Sincronización completada correctamente."
