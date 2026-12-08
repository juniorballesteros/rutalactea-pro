/* Movimiento adaptado a RutaLáctea: solo apariencia y gestos */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;
  const on = () => !root.classList.contains('fx-off') && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (localStorage.getItem('rlp_fx') === 'off') root.classList.add('fx-off');

  const sw = document.createElement('button');
  sw.type = 'button'; sw.textContent = '✨'; sw.title = 'Activar o apagar animaciones';
  sw.setAttribute('aria-label', sw.title);
  sw.onclick = () => { localStorage.setItem('rlp_fx', root.classList.toggle('fx-off') ? 'off' : 'on'); location.reload(); };
  $('tools')?.append(sw);

  // Títulos, tarjetas en cascada y números que suben
  function count(el) {
    const end = el.textContent, n = Number(end.replace(/[^\d]/g, ''));
    if (!n) return;
    const t0 = performance.now(); let wrote = end;
    requestAnimationFrame(function step(t) {
      if (el.textContent !== wrote) return; // llegaron datos nuevos
      const k = Math.min(1, Math.max(0, (t - t0) / 700));
      wrote = k < 1 ? end.replace(/\d[\d.]*/, Math.round(n * k).toLocaleString('es-CO')) : end;
      el.textContent = wrote;
      if (k < 1) requestAnimationFrame(step);
    });
  }
  let last = 0;
  const order = [...document.querySelectorAll('.nav-item')];
  order.forEach((btn, i) => btn.addEventListener('click', () => {
    const view = $('view-' + btn.dataset.view);
    view.dataset.dir = i < last ? 'prev' : 'next'; last = i;
    if (!on()) return;
    [...view.children].forEach((c, j) => { c.style.setProperty('--i', Math.min(j, 7)); c.classList.add('v24-in'); });
    setTimeout(() => view.querySelectorAll('.v24-in').forEach((c) => c.classList.remove('v24-in')), 1300);
    view.querySelectorAll('[id^="kpi-"]:not([id$="count"])').forEach(count);
  }));

  // Deslizar entre secciones (celular)
  let x = 0, y = 0, from = null;
  addEventListener('touchstart', (e) => { x = e.touches[0].clientX; y = e.touches[0].clientY; from = e.target; }, { passive: true });
  addEventListener('touchend', (e) => {
    const dx = e.changedTouches[0].clientX - x, dy = e.changedTouches[0].clientY - y;
    if (Math.abs(dx) < 90 || Math.abs(dy) > 55 || !from?.closest('.view') || from.closest('input,select,textarea,table,#cart-items-list')) return;
    order[order.findIndex((b) => b.classList.contains('active')) + (dx < 0 ? 1 : -1)]?.click();
  }, { passive: true });

  // Deslizar a la izquierda un producto del carrito para quitarlo
  const cart = $('cart-items-list'); let cx = 0, row = null;
  cart.addEventListener('touchstart', (e) => { row = e.target.closest('.cart-item'); cx = e.touches[0].clientX; }, { passive: true });
  cart.addEventListener('touchend', (e) => {
    if (row && e.changedTouches[0].clientX - cx < -90) row.querySelector('[data-cart-del]')?.click();
  });

  // Producto que vuela al carrito
  $('pos-products-grid').addEventListener('click', () => setTimeout(() => {
    window.VisualFx.cart(window.RLP.state.cart.reduce((a, i) => a + i.qty, 0));
  }));

  // Chulo y confeti al registrar una venta
  document.addEventListener('rlp:sale', () => {
    window.VisualFx.check('¡Venta registrada!');
    if (!on()) return;
    for (let i = 0; i < 40; i++) {
      const p = document.createElement('i'); p.className = 'confeti';
      p.style.background = ['#10b981', '#ffc107', '#38bdf8', '#f472b6'][i % 4];
      document.body.append(p);
      p.animate([{ transform: 'translate(0,0)' }, { transform: `translate(${(Math.random() - .5) * 360}px,${150 + Math.random() * 350}px) rotate(${Math.random() * 720}deg)`, opacity: 0 }],
        { duration: 1200, easing: 'cubic-bezier(.2,.6,.4,1)' }).onfinish = () => p.remove();
    }
  });
})();
