import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getDatabase,
  ref,
  get,
  set,
  update,
  onValue
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';
import { firebaseConfig, APP_DEFAULTS } from './firebase-config.js';

const CONFIG_DEFAULTS = {
  appName: 'RutaLáctea Pro',
  currency: 'COP',
  defaultTowns: [
    'Ubaté',
    'Lenguazaque',
    'Cucunubá',
    'Sutatausa',
    'Tausa',
    'Guachetá',
    'Fúquene',
    'Simijaca',
    'Chiquinquirá',
    'Bogotá'
  ],
  defaultCreditLimit: 500000,
  defaultMoraDays: 15,
  ...(APP_DEFAULTS || {})
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

// Neutraliza HTML en textos guardados (evita inyección)
function clean(v) {
  if (typeof v === 'string') return v.replace(/</g, '‹').replace(/>/g, '›').replace(/"/g, '”');
  if (v && typeof v === 'object') Object.keys(v).forEach((k) => (v[k] = clean(v[k])));
  return v;
}

// ==================== ESTADO GLOBAL ====================
const state = {
  user: null,
  profile: null,
  companyId: null,
  isRegistering: false,
  lowStockOnly: false,
  cart: [],
  lastReceiptText: '',
  lastReceiptPhone: '',
  currentStatementClientId: null,
  data: {
    info: {},
    drivers: {},
    products: {},
    driverStock: {},
    clients: {},
    sales: {},
    payments: {},
    expenses: {},
    preorders: {},
    dispatches: {}
  }
};

// ==================== UTILIDADES ====================
const $ = (id) => document.getElementById(id);

function emailToKey(email) {
  return String(email || '').trim().toLowerCase().replace(/\./g, ',');
}

function todayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function firstDayOfMonthISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}-01`;
}

function formatCOP(val) {
  const num = Math.round(Number(val) || 0);
  return '$' + num.toLocaleString('es-CO');
}

function formatQty(val) {
  const num = Number(val) || 0;
  return Number.isInteger(num) ? String(num) : num.toFixed(2).replace(/\.?0+$/, '');
}

function genId(prefix = 'id') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function daysBetween(dateStrA, dateStrB) {
  if (!dateStrA || !dateStrB) return 0;
  const a = new Date(dateStrA + 'T00:00:00');
  const b = new Date(dateStrB + 'T00:00:00');
  return Math.floor((b - a) / (1000 * 60 * 60 * 24));
}

function isOwner() {
  return state.profile?.role === 'owner';
}

function getAllTowns() {
  const setTowns = new Set(CONFIG_DEFAULTS.defaultTowns);
  Object.values(state.data.clients || {}).forEach((c) => {
    if (c.town) setTowns.add(c.town.trim());
  });
  return Array.from(setTowns).sort((a, b) => a.localeCompare(b, 'es'));
}

// ==================== PERSISTENCIA OFFLINE Y COLA DE SINCRONIZACIÓN ====================
function getCacheKey() {
  return `rlp_cache_${state.companyId}`;
}

function getOutboxKey() {
  return `rlp_outbox_${state.companyId}`;
}

function saveLocalCache() {
  if (!state.companyId) return;
  try {
    localStorage.setItem(getCacheKey(), JSON.stringify(state.data));
  } catch (e) {
    console.warn('No se pudo guardar caché local:', e);
  }
}

function loadLocalCache() {
  if (!state.companyId) return false;
  try {
    const raw = localStorage.getItem(getCacheKey());
    if (!raw) return false;
    const parsed = clean(JSON.parse(raw));
    state.data = {
      info: parsed.info || {},
      approved: parsed.approved || {},
      drivers: parsed.drivers || {},
      products: parsed.products || {},
      driverStock: parsed.driverStock || {},
      clients: parsed.clients || {},
      sales: parsed.sales || {},
      payments: parsed.payments || {},
      expenses: parsed.expenses || {},
      preorders: parsed.preorders || {},
      dispatches: parsed.dispatches || {}
    };
    return true;
  } catch {
    return false;
  }
}

function updateSyncIndicator() {
  const badge = $('sync-badge');
  if (!badge) return;
  const outbox = JSON.parse(localStorage.getItem(getOutboxKey()) || '[]');
  if (!navigator.onLine) {
    badge.className = 'sync-badge offline';
    badge.textContent = `🟠 Sin señal (${outbox.length} pend.)`;
  } else if (outbox.length > 0) {
    badge.className = 'sync-badge offline';
    badge.textContent = `🔄 Sincronizando (${outbox.length})...`;
  } else {
    badge.className = 'sync-badge online';
    badge.textContent = '🟢 En línea';
  }
}

function applyLocalMutation(path, value) {
  const prefix = `companies/${state.companyId}/`;
  if (!path.startsWith(prefix)) return;
  const rel = path.slice(prefix.length).split('/');
  let cursor = state.data;
  for (let i = 0; i < rel.length - 1; i++) {
    if (!cursor[rel[i]] || typeof cursor[rel[i]] !== 'object') {
      cursor[rel[i]] = {};
    }
    cursor = cursor[rel[i]];
  }
  const lastKey = rel[rel.length - 1];
  if (value === null) {
    delete cursor[lastKey];
  } else {
    cursor[lastKey] = value;
  }
}

async function commitUpdates(updatesObj) {
  // 1. Aplicar inmediatamente en memoria y caché local (0ms latencia offline)
  Object.entries(updatesObj).forEach(([path, val]) => applyLocalMutation(path, val));
  saveLocalCache();
  renderAll();

  // 2. Guardar en outbox por si no hay red
  const outbox = JSON.parse(localStorage.getItem(getOutboxKey()) || '[]');
  outbox.push({ id: genId('sync'), updates: updatesObj });
  localStorage.setItem(getOutboxKey(), JSON.stringify(outbox));
  updateSyncIndicator();

  // 3. Intentar enviar a Firebase si hay señal
  if (navigator.onLine) {
    flushOutbox(); // sin await: con mala señal no bloquea el recibo
  }
}

let flushing = false;
async function flushOutbox() {
  if (flushing) return;
  if (!state.companyId || !navigator.onLine) {
    updateSyncIndicator();
    return;
  }
  const outbox = JSON.parse(localStorage.getItem(getOutboxKey()) || '[]');
  if (outbox.length === 0) {
    updateSyncIndicator();
    return;
  }

  flushing = true;
  const sent = new Set();
  for (const item of outbox) {
    try {
      await update(ref(db), item.updates);
      sent.add(item.id);
    } catch (err) {
      console.warn('Pendiente por sincronizar:', err);
      if (!String(err.code || err.message).toUpperCase().includes('PERMISSION')) break; // sin señal: conserva el orden
    }
  }
  localStorage.setItem(getOutboxKey(), JSON.stringify(JSON.parse(localStorage.getItem(getOutboxKey()) || '[]').filter((i) => !sent.has(i.id))));
  flushing = false;
  updateSyncIndicator();
}

window.addEventListener('online', () => {
  updateSyncIndicator();
  flushOutbox();
});
window.addEventListener('offline', updateSyncIndicator);

// ==================== AUTENTICACIÓN Y REGISTRO ====================
document.querySelectorAll('.auth-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.auth-tab').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const tab = btn.dataset.authTab;
    $('login-form').classList.toggle('hidden', tab !== 'login');
    $('register-form').classList.toggle('hidden', tab !== 'register');
    $('auth-error').classList.add('hidden');
  });
});

$('reg-role').addEventListener('change', (e) => {
  const isDriver = e.target.value === 'driver';
  $('group-company-name').classList.toggle('hidden', isDriver);
  $('group-owner-email').classList.toggle('hidden', !isDriver);
});

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('auth-error').classList.add('hidden');
  const btn = $('btn-login');
  btn.disabled = true;
  btn.textContent = 'Ingresando...';
  try {
    await signInWithEmailAndPassword(
      auth,
      $('login-email').value.trim(),
      $('login-password').value
    );
  } catch (err) {
    showAuthError('Correo o contraseña incorrectos. Verifica tus datos.');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Entrar al sistema';
  }
});

$('register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('auth-error').classList.add('hidden');
  const role = $('reg-role').value;
  const name = $('reg-name').value.trim();
  const phone = $('reg-phone').value.trim();
  const email = $('reg-email').value.trim().toLowerCase();
  const password = $('reg-password').value;
  const companyName = $('reg-company').value.trim();
  const ownerEmail = $('reg-owner-email').value.trim().toLowerCase();

  if (role === 'owner' && !companyName) {
    showAuthError('Escribe el nombre de tu distribuidora.');
    return;
  }
  if (role === 'driver' && !ownerEmail) {
    showAuthError('Debes ingresar el correo electrónico del Dueño para vincularte a su empresa.');
    return;
  }

  const btn = $('btn-register');
  btn.disabled = true;
  btn.textContent = 'Creando cuenta...';
  state.isRegistering = true;

  try {
    let targetCompanyId = null;

    // Si es conductor, validar primero que el dueño exista antes de crear el usuario Auth
    if (role === 'driver') {
      const ownerSnap = await get(ref(db, `ownerIndex/${emailToKey(ownerEmail)}`));
      if (!ownerSnap.exists()) {
        throw new Error('OWNER_NOT_FOUND');
      }
      targetCompanyId = ownerSnap.val().companyId;
    }

    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const uid = cred.user.uid;

    if (role === 'owner') {
      targetCompanyId = `comp_${uid}`;
      const profile = {
        uid,
        name,
        email,
        phone,
        role: 'owner',
        companyId: targetCompanyId,
        createdAt: Date.now()
      };
      const updates = {
        [`users/${uid}`]: profile,
        [`ownerIndex/${emailToKey(email)}`]: {
          companyId: targetCompanyId,
          ownerUid: uid,
          companyName
        },
        [`companies/${targetCompanyId}/info`]: {
          name: companyName,
          ownerUid: uid,
          ownerEmail: email,
          phone,
          createdAt: Date.now()
        }
      };
      await update(ref(db), updates);
    } else {
      const profile = {
        uid,
        name,
        email,
        phone,
        role: 'driver',
        companyId: targetCompanyId,
        ownerEmail,
        createdAt: Date.now()
      };
      const updates = {
        [`users/${uid}`]: profile,
        [`companies/${targetCompanyId}/drivers/${uid}`]: {
          uid,
          name,
          email,
          phone,
          active: true,
          createdAt: Date.now()
        }
      };
      await update(ref(db), updates);
    }

    state.isRegistering = false;
    await loadUserSession(cred.user);
  } catch (err) {
    state.isRegistering = false;
    if (err.message === 'OWNER_NOT_FOUND') {
      showAuthError('No encontramos ninguna empresa registrada con ese correo de dueño.');
    } else if (err.code === 'auth/email-already-in-use') {
      showAuthError('Ese correo ya está registrado. Inicia sesión.');
    } else {
      showAuthError('No se pudo completar el registro: ' + err.message);
    }
  } finally {
    btn.disabled = false;
    btn.textContent = 'Registrarme';
  }
});

function showAuthError(msg) {
  const el = $('auth-error');
  el.textContent = msg;
  el.classList.remove('hidden');
}

onAuthStateChanged(auth, async (user) => {
  if (state.isRegistering) return;
  if (!user) {
    state.user = null;
    state.profile = null;
    state.companyId = null;
    $('auth-screen').classList.remove('hidden');
    $('app-shell').classList.add('hidden');
    return;
  }
  await loadUserSession(user);
});

async function loadUserSession(user) {
  state.user = user;
  const cachedProfile = JSON.parse(localStorage.getItem(`rlp_profile_${user.uid}`) || 'null');

  try {
    const snap = await get(ref(db, `users/${user.uid}`));
    if (snap.exists()) {
      state.profile = snap.val();
      localStorage.setItem(`rlp_profile_${user.uid}`, JSON.stringify(state.profile));
    } else if (cachedProfile) {
      state.profile = cachedProfile;
    } else {
      // Fallback de seguridad si quedó un usuario sin perfil
      const fallbackComp = `comp_${user.uid}`;
      state.profile = {
        uid: user.uid,
        name: user.email.split('@')[0],
        email: user.email,
        role: 'owner',
        companyId: fallbackComp
      };
      await set(ref(db, `users/${user.uid}`), state.profile);
    }
  } catch {
    state.profile = cachedProfile;
  }

  if (!state.profile) return;
  state.companyId = state.profile.companyId;
  loadLocalCache();

  $('auth-screen').classList.add('hidden');
  $('app-shell').classList.remove('hidden');

  const roleText = isOwner() ? 'Dueño' : 'Conductor';
  $('header-user-info').textContent = `${state.profile.name} (${roleText})`;
  $('owner-drivers-today-card').classList.toggle('hidden', !isOwner());
  $('owner-backup-card').classList.toggle('hidden', !isOwner());

  // Fechas por defecto en Balance y Preventa
  $('bal-from').value = firstDayOfMonthISO();
  $('bal-to').value = todayISO();
  $('pos-delivery-date').value = todayISO();

  updateSyncIndicator();
  renderAll();
  subscribeCompanyData();
  flushOutbox();
}

function subscribeCompanyData() {
  if (!state.companyId) return;
  const companyRef = ref(db, `companies/${state.companyId}`);
  onValue(companyRef, (snap) => {
    if (!snap.exists()) return;
    const val = clean(snap.val());
    state.data = {
      info: val.info || {},
      approved: val.approved || {},
      drivers: val.drivers || {},
      products: val.products || {},
      driverStock: val.driverStock || {},
      clients: val.clients || {},
      sales: val.sales || {},
      payments: val.payments || {},
      expenses: val.expenses || {},
      preorders: val.preorders || {},
      dispatches: val.dispatches || {}
    };
    saveLocalCache();
    document.dispatchEvent(new Event('rlp:data'));
    $('header-company-name').textContent = state.data.info.name || CONFIG_DEFAULTS.appName;
    renderAll();
  }, () => {
    document.dispatchEvent(new Event('rlp:data'));
    alert('Tu cuenta espera la aprobación del dueño. Cuando te apruebe, vuelve a abrir la app.');
  });
}

$('btn-logout').addEventListener('click', async () => {
  const n = JSON.parse(localStorage.getItem(getOutboxKey()) || '[]').length;
  if (n && !confirm(`Hay ${n} cambios sin sincronizar. ¿Salir?`)) return;
  await signOut(auth);
  location.reload();
});
$('btn-sync-now').addEventListener('click', () => flushOutbox());

// ==================== NAVEGACIÓN ====================
function switchView(viewName) {
  document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
  document.querySelectorAll('.nav-item').forEach((n) => n.classList.remove('active'));
  $(`view-${viewName}`)?.classList.remove('hidden');
  document.querySelector(`.nav-item[data-view="${viewName}"]`)?.classList.add('active');
  renderAll();
}

document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

// ==================== MODALES ====================
function openModal(modalId) {
  $('modal-backdrop').classList.remove('hidden');
  document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
  $(modalId).classList.remove('hidden');
}

function closeModals() {
  $('modal-backdrop').classList.add('hidden');
  document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
}

document.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', closeModals);
});

$('modal-backdrop').addEventListener('click', (e) => {
  if (e.target === $('modal-backdrop')) closeModals();
});

// ==================== RENDERIZADO GENERAL ====================
function renderAll() {
  if (!state.companyId) return;
  queueMicrotask(() => document.dispatchEvent(new Event('rlp:render')));
  populateTownSelectors();
  renderHoyView();
  renderPosView();
  renderBodegaView();
  renderRutasView();
  renderClientesView();
  renderBalanceView();
}

function populateTownSelectors() {
  const towns = getAllTowns();
  const optionsHtml =
    `<option value="ALL">Todos los pueblos</option>` +
    towns.map((t) => `<option value="${t}">${t}</option>`).join('');

  const posTown = $('pos-town-filter');
  const cliTown = $('clients-town-filter');
  const prevPos = posTown.value;
  const prevCli = cliTown.value;

  posTown.innerHTML = optionsHtml;
  cliTown.innerHTML = optionsHtml;

  if (towns.includes(prevPos)) posTown.value = prevPos;
  if (towns.includes(prevCli)) cliTown.value = prevCli;

  $('towns-datalist').innerHTML = towns.map((t) => `<option value="${t}"></option>`).join('');
}

// ==================== 1. VISTA HOY ====================
function renderHoyView() {
  const today = todayISO();
  $('hoy-date-label').textContent = new Date().toLocaleDateString('es-CO', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  const allSales = Object.values(state.data.sales || {}).filter((s) => s.date === today);
  const allPayments = Object.values(state.data.payments || {}).filter((p) => p.date === today);
  const allExpenses = Object.values(state.data.expenses || {}).filter((e) => e.date === today);

  const visibleSales = isOwner()
    ? allSales
    : allSales.filter((s) => s.driverUid === state.user.uid);
  const visiblePayments = isOwner()
    ? allPayments
    : allPayments.filter((p) => p.driverUid === state.user.uid);
  const visibleExpenses = isOwner()
    ? allExpenses
    : allExpenses.filter((e) => e.driverUid === state.user.uid);

  let salesTotal = 0;
  let cashSales = 0;
  let creditSales = 0;
  let cashReturns = 0;
  let invoiceCount = 0;

  visibleSales.forEach((s) => {
    if (s.type === 'return') {
      cashReturns += Number(s.total) || 0;
    } else {
      invoiceCount++;
      salesTotal += Number(s.total) || 0;
      if (s.type === 'cash') cashSales += Number(s.total) || 0;
      if (s.type === 'credit') creditSales += Number(s.total) || 0;
    }
  });

  let paymentsTotal = 0;
  let cashPayments = 0;
  visiblePayments.forEach((p) => {
    paymentsTotal += Number(p.amount) || 0;
    if (p.method === 'cash') cashPayments += Number(p.amount) || 0;
  });

  const expensesTotal = visibleExpenses.reduce((acc, e) => acc + (Number(e.amount) || 0), 0);
  const netCash = cashSales + cashPayments - expensesTotal - cashReturns;

  $('kpi-hoy-sales').textContent = formatCOP(salesTotal);
  $('kpi-hoy-sales-count').textContent = `${invoiceCount} facturas`;
  $('kpi-hoy-payments').textContent = formatCOP(paymentsTotal);
  $('kpi-hoy-payments-count').textContent = `${visiblePayments.length} recibos`;
  $('kpi-hoy-credit').textContent = formatCOP(creditSales);
  $('kpi-hoy-expenses').textContent = formatCOP(expensesTotal + cashReturns);
  $('kpi-hoy-expenses-count').textContent = `${visibleExpenses.length} gastos / ${formatCOP(cashReturns)} dev.`;
  $('kpi-hoy-net-cash').textContent = formatCOP(netCash);

  // Tabla por conductor (Dueño)
  if (isOwner()) {
    const tbody = $('tbody-drivers-today');
    const driversList = Object.values(state.data.drivers || {});
    if (driversList.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="muted">Aún no hay conductores vinculados.</td></tr>`;
    } else {
      tbody.innerHTML = driversList
        .map((drv) => {
          const dSales = allSales.filter((s) => s.driverUid === drv.uid && s.type !== 'return');
          const dReturns = allSales.filter((s) => s.driverUid === drv.uid && s.type === 'return');
          const dPays = allPayments.filter((p) => p.driverUid === drv.uid);
          const dExps = allExpenses.filter((e) => e.driverUid === drv.uid);

          const vTot = dSales.reduce((a, b) => a + Number(b.total || 0), 0);
          const vCash = dSales
            .filter((s) => s.type === 'cash')
            .reduce((a, b) => a + Number(b.total || 0), 0);
          const pTot = dPays.reduce((a, b) => a + Number(b.amount || 0), 0);
          const pCash = dPays
            .filter((p) => p.method === 'cash')
            .reduce((a, b) => a + Number(b.amount || 0), 0);
          const eTot = dExps.reduce((a, b) => a + Number(b.amount || 0), 0);
          const rTot = dReturns.reduce((a, b) => a + Number(b.total || 0), 0);
          const dNetCash = vCash + pCash - eTot - rTot;

          const visitedCount = Object.values(state.data.clients || {}).filter(
            (c) => c.lastVisitDate === today && c.lastVisitBy === drv.uid
          ).length;

          return `
            <tr>
              <td><strong>${drv.name}</strong></td>
              <td>${visitedCount} tiendas</td>
              <td>${formatCOP(vTot)}</td>
              <td>${formatCOP(pTot)}</td>
              <td class="text-danger">${formatCOP(eTot + rTot)}</td>
              <td><strong class="text-success">${formatCOP(dNetCash)}</strong></td>
            </tr>
          `;
        })
        .join('');
    }
  }

  // Preventas pendientes
  const pendingOrders = Object.values(state.data.preorders || {})
    .filter((o) => o.status === 'pending')
    .sort((a, b) => (a.deliveryDate || '').localeCompare(b.deliveryDate || ''));

  const preList = $('hoy-preorders-list');
  if (pendingOrders.length === 0) {
    preList.innerHTML = `<p class="empty-msg">No hay pedidos anticipados pendientes.</p>`;
  } else {
    preList.innerHTML = pendingOrders
      .map((ord) => {
        const itemsTxt = (ord.items || [])
          .map((i) => `${formatQty(i.qty)}x ${i.name}`)
          .join(', ');
        return `
          <div class="stack-item">
            <div>
              <strong>${ord.clientName}</strong> <span class="badge">${ord.clientTown || 'Sin zona'}</span>
              <div class="muted">Entrega: <strong>${ord.deliveryDate || 'Hoy'}</strong> · ${itemsTxt}</div>
            </div>
            <div class="btn-row">
              <strong>${formatCOP(ord.total)}</strong>
              <button type="button" class="btn btn-xs btn-primary" data-load-preorder="${ord.id}">🛒 Cargar al POS</button>
              <button type="button" class="btn btn-xs btn-ghost" data-cancel-preorder="${ord.id}">✕</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // Movimientos del día
  const movList = $('hoy-movements-list');
  const combined = [
    ...visibleSales.map((s) => ({
      ts: s.timestamp || 0,
      title:
        s.type === 'return'
          ? `↩️ Devolución — ${s.clientName}`
          : `🧾 Venta (${labelSaleType(s.type)}) — ${s.clientName}`,
      sub: `${s.driverName || 'Empresa'} · ${(s.items || []).length} ítems`,
      amount: s.type === 'return' ? `-${formatCOP(s.total)}` : formatCOP(s.total),
      cls: s.type === 'return' ? 'text-danger' : 'text-success',
      receiptSaleId: s.id
    })),
    ...visiblePayments.map((p) => ({
      ts: p.timestamp || 0,
      title: `💵 Abono Cartera — ${p.clientName}`,
      sub: `${p.driverName || 'Empresa'} · ${p.method === 'cash' ? 'Efectivo' : 'Transferencia'}`,
      amount: `+${formatCOP(p.amount)}`,
      cls: 'text-success',
      receiptPayId: p.id
    })),
    ...visibleExpenses.map((e) => ({
      ts: e.timestamp || 0,
      title: `💸 Gasto (${e.category})`,
      sub: `${e.driverName || 'Empresa'} · ${e.description}`,
      amount: `-${formatCOP(e.amount)}`,
      cls: 'text-danger'
    }))
  ].sort((a, b) => b.ts - a.ts);

  if (combined.length === 0) {
    movList.innerHTML = `<p class="empty-msg">Aún no se registran movimientos hoy.</p>`;
  } else {
    movList.innerHTML = combined
      .map(
        (m) => `
        <div class="stack-item">
          <div>
            <strong>${m.title}</strong>
            <div class="muted">${m.sub}</div>
          </div>
          <div class="btn-row">
            <strong class="${m.cls}">${m.amount}</strong>
            ${
              m.receiptSaleId
                ? `<button type="button" class="btn btn-xs btn-outline" data-reprint-sale="${m.receiptSaleId}">🧾 Tirilla</button>`
                : ''
            }
            ${
              m.receiptPayId
                ? `<button type="button" class="btn btn-xs btn-outline" data-reprint-pay="${m.receiptPayId}">🧾 Tirilla</button>`
                : ''
            }
          </div>
        </div>
      `
      )
      .join('');
  }
}

function labelSaleType(t) {
  return (
    {
      cash: 'Contado',
      transfer: 'Transferencia',
      credit: 'Fiado',
      return: 'Devolución'
    }[t] || t
  );
}

// ==================== 2. VISTA VENDER (POS) ====================
function getAvailableStockForProduct(prodId) {
  const prod = state.data.products?.[prodId];
  if (!prod) return 0;
  if (isOwner()) {
    return Number(prod.stock) || 0;
  }
  return Number(state.data.driverStock?.[state.user.uid]?.[prodId]) || 0;
}

function renderPosView() {
  $('pos-stock-source-label').textContent = isOwner()
    ? 'Descuenta de: Bodega Central'
    : `Descuenta de: Camión de ${state.profile.name}`;

  const townFilter = $('pos-town-filter').value || 'ALL';
  const search = ($('pos-client-search').value || '').toLowerCase().trim();
  const today = todayISO();

  const clients = Object.values(state.data.clients || {})
    .filter((c) => {
      if (townFilter !== 'ALL' && (c.town || '') !== townFilter) return false;
      if (
        search &&
        !`${c.businessName} ${c.name} ${c.town}`.toLowerCase().includes(search)
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => (a.businessName || '').localeCompare(b.businessName || '', 'es'));

  const select = $('pos-client-select');
  const prevSelected = select.value;
  select.innerHTML =
    `<option value="">-- Selecciona un cliente --</option>` +
    clients
      .map((c) => {
        const visitIcon =
          c.lastVisitDate === today
            ? c.lastVisitStatus === 'visited'
              ? '✅'
              : '⏭️'
            : '⏳';
        const debtTxt = Number(c.debt) > 0 ? ` | Debe: ${formatCOP(c.debt)}` : '';
        return `<option value="${c.id}">${visitIcon} ${c.businessName} (${c.town || 'Sin zona'})${debtTxt}</option>`;
      })
      .join('');

  if (clients.some((c) => c.id === prevSelected)) {
    select.value = prevSelected;
  }
  updatePosClientBar();

  // Render catálogo productos
  const prodSearch = ($('pos-prod-search').value || '').toLowerCase().trim();
  const prods = Object.values(state.data.products || {})
    .filter((p) => !prodSearch || p.name.toLowerCase().includes(prodSearch))
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));

  const grid = $('pos-products-grid');
  if (prods.length === 0) {
    grid.innerHTML = `<p class="empty-msg">No hay productos creados en Bodega.</p>`;
  } else {
    grid.innerHTML = prods
      .map((p) => {
        const avail = getAvailableStockForProduct(p.id);
        return `
          <button type="button" class="prod-tile ${avail <= 0 ? 'out-of-stock' : ''}" data-add-prod="${p.id}">
            <div>
              <div class="prod-tile-title">${p.name}</div>
              <span class="badge">${p.unitType || 'unidad'}</span>
            </div>
            <div>
              <div class="prod-tile-price">${formatCOP(p.price)}</div>
              <div class="prod-tile-stock">Disp: <strong>${formatQty(avail)}</strong></div>
            </div>
          </button>
        `;
      })
      .join('');
  }

  renderCart();
}

function updatePosClientBar() {
  const clientId = $('pos-client-select').value;
  const client = state.data.clients?.[clientId];
  const bar = $('pos-client-status-bar');
  const warn = $('pos-credit-warning');

  if (!client) {
    bar.classList.add('hidden');
    warn.classList.add('hidden');
    return;
  }

  bar.classList.remove('hidden');
  const debt = Number(client.debt) || 0;
  const limit = Number(client.creditLimit) || CONFIG_DEFAULTS.defaultCreditLimit;
  const today = todayISO();

  $('pos-client-debt-badge').textContent = `Deuda: ${formatCOP(debt)}`;
  $('pos-client-debt-badge').className = `badge ${debt > 0 ? 'badge-warning' : 'badge-success'}`;
  $('pos-client-limit-badge').textContent = `Cupo: ${formatCOP(limit)}`;

  const visitBadge = $('pos-client-visit-badge');
  if (client.lastVisitDate === today) {
    if (client.lastVisitStatus === 'visited') {
      visitBadge.textContent = '✅ Atendido hoy';
      visitBadge.className = 'badge badge-success';
    } else {
      visitBadge.textContent = '⏭️ No compró hoy';
      visitBadge.className = 'badge badge-warning';
    }
  } else {
    visitBadge.textContent = '⏳ Pendiente visita';
    visitBadge.className = 'badge';
  }

  // Semáforo de mora / cupo excedido
  const moraDays = Number(client.moraDays) || CONFIG_DEFAULTS.defaultMoraDays;
  const daysSincePay = client.lastPaymentDate ? daysBetween(client.lastPaymentDate, today) : 0;
  const cartTotal = state.cart.reduce((a, b) => a + b.qty * b.price, 0);
  const opType = $('pos-op-type').value;
  const projectedDebt = opType === 'credit' ? debt + cartTotal : debt;

  const alerts = [];
  if (limit > 0 && projectedDebt > limit) {
    alerts.push(
      `🚨 Cupo excedido: el saldo llegaría a ${formatCOP(projectedDebt)} (límite ${formatCOP(limit)}).`
    );
  }
  if (debt > 0 && client.lastPaymentDate && daysSincePay > moraDays) {
    alerts.push(`⏰ Cliente en mora: lleva ${daysSincePay} días sin abonar (plazo ${moraDays} días).`);
  }

  if (alerts.length > 0) {
    warn.textContent = alerts.join(' ');
    warn.classList.remove('hidden');
  } else {
    warn.classList.add('hidden');
  }
}

$('pos-town-filter').addEventListener('change', renderPosView);
$('pos-client-search').addEventListener('input', renderPosView);
$('pos-prod-search').addEventListener('input', renderPosView);
$('pos-client-select').addEventListener('change', updatePosClientBar);

$('pos-op-type').addEventListener('change', () => {
  const op = $('pos-op-type').value;
  $('pos-cash-box').classList.toggle('hidden', op !== 'cash');
  $('pos-preorder-date-box').classList.toggle('hidden', op !== 'preorder');
  updatePosClientBar();
  recalcCartChange();
});

$('pos-received').addEventListener('input', recalcCartChange);

function addToCart(prodId) {
  const prod = state.data.products?.[prodId];
  if (!prod) return;
  const existing = state.cart.find((i) => i.prodId === prodId);
  if (existing) {
    existing.qty = Number((existing.qty + 1).toFixed(3));
  } else {
    state.cart.push({
      prodId: prod.id,
      name: prod.name,
      unitType: prod.unitType || 'unidad',
      price: Number(prod.price) || 0,
      cost: Number(prod.cost) || 0,
      qty: 1
    });
  }
  renderCart();
  updatePosClientBar();
}

function renderCart() {
  const list = $('cart-items-list');
  $('cart-items-count').textContent = `${state.cart.length} ítems`;

  if (state.cart.length === 0) {
    list.innerHTML = `<p class="empty-msg">Toca un producto para agregarlo (soporta enteros y fracciones como 0.5 kg).</p>`;
    $('cart-total-display').textContent = '$0';
    recalcCartChange();
    return;
  }

  let total = 0;
  list.innerHTML = state.cart
    .map((item, idx) => {
      const sub = item.qty * item.price;
      total += sub;
      return `
        <div class="cart-item">
          <div>
            <strong>${item.name}</strong>
            <div class="muted">${formatCOP(item.price)} x ${item.unitType} = <strong>${formatCOP(sub)}</strong></div>
          </div>
          <div class="cart-item-controls">
            <input type="number" class="cart-qty-input" data-cart-qty="${idx}" value="${item.qty}" min="0.01" step="0.01" />
            <button type="button" class="btn btn-xs btn-danger" data-cart-del="${idx}">✕</button>
          </div>
        </div>
      `;
    })
    .join('');

  $('cart-total-display').textContent = formatCOP(total);
  recalcCartChange();
}

function recalcCartChange() {
  const total = state.cart.reduce((a, b) => a + b.qty * b.price, 0);
  const received = Number($('pos-received').value) || 0;
  const diff = received - total;
  const box = $('pos-change-display');
  if (received === 0) {
    box.textContent = '$0';
  } else if (diff < 0) {
    box.textContent = `Faltan ${formatCOP(Math.abs(diff))}`;
  } else {
    box.textContent = formatCOP(diff);
  }
}

$('btn-pos-clear').addEventListener('click', () => {
  state.cart = [];
  $('pos-received').value = '';
  $('pos-note').value = '';
  renderCart();
  updatePosClientBar();
});

// Marcar cliente visitado sin compra
$('btn-pos-mark-novisit').addEventListener('click', async () => {
  const clientId = $('pos-client-select').value;
  if (!clientId) return alert('Selecciona primero un cliente.');
  await markClientNoVisit(clientId);
});

async function markClientNoVisit(clientId) {
  const client = state.data.clients?.[clientId];
  if (!client) return;
  const updates = {
    [`companies/${state.companyId}/clients/${clientId}/lastVisitDate`]: todayISO(),
    [`companies/${state.companyId}/clients/${clientId}/lastVisitStatus`]: 'novisit',
    [`companies/${state.companyId}/clients/${clientId}/lastVisitBy`]: state.user.uid
  };
  await commitUpdates(updates);
  alert(`⏭️ ${client.businessName} marcado como visitado (No compró / Cerrado).`);
}

// Confirmar Venta / Devolución / Preventa
$('btn-confirm-sale').addEventListener('click', async () => {
  const clientId = $('pos-client-select').value;
  const client = state.data.clients?.[clientId];
  if (!client) {
    alert('Por favor selecciona un cliente antes de facturar.');
    return;
  }
  if (state.cart.length === 0) {
    alert('El carrito está vacío.');
    return;
  }

  const opType = $('pos-op-type').value;
  const note = $('pos-note').value.trim();
  const today = todayISO();

  // Validar cantidades > 0 (incluye fracciones < 1 como 0.5 kg)
  for (const item of state.cart) {
    if (Number(item.qty) <= 0 || isNaN(Number(item.qty))) {
      alert(`Cantidad inválida en ${item.name}. Debe ser mayor a 0.`);
      return;
    }
  }

  const items = state.cart.map((i) => ({
    prodId: i.prodId,
    name: i.name,
    unitType: i.unitType,
    qty: Number(i.qty),
    price: Number(i.price),
    cost: Number(i.cost),
    subtotal: Math.round(Number(i.qty) * Number(i.price))
  }));

  const total = items.reduce((a, b) => a + b.subtotal, 0);
  const totalCost = items.reduce((a, b) => a + Math.round(b.qty * b.cost), 0);

  // Si es Pedido Anticipado (Preventa)
  if (opType === 'preorder') {
    const orderId = genId('ord');
    const deliveryDate = $('pos-delivery-date').value || today;
    const preorderObj = {
      id: orderId,
      date: today,
      deliveryDate,
      timestamp: Date.now(),
      clientId: client.id,
      clientName: client.businessName,
      clientTown: client.town || '',
      driverUid: state.user.uid,
      driverName: state.profile.name,
      status: 'pending',
      items,
      total,
      note
    };
    await commitUpdates({
      [`companies/${state.companyId}/preorders/${orderId}`]: preorderObj
    });
    state.cart = [];
    $('pos-note').value = '';
    renderCart();
    alert(`📋 Pedido anticipado guardado para ${client.businessName} (Entrega: ${deliveryDate}).`);
    return;
  }

  // Validar efectivo recibido en venta de contado
  let received = total;
  let change = 0;
  if (opType === 'cash') {
    received = Number($('pos-received').value) || 0;
    if (received < total) {
      alert(
        `El efectivo recibido (${formatCOP(received)}) es menor al total de la factura (${formatCOP(total)}).`
      );
      return;
    }
    change = received - total;
  }

  // Validar stock disponible en ventas normales
  if (opType !== 'return') {
    for (const item of items) {
      const avail = getAvailableStockForProduct(item.prodId);
      if (item.qty > avail + 0.0001) {
        alert(
          `Stock insuficiente de "${item.name}". Disponible: ${formatQty(avail)}, solicitado: ${formatQty(item.qty)}.`
        );
        return;
      }
    }
  }

  const saleId = genId('sal');
  const consecutive = Math.max(1000, ...Object.values(state.data.sales || {}).map((s) => Number(s.consecutive) || 0)) + 1;
  const saleObj = {
    id: saleId,
    consecutive,
    date: today,
    timestamp: Date.now(),
    type: opType,
    clientId: client.id,
    clientName: client.businessName,
    clientTown: client.town || '',
    driverUid: state.user.uid,
    driverName: state.profile.name,
    items,
    total,
    totalCost,
    received,
    change,
    note
  };

  const updates = {
    [`companies/${state.companyId}/sales/${saleId}`]: saleObj,
    [`companies/${state.companyId}/clients/${client.id}/lastVisitDate`]: today,
    [`companies/${state.companyId}/clients/${client.id}/lastVisitStatus`]: 'visited',
    [`companies/${state.companyId}/clients/${client.id}/lastVisitBy`]: state.user.uid
  };

  // Actualizar stock (descuenta en venta, suma en devolución)
  const factor = opType === 'return' ? 1 : -1;
  for (const item of items) {
    const currentAvail = getAvailableStockForProduct(item.prodId);
    const nextStock = Math.max(0, Number((currentAvail + factor * item.qty).toFixed(3)));
    if (isOwner()) {
      updates[`companies/${state.companyId}/products/${item.prodId}/stock`] = nextStock;
    } else {
      updates[`companies/${state.companyId}/driverStock/${state.user.uid}/${item.prodId}`] = nextStock;
    }
  }

  // Actualizar deuda si es fiado o si es devolución a cliente con saldo
  const currentDebt = Number(client.debt) || 0;
  if (opType === 'credit') {
    updates[`companies/${state.companyId}/clients/${client.id}/debt`] = currentDebt + total;
  } else if (opType === 'return' && currentDebt > 0) {
    updates[`companies/${state.companyId}/clients/${client.id}/debt`] = Math.max(0, currentDebt - total);
  }

  await commitUpdates(updates);

  state.cart = [];
  $('pos-received').value = '';
  $('pos-note').value = '';
  renderCart();
  updatePosClientBar();

  openSaleReceipt(saleObj, client);
  document.dispatchEvent(new Event('rlp:sale'));
});

// ==================== 3. VISTA BODEGA ====================
function renderBodegaView() {
  const products = Object.values(state.data.products || {}).sort((a, b) =>
    a.name.localeCompare(b.name, 'es')
  );
  const search = ($('bodega-search').value || '').toLowerCase().trim();

  // Alertas de stock mínimo
  const lowProducts = products.filter(
    (p) => Number(p.stock || 0) <= Number(p.minStock ?? 10)
  );
  const banner = $('bodega-low-stock-banner');
  if (lowProducts.length > 0) {
    banner.textContent = `⚠️ Alerta de Stock Mínimo: ${lowProducts.length} producto(s) por debajo del mínimo (${lowProducts
      .map((p) => p.name)
      .join(', ')}).`;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }

  // Consolidado preventas pendientes
  const pendingOrders = Object.values(state.data.preorders || {}).filter(
    (o) => o.status === 'pending'
  );
  const preorderTotals = {};
  pendingOrders.forEach((o) => {
    (o.items || []).forEach((it) => {
      preorderTotals[it.prodId] = (preorderTotals[it.prodId] || 0) + Number(it.qty || 0);
    });
  });

  const preBody = $('tbody-bodega-preorders');
  const preEntries = Object.entries(preorderTotals);
  if (preEntries.length === 0) {
    preBody.innerHTML = `<tr><td colspan="4" class="muted">No hay mercancía comprometida en preventas.</td></tr>`;
  } else {
    preBody.innerHTML = preEntries
      .map(([prodId, reqQty]) => {
        const prod = state.data.products?.[prodId];
        const name = prod ? prod.name : prodId;
        const inBodega = Number(prod?.stock || 0);
        const diff = inBodega - reqQty;
        return `
          <tr>
            <td><strong>${name}</strong></td>
            <td>${formatQty(inBodega)}</td>
            <td><strong>${formatQty(reqQty)}</strong></td>
            <td>
              ${
                diff >= 0
                  ? `<span class="badge badge-success">✅ Cubierto (Sobran ${formatQty(diff)})</span>`
                  : `<span class="badge badge-danger">🚨 Faltan ${formatQty(Math.abs(diff))}</span>`
              }
            </td>
          </tr>
        `;
      })
      .join('');
  }

  // Tabla productos
  const filtered = products.filter((p) => {
    if (state.lowStockOnly && Number(p.stock || 0) > Number(p.minStock ?? 10)) return false;
    if (search && !p.name.toLowerCase().includes(search)) return false;
    return true;
  });

  const tbody = $('tbody-bodega-products');
  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="muted">No hay productos para mostrar.</td></tr>`;
  } else {
    tbody.innerHTML = filtered
      .map((p) => {
        const isLow = Number(p.stock || 0) <= Number(p.minStock ?? 10);
        return `
          <tr class="${isLow ? 'row-low-stock' : ''}">
            <td><strong>${p.name}</strong><div class="muted">${p.category || ''}</div></td>
            <td>${p.unitType || 'unidad'}</td>
            <td>${formatCOP(p.cost)}</td>
            <td><strong>${formatCOP(p.price)}</strong></td>
            <td>
              <strong class="${isLow ? 'text-danger' : ''}">${formatQty(p.stock)}</strong>
              ${isLow ? '<span class="badge badge-danger">Bajo</span>' : ''}
            </td>
            <td>${formatQty(p.minStock ?? 10)}</td>
            <td>
              <button type="button" class="btn btn-xs btn-outline" data-edit-prod="${p.id}">✏️ Editar / Surtir</button>
            </td>
          </tr>
        `;
      })
      .join('');
  }
}

$('bodega-search').addEventListener('input', renderBodegaView);
$('btn-filter-low-stock').addEventListener('click', () => {
  state.lowStockOnly = !state.lowStockOnly;
  $('btn-filter-low-stock').textContent = state.lowStockOnly
    ? '📦 Ver Todos'
    : '⚠️ Ver Bajo Stock';
  renderBodegaView();
});

$('btn-new-product').addEventListener('click', () => {
  $('modal-product-title').textContent = '🧀 Nuevo Producto';
  $('prod-id').value = '';
  $('form-product').reset();
  $('prod-min').value = 10;
  openModal('modal-product');
});

$('form-product').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('prod-id').value || genId('prod');
  const prodObj = {
    id,
    name: $('prod-name').value.trim(),
    category: $('prod-category').value.trim() || 'Lácteos',
    unitType: $('prod-unit').value,
    cost: Number($('prod-cost').value) || 0,
    price: Number($('prod-price').value) || 0,
    stock: Number($('prod-stock').value) || 0,
    minStock: Number($('prod-min').value) || 0,
    updatedAt: Date.now()
  };
  await commitUpdates({
    [`companies/${state.companyId}/products/${id}`]: prodObj
  });
  closeModals();
});

