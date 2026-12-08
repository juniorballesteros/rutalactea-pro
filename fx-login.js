/* Efectos visuales de la pantalla de ingreso (solo apariencia; no toca la lógica de la app) */
(function () {
    'use strict';
    var screen = document.getElementById('auth-screen');
    var canvas = document.getElementById('auth-canvas');
    var card = document.querySelector('.auth-card');
    if (!screen || !canvas || !canvas.getContext) return;

    var ctx = canvas.getContext('2d');
    var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    var finePointer = window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches;
    var fx = window.__authFx = { frames: 0, running: false, bubbles: 0 };

    var W = 0, H = 0, dpr = 1, t = 0, raf = 0;
    var bubbles = [], ripples = [];
    var mouse = { x: -9999, y: -9999, nx: 0.5 };

    function isVisible() {
        return !document.hidden && !screen.classList.contains('hidden') && screen.offsetParent !== null;
    }

    function makeBubble(randomY) {
        var r = 4 + Math.random() * 20;
        return {
            x: Math.random() * W,
            y: randomY ? Math.random() * H : H + r + Math.random() * 60,
            r: r,
            vy: 0.18 + Math.random() * 0.55 + (20 - r) * 0.012,
            sway: 8 + Math.random() * 22,
            phase: Math.random() * Math.PI * 2,
            a: 0.10 + Math.random() * 0.20,
            vx: 0
        };
    }

    function resize() {
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        var rect = screen.getBoundingClientRect();
        W = Math.max(1, rect.width);
        H = Math.max(1, rect.height);
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        var count = Math.round(Math.min(46, Math.max(16, (W * H) / 26000)));
        if (W < 600) count = Math.min(count, 20);
        bubbles = [];
        for (var i = 0; i < count; i++) bubbles.push(makeBubble(true));
        fx.bubbles = bubbles.length;
        if (reduce) draw(0);
    }

    function wave(base, amp, len, speed, shift, color) {
        ctx.beginPath();
        ctx.moveTo(0, H);
        for (var x = 0; x <= W + 12; x += 12) {
            var y = base + Math.sin((x + shift) / len + t * speed) * amp + Math.sin((x + shift) / (len * 0.47) - t * speed * 1.3) * amp * 0.35;
            ctx.lineTo(x, y);
        }
        ctx.lineTo(W, H);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
    }

    function draw(dt) {
        ctx.clearRect(0, 0, W, H);

        // Olas del valle (se desplazan según el mouse)
        var par = (mouse.nx - 0.5) * 60;
        wave(H * 0.80, 20, 150, 0.45, par * 0.6, 'rgba(13,148,136,.22)');
        wave(H * 0.86, 24, 190, 0.32, par, 'rgba(4,120,87,.34)');
        wave(H * 0.93, 18, 120, 0.55, par * 1.4, 'rgba(2,44,34,.62)');

        // Burbujas de leche
        for (var i = 0; i < bubbles.length; i++) {
            var b = bubbles[i];
            b.y -= b.vy * dt * 60;
            var sx = Math.sin(t * 0.8 + b.phase) * b.sway * 0.02;
            b.x += sx + b.vx;
            b.vx *= 0.94;
            var dx = b.x - mouse.x, dy = b.y - mouse.y, d2 = dx * dx + dy * dy, R = 130;
            if (d2 < R * R) {
                var d = Math.sqrt(d2) || 1, f = (1 - d / R) * 2.2;
                b.vx += (dx / d) * f * 0.4;
                b.y += (dy / d) * f;
            }
            if (b.y < -b.r - 10) { bubbles[i] = makeBubble(false); continue; }
            if (b.x < -b.r) b.x = W + b.r; else if (b.x > W + b.r) b.x = -b.r;

            var g = ctx.createRadialGradient(b.x - b.r * 0.35, b.y - b.r * 0.35, b.r * 0.1, b.x, b.y, b.r);
            g.addColorStop(0, 'rgba(255,255,255,' + (b.a + 0.22) + ')');
            g.addColorStop(1, 'rgba(255,255,255,' + (b.a * 0.25) + ')');
            ctx.beginPath();
            ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
            ctx.fillStyle = g;
            ctx.fill();
            ctx.lineWidth = 1;
            ctx.strokeStyle = 'rgba(255,255,255,' + (b.a + 0.08) + ')';
            ctx.stroke();
        }

        // Ondas al tocar / hacer clic
        for (var k = ripples.length - 1; k >= 0; k--) {
            var rp = ripples[k];
            rp.r += 260 * dt;
            rp.a -= 1.1 * dt;
            if (rp.a <= 0) { ripples.splice(k, 1); continue; }
            ctx.beginPath();
            ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
            ctx.lineWidth = 2;
            ctx.strokeStyle = 'rgba(167,243,208,' + rp.a + ')';
            ctx.stroke();
        }
    }

    var last = 0;
    function frame(ts) {
        if (!isVisible()) { fx.running = false; return; }
        var dt = Math.min(0.05, (ts - last) / 1000 || 0.016);
        last = ts;
        t += dt;
        draw(dt);
        fx.frames++;
        raf = requestAnimationFrame(frame);
    }

    function start() {
        if (reduce || fx.running || !isVisible()) return;
        fx.running = true;
        last = performance.now();
        raf = requestAnimationFrame(frame);
    }

    // ----- Interacción: burbujas que huyen, ondas, tarjeta que se inclina -----
    function localPoint(e) {
        var r = screen.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    screen.addEventListener('pointermove', function (e) {
        var p = localPoint(e);
        mouse.x = p.x; mouse.y = p.y; mouse.nx = p.x / Math.max(1, W);
        if (!card || !finePointer || reduce) return;
        var c = card.getBoundingClientRect();
        var cx = c.left + c.width / 2, cy = c.top + c.height / 2;
        var rx = Math.max(-1, Math.min(1, (e.clientY - cy) / (window.innerHeight / 2)));
        var ry = Math.max(-1, Math.min(1, (e.clientX - cx) / (window.innerWidth / 2)));
        card.style.setProperty('--rx', (-rx * 5).toFixed(2) + 'deg');
        card.style.setProperty('--ry', (ry * 7).toFixed(2) + 'deg');
        card.style.setProperty('--mx', (e.clientX - c.left) + 'px');
        card.style.setProperty('--my', (e.clientY - c.top) + 'px');
    });

    screen.addEventListener('pointerleave', function () {
        mouse.x = mouse.y = -9999; mouse.nx = 0.5;
        if (card) { card.style.setProperty('--rx', '0deg'); card.style.setProperty('--ry', '0deg'); }
    });

    screen.addEventListener('pointerdown', function (e) {
        if (reduce) return;
        if (e.target.closest && e.target.closest('.auth-card')) return;
        var p = localPoint(e);
        ripples.push({ x: p.x, y: p.y, r: 4, a: 0.7 });
        for (var i = 0; i < 6; i++) {
            var b = makeBubble(false);
            b.x = p.x + (Math.random() - 0.5) * 40; b.y = p.y + (Math.random() - 0.5) * 20; b.r = 3 + Math.random() * 9;
            bubbles.push(b);
        }
        if (bubbles.length > 90) bubbles.splice(0, bubbles.length - 90);
        fx.bubbles = bubbles.length;
    });

    // Efecto "onda" en el botón principal
    var btn = document.getElementById('btn-login');
    if (btn) {
        btn.addEventListener('pointerdown', function (e) {
            if (reduce) return;
            var r = btn.getBoundingClientRect();
            var s = document.createElement('span');
            var size = Math.max(r.width, r.height) * 1.4;
            s.className = 'auth-ripple';
            s.style.width = s.style.height = size + 'px';
            s.style.left = (e.clientX - r.left - size / 2) + 'px';
            s.style.top = (e.clientY - r.top - size / 2) + 'px';
            btn.appendChild(s);
            setTimeout(function () { s.remove(); }, 650);
        });
    }

    // Mostrar / ocultar contraseña
    var eye = document.getElementById('no-eye');
    var pass = document.getElementById('login-password');
    if (eye && pass) {
        eye.addEventListener('click', function () {
            var show = pass.type === 'password';
            pass.type = show ? 'text' : 'password';
            eye.classList.toggle('on', show);
            eye.setAttribute('aria-pressed', show ? 'true' : 'false');
            eye.setAttribute('aria-label', show ? 'Ocultar contraseña' : 'Mostrar contraseña');
            pass.focus();
        });
    }

    window.addEventListener('resize', function () { resize(); start(); });
    document.addEventListener('visibilitychange', start);
    new MutationObserver(function () {
        if (screen.classList.contains('hidden') && pass && pass.type !== 'password') {
            pass.type = 'password';
            if (eye) { eye.classList.remove('on'); eye.setAttribute('aria-pressed', 'false'); eye.setAttribute('aria-label', 'Mostrar contraseña'); }
        }
        start();
    }).observe(screen, { attributes: true, attributeFilter: ['class'] });

    resize();
    start();
})();
