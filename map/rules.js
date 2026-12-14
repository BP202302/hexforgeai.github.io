// HexForge Map · rule catalog. Data: rules.json, generated from hexforge_map by map/build.py.
(function () {
  "use strict";
  var app = document.getElementById("rules-app");
  if (!app) return;
  var $ = function (s) { return app.querySelector(s); };
  var SEV = ["critical", "high", "medium", "low"];
  var KIND = { code: "code rules", secret: "secrets", file: "files", route: "routes", dependency: "dependencies" };
  var APPLIES = { route: "routes (all frameworks)", dependency: "manifests (OSV)", file: "any file" };
  var REPO = "https://github.com/BP202302/hexforge-map/blob/";
  var data = null, state = { q: "", sev: {}, kind: {}, lang: {}, cwe: {}, open: null };

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "text") n.textContent = attrs[k];
      else if (k === "class") n.className = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c != null) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return n;
  }

  function langsOf(r) { return r.langs && r.langs.length ? r.langs : ["Any file"]; }

  function matches(r, skip) {
    if (skip !== "sev" && any(state.sev) && !r.severity_range.some(function (s) { return state.sev[s]; })) return false;
    if (skip !== "kind" && any(state.kind) && !state.kind[r.kind]) return false;
    if (skip !== "lang" && any(state.lang)) {
      var ls = langsOf(r);
      if (ls.indexOf("Any file") < 0 && !ls.some(function (l) { return state.lang[l]; })) return false;
    }
    if (skip !== "cwe" && any(state.cwe) && !state.cwe[r.cwe]) return false;
    if (state.q) {
      var hay = [r.id, r.title, r.cwe, r.fix, r.kind, langsOf(r).join(" "), (r.exts || []).join(" "),
        r.stride.map(function (s) { return data.stride[s]; }).join(" ")].join(" ").toLowerCase();
      var words = state.q.toLowerCase().split(/\s+/).filter(Boolean);
      for (var i = 0; i < words.length; i++) if (hay.indexOf(words[i]) < 0) return false;
    }
    return true;
  }
  function any(o) { for (var k in o) if (o[k]) return true; return false; }

  function chips(box, group, values, label) {
    box.textContent = "";
    box.appendChild(el("span", { text: label }));
    values.forEach(function (v) {
      var n = data.rules.filter(function (r) {
        if (!matches(r, group)) return false;
        if (group === "sev") return r.severity_range.indexOf(v) >= 0;
        if (group === "kind") return r.kind === v;
        if (group === "lang") return langsOf(r).indexOf(v) >= 0 || langsOf(r).indexOf("Any file") >= 0;
        return r.cwe === v;
      }).length;
      var b = el("button", { type: "button", "aria-pressed": String(!!state[group][v]) },
        [group === "kind" ? KIND[v] : v, el("small", { text: String(n) })]);
      b.addEventListener("click", function () { state[group][v] = !state[group][v]; render(); });
      box.appendChild(b);
    });
  }

  function detail(r) {
    var dl = el("dl");
    function row(k, v) { if (v == null || v === "") return; dl.appendChild(el("dt", { text: k })); dl.appendChild(el("dd", {}, [v])); }
    row("fix", r.fix);
    row("severity", r.severity_range.join(" or ") + (r.severity_note ? " (" + r.severity_note + ")" : "") +
      ". Lower in test, example and fixture files.");
    if (r.cwe) row("cwe", el("a", { href: "https://cwe.mitre.org/data/definitions/" + r.cwe.replace("CWE-", "") + ".html",
      target: "_blank", rel: "noopener noreferrer", text: r.cwe }));
    row("confidence", r.confidence);
    row("stride", r.stride.map(function (s) { return s + " · " + data.stride[s]; }).join(", "));
    if (r.exts) row("file types", r.exts.join(" "));
    if (r.pattern) row("pattern", el("pre", { text: r.pattern }));
    if (data.generated_from.commit && r.line) {
      row("source", el("a", { href: REPO + data.generated_from.commit + "/hexforge_map/" + r.source + "#L" + r.line,
        target: "_blank", rel: "noopener noreferrer", text: r.source + ":" + r.line }));
    }
    return el("tr", { class: "det" }, [el("td", { colspan: "6" }, [dl])]);
  }

  function render() {
    chips($("#f-sev"), "sev", SEV, "severity");
    chips($("#f-kind"), "kind", Object.keys(KIND), "type");
    chips($("#f-lang"), "lang", ["JS/TS", "Python", "Go", "Java/Kotlin", "PHP", "Ruby", "HTML", "Config"], "language");
    var cwes = {};
    data.rules.forEach(function (r) { if (r.cwe) cwes[r.cwe] = (cwes[r.cwe] || 0) + 1; });
    var topCwe = Object.keys(cwes).sort(function (a, b) { return cwes[b] - cwes[a] || a.localeCompare(b); }).slice(0, 10);
    Object.keys(state.cwe).forEach(function (c) { if (state.cwe[c] && topCwe.indexOf(c) < 0) topCwe.push(c); });
    chips($("#f-cwe"), "cwe", topCwe, "cwe");

    var rows = data.rules.filter(function (r) { return matches(r); });
    rows.sort(function (a, b) { return SEV.indexOf(a.severity) - SEV.indexOf(b.severity) || a.id.localeCompare(b.id); });
    $("#r-count").textContent = "";
    $("#r-count").appendChild(el("span", {}, [el("b", { text: String(rows.length) }), " of " + data.rules.length + " rules"]));
    var tb = $("#r-body");
    tb.textContent = "";
    rows.forEach(function (r) {
      var open = state.open === r.id;
      var cwe = r.cwe ? el("a", { href: "https://cwe.mitre.org/data/definitions/" + r.cwe.replace("CWE-", "") + ".html",
        target: "_blank", rel: "noopener noreferrer", text: r.cwe }) : "";
      var stride = el("td", { class: "hide-s" });
      r.stride.forEach(function (s) { stride.appendChild(el("abbr", { title: data.stride[s], text: s })); stride.appendChild(document.createTextNode(" ")); });
      var sevTxt = r.severity_range.length > 2 ? "varies" : r.severity_range[0];
      var tr = el("tr", { class: "r", tabindex: "0", "aria-expanded": String(open), id: "rule-" + r.id }, [
        el("td", { class: "id", text: r.id }),
        el("td", { class: "t", text: r.title }),
        el("td", {}, [el("span", { class: "sev " + (sevTxt === "varies" ? "info" : sevTxt),
          text: r.severity_range.length === 2 ? r.severity_range[1].slice(0, 3) + "–" + r.severity_range[0] : sevTxt })]),
        el("td", { class: "hide-s" }, [cwe]),
        stride,
        el("td", { class: "hide-s", text: APPLIES[r.kind] || langsOf(r).join(", ").replace("Any file", "any file") })
      ]);
      function toggle(e) {
        if (e.target.closest("a")) return;
        state.open = state.open === r.id ? null : r.id;
        render();
        var again = document.getElementById("rule-" + r.id);
        if (again) again.focus({ preventScroll: true });
      }
      tr.addEventListener("click", toggle);
      tr.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(e); } });
      tb.appendChild(tr);
      if (open) tb.appendChild(detail(r));
    });
    if (!rows.length) tb.appendChild(el("tr", { class: "empty" }, [el("td", { colspan: "6", text: "No rule matches. Clear a filter." })]));
  }

  function fromHash() {
    var m = /^#rule=([\w.-]+)$/.exec(location.hash);
    if (!m || !data) return;
    var id = decodeURIComponent(m[1]);
    if (!data.rules.some(function (r) { return r.id === id; })) return;
    state = { q: id, sev: {}, kind: {}, lang: {}, cwe: {}, open: id };
    $("#r-q").value = id;
    render();
    document.getElementById("rules").scrollIntoView();
  }

  fetch(app.getAttribute("data-src")).then(function (r) {
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  }).then(function (d) {
    data = d;
    var g = d.generated_from;
    $("#r-src").textContent = "";
    $("#r-src").appendChild(document.createTextNode("generated from hexforge_map " + g.version + (g.commit ? " @ " : "")));
    if (g.commit) $("#r-src").appendChild(el("a", { href: "https://github.com/BP202302/hexforge-map/tree/" + g.commit,
      target: "_blank", rel: "noopener noreferrer", text: g.commit.slice(0, 7) }));
    var t;
    $("#r-q").addEventListener("input", function () {
      clearTimeout(t);
      var v = this.value;
      t = setTimeout(function () { state.q = v.trim(); render(); }, 90);
    });
    $("#r-reset").addEventListener("click", function () {
      state = { q: "", sev: {}, kind: {}, lang: {}, cwe: {}, open: null };
      $("#r-q").value = "";
      render();
    });
    render();
    fromHash();
    addEventListener("hashchange", fromHash);
  }).catch(function (e) {
    $("#r-body").textContent = "";
    $("#r-body").appendChild(el("tr", { class: "empty" }, [el("td", { colspan: "6", text: "Could not load rules.json (" + e.message + ")." })]));
  });
})();
