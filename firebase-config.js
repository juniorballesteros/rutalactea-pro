// ============================================================================
// CONFIGURACIÓN DE FIREBASE - RUTALÁCTEA PRO
// ============================================================================
// INSTRUCCIONES:
// 1. Entra a https://console.firebase.google.com/
// 2. Crea un proyecto NUEVO (ejemplo: "rutalactea-pro").
// 3. Agrega una app Web (</>) y pega aquí el objeto firebaseConfig.
// 4. Activa "Authentication" (Correo/Contraseña) y "Realtime Database".
// ============================================================================

export const firebaseConfig = {
  apiKey: "PEGA_AQUI_TU_API_KEY",
  authDomain: "TU-PROYECTO.firebaseapp.com",
  databaseURL: "https://TU-PROYECTO-default-rtdb.firebaseio.com",
  projectId: "TU-PROYECTO",
  storageBucket: "TU-PROYECTO.appspot.com",
  messagingSenderId: "000000000000",
  appId: "1:000000000000:web:0000000000000000"
};

export const APP_DEFAULTS = {
  appName: "RutaLáctea Pro",
  currency: "COP",
  whatsappCountryCode: "57"
};