// ==================== 4. VISTA RUTAS Y DESPACHOS ====================
function renderRutasView() {
  const drivers = Object.values(state.data.drivers || {});
  const cardsContainer = $('rutas-drivers-cards');

  if (drivers.length === 0) {
    cardsContainer.innerHTML = `<div class="card"><p class="empty-msg">No hay conductores vinculados aún.</p></div>`;
  } else {
    cardsContainer.innerHTML = drivers
      .map((drv) => {
        const stockMap = state.data.driverStock?.[drv.uid] || {};
        const items = Object.entries(stockMap)
          .filter(([, q]) => Number(q) > 0)
          .map(([pid, q]) => {
            const p = state.data.products?.[pid];
            return `<li><strong>${formatQty(q)}</strong> ${p ? p.name : pid}</li>`;
          });
        return `
          <div class="card">
            <div class="card-header">
              <h3>🚚 ${drv.name}</h3>
              <span class="badge">${drv.phone || drv.email}</span>
            </div>
            ${
              items.length > 0
                ? `<ul style="padding-left:1.1rem;font-size:0.88rem">${items.join('')}</ul>`
                : `<p class="muted">Camión vacío / sin carga asignada.</p>`
            }
          </div>
        `;
      })
      .join('');
  }

  const dispatches = Object.values(state.data.dispatches || {}).sort(
    (a, b) => (b.timestamp || 0) - (a.timestamp || 0)
  );
  const tbody = $('tbody-dispatches');
  if (dispatches.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">Sin movimientos de carga registrados.</td></tr>`;
  } else {
    tbody.innerHTML = dispatches
      .slice(0, 30)
      .map((d) => {
        const detail = (d.items || []).map((i) => `${formatQty(i.qty)}x ${i.name}`).join(', ');
        return `
          <tr>
            <td>${d.date}</td>
            <td><strong>${d.driverName}</strong></td>
            <td>${
              d.type === 'load'
                ? '<span class="badge badge-success">📤 Carga a Camión</span>'
                : '<span class="badge badge-warning">📥 Retorno Bodega</span>'
            }</td>
            <td>${detail}</td>
            <td>${d.note || '—'}</td>
          </tr>
        `;
      })
      .join('');
  }
}

