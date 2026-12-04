import { firebaseConfig, APP_DEFAULTS } from './firebase-config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getDatabase,
  ref,
  set,
  get,
  update,
  remove,
  onValue,
  off
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js';

// ============================================================================
// 1. INICIALIZACIÓN DE FIREBASE O MODO PRUEBA LOCAL
// ============================================================================
const isFirebaseConfigured = Boolean(
  firebaseConfig &&
  firebaseConfig.apiKey &&
  !firebaseConfig.apiKey.includes('PEGA_AQUI') &&
  firebaseConfig.databaseURL &&
  !firebaseConfig.databaseURL.includes('TU-PROYECTO')
);

let auth = null;
let db = null;
let isRegistering = false;

if (isFirebaseConfigured) {
  const fbApp = initializeApp(firebaseConfig);
  auth = getAuth(fbApp);
  db = getDatabase(fbApp);
}

// ============================================================================
// 2. ESTADO GLOBAL DE LA APLICACIÓN
// ============================================================================
const state = {
  user: null,
  workspaceId: null,
  companyName: APP_DEFAULTS.appName,
  ownerPhone: '',
  products: {},
  drivers: {},
  clients: {},
  zones: {},
  sales: {},
  purchases: {},
  dispatches: {},
  returns: {},
  expenses: {},
  abonos: {},
  supportTickets: {},
  selectedClientZoneFilter: 'ALL',
  cart: [],
  lastReceiptText: '',
  lastReceiptPhone: '',
  deferredInstallPrompt: null,
  pendingSwWorker: null,
  confirmCallback: null,
  activeListeners: []
};

// ============================================================================
// 3. UTILIDADES GENERALES Y DIÁLOGOS DE CONFIRMACIÓN
// ============================================================================
const $ = (id) => document.getElementById(id);

