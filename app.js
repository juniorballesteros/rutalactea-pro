import { firebaseConfig, APP_DEFAULTS } from './firebase-config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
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
  products: {},
  drivers: {},
  clients: {},
  sales: {},
  purchases: {},
  dispatches: {},
  returns: {},
  expenses: {},
  abonos: {},
  cart: [],
  lastReceiptText: '',
  lastReceiptPhone: '',
  deferredInstallPrompt: null,
  activeListeners: []
};

// ============================================================================
// 3. UTILIDADES GENERALES
// ============================================================================
const $ = (id) => document.getElementById(id);

function emailToKey(email) {
  return String(email || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
}

function todayISO() {
  const d = new Date();
  const offset = d.getTimezoneOffset();
  const local = new Date(d.getTime() - offset * 60000);
  return local.toISOString().split('T')[0];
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
      products: state.products,
      drivers: state.drivers,
      clients: state.clients,
      sales: state.sales,
      purchases: state.purchases,
      dispatches: state.dispatches,
      returns: state.returns,
      expenses: state.expenses,
      abonos: state.abonos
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
    state.products = data.products || {};
    state.drivers = data.drivers || {};
    state.clients = data.clients || {};
    state.sales = data.sales || {};
    state.purchases = data.purchases || {};
    state.dispatches = data.dispatches || {};
    state.returns = data.returns || {};
    state.expenses = data.expenses || {};
    state.abonos = data.abonos || {};
  } catch (e) {
    console.warn('Error leyendo caché local:', e);
  }
}

async function dbSetPath(subPath, value) {
  saveLocalCache();
  if (!isFirebaseConfigured || !db || !state.workspaceId) return;
  await set(ref(db, `workspaces/${state.workspaceId}/${subPath}`), value);
}

async function dbUpdatePath(subPath, updatesObj) {
  saveLocalCache();
  if (!isFirebaseConfigured || !db || !state.workspaceId) return;
  await update(ref(db, `workspaces/${state.workspaceId}/${subPath}`), updatesObj);
}

async function dbRemovePath(subPath) {
  saveLocalCache();
  if (!isFirebaseConfigured || !db || !state.workspaceId) return;
  await remove(ref(db, `workspaces/${state.workspaceId}/${subPath}`));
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
    state.products = data.products || {};
    state.drivers = data.drivers || {};
    state.clients = data.clients || {};
    state.sales = data.sales || {};
    state.purchases = data.purchases || {};
    state.dispatches = data.dispatches || {};
    state.returns = data.returns || {};
    state.expenses = data.expenses || {};
    state.abonos = data.abonos || {};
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
  $('reg-owner-email-group').classList.toggle('hidden', role !== 'driver');
};

window.handleRegister = async (e) => {
  e.preventDefault();
  const role = $('reg-role').value;
  const name = $('reg-name').value.trim();
  const email = $('reg-email').value.trim().toLowerCase();
  const password = $('reg-password').value;
  const companyInput = $('reg-company').value.trim();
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
        ownerName: name
      });
    } else {
      const dKey = emailToKey(email);
      await update(ref(db, `workspaces/${workspaceId}/drivers/${dKey}`), {
        uid,
        email,
        name
      });
    }

    if (!state.user) {
      startSession(userProfile);
    }
    showToast('¡Registro exitoso!');
  } catch (err) {
    console.error(err);
    showToast('Error al registrar: ' + (err.message || 'Verifica tus datos'));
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
    await signInWithEmailAndPassword(auth, email, password);
    showToast('Bienvenido de nuevo');
  } catch (err) {
    console.error(err);
    showToast('Correo o contraseña incorrectos');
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
  $('balance-filter-card').classList.toggle('hidden', !isOwner);
  $('pos-stock-source-label').textContent = isOwner
    ? 'Descuenta de: Bodega General'
    : `Descuenta de: Mi Inventario en Ruta (${profile.name})`;

  const today = todayISO();
  $('balance-start-date').value = today.slice(0, 8) + '01';
  $('balance-end-date').value = today;

  attachWorkspaceListeners();
  switchView('hoy');
}

// ============================================================================
// 6. NAVEGACIÓN ENTRE VISTAS Y MODALES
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

window.liquidateDriverRoute = async (dKey) => {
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
};