$('btn-open-dispatch').addEventListener('click', () => {
  const drivers = Object.values(state.data.drivers || {});
  if (drivers.length === 0) {
    alert('Primero debe registrarse al menos un Conductor de Ruta con tu correo de dueño.');
    return;
  }
  $('disp-driver').innerHTML = drivers
    .map((d) => `<option value="${d.uid}">${d.name}</option>`)
    .join('');
  renderDispatchTable();
  openModal('modal-dispatch');
});

$('disp-driver').addEventListener('change', renderDispatchTable);

function renderDispatchTable(prefillMap = {}) {
  const driverUid = $('disp-driver').value;
  const products = Object.values(state.data.products || {}).sort((a, b) =>
    a.name.localeCompare(b.name, 'es')
  );

  // Calcular preventas pendientes de ese conductor
  const driverPreorders = Object.values(state.data.preorders || {}).filter(
    (o) => o.status === 'pending' && o.driverUid === driverUid
  );
  const preMap = {};
  driverPreorders.forEach((o) => {
    (o.items || []).forEach((it) => {
      preMap[it.prodId] = (preMap[it.prodId] || 0) + Number(it.qty || 0);
    });
  });

  $('tbody-dispatch-items').innerHTML = products
    .map((p) => {
      const bodegaQty = Number(p.stock || 0);
      const truckQty = Number(state.data.driverStock?.[driverUid]?.[p.id] || 0);
      const preQty = preMap[p.id] || 0;
      const val = prefillMap[p.id] || 0;
      return `
        <tr>
          <td><strong>${p.name}</strong></td>
          <td>${formatQty(bodegaQty)}</td>
          <td>${formatQty(truckQty)}</td>
          <td>${preQty > 0 ? `<span class="badge badge-warning">${formatQty(preQty)}</span>` : '0'}</td>
          <td>
            <input type="number" class="cart-qty-input" data-disp-prod="${p.id}" min="0" step="0.01" value="${val}" />
          </td>
        </tr>
      `;
    })
    .join('');
}

