#!/usr/bin/env python3
"""Pick the newest complete Akeeba backup set from an lftp `cls -1 -s --date --time-style=+%s` listing on stdin.

Usage: pick_backup.py MIN_AGE_SECONDS < listing
Prints SKIP_FRESH/UNSUPPORTED notes, then NONE or SET <base> <zip|jpa> plus PART <size> <name> lines.
"""
import re, sys, time
min_age = int(sys.argv[1])
sets, others = {}, set()
for line in sys.stdin:
    f = line.split(None, 2)
    if len(f) < 3 or not f[0].isdigit() or not f[1].isdigit():
        continue
    size, ts, name = int(f[0]), int(f[1]), f[2].strip().rstrip("/").rsplit("/", 1)[-1]
    m = re.match(r"^(.*)\.(jpa|zip|j\d{2,}|z\d{2,})$", name, re.I)
    if not m:
        if re.search(r"\.(jps|j\d{2,}s)$", name, re.I):
            others.add(name)
        continue
    base, ext = m.group(1), m.group(2).lower()
    s = sets.setdefault(base, {"parts": [], "final": None, "mtime": 0})
    s["parts"].append((name, size))
    s["mtime"] = max(s["mtime"], ts)
    if ext in ("jpa", "zip"):
        s["final"] = ext
complete = sorted(((b, s) for b, s in sets.items() if s["final"]), key=lambda x: x[1]["mtime"], reverse=True)
now = time.time()
if others:
    print("UNSUPPORTED " + " ".join(sorted(others)))
# Only the newest set counts. If it is still being written, wait for it instead of
# falling back to an older set (that would import an older state of the site).
if not complete:
    print("NONE")
    sys.exit(0)
if now - complete[0][1]["mtime"] < min_age:
    print(f"SKIP_FRESH {complete[0][0]}")
    print("NONE")
    sys.exit(0)
base, s = complete[0]
print(f"SET {base} {s['final']}")
for name, size in sorted(s["parts"]):
    print(f"PART {size} {name}")
