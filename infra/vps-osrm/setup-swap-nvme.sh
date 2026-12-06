#!/usr/bin/env bash
# ==============================================================================
# TTTRUCKS-47 (Subtarea 1 de TTTRUCKS-46)
# Provisión de Swapfile NVMe anti-OOM (8 GiB) y ajuste de sysctl en VPS Ubuntu
# para convivencia de Dokploy + 7 contenedores OSRM MLD en 10 GB de RAM física.
# ==============================================================================
set -euo pipefail

SWAP_FILE="${SWAP_FILE:-/swapfile}"
SWAP_SIZE="${SWAP_SIZE:-8G}"
SWAPPINESS="${SWAPPINESS:-10}"
VFS_CACHE_PRESSURE="${VFS_CACHE_PRESSURE:-50}"

echo ">>> Configurando swapfile NVMe anti-OOM (${SWAP_FILE}, tamaño ${SWAP_SIZE})..."

if [ ! -f "${SWAP_FILE}" ]; then
  fallocate -l "${SWAP_SIZE}" "${SWAP_FILE}"
  chmod 600 "${SWAP_FILE}"
  mkswap "${SWAP_FILE}"
fi

swapon "${SWAP_FILE}" 2>/dev/null || true

if ! grep -q "^${SWAP_FILE} " /etc/fstab; then
  echo "${SWAP_FILE} none swap sw 0 0" >> /etc/fstab
fi

sysctl -w "vm.swappiness=${SWAPPINESS}"
sysctl -w "vm.vfs_cache_pressure=${VFS_CACHE_PRESSURE}"

cat > /etc/sysctl.d/99-osrm-ram.conf <<EOF
vm.swappiness=${SWAPPINESS}
vm.vfs_cache_pressure=${VFS_CACHE_PRESSURE}
EOF

echo ">>> Estado actual de memoria física y Swap NVMe:"
free -h
swapon --show