$('btn-autofill-preorders').addEventListener('click', () => {
  const driverUid = $('disp-driver').value;
  const pending = Object.values(state.data.preorders || {}).filter(
    (o) => o.status === 'pending' && o.driverUid === driverUid
  );
  if (pending.length === 0) {
    alert('Este conductor no tiene pedidos anticipados pendientes.');
    return;
  }
  const map = {};
  pending.forEach((o) => {
    (o.items || []).forEach((it) => {
      const inTruck = Number(state.data.driverStock?.[driverUid]?.[it.prodId] || 0);
      map[it.prodId] = (map[it.prodId] || 0) + Number(it.qty || 0);
      map[it.prodId] = Math.max(0, map[it.prodId] - inTruck);
    });
  });
  renderDispatchTable(map);
});

$('form-dispatch').addEventListener('submit', async (e) => {
  e.preventDefault();
  const driverUid = $('disp-driver').value;
  const driver = state.data.drivers?.[driverUid];
  const type = $('disp-type').value;
  const note = $('disp-note').value.trim();

  const inputs = document.querySelectorAll('[data-disp-prod]');
  const items = [];
  const updates = {};

  for (const inp of inputs) {
    const qty = Number(inp.value) || 0;
    if (qty <= 0) continue;
    const prodId = inp.dataset.dispProd;
    const prod = state.data.products?.[prodId];
    const bodegaStock = Number(prod?.stock || 0);
    const truckStock = Number(state.data.driverStock?.[driverUid]?.[prodId] || 0);

    if (type === 'load' && qty > bodegaStock + 0.0001) {
      alert(`No alcanza el stock en Bodega de ${prod.name} (Disp: ${formatQty(bodegaStock)}).`);
      return;
    }
    if (type === 'return_to_warehouse' && qty > truckStock + 0.0001) {
      alert(`El camión no tiene esa cantidad de ${prod.name} (En camión: ${formatQty(truckStock)}).`);
      return;
    }

    items.push({
      prodId,
      name: prod.name,
      unitType: prod.unitType || 'unidad',
      qty
    });

    if (type === 'load') {
      updates[`companies/${state.companyId}/products/${prodId}/stock`] = Number(
        (bodegaStock - qty).toFixed(3)
      );
      updates[`companies/${state.companyId}/driverStock/${driverUid}/${prodId}`] = Number(
        (truckStock + qty).toFixed(3)
      );
    } else {
      updates[`companies/${state.companyId}/products/${prodId}/stock`] = Number(
        (bodegaStock + qty).toFixed(3)
      );
      updates[`companies/${state.companyId}/driverStock/${driverUid}/${prodId}`] = Number(
        (truckStock - qty).toFixed(3)
      );
    }
  }

  if (items.length === 0) {
    alert('Ingresa al menos una cantidad mayor a 0.');
    return;
  }

  const dispId = genId('disp');
  updates[`companies/${state.companyId}/dispatches/${dispId}`] = {
    id: dispId,
    date: todayISO(),
    timestamp: Date.now(),
    driverUid,
    driverName: driver?.name || 'Conductor',
    type,
    items,
    note
  };

  await commitUpdates(updates);
  closeModals();
  alert('✅ Movimiento de carga registrado correctamente.');
});

