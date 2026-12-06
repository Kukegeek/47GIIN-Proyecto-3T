# Infraestructura VPS OSRM MLD en RAM, Nginx Gateway y Cloudflare Tunnel (`TTTRUCKS-46`)

Este directorio versiona los artefactos reproducibles de compilación OpenStreetMap (Plan A con algoritmo Multi-Level Dijkstra — MLD), provisión de memoria Swap NVMe anti-OOM, sincronización de datasets, manifiesto Docker Compose para Dokploy, plantilla de seguridad Nginx (`X-Origin-Secret`) y configuración del túnel saliente Cloudflare Zero Trust.

> **Aviso operativo:** Esta pila ya se encuentra desplegada y operativa en el servidor VPS privado sobre Dokploy. Los archivos de esta carpeta actúan como infraestructura como código (IaC) reproducible y auditable del proyecto Tick Tock Trucks (3T); no deben ejecutarse de nuevo contra el entorno productivo sin una ventana de mantenimiento planificada.

## Contenido

| Archivo | Subtarea | Función |
| :--- | :---: | :--- |
| `compile-osrm-mld-plan-a.sh` | `TTTRUCKS-47` | Filtra el extracto `.osm.pbf` a Plan A (`motorway`..`secondary`) y ejecuta `osrm-extract`, `osrm-partition` y `osrm-customize` (MLD). |
| `docker-compose.dokploy.yml` | `TTTRUCKS-47` / `48` | Manifiesto Dokploy con los 7 contenedores OSRM MLD (`:ro` + `mmap`), `osrm-gateway` (Nginx) y `osrm-cloudflared` (Cloudflare Tunnel) en red privada `osrm-net` sin puertos públicos. |
| `setup-swap-nvme.sh` | `TTTRUCKS-47` | Aprovisiona el archivo Swap NVMe de 8 GiB (`/swapfile`, `vm.swappiness=10`, `vm.vfs_cache_pressure=50`). |
| `sync-datasets-vps.sh` | `TTTRUCKS-47` | Transfiere los datasets `.osrm*` compilados al VPS vía `rsync` sobre SSH parametrizado con variables de entorno. |
| `inspect-osrm-mmap.py` | `TTTRUCKS-47` | Inspecciona `/proc/<pid>/status` (`VmRSS`, `RssFile`) y `/proc/<pid>/maps` para certificar la residencia en RAM de los grafos OSRM. |
| `nginx/templates/default.conf.template` | `TTTRUCKS-48` | Plantilla Nginx Gateway que exige `$http_x_origin_secret == "${ORIGIN_SECRET}"`, devuelve `403 Forbidden` sin secreto y expone `/healthz` para sondas internas. |
| `cloudflared-tunnel.config.example.yml` | `TTTRUCKS-48` | Configuración declarativa de referencia para el túnel saliente QUIC/WireGuard hacia `http://osrm-gateway:80`. |
| `update-nginx-security.sh` | `TTTRUCKS-48` | Despliega la plantilla de seguridad Nginx al VPS y valida `nginx -t` sin credenciales embebidas. |
| `.env.example` | `TTTRUCKS-47` / `48` | Plantilla de variables de entorno sin credenciales reales. |