function emailToKey(email) {
  return String(email || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
}

function normalizeZoneKey(zoneName) {
  return String(zoneName || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

function getAllKnownZones() {
  const map = new Map();
  ['Bogotá', 'Ubaté'].forEach((baseName) => {
    map.set(normalizeZoneKey(baseName), baseName);
  });
  Object.values(state.zones || {}).forEach((z) => {
    const clean = String(z?.name || z || '').trim();
    if (!clean) return;
    map.set(normalizeZoneKey(clean), clean);
  });
  Object.values(state.clients || {}).forEach((c) => {
    const clean = String(c?.zone || '').trim();
    if (!clean) return;
    const key = normalizeZoneKey(clean);
    if (!map.has(key)) map.set(key, clean);
  });
  return Array.from(map.entries())
    .map(([key, name]) => ({ key, name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

async function ensureZoneSaved(zoneName) {
  const clean = String(zoneName || '').trim();
  if (!clean) return '';
  const key = normalizeZoneKey(clean);
  if (!key) return clean;
  const existing = state.zones?.[key];
  const canonicalName = existing?.name || clean;
  if (!existing) {
    state.zones = state.zones || {};
    state.zones[key] = { id: key, name: canonicalName };
    await dbSetPath(`zones/${key}`, state.zones[key]);
  }
  return canonicalName;
}

function todayISO() {
  const d = new Date();
  const offset = d.getTimezoneOffset();
  const local = new Date(d.getTime() - offset * 60000);
  return local.toISOString().split('T')[0];
}

function monthBounds(ym) {
  const [yStr, mStr] = String(ym || todayISO().slice(0, 7)).split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const lastDay = new Date(y, m, 0).getDate();
  return {
    start: `${yStr}-${mStr}-01`,
    end: `${yStr}-${mStr}-${String(lastDay).padStart(2, '0')}`
  };
}

function nowTimeStr() {
  return new Date().toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' });
}

function formatCOP(val) {
  const n = Number(val) || 0;
  return '$' + Math.round(n).toLocaleString('es-CO');
}

function genId(prefix = 'id') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

function showToast(msg) {
  const box = $('toast-container');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function openConfirmDialog({ title = '⚠️ Confirmar Acción', message = '', confirmText = 'Confirmar', danger = false, onConfirm }) {
  $('confirm-modal-title').textContent = title;
  $('confirm-modal-message').textContent = message;
  const okBtn = $('confirm-modal-ok-btn');
  okBtn.textContent = confirmText;
  okBtn.style.background = danger ? '#dc2626' : '';
  okBtn.style.borderColor = danger ? '#dc2626' : '';
  state.confirmCallback = typeof onConfirm === 'function' ? onConfirm : null;
  openModal('modal-confirm');
}

window.closeConfirmModal = async (accepted) => {
  const cb = state.confirmCallback;
  state.confirmCallback = null;
  closeModal('modal-confirm');
  if (accepted && cb) {
    await cb();
  }
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isWeightedProduct(prod) {
  return Boolean(prod && prod.isWeighted);
}

// ============================================================================
// 4. PERSISTENCIA EN FIREBASE + RESPALDO LOCAL OFFLINE
// ============================================================================
function getLocalStorageKey() {
  return `rutalactea_cache_${state.workspaceId || 'demo'}`;
}

function saveLocalCache() {
  try {
    const payload = {
      companyName: state.companyName,
      ownerPhone: state.ownerPhone,
      products: state.products,
      drivers: state.drivers,
      clients: state.clients,
      zones: state.zones,
      sales: state.sales,
      purchases: state.purchases,
      dispatches: state.dispatches,
      returns: state.returns,
      expenses: state.expenses,
      abonos: state.abonos,
      supportTickets: state.supportTickets
    };
    localStorage.setItem(getLocalStorageKey(), JSON.stringify(payload));
  } catch (e) {
    console.warn('Error guardando caché local:', e);
  }
}

function loadLocalCache() {
  try {
    const raw = localStorage.getItem(getLocalStorageKey());
    if (!raw) return;
    const data = JSON.parse(raw);
    state.companyName = data.companyName || state.companyName;
    state.ownerPhone = data.ownerPhone || state.ownerPhone || '';
    state.products = data.products || {};
    state.drivers = data.drivers || {};
    state.clients = data.clients || {};
    state.zones = data.zones || {};
    state.sales = data.sales || {};
    state.purchases = data.purchases || {};
    state.dispatches = data.dispatches || {};
    state.returns = data.returns || {};
    state.expenses = data.expenses || {};
    state.abonos = data.abonos || {};
    state.supportTickets = data.supportTickets || {};
  } catch (e) {
    console.warn('Error leyendo caché local:', e);
  }
}

async function syncWriteOperation(opPromise) {
  if (!navigator.onLine) {
    // Firebase RTDB mantiene la operación en cola interna hasta que vuelva la señal
    opPromise.catch((err) => console.warn('Pendiente sincronización offline:', err));
    return;
  }
  await opPromise;
}

async function dbSetPath(subPath, value) {
  saveLocalCache();
  if (!isFirebaseConfigured || !db || !state.workspaceId) return;
  await syncWriteOperation(set(ref(db, `workspaces/${state.workspaceId}/${subPath}`), value));
}

async function dbUpdatePath(subPath, updatesObj) {
  saveLocalCache();
  if (!isFirebaseConfigured || !db || !state.workspaceId) return;
  await syncWriteOperation(update(ref(db, `workspaces/${state.workspaceId}/${subPath}`), updatesObj));
}

async function dbRemovePath(subPath) {
  saveLocalCache();
  if (!isFirebaseConfigured || !db || !state.workspaceId) return;
  await syncWriteOperation(remove(ref(db, `workspaces/${state.workspaceId}/${subPath}`)));
}

function detachWorkspaceListeners() {
  state.activeListeners.forEach((r) => off(r));
  state.activeListeners = [];
}

function attachWorkspaceListeners() {
  detachWorkspaceListeners();
  loadLocalCache();
  renderAll();

  if (!isFirebaseConfigured || !db || !state.workspaceId) return;

  const wsRef = ref(db, `workspaces/${state.workspaceId}`);
  onValue(wsRef, (snap) => {
    const data = snap.val() || {};
    state.companyName = data.companyName || state.companyName;
    state.ownerPhone = data.ownerPhone || '';
    state.products = data.products || {};
    state.drivers = data.drivers || {};
    state.clients = data.clients || {};
    state.zones = data.zones || {};
    state.sales = data.sales || {};
    state.purchases = data.purchases || {};
    state.dispatches = data.dispatches || {};
    state.returns = data.returns || {};
    state.expenses = data.expenses || {};
    state.abonos = data.abonos || {};
    state.supportTickets = data.supportTickets || {};
    saveLocalCache();
    renderAll();
  });
  state.activeListeners.push(wsRef);
}

// ============================================================================
// 5. AUTENTICACIÓN Y ROLES (DUEÑO VS CONDUCTOR)
// ============================================================================
window.switchAuthTab = (tab) => {
  const isLogin = tab === 'login';
  $('tab-login-btn').classList.toggle('active', isLogin);
  $('tab-register-btn').classList.toggle('active', !isLogin);
  $('login-form').classList.toggle('hidden', !isLogin);
  $('register-form').classList.toggle('hidden', isLogin);
};

window.toggleRegisterRoleFields = () => {
  const role = $('reg-role').value;
  $('reg-company-group').classList.toggle('hidden', role !== 'owner');
  $('reg-owner-phone-group').classList.toggle('hidden', role !== 'owner');
  $('reg-owner-email-group').classList.toggle('hidden', role !== 'driver');
};

async function resolveOrRecoverUserProfile(fbUser) {
  const userRef = ref(db, `users/${fbUser.uid}`);
  const snap = await get(userRef);
  if (snap.exists()) {
    return snap.val();
  }

  const email = (fbUser.email || '').toLowerCase();
  const workspaceId = emailToKey(email);
  const wsSnap = await get(ref(db, `workspaces/${workspaceId}`));
  const wsData = wsSnap.exists() ? wsSnap.val() : {};
  const recoveredProfile = {
    uid: fbUser.uid,
    email,
    name: wsData.ownerName || fbUser.displayName || email.split('@')[0],
    role: 'owner',
    workspaceId,
    companyName: wsData.companyName || APP_DEFAULTS.appName
  };

  await set(userRef, recoveredProfile);
  if (!wsSnap.exists()) {
    await update(ref(db, `workspaces/${workspaceId}`), {
      companyName: recoveredProfile.companyName,
      ownerEmail: email,
      ownerName: recoveredProfile.name
    });
  }
  return recoveredProfile;
}

window.handleForgotPassword = async () => {
  const email = ($('login-email')?.value || '').trim().toLowerCase();
  if (!email) {
    showToast('Escribe tu correo arriba y vuelve a pulsar Restablecer');
    $('login-email')?.focus();
    return;
  }
  if (!isFirebaseConfigured || !auth) {
    showToast('En modo prueba local puedes entrar con cualquier contraseña');
    return;
  }
  try {
    await sendPasswordResetEmail(auth, email);
    alert(
      `✅ Correo de restablecimiento enviado a:\n${email}\n\n` +
      `Revisa tu bandeja de entrada (o la carpeta de Spam), abre el enlace de Firebase para cambiar la clave y luego inicia sesión aquí.`
    );
  } catch (err) {
    console.error(err);
    if (err.code === 'auth/user-not-found') {
      showToast('Ese correo aún no está registrado. Usa "Crear Cuenta".');
    } else if (err.code === 'auth/invalid-email') {
      showToast('Escribe un correo electrónico válido.');
    } else {
      showToast('No se pudo enviar el correo: ' + (err.message || err.code));
    }
  }
};

window.handleRegister = async (e) => {
  e.preventDefault();
  const role = $('reg-role').value;
  const name = $('reg-name').value.trim();
  const email = $('reg-email').value.trim().toLowerCase();
  const password = $('reg-password').value;
  const companyInput = $('reg-company').value.trim();
  const ownerPhoneInput = ($('reg-owner-phone')?.value || '').trim().replace(/\D/g, '');
  const ownerEmailInput = $('reg-owner-email').value.trim().toLowerCase();

  if (role === 'owner' && !companyInput) {
    showToast('Escribe el nombre de tu distribuidora');
    return;
  }
  if (role === 'driver' && !ownerEmailInput) {
    showToast('Escribe el correo del dueño para vincular tu ruta');
    return;
  }

  const workspaceId = role === 'owner' ? emailToKey(email) : emailToKey(ownerEmailInput);

  if (!isFirebaseConfigured) {
    const profile = {
      uid: genId('local_user'),
      email,
      name,
      role,
      workspaceId,
      companyName: companyInput || 'Distribuidora Demo'
    };
    localStorage.setItem('rutalactea_demo_user', JSON.stringify(profile));
    if (role === 'owner' && ownerPhoneInput) {
      state.ownerPhone = ownerPhoneInput;
      saveLocalCache();
    }
    if (role === 'driver') {
      loadLocalCache();
      const dKey = emailToKey(email);
      state.drivers[dKey] = state.drivers[dKey] || { email, name, stock: {}, stockKg: {} };
      saveLocalCache();
    }
    startSession(profile);
    showToast('Cuenta creada en modo prueba local');
    return;
  }

  isRegistering = true;
  try {
    let resolvedCompany = companyInput || APP_DEFAULTS.appName;
    if (role === 'driver') {
      const wsSnap = await get(ref(db, `workspaces/${workspaceId}/companyName`));
      if (!wsSnap.exists()) {
        showToast('No existe una distribuidora registrada con ese correo de dueño');
        return;
      }
      resolvedCompany = wsSnap.val();
    }

    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const uid = cred.user.uid;
    const userProfile = {
      uid,
      email,
      name,
      role,
      workspaceId,
      companyName: resolvedCompany
    };

    await set(ref(db, `users/${uid}`), userProfile);

    if (role === 'owner') {
      await update(ref(db, `workspaces/${workspaceId}`), {
        companyName: resolvedCompany,
        ownerEmail: email,
        ownerName: name,
        ownerPhone: ownerPhoneInput
      });
    } else {
      const dKey = emailToKey(email);
      await update(ref(db, `workspaces/${workspaceId}/drivers/${dKey}`), {
        uid,
        email,
        name
      });
    }

    startSession(userProfile);
    showToast('¡Registro exitoso!');
  } catch (err) {
    console.error(err);
    if (err.code === 'auth/email-already-in-use') {
      $('login-email').value = email;
      switchAuthTab('login');
      showToast('Este correo ya existe. Inicia sesión o usa "¿Olvidaste tu contraseña?".');
    } else {
      showToast('Error al registrar: ' + (err.message || 'Verifica tus datos'));
    }
  } finally {
    isRegistering = false;
  }
};

window.handleLogin = async (e) => {
  e.preventDefault();
  const email = $('login-email').value.trim().toLowerCase();
  const password = $('login-password').value;

  if (!isFirebaseConfigured) {
    const saved = localStorage.getItem('rutalactea_demo_user');
    if (saved) {
      startSession(JSON.parse(saved));
    } else {
      const profile = {
        uid: 'demo_owner',
        email,
        name: email.split('@')[0],
        role: 'owner',
        workspaceId: emailToKey(email),
        companyName: 'Distribuidora Lácteos Demo'
      };
      localStorage.setItem('rutalactea_demo_user', JSON.stringify(profile));
      startSession(profile);
    }
    showToast('Sesión iniciada (Modo Local)');
    return;
  }

  try {
    const cred = await signInWithEmailAndPassword(auth, email, password);
    const profile = await resolveOrRecoverUserProfile(cred.user);
    if (!state.user || state.user.uid !== profile.uid) {
      startSession(profile);
    }
    showToast('Bienvenido de nuevo');
  } catch (err) {
    console.error(err);
    if (err.code === 'auth/too-many-requests') {
      showToast('Demasiados intentos. Espera un minuto o restablece tu contraseña.');
    } else {
      showToast('Contraseña incorrecta. Si no la recuerdas, pulsa "¿Olvidaste tu contraseña?".');
    }
  }
};

window.handleLogout = async () => {
  detachWorkspaceListeners();
  state.user = null;
  state.cart = [];
  if (!isFirebaseConfigured) {
    localStorage.removeItem('rutalactea_demo_user');
  } else if (auth) {
    await signOut(auth);
  }
  $('app-shell').classList.add('hidden');
  $('auth-screen').classList.remove('hidden');
};

function startSession(profile) {
  state.user = profile;
  state.workspaceId = profile.workspaceId;
  state.companyName = profile.companyName || APP_DEFAULTS.appName;

  $('auth-screen').classList.add('hidden');
  $('app-shell').classList.remove('hidden');

  const isOwner = profile.role === 'owner';
  $('header-company-name').textContent = state.companyName;
  $('header-user-badge').textContent = `${profile.name} (${isOwner ? 'Dueño / Admin' : 'Conductor de Ruta'})`;

  document.querySelectorAll('.owner-only').forEach((el) => {
    el.classList.toggle('hidden', !isOwner);
  });
  $('owner-drivers-live-panel').classList.toggle('hidden', !isOwner);
  $('driver-my-stock-panel').classList.toggle('hidden', isOwner);
  $('kpi-profit-card').classList.toggle('hidden', !isOwner);
  $('balance-driver-filter-group')?.classList.toggle('hidden', !isOwner);
  $('bal-purchases-card')?.classList.toggle('hidden', !isOwner);
  $('balance-owner-pnl-card')?.classList.toggle('hidden', !isOwner);
  $('balance-drivers-card')?.classList.toggle('hidden', !isOwner);

  $('pos-stock-source-label').textContent = isOwner
    ? 'Descuenta de: Bodega General'
    : `Descuenta de: Mi Inventario en Ruta (${profile.name})`;

  const today = todayISO();
  const ym = today.slice(0, 7);
  const bounds = monthBounds(ym);
  if ($('hoy-date-picker')) $('hoy-date-picker').value = today;
  if ($('balance-month-picker')) $('balance-month-picker').value = ym;
  $('balance-start-date').value = bounds.start;
  $('balance-end-date').value = bounds.end;

  attachWorkspaceListeners();
  switchView('hoy');
}

window.openOwnerPhoneModal = () => {
  $('owner-phone-input').value = state.ownerPhone || '';
  openModal('modal-owner-phone');
};

window.saveOwnerPhone = async (e) => {
  e.preventDefault();
  const phone = $('owner-phone-input').value.trim().replace(/\D/g, '');
  state.ownerPhone = phone;
  await dbSetPath('ownerPhone', phone);
  closeModal('modal-owner-phone');
  showToast('WhatsApp del dueño guardado correctamente');
};

window.resetHoyDateToToday = () => {
  if ($('hoy-date-picker')) $('hoy-date-picker').value = todayISO();
  renderHoyView();
};

window.handleBalanceMonthChange = () => {
  const ym = $('balance-month-picker')?.value;
  if (!ym) return;
  const bounds = monthBounds(ym);
  $('balance-start-date').value = bounds.start;
  $('balance-end-date').value = bounds.end;
  renderBalanceView();
};

// ============================================================================
// 6. NAVEGACIÓN ENTRE VISTAS, BUZÓN DE SOPORTE EN LA NUBE Y MODALES
// ============================================================================
window.switchView = (viewName) => {
  document.querySelectorAll('.view-section').forEach((sec) => sec.classList.add('hidden'));
  const target = $(`view-${viewName}`);
  if (target) target.classList.remove('hidden');

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  renderAll();
};

window.closeModal = (modalId) => {
  const el = $(modalId);
  if (el) el.classList.add('hidden');
};

function openModal(modalId) {
  const el = $(modalId);
  if (el) el.classList.remove('hidden');
}

function getActiveViewName() {
  const activeBtn = document.querySelector('.nav-btn.active');
  return activeBtn?.dataset.view || 'hoy';
}

function renderSupportTicketsList() {
  const badge = $('support-pending-badge');
  const tickets = Object.values(state.supportTickets || {}).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  const pendingCount = tickets.filter((t) => t.status !== 'resuelto').length;

  if (badge) {
    badge.textContent = String(pendingCount);
    badge.classList.toggle('hidden', pendingCount === 0);
  }

  const listEl = $('support-tickets-list');
  if (!listEl) return;

  const isOwner = state.user?.role === 'owner';
  listEl.innerHTML = tickets.length
    ? tickets
        .slice(0, 12)
        .map((t) => {
          const isResolved = t.status === 'resuelto';
          return `
            <div class="sale-row" style="align-items:flex-start; padding:8px 0;">
              <div style="flex:1;">
                <span class="badge ${isResolved ? 'badge-green' : 'badge-amber'}">${isResolved ? 'RESUELTO' : 'PENDIENTE'}</span>
                <strong style="font-size:0.85rem;"> ${escapeHtml(t.type)}</strong>
                <div class="muted" style="font-size:0.78rem;">${escapeHtml(t.date)} ${escapeHtml(t.time)} · ${escapeHtml(t.authorName)}</div>
                <div style="font-size:0.83rem; margin-top:3px;">${escapeHtml(t.message)}</div>
              </div>
              ${isOwner && !isResolved
                ? `<button type="button" class="btn btn-outline btn-sm" onclick="resolveSupportTicket('${t.id}')">✅ Resolver</button>`
                : ''}
            </div>
          `;
        })
        .join('')
    : '<p class="muted">Sin reportes registrados en el buzón.</p>';
}

window.openSupportModal = () => {
  if ($('support-message')) $('support-message').value = '';
  renderSupportTicketsList();
  openModal('modal-support');
};

async function createCloudSupportTicket() {
  const repType = $('support-type')?.value || 'Reporte General';
  const desc = ($('support-message')?.value || '').trim();
  if (!desc) {
    showToast('Describe la novedad antes de enviar');
    return null;
  }

  const ticketId = genId('sup');
  const ticket = {
    id: ticketId,
    date: todayISO(),
    time: nowTimeStr(),
    timestamp: Date.now(),
    authorEmail: state.user?.email || '',
    authorName: state.user?.name || 'Usuario',
    authorRole: state.user?.role || '',
    view: getActiveViewName(),
    online: navigator.onLine,
    type: repType,
    message: desc,
    status: 'pendiente'
  };

  state.supportTickets[ticketId] = ticket;
  await dbSetPath(`supportTickets/${ticketId}`, ticket);
  renderSupportTicketsList();
  return ticket;
}

window.saveSupportOnlyCloud = async () => {
  const ticket = await createCloudSupportTicket();
  if (!ticket) return;
  $('support-message').value = '';
  showToast('Reporte guardado en el buzón de la distribuidora');
};

window.submitSupportReport = async (e) => {
  e.preventDefault();
  const ticket = await createCloudSupportTicket();
  if (!ticket) return;

  const msg = [
    `🛠️ *REPORTE DE SOPORTE — ${state.companyName.toUpperCase()}*`,
    `📌 Categoría: *${ticket.type}*`,
    `👤 Usuario: ${ticket.authorName} (${ticket.authorRole})`,
    `📅 Fecha: ${ticket.date} ${ticket.time}`,
    `📱 Vista: ${ticket.view} | Conexión: ${ticket.online ? 'En línea' : 'Sin señal'}`,
    `📝 Detalle: ${ticket.message}`
  ].join('\n');

  const targetPhone = state.ownerPhone ? `${APP_DEFAULTS.whatsappCountryCode}${state.ownerPhone}` : '';
  window.open(`https://wa.me/${targetPhone}?text=${encodeURIComponent(msg)}`, '_blank');
  $('support-message').value = '';
  showToast('Guardado en buzón y abierto en WhatsApp');
};

window.resolveSupportTicket = async (ticketId) => {
  const ticket = state.supportTickets[ticketId];
  if (!ticket) return;
  ticket.status = 'resuelto';
  await dbUpdatePath(`supportTickets/${ticketId}`, { status: 'resuelto' });
  renderSupportTicketsList();
  showToast('Reporte marcado como resuelto');
};

// ============================================================================
// 7. GESTIÓN DE BODEGA Y COMPRAS (DUEÑO)
// ============================================================================
window.toggleProductModeFields = () => {
  const isWeighted = $('prod-mode').value === 'unit_kg';
  $('prod-stock-kg-group').classList.toggle('hidden', !isWeighted);
  $('prod-stock-label').textContent = isWeighted ? 'Unidades iniciales en Bodega' : 'Stock inicial en Bodega';
  $('prod-cost-label').textContent = isWeighted ? 'Costo de Compra por kg ($)' : 'Costo de Compra ($)';
  $('prod-price-label').textContent = isWeighted ? 'Precio Base Venta por kg ($)' : 'Precio Base Venta ($)';
  if (isWeighted && $('prod-unit').value === 'kg') {
    $('prod-unit').value = 'unidad';
  }
};

window.openProductModal = (prodId = null) => {
  const prod = prodId ? state.products[prodId] : null;
  const isWeighted = isWeightedProduct(prod);
  $('modal-product-title').textContent = prod ? 'Editar Producto' : 'Nuevo Producto';
  $('prod-id').value = prod ? prod.id : '';
  $('prod-name').value = prod ? prod.name : '';
  $('prod-mode').value = isWeighted ? 'unit_kg' : 'fixed';
  $('prod-unit').value = prod ? prod.unit : 'kg';
  $('prod-stock').value = prod ? prod.stock : 0;
  $('prod-stock-kg').value = prod ? (prod.stockKg || 0) : 0;
  $('prod-cost').value = prod ? prod.cost : '';
  $('prod-price').value = prod ? prod.price : '';
  toggleProductModeFields();
  openModal('modal-product');
};

window.saveProduct = async (e) => {
  e.preventDefault();
  const id = $('prod-id').value || genId('prod');
  const isWeighted = $('prod-mode').value === 'unit_kg';
  const product = {
    id,
    name: $('prod-name').value.trim(),
    unit: $('prod-unit').value,
    isWeighted,
    stock: Number($('prod-stock').value) || 0,
    stockKg: isWeighted ? (Number($('prod-stock-kg').value) || 0) : 0,
    cost: Number($('prod-cost').value) || 0,
    price: Number($('prod-price').value) || 0
  };
  state.products[id] = product;
  await dbSetPath(`products/${id}`, product);
  closeModal('modal-product');
  renderAll();
  showToast('Producto guardado en bodega');
};

window.openPurchaseModal = () => {
  const prods = Object.values(state.products);
  if (!prods.length) {
    showToast('Primero crea al menos un producto en Bodega');
    return;
  }
  $('purch-product').innerHTML = prods
    .map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${isWeightedProduct(p) ? `${p.unit} + kg` : p.unit})</option>`)
    .join('');
  $('purch-supplier').value = '';
  $('purch-qty').value = '';
  $('purch-kg').value = '';
  prefillPurchaseCost();
  openModal('modal-purchase');
};

window.prefillPurchaseCost = () => {
  const pid = $('purch-product').value;
  const prod = state.products[pid];
  const isWeighted = isWeightedProduct(prod);
  if (prod) $('purch-unit-cost').value = prod.cost || 0;
  $('purch-qty-label').textContent = isWeighted ? `Cantidad (${prod.unit}s)` : 'Cantidad';
  $('purch-kg-group').classList.toggle('hidden', !isWeighted);
  $('purch-kg').required = isWeighted;
  if (!isWeighted) $('purch-kg').value = '';
  $('purch-unit-cost-label').textContent = isWeighted ? 'Costo por kg ($)' : 'Costo unitario ($)';
};

window.savePurchase = async (e) => {
  e.preventDefault();
  const pid = $('purch-product').value;
  const prod = state.products[pid];
  if (!prod) return;

  const isWeighted = isWeightedProduct(prod);
  const qty = Number($('purch-qty').value) || 0;
  const kg = isWeighted ? (Number($('purch-kg').value) || 0) : 0;
  const unitCost = Number($('purch-unit-cost').value) || 0;
  if (qty <= 0 || (isWeighted && kg <= 0)) return;

  const purchId = genId('purch');
  const purchase = {
    id: purchId,
    date: todayISO(),
    supplier: $('purch-supplier').value.trim(),
    productId: pid,
    productName: prod.name,
    isWeighted,
    qty,
    kg,
    unitCost,
    totalCost: isWeighted ? (kg * unitCost) : (qty * unitCost)
  };

  prod.stock = Number(prod.stock || 0) + qty;
  if (isWeighted) {
    prod.stockKg = Number((Number(prod.stockKg || 0) + kg).toFixed(2));
  }
  prod.cost = unitCost;
  state.purchases[purchId] = purchase;

  await dbSetPath(`products/${pid}`, prod);
  await dbSetPath(`purchases/${purchId}`, purchase);
  closeModal('modal-purchase');
  renderAll();
  showToast(
    isWeighted
      ? `Compra registrada: +${qty} ${prod.unit} (${kg} kg) de ${prod.name}`
      : `Compra registrada: +${qty} ${prod.unit} de ${prod.name}`
  );
};

window.deletePurchaseById = (purchId) => {
  const pu = state.purchases[purchId];
  if (!pu) return;
  openConfirmDialog({
    title: '🗑️ Eliminar Compra a Proveedor',
    message: `¿Eliminar la compra de ${pu.productName} (${formatCOP(pu.totalCost)})? Se descontarán las unidades/kilos que entraron a bodega.`,
    confirmText: 'Sí, Eliminar',
    danger: true,
    onConfirm: async () => {
      const prod = state.products[pu.productId];
      if (prod) {
        prod.stock = Math.max(0, Number(prod.stock || 0) - Number(pu.qty || 0));
        if (pu.isWeighted) {
          prod.stockKg = Math.max(0, Number((Number(prod.stockKg || 0) - Number(pu.kg || 0)).toFixed(2)));
        }
        await dbSetPath(`products/${prod.id}`, prod);
      }
      delete state.purchases[purchId];
      await dbRemovePath(`purchases/${purchId}`);
      renderAll();
      showToast('Compra eliminada y stock ajustado');
    }
  });
};

// ============================================================================
// 8. DESPACHO A CONDUCTORES Y LIQUIDACIÓN DE RUTAS (DUEÑO)
// ============================================================================
window.handleDispatchProductChange = () => {
  const pid = $('dispatch-product-select')?.value;
  const prod = state.products[pid];
  const isWeighted = isWeightedProduct(prod);
  $('dispatch-qty-label').textContent = isWeighted ? `Unidades a cargar (${prod.unit})` : 'Cantidad a cargar';
  $('dispatch-kg-group').classList.toggle('hidden', !isWeighted);
  $('dispatch-kg').required = isWeighted;
  if (!isWeighted) $('dispatch-kg').value = '';
};

window.handleDispatchToDriver = async (e) => {
  e.preventDefault();
  const dKey = $('dispatch-driver-select').value;
  const pid = $('dispatch-product-select').value;
  const qty = Number($('dispatch-qty').value) || 0;

  const driver = state.drivers[dKey];
  const prod = state.products[pid];
  if (!driver || !prod) {
    showToast('Selecciona conductor y producto válidos');
    return;
  }

  const isWeighted = isWeightedProduct(prod);
  const kg = isWeighted ? (Number($('dispatch-kg').value) || 0) : 0;

  if (qty <= 0 || qty > Number(prod.stock || 0)) {
    showToast(`Stock insuficiente en bodega (Disponible: ${prod.stock || 0} ${prod.unit})`);
    return;
  }
  if (isWeighted && (kg <= 0 || kg > Number(prod.stockKg || 0))) {
    showToast(`Kilos insuficientes en bodega (Disponible: ${Number(prod.stockKg || 0).toFixed(2)} kg)`);
    return;
  }

  prod.stock = Number(prod.stock) - qty;
  driver.stock = driver.stock || {};
  driver.stock[pid] = Number(driver.stock[pid] || 0) + qty;

  if (isWeighted) {
    prod.stockKg = Number((Number(prod.stockKg || 0) - kg).toFixed(2));
    driver.stockKg = driver.stockKg || {};
    driver.stockKg[pid] = Number((Number(driver.stockKg[pid] || 0) + kg).toFixed(2));
  }

  const dispId = genId('disp');
  const dispatch = {
    id: dispId,
    date: todayISO(),
    time: nowTimeStr(),
    driverKey: dKey,
    driverName: driver.name,
    productId: pid,
    productName: prod.name,
    isWeighted,
    qty,
    kg
  };
  state.dispatches[dispId] = dispatch;

  await dbSetPath(`products/${pid}`, prod);
  await dbSetPath(`drivers/${dKey}/stock/${pid}`, driver.stock[pid]);
  if (isWeighted) {
    await dbSetPath(`drivers/${dKey}/stockKg/${pid}`, driver.stockKg[pid]);
  }
  await dbSetPath(`dispatches/${dispId}`, dispatch);

  $('dispatch-qty').value = '';
  $('dispatch-kg').value = '';
  renderAll();
  showToast(
    isWeighted
      ? `Despachado ${qty} ${prod.unit} (${kg} kg) a ${driver.name}`
      : `Despachado ${qty} ${prod.unit} a ${driver.name}`
  );
};

window.liquidateDriverRoute = (dKey) => {
  const driver = state.drivers[dKey];
  if (!driver) return;

  const stockMap = driver.stock || {};
  const stockKgMap = driver.stockKg || {};
  const allPids = new Set([...Object.keys(stockMap), ...Object.keys(stockKgMap)]);
  const entries = [...allPids].filter((pid) => Number(stockMap[pid] || 0) > 0 || Number(stockKgMap[pid] || 0) > 0);

  if (!entries.length) {
    showToast(`${driver.name} no tiene inventario sobrante por devolver a bodega`);
    return;
  }

  openConfirmDialog({
    title: '🔄 Liquidar Ruta y Reintegrar Sobrantes',
    message: `¿Confirmas liquidar la ruta de ${driver.name}? Todo el producto sobrante en su vehículo volverá automáticamente al inventario de Bodega General.`,
    confirmText: 'Sí, Liquidar Ruta',
    danger: false,
    onConfirm: async () => {
      for (const pid of entries) {
        const qty = Number(stockMap[pid] || 0);
        const kg = Number(stockKgMap[pid] || 0);
        const prod = state.products[pid];
        if (prod) {
          prod.stock = Number(prod.stock || 0) + qty;
          if (isWeightedProduct(prod)) {
            prod.stockKg = Number((Number(prod.stockKg || 0) + kg).toFixed(2));
          }
          await dbSetPath(`products/${pid}`, prod);
        }
        driver.stock[pid] = 0;
        if (driver.stockKg) driver.stockKg[pid] = 0;
      }

      await dbSetPath(`drivers/${dKey}/stock`, driver.stock);
      if (driver.stockKg) {
        await dbSetPath(`drivers/${dKey}/stockKg`, driver.stockKg);
      }
      renderAll();
      showToast(`Ruta liquidada: sobrantes de ${driver.name} reintegrados a bodega`);
    }
  });
};

// ============================================================================
// 9. PUNTO DE VENTA (POS), ANULACIÓN DE VENTAS Y DEVOLUCIONES
// ============================================================================
function getAvailableStockForCurrentUser(productId) {
  if (!state.user) return 0;
  if (state.user.role === 'owner') {
    return Number(state.products[productId]?.stock || 0);
  }
  const dKey = emailToKey(state.user.email);
  return Number(state.drivers[dKey]?.stock?.[productId] || 0);
}

function getAvailableKgForCurrentUser(productId) {
  if (!state.user) return 0;
  if (state.user.role === 'owner') {
    return Number(state.products[productId]?.stockKg || 0);
  }
  const dKey = emailToKey(state.user.email);
  return Number(state.drivers[dKey]?.stockKg?.[productId] || 0);
}

function getEffectiveUnitPrice(productId, clientId) {
  const prod = state.products[productId];
  if (!prod) return 0;
  if (clientId && state.clients[clientId]?.customPrices?.[productId] > 0) {
    return Number(state.clients[clientId].customPrices[productId]);
  }
  return Number(prod.price || 0);
}

function getCartItemSubtotal(item) {
  return item.isWeighted
    ? Number(item.kg || 0) * Number(item.price || 0)
    : Number(item.qty || 0) * Number(item.price || 0);
}

function getCartItemCostTotal(item) {
  return item.isWeighted
    ? Number(item.kg || 0) * Number(item.cost || 0)
    : Number(item.qty || 0) * Number(item.cost || 0);
}

window.handlePosZoneFilterChange = () => {
  renderPosView();
  handlePosClientChange();
};

window.handlePosClientChange = () => {
  const clientId = $('pos-client-select').value;
  const client = clientId ? state.clients[clientId] : null;
  const debtBanner = $('pos-client-debt-banner');

  if (client && Number(client.debt || 0) > 0) {
    debtBanner.textContent = `⚠️ Este cliente tiene un saldo pendiente por cobrar de ${formatCOP(client.debt)}.`;
    debtBanner.classList.remove('hidden');
  } else {
    debtBanner.classList.add('hidden');
  }

  state.cart.forEach((item) => {
    item.price = getEffectiveUnitPrice(item.productId, clientId);
  });

  renderPosView();
};

window.addToPosCart = (productId) => {
  const prod = state.products[productId];
  if (!prod) return;
  const isWeighted = isWeightedProduct(prod);
  const avail = getAvailableStockForCurrentUser(productId);
  const availKg = isWeighted ? getAvailableKgForCurrentUser(productId) : 0;
  const clientId = $('pos-client-select').value;
  const unitPrice = getEffectiveUnitPrice(productId, clientId);

  if (avail <= 0 || (isWeighted && availKg <= 0)) {
    showToast(`Sin inventario disponible de ${prod.name}`);
    return;
  }

  const existing = state.cart.find((i) => i.productId === productId);
  const currentQty = existing ? existing.qty : 0;
  const stepQty = currentQty === 0 ? Math.min(1, avail) : 1;

  if (currentQty + stepQty > avail) {
    showToast(
      isWeighted
        ? `Stock máximo disponible: ${avail} ${prod.unit} (${availKg.toFixed(2)} kg)`
        : `Stock máximo disponible: ${avail} ${prod.unit}`
    );
    return;
  }

  if (existing) {
    existing.qty = Number((existing.qty + stepQty).toFixed(2));
  } else {
    state.cart.push({
      productId,
      name: prod.name,
      unit: prod.unit,
      isWeighted,
      qty: Number(stepQty.toFixed(2)),
      kg: 0,
      price: unitPrice,
      cost: Number(prod.cost || 0)
    });
  }
  renderPosCart();
};

window.updateCartItemQty = (index, val) => {
  const item = state.cart[index];
  if (!item) return;
  const qty = Number(val);
  const avail = getAvailableStockForCurrentUser(item.productId);
  if (isNaN(qty) || qty <= 0) {
    state.cart.splice(index, 1);
  } else if (qty > avail) {
    showToast(`Solo hay ${avail} ${item.unit} disponibles`);
    item.qty = avail;
  } else {
    item.qty = qty;
  }
  renderPosCart();
};

window.updateCartItemKg = (index, val) => {
  const item = state.cart[index];
  if (!item) return;
  const kg = Number(val);
  const availKg = getAvailableKgForCurrentUser(item.productId);
  if (isNaN(kg) || kg < 0) {
    item.kg = 0;
  } else if (kg > availKg) {
    showToast(`Solo hay ${availKg.toFixed(2)} kg disponibles`);
    item.kg = availKg;
  } else {
    item.kg = kg;
  }
  renderPosCart();
};

window.updateCartItemPrice = (index, val) => {
  const item = state.cart[index];
  if (!item) return;
  const p = Number(val);
  if (!isNaN(p) && p >= 0) {
    item.price = p;
  }
  renderPosCart();
};

window.removeCartItem = (index) => {
  state.cart.splice(index, 1);
  renderPosCart();
};

window.clearPosCart = () => {
  state.cart = [];
  $('pos-cash-received').value = '';
  $('pos-note').value = '';
  renderPosCart();
};

window.handlePosPaymentMethodChange = () => {
  const method = $('pos-payment-method').value;
  const isCash = method === 'efectivo';
  $('pos-cash-received-group').classList.toggle('hidden', !isCash);
  $('pos-change-line').classList.toggle('hidden', !isCash);
  updatePosChange();
};

window.updatePosChange = () => {
  const total = state.cart.reduce((acc, i) => acc + getCartItemSubtotal(i), 0);
  const received = Number($('pos-cash-received').value) || 0;
  const change = Math.max(0, received - total);
  $('pos-change-amount').textContent = formatCOP(change);
};

window.completePosSale = async () => {
  if (!state.cart.length) {
    showToast('Agrega al menos un producto a la factura');
    return;
  }

  for (const item of state.cart) {
    const avail = getAvailableStockForCurrentUser(item.productId);
    if (item.qty > avail) {
      showToast(`Stock insuficiente de ${item.name} (Disponible: ${avail})`);
      return;
    }
    if (item.isWeighted) {
      const availKg = getAvailableKgForCurrentUser(item.productId);
      if (Number(item.kg || 0) <= 0) {
        showToast(`Ingresa el peso en kg de ${item.name}`);
        return;
      }
      if (Number(item.kg) > availKg) {
        showToast(`Kilos insuficientes de ${item.name} (Disponible: ${availKg.toFixed(2)} kg)`);
        return;
      }
    }
  }

  const clientId = $('pos-client-select').value;
  const client = clientId ? state.clients[clientId] : null;
  const method = $('pos-payment-method').value;

  if (method === 'fiado' && !client) {
    showToast('Para vender FIADO debes seleccionar o crear un cliente');
    return;
  }

  const total = state.cart.reduce((acc, i) => acc + getCartItemSubtotal(i), 0);
  const totalCost = state.cart.reduce((acc, i) => acc + getCartItemCostTotal(i), 0);
  const rawCashInput = ($('pos-cash-received').value || '').trim();
  const received = method === 'efectivo'
    ? (rawCashInput !== '' ? Number(rawCashInput) : total)
    : total;

  if (method === 'efectivo' && rawCashInput !== '' && received < total) {
    showToast(`El efectivo recibido (${formatCOP(received)}) es menor al total (${formatCOP(total)})`);
    return;
  }

  const change = method === 'efectivo' ? Math.max(0, received - total) : 0;

  const saleId = genId('sale');
  const sale = {
    id: saleId,
    date: todayISO(),
    time: nowTimeStr(),
    timestamp: Date.now(),
    driverEmail: state.user.email,
    driverName: state.user.name,
    driverRole: state.user.role,
    clientId: client ? client.id : '',
    clientName: client ? client.name : 'Cliente Mostrador',
    clientZone: client ? (client.zone || '') : '',
    items: state.cart.map((i) => ({ ...i })),
    total,
    totalCost,
    method,
    cashReceived: received,
    change,
    note: $('pos-note').value.trim()
  };

  const dKey = emailToKey(state.user.email);
  for (const item of state.cart) {
    if (state.user.role === 'owner') {
      const prod = state.products[item.productId];
      if (prod) {
        prod.stock = Math.max(0, Number(prod.stock) - item.qty);
        if (item.isWeighted) {
          prod.stockKg = Math.max(0, Number((Number(prod.stockKg || 0) - Number(item.kg || 0)).toFixed(2)));
        }
        await dbSetPath(`products/${item.productId}`, prod);
      }
    } else if (state.drivers[dKey]) {
      const currentDriverStock = Number(state.drivers[dKey].stock?.[item.productId] || 0);
      const nextStock = Math.max(0, currentDriverStock - item.qty);
      state.drivers[dKey].stock = state.drivers[dKey].stock || {};
      state.drivers[dKey].stock[item.productId] = nextStock;
      await dbSetPath(`drivers/${dKey}/stock/${item.productId}`, nextStock);

      if (item.isWeighted) {
        const currentDriverKg = Number(state.drivers[dKey].stockKg?.[item.productId] || 0);
        const nextKg = Math.max(0, Number((currentDriverKg - Number(item.kg || 0)).toFixed(2)));
        state.drivers[dKey].stockKg = state.drivers[dKey].stockKg || {};
        state.drivers[dKey].stockKg[item.productId] = nextKg;
        await dbSetPath(`drivers/${dKey}/stockKg/${item.productId}`, nextKg);
      }
    }
  }

  if (method === 'fiado' && client) {
    client.debt = Number(client.debt || 0) + total;
    await dbSetPath(`clients/${client.id}/debt`, client.debt);
  }

  state.sales[saleId] = sale;
  await dbSetPath(`sales/${saleId}`, sale);

  clearPosCart();
  renderAll();
  openReceiptModal(sale, client?.phone || '');
  showToast('¡Venta registrada con éxito!');
};

window.voidSaleById = (saleId) => {
  const sale = state.sales[saleId];
  if (!sale) return;

  openConfirmDialog({
    title: '🚫 Anular Factura de Venta',
    message: `¿Anular la venta de ${sale.clientName} por ${formatCOP(sale.total)}? Se devolverá automáticamente la mercancía al stock y se ajustará el saldo si era fiado.`,
    confirmText: 'Sí, Anular Venta',
    danger: true,
    onConfirm: async () => {
      const sellerRole = sale.driverRole || (sale.driverEmail === state.user.email ? state.user.role : 'driver');
      const dKey = emailToKey(sale.driverEmail);

      for (const item of sale.items || []) {
        if (sellerRole === 'owner' || !state.drivers[dKey]) {
          const prod = state.products[item.productId];
          if (prod) {
            prod.stock = Number(prod.stock || 0) + Number(item.qty || 0);
            if (item.isWeighted) {
              prod.stockKg = Number((Number(prod.stockKg || 0) + Number(item.kg || 0)).toFixed(2));
            }
            await dbSetPath(`products/${item.productId}`, prod);
          }
        } else {
          state.drivers[dKey].stock = state.drivers[dKey].stock || {};
          state.drivers[dKey].stock[item.productId] =
            Number(state.drivers[dKey].stock[item.productId] || 0) + Number(item.qty || 0);
          await dbSetPath(`drivers/${dKey}/stock/${item.productId}`, state.drivers[dKey].stock[item.productId]);

          if (item.isWeighted) {
            state.drivers[dKey].stockKg = state.drivers[dKey].stockKg || {};
            state.drivers[dKey].stockKg[item.productId] = Number(
              (Number(state.drivers[dKey].stockKg[item.productId] || 0) + Number(item.kg || 0)).toFixed(2)
            );
            await dbSetPath(`drivers/${dKey}/stockKg/${item.productId}`, state.drivers[dKey].stockKg[item.productId]);
          }
        }
      }

      if (sale.method === 'fiado' && sale.clientId && state.clients[sale.clientId]) {
        const cli = state.clients[sale.clientId];
        cli.debt = Math.max(0, Number(cli.debt || 0) - Number(sale.total || 0));
        await dbSetPath(`clients/${cli.id}/debt`, cli.debt);
      }

      delete state.sales[saleId];
      await dbRemovePath(`sales/${saleId}`);
      renderAll();
      showToast('Factura anulada y mercancía devuelta al stock');
    }
  });
};

// DEVOLUCIONES
window.openReturnModal = () => {
  const prods = Object.values(state.products);
  if (!prods.length) {
    showToast('No hay productos registrados');
    return;
  }
  $('ret-client').innerHTML =
    '<option value="">Cliente Mostrador</option>' +
    Object.values(state.clients)
      .sort((a, b) => a.name.localeCompare(b.name, 'es'))
      .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}${c.zone ? ` (${escapeHtml(c.zone)})` : ''}</option>`)
      .join('');
  $('ret-product').innerHTML = prods
    .map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${isWeightedProduct(p) ? `${p.unit} + kg` : p.unit})</option>`)
    .join('');
  $('ret-qty').value = '1';
  $('ret-kg').value = '';
  $('ret-reason').value = '';
  prefillReturnPrice();
  openModal('modal-return');
};

window.prefillReturnPrice = () => {
  const pid = $('ret-product').value;
  const qty = Number($('ret-qty').value) || 1;
  const prod = state.products[pid];
  const isWeighted = isWeightedProduct(prod);
  $('ret-qty-label').textContent = isWeighted ? `Unidades (${prod.unit})` : 'Cantidad';
  $('ret-kg-group').classList.toggle('hidden', !isWeighted);
  $('ret-kg').required = isWeighted;
  if (!isWeighted) $('ret-kg').value = '';

  if (prod) {
    const kg = Number($('ret-kg').value) || 0;
    $('ret-amount').value = isWeighted
      ? Math.round((prod.price || 0) * kg)
      : Math.round((prod.price || 0) * qty);
  }
};

window.saveReturn = async (e) => {
  e.preventDefault();
  const clientId = $('ret-client').value;
  const client = clientId ? state.clients[clientId] : null;
  const pid = $('ret-product').value;
  const prod = state.products[pid];
  if (!prod) return;

  const isWeighted = isWeightedProduct(prod);
  const qty = Number($('ret-qty').value) || 0;
  const kg = isWeighted ? (Number($('ret-kg').value) || 0) : 0;
  const amount = Number($('ret-amount').value) || 0;
  const restock = $('ret-restock').value === 'yes';

  let debtDiscounted = 0;
  if (client && Number(client.debt || 0) > 0 && amount > 0) {
    debtDiscounted = Math.min(Number(client.debt), amount);
    client.debt = Math.max(0, Number(client.debt) - debtDiscounted);
    await dbSetPath(`clients/${client.id}/debt`, client.debt);
  }

  const unitCost = Number(prod.cost || 0);
  const recoveredCost = restock
    ? (isWeighted ? Number((kg * unitCost).toFixed(2)) : Number((qty * unitCost).toFixed(2)))
    : 0;

  const retId = genId('ret');
  const retObj = {
    id: retId,
    date: todayISO(),
    time: nowTimeStr(),
    driverEmail: state.user.email,
    driverName: state.user.name,
    clientId: client ? client.id : '',
    clientName: client ? client.name : 'Cliente Mostrador',
    productId: pid,
    productName: prod.name,
    isWeighted,
    qty,
    kg,
    amount,
    debtDiscounted,
    recoveredCost,
    restocked: restock,
    reason: $('ret-reason').value.trim()
  };

  if (restock) {
    if (state.user.role === 'owner') {
      prod.stock = Number(prod.stock || 0) + qty;
      if (isWeighted) {
        prod.stockKg = Number((Number(prod.stockKg || 0) + kg).toFixed(2));
      }
      await dbSetPath(`products/${pid}`, prod);
    } else {
      const dKey = emailToKey(state.user.email);
      if (state.drivers[dKey]) {
        state.drivers[dKey].stock = state.drivers[dKey].stock || {};
        state.drivers[dKey].stock[pid] = Number(state.drivers[dKey].stock[pid] || 0) + qty;
        await dbSetPath(`drivers/${dKey}/stock/${pid}`, state.drivers[dKey].stock[pid]);

        if (isWeighted) {
          state.drivers[dKey].stockKg = state.drivers[dKey].stockKg || {};
          state.drivers[dKey].stockKg[pid] = Number((Number(state.drivers[dKey].stockKg[pid] || 0) + kg).toFixed(2));
          await dbSetPath(`drivers/${dKey}/stockKg/${pid}`, state.drivers[dKey].stockKg[pid]);
        }
      }
    }
  }

  state.returns[retId] = retObj;
  await dbSetPath(`returns/${retId}`, retObj);
  closeModal('modal-return');
  renderAll();
  showToast('Devolución registrada');
};

// ============================================================================
// 10. CLIENTES, PUEBLOS/ZONAS AUTOGUARDADAS, TARIFAS ESPECIALES Y ABONOS
// ============================================================================
function populateClientZoneSelect(selectedZoneName = '') {
  const sel = $('client-zone-select');
  const newInp = $('client-zone-new');
  if (!sel) return;

  const zones = getAllKnownZones();
  const targetKey = normalizeZoneKey(selectedZoneName);

  sel.innerHTML =
    '<option value="">-- Seleccionar Pueblo / Zona --</option>' +
    zones
      .map((z) => `<option value="${escapeHtml(z.name)}" ${z.key === targetKey ? 'selected' : ''}>📍 ${escapeHtml(z.name)}</option>`)
      .join('') +
    '<option value="__NEW__">➕ Agregar nuevo pueblo / zona...</option>';

  if (selectedZoneName && !zones.some((z) => z.key === targetKey)) {
    sel.value = '__NEW__';
    if (newInp) {
      newInp.value = selectedZoneName;
      newInp.classList.remove('hidden');
    }
  } else if (newInp) {
    newInp.value = '';
    newInp.classList.add('hidden');
  }
}

window.handleClientZoneSelectChange = () => {
  const sel = $('client-zone-select');
  const newInp = $('client-zone-new');
  if (!sel || !newInp) return;
  const isNew = sel.value === '__NEW__';
  newInp.classList.toggle('hidden', !isNew);
  newInp.required = isNew;
  if (isNew) {
    newInp.focus();
  } else {
    newInp.value = '';
  }
};

window.openManageZonesModal = () => {
  if ($('new-zone-name-input')) $('new-zone-name-input').value = '';
  renderZonesManagerList();
  openModal('modal-zones');
};

function renderZonesManagerList() {
  const listEl = $('zones-manager-list');
  if (!listEl) return;
  const zones = getAllKnownZones();
  const allClients = Object.values(state.clients);

  listEl.innerHTML = zones.length
    ? zones
        .map((z) => {
          const count = allClients.filter((c) => normalizeZoneKey(c.zone) === z.key).length;
          return `
            <div class="sale-row" style="padding:8px 0;">
              <div>
                <strong>📍 ${escapeHtml(z.name)}</strong>
                <div class="muted" style="font-size:0.8rem;">${count} ${count === 1 ? 'cliente registrado' : 'clientes registrados'}</div>
              </div>
              <div class="btn-group">
                <button type="button" class="btn btn-outline btn-sm" onclick="closeModal('modal-zones'); setClientZoneFilter('${z.key}')">Ver clientes</button>
              </div>
            </div>
          `;
        })
        .join('')
    : '<p class="muted">Aún no hay pueblos o zonas registradas.</p>';
}

window.handleAddZoneFromModal = async (e) => {
  e.preventDefault();
  const inp = $('new-zone-name-input');
  const rawName = (inp?.value || '').trim();
  if (!rawName) return;
  const savedName = await ensureZoneSaved(rawName);
  inp.value = '';
  renderZonesManagerList();
  renderAll();
  showToast(`Pueblo / Zona "${savedName}" guardado`);
};

window.setClientZoneFilter = (zoneKey) => {
  state.selectedClientZoneFilter = zoneKey || 'ALL';
  renderClientsView();
};

window.openQuickClientModal = (clientId = null) => {
  const client = clientId ? state.clients[clientId] : null;
  $('modal-client-title').textContent = client ? 'Editar Cliente' : 'Nuevo Cliente / Tienda';
  $('client-id').value = client ? client.id : '';
  $('client-name').value = client ? client.name : '';

  let defaultZone = client ? (client.zone || '') : '';
  if (!client) {
    const activeView = getActiveViewName();
    const posZoneKey = $('pos-zone-filter')?.value || 'ALL';
    const cliZoneKey = state.selectedClientZoneFilter || 'ALL';
    const activeKey = activeView === 'pos' ? posZoneKey : cliZoneKey;
    if (activeKey && activeKey !== 'ALL' && activeKey !== 'SIN_ZONA') {
      const found = getAllKnownZones().find((z) => z.key === activeKey);
      if (found) defaultZone = found.name;
    }
  }
  populateClientZoneSelect(defaultZone);

  $('client-phone').value = client ? (client.phone || '') : '';

  const prods = Object.values(state.products);
  $('client-custom-prices-list').innerHTML = prods.length
    ? prods
        .map((p) => {
          const val = client?.customPrices?.[p.id] || '';
          const suffix = isWeightedProduct(p) ? '/kg' : '';
          return `
            <div class="form-row mb-8" style="align-items:center;">
              <span class="flex-2" style="font-size:0.84rem;">${escapeHtml(p.name)} (Base: ${formatCOP(p.price)}${suffix})</span>
              <input type="number" class="flex-1 client-custom-price-input" data-pid="${p.id}" value="${val}" placeholder="Tarifa $" />
            </div>
          `;
        })
        .join('')
    : '<p class="muted">Crea productos primero para asignar tarifas especiales.</p>';

  openModal('modal-client');
};

window.saveClient = async (e) => {
  e.preventDefault();
  const id = $('client-id').value || genId('cli');
  const existing = state.clients[id];

  const zoneSel = $('client-zone-select')?.value || '';
  const rawZone = zoneSel === '__NEW__' ? ($('client-zone-new')?.value || '') : zoneSel;
  const resolvedZone = rawZone.trim() ? await ensureZoneSaved(rawZone.trim()) : '';

  const customPrices = {};
  document.querySelectorAll('.client-custom-price-input').forEach((inp) => {
    const val = Number(inp.value);
    if (val > 0) customPrices[inp.dataset.pid] = val;
  });

  const client = {
    id,
    name: $('client-name').value.trim(),
    zone: resolvedZone,
    phone: $('client-phone').value.trim().replace(/\D/g, ''),
    debt: existing ? Number(existing.debt || 0) : 0,
    customPrices
  };

  state.clients[id] = client;
  await dbSetPath(`clients/${id}`, client);
  closeModal('modal-client');
  renderAll();
  showToast(resolvedZone ? `Cliente guardado en ${resolvedZone}` : 'Cliente guardado');
};

window.openAbonoModal = (clientId) => {
  const client = state.clients[clientId];
  if (!client) return;
  $('abono-client-id').value = client.id;
  $('abono-client-info').innerHTML = `<strong>${escapeHtml(client.name)}</strong> — Saldo pendiente: <strong>${formatCOP(client.debt)}</strong>`;
  $('abono-amount').value = client.debt || '';
  openModal('modal-abono');
};

window.saveClientAbono = async (e) => {
  e.preventDefault();
  const clientId = $('abono-client-id').value;
  const client = state.clients[clientId];
  if (!client) return;

  const amount = Number($('abono-amount').value) || 0;
  const method = $('abono-method').value;
  if (amount <= 0) return;

  client.debt = Math.max(0, Number(client.debt || 0) - amount);
  const abonoId = genId('abono');
  const abono = {
    id: abonoId,
    date: todayISO(),
    time: nowTimeStr(),
    driverEmail: state.user.email,
    driverName: state.user.name,
    clientId: client.id,
    clientName: client.name,
    amount,
    method
  };

  state.abonos[abonoId] = abono;
  await dbSetPath(`clients/${client.id}/debt`, client.debt);
  await dbSetPath(`abonos/${abonoId}`, abono);

  closeModal('modal-abono');
  renderAll();
  showToast(`Abono de ${formatCOP(amount)} registrado`);
};

window.sendDebtWhatsApp = (clientId) => {
  const client = state.clients[clientId];
  if (!client) return;
  const phone = client.phone ? `${APP_DEFAULTS.whatsappCountryCode}${client.phone}` : '';
  const msg =
    `Hola *${client.name}*, te saludamos de *${state.companyName}* 🧀.\n` +
    `Te recordamos que a la fecha tienes un saldo pendiente de *${formatCOP(client.debt)}*.\n` +
    `¡Muchas gracias por tu confianza!`;
  const url = `https://wa.me/${phone}?text=${encodeURIComponent(msg)}`;
  window.open(url, '_blank');
};

// ============================================================================
// 11. GASTOS OPERATIVOS
// ============================================================================
window.openExpenseModal = () => {
  $('exp-desc').value = '';
  $('exp-amount').value = '';
  openModal('modal-expense');
};

window.saveExpense = async (e) => {
  e.preventDefault();
  const expId = genId('exp');
  const expense = {
    id: expId,
    date: todayISO(),
    time: nowTimeStr(),
    driverEmail: state.user.email,
    driverName: state.user.name,
    category: $('exp-category').value,
    desc: $('exp-desc').value.trim(),
    amount: Number($('exp-amount').value) || 0
  };
  state.expenses[expId] = expense;
  await dbSetPath(`expenses/${expId}`, expense);
  closeModal('modal-expense');
  renderAll();
  showToast('Gasto registrado');
};

window.deleteExpenseById = (expId) => {
  const ex = state.expenses[expId];
  if (!ex) return;
  openConfirmDialog({
    title: '🗑️ Eliminar Gasto',
    message: `¿Eliminar el gasto "${ex.category} - ${ex.desc}" por ${formatCOP(ex.amount)}?`,
    confirmText: 'Sí, Eliminar',
    danger: true,
    onConfirm: async () => {
      delete state.expenses[expId];
      await dbRemovePath(`expenses/${expId}`);
      renderAll();
      showToast('Gasto eliminado');
    }
  });
};

// ============================================================================
// 12. IMPRESIÓN DE TIRILLA Y CIERRES POR WHATSAPP (DIARIO Y MENSUAL)
// ============================================================================
function buildReceiptText(sale) {
  const line = '--------------------------------';
  const itemsText = (sale.items || [])
    .map((i) =>
      i.isWeighted
        ? `${i.name}\n  ${i.qty} ${i.unit} (${i.kg} kg) x ${formatCOP(i.price)}/kg = ${formatCOP(i.kg * i.price)}`
        : `${i.name}\n  ${i.qty} ${i.unit} x ${formatCOP(i.price)} = ${formatCOP(i.qty * i.price)}`
    )
    .join('\n');

  return [
    state.companyName.toUpperCase(),
    `Fecha: ${sale.date}  Hora: ${sale.time}`,
    `Atendido por: ${sale.driverName}`,
    `Cliente: ${sale.clientName}${sale.clientZone ? ` (${sale.clientZone})` : ''}`,
    line,
    itemsText,
    line,
    `TOTAL A PAGAR: ${formatCOP(sale.total)}`,
    `Forma de pago: ${sale.method.toUpperCase()}`,
    sale.method === 'efectivo' ? `Recibido: ${formatCOP(sale.cashReceived)} | Cambio: ${formatCOP(sale.change)}` : '',
    sale.note ? `Nota: ${sale.note}` : '',
    line,
    '¡Gracias por su compra!'
  ]
    .filter(Boolean)
    .join('\n');
}

window.openReceiptModalById = (saleId) => {
  const sale = state.sales[saleId];
  if (!sale) return;
  const phone = sale.clientId ? (state.clients[sale.clientId]?.phone || '') : '';
  openReceiptModal(sale, phone);
};

function openReceiptModal(sale, clientPhone = '') {
  const text = buildReceiptText(sale);
  state.lastReceiptText = text;
  state.lastReceiptPhone = clientPhone;
  $('receipt-preview-text').textContent = text;
  openModal('modal-receipt');
}

window.printViaRawBT = () => {
  if (!state.lastReceiptText) return;
  const fullPayload = state.lastReceiptText + '\n\n\n';
  const b64 = btoa(unescape(encodeURIComponent(fullPayload)));
  window.location.href = `rawbt:base64,${b64}`;
};

window.printBrowserReceipt = () => {
  document.body.classList.add('printing-receipt');
  const cleanup = () => {
    document.body.classList.remove('printing-receipt');
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  window.print();
};

window.sendReceiptWhatsApp = () => {
  if (!state.lastReceiptText) return;
  const phone = state.lastReceiptPhone ? `${APP_DEFAULTS.whatsappCountryCode}${state.lastReceiptPhone}` : '';
  const msg = '🧾 *COMPROBANTE DE VENTA*\n\n' + state.lastReceiptText;
  window.open(`https://wa.me/${phone}?text=${encodeURIComponent(msg)}`, '_blank');
};

window.sendDailyCloseWhatsApp = () => {
  const selectedDate = $('hoy-date-picker')?.value || todayISO();
  const isOwner = state.user.role === 'owner';
  const myEmail = state.user.email;
  const dKey = emailToKey(myEmail);

  const salesDay = Object.values(state.sales)
    .filter((s) => s.date === selectedDate && (isOwner || s.driverEmail === myEmail))
    .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  const abonosDay = Object.values(state.abonos).filter(
    (a) => a.date === selectedDate && (isOwner || a.driverEmail === myEmail)
  );
  const expDay = Object.values(state.expenses).filter(
    (x) => x.date === selectedDate && (isOwner || x.driverEmail === myEmail)
  );
  const retDay = Object.values(state.returns).filter(
    (r) => r.date === selectedDate && (isOwner || r.driverEmail === myEmail)
  );

  const totalVentas = salesDay.reduce((a, s) => a + Number(s.total || 0), 0);
  const cashVentas = salesDay.filter((s) => s.method === 'efectivo').reduce((a, s) => a + Number(s.total || 0), 0);
  const nequiVentas = salesDay.filter((s) => s.method === 'nequi').reduce((a, s) => a + Number(s.total || 0), 0);
  const fiadoVentas = salesDay.filter((s) => s.method === 'fiado').reduce((a, s) => a + Number(s.total || 0), 0);
  const cashAbonos = abonosDay.filter((x) => x.method === 'efectivo').reduce((a, x) => a + Number(x.amount || 0), 0);
  const nequiAbonos = abonosDay.filter((x) => x.method === 'nequi').reduce((a, x) => a + Number(x.amount || 0), 0);
  const totalGastos = expDay.reduce((a, x) => a + Number(x.amount || 0), 0);
  const totalDevol = retDay.reduce((a, r) => a + Number(r.amount || 0), 0);
  const devolEfectivo = retDay.reduce((a, r) => {
    const settledDebt = Number(r.debtDiscounted || 0);
    return a + Math.max(0, Number(r.amount || 0) - settledDebt);
  }, 0);
  const efectivoNeto = cashVentas + cashAbonos - totalGastos - devolEfectivo;

  const soldByProd = {};
  salesDay.forEach((s) => {
    (s.items || []).forEach((it) => {
      if (!soldByProd[it.productId]) {
        soldByProd[it.productId] = {
          name: it.name,
          unit: it.unit,
          isWeighted: Boolean(it.isWeighted),
          qty: 0,
          kg: 0,
          total: 0
        };
      }
      soldByProd[it.productId].qty += Number(it.qty || 0);
      soldByProd[it.productId].kg += Number(it.kg || 0);
      soldByProd[it.productId].total += it.isWeighted
        ? Number(it.kg || 0) * Number(it.price || 0)
        : Number(it.qty || 0) * Number(it.price || 0);
    });
  });

  const prodSummaryLines = Object.values(soldByProd).length
    ? Object.values(soldByProd)
        .map((p) =>
          p.isWeighted
            ? `• ${p.name}: *${p.qty} ${p.unit} (${p.kg.toFixed(2)} kg)* = ${formatCOP(p.total)}`
            : `• ${p.name}: *${p.qty} ${p.unit}* = ${formatCOP(p.total)}`
        )
        .join('\n')
    : '• Sin productos vendidos';

  const salesDetailLines = salesDay.length
    ? salesDay
        .map((s, idx) => {
          const itemsStr = (s.items || [])
            .map((it) =>
              it.isWeighted
                ? `   - ${it.name}: ${it.qty} ${it.unit} (${it.kg} kg) × ${formatCOP(it.price)}/kg = ${formatCOP(it.kg * it.price)}`
                : `   - ${it.name}: ${it.qty} ${it.unit} × ${formatCOP(it.price)} = ${formatCOP(it.qty * it.price)}`
            )
            .join('\n');
          return `${idx + 1}. *${s.clientName}* (${s.time} · ${s.method.toUpperCase()}) → *${formatCOP(s.total)}*\n${itemsStr}`;
        })
        .join('\n')
    : '• Sin ventas registradas';

  const abonosLines = abonosDay.length
    ? abonosDay
        .map((ab) => `• ${ab.clientName} (${ab.method.toUpperCase()}): *${formatCOP(ab.amount)}*`)
        .join('\n')
    : '';

  const gastosLines = expDay.length
    ? expDay
        .map((ex) => `• ${ex.category} (${ex.desc}): *-${formatCOP(ex.amount)}*`)
        .join('\n')
    : '';

  const devolLines = retDay.length
    ? retDay
        .map((rt) => {
          const cant = rt.isWeighted ? `${rt.qty} ${rt.productName} (${rt.kg} kg)` : `${rt.qty} ${rt.productName}`;
          return `• ${rt.clientName} — ${cant}: *-${formatCOP(rt.amount)}*`;
        })
        .join('\n')
    : '';

  let stockSobranteLines = '';
  if (!isOwner) {
    const drv = state.drivers[dKey] || { stock: {}, stockKg: {} };
    const sobrantes = Object.entries(drv.stock || {})
      .filter(([, q]) => Number(q) > 0)
      .map(([pid, q]) => {
        const p = state.products[pid];
        const kgVal = Number(drv.stockKg?.[pid] || 0);
        return isWeightedProduct(p)
          ? `• ${p?.name || pid}: *${q} ${p?.unit || ''} (${kgVal.toFixed(2)} kg)*`
          : `• ${p?.name || pid}: *${q} ${p?.unit || ''}*`;
      });
    stockSobranteLines = sobrantes.length ? sobrantes.join('\n') : '• Vehículo vacío (0 sobrantes)';
  }

  const sections = [
    `📊 *CONTABILIDAD DIARIA — ${state.companyName.toUpperCase()}*`,
    `📅 Fecha: *${selectedDate}*`,
    `👤 Reporta: *${state.user.name}* (${isOwner ? 'Administrador' : 'Conductor'})`,
    '',
    `💰 *RESUMEN DE PLATA*`,
    `✅ Ventas Totales: *${formatCOP(totalVentas)}* (${salesDay.length} facturas)`,
    `💵 Ventas Efectivo: *${formatCOP(cashVentas)}*`,
    `📱 Ventas Nequi/Transf.: *${formatCOP(nequiVentas)}*`,
    `📝 Ventas Fiadas: *${formatCOP(fiadoVentas)}*`,
    `🤝 Abonos Cobrados: *${formatCOP(cashAbonos + nequiAbonos)}* (Ef: ${formatCOP(cashAbonos)} | Nequi: ${formatCOP(nequiAbonos)})`,
    `💸 Gastos del Día: *-${formatCOP(totalGastos)}*`,
    `↩️ Devoluciones del Día: *-${formatCOP(totalDevol)}*`,
    `🏦 *EFECTIVO NETO A ENTREGAR: ${formatCOP(efectivoNeto)}*`,
    '',
    `📦 *TOTAL MERCANCÍA VENDIDA*`,
    prodSummaryLines,
    '',
    `🧾 *DETALLE DE VENTAS POR CLIENTE*`,
    salesDetailLines
  ];

  if (abonosLines) {
    sections.push('', `💵 *ABONOS COBRADOS*`, abonosLines);
  }
  if (gastosLines) {
    sections.push('', `💸 *DETALLE DE GASTOS*`, gastosLines);
  }
  if (devolLines) {
    sections.push('', `↩️ *DETALLE DE DEVOLUCIONES*`, devolLines);
  }
  if (!isOwner) {
    sections.push('', `🚚 *INVENTARIO SOBRANTE EN VEHÍCULO*`, stockSobranteLines);
  }

  const msg = sections.join('\n');
  const targetPhone = !isOwner && state.ownerPhone ? `${APP_DEFAULTS.whatsappCountryCode}${state.ownerPhone}` : '';
  window.open(`https://wa.me/${targetPhone}?text=${encodeURIComponent(msg)}`, '_blank');
};

function computePeriodAccounting() {
  const isOwner = state.user.role === 'owner';
  const startDate = $('balance-start-date')?.value || '2000-01-01';
  const endDate = $('balance-end-date')?.value || '2099-12-31';
  const driverFilter = isOwner ? ($('balance-driver-filter')?.value || 'ALL') : state.user.email;

  const salesFiltered = Object.values(state.sales).filter(
    (s) => s.date >= startDate && s.date <= endDate && (driverFilter === 'ALL' || s.driverEmail === driverFilter)
  );
  const abonosFiltered = Object.values(state.abonos).filter(
    (a) => a.date >= startDate && a.date <= endDate && (driverFilter === 'ALL' || a.driverEmail === driverFilter)
  );
  const expFiltered = Object.values(state.expenses).filter(
    (e) => e.date >= startDate && e.date <= endDate && (driverFilter === 'ALL' || e.driverEmail === driverFilter)
  );
  const retFiltered = Object.values(state.returns).filter(
    (r) => r.date >= startDate && r.date <= endDate && (driverFilter === 'ALL' || r.driverEmail === driverFilter)
  );
  const purchFiltered = (isOwner && driverFilter === 'ALL')
    ? Object.values(state.purchases).filter((p) => p.date >= startDate && p.date <= endDate)
    : [];

  const cashSales = salesFiltered.filter((s) => s.method === 'efectivo').reduce((a, s) => a + Number(s.total || 0), 0);
  const nequiSales = salesFiltered.filter((s) => s.method === 'nequi').reduce((a, s) => a + Number(s.total || 0), 0);
  const creditSales = salesFiltered.filter((s) => s.method === 'fiado').reduce((a, s) => a + Number(s.total || 0), 0);

  const cashAbonos = abonosFiltered.filter((a) => a.method === 'efectivo').reduce((a, x) => a + Number(x.amount || 0), 0);
  const nequiAbonos = abonosFiltered.filter((a) => a.method === 'nequi').reduce((a, x) => a + Number(x.amount || 0), 0);
  const totalAbonos = cashAbonos + nequiAbonos;

  const salesSum = salesFiltered.reduce((a, s) => a + Number(s.total || 0), 0);
  const grossCogs = salesFiltered.reduce((a, s) => a + Number(s.totalCost || 0), 0);
  const recoveredCogs = retFiltered.reduce((a, r) => a + Number(r.recoveredCost || 0), 0);
  const netCogs = grossCogs - recoveredCogs;

  const expSum = expFiltered.reduce((a, e) => a + Number(e.amount || 0), 0);
  const retSum = retFiltered.reduce((a, r) => a + Number(r.amount || 0), 0);
  const retCashOut = retFiltered.reduce((a, r) => {
    const settledDebt = Number(r.debtDiscounted || 0);
    return a + Math.max(0, Number(r.amount || 0) - settledDebt);
  }, 0);
  const purchSum = purchFiltered.reduce((a, p) => a + Number(p.totalCost || 0), 0);

  const totalCashIn = cashSales + nequiSales + totalAbonos;
  const totalCashOut = purchSum + expSum + retCashOut;
  const netCashFlow = totalCashIn - totalCashOut;
  const netProfit = salesSum - netCogs - expSum - retSum;
  const creditDelta = creditSales - totalAbonos;
  const totalPendingPortfolio = Object.values(state.clients).reduce((a, c) => a + Number(c.debt || 0), 0);

  return {
    isOwner,
    startDate,
    endDate,
    driverFilter,
    salesFiltered,
    abonosFiltered,
    expFiltered,
    retFiltered,
    purchFiltered,
    cashSales,
    nequiSales,
    creditSales,
    cashAbonos,
    nequiAbonos,
    totalAbonos,
    salesSum,
    netCogs,
    expSum,
    retSum,
    retCashOut,
    purchSum,
    totalCashIn,
    totalCashOut,
    netCashFlow,
    netProfit,
    creditDelta,
    totalPendingPortfolio
  };
}

window.sendMonthlyBalanceWhatsApp = () => {
  const m = computePeriodAccounting();
  const filterLabel = m.driverFilter === 'ALL' ? 'Empresa Completa' : m.driverFilter;

  const prodMap = {};
  m.salesFiltered.forEach((s) => {
    (s.items || []).forEach((it) => {
      if (!prodMap[it.productId]) {
        prodMap[it.productId] = {
          name: it.name,
          unit: it.unit,
          isWeighted: Boolean(it.isWeighted),
          qty: 0,
          kg: 0,
          revenue: 0
        };
      }
      prodMap[it.productId].qty += Number(it.qty || 0);
      prodMap[it.productId].kg += Number(it.kg || 0);
      prodMap[it.productId].revenue += it.isWeighted
        ? Number(it.kg || 0) * Number(it.price || 0)
        : Number(it.qty || 0) * Number(it.price || 0);
    });
  });

  const prodLines = Object.values(prodMap).length
    ? Object.values(prodMap)
        .map((p) =>
          p.isWeighted
            ? `• ${p.name}: *${p.qty} ${p.unit} (${p.kg.toFixed(2)} kg)* → ${formatCOP(p.revenue)}`
            : `• ${p.name}: *${p.qty} ${p.unit}* → ${formatCOP(p.revenue)}`
        )
        .join('\n')
    : '• Sin ventas de productos en el periodo';

  const lines = [
    `📑 *BALANCE CONTABLE — ${state.companyName.toUpperCase()}*`,
    `📅 Periodo: *${m.startDate}* al *${m.endDate}*`,
    `🔎 Alcance: *${filterLabel}*`,
    '',
    `🏦 *FLUJO REAL DE PLATA (CAJA)*`,
    `➕ Entradas Reales: *${formatCOP(m.totalCashIn)}*`,
    `   • Ventas Efectivo: ${formatCOP(m.cashSales)}`,
    `   • Ventas Nequi/Transf.: ${formatCOP(m.nequiSales)}`,
    `   • Abonos Cobrados: ${formatCOP(m.totalAbonos)}`,
    `➖ Salidas Reales: *-${formatCOP(m.totalCashOut)}*`,
    m.isOwner && m.driverFilter === 'ALL' ? `   • Compras a Proveedores: -${formatCOP(m.purchSum)}` : '',
    `   • Gastos Operativos: -${formatCOP(m.expSum)}`,
    `   • Devoluciones en Efectivo: -${formatCOP(m.retCashOut)}`,
    `💰 *SALDO NETO DE CAJA: ${formatCOP(m.netCashFlow)}*`,
    ''
  ];

  if (m.isOwner) {
    lines.push(
      `📈 *ESTADO DE RESULTADOS Y CARTERA*`,
      `✅ Ventas Facturadas: *${formatCOP(m.salesSum)}* (${m.salesFiltered.length} facturas)`,
      `🏭 Costo Mercancía Vendida: *-${formatCOP(m.netCogs)}*`,
      `💸 Gastos y Devoluciones: *-${formatCOP(m.expSum + m.retSum)}*`,
      `🏆 *UTILIDAD NETA: ${formatCOP(m.netProfit)}*`,
      `📝 Fiado en Periodo: ${formatCOP(m.creditSales)} | Cobrado: ${formatCOP(m.totalAbonos)}`,
      `📒 Cartera Total Acumulada por Cobrar: *${formatCOP(m.totalPendingPortfolio)}*`,
      ''
    );
  }

  lines.push(`🧀 *RESUMEN POR PRODUCTO*`, prodLines);

  const msg = lines.filter((l, idx, arr) => !(l === '' && arr[idx - 1] === '')).join('\n');
  const targetPhone = !m.isOwner && state.ownerPhone ? `${APP_DEFAULTS.whatsappCountryCode}${state.ownerPhone}` : '';
  window.open(`https://wa.me/${targetPhone}?text=${encodeURIComponent(msg)}`, '_blank');
};

// ============================================================================
// 13. RENDERIZADO DE TODAS LAS VISTAS
// ============================================================================
function renderAll() {
  if (!state.user) return;
  renderSupportTicketsList();
  renderHoyView();
  renderPosView();
  if (state.user.role === 'owner') {
    renderBodegaView();
    renderRutasView();
  }
  renderClientsView();
  renderBalanceView();
}

function renderHoyView() {
  const today = todayISO();
  const picker = $('hoy-date-picker');
  if (picker && !picker.value) picker.value = today;
  const selectedDate = picker?.value || today;
  const isToday = selectedDate === today;

  const isOwner = state.user.role === 'owner';
  const myEmail = state.user.email;
  const myDriverKey = emailToKey(myEmail);

  $('hoy-title').textContent = isOwner
    ? (isToday ? 'Resumen General de Hoy' : 'Contabilidad Diaria')
    : (isToday ? `Mi Ruta Hoy — ${state.user.name}` : `Mi Ruta — ${state.user.name}`);
  $('hoy-date-label').textContent = `Fecha consultada: ${selectedDate}${isToday ? ' (Hoy)' : ''}`;

  const salesDay = Object.values(state.sales).filter(
    (s) => s.date === selectedDate && (isOwner || s.driverEmail === myEmail)
  );
  const abonosDay = Object.values(state.abonos).filter(
    (a) => a.date === selectedDate && (isOwner || a.driverEmail === myEmail)
  );
  const expDay = Object.values(state.expenses).filter(
    (e) => e.date === selectedDate && (isOwner || e.driverEmail === myEmail)
  );
  const retDay = Object.values(state.returns).filter(
    (r) => r.date === selectedDate && (isOwner || r.driverEmail === myEmail)
  );
  const dispDay = Object.values(state.dispatches).filter(
    (d) => d.date === selectedDate && (isOwner || d.driverKey === myDriverKey)
  );

  const totalSales = salesDay.reduce((a, s) => a + Number(s.total || 0), 0);
  const totalCost = salesDay.reduce((a, s) => a + Number(s.totalCost || 0), 0);
  const recoveredCost = retDay.reduce((a, r) => a + Number(r.recoveredCost || 0), 0);
  const cashSales = salesDay.filter((s) => s.method === 'efectivo').reduce((a, s) => a + Number(s.total || 0), 0);
  const nequiSales = salesDay.filter((s) => s.method === 'nequi').reduce((a, s) => a + Number(s.total || 0), 0);
  const creditSales = salesDay.filter((s) => s.method === 'fiado').reduce((a, s) => a + Number(s.total || 0), 0);
  const cashAbonos = abonosDay.filter((a) => a.method === 'efectivo').reduce((a, x) => a + Number(x.amount || 0), 0);
  const nequiAbonos = abonosDay.filter((a) => a.method === 'nequi').reduce((a, x) => a + Number(x.amount || 0), 0);
  const totalExp = expDay.reduce((a, e) => a + Number(e.amount || 0), 0);
  const totalRet = retDay.reduce((a, r) => a + Number(r.amount || 0), 0);
  const devolEfectivo = retDay.reduce((a, r) => {
    const settledDebt = Number(r.debtDiscounted || 0);
    return a + Math.max(0, Number(r.amount || 0) - settledDebt);
  }, 0);
  const grossCash = cashSales + cashAbonos;
  const netCash = grossCash - totalExp - devolEfectivo;
  const netProfit = totalSales - (totalCost - recoveredCost) - totalExp - totalRet;

  $('kpi-sales-total').textContent = formatCOP(totalSales);
  $('kpi-sales-count').textContent = `${salesDay.length} facturas`;
  $('kpi-cash-total').textContent = formatCOP(netCash);
  if ($('kpi-cash-sub')) {
    $('kpi-cash-sub').textContent = `Bruto: ${formatCOP(grossCash)} | Salidas: -${formatCOP(totalExp + devolEfectivo)}`;
  }
  $('kpi-nequi-total').textContent = formatCOP(nequiSales + nequiAbonos);
  $('kpi-credit-total').textContent = formatCOP(creditSales);
  $('kpi-expenses-total').textContent = formatCOP(totalExp + totalRet);
  $('kpi-returns-sub').textContent = `Gastos: ${formatCOP(totalExp)} | Dev: ${formatCOP(totalRet)}`;
  $('kpi-profit-total').textContent = formatCOP(netProfit);

  if (isOwner) {
    const driversArr = Object.entries(state.drivers);
    $('drivers-live-list').innerHTML = driversArr.length
      ? driversArr
          .map(([, drv]) => {
            const drvSales = salesDay.filter((s) => s.driverEmail === drv.email);
            const drvAbonos = abonosDay.filter((a) => a.driverEmail === drv.email);
            const drvExp = expDay.filter((x) => x.driverEmail === drv.email);
            const drvRet = retDay.filter((r) => r.driverEmail === drv.email);

            const drvTotal = drvSales.reduce((a, s) => a + Number(s.total || 0), 0);
            const drvCash = drvSales.filter((s) => s.method === 'efectivo').reduce((a, s) => a + Number(s.total || 0), 0);
            const drvAbonoCash = drvAbonos.filter((a) => a.method === 'efectivo').reduce((a, x) => a + Number(x.amount || 0), 0);
            const drvExpTotal = drvExp.reduce((a, x) => a + Number(x.amount || 0), 0);
            const drvRetCash = drvRet.reduce((a, r) => a + Math.max(0, Number(r.amount || 0) - Number(r.debtDiscounted || 0)), 0);
            const drvNetCash = drvCash + drvAbonoCash - drvExpTotal - drvRetCash;

            const lastSale = [...drvSales].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))[0];
            const stockItems = Object.entries(drv.stock || {})
              .filter(([, q]) => Number(q) > 0)
              .map(([pid, q]) => {
                const p = state.products[pid];
                const kgVal = Number(drv.stockKg?.[pid] || 0);
                const extraKg = isWeightedProduct(p) ? ` (${kgVal.toFixed(2)} kg)` : '';
                return `${p?.name || pid}: <strong>${q} ${p?.unit || ''}${extraKg}</strong>`;
              })
              .join(' · ');

            return `
              <div class="driver-card">
                <div class="card-header">
                  <strong>🚚 ${escapeHtml(drv.name)}</strong>
                  <span class="badge badge-green">Vendió: ${formatCOP(drvTotal)}</span>
                </div>
                <p class="muted">Ventas Ef.: <strong>${formatCOP(drvCash)}</strong> (${drvSales.length} ventas) · Neto a entregar: <strong>${formatCOP(drvNetCash)}</strong></p>
                <p class="muted mt-8">📦 <strong>En vehículo ahora:</strong> ${stockItems || 'Sin carga asignada'}</p>
                <p class="muted mt-8">🕒 Última venta: ${lastSale ? `${lastSale.time} (${escapeHtml(lastSale.clientName)})` : 'Sin ventas en fecha'}</p>
              </div>
            `;
          })
          .join('')
      : '<p class="muted">Aún no se han registrado conductores con tu correo de dueño.</p>';
  } else {
    const drv = state.drivers[myDriverKey] || { stock: {}, stockKg: {} };
    const rows = Object.entries(drv.stock || {})
      .filter(([, q]) => Number(q) > 0)
      .map(([pid, q]) => {
        const p = state.products[pid];
        const isWeighted = isWeightedProduct(p);
        const kgVal = Number(drv.stockKg?.[pid] || 0);
        const dispText = isWeighted ? `${q} ${p?.unit || ''} (${kgVal.toFixed(2)} kg)` : `${q} ${p?.unit || ''}`;
        const priceText = isWeighted ? `${formatCOP(p?.price || 0)} / kg` : formatCOP(p?.price || 0);
        return `<tr><td>${escapeHtml(p?.name || pid)}</td><td><strong>${dispText}</strong></td><td>${priceText}</td></tr>`;
      })
      .join('');
    $('driver-stock-list').innerHTML = rows
      ? `<table><thead><tr><th>Producto</th><th>Disponible en Ruta</th><th>Precio Base</th></tr></thead><tbody>${rows}</tbody></table>`
      : '<p class="muted">No tienes mercancía asignada en tu ruta en este momento.</p>';
  }

  $('daily-goods-title').textContent = isOwner
    ? `📦 Cuadre Diario de Mercancía (${selectedDate})`
    : `📦 Mi Cuadre Diario de Carga y Ventas (${selectedDate})`;

  const prodStats = {};
  const ensureProdStat = (pid, fallbackName = pid) => {
    if (!prodStats[pid]) {
      const p = state.products[pid];
      prodStats[pid] = {
        id: pid,
        name: p?.name || fallbackName,
        unit: p?.unit || 'unid',
        isWeighted: isWeightedProduct(p),
        outQty: 0,
        outKg: 0,
        soldQty: 0,
        soldKg: 0,
        soldMoney: 0,
        retQty: 0,
        retKg: 0
      };
    }
    return prodStats[pid];
  };

  dispDay.forEach((d) => {
    const st = ensureProdStat(d.productId, d.productName);
    st.outQty += Number(d.qty || 0);
    st.outKg += Number(d.kg || 0);
  });

  salesDay.forEach((s) => {
    (s.items || []).forEach((it) => {
      const st = ensureProdStat(it.productId, it.name);
      st.soldQty += Number(it.qty || 0);
      st.soldKg += Number(it.kg || 0);
      st.soldMoney += it.isWeighted
        ? Number(it.kg || 0) * Number(it.price || 0)
        : Number(it.qty || 0) * Number(it.price || 0);
    });
  });

  retDay.forEach((r) => {
    const st = ensureProdStat(r.productId, r.productName);
    st.retQty += Number(r.qty || 0);
    st.retKg += Number(r.kg || 0);
  });

  const statsArr = Object.values(prodStats);
  $('daily-goods-summary-table').innerHTML = statsArr.length
    ? `<table>
        <thead>
          <tr>
            <th>Producto</th>
            <th>${isOwner ? 'Salió a Rutas' : 'Cargado'}</th>
            <th>Vendido</th>
            <th>Devuelto</th>
            <th>Total Vendido ($)</th>
          </tr>
        </thead>
        <tbody>
          ${statsArr
            .map((st) => {
              const outStr = st.isWeighted ? `${st.outQty} ${st.unit} (${st.outKg.toFixed(2)} kg)` : `${st.outQty} ${st.unit}`;
              const soldStr = st.isWeighted ? `${st.soldQty} ${st.unit} (${st.soldKg.toFixed(2)} kg)` : `${st.soldQty} ${st.unit}`;
              const retStr = st.isWeighted ? `${st.retQty} ${st.unit} (${st.retKg.toFixed(2)} kg)` : `${st.retQty} ${st.unit}`;
              return `
                <tr>
                  <td><strong>${escapeHtml(st.name)}</strong></td>
                  <td>${outStr}</td>
                  <td><strong>${soldStr}</strong></td>
                  <td>${retStr}</td>
                  <td><strong>${formatCOP(st.soldMoney)}</strong></td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>`
    : '<p class="muted">No hubo salidas ni ventas de mercancía en esta fecha.</p>';

  $('today-sales-header').textContent = `🧾 Detalle de Ventas del Día (${salesDay.length} facturas — ${selectedDate})`;
  const sortedSales = [...salesDay].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  $('today-sales-list').innerHTML = sortedSales.length
    ? sortedSales
        .map((s) => {
          const badgeClass =
            s.method === 'efectivo' ? 'badge-green' : (s.method === 'fiado' ? 'badge-red' : 'badge-amber');
          const itemsBreakdown = (s.items || [])
            .map((it) => {
              const lineStr = it.isWeighted
                ? `${escapeHtml(it.name)}: <strong>${it.qty} ${it.unit} (${it.kg} kg)</strong> × ${formatCOP(it.price)}/kg = ${formatCOP(it.kg * it.price)}`
                : `${escapeHtml(it.name)}: <strong>${it.qty} ${it.unit}</strong> × ${formatCOP(it.price)} = ${formatCOP(it.qty * it.price)}`;
              return `<div style="font-size:0.82rem; color:#334155; margin-top:2px;">• ${lineStr}</div>`;
            })
            .join('');

          return `
            <div class="sale-row" style="align-items:flex-start;">
              <div style="flex:1;">
                <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                  <strong>${escapeHtml(s.clientName)}</strong>
                  ${s.clientZone ? `<span class="badge badge-amber">📍 ${escapeHtml(s.clientZone)}</span>` : ''}
                  <span class="badge ${badgeClass}">${s.method.toUpperCase()}</span>
                </div>
                <div class="muted">${s.time} · Vendedor: ${escapeHtml(s.driverName)}</div>
                <div class="mt-8">${itemsBreakdown}</div>
                ${s.note ? `<div class="muted" style="font-size:0.78rem; margin-top:4px;">📝 ${escapeHtml(s.note)}</div>` : ''}
              </div>
              <div style="text-align:right; flex-shrink:0;">
                <strong style="font-size:1.05rem;">${formatCOP(s.total)}</strong><br>
                <div class="btn-group mt-8" style="justify-content:flex-end;">
                  <button type="button" class="btn btn-outline btn-sm" onclick="openReceiptModalById('${s.id}')">🧾 Tirilla</button>
                  <button type="button" class="btn btn-danger-soft btn-sm" onclick="voidSaleById('${s.id}')">🚫 Anular</button>
                </div>
              </div>
            </div>
          `;
        })
        .join('')
    : '<p class="muted">No hay ventas registradas en esta fecha.</p>';

  const otherRows = [];
  abonosDay.forEach((ab) => {
    otherRows.push(`
      <div class="sale-row">
        <div>
          <span class="badge badge-green">ABONO</span> <strong>${escapeHtml(ab.clientName)}</strong>
          <div class="muted">${ab.time} · Cobró: ${escapeHtml(ab.driverName)} · ${ab.method.toUpperCase()}</div>
        </div>
        <strong style="color:#16a34a;">+${formatCOP(ab.amount)}</strong>
      </div>
    `);
  });
  expDay.forEach((ex) => {
    otherRows.push(`
      <div class="sale-row">
        <div>
          <span class="badge badge-red">GASTO</span> <strong>${escapeHtml(ex.category)}</strong> — ${escapeHtml(ex.desc)}
          <div class="muted">${ex.time} · Registró: ${escapeHtml(ex.driverName)}</div>
        </div>
        <div style="text-align:right;">
          <strong style="color:#dc2626;">-${formatCOP(ex.amount)}</strong>
          <button type="button" class="btn btn-danger-soft btn-sm" style="margin-left:6px;" onclick="deleteExpenseById('${ex.id}')">✕</button>
        </div>
      </div>
    `);
  });
  retDay.forEach((rt) => {
    const cantStr = rt.isWeighted ? `${rt.qty} (${rt.kg} kg)` : `${rt.qty}`;
    otherRows.push(`
      <div class="sale-row">
        <div>
          <span class="badge badge-amber">DEVOLUCIÓN</span> <strong>${escapeHtml(rt.clientName)}</strong> — ${escapeHtml(rt.productName)} (${cantStr})
          <div class="muted">${rt.time} · ${escapeHtml(rt.reason || 'Sin motivo')} · ${rt.restocked ? 'Reintegrado a stock' : 'Merma'}</div>
        </div>
        <strong style="color:#d97706;">-${formatCOP(rt.amount)}</strong>
      </div>
    `);
  });

  $('today-other-movements-list').innerHTML = otherRows.length
    ? otherRows.join('')
    : '<p class="muted">Sin abonos, gastos ni devoluciones en esta fecha.</p>';
}

function renderPosView() {
  const zones = getAllKnownZones();
  const allClients = Object.values(state.clients).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  const zoneFilterEl = $('pos-zone-filter');
  const prevZoneFilter = zoneFilterEl ? zoneFilterEl.value || 'ALL' : 'ALL';

  if (zoneFilterEl) {
    zoneFilterEl.innerHTML =
      `<option value="ALL">Todas las zonas (${allClients.length})</option>` +
      zones
        .map((z) => {
          const count = allClients.filter((c) => normalizeZoneKey(c.zone) === z.key).length;
          return `<option value="${z.key}" ${z.key === prevZoneFilter ? 'selected' : ''}>📍 ${escapeHtml(z.name)} (${count})</option>`;
        })
        .join('') +
      '<option value="SIN_ZONA" ' + (prevZoneFilter === 'SIN_ZONA' ? 'selected' : '') + '>Sin zona asignada</option>';
  }

  const activeZoneKey = zoneFilterEl ? zoneFilterEl.value : 'ALL';
  const filteredClients = allClients.filter((c) => {
    if (activeZoneKey === 'ALL') return true;
    if (activeZoneKey === 'SIN_ZONA') return !String(c.zone || '').trim();
    return normalizeZoneKey(c.zone) === activeZoneKey;
  });

  const currentClient = $('pos-client-select').value;
  $('pos-client-select').innerHTML =
    '<option value="">Cliente Mostrador / Contado</option>' +
    filteredClients
      .map((c) => `<option value="${c.id}" ${c.id === currentClient ? 'selected' : ''}>${escapeHtml(c.name)} ${c.zone ? `(${escapeHtml(c.zone)})` : ''}</option>`)
      .join('');

  const prods = Object.values(state.products);
  $('pos-products-grid').innerHTML = prods.length
    ? prods
        .map((p) => {
          const isWeighted = isWeightedProduct(p);
          const avail = getAvailableStockForCurrentUser(p.id);
          const availKg = isWeighted ? getAvailableKgForCurrentUser(p.id) : 0;
          const price = getEffectiveUnitPrice(p.id, $('pos-client-select').value);
          const outClass = (avail <= 0 || (isWeighted && availKg <= 0)) ? 'out-of-stock' : '';
          const priceLabel = isWeighted ? `${formatCOP(price)} / kg` : `${formatCOP(price)} / ${p.unit}`;
          const stockLabel = isWeighted
            ? `Disp: ${avail} ${p.unit} (${availKg.toFixed(2)} kg)`
            : `Disp: ${avail} ${p.unit}`;
          return `
            <button type="button" class="pos-prod-btn ${outClass}" onclick="addToPosCart('${p.id}')">
              <strong>${escapeHtml(p.name)}</strong>
              <span class="price-tag">${priceLabel}</span>
              <span class="stock-tag">${stockLabel}</span>
            </button>
          `;
        })
        .join('')
    : '<p class="muted">No hay productos creados en bodega aún.</p>';

  renderPosCart();
}

function renderPosCart() {
  const container = $('pos-cart-items');
  if (!state.cart.length) {
    container.innerHTML = '<p class="muted text-center py-16">Toca un producto para agregarlo a la venta.</p>';
    $('pos-subtotal').textContent = '$0';
    updatePosChange();
    return;
  }

  container.innerHTML = state.cart
    .map((item, idx) => {
      const sub = getCartItemSubtotal(item);
      if (item.isWeighted) {
        return `
          <div class="cart-item" style="flex-wrap:wrap;">
            <div style="flex:1 1 170px;">
              <strong>${escapeHtml(item.name)}</strong>
              <div class="muted">${formatCOP(item.price)}/kg × ${item.kg || 0} kg (${item.qty} ${item.unit}) = <strong>${formatCOP(sub)}</strong></div>
            </div>
            <div class="cart-item-controls" style="flex-wrap:wrap;">
              <div style="display:flex; flex-direction:column; align-items:center;">
                <small class="muted" style="font-size:0.68rem;">Unid.</small>
                <input type="number" class="cart-qty-input" step="1" min="1" value="${item.qty}" onchange="updateCartItemQty(${idx}, this.value)" title="Unidades" />
              </div>
              <div style="display:flex; flex-direction:column; align-items:center;">
                <small class="muted" style="font-size:0.68rem;">Peso (kg)</small>
                <input type="number" class="cart-qty-input" step="0.01" min="0.01" value="${item.kg || ''}" placeholder="0.00" onchange="updateCartItemKg(${idx}, this.value)" title="Peso en kilos" />
              </div>
              <div style="display:flex; flex-direction:column; align-items:center;">
                <small class="muted" style="font-size:0.68rem;">$/kg</small>
                <input type="number" class="cart-qty-input" style="width:74px;" step="100" min="0" value="${item.price}" onchange="updateCartItemPrice(${idx}, this.value)" title="Precio por kilo" />
              </div>
              <button type="button" class="btn btn-danger-soft btn-sm" onclick="removeCartItem(${idx})">✕</button>
            </div>
          </div>
        `;
      }
      return `
        <div class="cart-item" style="flex-wrap:wrap;">
          <div style="flex:1 1 160px;">
            <strong>${escapeHtml(item.name)}</strong>
            <div class="muted">${formatCOP(item.price)} x ${item.qty} ${item.unit} = <strong>${formatCOP(sub)}</strong></div>
          </div>
          <div class="cart-item-controls">
            <div style="display:flex; flex-direction:column; align-items:center;">
              <small class="muted" style="font-size:0.68rem;">Cant.</small>
              <input type="number" class="cart-qty-input" step="0.01" min="0.01" value="${item.qty}" onchange="updateCartItemQty(${idx}, this.value)" title="Cantidad" />
            </div>
            <div style="display:flex; flex-direction:column; align-items:center;">
              <small class="muted" style="font-size:0.68rem;">Precio $</small>
              <input type="number" class="cart-qty-input" style="width:74px;" step="100" min="0" value="${item.price}" onchange="updateCartItemPrice(${idx}, this.value)" title="Precio unitario" />
            </div>
            <button type="button" class="btn btn-danger-soft btn-sm" onclick="removeCartItem(${idx})">✕</button>
          </div>
        </div>
      `;
    })
    .join('');

  const subtotal = state.cart.reduce((acc, i) => acc + getCartItemSubtotal(i), 0);
  $('pos-subtotal').textContent = formatCOP(subtotal);
  updatePosChange();
}

function renderBodegaView() {
  const prods = Object.values(state.products);
  const driversArr = Object.values(state.drivers);

  $('warehouse-products-table').innerHTML = prods.length
    ? `<table>
        <thead>
          <tr>
            <th>Producto</th>
            <th>Bodega</th>
            <th>En Rutas</th>
            <th>Costo</th>
            <th>Precio Venta</th>
            <th>Acción</th>
          </tr>
        </thead>
        <tbody>
          ${prods
            .map((p) => {
              const isWeighted = isWeightedProduct(p);
              const inRoutes = driversArr.reduce((sum, d) => sum + Number(d.stock?.[p.id] || 0), 0);
              const inRoutesKg = isWeighted
                ? driversArr.reduce((sum, d) => sum + Number(d.stockKg?.[p.id] || 0), 0)
                : 0;
              const bodegaCell = isWeighted
                ? `<span class="badge badge-green">${p.stock} ${p.unit}</span><br><small class="muted">${Number(p.stockKg || 0).toFixed(2)} kg</small>`
                : `<span class="badge badge-green">${p.stock} ${p.unit}</span>`;
              const rutasCell = isWeighted
                ? `${inRoutes} ${p.unit}<br><small class="muted">${inRoutesKg.toFixed(2)} kg</small>`
                : `${inRoutes} ${p.unit}`;
              const costCell = isWeighted ? `${formatCOP(p.cost)} / kg` : formatCOP(p.cost);
              const priceCell = isWeighted ? `<strong>${formatCOP(p.price)} / kg</strong>` : `<strong>${formatCOP(p.price)}</strong>`;
              return `
                <tr>
                  <td><strong>${escapeHtml(p.name)}</strong> (${isWeighted ? `${p.unit} + kg` : p.unit})</td>
                  <td>${bodegaCell}</td>
                  <td>${rutasCell}</td>
                  <td>${costCell}</td>
                  <td>${priceCell}</td>
                  <td><button type="button" class="btn btn-outline btn-sm" onclick="openProductModal('${p.id}')">Editar</button></td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>`
    : '<p class="muted">Aún no tienes productos. Toca "+ Nuevo Producto" para empezar.</p>';

  const purchList = Object.values(state.purchases).reverse().slice(0, 15);
  $('purchases-history-list').innerHTML = purchList.length
    ? `<table>
        <thead><tr><th>Fecha</th><th>Proveedor</th><th>Producto</th><th>Cantidad</th><th>Total</th><th>Acción</th></tr></thead>
        <tbody>
          ${purchList
            .map(
              (pu) => `
              <tr>
                <td>${pu.date}</td>
                <td>${escapeHtml(pu.supplier)}</td>
                <td>${escapeHtml(pu.productName)}</td>
                <td>${pu.isWeighted ? `${pu.qty} (${pu.kg} kg)` : pu.qty}</td>
                <td><strong>${formatCOP(pu.totalCost)}</strong></td>
                <td><button type="button" class="btn btn-danger-soft btn-sm" onclick="deletePurchaseById('${pu.id}')">✕</button></td>
              </tr>
            `
            )
            .join('')}
        </tbody>
      </table>`
    : '<p class="muted">Sin compras registradas.</p>';
}

function renderRutasView() {
  const driversEntries = Object.entries(state.drivers);
  const prods = Object.values(state.products);
  const prevProd = $('dispatch-product-select').value;

  $('dispatch-driver-select').innerHTML = driversEntries.length
    ? driversEntries.map(([k, d]) => `<option value="${k}">${escapeHtml(d.name)} (${escapeHtml(d.email)})</option>`).join('')
    : '<option value="">No hay conductores registrados</option>';

  $('dispatch-product-select').innerHTML = prods.length
    ? prods
        .map((p) => {
          const disp = isWeightedProduct(p)
            ? `Disp: ${p.stock} ${p.unit} / ${Number(p.stockKg || 0).toFixed(2)} kg`
            : `Disp: ${p.stock} ${p.unit}`;
          return `<option value="${p.id}" ${p.id === prevProd ? 'selected' : ''}>${escapeHtml(p.name)} (${disp})</option>`;
        })
        .join('')
    : '<option value="">No hay productos en bodega</option>';

  handleDispatchProductChange();

  const today = todayISO();
  $('routes-liquidation-list').innerHTML = driversEntries.length
    ? driversEntries
        .map(([dKey, drv]) => {
          const drvSalesToday = Object.values(state.sales).filter(
            (s) => s.date === today && s.driverEmail === drv.email
          );
          const cashToday = drvSalesToday.filter((s) => s.method === 'efectivo').reduce((a, s) => a + Number(s.total || 0), 0);
          const nequiToday = drvSalesToday.filter((s) => s.method === 'nequi').reduce((a, s) => a + Number(s.total || 0), 0);
          const stockBadges = Object.entries(drv.stock || {})
            .filter(([, q]) => Number(q) > 0)
            .map(([pid, q]) => {
              const p = state.products[pid];
              const kgVal = Number(drv.stockKg?.[pid] || 0);
              const extraKg = isWeightedProduct(p) ? ` (${kgVal.toFixed(2)} kg)` : '';
              return `<span class="badge badge-amber">${escapeHtml(p?.name || pid)}: ${q}${extraKg}</span>`;
            })
            .join(' ');

          return `
            <div class="driver-card">
              <h4>🚚 ${escapeHtml(drv.name)}</h4>
              <p class="muted">${escapeHtml(drv.email)}</p>
              <p class="mt-8"><strong>Sobrante en vehículo:</strong><br>${stockBadges || '<span class="muted">Vehículo vacío</span>'}</p>
              <p class="mt-8">💵 Efectivo hoy: <strong>${formatCOP(cashToday)}</strong> | 📱 Nequi hoy: <strong>${formatCOP(nequiToday)}</strong></p>
              <button type="button" class="btn btn-outline btn-block btn-sm mt-12" onclick="liquidateDriverRoute('${dKey}')">🔄 Liquidar Ruta y Reintegrar Sobrantes</button>
            </div>
          `;
        })
        .join('')
    : '<p class="muted">Pide a tus conductores que creen cuenta como "Conductor" usando tu correo de dueño.</p>';

  const disps = Object.values(state.dispatches).reverse().slice(0, 15);
  $('dispatch-history-list').innerHTML = disps.length
    ? `<table>
        <thead><tr><th>Fecha / Hora</th><th>Conductor</th><th>Producto</th><th>Cantidad</th></tr></thead>
        <tbody>
          ${disps
            .map(
              (d) =>
                `<tr><td>${d.date} ${d.time}</td><td>${escapeHtml(d.driverName)}</td><td>${escapeHtml(d.productName)}</td><td><strong>${d.isWeighted ? `${d.qty} (${d.kg} kg)` : d.qty}</strong></td></tr>`
            )
            .join('')}
        </tbody>
      </table>`
    : '<p class="muted">Sin despachos registrados.</p>';
}

function renderClientCardHtml(c) {
  const hasDebt = Number(c.debt || 0) > 0;
  return `
    <div class="client-card">
      <div class="card-header">
        <strong>${escapeHtml(c.name)}</strong>
        <span class="badge ${hasDebt ? 'badge-red' : 'badge-green'}">${hasDebt ? `Debe: ${formatCOP(c.debt)}` : 'Al día'}</span>
      </div>
      <p class="muted">📍 Pueblo / Zona: <strong>${escapeHtml(c.zone || 'Sin zona')}</strong> · 📞 ${escapeHtml(c.phone || 'Sin tel.')}</p>
      <div class="btn-group mt-12">
        ${hasDebt ? `<button type="button" class="btn btn-primary btn-sm" onclick="openAbonoModal('${c.id}')">💵 Abonar</button>` : ''}
        ${hasDebt ? `<button type="button" class="btn btn-whatsapp btn-sm" onclick="sendDebtWhatsApp('${c.id}')">📲 Cobrar</button>` : ''}
        <button type="button" class="btn btn-outline btn-sm" onclick="openQuickClientModal('${c.id}')">✏️ Editar</button>
      </div>
    </div>
  `;
}

function renderClientsView() {
  const query = ($('clients-search-input')?.value || '').trim().toLowerCase();
  const allClients = Object.values(state.clients).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  const totalDebt = allClients.reduce((a, c) => a + Number(c.debt || 0), 0);
  const debtorsCount = allClients.filter((c) => Number(c.debt || 0) > 0).length;

  $('clients-total-debt').textContent = formatCOP(totalDebt);
  $('clients-debtors-count').textContent = `${debtorsCount} clientes con saldo`;

  const zones = getAllKnownZones();
  const activeFilter = state.selectedClientZoneFilter || 'ALL';

  const zoneFilterSelect = $('clients-zone-filter');
  if (zoneFilterSelect) {
    zoneFilterSelect.innerHTML =
      `<option value="ALL">📍 Todos los Pueblos / Zonas (${allClients.length})</option>` +
      zones
        .map((z) => {
          const cnt = allClients.filter((c) => normalizeZoneKey(c.zone) === z.key).length;
          return `<option value="${z.key}" ${activeFilter === z.key ? 'selected' : ''}>📍 ${escapeHtml(z.name)} (${cnt})</option>`;
        })
        .join('') +
      `<option value="SIN_ZONA" ${activeFilter === 'SIN_ZONA' ? 'selected' : ''}>Sin zona asignada</option>`;
  }

  const pillsEl = $('clients-zone-pills');
  if (pillsEl) {
    const sinZonaCount = allClients.filter((c) => !String(c.zone || '').trim()).length;
    pillsEl.innerHTML =
      `<button type="button" class="btn ${activeFilter === 'ALL' ? 'btn-primary' : 'btn-outline'} btn-sm" onclick="setClientZoneFilter('ALL')">Todos (${allClients.length})</button>` +
      zones
        .map((z) => {
          const cnt = allClients.filter((c) => normalizeZoneKey(c.zone) === z.key).length;
          const isAct = activeFilter === z.key;
          return `<button type="button" class="btn ${isAct ? 'btn-primary' : 'btn-outline'} btn-sm" onclick="setClientZoneFilter('${z.key}')">📍 ${escapeHtml(z.name)} (${cnt})</button>`;
        })
        .join('') +
      (sinZonaCount > 0
        ? `<button type="button" class="btn ${activeFilter === 'SIN_ZONA' ? 'btn-primary' : 'btn-outline'} btn-sm" onclick="setClientZoneFilter('SIN_ZONA')">Sin zona (${sinZonaCount})</button>`
        : '');
  }

  const filtered = allClients.filter((c) => {
    const matchesText =
      c.name.toLowerCase().includes(query) || (c.zone || '').toLowerCase().includes(query);
    if (!matchesText) return false;
    if (activeFilter === 'ALL') return true;
    if (activeFilter === 'SIN_ZONA') return !String(c.zone || '').trim();
    return normalizeZoneKey(c.zone) === activeFilter;
  });

  if (!filtered.length) {
    $('clients-list').innerHTML = '<p class="muted">No se encontraron clientes en esta zona o búsqueda.</p>';
    return;
  }

  if (activeFilter !== 'ALL') {
    $('clients-list').innerHTML = `<div class="clients-grid">${filtered.map(renderClientCardHtml).join('')}</div>`;
    return;
  }

  const groups = new Map();
  filtered.forEach((c) => {
    const zName = String(c.zone || '').trim() || 'Sin pueblo / zona asignada';
    const zKey = normalizeZoneKey(zName) || 'sin_zona';
    if (!groups.has(zKey)) {
      groups.set(zKey, { name: zName, clients: [], debtSum: 0 });
    }
    const g = groups.get(zKey);
    g.clients.push(c);
    g.debtSum += Number(c.debt || 0);
  });

  const sortedGroups = Array.from(groups.values()).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  $('clients-list').innerHTML = sortedGroups
    .map(
      (g) => `
      <div class="mb-16" style="border: 1px solid #e2e8f0; border-radius: 12px; padding: 12px; background: #f8fafc;">
        <div class="card-header mb-12" style="border-bottom: 1px solid #e2e8f0; padding-bottom: 8px;">
          <div>
            <strong style="font-size: 1.02rem;">📍 ${escapeHtml(g.name)}</strong>
            <span class="badge badge-green" style="margin-left: 6px;">${g.clients.length} ${g.clients.length === 1 ? 'cliente' : 'clientes'}</span>
          </div>
          <span class="badge ${g.debtSum > 0 ? 'badge-amber' : 'badge-green'}">Cartera zona: ${formatCOP(g.debtSum)}</span>
        </div>
        <div class="clients-grid">
          ${g.clients.map(renderClientCardHtml).join('')}
        </div>
      </div>
    `
    )
    .join('');
}

function renderBalanceView() {
  const isOwner = state.user.role === 'owner';

  if (isOwner) {
    const filterEl = $('balance-driver-filter');
    const prevVal = filterEl.value || 'ALL';
    const driverList = Object.values(state.drivers);
    const validValues = new Set(['ALL', state.user.email, ...driverList.map((d) => d.email)]);

    const options =
      '<option value="ALL">Todos (Empresa Completa)</option>' +
      `<option value="${escapeHtml(state.user.email)}">${escapeHtml(state.user.name)} (Bodega / Dueño)</option>` +
      driverList
        .map((d) => `<option value="${escapeHtml(d.email)}">🚚 ${escapeHtml(d.name)}</option>`)
        .join('');
    filterEl.innerHTML = options;
    filterEl.value = validValues.has(prevVal) ? prevVal : 'ALL';
  }

  const m = computePeriodAccounting();

  $('bal-cash-in').textContent = formatCOP(m.totalCashIn);
  $('bal-cash-in-sub').textContent = `Ef: ${formatCOP(m.cashSales)} · Nequi: ${formatCOP(m.nequiSales)} · Abonos: ${formatCOP(m.totalAbonos)}`;
  $('bal-purchases-out').textContent = formatCOP(m.purchSum);
  $('bal-purchases-count').textContent = `${m.purchFiltered.length} compras a proveedores`;
  $('bal-ops-out').textContent = formatCOP(m.expSum + m.retCashOut);
  $('bal-ops-out-sub').textContent = `Gastos: ${formatCOP(m.expSum)} · Dev. Ef: ${formatCOP(m.retCashOut)}`;
  $('bal-net-cash').textContent = formatCOP(m.netCashFlow);

  if (isOwner) {
    $('bal-sales').textContent = formatCOP(m.salesSum);
    $('bal-sales-count').textContent = `${m.salesFiltered.length} facturas`;
    $('bal-cogs').textContent = formatCOP(m.netCogs);
    const deltaSign = m.creditDelta > 0 ? '+' : '';
    $('bal-credit-delta').textContent = `${deltaSign}${formatCOP(m.creditDelta)}`;
    $('bal-credit-sub').textContent = `Fiado: ${formatCOP(m.creditSales)} · Cobrado: ${formatCOP(m.totalAbonos)}`;
    $('bal-net-profit').textContent = formatCOP(m.netProfit);

    const staffList = [
      { email: state.user.email, name: `${state.user.name} (Bodega / Dueño)` },
      ...Object.values(state.drivers).map((d) => ({ email: d.email, name: `🚚 ${d.name}` }))
    ];

    $('balance-drivers-table').innerHTML = `<table>
      <thead>
        <tr>
          <th>Responsable / Ruta</th>
          <th>Ventas</th>
          <th>Efectivo</th>
          <th>Nequi</th>
          <th>Fiado</th>
          <th>Abonos</th>
          <th>Gastos</th>
          <th>Neto Ruta</th>
        </tr>
      </thead>
      <tbody>
        ${staffList
          .map((st) => {
            const dSales = m.salesFiltered.filter((s) => s.driverEmail === st.email);
            const dAbonos = m.abonosFiltered.filter((a) => a.driverEmail === st.email);
            const dExp = m.expFiltered.filter((e) => e.driverEmail === st.email);
            const dRet = m.retFiltered.filter((r) => r.driverEmail === st.email);

            const vTot = dSales.reduce((a, s) => a + Number(s.total || 0), 0);
            const vCash = dSales.filter((s) => s.method === 'efectivo').reduce((a, s) => a + Number(s.total || 0), 0);
            const vNequi = dSales.filter((s) => s.method === 'nequi').reduce((a, s) => a + Number(s.total || 0), 0);
            const vCred = dSales.filter((s) => s.method === 'fiado').reduce((a, s) => a + Number(s.total || 0), 0);
            const abTot = dAbonos.reduce((a, x) => a + Number(x.amount || 0), 0);
            const abCash = dAbonos.filter((x) => x.method === 'efectivo').reduce((a, x) => a + Number(x.amount || 0), 0);
            const exTot = dExp.reduce((a, e) => a + Number(e.amount || 0), 0);
            const retCash = dRet.reduce((a, r) => a + Math.max(0, Number(r.amount || 0) - Number(r.debtDiscounted || 0)), 0);
            const netRouteCash = vCash + abCash - exTot - retCash;

            return `
              <tr>
                <td><strong>${escapeHtml(st.name)}</strong></td>
                <td><strong>${formatCOP(vTot)}</strong></td>
                <td>${formatCOP(vCash)}</td>
                <td>${formatCOP(vNequi)}</td>
                <td>${formatCOP(vCred)}</td>
                <td>${formatCOP(abTot)}</td>
                <td>${formatCOP(exTot)}</td>
                <td><strong>${formatCOP(netRouteCash)}</strong></td>
              </tr>
            `;
          })
          .join('')}
      </tbody>
    </table>`;
  }

  const prodStats = {};
  m.salesFiltered.forEach((s) => {
    (s.items || []).forEach((it) => {
      if (!prodStats[it.productId]) {
        prodStats[it.productId] = {
          name: it.name,
          unit: it.unit,
          isWeighted: Boolean(it.isWeighted),
          qty: 0,
          kg: 0,
          revenue: 0,
          cost: 0
        };
      }
      prodStats[it.productId].qty += Number(it.qty || 0);
      prodStats[it.productId].kg += Number(it.kg || 0);
      prodStats[it.productId].revenue += it.isWeighted
        ? Number(it.kg || 0) * Number(it.price || 0)
        : Number(it.qty || 0) * Number(it.price || 0);
      prodStats[it.productId].cost += it.isWeighted
        ? Number(it.kg || 0) * Number(it.cost || 0)
        : Number(it.qty || 0) * Number(it.cost || 0);
    });
  });

  const prodRows = Object.values(prodStats);
  $('balance-products-table').innerHTML = prodRows.length
    ? `<table>
        <thead>
          <tr>
            <th>Producto</th>
            <th>Cantidad Vendida</th>
            <th>Total Vendido</th>
            ${isOwner ? '<th>Costo</th><th>Margen Bruto</th>' : ''}
          </tr>
        </thead>
        <tbody>
          ${prodRows
            .map((p) => {
              const qtyLabel = p.isWeighted ? `${p.qty} ${p.unit} (${p.kg.toFixed(2)} kg)` : `${p.qty} ${p.unit}`;
              const margin = p.revenue - p.cost;
              return `
                <tr>
                  <td><strong>${escapeHtml(p.name)}</strong></td>
                  <td>${qtyLabel}</td>
                  <td><strong>${formatCOP(p.revenue)}</strong></td>
                  ${isOwner ? `<td>${formatCOP(p.cost)}</td><td><strong>${formatCOP(margin)}</strong></td>` : ''}
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>`
    : '<p class="muted">Sin ventas de productos en este rango de fechas.</p>';

  const visibleExpenses = [...m.expFiltered].reverse();
  $('expenses-list').innerHTML = visibleExpenses.length
    ? `<table>
        <thead><tr><th>Fecha</th><th>Responsable</th><th>Categoría</th><th>Detalle</th><th>Monto</th><th>Acción</th></tr></thead>
        <tbody>
          ${visibleExpenses
            .map(
              (ex) => `
              <tr>
                <td>${ex.date}</td>
                <td>${escapeHtml(ex.driverName)}</td>
                <td>${escapeHtml(ex.category)}</td>
                <td>${escapeHtml(ex.desc)}</td>
                <td><strong>${formatCOP(ex.amount)}</strong></td>
                <td><button type="button" class="btn btn-danger-soft btn-sm" onclick="deleteExpenseById('${ex.id}')">✕</button></td>
              </tr>
            `
            )
            .join('')}
        </tbody>
      </table>`
    : '<p class="muted">No hay gastos registrados en este periodo.</p>';
}

// ============================================================================
// 14. INSTALACIÓN PWA MULTIPLATAFORMA Y ACTUALIZACIÓN DE VERSIÓN
// ============================================================================
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  state.deferredInstallPrompt = e;
});

window.handleInstallClick = async () => {
  if (state.deferredInstallPrompt) {
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
  } else {
    openModal('modal-install-help');
  }
};

window.openInstallHelpModal = () => {
  openModal('modal-install-help');
};

window.applyAppUpdate = () => {
  if (state.pendingSwWorker) {
    state.pendingSwWorker.postMessage({ type: 'SKIP_WAITING' });
  } else {
    window.location.reload();
  }
};

// ============================================================================
// 15. ARRANQUE INICIAL Y SERVICE WORKER
// ============================================================================
if ('serviceWorker' in navigator) {
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  });

  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js');
      if (reg.waiting) {
        state.pendingSwWorker = reg.waiting;
        $('update-available-banner')?.classList.remove('hidden');
      }
      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            state.pendingSwWorker = newWorker;
            $('update-available-banner')?.classList.remove('hidden');
          }
        });
      });
    } catch (err) {
      console.warn('SW error:', err);
    }
  });
}

window.addEventListener('online', () => {
  const b = $('sync-status-badge');
  if (b) {
    b.textContent = '● En línea';
    b.className = 'sync-badge online';
  }
});

window.addEventListener('offline', () => {
  const b = $('sync-status-badge');
  if (b) {
    b.textContent = '● Sin señal (Local)';
    b.className = 'sync-badge offline';
  }
});

if (!isFirebaseConfigured) {
  $('firebase-warning-banner').classList.remove('hidden');
  const savedDemo = localStorage.getItem('rutalactea_demo_user');
  if (savedDemo) {
    startSession(JSON.parse(savedDemo));
  }
} else {
  onAuthStateChanged(auth, async (fbUser) => {
    if (isRegistering) return;
    if (!fbUser) {
      $('app-shell').classList.add('hidden');
      $('auth-screen').classList.remove('hidden');
      return;
    }
    try {
      const profile = await resolveOrRecoverUserProfile(fbUser);
      if (profile && (!state.user || state.user.uid !== profile.uid)) {
        startSession(profile);
      }
    } catch (err) {
      console.error('Error recuperando perfil:', err);
    }
  });
}

window.renderHoyView = renderHoyView;
window.renderClientsView = renderClientsView;
window.renderBalanceView = renderBalanceView;