// ==================== 5. VISTA CLIENTES, VISITAS Y CARTERA ====================
function renderClientesView() {
  const town = $('clients-town-filter').value || 'ALL';
  const status = $('clients-status-filter').value || 'ALL';
  const search = ($('clients-search').value || '').toLowerCase().trim();
  const today = todayISO();

  const allClients = Object.values(state.data.clients || {});
  const byTown = allClients.filter((c) => town === 'ALL' || (c.town || '') === town);

  const visitedCount = byTown.filter(
    (c) => c.lastVisitDate === today && c.lastVisitStatus === 'visited'
  ).length;
  const noVisitCount = byTown.filter(
    (c) => c.lastVisitDate === today && c.lastVisitStatus === 'novisit'
  ).length;
  const pendingCount = byTown.length - visitedCount - noVisitCount;

  $('clients-visit-summary').innerHTML = `
    <span class="badge badge-success">✅ Atendidos hoy: ${visitedCount}</span>
    <span class="badge badge-warning">⏭️ No compró hoy: ${noVisitCount}</span>
    <span class="badge">⏳ Pendientes: ${pendingCount}</span>
    <span class="badge">Total zona: ${byTown.length}</span>
  `;

  const filtered = byTown
    .filter((c) => {
      const debt = Number(c.debt || 0);
      const limit = Number(c.creditLimit || CONFIG_DEFAULTS.defaultCreditLimit);
      const moraDays = Number(c.moraDays || CONFIG_DEFAULTS.defaultMoraDays);
      const isOverdue =
        (limit > 0 && debt > limit) ||
        (debt > 0 && c.lastPaymentDate && daysBetween(c.lastPaymentDate, today) > moraDays);

      if (status === 'PENDING' && c.lastVisitDate === today) return false;
      if (status === 'VISITED' && !(c.lastVisitDate === today && c.lastVisitStatus === 'visited'))
        return false;
      if (status === 'NOVISIT' && !(c.lastVisitDate === today && c.lastVisitStatus === 'novisit'))
        return false;
      if (status === 'DEBT' && debt <= 0) return false;
      if (status === 'OVERDUE' && !isOverdue) return false;

      if (
        search &&
        !`${c.businessName} ${c.name} ${c.town} ${c.address}`.toLowerCase().includes(search)
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => (a.businessName || '').localeCompare(b.businessName || '', 'es'));

  const container = $('clients-list-container');
  if (filtered.length === 0) {
    container.innerHTML = `<div class="card"><p class="empty-msg">No hay clientes con ese filtro.</p></div>`;
    return;
  }

  container.innerHTML = filtered
    .map((c) => {
      const debt = Number(c.debt || 0);
      const limit = Number(c.creditLimit || CONFIG_DEFAULTS.defaultCreditLimit);
      const moraDays = Number(c.moraDays || CONFIG_DEFAULTS.defaultMoraDays);
      const isOverdue =
        (limit > 0 && debt > limit) ||
        (debt > 0 && c.lastPaymentDate && daysBetween(c.lastPaymentDate, today) > moraDays);

      const visitBadge =
        c.lastVisitDate === today
          ? c.lastVisitStatus === 'visited'
            ? `<span class="badge badge-success">✅ Atendido hoy</span>`
            : `<span class="badge badge-warning">⏭️ No compró hoy</span>`
          : `<span class="badge">⏳ Pendiente</span>`;

      return `
        <div class="client-card ${isOverdue ? 'overdue' : ''}">
          <div>
            <div style="display:flex;justify-content:space-between;gap:0.5rem;align-items:start">
              <strong>🏪 ${c.businessName}</strong>
              ${visitBadge}
            </div>
            <div class="muted">${c.name} · 📍 ${c.town || 'Sin pueblo'} ${c.address ? `(${c.address})` : ''}</div>
            <div style="margin-top:0.45rem;display:flex;flex-wrap:wrap;gap:0.4rem">
              <span class="badge ${debt > 0 ? 'badge-danger' : 'badge-success'}">Saldo: ${formatCOP(debt)}</span>
              <span class="badge">Cupo: ${formatCOP(limit)}</span>
              ${isOverdue ? `<span class="badge badge-danger">🚨 Mora / Cupo</span>` : ''}
            </div>
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-xs btn-primary" data-sell-client="${c.id}">🧾 Vender</button>
            <button type="button" class="btn btn-xs btn-success" data-pay-client="${c.id}">💵 Abonar</button>
            <button type="button" class="btn btn-xs btn-outline" data-statement-client="${c.id}">📜 Extracto</button>
            <button type="button" class="btn btn-xs btn-ghost" data-novisit-client="${c.id}" title="Marcar visitado sin compra">⏭️</button>
            <button type="button" class="btn btn-xs btn-ghost" data-edit-client="${c.id}" title="Editar">✏️</button>
          </div>
        </div>
      `;
    })
    .join('');
}

$('clients-town-filter').addEventListener('change', renderClientesView);
$('clients-status-filter').addEventListener('change', renderClientesView);
$('clients-search').addEventListener('input', renderClientesView);

$('btn-new-client').addEventListener('click', () => {
  $('modal-client-title').textContent = '🏪 Nuevo Cliente';
  $('cli-id').value = '';
  $('form-client').reset();
  $('cli-limit').value = CONFIG_DEFAULTS.defaultCreditLimit;
  $('cli-mora').value = CONFIG_DEFAULTS.defaultMoraDays;
  openModal('modal-client');
});

$('form-client').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('cli-id').value || genId('cli');
  const existing = state.data.clients?.[id] || {};
  const clientObj = {
    ...existing,
    id,
    businessName: $('cli-business').value.trim(),
    name: $('cli-name').value.trim(),
    town: $('cli-town').value.trim(),
    phone: $('cli-phone').value.trim(),
    address: $('cli-address').value.trim(),
    creditLimit: Number($('cli-limit').value) || 0,
    moraDays: Number($('cli-mora').value) || CONFIG_DEFAULTS.defaultMoraDays,
    debt: Number(existing.debt) || 0,
    createdAt: existing.createdAt || Date.now()
  };

  await commitUpdates({
    [`companies/${state.companyId}/clients/${id}`]: clientObj
  });
  closeModals();
});

