(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement, app = $('app-shell');
  const on = () => !root.classList.contains('fx-off') && !matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Botella de bienvenida (una vez por sesión)
  if (on() && !sessionStorage.getItem('rlp_hola')) {
    sessionStorage.setItem('rlp_hola', 1);
    const s = document.createElement('div');
    s.id = 'splash';
    s.innerHTML = '<div class="botella"><i></i></div><b>RutaLáctea</b>';
    s.onclick = () => s.remove();
    document.body.append(s);
    setTimeout(() => s.remove(), 2000);
  }

  // Siluetas de carga hasta que llegan los datos
  app.classList.add('fx-loading');
  const ready = () => app.classList.remove('fx-loading');
  document.addEventListener('rlp:data', ready);
  new MutationObserver((_, o) => { if (!app.classList.contains('hidden')) { setTimeout(ready, 5000); o.disconnect(); } })
    .observe(app, { attributes: true });

  // Saludo con sol o luna
  const hello = document.createElement('p');
  hello.id = 'saludo';
  $('view-hoy').prepend(hello);
  // Camioncito de reparto
  const road = document.createElement('div');
  road.id = 'ruta'; road.setAttribute('aria-hidden', 'true'); road.innerHTML = '<span>🚚</span>';
  hello.after(road);
  document.addEventListener('rlp:render', () => {
    const h = new Date().getHours();
    const [t, i] = h < 12 ? ['Buenos días', '☀️'] : h < 19 ? ['Buenas tardes', '🌤️'] : ['Buenas noches', '🌙'];
    hello.innerHTML = `<span>${i}</span> ${t}, ${window.RLP.state.profile?.name || ''}`;
  });

  // Onda al tocar botones y destello que sigue el dedo en las tarjetas
  document.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('.btn,.nav-item');
    if (!b || !on()) return;
    const w = document.createElement('i');
    w.className = 'onda';
    w.style.left = e.clientX + 'px'; w.style.top = e.clientY + 'px';
    document.body.append(w);
    setTimeout(() => w.remove(), 500);
  });
  document.addEventListener('pointermove', (e) => {
    const c = e.target.closest?.('.card');
    if (!c) return;
    const r = c.getBoundingClientRect();
    c.style.setProperty('--mx', e.clientX - r.left + 'px');
    c.style.setProperty('--my', e.clientY - r.top + 'px');
  });
})();
