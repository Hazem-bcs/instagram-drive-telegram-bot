"""Admission control: leave the main VPS workload enough headroom."""
from pathlib import Path
import os

def available_mib(meminfo=Path("/proc/meminfo")):
    for line in meminfo.read_text().splitlines():
        if line.startswith("MemAvailable:"):
            return int(line.split()[1]) // 1024
    raise RuntimeError("MemAvailable missing")

def defer_reason(minimum_mib=1536, max_load_per_cpu=0.8):
    # Conservative: pause if metrics cannot be read, rather than risk ZAD.
    try:
        if available_mib() < minimum_mib:
            return "insufficient_host_memory"
        cpus = os.cpu_count() or 1
        if os.getloadavg()[0] / cpus > max_load_per_cpu:
            return "high_host_load"
    except (OSError, RuntimeError, ValueError):
        return "host_metrics_unavailable"
    return None
