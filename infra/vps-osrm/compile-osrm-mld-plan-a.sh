#!/usr/bin/env bash
# ==============================================================================
# TTTRUCKS-47 (Subtarea 1 de TTTRUCKS-46)
# Compilación del extracto OpenStreetMap (Plan A: hasta carreteras secundarias)
# con algoritmo OSRM MLD (Multi-Level Dijkstra) para alojamiento en RAM en VPS.
#
# NOTA: Script de infraestructura reproducible ya desplegado en producción.
#       NO ejecutar contra el servidor VPS en producción sin ventana planificada.
# ==============================================================================
set -euo pipefail

# Parámetros configurables por entorno (valores por defecto orientados a España/Europa Plan A)
REGION_NAME="${REGION_NAME:-europe_a}"
INPUT_PBF="${INPUT_PBF:-/opt/osrm/pbf/europe-latest.osm.pbf}"
FILTERED_PBF="${FILTERED_PBF:-/opt/osrm/pbf/${REGION_NAME}.osm.pbf}"
OUTPUT_DIR="${OUTPUT_DIR:-/opt/osrm/data/osrm_a}"
OSRM_PROFILE="${OSRM_PROFILE:-/opt/car.lua}"
OSRM_IMAGE="${OSRM_IMAGE:-osrm/osrm-backend:latest}"
SKIP_FILTER="${SKIP_FILTER:-false}"

echo "=============================================================================="
echo "  COMPILACIÓN OSRM MLD — PLAN A (Red Vial Principal y Secundaria)"
echo "  Región: ${REGION_NAME}"
echo "  PBF entrada: ${INPUT_PBF}"
echo "  Directorio salida: ${OUTPUT_DIR}"
echo "=============================================================================="

mkdir -p "${OUTPUT_DIR}" "$(dirname "${FILTERED_PBF}")"

# 1. Filtrado Plan A (recorte de vías terciarias/residenciales para reducir ~54,7% RAM)
#    Conserva: motorway, trunk, primary, secondary y sus enlaces (_link)
if [ "${SKIP_FILTER}" != "true" ]; then
  if ! command -v osmium >/dev/null 2>&1; then
    echo "ERROR: 'osmium-tool' no está instalado. Instálalo o define SKIP_FILTER=true con un PBF ya filtrado." >&2
    exit 1
  fi

  echo "[1/4] Filtrando extracto OSM a Plan A (motorway, trunk, primary, secondary)..."
  osmium tags-filter "${INPUT_PBF}" \
    w/highway=motorway,motorway_link,trunk,trunk_link,primary,primary_link,secondary,secondary_link \
    w/route=ferry \
    -o "${FILTERED_PBF}" --overwrite
else
  echo "[1/4] SKIP_FILTER=true -> reutilizando PBF Plan A: ${FILTERED_PBF}"
fi

cp "${FILTERED_PBF}" "${OUTPUT_DIR}/${REGION_NAME}.osm.pbf"

# 2. Extracción del grafo vial (osrm-extract)
echo "[2/4] Ejecutando osrm-extract (perfil: ${OSRM_PROFILE})..."
docker run --rm -t \
  -v "${OUTPUT_DIR}:/data" \
  "${OSRM_IMAGE}" \
  osrm-extract -p "${OSRM_PROFILE}" "/data/${REGION_NAME}.osm.pbf"

# 3. Particionamiento multinivel MLD (osrm-partition)
echo "[3/4] Ejecutando osrm-partition (algoritmo MLD)..."
docker run --rm -t \
  -v "${OUTPUT_DIR}:/data" \
  "${OSRM_IMAGE}" \
  osrm-partition "/data/${REGION_NAME}.osrm"

# 4. Personalización de pesos y celdas MLD (osrm-customize)
echo "[4/4] Ejecutando osrm-customize (algoritmo MLD)..."
docker run --rm -t \
  -v "${OUTPUT_DIR}:/data" \
  "${OSRM_IMAGE}" \
  osrm-customize "/data/${REGION_NAME}.osrm"

# Limpieza del PBF intermedio dentro del volumen de datos para ahorrar NVMe
rm -f "${OUTPUT_DIR}/${REGION_NAME}.osm.pbf"

echo "=============================================================================="
echo "  COMPILACIÓN OSRM MLD PLAN A FINALIZADA"
echo "  Artefactos listos en: ${OUTPUT_DIR}/${REGION_NAME}.osrm*"
echo "=============================================================================="
ls -lh "${OUTPUT_DIR}/${REGION_NAME}.osrm"*