// ==================== ESTADO DE CUENTA (EXTRACTO) POR CLIENTE ====================
function openClientStatement(clientId) {
  const client = state.data.clients?.[clientId];
  if (!client) return;
  state.currentStatementClientId = clientId;

  $('statement-title').textContent = `📜 Estado de Cuenta — ${client.businessName}`;

  const creditSales = Object.values(state.data.sales || {}).filter(
    (s) => s.clientId === clientId && (s.type === 'credit' || s.type === 'return')
  );
  const payments = Object.values(state.data.payments || {}).filter(
    (p) => p.clientId === clientId
  );

  const ledger = [
    ...creditSales.map((s) => ({
      ts: s.timestamp || 0,
      date: s.date,
      concept:
        s.type === 'return'
          ? `↩️ Devolución #${s.consecutive || ''}`
          : `📝 Factura Fiada #${s.consecutive || ''} (${(s.items || [])
              .map((i) => `${formatQty(i.qty)}x ${i.name}`)
              .join(', ')})`,
      charge: s.type === 'credit' ? Number(s.total || 0) : 0,
      credit: s.type === 'return' ? Number(s.total || 0) : 0
    })),
    ...payments.map((p) => ({
      ts: p.timestamp || 0,
      date: p.date,
      concept: `💵 Abono #${p.consecutive || ''} (${p.method === 'cash' ? 'Efectivo' : 'Transferencia'})`,
      charge: 0,
      credit: Number(p.amount || 0)
    }))
  ].sort((a, b) => a.ts - b.ts);

  let runningBalance = 0;
  let totalCharged = 0;
  let totalPaid = 0;

  const rowsHtml = ledger
    .map((entry) => {
      totalCharged += entry.charge;
      totalPaid += entry.credit;
      runningBalance = Math.max(0, runningBalance + entry.charge - entry.credit);
      return `
        <tr>
          <td>${entry.date}</td>
          <td style="white-space:normal;min-width:190px">${entry.concept}</td>
          <td class="text-danger">${entry.charge > 0 ? formatCOP(entry.charge) : '—'}</td>
          <td class="text-success">${entry.credit > 0 ? formatCOP(entry.credit) : '—'}</td>
          <td><strong>${formatCOP(runningBalance)}</strong></td>
        </tr>
      `;
    })
    .join('');

  $('statement-summary').innerHTML = `
    <div><span class="muted">Total Fiado Hist.:</span><br><strong>${formatCOP(totalCharged)}</strong></div>
    <div><span class="muted">Total Abonado:</span><br><strong class="text-success">${formatCOP(totalPaid)}</strong></div>
    <div><span class="muted">Saldo Actual:</span><br><strong class="text-danger">${formatCOP(client.debt || 0)}</strong></div>
    <div><span class="muted">Cupo Autorizado:</span><br><strong>${formatCOP(client.creditLimit || 0)}</strong></div>
  `;

  $('tbody-statement').innerHTML =
    rowsHtml || `<tr><td colspan="5" class="muted">Este cliente no tiene movimientos de crédito registrados.</td></tr>`;

  openModal('modal-statement');
}

$('btn-statement-wa').addEventListener('click', () => {
  const client = state.data.clients?.[state.currentStatementClientId];
  if (!client) return;
  const companyName = state.data.info?.name || CONFIG_DEFAULTS.appName;

  const creditSales = Object.values(state.data.sales || {})
    .filter((s) => s.clientId === client.id && s.type === 'credit')
    .slice(-5);
  const payments = Object.values(state.data.payments || {})
    .filter((p) => p.clientId === client.id)
    .slice(-5);

  let msg = `*ESTADO DE CUENTA - ${companyName}*\n`;
  msg += `Cliente: *${client.businessName}* (${client.name})\n`;
  msg += `Fecha: ${todayISO()}\n`;
  msg += `-----------------------------\n`;
  if (creditSales.length > 0) {
    msg += `*Últimas facturas a crédito:*\n`;
    creditSales.forEach((s) => {
      msg += `• ${s.date} (#${s.consecutive || ''}): ${formatCOP(s.total)}\n`;
    });
  }
  if (payments.length > 0) {
    msg += `*Últimos abonos:*\n`;
    payments.forEach((p) => {
      msg += `• ${p.date}: -${formatCOP(p.amount)}\n`;
    });
  }
  msg += `-----------------------------\n`;
  msg += `*SALDO PENDIENTE: ${formatCOP(client.debt || 0)}*\n`;
  msg += `Gracias por su confianza.`;

  const phone = (client.phone || '').replace(/\D/g, '');
  const waPhone = phone.length === 10 ? `57${phone}` : phone;
  window.open(`https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}`, '_blank');
});

$('btn-statement-pay').addEventListener('click', () => {
  if (state.currentStatementClientId) {
    openPaymentModal(state.currentStatementClientId);
  }
});

// ==================== ABONOS Y TIRILLA TÉRMICA DE ABONO ====================
function openPaymentModal(clientId) {
  const client = state.data.clients?.[clientId];
  if (!client) return;
  $('pay-client-id').value = client.id;
  $('pay-client-info').textContent = `🏪 ${client.businessName} — Saldo actual: ${formatCOP(
    client.debt || 0
  )}`;
  $('pay-amount').value = Number(client.debt) > 0 ? Number(client.debt) : '';
  $('pay-note').value = '';
  openModal('modal-payment');
}

$('form-payment').addEventListener('submit', async (e) => {
  e.preventDefault();
  const clientId = $('pay-client-id').value;
  const client = state.data.clients?.[clientId];
  if (!client) return;

  const amount = Number($('pay-amount').value) || 0;
  if (amount <= 0) {
    alert('El valor del abono debe ser mayor a $0.');
    return;
  }

  const prevDebt = Number(client.debt) || 0;
  const newDebt = Math.max(0, prevDebt - amount);
  const payId = genId('pay');
  const consecutive = Object.keys(state.data.payments || {}).length + 501;
  const today = todayISO();

  const payObj = {
    id: payId,
    consecutive,
    date: today,
    timestamp: Date.now(),
    clientId: client.id,
    clientName: client.businessName,
    clientTown: client.town || '',
    driverUid: state.user.uid,
    driverName: state.profile.name,
    method: $('pay-method').value,
    amount,
    prevDebt,
    newDebt,
    note: $('pay-note').value.trim()
  };

  await commitUpdates({
    [`companies/${state.companyId}/payments/${payId}`]: payObj,
    [`companies/${state.companyId}/clients/${client.id}/debt`]: newDebt,
    [`companies/${state.companyId}/clients/${client.id}/lastPaymentDate`]: today
  });

  openPaymentReceipt(payObj, client);
});

// ==================== TIRILLAS TÉRMICAS (VENTAS Y ABONOS) ====================
function buildReceiptHeader() {
  const info = state.data.info || {};
  const lines = [
    (info.name || CONFIG_DEFAULTS.appName).toUpperCase(),
    info.phone ? `Tel: ${info.phone}` : '',
    '--------------------------------'
  ].filter(Boolean);
  return lines.join('\n') + '\n';
}

