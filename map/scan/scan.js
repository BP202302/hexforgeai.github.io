// HexForge Map · scan your own project in the browser. The Python engine runs in worker.js.
(function () {
  "use strict";
  var $ = function (s) { return document.querySelector(s); };
  var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var logEl = $("#log"), drop = $("#drop"), engineEl = $("#engine"), engineTxt = $("#engine-txt");
  var cfg = null, busy = false, pending = null, worker = null, urls = [], lastSkipped = [];

  // ---------- terminal ----------
  function line(text, cls) {
    var n = document.createElement("span");
    n.className = "ln " + (cls || "");
    if (/^grade-[A-F]$/.test(cls)) n.className = "ln g-" + cls.slice(6);
    n.textContent = text;
    logEl.appendChild(n);
    while (logEl.childNodes.length > 600) logEl.removeChild(logEl.firstChild);
    logEl.scrollTop = logEl.scrollHeight;
  }
  function prompt(cmd) {
    var n = document.createElement("span");
    n.className = "ln";
    n.innerHTML = '<span class="c-ps">$ </span>';
    n.appendChild(document.createTextNode(cmd));
    logEl.appendChild(n);
    logEl.scrollTop = logEl.scrollHeight;
  }

  function setEngine(state, text) {
    engineEl.className = "engine " + state;
    engineTxt.textContent = text;
  }

  // ---------- engine ----------
  function startWorker() {
    if (worker) return;
    worker = new Worker("worker.js");
    setEngine("", "engine: starting…");
    worker.onmessage = function (ev) {
      var m = ev.data;
      if (m.type === "stage") { setEngine("", "engine: " + m.text + "…"); line("[*] " + m.text, "c-mut"); }
      else if (m.type === "ready") {
        cfg = m.config;
        setEngine("ok", "engine ready · Python " + cfg.python + " · Pyodide " + m.pyodide + " · hexforge-map " + cfg.version +
          (m.commit ? " @ " + m.commit.slice(0, 7) : "") + " · " + (m.ms / 1000).toFixed(1) + "s");
        line("[+] engine ready in " + (m.ms / 1000).toFixed(1) + "s: Python " + cfg.python + " (Pyodide " + m.pyodide + "), hexforge-map " + cfg.version, "c-ok");
        line(m.verified ? "[✓] bundle sha256 " + m.sha256.slice(0, 16) + "… matches bundle.json" :
          "[!] bundle sha256 " + m.sha256.slice(0, 16) + "… does not match bundle.json (stale cache?)", m.verified ? "c-ok" : "c-warn");
        line("[*] pick a folder, drop a .zip or try a sample. Files stay in this tab.", "c-mut");
        if (pending) { var p = pending; pending = null; send(p.msg, p.transfer); }
      } else if (m.type === "fatal") {
        setEngine("bad", "engine failed to load");
        line("[x] engine failed to load: " + m.message, "c-bad");
        line("    The Python runtime comes from cdn.jsdelivr.net; a content blocker or offline network can stop it.", "c-mut");
        if (pending) { pending = null; line("[x] scan cancelled", "c-bad"); }
        done();
      } else if (m.type === "log") line(m.text, m.cls);
      else if (m.type === "done") { show(m.result); done(); }
      else if (m.type === "error") {
        line("[x] " + m.message, "c-bad");
        if (m.detail && window.console) console.warn(m.detail);
        done();
      }
    };
    worker.onerror = function (e) {
      setEngine("bad", "engine crashed");
      line("[x] engine crashed: " + (e.message || "unknown error"), "c-bad");
      done();
    };
  }

  function send(msg, transfer) {
    if (engineEl.classList.contains("bad")) {
      line("[x] the engine is not available. Check your connection or content blocker, then reload the page.", "c-bad");
      done();
      return;
    }
    if (!cfg) {
      pending = { msg: msg, transfer: transfer };
      line("[*] waiting for the engine to finish loading…", "c-mut");
      return;
    }
    worker.postMessage(msg, transfer || []);
  }

  function begin(label) {
    if (busy) return false;
    busy = true;
    drop.setAttribute("aria-busy", "true");
    document.querySelectorAll("[data-sample], #pick-dir, #pick-zip").forEach(function (b) { b.disabled = true; });
    startWorker();
    line("", "");
    prompt("hexforge-map scan " + label + ($("#osv").checked ? "" : " --offline") + "   # in your browser");
    return true;
  }
  function done() {
    busy = false;
    drop.removeAttribute("aria-busy");
    document.querySelectorAll("[data-sample], #pick-dir, #pick-zip").forEach(function (b) { b.disabled = false; });
  }

  // ---------- file filtering: the same rules as the CLI's walker ----------
  function classify(rel, size) {
    var parts = rel.split("/");
    for (var i = 0; i < parts.length - 1; i++) {
      var d = parts[i];
      if (cfg.skip_dirs.indexOf(d) >= 0) return "folder " + d + "/";
      if (d.charAt(0) === "." && cfg.keep_hidden.indexOf(d) < 0) return "hidden folder " + d + "/";
    }
    var name = parts[parts.length - 1];
    if (name !== ".hexforgeignore" && !wanted(name)) return "not source";
    if (size > cfg.max_bytes) return "over 1 MB";
    return "";
  }
  function wanted(name) {
    if (cfg.special_names.indexOf(name) >= 0 || name.indexOf(".env") === 0) return true;
    var lower = name.toLowerCase();
    if (/\.(min\.js|map|lock)$/.test(lower) || ["package-lock.json", "yarn.lock", "pnpm-lock.yaml"].indexOf(lower) >= 0) return false;
    var dot = lower.lastIndexOf(".");
    return dot > 0 && cfg.code_ext.indexOf(lower.slice(dot)) >= 0;
  }

  function waitForCfg() {
    return new Promise(function (resolve, reject) {
      (function check() {
        if (cfg) return resolve();
        if (engineEl.classList.contains("bad")) return reject(new Error("engine failed to load"));
        setTimeout(check, 100);
      })();
    });
  }

  // entries: [{rel, size, file}] relative to the project root
  async function scanEntries(name, entries, preSkipped) {
    if (!begin(name + "/")) return;
    try {
      if (!cfg) { line("[*] waiting for the engine to finish loading…", "c-mut"); await waitForCfg(); }
      var keep = [], skipped = preSkipped || [], total = 0;
      entries.forEach(function (e) {
        var why = classify(e.rel, e.size);
        if (!why && keep.length >= cfg.max_files) why = "over the " + cfg.max_files.toLocaleString("en-US") + " file cap";
        if (!why && total + e.size > cfg.max_total) why = "over the 64 MB total cap";
        if (why) skipped.push([e.rel, why]);
        else { keep.push(e); total += e.size; }
      });
      line("[*] " + entries.length + " files seen, " + keep.length + " are source the scanner reads, " + skipped.length + " skipped", "c-mut");
      if (!keep.length) { line("[x] nothing to scan: no source files found", "c-bad"); done(); return; }
      var files = [], transfer = [];
      for (var i = 0; i < keep.length; i++) {
        var buf = await keep[i].file.arrayBuffer();
        files.push({ path: keep[i].rel, data: buf });
        transfer.push(buf);
        if (i % 200 === 199) line("    loaded " + (i + 1) + "/" + keep.length + " files into memory", "c-mut");
      }
      lastSkipped = skipped;
      send({ type: "scan", name: name, files: files, osv: $("#osv").checked }, transfer);
    } catch (err) {
      line("[x] " + (err.message || err), "c-bad");
      done();
    }
  }

  async function scanZip(fileName, buf) {
    var name = fileName.replace(/\.zip$/i, "") || "project";
    if (!begin(fileName)) return;
    try {
      if (buf.byteLength > 200 * 1024 * 1024) throw new Error("zip is over 200 MB; pick the folder instead, it skips node_modules without reading it");
      lastSkipped = [];
      send({ type: "scan", name: name, zip: buf, zipName: fileName, osv: $("#osv").checked }, [buf]);
    } catch (err) {
      line("[x] " + (err.message || err), "c-bad");
      done();
    }
  }

  // ---------- inputs ----------
  $("#pick-dir").addEventListener("click", function () { startWorker(); $("#dir").click(); });
  $("#pick-zip").addEventListener("click", function () { startWorker(); $("#zip").click(); });

  $("#dir").addEventListener("change", function () {
    var list = Array.prototype.slice.call(this.files || []);
    this.value = "";
    if (!list.length) return;
    var top = (list[0].webkitRelativePath || list[0].name).split("/")[0];
    var entries = list.map(function (f) {
      var rel = (f.webkitRelativePath || f.name).split("/").slice(1).join("/") || f.name;
      return { rel: rel, size: f.size, file: f };
    });
    scanEntries(top, entries);
  });

  $("#zip").addEventListener("change", async function () {
    var f = this.files && this.files[0];
    this.value = "";
    if (f) scanZip(f.name, await f.arrayBuffer());
  });

  document.querySelectorAll("[data-sample]").forEach(function (b) {
    b.addEventListener("click", async function () {
      var src = b.getAttribute("data-sample");
      startWorker();
      try {
        var res = await fetch(src);
        if (!res.ok) throw new Error("HTTP " + res.status);
        scanZip(src.split("/").pop(), await res.arrayBuffer());
      } catch (err) { line("[x] could not load the sample: " + err.message, "c-bad"); }
    });
  });

  // drag and drop: a .zip, a folder, or loose files
  ["dragenter", "dragover"].forEach(function (t) {
    drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.add("over"); });
  });
  ["dragleave", "drop"].forEach(function (t) {
    drop.addEventListener(t, function (e) { e.preventDefault(); if (t === "drop" || e.target === drop) drop.classList.remove("over"); });
  });
  drop.addEventListener("drop", async function (e) {
    startWorker();
    var dt = e.dataTransfer;
    var items = dt.items ? Array.prototype.slice.call(dt.items) : [];
    var roots = items.map(function (i) { return i.webkitGetAsEntry ? i.webkitGetAsEntry() : null; }).filter(Boolean);
    if (roots.length === 1 && roots[0].isFile && /\.zip$/i.test(roots[0].name)) {
      var zf = dt.files[0];
      return scanZip(zf.name, await zf.arrayBuffer());
    }
    if (!roots.length && dt.files.length === 1 && /\.zip$/i.test(dt.files[0].name)) {
      return scanZip(dt.files[0].name, await dt.files[0].arrayBuffer());
    }
    if (!roots.length) { line("[x] this browser can't read dropped folders; use Pick a folder", "c-bad"); return; }
    if (!cfg) { line("[*] waiting for the engine to finish loading…", "c-mut"); try { await waitForCfg(); } catch (err) { return; } }
    var single = roots.length === 1 && roots[0].isDirectory;
    var name = single ? roots[0].name : "dropped-files";
    line("[*] reading the dropped " + (single ? "folder" : "files") + "…", "c-mut");
    var entries = [], skipped = [];
    async function walk(entry, rel) {
      if (entry.isFile) {
        var file = await new Promise(function (res, rej) { entry.file(res, rej); });
        entries.push({ rel: rel, size: file.size, file: file });
        return;
      }
      var base = entry.name;
      // never open the folders the scanner skips (node_modules can hold 100k files)
      if (rel && (cfg.skip_dirs.indexOf(base) >= 0 || (base.charAt(0) === "." && cfg.keep_hidden.indexOf(base) < 0))) {
        skipped.push([rel + "/", (base.charAt(0) === "." ? "hidden folder " : "folder ") + base + "/ (not opened)"]);
        return;
      }
      var reader = entry.createReader(), batch;
      do {
        batch = await new Promise(function (res, rej) { reader.readEntries(res, rej); });
        for (var i = 0; i < batch.length; i++) await walk(batch[i], rel ? rel + "/" + batch[i].name : batch[i].name);
      } while (batch.length);
    }
    try {
      if (single) await walk(roots[0], "");
      else for (var i = 0; i < roots.length; i++) await walk(roots[i], roots[i].name);
    } catch (err) { line("[x] could not read the drop: " + err.message, "c-bad"); return; }
    scanEntries(name, entries, skipped);
  });

  // ---------- results ----------
  function dl(id, name, text, type) {
    var a = $(id);
    var url = URL.createObjectURL(new Blob([text], { type: type }));
    urls.push(url);
    a.href = url;
    a.download = name;
    a.removeAttribute("aria-disabled");
  }

  function show(r) {
    var s = r.summary;
    urls.forEach(URL.revokeObjectURL);
    urls = [];
    var slug = s.name.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "project";
    dl("#dl-html", slug + ".hexforge-map.html", r.html, "text/html");
    dl("#dl-json", slug + ".hexforge-map.json", r.json, "application/json");
    dl("#dl-sarif", slug + ".sarif", r.sarif, "application/sarif+json");
    dl("#dl-md", slug + ".hexforge-map.md", r.md, "text/markdown");

    var g = $("#r-grade");
    g.textContent = s.grade;
    g.className = "grade g-" + s.grade;
    $("#r-name").textContent = s.name + " · " + s.points + " risk points";
    $("#r-files").textContent = s.files_read;
    $("#r-routes").textContent = s.routes;
    $("#r-routes-open").textContent = s.routes_open + " with no auth check found";
    $("#r-find").textContent = s.findings;
    var c = s.counts, parts = [];
    ["critical", "high", "medium", "low", "info"].forEach(function (k) { if (c[k]) parts.push(c[k] + " " + k); });
    $("#r-counts").textContent = parts.join(" · ") || "no open findings";
    $("#r-stack").textContent = [s.frameworks.join(", ") || "no framework recognised", s.languages.join(", "), s.auth.length ? "auth: " + s.auth.join(", ") : "no auth library found"].join(" · ");
    $("#r-deps").textContent = s.deps;

    var ul = $("#r-top");
    ul.textContent = "";
    s.top.forEach(function (f) {
      var li = document.createElement("li");
      var sev = document.createElement("span");
      sev.className = "sev " + f.severity;
      sev.textContent = f.severity;
      var body = document.createElement("span");
      body.appendChild(document.createTextNode(f.title + " "));
      var where = document.createElement("small");
      where.textContent = f.file + ":" + f.line + " · ";
      var a = document.createElement("a");
      a.href = "../#rule=" + encodeURIComponent(f.rule_id);
      a.textContent = f.rule_id;
      a.title = "Open this rule in the catalog";
      where.appendChild(a);
      body.appendChild(where);
      li.appendChild(sev);
      li.appendChild(body);
      ul.appendChild(li);
    });
    if (!s.top.length) { var li = document.createElement("li"); li.textContent = "No open findings."; ul.appendChild(li); }

    var sk = r.skipped && r.skipped.length ? r.skipped : lastSkipped;
    var box = $("#r-skipped");
    box.hidden = !sk.length;
    if (sk.length) {
      var reasons = {};
      sk.forEach(function (x) { var k = x[1].replace(/ \(not opened\)$/, ""); reasons[k] = (reasons[k] || 0) + 1; });
      var top = Object.keys(reasons).sort(function (a, b) { return reasons[b] - reasons[a]; }).slice(0, 6)
        .map(function (k) { return reasons[k] + " × " + k; }).join(", ");
      $("#r-skipped-sum").textContent = sk.length + " skipped before the scan: " + top;
      var list = $("#r-skipped-list");
      list.textContent = "";
      sk.slice(0, 400).forEach(function (x) {
        var li = document.createElement("li");
        li.textContent = x[0] + "  ";
        var why = document.createElement("span");
        why.textContent = x[1];
        li.appendChild(why);
        list.appendChild(li);
      });
      if (sk.length > 400) { var more = document.createElement("li"); more.textContent = "… and " + (sk.length - 400) + " more"; list.appendChild(more); }
    }

    var frame = $("#report");
    frame.srcdoc = r.html;
    var res = $("#result");
    res.hidden = false;
    res.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
  }

  $("#fs").addEventListener("click", function () {
    var f = $("#report");
    if (f.requestFullscreen) f.requestFullscreen();
  });

  // Start loading the engine now unless the visitor asked to save data.
  var saveData = navigator.connection && navigator.connection.saveData;
  if (!saveData) startWorker();
  else setEngine("", "engine: loads when you start a scan (data saver is on)");
})();
