const { state, auth, sendPasswordResetEmail, formatCOP: cop, isOwner, todayISO } = window.RLP;
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const pref = (k, v) => v === undefined ? localStorage.getItem('rlp_' + k) : localStorage.setItem('rlp_' + k, v);

// Avisos flotantes en vez de alert()
const toasts = el('div', { id: 'toasts' });
toasts.setAttribute('role', 'status');
document.body.append(toasts);
window.alert = (msg) => {
  const t = el('div', { className: 'toast', textContent: msg });
  toasts.append(t);
  setTimeout(() => t.remove(), 4500);
};

// Modo oscuro, letra grande y volver arriba
const tools = el('div', { id: 'tools' });
const tool = (text, label, fn) => {
  const b = el('button', { type: 'button', textContent: text, title: label, onclick: fn });
  b.setAttribute('aria-label', label);
  tools.append(b);
};
const flip = (cls) => pref(cls, document.body.classList.toggle(cls) ? 1 : 0);
['dark', 'big'].forEach((c) => pref(c) === '1' && document.body.classList.add(c));
tool('🌙', 'Modo oscuro', (e) => {
  if (!document.startViewTransition || document.documentElement.classList.contains('fx-off')) return flip('dark');
  const { clientX: x, clientY: y } = e;
  document.startViewTransition(() => flip('dark')).ready.then(() => document.documentElement.animate(
    { clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(150% at ${x}px ${y}px)`] },
    { duration: 650, pseudoElement: '::view-transition-new(root)' }));
});
tool('🔠', 'Letra grande', () => flip('big'));
tool('⬆️', 'Volver arriba', () => scrollTo({ top: 0, behavior: 'smooth' }));
document.body.append(tools);

// Ver contraseña y recuperarla
const pass = $('login-password');
const link = (text, fn) => el('button', { type: 'button', className: 'linkbtn', textContent: text, onclick: fn });
pass.after(
  link('Ver contraseña', () => (pass.type = pass.type === 'password' ? 'text' : 'password')),
  link('Olvidé mi contraseña', async () => {
    const email = $('login-email').value.trim();
    if (!email) return alert('Escribe tu correo primero.');
    try { await sendPasswordResetEmail(auth, email); alert('Revisa tu correo para cambiar la contraseña.'); }
    catch { alert('No se pudo enviar el correo. Verifica la dirección y la señal.'); }
  })
);

// Billetes rápidos
const bills = el('div', { id: 'bills' });
[0, 10000, 20000, 50000, 100000].forEach((v) => bills.append(el('button', {
  type: 'button', className: 'btn btn-xs', textContent: v ? '+' + cop(v) : 'Exacto',
  onclick: () => {
    const total = state.cart.reduce((a, i) => a + Math.round(i.qty * i.price), 0);
    const input = $('pos-received');
    input.value = v ? (Number(input.value) || 0) + v : total;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
})));
$('pos-cash-box').append(bills);
$('pos-products-grid').addEventListener('click', () => navigator.vibrate?.(25), true);

// Panel del día: meta, 7 días, top productos, mayores deudas, stock bajo
const panel = el('section', { id: 'panel', className: 'card' });
$('view-hoy').append(panel);
panel.addEventListener('click', (e) => {
  if (!e.target.closest('#goal-btn')) return;
  const v = prompt('Meta de venta diaria (COP):', pref('goal') || '');
  if (v !== null) { pref('goal', Number(v.replace(/\D/g, ''))); document.dispatchEvent(new Event('rlp:render')); }
});
function draw() {
  const d = state.data;
  const sales = Object.values(d.sales || {}).filter((s) => s.type !== 'return' && (isOwner() || s.driverUid === state.user?.uid));
  const [y, m, day] = todayISO().split('-').map(Number);
  const days = [...Array(7)].map((_, i) => new Date(Date.UTC(y, m - 1, day - 6 + i)).toISOString().slice(0, 10));
  const totals = days.map((x) => sales.filter((s) => s.date === x).reduce((a, s) => a + s.total, 0));
  const max = Math.max(1, ...totals);
  const goal = Number(pref('goal')) || 0;
  const qty = {};
  sales.filter((s) => s.date >= days[0]).forEach((s) => (s.items || []).forEach((i) => (qty[i.name] = (qty[i.name] || 0) + i.qty)));
  const rank = (rows, fmt) => rows.sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([n, v, extra = '']) => `<li><span>${n}</span><b>${fmt(v)}</b>${extra}</li>`).join('') || '<li>Sin datos todavía</li>';
  // Antigüedad: factura fiada más vieja que aún cubre la deuda
  const age = (c) => {
    let left = c.debt, date = '';
    Object.values(d.sales || {}).filter((x) => x.clientId === c.id && x.type === 'credit').sort((a, b) => b.timestamp - a.timestamp)
      .some((x) => { date = x.date; return (left -= x.total) <= 0; });
    return window.VisualFx?.age(date, c.debt) || '';
  };
  const debts = Object.values(d.clients || {}).filter((c) => c.debt > 0).map((c) => [c.businessName, c.debt, age(c)]);
  const low = Object.values(d.products || {}).filter((p) => Number(p.stock) <= Number(p.minStock ?? 5)).length;
  panel.innerHTML = `
    <h3>Ventas de los últimos 7 días</h3>
    <div class="bars">${totals.map((t, i) => `<div title="${cop(t)}"><i style="height:${(t / max) * 80}px"></i>${days[i].slice(8)}</div>`).join('')}</div>
    <button type="button" id="goal-btn" class="ring" style="--p:${goal ? Math.min(100, Math.round(totals[6] / goal * 100)) : 0}" aria-label="Fijar meta diaria"></button>
    <p>${goal ? `Hoy ${cop(totals[6])} de ${cop(goal)}${totals[6] >= goal ? ' 🎉 ¡Meta cumplida!' : ''}` : 'Toca el anillo para fijar tu meta del día'}</p>
    <div class="tanque" title="Lleno = tu mejor día de la semana"><i style="height:${Math.round(totals[6] / max * 100)}%"></i></div>
    <p class="muted">Tanque de ventas: lleno es tu mejor día de la semana</p>
    ${isOwner() && low ? `<p class="lowalert">⚠️ ${low} productos con poco stock en bodega</p>` : ''}
    <h3>Más vendidos (7 días)</h3><ol>${rank(Object.entries(qty), (v) => +v.toFixed(2))}</ol>
    <h3>Mayores deudas (total ${cop(debts.reduce((a, x) => a + x[1], 0))})</h3><ol>${rank(debts, cop)}</ol>`;
}
document.addEventListener('rlp:render', () => {
  draw();
  const ring = $('goal-btn');
  ring.innerHTML = `<span>${ring.style.getPropertyValue('--p')}%</span>`;
});

// El dueño aprueba o quita conductores
const team = el('section', { className: 'card' });
$('view-hoy').append(team);
document.addEventListener('rlp:render', () => {
  const list = Object.entries(state.data.drivers || {});
  team.hidden = !isOwner() || !list.length;
  team.replaceChildren(el('h3', { textContent: 'Acceso de conductores' }));
  list.forEach(([uid, d]) => {
    const ok = state.data.approved?.[uid] === true;
    const row = el('p', { textContent: `${d.name} (${d.email}) ` });
    row.append(el('button', { type: 'button', className: 'btn btn-xs', textContent: ok ? 'Quitar acceso' : 'Aprobar',
      onclick: () => {
        if (confirm(`¿${ok ? 'Quitar el acceso a' : 'Aprobar a'} ${d.name}?`))
          window.RLP.commitUpdates({ [`companies/${state.companyId}/approved/${uid}`]: ok ? null : true });
      } }));
    team.append(row);
  });
});