function openSaleReceipt(sale, client) {
  let txt = buildReceiptHeader();
  txt += `${sale.type === 'return' ? 'COMPROBANTE DEVOLUCION' : 'FACTURA DE VENTA'} #${sale.consecutive || ''}\n`;
  txt += `Fecha: ${sale.date}\n`;
  txt += `Cliente: ${sale.clientName}\n`;
  if (sale.clientTown) txt += `Zona: ${sale.clientTown}\n`;
  txt += `Ruta: ${sale.driverName}\n`;
  txt += `Pago: ${labelSaleType(sale.type).toUpperCase()}\n`;
  txt += `--------------------------------\n`;
  (sale.items || []).forEach((it) => {
    txt += `${it.name}\n`;
    txt += `  ${formatQty(it.qty)} ${it.unitType} x ${formatCOP(it.price)} = ${formatCOP(it.subtotal)}\n`;
  });
  txt += `--------------------------------\n`;
  txt += `TOTAL: ${formatCOP(sale.total)}\n`;
  if (sale.type === 'cash') {
    txt += `Recibido: ${formatCOP(sale.received)}\n`;
    txt += `Cambio:   ${formatCOP(sale.change)}\n`;
  }
  const currentDebt = Number(client?.debt || 0);
  if (currentDebt > 0) {
    txt += `Saldo Cartera: ${formatCOP(currentDebt)}\n`;
  }
  if (sale.note) txt += `Nota: ${sale.note}\n`;
  txt += `--------------------------------\n`;
  txt += `Gracias por su compra!\n`;

  state.lastReceiptText = txt;
  state.lastReceiptPhone = client?.phone || '';
  $('receipt-preview').textContent = txt;
  openModal('modal-receipt');
}

function openPaymentReceipt(pay, client) {
  let txt = buildReceiptHeader();
  txt += `RECIBO DE ABONO #${pay.consecutive || ''}\n`;
  txt += `Fecha: ${pay.date}\n`;
  txt += `Cliente: ${pay.clientName}\n`;
  if (pay.clientTown) txt += `Zona: ${pay.clientTown}\n`;
  txt += `Cobrador: ${pay.driverName}\n`;
  txt += `Metodo: ${pay.method === 'cash' ? 'EFECTIVO' : 'TRANSFERENCIA'}\n`;
  txt += `--------------------------------\n`;
  txt += `Saldo Anterior: ${formatCOP(pay.prevDebt)}\n`;
  txt += `VALOR ABONADO:  ${formatCOP(pay.amount)}\n`;
  txt += `NUEVO SALDO:    ${formatCOP(pay.newDebt)}\n`;
  if (pay.note) txt += `Nota: ${pay.note}\n`;
  txt += `--------------------------------\n`;
  txt += `Comprobante oficial de abono.\n`;

  state.lastReceiptText = txt;
  state.lastReceiptPhone = client?.phone || '';
  $('receipt-preview').textContent = txt;
  openModal('modal-receipt');
}

// Imprimir en RawBT (Bluetooth Android)
$('btn-print-rawbt').addEventListener('click', () => {
  if (!state.lastReceiptText) return;
  const escPosPayload = '\x1B\x40' + state.lastReceiptText + '\n\n\n';
  const base64 = btoa(unescape(encodeURIComponent(escPosPayload)));
  window.location.href = `rawbt:base64,${base64}`;
});

// Imprimir Tirilla en Navegador (58mm aislado)
$('btn-print-browser-receipt').addEventListener('click', () => {
  if (!state.lastReceiptText) return;
  $('print-receipt-area').textContent = state.lastReceiptText;
  document.body.className = 'print-receipt';
  window.print();
});

// Compartir Tirilla por WhatsApp
$('btn-share-receipt-wa').addEventListener('click', () => {
  if (!state.lastReceiptText) return;
  const phone = (state.lastReceiptPhone || '').replace(/\D/g, '');
  const waPhone = phone.length === 10 ? `57${phone}` : phone;
  const formatted = '```\n' + state.lastReceiptText + '\n```';
  window.open(`https://wa.me/${waPhone}?text=${encodeURIComponent(formatted)}`, '_blank');
});

window.addEventListener('afterprint', () => {
  document.body.className = '';
});

// ==================== 6. VISTA BALANCE, EXCEL (.CSV), IMPRESIÓN Y BACKUP ====================
function getFilteredBalanceData() {
  const from = $('bal-from').value || '2000-01-01';
  const to = $('bal-to').value || '2099-12-31';
  const driverSelect = $('bal-driver-filter');

  // Blindar selector de conductores para que nunca quede vacío
  const drivers = Object.values(state.data.drivers || {});
  const prevDriver = driverSelect.value || 'ALL';
  driverSelect.innerHTML =
    `<option value="ALL">Toda la empresa</option>` +
    `<option value="${state.data.info?.ownerUid || ''}">🏢 Ventas directas Dueño</option>` +
    drivers.map((d) => `<option value="${d.uid}">🚚 ${d.name}</option>`).join('');

  if (!isOwner()) {
    driverSelect.value = state.user.uid;
    driverSelect.disabled = true;
  } else {
    driverSelect.disabled = false;
    const validVals = Array.from(driverSelect.options).map((o) => o.value);
    driverSelect.value = validVals.includes(prevDriver) ? prevDriver : 'ALL';
  }

  const drvFilter = driverSelect.value;

  const sales = Object.values(state.data.sales || {}).filter((s) => {
    if (s.date < from || s.date > to) return false;
    if (drvFilter !== 'ALL' && s.driverUid !== drvFilter) return false;
    return true;
  });

  const payments = Object.values(state.data.payments || {}).filter((p) => {
    if (p.date < from || p.date > to) return false;
    if (drvFilter !== 'ALL' && p.driverUid !== drvFilter) return false;
    return true;
  });

  const expenses = Object.values(state.data.expenses || {}).filter((e) => {
    if (e.date < from || e.date > to) return false;
    if (drvFilter !== 'ALL' && e.driverUid !== drvFilter) return false;
    return true;
  });

  return { from, to, drvFilter, sales, payments, expenses };
}

function renderBalanceView() {
  const { sales, expenses } = getFilteredBalanceData();

  let totalSales = 0;
  let totalCost = 0;
  let totalReturns = 0;
  const prodStats = {};

  sales.forEach((s) => {
    if (s.type === 'return') {
      totalReturns += Number(s.total || 0);
      return;
    }
    totalSales += Number(s.total || 0);
    totalCost += Number(s.totalCost || 0);

    (s.items || []).forEach((it) => {
      if (!prodStats[it.name]) {
        prodStats[it.name] = { qty: 0, rev: 0, cost: 0 };
      }
      prodStats[it.name].qty += Number(it.qty || 0);
      prodStats[it.name].rev += Number(it.subtotal || 0);
      prodStats[it.name].cost += Math.round(Number(it.qty || 0) * Number(it.cost || 0));
    });
  });

  const expSum = expenses.reduce((a, b) => a + Number(b.amount || 0), 0);
  const grossProfit = totalSales - totalCost;
  const netProfit = grossProfit - expSum - totalReturns;
  const totalReceivable = Object.values(state.data.clients || {}).reduce(
    (a, c) => a + Number(c.debt || 0),
    0
  );

  $('bal-total-sales').textContent = formatCOP(totalSales);
  $('bal-total-cost').textContent = formatCOP(totalCost);
  $('bal-gross-profit').textContent = formatCOP(grossProfit);
  $('bal-total-expenses').textContent = formatCOP(expSum + totalReturns);
  $('bal-net-profit').textContent = formatCOP(netProfit);
  $('bal-total-receivable').textContent = formatCOP(totalReceivable);

  // Tabla productos
  const prodBody = $('tbody-bal-products');
  const prodEntries = Object.entries(prodStats).sort((a, b) => b[1].rev - a[1].rev);
  if (prodEntries.length === 0) {
    prodBody.innerHTML = `<tr><td colspan="5" class="muted">Sin ventas en el periodo seleccionado.</td></tr>`;
  } else {
    prodBody.innerHTML = prodEntries
      .map(
        ([name, st]) => `
        <tr>
          <td><strong>${name}</strong></td>
          <td>${formatQty(st.qty)}</td>
          <td>${formatCOP(st.rev)}</td>
          <td>${formatCOP(st.cost)}</td>
          <td class="text-success"><strong>${formatCOP(st.rev - st.cost)}</strong></td>
        </tr>
      `
      )
      .join('');
  }

  // Tabla facturas
  const salesBody = $('tbody-bal-sales');
  const sortedSales = [...sales].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  if (sortedSales.length === 0) {
    salesBody.innerHTML = `<tr><td colspan="6" class="muted">Sin registros en este rango.</td></tr>`;
  } else {
    salesBody.innerHTML = sortedSales
      .map(
        (s) => `
        <tr>
          <td>${s.date}</td>
          <td>#${s.consecutive || '—'}</td>
          <td><strong>${s.clientName}</strong></td>
          <td>${s.driverName || '—'}</td>
          <td>${labelSaleType(s.type)}</td>
          <td class="${s.type === 'return' ? 'text-danger' : ''}">
            <strong>${s.type === 'return' ? '-' : ''}${formatCOP(s.total)}</strong>
          </td>
        </tr>
      `
      )
      .join('');
  }
}

$('bal-from').addEventListener('change', renderBalanceView);
$('bal-to').addEventListener('change', renderBalanceView);
$('bal-driver-filter').addEventListener('change', renderBalanceView);

