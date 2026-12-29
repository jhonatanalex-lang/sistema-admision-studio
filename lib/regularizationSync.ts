import {
  RegularizacionAccesoSorteo,
  RegularizacionConfig,
  RegularizacionRequisito,
  RegularizacionScreenState,
  User,
} from '../types';
import { supabase } from './supabaseClient';

export const REGULARIZACION_SCREEN_CHANNEL = 'unsaac_regularizacion_screen';
export const REGULARIZACION_SCREEN_STORAGE_KEY = 'unsaac_regularizacion_screen_state';
export const REGULARIZACION_PC_ID_KEY = 'unsaac_regularizacion_pc_instance_id';
export const REGULARIZACION_STATION_KEY = 'unsaac_regularizacion_station_id';

export const DEFAULT_REGULARIZACION_REQUISITOS: RegularizacionRequisito[] = [
  { id: 'dni_copia', nombre: 'Copia de DNI vigente (ambas caras)', obligatorio: true },
  { id: 'certificado_estudios', nombre: 'Certificado de Estudios Secundarios original / CLA', obligatorio: true },
  { id: 'partida_nacimiento', nombre: 'Partida de Nacimiento original', obligatorio: true },
  { id: 'recibo_pago', nombre: 'Voucher / Recibo de pago por derecho de regularización', obligatorio: true },
  { id: 'fotografia', nombre: 'Fotografía tamaño carné (fondo blanco)', obligatorio: false },
  { id: 'declaracion_jurada', nombre: 'Declaración Jurada / Documentos específicos de modalidad', obligatorio: false },
];

export const CANONICAL_MODALITY_FAMILIES: string[] = [
  'ORDINARIO',
  'PRIMERA OPORTUNIDAD',
  'CEPRU ORDINARIO',
  'CEPRU PRIMERA OPORTUNIDAD',
  'CEPRU INTENSIVO',
  'PRIMEROS PUESTOS',
  'TRASLADO INTERNO',
  'TRASLADO EXTERNO',
  'GRADUADOS Y TITULADOS',
  'DEPORTISTAS CALIFICADOS',
  'PERSONAS CON DISCAPACIDAD',
  'VICTIMAS DE LA VIOLENCIA',
  'COMUNIDADES NATIVAS / CONVENIOS',
  'BECA 18 / PRONABEC',
  'OTRAS MODALIDADES',
];

export const DISCAPACIDADES_OFICIALES: string[] = [
  'Ninguna',
  'Autismo',
  'Discapacidad Motriz',
  'Discapacidad Visual',
  'Disminuidos Visuales',
  'Discapacidad Auditiva',
  'Discapacidad Fisica',
  'Discapacidad Mental',
  'Discapacidad Intelectual',
  'Enfermedades Raras',
  'Estenosis Congénita de la Válvula Aortica',
  'Hemiplejia no Identificada',
  'No Cuenta con Información',
  'Multidiscapacidad',
  'Parálisis Cerebral',
  'Sordoceguera, Superdotación',
  'Sindrome de Asperger',
  'Transtorno del Espectro Autista',
  'T. por Déficit de Atención con Hiperactividad',
  'T. Especifico del Aprendizaje',
  'T. Mentales y del Comportamiento',
  'Talla Baja',
  'Talento',
  'Visual y Esquema Corporal',
  'Otros',
];

export const DEFAULT_ACCESO_SORTEO: RegularizacionAccesoSorteo = {
  habilitado: false,
  proceso_ids: [],
  cargos: [],
  clave_campana: 'REG2027',
  fecha_inicio: '',
  fecha_fin: '',
  permisos: ['view_regularizacion'],
  url_acceso: '',
  notificados_dnis: [],
};

