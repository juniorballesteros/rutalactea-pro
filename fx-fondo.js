/* Fondo animado suave de la aplicación (solo apariencia). Se puede apagar en Configuración. */
(function () {
    'use strict';
    var KEY = 'rlp_fx';
    var canvas = document.getElementById('app-canvas');
    var appEl = document.getElementById('app-shell');
    if (!canvas || !appEl || !canvas.getContext) return;

    var ctx = canvas.getContext('2d');
    var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    var saveData = !!(navigator.connection && navigator.connection.saveData);
    var fine = window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches;
    var api = window.appFx = { frames: 0, running: false, bubbles: 0 };

    function enabled() {
        try { return localStorage.getItem(KEY) !== 'off'; } catch (_) { return true; }
    }
    api.enabled = enabled;

    // Colores del fondo según la hora: noche → mañana → día → tarde → noche (se mezclan suavemente)
    var STOPS = [
        { h: 0,  a: [20, 184, 166],  b: [99, 102, 241],  c: [56, 189, 248] },
        { h: 6,  a: [251, 191, 36],  b: [52, 211, 153],  c: [244, 114, 182] },
        { h: 12, a: [16, 185, 129],  b: [14, 165, 233],  c: [245, 158, 11] },
        { h: 18, a: [249, 115, 22],  b: [168, 85, 247],  c: [236, 72, 153] },
        { h: 24, a: [20, 184, 166],  b: [99, 102, 241],  c: [56, 189, 248] }
    ];
    function mix(p, q, k) { return [Math.round(p[0] + (q[0] - p[0]) * k), Math.round(p[1] + (q[1] - p[1]) * k), Math.round(p[2] + (q[2] - p[2]) * k)]; }
    function palFor(hour) {
        for (var i = 0; i < STOPS.length - 1; i++) {
            if (hour >= STOPS[i].h && hour <= STOPS[i + 1].h) {
                var k = (hour - STOPS[i].h) / (STOPS[i + 1].h - STOPS[i].h);
                return { a: mix(STOPS[i].a, STOPS[i + 1].a, k), b: mix(STOPS[i].b, STOPS[i + 1].b, k), c: mix(STOPS[i].c, STOPS[i + 1].c, k) };
            }
        }
        return STOPS[2];
    }
    function nowHour() { var d = new Date(); return d.getHours() + d.getMinutes() / 60; }
    var PAL = palFor(nowHour());
    setInterval(function () { PAL = palFor(nowHour()); }, 60000);
    api.palette = palFor;
    api.currentPalette = function () { return PAL; };
    function rgbs(c) { return c[0] + ',' + c[1] + ',' + c[2]; }

    var W = 0, H = 0, dpr = 1, t = 0, last = 0, raf = 0;
    var bubbles = [];
    var mouse = { x: -9999, y: -9999, nx: 0.5 };

    function canRun() {
        return enabled() && !reduce && !saveData && !document.hidden && !appEl.classList.contains('hidden');
    }

    function makeBubble(randomY) {
        var r = 5 + Math.random() * 18;
        return { x: Math.random() * W, y: randomY ? Math.random() * H : H + r + Math.random() * 80, r: r,
                 vy: 0.12 + Math.random() * 0.34, sway: 6 + Math.random() * 14, phase: Math.random() * 6.28, vx: 0 };
    }

    function resize() {
        dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        // Se mide el propio lienzo (queda pegado a la pantalla visible)
        var rect = canvas.getBoundingClientRect();
        var nw = Math.max(1, Math.round(rect.width || window.innerWidth));
        var nh = Math.max(1, Math.round(rect.height || window.innerHeight));
        var soft = W > 0 && nw === W && Math.abs(nh - H) < 240;   // barra del navegador que sube/baja: no reiniciar
        var oldH = H;
        W = nw; H = nh;
        canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (soft) {
            for (var j = 0; j < bubbles.length; j++) bubbles[j].y = Math.min(H + bubbles[j].r, bubbles[j].y + (H - oldH));
            return;
        }
        var n = W < 700 ? 7 : 14;
        bubbles = [];
        for (var i = 0; i < n; i++) bubbles.push(makeBubble(true));
        api.bubbles = bubbles.length;
    }

    function glow(cx, cy, r, rgb, a) {
        var g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
        g.addColorStop(0, 'rgba(' + rgb + ',' + a + ')');
        g.addColorStop(1, 'rgba(' + rgb + ',0)');
        ctx.fillStyle = g;
        ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    }

    function wave(base, amp, len, speed, shift, color) {
        ctx.beginPath(); ctx.moveTo(0, H);
        for (var x = 0; x <= W + 16; x += 16) {
            ctx.lineTo(x, base + Math.sin((x + shift) / len + t * speed) * amp + Math.sin((x + shift) / (len * 0.5) - t * speed * 1.4) * amp * 0.3);
        }
        ctx.lineTo(W, H); ctx.closePath(); ctx.fillStyle = color; ctx.fill();
    }

    function draw(dt) {
        ctx.clearRect(0, 0, W, H);
        // Resplandores de color que se mueven lento
        glow(W * (0.18 + 0.10 * Math.sin(t * 0.13)), H * (0.20 + 0.08 * Math.cos(t * 0.11)), Math.max(W, H) * 0.45, rgbs(PAL.a), 0.19);
        glow(W * (0.85 + 0.07 * Math.cos(t * 0.10)), H * (0.25 + 0.10 * Math.sin(t * 0.15)), Math.max(W, H) * 0.42, rgbs(PAL.b), 0.15);
        glow(W * (0.55 + 0.12 * Math.sin(t * 0.09)), H * (0.95 + 0.05 * Math.cos(t * 0.12)), Math.max(W, H) * 0.40, rgbs(PAL.c), 0.12);

        // las olas se desplazan con el mouse y también al hacer scroll
        var par = (mouse.nx - 0.5) * 50 + (window.pageYOffset || 0) * 0.18;
        wave(H * 0.90, 12, 170, 0.35, par * 0.6, 'rgba(' + rgbs(PAL.a) + ',.11)');
        wave(H * 0.95, 14, 130, 0.50, par, 'rgba(' + rgbs(PAL.b) + ',.12)');

        for (var i = 0; i < bubbles.length; i++) {
            var b = bubbles[i];
            b.y -= b.vy * dt * 60;
            b.x += Math.sin(t * 0.7 + b.phase) * b.sway * 0.012 + b.vx; b.vx *= 0.94;
            var dx = b.x - mouse.x, dy = b.y - mouse.y, d2 = dx * dx + dy * dy, R = 110;
            if (d2 < R * R) { var d = Math.sqrt(d2) || 1, f = (1 - d / R) * 1.8; b.vx += (dx / d) * f * 0.3; b.y += (dy / d) * f; }
            if (b.y < -b.r - 10) { bubbles[i] = makeBubble(false); continue; }
            if (b.x < -b.r) b.x = W + b.r; else if (b.x > W + b.r) b.x = -b.r;
            ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, 6.2832);
            ctx.fillStyle = 'rgba(16,185,129,.07)'; ctx.fill();
            ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(5,150,105,.26)'; ctx.stroke();
            ctx.beginPath(); ctx.arc(b.x - b.r * 0.35, b.y - b.r * 0.35, b.r * 0.22, 0, 6.2832);
            ctx.fillStyle = 'rgba(255,255,255,.55)'; ctx.fill();
        }
    }

    function frame(ts) {
        if (!canRun()) { api.running = false; ctx.clearRect(0, 0, W, H); return; }
        raf = requestAnimationFrame(frame);
        if (ts - last < 33) return;            // máximo ~30 cuadros por segundo (ahorra batería)
        var dt = Math.min(0.06, (ts - last) / 1000 || 0.033);
        last = ts; t += dt; draw(dt); api.frames++;
    }

    function start() {
        if (api.running || !canRun()) return;
        if (!W) resize();
        api.running = true; last = performance.now(); raf = requestAnimationFrame(frame);
    }

    api.setEnabled = function (on) {
        try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch (_) {}
        if (on) start(); else { api.running = false; cancelAnimationFrame(raf); ctx.clearRect(0, 0, W, H); }
    };

    if (fine) {
        window.addEventListener('pointermove', function (e) { mouse.x = e.clientX; mouse.y = e.clientY; mouse.nx = e.clientX / Math.max(1, W); }, { passive: true });
        document.addEventListener('pointerleave', function () { mouse.x = mouse.y = -9999; mouse.nx = 0.5; });
    }
    window.addEventListener('resize', function () { resize(); start(); });
    document.addEventListener('visibilitychange', start);
    new MutationObserver(start).observe(appEl, { attributes: true, attributeFilter: ['class'] });
    start();
})();
/* =====================================================================
   v19 — Capa moderna: bienvenida, indicador de pestañas, barra de progreso,
   números que suben, ondas al tocar y confeti al registrar una venta.
   Solo apariencia. Se apaga con "Animaciones y fondo" o con "reducir movimiento".
   ===================================================================== */