// EXPORTAR A EXCEL (.CSV UTF-8 CON SEPARADOR ;)
$('btn-export-excel').addEventListener('click', () => {
  const { from, to, sales, payments, expenses } = getFilteredBalanceData();
  const rows = [];

  rows.push(['REPORTE CONTABLE RUTALACTEA PRO', `Desde: ${from}`, `Hasta: ${to}`]);
  rows.push([]);
  rows.push(['=== VENTAS Y DEVOLUCIONES ===']);
  rows.push(['Fecha', 'Consecutivo', 'Cliente', 'Pueblo', 'Conductor', 'Tipo', 'Total', 'Costo']);
  sales.forEach((s) => {
    rows.push([
      s.date,
      s.consecutive || '',
      s.clientName,
      s.clientTown || '',
      s.driverName || '',
      labelSaleType(s.type),
      s.type === 'return' ? -Number(s.total) : Number(s.total),
      Number(s.totalCost || 0)
    ]);
  });

  rows.push([]);
  rows.push(['=== ABONOS DE CARTERA ===']);
  rows.push(['Fecha', 'Recibo', 'Cliente', 'Conductor', 'Metodo', 'Valor Abonado', 'Saldo Restante']);
  payments.forEach((p) => {
    rows.push([
      p.date,
      p.consecutive || '',
      p.clientName,
      p.driverName || '',
      p.method === 'cash' ? 'Efectivo' : 'Transferencia',
      Number(p.amount),
      Number(p.newDebt)
    ]);
  });

  rows.push([]);
  rows.push(['=== GASTOS OPERATIVOS ===']);
  rows.push(['Fecha', 'Conductor', 'Categoria', 'Descripcion', 'Valor']);
  expenses.forEach((e) => {
    rows.push([e.date, e.driverName || '', e.category, e.description, Number(e.amount)]);
  });

  rows.push([]);
  rows.push(['=== CARTERA ACTUAL POR CLIENTE ===']);
  rows.push(['Negocio', 'Contacto', 'Pueblo', 'Telefono', 'Saldo Deuda', 'Cupo Maximo']);
  Object.values(state.data.clients || {}).forEach((c) => {
    rows.push([
      c.businessName,
      c.name,
      c.town || '',
      c.phone || '',
      Number(c.debt || 0),
      Number(c.creditLimit || 0)
    ]);
  });

  const csvContent =
    '\uFEFF' +
    rows
      .map((r) => r.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(';'))
      .join('\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Balance_RutaLactea_${from}_a_${to}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});

// IMPRIMIR REPORTE DE BALANCE (AISLADO EN A4/CARTA)
$('btn-print-balance').addEventListener('click', () => {
  const { from, to, sales } = getFilteredBalanceData();
  const companyName = state.data.info?.name || CONFIG_DEFAULTS.appName;

  let html = `
    <h2>${companyName} — Reporte de Balance</h2>
    <p>Periodo: <strong>${from}</strong> al <strong>${to}</strong></p>
    <table>
      <tr>
        <th>Ventas Totales</th>
        <th>Costo Mercancía</th>
        <th>Utilidad Bruta</th>
        <th>Gastos + Dev.</th>
        <th>Utilidad Neta</th>
        <th>Cartera Total</th>
      </tr>
      <tr>
        <td>${$('bal-total-sales').textContent}</td>
        <td>${$('bal-total-cost').textContent}</td>
        <td>${$('bal-gross-profit').textContent}</td>
        <td>${$('bal-total-expenses').textContent}</td>
        <td><strong>${$('bal-net-profit').textContent}</strong></td>
        <td>${$('bal-total-receivable').textContent}</td>
      </tr>
    </table>
    <h3>Detalle de Facturas (${sales.length})</h3>
    <table>
      <tr>
        <th>Fecha</th>
        <th>#</th>
        <th>Cliente</th>
        <th>Conductor</th>
        <th>Tipo</th>
        <th>Total</th>
      </tr>
      ${sales
        .map(
          (s) => `
        <tr>
          <td>${s.date}</td>
          <td>#${s.consecutive || ''}</td>
          <td>${s.clientName}</td>
          <td>${s.driverName || ''}</td>
          <td>${labelSaleType(s.type)}</td>
          <td>${formatCOP(s.total)}</td>
        </tr>
      `
        )
        .join('')}
    </table>
  `;

  $('print-report-area').innerHTML = html;
  document.body.className = 'print-report';
  window.print();
});

// RESPALDO Y RESTAURACIÓN JSON (SOLO DUEÑO)
$('btn-backup-json').addEventListener('click', () => {
  const payload = {
    exportedAt: new Date().toISOString(),
    companyId: state.companyId,
    data: state.data
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Respaldo_RutaLactea_${todayISO()}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

$('input-restore-json').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  if (!confirm('¿Seguro que deseas restaurar este respaldo? Se sobrescribirán los datos actuales.')) {
    e.target.value = '';
    return;
  }
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!parsed.data || !parsed.data.info) {
      throw new Error('Archivo inválido');
    }
    await set(ref(db, `companies/${state.companyId}`), parsed.data);
    alert('✅ Base de datos restaurada exitosamente.');
  } catch {
    alert('❌ El archivo JSON no es un respaldo válido de RutaLáctea Pro.');
  } finally {
    e.target.value = '';
  }
});

// ==================== GASTOS Y ACCIONES DELEGADAS ====================
$('btn-open-expense').addEventListener('click', () => {
  $('form-expense').reset();
  openModal('modal-expense');
});

$('form-expense').addEventListener('submit', async (e) => {
  e.preventDefault();
  const expId = genId('exp');
  const expObj = {
    id: expId,
    date: todayISO(),
    timestamp: Date.now(),
    driverUid: state.user.uid,
    driverName: state.profile.name,
    category: $('exp-category').value,
    amount: Number($('exp-amount').value) || 0,
    description: $('exp-desc').value.trim()
  };
  await commitUpdates({
    [`companies/${state.companyId}/expenses/${expId}`]: expObj
  });
  closeModals();
});

$('btn-open-preorder').addEventListener('click', () => {
  switchView('vender');
  $('pos-op-type').value = 'preorder';
  $('pos-op-type').dispatchEvent(new Event('change'));
});

$('btn-hoy-new-preorder').addEventListener('click', () => {
  switchView('vender');
  $('pos-op-type').value = 'preorder';
  $('pos-op-type').dispatchEvent(new Event('change'));
});

$('btn-share-day-wa').addEventListener('click', () => {
  const companyName = state.data.info?.name || CONFIG_DEFAULTS.appName;
  let txt = `*CIERRE DIARIO - ${companyName}*\n`;
  txt += `Fecha: ${todayISO()} · ${state.profile.name}\n`;
  txt += `-----------------------------\n`;
  txt += `Ventas Hoy: ${$('kpi-hoy-sales').textContent}\n`;
  txt += `Abonos Cartera: ${$('kpi-hoy-payments').textContent}\n`;
  txt += `Fiado Hoy: ${$('kpi-hoy-credit').textContent}\n`;
  txt += `Gastos + Dev: ${$('kpi-hoy-expenses').textContent}\n`;
  txt += `*EFECTIVO NETO: ${$('kpi-hoy-net-cash').textContent}*`;
  window.open(`https://wa.me/?text=${encodeURIComponent(txt)}`, '_blank');
});

// Delegación global de eventos dinámicos
document.addEventListener('click', async (e) => {
  const addProdBtn = e.target.closest('[data-add-prod]');
  if (addProdBtn) {
    addToCart(addProdBtn.dataset.addProd);
    return;
  }

  const cartDelBtn = e.target.closest('[data-cart-del]');
  if (cartDelBtn) {
    state.cart.splice(Number(cartDelBtn.dataset.cartDel), 1);
    renderCart();
    updatePosClientBar();
    return;
  }

  const editProdBtn = e.target.closest('[data-edit-prod]');
  if (editProdBtn) {
    const p = state.data.products?.[editProdBtn.dataset.editProd];
    if (!p) return;
    $('modal-product-title').textContent = '✏️ Editar / Surtir Producto';
    $('prod-id').value = p.id;
    $('prod-name').value = p.name;
    $('prod-category').value = p.category || '';
    $('prod-unit').value = p.unitType || 'unidad';
    $('prod-cost').value = p.cost;
    $('prod-price').value = p.price;
    $('prod-stock').value = p.stock;
    $('prod-min').value = p.minStock ?? 10;
    openModal('modal-product');
    return;
  }

  const sellCliBtn = e.target.closest('[data-sell-client]');
  if (sellCliBtn) {
    switchView('vender');
    $('pos-town-filter').value = 'ALL';
    renderPosView();
    $('pos-client-select').value = sellCliBtn.dataset.sellClient;
    updatePosClientBar();
    return;
  }

  const payCliBtn = e.target.closest('[data-pay-client]');
  if (payCliBtn) {
    openPaymentModal(payCliBtn.dataset.payClient);
    return;
  }

  const stmtCliBtn = e.target.closest('[data-statement-client]');
  if (stmtCliBtn) {
    openClientStatement(stmtCliBtn.dataset.statementClient);
    return;
  }

  const noVisitBtn = e.target.closest('[data-novisit-client]');
  if (noVisitBtn) {
    await markClientNoVisit(noVisitBtn.dataset.novisitClient);
    return;
  }

  const editCliBtn = e.target.closest('[data-edit-client]');
  if (editCliBtn) {
    const c = state.data.clients?.[editCliBtn.dataset.editClient];
    if (!c) return;
    $('modal-client-title').textContent = '✏️ Editar Cliente';
    $('cli-id').value = c.id;
    $('cli-business').value = c.businessName;
    $('cli-name').value = c.name;
    $('cli-town').value = c.town || '';
    $('cli-phone').value = c.phone || '';
    $('cli-address').value = c.address || '';
    $('cli-limit').value = c.creditLimit ?? CONFIG_DEFAULTS.defaultCreditLimit;
    $('cli-mora').value = c.moraDays ?? CONFIG_DEFAULTS.defaultMoraDays;
    openModal('modal-client');
    return;
  }

  const loadPreBtn = e.target.closest('[data-load-preorder]');
  if (loadPreBtn) {
    const ord = state.data.preorders?.[loadPreBtn.dataset.loadPreorder];
    if (!ord) return;
    state.cart = (ord.items || []).map((i) => ({ ...i }));
    switchView('vender');
    $('pos-town-filter').value = 'ALL';
    renderPosView();
    $('pos-client-select').value = ord.clientId;
    $('pos-op-type').value = 'cash';
    $('pos-op-type').dispatchEvent(new Event('change'));
    updatePosClientBar();
    await commitUpdates({
      [`companies/${state.companyId}/preorders/${ord.id}/status`]: 'delivered'
    });
    return;
  }

  const cancelPreBtn = e.target.closest('[data-cancel-preorder]');
  if (cancelPreBtn) {
    if (confirm('¿Marcar este pedido anticipado como cancelado?')) {
      await commitUpdates({
        [`companies/${state.companyId}/preorders/${cancelPreBtn.dataset.cancelPreorder}/status`]:
          'cancelled'
      });
    }
    return;
  }

  const reprintSaleBtn = e.target.closest('[data-reprint-sale]');
  if (reprintSaleBtn) {
    const s = state.data.sales?.[reprintSaleBtn.dataset.reprintSale];
    if (s) openSaleReceipt(s, state.data.clients?.[s.clientId]);
    return;
  }

  const reprintPayBtn = e.target.closest('[data-reprint-pay]');
  if (reprintPayBtn) {
    const p = state.data.payments?.[reprintPayBtn.dataset.reprintPay];
    if (p) openPaymentReceipt(p, state.data.clients?.[p.clientId]);
    return;
  }
});

document.addEventListener('input', (e) => {
  if (e.target.matches('[data-cart-qty]')) {
    const idx = Number(e.target.dataset.cartQty);
    const val = Number(e.target.value);
    if (state.cart[idx] && val > 0) {
      state.cart[idx].qty = val;
      const total = state.cart.reduce((a, b) => a + b.qty * b.price, 0);
      $('cart-total-display').textContent = formatCOP(total);
      recalcCartChange();
      updatePosClientBar();
    }
  }
});

$('btn-pos-client-statement').addEventListener('click', () => {
  const cid = $('pos-client-select').value;
  if (cid) openClientStatement(cid);
});

$('btn-pos-quick-pay').addEventListener('click', () => {
  const cid = $('pos-client-select').value;
  if (cid) openPaymentModal(cid);
});

// ==================== REGISTRO DE SERVICE WORKER ====================
if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js');
      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        newWorker?.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            $('update-banner')?.classList.remove('hidden');
          }
        });
      });
    } catch (err) {
      console.warn('SW no registrado:', err);
    }
  });

  $('btn-reload-app')?.addEventListener('click', () => {
    window.location.reload();
  });
}
window.RLP = { commitUpdates, state, auth, sendPasswordResetEmail, formatCOP, isOwner, todayISO };