export const DEFAULT_REGULARIZACION_CONFIG: RegularizacionConfig = {
  id: 'default',
  requisitos_generales: DEFAULT_REGULARIZACION_REQUISITOS,
  requisitos_por_modalidad: {},
  parametros: {
    exigir_padron_pagos: false,
    exigir_todos_requisitos: true,
    exigir_proceso_activo: false,
    habilitar_supervision_operadores: true,
    proceso_activo: '',
    procesos_activos: [],
    cantidad_mesas: 12,
    texto_conformidad_ticket:
      'El ingresante declara conformidad con sus datos personales verificados y documentos entregados en la Dirección de Admisión UNSAAC.',
    acceso_sorteo: DEFAULT_ACCESO_SORTEO,
  },
};

export function generateEasyCampaignPassword(): string {
  const words = ['REG', 'ADM', 'CUSCO', 'UNSAAC', 'MESA', 'ACTA'];
  const word = words[Math.floor(Math.random() * words.length)];
  const num = Math.floor(100 + Math.random() * 900);
  return `${word}${num}`;
}

const getTodayYmd = (): string => {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const isWithinValidityWindow = (acceso: RegularizacionAccesoSorteo): { ok: boolean; reason?: string } => {
  const today = getTodayYmd();
  if (acceso.fecha_inicio && today < acceso.fecha_inicio) {
    return { ok: false, reason: `El acceso temporal inicia el ${acceso.fecha_inicio}.` };
  }
  if (acceso.fecha_fin && today > acceso.fecha_fin) {
    return { ok: false, reason: `El acceso temporal finalizó el ${acceso.fecha_fin}.` };
  }
  return { ok: true };
};

/**
 * Valida acceso temporal para Personal Sorteado Confirmado (Opción 2: sin ensuciar la tabla `usuarios`).
 * Exige: acceso habilitado, dentro de vigencia, clave de campaña válida, proceso/cargo autorizados
 * y estado_confirmacion === 'Confirmado' en `personal_sorteos`.
 */
export async function validateSorteoTemporaryLogin(
  dniInput: string,
  passwordInput: string
): Promise<{ success: boolean; user?: User; error?: string; matchedSorteo?: boolean }> {
  const cleanDni = String(dniInput || '').trim();
  const cleanPw = String(passwordInput || '').trim();
  if (!cleanDni || !cleanPw) return { success: false };

  try {
    const { data: cfgRow } = await supabase
      .from('regularizacion_config')
      .select('parametros')
      .eq('id', 'default')
      .maybeSingle();

    const acceso: RegularizacionAccesoSorteo | undefined = cfgRow?.parametros?.acceso_sorteo;
    if (!acceso || !acceso.habilitado) {
      return { success: false };
    }

    const procesoIds = Array.isArray(acceso.proceso_ids) ? acceso.proceso_ids.filter(Boolean) : [];
    if (procesoIds.length === 0) {
      return { success: false };
    }

    // Buscar si el DNI está en los procesos habilitados del sorteo
    const { data: sorteoRows } = await supabase
      .from('personal_sorteos')
      .select('id, proceso_id, cargo, dni, nombres, email_personal, estado_confirmacion')
      .eq('dni', cleanDni)
      .in('proceso_id', procesoIds);

    if (!sorteoRows || sorteoRows.length === 0) {
      return { success: false };
    }

    const allowedCargos = (acceso.cargos || []).map((c) => c.trim().toUpperCase()).filter(Boolean);
    const matchingCargoRows =
      allowedCargos.length > 0
        ? sorteoRows.filter((r: any) => allowedCargos.includes(String(r.cargo || '').trim().toUpperCase()))
        : sorteoRows;

    if (matchingCargoRows.length === 0) {
      return {
        success: false,
        matchedSorteo: true,
        error: 'Su cargo en el sorteo no tiene acceso habilitado a esta campaña.',
      };
    }

    // Regla estricta: SOLO personal sorteado con estado_confirmacion === 'Confirmado'
    const confirmedRow: any = matchingCargoRows.find(
      (r: any) => String(r.estado_confirmacion || '').trim().toLowerCase() === 'confirmado'
    );
    if (!confirmedRow) {
      return {
        success: false,
        matchedSorteo: true,
        error: 'Su participación en el sorteo aún no figura como CONFIRMADA. Consulte con el Administrador.',
      };
    }

    const validity = isWithinValidityWindow(acceso);
    if (!validity.ok) {
      return { success: false, matchedSorteo: true, error: validity.reason };
    }

    const expectedPw = String(acceso.clave_campana || '').trim();
    if (!expectedPw || cleanPw.toLowerCase() !== expectedPw.toLowerCase()) {
      return {
        success: false,
        matchedSorteo: true,
        error: 'Contraseña de campaña incorrecta. Verifique el correo de credenciales enviado por Admisión.',
      };
    }

    const perms =
      Array.isArray(acceso.permisos) && acceso.permisos.length > 0
        ? acceso.permisos
        : ['view_regularizacion'];

    const tempUser: User = {
      id: `sorteo:${confirmedRow.id}`,
      dni: cleanDni,
      name: String(confirmedRow.nombres || cleanDni).trim().toUpperCase(),
      email: confirmedRow.email_personal || `${cleanDni}@sorteo.unsaac.pe`,
      role: 'Operador',
      permissions: perms,
      isTemporarySorteo: true,
      sorteoProcesoId: confirmedRow.proceso_id,
      sorteoCargo: confirmedRow.cargo,
      sorteoClaveHash: expectedPw.toLowerCase(),
    };

    return { success: true, user: tempUser, matchedSorteo: true };
  } catch (err) {
    console.warn('[regularizationSync] Error validando acceso temporal de sorteo:', err);
    return { success: false };
  }
}

/**
 * Revalida una sesión temporal de Personal Sorteado en tiempo real (en App.tsx).
 * Si el Admin apaga el interruptor, cambia la clave, vence la vigencia o el usuario deja de ser Confirmado,
 * retorna `{ valid: false }` para cerrar su sesión automáticamente.
 */
export async function revalidateTemporarySorteoSession(
  currentUser: User
): Promise<{ valid: boolean; updatedUser?: User }> {
  if (!currentUser?.isTemporarySorteo || !currentUser.dni) {
    return { valid: true };
  }
  try {
    const { data: cfgRow, error: cfgErr } = await supabase
      .from('regularizacion_config')
      .select('parametros')
      .eq('id', 'default')
      .maybeSingle();

    if (cfgErr) return { valid: true }; // No expulsar por error transitorio de red

    const acceso: RegularizacionAccesoSorteo | undefined = cfgRow?.parametros?.acceso_sorteo;
    if (!acceso || !acceso.habilitado) return { valid: false };

    const validity = isWithinValidityWindow(acceso);
    if (!validity.ok) return { valid: false };

    const expectedPw = String(acceso.clave_campana || '').trim().toLowerCase();
    if (currentUser.sorteoClaveHash && expectedPw !== currentUser.sorteoClaveHash) {
      return { valid: false };
    }

    const procesoIds = Array.isArray(acceso.proceso_ids) ? acceso.proceso_ids.filter(Boolean) : [];
    if (procesoIds.length === 0) return { valid: false };

    const { data: rows, error: rowErr } = await supabase
      .from('personal_sorteos')
      .select('id, proceso_id, cargo, nombres, estado_confirmacion')
      .eq('dni', currentUser.dni)
      .in('proceso_id', procesoIds);

    if (rowErr) return { valid: true };

    const allowedCargos = (acceso.cargos || []).map((c) => c.trim().toUpperCase()).filter(Boolean);
    const validRow: any = (rows || []).find((r: any) => {
      const cargoOk =
        allowedCargos.length === 0 || allowedCargos.includes(String(r.cargo || '').trim().toUpperCase());
      const confOk = String(r.estado_confirmacion || '').trim().toLowerCase() === 'confirmado';
      return cargoOk && confOk;
    });

    if (!validRow) return { valid: false };

    const freshPerms =
      Array.isArray(acceso.permisos) && acceso.permisos.length > 0
        ? acceso.permisos
        : ['view_regularizacion'];

    return {
      valid: true,
      updatedUser: {
        ...currentUser,
        name: String(validRow.nombres || currentUser.name).trim().toUpperCase(),
        permissions: freshPerms,
        sorteoCargo: validRow.cargo,
      },
    };
  } catch {
    return { valid: true };
  }
}

export function getOrCreatePcInstanceId(): string {
  try {
    const existing = localStorage.getItem(REGULARIZACION_PC_ID_KEY);
    if (existing) return existing;
    const newId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `pc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(REGULARIZACION_PC_ID_KEY, newId);
    return newId;
  } catch {
    return `pc-mem-${Date.now()}`;
  }
}

export function normalizeModalityKey(raw?: string | null): string {
  return (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Clasifica cualquier examen con año/semestre (ej. "CONCURSO DE ADMISIÓN ORDINARIO 2026-I",
 * "CEPRU DE PRIMERA OPORTUNIDAD 2027") en su familia canónica de modalidad sin año.
 */
export function detectModalityFamily(rawModalidad?: string | null): string {
  const norm = normalizeModalityKey(rawModalidad).replace(/\b(19|20)\d{2}(-[IV]+)?\b/g, '').trim();
  if (!norm) return 'OTRAS MODALIDADES';

  if (norm.includes('CEPRU') && (norm.includes('PRIMERA OPORTUNIDAD') || norm.includes('1RA OPORTUNIDAD'))) {
    return 'CEPRU PRIMERA OPORTUNIDAD';
  }
  if (norm.includes('CEPRU') && norm.includes('INTENSIVO')) {
    return 'CEPRU INTENSIVO';
  }
  if (norm.includes('CEPRU')) {
    return 'CEPRU ORDINARIO';
  }
  if (norm.includes('PRIMERA OPORTUNIDAD') || norm.includes('1RA OPORTUNIDAD')) {
    return 'PRIMERA OPORTUNIDAD';
  }
  if (norm.includes('PRIMEROS PUESTOS') || norm.includes('PRIMER PUESTO') || norm.includes('EXCELENCIA')) {
    return 'PRIMEROS PUESTOS';
  }
  if (norm.includes('TRASLADO INTERNO')) {
    return 'TRASLADO INTERNO';
  }
  if (norm.includes('TRASLADO EXTERNO') || norm.includes('TRASLADO')) {
    return 'TRASLADO EXTERNO';
  }
  if (norm.includes('GRADUADO') || norm.includes('TITULADO')) {
    return 'GRADUADOS Y TITULADOS';
  }
  if (norm.includes('DEPORTISTA')) {
    return 'DEPORTISTAS CALIFICADOS';
  }
  if (norm.includes('DISCAPACIDAD') || norm.includes('CONADIS')) {
    return 'PERSONAS CON DISCAPACIDAD';
  }
  if (norm.includes('VICTIMA') || norm.includes('VIOLENCIA') || norm.includes('TERRORISMO') || norm.includes('PIR')) {
    return 'VICTIMAS DE LA VIOLENCIA';
  }
  if (norm.includes('COMUNIDAD') || norm.includes('NATIVA') || norm.includes('CONVENIO') || norm.includes('AMAZONIC')) {
    return 'COMUNIDADES NATIVAS / CONVENIOS';
  }
  if (norm.includes('BECA') || norm.includes('PRONABEC')) {
    return 'BECA 18 / PRONABEC';
  }
  if (norm.includes('ORDINARIO')) {
    return 'ORDINARIO';
  }
  return 'OTRAS MODALIDADES';
}

/**
 * Obtiene los requisitos aplicables a una modalidad específica.
 * Prioriza: (1) coincidencia exacta/normalizada, (2) coincidencia por familia canónica
 * (ej. cualquier Ordinario -> "ORDINARIO", cualquier CEPRU Primera Oportunidad -> "CEPRU PRIMERA OPORTUNIDAD"),
 * (3) fallback a `requisitos_generales`.
 */
export function resolveRequirementsForModality(
  config: RegularizacionConfig,
  modalidad?: string | null
): { items: RegularizacionRequisito[]; matchedModality: string | null; detectedFamily: string } {
  const byMod = config.requisitos_por_modalidad || {};
  const targetNorm = normalizeModalityKey(modalidad);
  const detectedFamily = detectModalityFamily(modalidad);

  if (targetNorm) {
    // 1. Coincidencia exacta / normalizada
    for (const [modKey, reqs] of Object.entries(byMod)) {
      if (Array.isArray(reqs) && reqs.length > 0 && normalizeModalityKey(modKey) === targetNorm) {
        return { items: reqs, matchedModality: modKey, detectedFamily };
      }
    }
    // 2. Coincidencia por familia canónica (sin años ni semestres)
    const familyNorm = normalizeModalityKey(detectedFamily);
    for (const [modKey, reqs] of Object.entries(byMod)) {
      if (Array.isArray(reqs) && reqs.length > 0 && normalizeModalityKey(modKey) === familyNorm) {
        return { items: reqs, matchedModality: modKey, detectedFamily };
      }
    }
  }

  const fallback =
    Array.isArray(config.requisitos_generales) && config.requisitos_generales.length > 0
      ? config.requisitos_generales
      : DEFAULT_REGULARIZACION_REQUISITOS;
  return { items: fallback, matchedModality: null, detectedFamily };
}

let sharedBroadcastChannel: BroadcastChannel | null = null;
function getChannel(): BroadcastChannel | null {
  try {
    if (typeof BroadcastChannel === 'undefined') return null;
    if (!sharedBroadcastChannel) {
      sharedBroadcastChannel = new BroadcastChannel(REGULARIZACION_SCREEN_CHANNEL);
    }
    return sharedBroadcastChannel;
  } catch {
    return null;
  }
}

export function broadcastExtendedScreenState(state: RegularizacionScreenState): void {
  try {
    localStorage.setItem(REGULARIZACION_SCREEN_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }

  try {
    const ch = getChannel();
    ch?.postMessage({ type: 'SYNC_STATE', payload: state });
  } catch {
    // Ignore BroadcastChannel errors
  }

  try {
    const electronAPI = (window as any).electronAPI;
    if (electronAPI?.syncExtendedScreen) {
      electronAPI.syncExtendedScreen(state);
    }
  } catch {
    // Ignore IPC errors
  }
}

export function readStoredExtendedScreenState(): RegularizacionScreenState | null {
  try {
    const raw = localStorage.getItem(REGULARIZACION_SCREEN_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as RegularizacionScreenState;
  } catch {
    return null;
  }
}

export function subscribeExtendedScreenState(
  onState: (state: RegularizacionScreenState) => void
): () => void {
  const cleanups: Array<() => void> = [];

  // 1. BroadcastChannel (Web & Electron same-origin)
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(REGULARIZACION_SCREEN_CHANNEL);
      ch.onmessage = (ev) => {
        if (ev?.data?.type === 'SYNC_STATE' && ev.data.payload) {
          onState(ev.data.payload as RegularizacionScreenState);
        }
      };
      cleanups.push(() => {
        try {
          ch.close();
        } catch {}
      });
    }
  } catch {}

  // 2. Fallback storage event (cross-tab Web)
  const onStorage = (e: StorageEvent) => {
    if (e.key === REGULARIZACION_SCREEN_STORAGE_KEY && e.newValue) {
      try {
        onState(JSON.parse(e.newValue));
      } catch {}
    }
  };
  window.addEventListener('storage', onStorage);
  cleanups.push(() => window.removeEventListener('storage', onStorage));

  // 3. Electron IPC (Monitor 2 nativo)
  const electronAPI = (window as any).electronAPI;
  if (electronAPI?.onExtendedScreenState) {
    const unsubIpc = electronAPI.onExtendedScreenState((payload: RegularizacionScreenState) => {
      if (payload) onState(payload);
    });
    if (typeof unsubIpc === 'function') cleanups.push(unsubIpc);
  }

  // Pull initial state from Electron IPC or localStorage
  if (electronAPI?.requestExtendedScreenState) {
    electronAPI
      .requestExtendedScreenState()
      .then((initial: RegularizacionScreenState | null) => {
        if (initial) onState(initial);
      })
      .catch(() => {});
  }

  const stored = readStoredExtendedScreenState();
  if (stored) onState(stored);

  return () => {
    cleanups.forEach((fn) => fn());
  };
}

let webPopupRef: Window | null = null;

export async function openExtendedScreenWindow(
  initialState: RegularizacionScreenState
): Promise<{ ok: boolean; mode: 'electron' | 'web'; message?: string; hasSecondaryDisplay?: boolean }> {
  broadcastExtendedScreenState(initialState);

  const electronAPI = (window as any).electronAPI;
  if (electronAPI?.openExtendedScreen) {
    const res = await electronAPI.openExtendedScreen(initialState);
    if (res?.success) {
      return {
        ok: true,
        mode: 'electron',
        hasSecondaryDisplay: Boolean(res.hasSecondaryDisplay),
        message: res.hasSecondaryDisplay
          ? 'Pantalla Extendida abierta automáticamente en el Monitor 2.'
          : 'Pantalla Extendida abierta en ventana auxiliar (arrástrela al Monitor 2 si conecta uno).',
      };
    }
    return { ok: false, mode: 'electron', message: res?.error || 'No se pudo abrir Pantalla Extendida en Electron.' };
  }

  // Entorno Web (Chrome/Edge): abrir ventana emergente dedicada
  const targetUrl = `${window.location.origin}${window.location.pathname}#/regularizacion-pantalla`;
  if (webPopupRef && !webPopupRef.closed) {
    webPopupRef.focus();
    broadcastExtendedScreenState(initialState);
    return {
      ok: true,
      mode: 'web',
      message: 'Pantalla Extendida enfocada. Arrástrela al Monitor 2 y presione F11.',
    };
  }

  const popup = window.open(
    targetUrl,
    'unsaac_regularizacion_pantalla_2',
    'popup=yes,width=1280,height=800,menubar=no,toolbar=no,location=no,status=no'
  );
  if (!popup) {
    return {
      ok: false,
      mode: 'web',
      message: 'El navegador bloqueó la ventana emergente. Permita popups para abrir la Pantalla Extendida.',
    };
  }
  webPopupRef = popup;
  setTimeout(() => broadcastExtendedScreenState(initialState), 600);
  setTimeout(() => broadcastExtendedScreenState(initialState), 1500);
  return {
    ok: true,
    mode: 'web',
    message: 'Pantalla Extendida abierta. Arrástrela al segundo monitor y presione F11.',
  };
}

export async function closeExtendedScreenWindow(): Promise<void> {
  const electronAPI = (window as any).electronAPI;
  if (electronAPI?.closeExtendedScreen) {
    await electronAPI.closeExtendedScreen();
  }
  if (webPopupRef && !webPopupRef.closed) {
    try {
      webPopupRef.close();
    } catch {}
  }
  webPopupRef = null;
}

export const UNSAAC_ESCUDO_FALLBACK_URL =
  'https://emxzawrphiwpxkxnjhsq.supabase.co/storage/v1/object/public/logos/escudo%20oficial-02%20(2).png';

const crestCache: { color?: string | null; thermal?: string | null } = {};

/**
 * Carga y redimensiona el Escudo Oficial de la UNSAAC una sola vez en memoria.
 * Prioriza el archivo local empaquetado (`escudo_unsaac_oficial.png`) para consumir
 * 0 bytes de egress en Supabase Storage y funcionar 100% offline en Electron.
 */
export async function getUnsaacCrestDataUrl(thermalMonochrome = false): Promise<string | null> {
  const cacheKey = thermalMonochrome ? 'thermal' : 'color';
  if (crestCache[cacheKey] !== undefined) return crestCache[cacheKey] || null;

  const candidates = ['./escudo_unsaac_oficial.png', '/escudo_unsaac_oficial.png', UNSAAC_ESCUDO_FALLBACK_URL];

  const loadFromSrc = (src: string): Promise<HTMLImageElement | null> =>
    new Promise((resolve) => {
      const img = new Image();
      if (src.startsWith('http')) img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });

  let loadedImg: HTMLImageElement | null = null;
  for (const src of candidates) {
    loadedImg = await loadFromSrc(src);
    if (loadedImg && (loadedImg.naturalWidth || loadedImg.width) > 0) break;
  }

  if (!loadedImg) {
    crestCache[cacheKey] = null;
    return null;
  }

  try {
    const srcW = loadedImg.naturalWidth || loadedImg.width;
    const srcH = loadedImg.naturalHeight || loadedImg.height;
    const targetW = thermalMonochrome ? 160 : 200;
    const scale = Math.min(1, targetW / srcW);
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(loadedImg, 0, 0, w, h);

    if (thermalMonochrome) {
      // Alto contraste en escala de grises para impresión térmica 80mm nítida
      const imgData = ctx.getImageData(0, 0, w, h);
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        const a = d[i + 3];
        if (a < 25) {
          d[i] = 255;
          d[i + 1] = 255;
          d[i + 2] = 255;
          d[i + 3] = 255;
        } else {
          const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          const contrast = Math.max(0, Math.min(255, Math.round((lum - 128) * 1.45 + 118)));
          d[i] = contrast;
          d[i + 1] = contrast;
          d[i + 2] = contrast;
          d[i + 3] = 255;
        }
      }
      ctx.putImageData(imgData, 0, 0);
    }

    const dataUrl = canvas.toDataURL('image/png');
    crestCache[cacheKey] = dataUrl;
    return dataUrl;
  } catch {
    crestCache[cacheKey] = null;
    return null;
  }
}

/**
 * Mejora el contraste de la huella digital capturada por DigitalPersona (BiometricBridge.exe)
 * y la compacta (máx. 240px de ancho) para impresión nítida en Planilla Final con mínimo consumo de egress.
 */
export async function enhanceFingerprintForPrint(dataUrl: string): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const maxW = 240;
        const scale = img.width > maxW ? maxW / img.width : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return resolve(dataUrl);

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const d = imgData.data;

        // Calcular luminancia mínima y máxima para auto-niveles
        let minL = 255;
        let maxL = 0;
        for (let i = 0; i < d.length; i += 4) {
          const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          if (lum < minL) minL = lum;
          if (lum > maxL) maxL = lum;
        }
        const span = Math.max(1, maxL - minL);

        for (let i = 0; i < d.length; i += 4) {
          const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          let norm = ((lum - minL) / span) * 255;
          // Aumentar contraste suave para crestas bien definidas sobre fondo blanco
          norm = (norm - 128) * 1.45 + 128;
          const v = norm > 215 ? 255 : Math.max(0, Math.min(255, Math.round(norm)));
          d[i] = v;
          d[i + 1] = v;
          d[i + 2] = v;
          d[i + 3] = 255;
        }

        ctx.putImageData(imgData, 0, 0);
        resolve(canvas.toDataURL('image/png'));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const parts = dataUrl.split(',');
  const mimeMatch = parts[0].match(/:(.*?);/);
  const mime = mimeMatch ? mimeMatch[1] : 'image/png';
  const binary = atob(parts[1]);
  const len = binary.length;
  const u8 = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    u8[i] = binary.charCodeAt(i);
  }
  return new Blob([u8], { type: mime });
}
