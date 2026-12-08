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
tool('🌙', 'Modo oscuro', () => flip('dark'));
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
  if (e.target.id !== 'goal-btn') return;
  const v = prompt('Meta de venta diaria (COP):', pref('goal') || '');
  if (v !== null) { pref('goal', Number(v.replace(/\D/g, ''))); draw(); }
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
    .map(([n, v]) => `<li><span>${n}</span><b>${fmt(v)}</b></li>`).join('') || '<li>Sin datos todavía</li>';
  const debts = Object.values(d.clients || {}).filter((c) => c.debt > 0).map((c) => [c.businessName, c.debt]);
  const low = Object.values(d.products || {}).filter((p) => Number(p.stock) <= Number(p.minStock ?? 5)).length;
  panel.innerHTML = `
    <h3>Ventas de los últimos 7 días</h3>
    <div class="bars">${totals.map((t, i) => `<div title="${cop(t)}"><i style="height:${(t / max) * 80}px"></i>${days[i].slice(8)}</div>`).join('')}</div>
    ${goal ? `<p>Meta de hoy: ${cop(totals[6])} de ${cop(goal)}${totals[6] >= goal ? ' 🎉' : ''}</p><progress max="${goal}" value="${totals[6]}"></progress>` : ''}
    <button type="button" id="goal-btn" class="linkbtn">Fijar meta diaria</button>
    ${isOwner() && low ? `<p class="lowalert">⚠️ ${low} productos con poco stock en bodega</p>` : ''}
    <h3>Más vendidos (7 días)</h3><ol>${rank(Object.entries(qty), (v) => +v.toFixed(2))}</ol>
    <h3>Mayores deudas (total ${cop(debts.reduce((a, x) => a + x[1], 0))})</h3><ol>${rank(debts, cop)}</ol>`;
}
document.addEventListener('rlp:render', draw);