// ============================================================================
// 9. PUNTO DE VENTA (POS) Y DEVOLUCIONES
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

  const existing = state.cart.find((i) => i.productId === productId);
  const currentQty = existing ? existing.qty : 0;

  if (currentQty + 1 > avail || (isWeighted && availKg <= 0)) {
    showToast(
      isWeighted
        ? `Stock máximo disponible: ${avail} ${prod.unit} (${availKg.toFixed(2)} kg)`
        : `Stock máximo disponible: ${avail} ${prod.unit}`
    );
    return;
  }

  if (existing) {
    existing.qty = Number((existing.qty + 1).toFixed(2));
  } else {
    state.cart.push({
      productId,
      name: prod.name,
      unit: prod.unit,
      isWeighted,
      qty: 1,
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
  const received = method === 'efectivo' ? (Number($('pos-cash-received').value) || total) : total;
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
      .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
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

  if (client && Number(client.debt || 0) > 0 && amount > 0) {
    client.debt = Math.max(0, Number(client.debt) - amount);
    await dbSetPath(`clients/${client.id}/debt`, client.debt);
  }

  state.returns[retId] = retObj;
  await dbSetPath(`returns/${retId}`, retObj);
  closeModal('modal-return');
  renderAll();
  showToast('Devolución registrada');
};

// ============================================================================
// 10. CLIENTES, TARIFAS ESPECIALES, ABONOS Y COBRO WHATSAPP
// ============================================================================
window.openQuickClientModal = (clientId = null) => {
  const client = clientId ? state.clients[clientId] : null;
  $('modal-client-title').textContent = client ? 'Editar Cliente' : 'Nuevo Cliente / Tienda';
  $('client-id').value = client ? client.id : '';
  $('client-name').value = client ? client.name : '';
  $('client-zone').value = client ? (client.zone || '') : '';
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
  const customPrices = {};
  document.querySelectorAll('.client-custom-price-input').forEach((inp) => {
    const val = Number(inp.value);
    if (val > 0) customPrices[inp.dataset.pid] = val;
  });

  const client = {
    id,
    name: $('client-name').value.trim(),
    zone: $('client-zone').value.trim(),
    phone: $('client-phone').value.trim().replace(/\D/g, ''),
    debt: existing ? Number(existing.debt || 0) : 0,
    customPrices
  };

  state.clients[id] = client;
  await dbSetPath(`clients/${id}`, client);
  closeModal('modal-client');
  renderAll();
  showToast('Cliente guardado');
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

// ============================================================================
// 12. IMPRESIÓN DE TIRILLA (RAWBT ANDROID + IPHONE AIRPRINT + WHATSAPP)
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
    `Cliente: ${sale.clientName}`,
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
  window.print();
};

window.sendReceiptWhatsApp = () => {
  if (!state.lastReceiptText) return;
  const phone = state.lastReceiptPhone ? `${APP_DEFAULTS.whatsappCountryCode}${state.lastReceiptPhone}` : '';
  const msg = '🧾 *COMPROBANTE DE VENTA*\n\n' + state.lastReceiptText;
  window.open(`https://wa.me/${phone}?text=${encodeURIComponent(msg)}`, '_blank');
};

window.sendDailyCloseWhatsApp = () => {
  const today = todayISO();
  const isOwner = state.user.role === 'owner';
  const myEmail = state.user.email;

  const salesToday = Object.values(state.sales).filter(
    (s) => s.date === today && (isOwner || s.driverEmail === myEmail)
  );
  const abonosToday = Object.values(state.abonos).filter(
    (a) => a.date === today && (isOwner || a.driverEmail === myEmail)
  );
  const expToday = Object.values(state.expenses).filter(
    (x) => x.date === today && (isOwner || x.driverEmail === myEmail)
  );

  const totalVentas = salesToday.reduce((a, s) => a + Number(s.total || 0), 0);
  const cashVentas = salesToday.filter((s) => s.method === 'efectivo').reduce((a, s) => a + Number(s.total || 0), 0);
  const nequiVentas = salesToday.filter((s) => s.method === 'nequi').reduce((a, s) => a + Number(s.total || 0), 0);
  const fiadoVentas = salesToday.filter((s) => s.method === 'fiado').reduce((a, s) => a + Number(s.total || 0), 0);
  const cashAbonos = abonosToday.filter((x) => x.method === 'efectivo').reduce((a, x) => a + Number(x.amount || 0), 0);
  const nequiAbonos = abonosToday.filter((x) => x.method === 'nequi').reduce((a, x) => a + Number(x.amount || 0), 0);
  const totalGastos = expToday.reduce((a, x) => a + Number(x.amount || 0), 0);

  const msg =
    `📊 *CIERRE DIARIO - ${state.companyName}*\n` +
    `📅 Fecha: ${today}\n` +
    `👤 Reporta: ${state.user.name}\n\n` +
    `✅ Ventas Totales: *${formatCOP(totalVentas)}* (${salesToday.length} facturas)\n` +
    `💵 Efectivo (Ventas + Abonos): *${formatCOP(cashVentas + cashAbonos)}*\n` +
    `📱 Nequi/Transf.: *${formatCOP(nequiVentas + nequiAbonos)}*\n` +
    `📝 Fiado Hoy: *${formatCOP(fiadoVentas)}*\n` +
    `💸 Gastos Hoy: *${formatCOP(totalGastos)}*\n` +
    `💰 *Efectivo Neto a Entregar: ${formatCOP(cashVentas + cashAbonos - totalGastos)}*`;

  window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
};

// ============================================================================
// 13. RENDERIZADO DE TODAS LAS VISTAS
// ============================================================================
function renderAll() {
  if (!state.user) return;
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
  const isOwner = state.user.role === 'owner';
  const myEmail = state.user.email;

  $('hoy-title').textContent = isOwner ? 'Resumen General de Hoy' : `Mi Ruta Hoy — ${state.user.name}`;
  $('hoy-date-label').textContent = `Fecha: ${today}`;

  const salesToday = Object.values(state.sales).filter(
    (s) => s.date === today && (isOwner || s.driverEmail === myEmail)
  );
  const abonosToday = Object.values(state.abonos).filter(
    (a) => a.date === today && (isOwner || a.driverEmail === myEmail)
  );
  const expToday = Object.values(state.expenses).filter(
    (e) => e.date === today && (isOwner || e.driverEmail === myEmail)
  );
  const retToday = Object.values(state.returns).filter(
    (r) => r.date === today && (isOwner || r.driverEmail === myEmail)
  );

  const totalSales = salesToday.reduce((a, s) => a + Number(s.total || 0), 0);
  const totalCost = salesToday.reduce((a, s) => a + Number(s.totalCost || 0), 0);
  const cashSales = salesToday.filter((s) => s.method === 'efectivo').reduce((a, s) => a + Number(s.total || 0), 0);
  const nequiSales = salesToday.filter((s) => s.method === 'nequi').reduce((a, s) => a + Number(s.total || 0), 0);
  const creditSales = salesToday.filter((s) => s.method === 'fiado').reduce((a, s) => a + Number(s.total || 0), 0);
  const cashAbonos = abonosToday.filter((a) => a.method === 'efectivo').reduce((a, x) => a + Number(x.amount || 0), 0);
  const nequiAbonos = abonosToday.filter((a) => a.method === 'nequi').reduce((a, x) => a + Number(x.amount || 0), 0);
  const totalExp = expToday.reduce((a, e) => a + Number(e.amount || 0), 0);
  const totalRet = retToday.reduce((a, r) => a + Number(r.amount || 0), 0);
  const netProfit = totalSales - totalCost - totalExp - totalRet;

  $('kpi-sales-total').textContent = formatCOP(totalSales);
  $('kpi-sales-count').textContent = `${salesToday.length} facturas`;
  $('kpi-cash-total').textContent = formatCOP(cashSales + cashAbonos);
  $('kpi-nequi-total').textContent = formatCOP(nequiSales + nequiAbonos);
  $('kpi-credit-total').textContent = formatCOP(creditSales);
  $('kpi-expenses-total').textContent = formatCOP(totalExp + totalRet);
  $('kpi-returns-sub').textContent = `Gastos: ${formatCOP(totalExp)} | Dev: ${formatCOP(totalRet)}`;
  $('kpi-profit-total').textContent = formatCOP(netProfit);

  if (isOwner) {
    const driversArr = Object.entries(state.drivers);
    $('drivers-live-list').innerHTML = driversArr.length
      ? driversArr
          .map(([dKey, drv]) => {
            const drvSales = salesToday.filter((s) => s.driverEmail === drv.email);
            const drvTotal = drvSales.reduce((a, s) => a + Number(s.total || 0), 0);
            const drvCash = drvSales.filter((s) => s.method === 'efectivo').reduce((a, s) => a + Number(s.total || 0), 0);
            const lastSale = drvSales.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))[0];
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
                <p class="muted">Efectivo en mano: <strong>${formatCOP(drvCash)}</strong> (${drvSales.length} ventas)</p>
                <p class="muted mt-8">📦 <strong>En vehículo:</strong> ${stockItems || 'Sin carga asignada'}</p>
                <p class="muted mt-8">🕒 Última venta: ${lastSale ? `${lastSale.time} (${escapeHtml(lastSale.clientName)})` : 'Sin ventas hoy'}</p>
              </div>
            `;
          })
          .join('')
      : '<p class="muted">Aún no se han registrado conductores con tu correo de dueño.</p>';
  } else {
    const dKey = emailToKey(myEmail);
    const drv = state.drivers[dKey] || { stock: {}, stockKg: {} };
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

  const sortedSales = salesToday.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  $('today-sales-list').innerHTML = sortedSales.length
    ? sortedSales
        .map(
          (s) => `
          <div class="sale-row">
            <div>
              <strong>${escapeHtml(s.clientName)}</strong>
              <div class="muted">${s.time} · Vendedor: ${escapeHtml(s.driverName)} · ${s.method.toUpperCase()}</div>
            </div>
            <div style="text-align:right;">
              <strong>${formatCOP(s.total)}</strong><br>
              <button type="button" class="btn btn-outline btn-sm mt-8" onclick="openReceiptModalById('${s.id}')">🧾 Tirilla</button>
            </div>
          </div>
        `
        )
        .join('')
    : '<p class="muted">No hay ventas registradas hoy.</p>';
}

function renderPosView() {
  const currentClient = $('pos-client-select').value;
  $('pos-client-select').innerHTML =
    '<option value="">Cliente Mostrador / Contado</option>' +
    Object.values(state.clients)
      .map((c) => `<option value="${c.id}" ${c.id === currentClient ? 'selected' : ''}>${escapeHtml(c.name)} ${c.zone ? `(${escapeHtml(c.zone)})` : ''}</option>`)
      .join('');

  const prods = Object.values(state.products);
  $('pos-products-grid').innerHTML = prods.length
    ? prods
        .map((p) => {
          const isWeighted = isWeightedProduct(p);
          const avail = getAvailableStockForCurrentUser(p.id);
          const availKg = isWeighted ? getAvailableKgForCurrentUser(p.id) : 0;
          const price = getEffectiveUnitPrice(p.id, currentClient);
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
            <div style="flex:1 1 180px;">
              <strong>${escapeHtml(item.name)}</strong>
              <div class="muted">${formatCOP(item.price)}/kg × ${item.kg || 0} kg (${item.qty} ${item.unit}) = <strong>${formatCOP(sub)}</strong></div>
            </div>
            <div class="cart-item-controls">
              <div style="display:flex; flex-direction:column; align-items:center;">
                <small class="muted" style="font-size:0.68rem;">Unid.</small>
                <input type="number" class="cart-qty-input" step="1" min="1" value="${item.qty}" onchange="updateCartItemQty(${idx}, this.value)" title="Unidades" />
              </div>
              <div style="display:flex; flex-direction:column; align-items:center;">
                <small class="muted" style="font-size:0.68rem;">Peso (kg)</small>
                <input type="number" class="cart-qty-input" step="0.01" min="0.01" value="${item.kg || ''}" placeholder="0.00" onchange="updateCartItemKg(${idx}, this.value)" title="Peso en kilos" />
              </div>
              <button type="button" class="btn btn-danger-soft btn-sm" onclick="removeCartItem(${idx})">✕</button>
            </div>
          </div>
        `;
      }
      return `
        <div class="cart-item">
          <div style="flex:1;">
            <strong>${escapeHtml(item.name)}</strong>
            <div class="muted">${formatCOP(item.price)} x ${item.qty} ${item.unit} = <strong>${formatCOP(sub)}</strong></div>
          </div>
          <div class="cart-item-controls">
            <input type="number" class="cart-qty-input" step="0.01" min="0.01" value="${item.qty}" onchange="updateCartItemQty(${idx}, this.value)" title="Cantidad" />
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
        <thead><tr><th>Fecha</th><th>Proveedor</th><th>Producto</th><th>Cantidad</th><th>Total</th></tr></thead>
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

function renderClientsView() {
  const query = ($('clients-search-input')?.value || '').trim().toLowerCase();
  const allClients = Object.values(state.clients);
  const totalDebt = allClients.reduce((a, c) => a + Number(c.debt || 0), 0);
  const debtorsCount = allClients.filter((c) => Number(c.debt || 0) > 0).length;

  $('clients-total-debt').textContent = formatCOP(totalDebt);
  $('clients-debtors-count').textContent = `${debtorsCount} clientes con saldo`;

  const filtered = allClients.filter(
    (c) => c.name.toLowerCase().includes(query) || (c.zone || '').toLowerCase().includes(query)
  );

  $('clients-list').innerHTML = filtered.length
    ? filtered
        .map((c) => {
          const hasDebt = Number(c.debt || 0) > 0;
          return `
            <div class="client-card">
              <div class="card-header">
                <strong>${escapeHtml(c.name)}</strong>
                <span class="badge ${hasDebt ? 'badge-red' : 'badge-green'}">${hasDebt ? `Debe: ${formatCOP(c.debt)}` : 'Al día'}</span>
              </div>
              <p class="muted">📍 Zona: ${escapeHtml(c.zone || 'General')} · 📞 ${escapeHtml(c.phone || 'Sin tel.')}</p>
              <div class="btn-group mt-12">
                ${hasDebt ? `<button type="button" class="btn btn-primary btn-sm" onclick="openAbonoModal('${c.id}')">💵 Abonar</button>` : ''}
                ${hasDebt ? `<button type="button" class="btn btn-whatsapp btn-sm" onclick="sendDebtWhatsApp('${c.id}')">📲 Cobrar</button>` : ''}
                <button type="button" class="btn btn-outline btn-sm" onclick="openQuickClientModal('${c.id}')">✏️ Editar</button>
              </div>
            </div>
          `;
        })
        .join('')
    : '<p class="muted">No se encontraron clientes.</p>';
}

function renderBalanceView() {
  const isOwner = state.user.role === 'owner';
  const startDate = $('balance-start-date').value || '2000-01-01';
  const endDate = $('balance-end-date').value || '2099-12-31';

  if (isOwner) {
    const prevVal = $('balance-driver-filter').value || 'ALL';
    const options =
      '<option value="ALL">Todos (Empresa Completa)</option>' +
      `<option value="${escapeHtml(state.user.email)}">${escapeHtml(state.user.name)} (Bodega / Dueño)</option>` +
      Object.values(state.drivers)
        .map((d) => `<option value="${escapeHtml(d.email)}">🚚 ${escapeHtml(d.name)}</option>`)
        .join('');
    $('balance-driver-filter').innerHTML = options;
    $('balance-driver-filter').value = prevVal;
  }

  const driverFilter = isOwner ? ($('balance-driver-filter').value || 'ALL') : state.user.email;

  const salesFiltered = Object.values(state.sales).filter(
    (s) => s.date >= startDate && s.date <= endDate && (driverFilter === 'ALL' || s.driverEmail === driverFilter)
  );
  const expFiltered = Object.values(state.expenses).filter(
    (e) => e.date >= startDate && e.date <= endDate && (driverFilter === 'ALL' || e.driverEmail === driverFilter)
  );
  const retFiltered = Object.values(state.returns).filter(
    (r) => r.date >= startDate && r.date <= endDate && (driverFilter === 'ALL' || r.driverEmail === driverFilter)
  );

  const salesSum = salesFiltered.reduce((a, s) => a + Number(s.total || 0), 0);
  const cogsSum = salesFiltered.reduce((a, s) => a + Number(s.totalCost || 0), 0);
  const expSum = expFiltered.reduce((a, e) => a + Number(e.amount || 0), 0);
  const retSum = retFiltered.reduce((a, r) => a + Number(r.amount || 0), 0);
  const netProfit = salesSum - cogsSum - expSum - retSum;

  $('bal-sales').textContent = formatCOP(salesSum);
  $('bal-cogs').textContent = formatCOP(cogsSum);
  $('bal-expenses').textContent = formatCOP(expSum + retSum);
  $('bal-net-profit').textContent = formatCOP(netProfit);

  const visibleExpenses = Object.values(state.expenses)
    .filter((e) => isOwner || e.driverEmail === state.user.email)
    .reverse()
    .slice(0, 20);

  $('expenses-list').innerHTML = visibleExpenses.length
    ? `<table>
        <thead><tr><th>Fecha</th><th>Responsable</th><th>Categoría</th><th>Detalle</th><th>Monto</th></tr></thead>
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
              </tr>
            `
            )
            .join('')}
        </tbody>
      </table>`
    : '<p class="muted">No hay gastos registrados.</p>';
}

// ============================================================================
// 14. INSTALACIÓN PWA MULTIPLATAFORMA (ANDROID, IPHONE IOS, PC)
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

// ============================================================================
// 15. ARRANQUE INICIAL Y SERVICE WORKER
// ============================================================================
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('SW error:', err));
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
    if (!fbUser) {
      $('app-shell').classList.add('hidden');
      $('auth-screen').classList.remove('hidden');
      return;
    }
    const snap = await get(ref(db, `users/${fbUser.uid}`));
    if (snap.exists() && !state.user) {
      startSession(snap.val());
    }
  });
}

window.renderClientsView = renderClientsView;
window.renderBalanceView = renderBalanceView;