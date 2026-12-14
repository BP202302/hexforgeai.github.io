// HexForge · terminal effects: code rain, boot log, scroll reveal, text decode.
(function () {
  "use strict";
  document.documentElement.classList.add("js");
  var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---- code rain ----
  function rain() {
    var c = document.getElementById("rain");
    if (!c || still) return;
    var ctx = c.getContext("2d");
    var glyphs = "0123456789ABCDEF<>/{}[]#$%=*:;".split("");
    var size = 15, cols = 0, drops = [], last = 0;
    function fit() {
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      c.width = innerWidth * dpr; c.height = innerHeight * dpr;
      c.style.width = innerWidth + "px"; c.style.height = innerHeight + "px";
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(innerWidth / size);
      drops = [];
      for (var i = 0; i < cols; i++) drops.push(Math.random() * -60);
    }
    function frame(t) {
      requestAnimationFrame(frame);
      if (document.hidden || t - last < 55) return;
      last = t;
      ctx.fillStyle = "rgba(2, 5, 3, .16)";
      ctx.fillRect(0, 0, innerWidth, innerHeight);
      ctx.font = size + "px ui-monospace, Menlo, Consolas, monospace";
      for (var i = 0; i < cols; i++) {
        var y = drops[i] * size;
        if (y > 0) {
          ctx.fillStyle = Math.random() < .04 ? "#d8ffe6" : "#39ff88";
          ctx.fillText(glyphs[(Math.random() * glyphs.length) | 0], i * size, y);
        }
        if (y > innerHeight && Math.random() > .975) drops[i] = 0;
        drops[i] += .55;
      }
    }
    fit();
    addEventListener("resize", fit);
    requestAnimationFrame(frame);
  }

  // ---- boot log: lines appear one by one, commands are typed ----
  function boot(el) {
    var lines = Array.prototype.slice.call(el.querySelectorAll(".ln"));
    if (still) { lines.forEach(function (l) { l.classList.add("on"); }); return; }
    var i = 0;
    function next() {
      if (i >= lines.length) return;
      var l = lines[i++];
      l.classList.add("on");
      if (l.hasAttribute("data-cmd")) {
        var full = l.getAttribute("data-cmd"), pe = l.querySelector(".p"), prompt = pe ? pe.outerHTML : "", n = 0;
        (function type() {
          l.innerHTML = prompt + full.slice(0, n).replace(/&/g, "&amp;").replace(/</g, "&lt;") + '<span class="cursor"></span>';
          if (n++ < full.length) setTimeout(type, 28 + Math.random() * 40);
          else { l.innerHTML = prompt + full.replace(/&/g, "&amp;").replace(/</g, "&lt;"); setTimeout(next, 260); }
        })();
      } else {
        setTimeout(next, l.classList.contains("slow") ? 520 : 170);
      }
    }
    setTimeout(next, 350);
  }

  // ---- decode effect for headings ----
  var noise = "!<>-_\\/[]{}=+*^?#01ABCDEF";
  function decode(el) {
    if (still || el.dataset.done) return;
    el.dataset.done = "1";
    var target = el.textContent, frame = 0, total = 22;
    el.setAttribute("aria-label", target);
    (function tick() {
      var out = "";
      for (var k = 0; k < target.length; k++) {
        var ch = target[k];
        if (ch === " " || k < (frame / total) * target.length) out += ch;
        else out += noise[(Math.random() * noise.length) | 0];
      }
      el.textContent = out;
      if (frame++ < total) setTimeout(tick, 34);
      else el.textContent = target;
    })();
  }

  function reveal() {
    var items = document.querySelectorAll(".reveal");
    if (!("IntersectionObserver" in window)) {
      items.forEach(function (n) { n.classList.add("in"); });
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        e.target.classList.add("in");
        e.target.querySelectorAll("[data-decode]").forEach(decode);
        io.unobserve(e.target);
      });
    }, { threshold: .12 });
    items.forEach(function (n) { io.observe(n); });
    // anything already scrolled past (fast scroll, anchor jump) shows too
    var queued = false;
    function sweep() {
      queued = false;
      items.forEach(function (n) {
        if (!n.classList.contains("in") && n.getBoundingClientRect().top < innerHeight) {
          n.classList.add("in");
          n.querySelectorAll("[data-decode]").forEach(decode);
          io.unobserve(n);
        }
      });
    }
    addEventListener("scroll", function () { if (!queued) { queued = true; setTimeout(sweep, 120); } }, { passive: true });
    sweep();
  }

  function tabs() {
    var frame = document.getElementById("frame");
    if (!frame) return;
    document.querySelectorAll(".tabs button").forEach(function (b) {
      b.addEventListener("click", function () {
        document.querySelectorAll(".tabs button").forEach(function (x) { x.setAttribute("aria-pressed", String(x === b)); });
        frame.src = b.getAttribute("data-src");
      });
    });
  }

  function start() {
    rain();
    document.querySelectorAll(".term-b[data-boot]").forEach(boot);
    reveal();
    tabs();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
