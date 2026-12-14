"""Glue between /map/scan/ and the hexforge_map package, running inside Pyodide in a Web Worker.

The scan itself is the package's own `scan()`; this file only feeds it files, reports progress
while it runs, and renders the outputs with the package's own renderers. Nothing here touches
the network: the optional OSV lookup goes through `hfHttp`, which the worker limits to api.osv.dev.
"""

from __future__ import annotations

import json
import posixpath
import shutil
import sys
import time
import zipfile
from pathlib import Path

import js  # the worker's global scope: hfLog(text, cls), hfHttp(method, url, body)

sys.path.insert(0, "/lib/hexforge")
sys.dont_write_bytecode = True

import hexforge_map  # noqa: E402
from hexforge_map import scan as scan_mod  # noqa: E402
from hexforge_map import walker  # noqa: E402
from hexforge_map.detect import deps  # noqa: E402
from hexforge_map.detect import rules as rules_mod  # noqa: E402
from hexforge_map.render.html import render_html  # noqa: E402
from hexforge_map.render.reports import render_markdown, render_sarif  # noqa: E402

WORK = Path("/work")
MAX_FILES = 5000
MAX_TOTAL = 64 * 1024 * 1024
KEEP_HIDDEN = {".github", ".well-known"}


def config() -> str:
    """The walker's own rules, so the page can skip the same files before reading them."""
    return json.dumps({
        "version": hexforge_map.__version__,
        "python": sys.version.split()[0],
        "skip_dirs": sorted(walker.SKIP_DIRS),
        "keep_hidden": sorted(KEEP_HIDDEN),
        "code_ext": sorted(walker.CODE_EXT),
        "special_names": sorted(walker.SPECIAL_NAMES),
        "max_bytes": walker.MAX_BYTES,
        "max_files": MAX_FILES,
        "max_total": MAX_TOTAL,
    })


def log(text: str, cls: str = "") -> None:
    js.hfLog(text, cls)


def classify(rel: str, size: int) -> str:
    """Why a file is skipped before the scan, or '' if it is kept. Mirrors the page's copy."""
    parts = rel.split("/")
    for d in parts[:-1]:
        if d in walker.SKIP_DIRS:
            return f"folder {d}/"
        if d.startswith(".") and d not in KEEP_HIDDEN:
            return f"hidden folder {d}/"
    name = parts[-1]
    if name != ".hexforgeignore" and not walker._wanted(name):  # noqa: SLF001 - the walker's own filter
        return "not source"
    if size > walker.MAX_BYTES:
        return "over 1 MB"
    return ""


def reset() -> None:
    shutil.rmtree(WORK, ignore_errors=True)
    WORK.mkdir(parents=True)


def load_zip(path: str, hint: str) -> dict:
    """Unpack an uploaded zip into /work with the same limits as a picked folder."""
    reset()
    try:
        z = zipfile.ZipFile(path)
    except zipfile.BadZipFile:
        raise ValueError("that file is not a valid .zip") from None
    entries = [i for i in z.infolist() if not i.is_dir() and not i.filename.startswith("__MACOSX/")]
    names = [i.filename.replace("\\", "/") for i in entries]
    tops = {n.split("/", 1)[0] for n in names}
    strip = len(tops) == 1 and all("/" in n for n in names)
    project = next(iter(tops)) if strip else hint
    kept, total, skipped = 0, 0, []
    for info, name in zip(entries, names):
        rel = name.split("/", 1)[1] if strip else name
        rel = posixpath.normpath(rel)
        if rel.startswith(("../", "/")) or rel in {"..", "."}:
            skipped.append([name, "unsafe path"])
            continue
        reason = classify(rel, info.file_size)
        if not reason and kept >= MAX_FILES:
            reason = f"over the {MAX_FILES:,} file cap"
        if not reason and total + info.file_size > MAX_TOTAL:
            reason = "over the 64 MB total cap"
        if not reason and info.flag_bits & 0x1:
            reason = "encrypted"
        if reason:
            skipped.append([rel, reason])
            continue
        with z.open(info) as fh:
            data = fh.read(walker.MAX_BYTES + 1)
        if len(data) > walker.MAX_BYTES:  # the header lied about the size
            skipped.append([rel, "over 1 MB"])
            continue
        out = WORK / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(data)
        kept += 1
        total += len(data)
    return {"project": project, "kept": kept, "bytes": total, "entries": len(entries), "skipped": skipped}


def _xhr_post(url: str, payload: dict, timeout: float) -> dict:
    try:
        return json.loads(js.hfHttp("POST", url, json.dumps(payload)))
    except Exception as exc:  # a JS NetworkError or HTTP error: report it the way urllib would
        raise OSError(str(exc)) from None


def _xhr_get(url: str, timeout: float) -> dict:
    try:
        return json.loads(js.hfHttp("GET", url, None))
    except Exception as exc:
        raise OSError(str(exc)) from None


