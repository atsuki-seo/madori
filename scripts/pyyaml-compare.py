"""Reads YAML files with PyYAML's safe_load (YAML 1.1) and compares each with the YAML 1.2 reading that
scripts/yaml12-to-json.ts printed. Exits 1 on any difference.

Usage: $PY -I scripts/pyyaml-compare.py <yaml12.json>

Numbers compare strictly by type: an int only equals an int and a float only equals a float, each by
value. YAML 1.1 and 1.2 both type 1 as an integer and 1.0 as a float, so a difference in type means the
writer produced a scalar that the two versions read differently (such as 1e3, a float in 1.2 and a
string in 1.1). bool is checked before int because Python's True == 1.
"""

import json
import sys

import yaml


def differences(py, ts, path, out):
    if len(out) >= 20:
        return
    kind = (type(py), type(ts))
    if isinstance(py, bool) or isinstance(ts, bool):
        same = kind == (bool, bool) and py == ts
    elif kind in ((int, int), (float, float), (str, str)):
        same = py == ts
    elif py is None or ts is None:
        same = py is None and ts is None
    elif kind == (list, list):
        if len(py) != len(ts):
            out.append(f"{path}: PyYAML has {len(py)} items, YAML 1.2 has {len(ts)}")
            return
        for i, (a, b) in enumerate(zip(py, ts)):
            differences(a, b, f"{path}[{i}]", out)
        return
    elif kind == (dict, dict):
        if list(py.keys()) != list(ts.keys()):
            out.append(f"{path}: PyYAML keys {list(py.keys())!r}, YAML 1.2 keys {list(ts.keys())!r}")
            return
        for k in py:
            differences(py[k], ts[k], f"{path}.{k}", out)
        return
    else:
        same = False
    if not same:
        out.append(f"{path}: PyYAML reads {py!r} ({type(py).__name__}), YAML 1.2 reads {ts!r} ({type(ts).__name__})")


def main():
    with open(sys.argv[1], encoding="utf-8") as f:
        readings = json.load(f)
    failed = 0
    for path, ts in readings.items():
        with open(path, encoding="utf-8") as f:
            py = yaml.safe_load(f)
        out = []
        differences(py, ts, "$", out)
        if out:
            failed += 1
            print(f"DIFF {path}")
            for line in out:
                print(f"  {line}")
        else:
            print(f"same {path}")
    print(f"pyyaml roundtrip: {len(readings)} files, {failed} differ")
    sys.exit(1 if failed or not readings else 0)


main()
