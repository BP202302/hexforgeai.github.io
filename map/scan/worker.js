/* HexForge Map · in-browser scan engine.
 * Runs Python (Pyodide) in this Web Worker so the page stays responsive.
 * Files arrive from the page, are written to Pyodide's in-memory file system and never sent anywhere.
 * The only network calls: the Pyodide runtime from jsDelivr, the package bundle from this site and,
 * only when the visitor opts in, package names + versions to api.osv.dev. */
"use strict";

var PYODIDE_VERSION = "0.27.8";
var PYODIDE_URL = "https://cdn.jsdelivr.net/npm/pyodide@" + PYODIDE_VERSION + "/";
var OSV_PREFIX = "https://api.osv.dev/v1/";

var py = null;
var engine = null;

function post(msg) { self.postMessage(msg); }
self.hfLog = function (text, cls) { post({ type: "log", text: String(text), cls: String(cls || "") }); };

// Synchronous HTTP for the package's own OSV code (sync XHR is allowed in workers).
self.hfHttp = function (method, url, body) {
  if (url.indexOf(OSV_PREFIX) !== 0) throw new Error("blocked: only " + OSV_PREFIX + " may be called");
  function once(json) {
    var x = new XMLHttpRequest();
    x.open(method, url, false);
    // application/json needs a CORS preflight; text/plain is a "simple" request without one.
    if (body != null && json) x.setRequestHeader("Content-Type", "application/json");
    x.send(body == null ? null : body);
    if (x.status !== 200) throw new Error("HTTP " + x.status);
    return x.responseText;
  }
  try { return once(true); } catch (e) {
    if (body == null) throw e;
    return once(false);
  }
};

async function sha256(buf) {
  var d = await crypto.subtle.digest("SHA-256", buf);
  return Array.prototype.map.call(new Uint8Array(d), function (b) { return b.toString(16).padStart(2, "0"); }).join("");
}

async function boot() {
  var t0 = performance.now();
  try {
    post({ type: "stage", text: "downloading Python runtime (Pyodide " + PYODIDE_VERSION + ")" });
    importScripts(PYODIDE_URL + "pyodide.js");
    py = await self.loadPyodide({ indexURL: PYODIDE_URL });

    post({ type: "stage", text: "loading the hexforge_map package" });
    var meta = await (await fetch("bundle.json", { cache: "no-cache" })).json();
    var res = await fetch("hexforge_map.zip?v=" + meta.sha256.slice(0, 12));
    if (!res.ok) throw new Error("bundle download failed: HTTP " + res.status);
    var buf = await res.arrayBuffer();
    var digest = await sha256(buf);
    py.unpackArchive(buf, "zip", { extractDir: "/lib/hexforge" });

    var src = await (await fetch("engine.py?v=" + meta.sha256.slice(0, 12))).text();
    py.runPython(src, { globals: py.globals });
    engine = py.globals;
    var cfg = JSON.parse(engine.get("config")());
    post({
      type: "ready", config: cfg, pyodide: py.version, commit: meta.commit, sha256: digest,
      verified: digest === meta.sha256, bytes: buf.byteLength, ms: Math.round(performance.now() - t0)
    });
  } catch (e) {
    post({ type: "fatal", message: String(e && e.message || e) });
  }
}

var booting = boot();

self.onmessage = async function (ev) {
  var m = ev.data;
  if (m.type !== "scan") return;
  await booting;
  if (!engine) { post({ type: "error", message: "the engine did not load" }); return; }
  try {
    var project = m.name || "project";
    var skipped = [];
    if (m.zip) {
      self.hfLog("[*] unpacking " + m.zipName + " (" + (m.zip.byteLength / 1024).toFixed(0) + " KB) in memory", "c-mut");
      py.FS.writeFile("/tmp/upload.zip", new Uint8Array(m.zip));
      var info = JSON.parse(py.runPython(
        "import json; json.dumps(load_zip('/tmp/upload.zip', " + JSON.stringify(project) + "))", { globals: engine }));
      py.FS.unlink("/tmp/upload.zip");
      project = info.project;
      skipped = info.skipped;
      self.hfLog("[+] " + info.kept + " of " + info.entries + " files kept (" + (info.bytes / 1024).toFixed(0) + " KB), " +
        info.skipped.length + " skipped", "c-ok");
    } else {
      engine.get("reset")();
      var bytes = 0;
      for (var i = 0; i < m.files.length; i++) {
        var f = m.files[i];
        var path = "/work/" + f.path;
        py.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
        py.FS.writeFile(path, new Uint8Array(f.data));
        bytes += f.data.byteLength;
      }
      self.hfLog("[+] " + m.files.length + " files copied into the in-memory file system (" + (bytes / 1024).toFixed(0) + " KB)", "c-ok");
    }
    var out = JSON.parse(engine.get("run")(project, !!m.osv));
    out.skipped = skipped;
    post({ type: "done", result: out });
  } catch (e) {
    var msg = String(e && e.message || e);
    // Python tracebacks are long; the last line says what went wrong.
    var lines = msg.trim().split("\n");
    post({ type: "error", message: lines[lines.length - 1], detail: msg });
  }
};