(function () {
    'use strict';
    var KEY = 'rlp_fx';
    var root = document.documentElement;
    var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    function userOn() { try { return localStorage.getItem(KEY) !== 'off'; } catch (_) { return true; } }
    function sync() { root.classList.toggle('fx-off', !userOn() || reduce); }
    function fxOn() { return !root.classList.contains('fx-off'); }
    sync();

    // El interruptor de Configuración ahora apaga también estas animaciones
    var api = window.appFx = window.appFx || { enabled: userOn, setEnabled: function (on) { try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch (_) {} } };
    var prevSet = api.setEnabled;
    api.setEnabled = function (on) { prevSet(on); sync(); if (on) placeIndicator(); };

    var appEl = document.getElementById('app-shell');
    var navWrap = document.getElementById('main-nav-modules');
    var navRow = navWrap && navWrap.firstElementChild;

    // ---------- Indicador de pestaña que se desliza + barra de progreso ----------
    var ind = null, bar = null, lastMod = '';
    if (navRow) { ind = document.createElement('div'); ind.className = 'v19-ind'; ind.setAttribute('aria-hidden', 'true'); navRow.appendChild(ind); }
    bar = document.createElement('div'); bar.className = 'v19-bar'; bar.setAttribute('aria-hidden', 'true'); document.body.appendChild(bar);
    bar.addEventListener('animationend', function () { bar.classList.remove('run'); });

    function placeIndicator() {
        if (!ind || !navRow) return;
        var a = navRow.querySelector('.mod-btn.active');
        if (!a || !a.offsetWidth) return;
        ind.style.width = a.offsetWidth + 'px';
        ind.style.transform = 'translateX(' + a.offsetLeft + 'px)';
        if (navWrap.scrollWidth > navWrap.clientWidth) {
            var left = a.offsetLeft - (navWrap.clientWidth - a.offsetWidth) / 2;
            try { navWrap.scrollTo({ left: Math.max(0, left), behavior: fxOn() ? 'smooth' : 'auto' }); } catch (_) { navWrap.scrollLeft = Math.max(0, left); }
        }
    }
    function runBar() {
        if (!fxOn()) return;
        bar.classList.remove('run'); void bar.offsetWidth; bar.classList.add('run');
    }
    if (navRow) {
        new MutationObserver(function () {
            var a = navRow.querySelector('.mod-btn.active');
            var id = a ? a.id : '';
            placeIndicator();
            if (id && lastMod && id !== lastMod) runBar();
            if (id) lastMod = id;
        }).observe(navRow, { attributes: true, attributeFilter: ['class'], subtree: true });
        window.addEventListener('resize', placeIndicator);
        window.addEventListener('load', placeIndicator);
    }

    // ---------- Bienvenida al entrar a la app ----------
    function showSplash() {
        if (!fxOn()) return;
        var old = document.querySelector('.v19-splash'); if (old) old.remove();
        var name = (document.title || '').split(' — ')[0] || '';
        var s = document.createElement('div');
        s.className = 'v19-splash'; s.setAttribute('aria-hidden', 'true');
        s.innerHTML = '<div class="drop"><svg viewBox="0 0 64 100" width="58" height="90" aria-hidden="true">'
            + '<defs><clipPath id="v21-bot"><path d="M25 4h14v11c0 4 8 7 8 16v55a9 9 0 0 1-9 9H26a9 9 0 0 1-9-9V31c0-9 8-12 8-16z"/></clipPath></defs>'
            + '<g clip-path="url(#v21-bot)"><g class="milk"><g class="wave"><path d="M-64 0q16-9 32 0t32 0t32 0t32 0t32 0t32 0V140H-64z" fill="#ffffff"/></g></g></g>'
            + '<path d="M25 4h14v11c0 4 8 7 8 16v55a9 9 0 0 1-9 9H26a9 9 0 0 1-9-9V31c0-9 8-12 8-16z" fill="none" stroke="#d1fae5" stroke-width="3.4" stroke-linejoin="round"/>'
            + '</svg></div>'
            + '<div class="hi">¡Bienvenido!</div><div class="nm"></div>';
        s.querySelector('.nm').textContent = name;
        document.body.appendChild(s);
        setTimeout(function () { s.remove(); }, 2000);
    }
    if (appEl) {
        var wasHidden = appEl.classList.contains('hidden');
        new MutationObserver(function () {
            var hidden = appEl.classList.contains('hidden');
            if (wasHidden && !hidden) { showSplash(); requestAnimationFrame(function () { requestAnimationFrame(placeIndicator); }); }
            wasHidden = hidden;
        }).observe(appEl, { attributes: true, attributeFilter: ['class'] });
    }

    // ---------- Números que suben (tarjetas de Hoy y de Cuentas) ----------
    var NUM = /^(\D*?)(\d{1,3}(?:\.\d{3})+|\d+)(\D*)$/;
    function parse(t) {
        var m = NUM.exec((t || '').trim());
        if (!m || /^[,.]\d/.test(m[3])) return null;
        return { pre: m[1], n: parseInt(m[2].replace(/\./g, ''), 10), post: m[3] };
    }
    function countUp(el) {
        var txt = el.textContent;
        if (txt === el.__shown) return;                  // lo escribimos nosotros
        if (el.__raf) { cancelAnimationFrame(el.__raf); el.__raf = 0; }
        var p = parse(txt);
        el.__target = p ? p.n : 0;                       // valor final (lo usa el anillo de la meta)
        var from = el.__cur || 0;
        if (!p || !fxOn() || document.hidden || !el.offsetParent || p.n === from || Math.abs(p.n - from) < 2) {
            el.__shown = txt; el.__cur = p ? p.n : 0; return;
        }
        var t0 = performance.now(), dur = 750;
        (function step(now) {
            var k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
            var v = from + (p.n - from) * e;
            var out = k >= 1 ? txt : p.pre + Math.round(v).toLocaleString('es-CO') + p.post;
            el.__shown = out; el.textContent = out;
            if (k < 1) el.__raf = requestAnimationFrame(step);
            else {
                el.__raf = 0; el.__cur = p.n;
                el.classList.remove('v21-bump'); void el.offsetWidth; el.classList.add('v21-bump');
                el.addEventListener('animationend', function done() { el.classList.remove('v21-bump'); el.removeEventListener('animationend', done); });
            }
        })(t0);
    }
    ['hoy-vendido', 'hoy-cobrado', 'hoy-cartera', 'hoy-leche', 'stat-total-deudas', 'stat-clients-debtors'].forEach(function (id) {
        var el = document.getElementById(id);
        if (!el) return;
        new MutationObserver(function () { countUp(el); }).observe(el, { childList: true, characterData: true, subtree: true });
    });

    // ---------- Ondas al tocar botones ----------
    var RIPPLE = 'button.bg-emerald-600, button.bg-emerald-700, button.bg-sky-600, button.bg-amber-600, button.bg-red-600, .chip, .bn-btn, .mod-btn, .quickpay button';
    document.addEventListener('pointerdown', function (e) {
        if (!fxOn() || !e.target.closest) return;
        var b = e.target.closest(RIPPLE);
        if (!b || b.disabled || !b.closest('#main-app, #bottom-nav, #custom-dialog-modal')) return;
        var cs = getComputedStyle(b);
        if (cs.position === 'absolute' || cs.position === 'fixed') return;
        b.classList.add('v19-rp');
        var r = b.getBoundingClientRect(), size = Math.max(r.width, r.height) * 1.5;
        var s = document.createElement('span');
        s.className = 'v19-ripple'; s.style.width = s.style.height = size + 'px';
        s.style.left = (e.clientX - r.left - size / 2) + 'px'; s.style.top = (e.clientY - r.top - size / 2) + 'px';
        b.appendChild(s); setTimeout(function () { s.remove(); }, 650);
    }, { passive: true });

    // ---------- Confeti al registrar una venta ----------
    function confetti() {
        if (!fxOn()) return;
        var c = document.createElement('canvas');
        c.setAttribute('aria-hidden', 'true');
        c.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:75';
        var W = c.width = window.innerWidth, H = c.height = window.innerHeight;
        document.body.appendChild(c);
        var ctx = c.getContext('2d'), cols = ['#34d399', '#10b981', '#0ea5e9', '#fbbf24', '#f472b6', '#ffffff'];
        var parts = [], n = W < 700 ? 60 : 90;
        for (var i = 0; i < n; i++) {
            var ang = (-Math.PI / 2) + (Math.random() - 0.5) * 1.5, sp = 7 + Math.random() * 9;
            parts.push({ x: W / 2, y: H * 0.42, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, s: 5 + Math.random() * 6,
                r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.4, c: cols[i % cols.length], round: Math.random() < 0.4 });
        }
        var t0 = performance.now(), DUR = 1700;
        (function loop(now) {
            var el = (now || performance.now()) - t0;
            ctx.clearRect(0, 0, W, H);
            parts.forEach(function (p) {
                p.vy += 0.32; p.vx *= 0.992; p.x += p.vx; p.y += p.vy; p.r += p.vr;
                ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r);
                ctx.globalAlpha = Math.max(0, 1 - el / DUR); ctx.fillStyle = p.c;
                if (p.round) { ctx.beginPath(); ctx.arc(0, 0, p.s / 2, 0, 6.2832); ctx.fill(); } else ctx.fillRect(-p.s / 2, -p.s / 3, p.s, p.s * 0.66);
                ctx.restore();
            });
            if (el < DUR) requestAnimationFrame(loop); else c.remove();
        })(t0);
    }
    api.confetti = confetti;
    var rec = document.getElementById('modal-receipt');
    if (rec) {
        var recHidden = rec.classList.contains('hidden');
        new MutationObserver(function () {
            var h = rec.classList.contains('hidden');
            if (recHidden && !h) {
                var area = document.getElementById('receipt-printable-area');
                if (!area || area.textContent.indexOf('COPIA') === -1) confetti();   // no en reimpresiones
            }
            recHidden = h;
        }).observe(rec, { attributes: true, attributeFilter: ['class'] });
    }
})();
