# Infraestructura VPS OSRM MLD en RAM (Dokploy) — TTTRUCKS-47

Este directorio versiona los scripts reproducibles de compilación OpenStreetMap (Plan A con algoritmo Multi-Level Dijkstra — MLD), provisión de memoria Swap NVMe anti-OOM, sincronización de datasets y manifiesto Docker Compose para Dokploy.

> **Aviso operativo:** Esta pila ya se encuentra desplegada y operativa en el servidor VPS privado sobre Dokploy. Los archivos de esta carpeta actúan como infraestructura como código (IaC) reproducible y auditable del proyecto Tick Tock Trucks (3T); no deben ejecutarse de nuevo contra el entorno productivo sin una ventana de mantenimiento planificada.

## Contenido (Alcance Subtarea `TTTRUCKS-47`)

| Archivo | Función |
| :--- | :--- |
| `compile-osrm-mld-plan-a.sh` | Filtra el extracto `.osm.pbf` a Plan A (`motorway`, `trunk`, `primary`, `secondary`) y ejecuta `osrm-extract`, `osrm-partition` y `osrm-customize` (MLD). |
| `docker-compose.dokploy.yml` | Manifiesto Dokploy con los 7 contenedores OSRM MLD montando `/opt/osrm/data:/data:ro` mediante `mmap` compartido en la red privada `osrm-net` sin puertos públicos. |
| `setup-swap-nvme.sh` | Aprovisiona el archivo Swap NVMe de 8 GiB (`/swapfile`, `vm.swappiness=10`, `vm.vfs_cache_pressure=50`) para evitar intervenciones del OOM Killer. |
| `sync-datasets-vps.sh` | Transfiere los datasets `.osrm*` compilados al VPS vía `rsync` sobre SSH parametrizado con variables de entorno. |
| `inspect-osrm-mmap.py` | Inspecciona `/proc/<pid>/status` (`VmRSS`, `RssFile`) y `/proc/<pid>/maps` para certificar la residencia en RAM de los grafos OSRM. |
| `.env.example` | Plantilla de variables de entorno sin credenciales reales. |
