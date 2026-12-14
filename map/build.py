#!/usr/bin/env python3
"""Build the static assets of /map/ from a HexForge Map checkout.

    python3 map/build.py --src ../hexforge-map

Writes, reproducibly (same source commit -> same bytes):
  map/scan/hexforge_map.zip          the package, loaded by Pyodide on /map/scan/
  map/scan/samples/vulnerable-shop.zip   the example app, for the one-click sample
  map/scan/bundle.json               version, source commit, sha256 and file list
  map/rules.json                     every detection rule, read from the package itself
"""

from __future__ import annotations

import argparse
import ast
import hashlib
import importlib
import json
import subprocess
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
EPOCH = (1980, 1, 1, 0, 0, 0)
# Not needed in the browser: the tkinter desktop app and its window icon.
BUNDLE_EXCLUDE = {"hexforge_map/gui.py", "hexforge_map/render/icon.png"}


def _zip(files: list[tuple[str, bytes]], out: Path) -> bytes:
    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for name, data in sorted(files):
            info = zipfile.ZipInfo(name, EPOCH)
            info.external_attr = 0o644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, data, compresslevel=9)
    return out.read_bytes()


def build_bundle(src: Path) -> dict:
    pkg = src / "hexforge_map"
    files = []
    for p in sorted(pkg.rglob("*")):
        rel = p.relative_to(src).as_posix()
        if not p.is_file() or "__pycache__" in p.parts or p.suffix == ".pyc" or rel in BUNDLE_EXCLUDE:
            continue
        files.append((rel, p.read_bytes()))
    data = _zip(files, HERE / "scan" / "hexforge_map.zip")

    sample_root = src / "examples" / "vulnerable-shop"
    sample = [(f"vulnerable-shop/{p.relative_to(sample_root).as_posix()}", p.read_bytes())
              for p in sorted(sample_root.rglob("*")) if p.is_file() and "__pycache__" not in p.parts]
    _zip(sample, HERE / "scan" / "samples" / "vulnerable-shop.zip")

    try:
        commit = subprocess.run(["git", "-C", str(src), "rev-parse", "HEAD"], capture_output=True, text=True,
                                check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        commit = ""
    version = importlib.import_module("hexforge_map").__version__
    meta = {
        "package": "hexforge_map",
        "version": version,
        "commit": commit,
        "sha256": hashlib.sha256(data).hexdigest(),
        "bytes": len(data),
        "files": [name for name, _ in files],
        "samples": {"vulnerable-shop": {"files": len(sample)}},
    }
    (HERE / "scan" / "bundle.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    return meta


# ---- rule catalog -------------------------------------------------------------------------

EXT_LANG = {
    **{e: "JS/TS" for e in (".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".vue", ".svelte")},
    ".py": "Python", ".go": "Go", ".java": "Java/Kotlin", ".kt": "Java/Kotlin", ".php": "PHP",
    ".rb": "Ruby", ".erb": "Ruby", ".html": "HTML", ".htm": "HTML",
}
LANG_ORDER = ["JS/TS", "Python", "Go", "Java/Kotlin", "PHP", "Ruby", "HTML", "Config", "Any file"]


def _langs(exts) -> list[str]:
    found = {EXT_LANG.get(e, "Config") for e in exts}
    return [lang for lang in LANG_ORDER if lang in found]


def _const(node):
    return node.value if isinstance(node, ast.Constant) else None


def _readable(node) -> str:
    """A title written as an f-string becomes 'GET {path} ...' style text."""
    if isinstance(node, ast.Constant):
        return str(node.value)
    if isinstance(node, ast.JoinedStr):
        out = []
        for part in node.values:
            if isinstance(part, ast.Constant):
                out.append(str(part.value))
            elif isinstance(part.value, (ast.Name, ast.Attribute)):
                out.append("{" + ast.unparse(part.value).split(".")[-1] + "}")
            else:
                out.append("…")
        return "".join(out)
    return ast.unparse(node)


def _severities(node) -> list[str]:
    return sorted({n.value for n in ast.walk(node) if isinstance(n, ast.Constant) and n.value in
                   {"critical", "high", "medium", "low", "info"}},
                  key=["critical", "high", "medium", "low", "info"].index)


def _inline_findings(path: Path, module: str, kind: str) -> list[dict]:
    """Rules that are written inline as Finding(...) calls rather than in a rule table."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    assigned = {n.targets[0].id: n.value for n in ast.walk(tree)
                if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name)}

    def resolve(node):
        return assigned.get(node.id, node) if isinstance(node, ast.Name) else node

    out = []
    for node in ast.walk(tree):
        if not (isinstance(node, ast.Call) and getattr(node.func, "id", "") == "Finding"):
            continue
        args = node.args
        rule_id = _const(args[0]) if args else None
        if not isinstance(rule_id, str):
            continue  # secret-{rule_id}: covered by the secret table
        sev = _severities(args[2])
        note = ""
        if isinstance(args[2], ast.Name):
            # Set at run time, e.g. from the OSV advisory.
            sev, note = ["critical", "high", "medium", "low"], "set from the advisory's own severity"
        stride = [_const(x) for x in args[3].elts] if isinstance(args[3], ast.List) else []
        out.append({
            "id": rule_id, "title": _readable(resolve(args[1])), "severity": sev[0] if sev else "medium",
            "severity_range": sev, "severity_note": note, "stride": stride,
            "cwe": _const(args[7]) if len(args) > 7 else "",
            "fix": _readable(args[8]) if len(args) > 8 else "",
            "confidence": _const(args[9]) if len(args) > 9 else "medium",
            "kind": kind, "langs": [], "pattern": None, "source": module, "line": node.lineno,
        })
    return out


def _secret_meta(rules_py: Path) -> tuple[set[str], str, str]:
    """Which secret types are critical, and the CWE and fix used for every secret finding."""
    tree = ast.parse(rules_py.read_text(encoding="utf-8"))
    critical: set[str] = set()
    cwe, fix = "CWE-798", ""
    for node in ast.walk(tree):
        if (isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "severity"
                and isinstance(node.value, ast.IfExp) and _const(node.value.body) == "critical"):
            for comp in node.value.test.comparators:
                if isinstance(comp, ast.Set):
                    critical |= {_const(e) for e in comp.elts}
        if isinstance(node, ast.Call) and getattr(node.func, "id", "") == "Finding" and isinstance(node.args[0], ast.JoinedStr):
            cwe = _const(node.args[7]) or cwe
            fix = _const(node.args[8]) or fix
    if not critical:
        print("warning: could not read the critical secret list from rules.py", file=sys.stderr)
    return critical, cwe, fix


def build_rules(src: Path, meta: dict) -> dict:
    rules_mod = importlib.import_module("hexforge_map.detect.rules")
    model = importlib.import_module("hexforge_map.model")
    pkg = src / "hexforge_map"
    rules = []
    for r in rules_mod.CODE_RULES:
        exts = sorted(r.exts)
        rules.append({
            "id": r.id, "title": r.title, "severity": r.severity, "severity_range": [r.severity],
            "stride": list(r.stride), "cwe": r.cwe, "fix": r.fix, "confidence": r.confidence,
            "kind": "code", "langs": _langs(exts), "exts": exts, "pattern": r.pattern.pattern,
            "source": "detect/rules.py",
        })
    critical, cwe, fix = _secret_meta(pkg / "detect" / "rules.py")
    for rule_id, title, pattern in rules_mod.SECRET_RULES:
        rules.append({
            "id": f"secret-{rule_id}", "title": f"{title} in source",
            "severity": "critical" if rule_id in critical else "high",
            "severity_range": ["critical" if rule_id in critical else "high"],
            "stride": ["I", "S"], "cwe": cwe, "fix": fix,
            "confidence": "medium" if rule_id in {"generic-secret", "jwt"} else "high",
            "kind": "secret", "langs": ["Any file"], "pattern": pattern.pattern, "source": "detect/rules.py",
        })
    rules += _inline_findings(pkg / "detect" / "rules.py", "detect/rules.py", "file")
    rules += _inline_findings(pkg / "graph.py", "graph.py", "route")
    rules += _inline_findings(pkg / "detect" / "deps.py", "detect/deps.py", "dependency")
    texts = {m: (pkg / m).read_text(encoding="utf-8").splitlines() for m in {r["source"] for r in rules}}
    for r in rules:
        if "line" not in r:  # table rules: the line that names the rule id
            needle = f'"{r["id"].removeprefix("secret-") if r["kind"] == "secret" else r["id"]}"'
            r["line"] = next((i for i, text in enumerate(texts[r["source"]], 1) if needle in text), 0)
    counts: dict[str, int] = {}
    for r in rules:
        counts[r["kind"]] = counts.get(r["kind"], 0) + 1
    return {
        "generated_from": {"package": "hexforge_map", "version": meta["version"], "commit": meta["commit"]},
        "counts": counts,
        "stride": model.STRIDE,
        "notes": [
            "Findings in test, example and fixture files are lowered to info (code rules) or low (secrets).",
            "A line with `hexforge: ignore` (or nosec / gitleaks:allow) is skipped.",
            "Route rules fire when a route has no auth check visible in its definition or middleware.",
        ],
        "rules": rules,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--src", default=str(HERE.parent.parent / "hexforge-map"), help="hexforge-map checkout")
    args = ap.parse_args()
    src = Path(args.src).resolve()
    if not (src / "hexforge_map" / "__init__.py").is_file():
        ap.error(f"{src} is not a hexforge-map checkout")
    sys.path.insert(0, str(src))
    sys.dont_write_bytecode = True
    meta = build_bundle(src)
    catalog = build_rules(src, meta)
    (HERE / "rules.json").write_text(json.dumps(catalog, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"bundle: {meta['bytes']} bytes, {len(meta['files'])} files, sha256 {meta['sha256'][:16]}…")
    print(f"rules:  {len(catalog['rules'])} ({', '.join(f'{v} {k}' for k, v in catalog['counts'].items())})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