def run(project: str, osv: bool) -> str:
    """Run hexforge_map's scan() over /work, logging each phase, and render every output."""
    t0 = time.time()
    orig = {k: getattr(scan_mod, k) for k in ("walk", "detect_stack", "find_routes", "scan_file", "check_dependencies")}
    orig_http = (deps._post, deps._get)  # noqa: SLF001
    state = {"files": 0, "scanned": 0, "hits": 0, "tick": 0.0, "packages": 0}

    def tick(text: str) -> None:
        now = time.time()
        if now - state["tick"] > 0.12:
            state["tick"] = now
            log(text, "c-mut")

    def walk(root, ignore=None):
        log("[*] walking the tree with the CLI's own walker", "c-mut")
        for f in orig["walk"](root, ignore):
            state["files"] += 1
            tick(f"    read {state['files']:>5}  {f.rel}")
            yield f
        log(f"[+] {state['files']} source files read", "c-ok")

    def detect_stack(files):
        stack = orig["detect_stack"](files)
        state["packages"] = len({(e, n, v) for e, n, v, _ in stack.packages})
        log(f"[+] languages   {', '.join(sorted(stack.languages)) or 'none recognised'}", "c-ok")
        log(f"[+] frameworks  {', '.join(sorted(stack.frameworks)) or 'none recognised'}", "c-ok")
        log(f"[+] auth        {', '.join(sorted(set(stack.auth.values()))) or 'none found'}", "c-ok")
        log(f"[+] {state['packages']} pinned dependency versions in manifests", "c-ok")
        return stack

    def find_routes(files):
        routes = orig["find_routes"](files)
        open_ = sum(1 for r in routes if r.auth == "no")
        log(f"[+] {len(routes)} routes, {open_} with no auth check found", "c-warn" if open_ else "c-ok")
        log(f"[*] running {len(rules_mod.CODE_RULES)} code rules and {len(rules_mod.SECRET_RULES)} secret patterns "
            f"on every file", "c-mut")
        return routes

    def scan_file(f):
        found = orig["scan_file"](f)
        state["scanned"] += 1
        state["hits"] += len(found)
        tick(f"    rules {state['scanned']:>5}/{state['files']}  {state['hits']} raw hits  {f.rel}")
        return found

    def check_dependencies(packages, *a, **kw):
        log(f"[*] OSV.dev: sending {state['packages']} package names + versions (no code)", "c-cy")
        findings, status = orig["check_dependencies"](packages, *a, **kw)
        if status.startswith("checked"):
            log(f"[+] {status}: {len(findings)} with known vulnerabilities", "c-cy")
        else:
            log(f"[!] {status}. The map is built without it.", "c-warn")
        return findings, status

    scan_mod.walk, scan_mod.detect_stack, scan_mod.find_routes = walk, detect_stack, find_routes
    scan_mod.scan_file, scan_mod.check_dependencies = scan_file, check_dependencies
    deps._post, deps._get = _xhr_post, _xhr_get  # noqa: SLF001
    try:
        doc = scan_mod.scan(WORK, offline=not osv, name=project)
    finally:
        for k, v in orig.items():
            setattr(scan_mod, k, v)
        deps._post, deps._get = orig_http  # noqa: SLF001

    t_scan = time.time() - t0
    s = doc["score"]
    log(f"[+] {len(doc['findings'])} findings after de-duplication in {t_scan:.1f}s", "c-ok")
    counts = ", ".join(f"{v} {k}" for k, v in s["counts"].items() if v) or "no open findings"
    log(f"HexForge Map · {doc['project']['name']} · grade {s['grade']} · {counts}", "grade-" + s["grade"])
    log("[*] rendering the map with the CLI's own renderer", "c-mut")
    out = {
        "html": render_html(doc),
        "json": json.dumps(doc, indent=2, ensure_ascii=False),
        "sarif": json.dumps(render_sarif(doc), indent=2),
        "md": render_markdown(doc),
    }
    open_f = [f for f in doc["findings"] if f["status"] == "open"]
    summary = {
        "name": doc["project"]["name"],
        "grade": s["grade"],
        "points": s["points"],
        "counts": s["counts"],
        "files_read": doc["project"]["files_read"],
        "languages": doc["project"]["languages"],
        "frameworks": doc["project"]["frameworks"],
        "auth": doc["project"]["auth"],
        "routes": len(doc["routes"]),
        "routes_open": sum(1 for r in doc["routes"] if r["auth"] == "no"),
        "findings": len(doc["findings"]),
        "components": len(doc["components"]),
        "deps": doc["notes"]["dependencies"],
        "top": [{k: f[k] for k in ("id", "rule_id", "severity", "title", "file", "line")} for f in open_f[:8]],
        "seconds": round(time.time() - t0, 2),
    }
    log(f"[✓] done in {summary['seconds']:.1f}s · nothing left this browser"
        + (" except package names + versions to OSV.dev" if osv else ""), "c-ok")
    return json.dumps({"summary": summary, **out})
