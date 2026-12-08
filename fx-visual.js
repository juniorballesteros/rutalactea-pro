/* v26: esqueletos de carga, chulo de confirmación, vuelo al carrito, tanque de leche y semáforo de deudas.
   Solo apariencia: no cambia datos. Se apaga con Configuración → Animaciones. */
(function () {
    'use strict';
    var css = document.createElement('style');
    css.textContent =
        '.fx-loading .hoy-card .v,.fx-loading .hoy-card .s,.fx-loading #view-ventas h4{color:transparent!important;border-radius:8px;min-height:1em;background:linear-gradient(90deg,#94a3b833 25%,#94a3b877 50%,#94a3b833 75%) 0 0/200% 100%}' +
        'html:not(.fx-off) .fx-loading .hoy-card .v,html:not(.fx-off) .fx-loading .hoy-card .s,html:not(.fx-off) .fx-loading #view-ventas h4{animation:fx-shim 1.2s linear infinite}' +
        '@keyframes fx-shim{to{background-position:-200% 0}}' +
        '#fx-check{position:fixed;inset:0;z-index:9999;display:grid;place-content:center;justify-items:center;gap:12px;pointer-events:none;animation:fx-out .3s ease 1.3s forwards}' +
        '#fx-check svg{width:128px;height:128px;filter:drop-shadow(0 8px 20px #0006)}#fx-check path{stroke-dasharray:60;animation:fx-draw .5s ease .2s backwards}' +
        '#fx-check b{background:#064e3b;color:#fff;padding:6px 16px;border-radius:99px}' +
        '#fx-check circle{transform-origin:center;animation:fx-pop .4s cubic-bezier(.2,1.6,.4,1) backwards}' +
        '@keyframes fx-pop{from{transform:scale(0)}}@keyframes fx-draw{from{stroke-dashoffset:60}}@keyframes fx-out{to{opacity:0}}' +
        '.fx-dot{position:fixed;z-index:9998;width:22px;height:22px;margin:-11px;border-radius:50%;background:#10b981;border:3px solid #fff;box-shadow:0 4px 10px #0005;pointer-events:none}' +
        '.fx-tank{position:relative;height:46px;margin-top:8px;border:2px solid currentColor;border-radius:6px 6px 14px 14px;overflow:hidden}' +
        '.fx-tank i{position:absolute;left:0;right:0;bottom:0;height:0;background:#fff;border-top:3px solid #bae6fd;transition:height 1s ease}' +
        '.fx-age{display:inline-block;margin-top:4px;padding:1px 8px;border-radius:99px;font:700 11px system-ui;white-space:nowrap}' +
        '.fx-age.g{background:#dcfce7;color:#166534}.fx-age.a{background:#fef3c7;color:#92400e}.fx-age.r{background:#fee2e2;color:#991b1b}' +
        '@media print{#fx-check,.fx-dot{display:none!important}}';
    document.head.appendChild(css);

    function on() {
        return !document.documentElement.classList.contains('fx-off') && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
    var timer = 0, from = null, count = 0;

    document.addEventListener('click', function (e) {
        var b = e.target.closest && e.target.closest('#pos-products-grid > *');
        if (b) from = b.getBoundingClientRect();
    }, true);

    window.VisualFx = {
        loading: function (yes) {
            var app = document.getElementById('app-shell');
            clearTimeout(timer);
            app.classList.toggle('fx-loading', yes);
            if (yes) timer = setTimeout(function () { app.classList.remove('fx-loading'); }, 6000);
        },
        check: function (text) {
            var old = document.getElementById('fx-check'); if (old) old.remove();
            var d = document.createElement('div');
            d.id = 'fx-check'; d.setAttribute('role', 'status');
            d.innerHTML = '<svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="25" fill="#059669"/><path d="M14 27l8 8 16-17" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg><b></b>';
            d.querySelector('b').textContent = text;
            document.body.appendChild(d);
            setTimeout(function () { d.remove(); }, 1700);
        },
        cart: function (n) {
            var added = n > count; count = n;
            if (!added || !from || !on()) return;
            var start = from; from = null;
            var target = document.getElementById('cart-bar');
            if (!target || !target.offsetParent && !target.getClientRects().length) target = document.getElementById('cart-total-display');
            var end = target.getBoundingClientRect();
            var x0 = start.left + start.width / 2, y0 = start.top + start.height / 2;
            var dx = end.left + end.width / 2 - x0, dy = Math.min(end.top + end.height / 2, innerHeight - 20) - y0;
            var dot = document.createElement('div');
            dot.className = 'fx-dot'; dot.style.left = x0 + 'px'; dot.style.top = y0 + 'px';
            document.body.appendChild(dot);
            dot.animate([{ transform: 'none' }, { transform: 'translate(' + dx / 2 + 'px,' + (Math.min(0, dy) - 90) + 'px) scale(1.3)' },
                { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(.4)' }], { duration: 700, easing: 'ease-in-out' });
            setTimeout(function () { dot.remove(); }, 700);
        },
        // El tanque lleno equivale al día con más leche registrado
        tank: function (liters, logs) {
            var card = document.getElementById('hoy-leche').parentNode;
            var tank = card.querySelector('.fx-tank');
            if (!tank) { tank = document.createElement('div'); tank.className = 'fx-tank'; tank.appendChild(document.createElement('i')); card.appendChild(tank); }
            var days = {};
            (logs || []).forEach(function (l) { days[l.date] = (days[l.date] || 0) + (l.liters || 0); });
            var max = Math.max.apply(null, [liters].concat(Object.keys(days).map(function (k) { return days[k]; })));
            var pct = max > 0 ? Math.round(liters / max * 100) : 0;
            tank.firstChild.style.height = pct + '%';
            tank.setAttribute('role', 'img');
            tank.setAttribute('aria-label', 'Tanque al ' + pct + '% de tu mejor día');
            tank.title = tank.getAttribute('aria-label');
        },
        age: function (iso, pending) {
            var t = Date.parse(iso + 'T00:00:00');
            if (!pending || isNaN(t)) return '';
            var d = Math.max(0, Math.floor((Date.now() - t) / 864e5));
            return '<br><span class="fx-age ' + (d <= 7 ? 'g' : d <= 30 ? 'a' : 'r') + '">' + (d === 0 ? 'Hoy' : d === 1 ? 'Hace 1 día' : 'Hace ' + d + ' días') + '</span>';
        }
    };
})();
