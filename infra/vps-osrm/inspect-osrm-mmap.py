#!/usr/bin/env python3
"""
TTTRUCKS-47 (Subtarea 1 de TTTRUCKS-46)
Inspección de memoria residente (VmRSS / RssFile) y mapeos mmap del proceso
osrm-routed en el VPS Linux para certificar alojamiento del grafo MLD en RAM.
"""

import argparse
import subprocess
import sys


def obtener_pids_osrm() -> list[int]:
    try:
        out = subprocess.check_output(["pgrep", "-f", "osrm-routed"], text=True).strip()
        return [int(p) for p in out.splitlines() if p.strip().isdigit()]
    except subprocess.CalledProcessError:
        return []


def inspeccionar_pid(pid: int, top: int = 15) -> None:
    print(f"=== OSRM PID: {pid} ===")
    claves = ("VmPeak:", "VmSize:", "VmHWM:", "VmRSS:", "RssAnon:", "RssFile:", "VmSwap:")
    with open(f"/proc/{pid}/status", encoding="utf-8") as fh:
        for line in fh:
            if line.startswith(claves):
                print(f"  {line.strip()}")

    mappings: dict[str, int] = {}
    with open(f"/proc/{pid}/maps", encoding="utf-8") as fh:
        for line in fh:
            parts = line.split()
            if len(parts) >= 6:
                fname = parts[5]
                start_hex, end_hex = parts[0].split("-")
                size_kb = (int(end_hex, 16) - int(start_hex, 16)) // 1024
                mappings[fname] = mappings.get(fname, 0) + size_kb

    print("\nDesglose de memoria virtual mapeada (mmap) por archivo:")
    for fname, kb in sorted(mappings.items(), key=lambda x: x[1], reverse=True)[:top]:
        print(f"  {kb / 1024:>8.1f} MB : {fname}")
    print()


def main() -> int:
    parser = argparse.ArgumentParser(description="Inspeccionar memoria mmap de contenedores osrm-routed")
    parser.add_argument("--pid", type=int, help="PID concreto de osrm-routed a inspeccionar")
    parser.add_argument("--top", type=int, default=15, help="Número máximo de archivos mapeados a mostrar")
    args = parser.parse_args()

    pids = [args.pid] if args.pid else obtener_pids_osrm()
    if not pids:
        print("No se encontraron procesos 'osrm-routed' activos en el sistema.", file=sys.stderr)
        return 1

    for pid in pids:
        inspeccionar_pid(pid, top=args.top)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
