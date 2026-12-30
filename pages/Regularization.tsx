import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import QRCode from 'qrcode';
import { supabase, DEFAULT_URL, VALID_ANON_KEY } from '../lib/supabaseClient';
import {
  Participant,
  RegularizacionConfig,
  RegularizacionDocumentoEntregado,
  RegularizacionEstacion,
  RegularizacionHabilitado,
  RegularizacionIngresante,
  RegularizacionIngresoPrevio,
  RegularizacionScreenState,
  RegularizacionWizardFieldItem,
  ToastMessage,
  User,
  VacancyReservationDetail,
} from '../types';
import {
  broadcastExtendedScreenState,
  closeExtendedScreenWindow,
  dataUrlToBlob,
  DEFAULT_REGULARIZACION_CONFIG,
  DISCAPACIDADES_OFICIALES,
  enhanceFingerprintForPrint,
  getOrCreatePcInstanceId,
  openExtendedScreenWindow,
  REGULARIZACION_STATION_KEY,
  resolveRequirementsForModality,
} from '../lib/regularizationSync';
import {
  getAvailablePrinters,
  getSavedPrinterName,
  savePrinterName,
} from '../lib/ticketPrinter';
import {
  printRegularizacionTicket80mm,
  RegularizacionPrintMode,
} from '../lib/regularizationTicket';
import { RegularizationAdminTools } from '../components/RegularizationAdminTools';
import { RegularizationAdminDashboard } from '../components/RegularizationAdminDashboard';
import { RegularizationSupervision } from '../components/RegularizationSupervision';
// @ts-ignore - Vite raw import del script SQL completo
import FULL_SQL_MIGRATION from '../supabase_regularizacion_migration.sql?raw';

interface RegularizationProps {
  user: User;
  notify: (msg: string, type?: ToastMessage['type']) => void;
}

const BIOMETRIC_URL = 'http://localhost:8081';

const SHORT_SQL_HINT = FULL_SQL_MIGRATION || `-- Ejecute el archivo frontend/supabase_regularizacion_migration.sql en el SQL Editor de Supabase`;

const parseSemesterRank = (anio?: string | null, semestre?: string | null): number => {
  const yMatch = String(anio || semestre || '').match(/(20\d{2}|19\d{2})/);
  const y = yMatch ? parseInt(yMatch[1], 10) : 0;
  const s = String(semestre || '').toUpperCase();
  const half = s.includes('-II') || s.includes('II') ? 2 : s.includes('-I') ? 1 : 0;
  return y * 10 + half;
};

export const Regularization: React.FC<RegularizationProps> = ({ user, notify }) => {
  const isAdmin = user?.role === 'Administrador';
  const pcInstanceId = useMemo(() => getOrCreatePcInstanceId(), []);

  // Sub-tabs
  const [activeTab, setActiveTab] = useState<
    'atencion' | 'mis_atenciones' | 'supervision' | 'avance_admin' | 'admin'
  >('atencion');
  const [previewMedia, setPreviewMedia] = useState<{ title: string; url: string } | null>(null);

  // --- Paso 0: Estación / Máquina con bloqueo anti-colisión ---
  const [stationId, setStationId] = useState<string>(() => {
    try {
      return localStorage.getItem(REGULARIZACION_STATION_KEY) || '';
    } catch {
      return '';
    }
  });
  const [showStationSelector, setShowStationSelector] = useState<boolean>(() => !stationId);
  const [estaciones, setEstaciones] = useState<RegularizacionEstacion[]>([]);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrLocked, setQrLocked] = useState(false);
  const [linkedMobileLabel, setLinkedMobileLabel] = useState<string | null>(null);
  const qrLockedRef = useRef(false);
  const pendingSignRef = useRef<{ stationId: string; waitingSignature: boolean; firmaQueueId: string | null }>({
    stationId: '',
    waitingSignature: false,
    firmaQueueId: null,
  });
  const [dbMissingBanner, setDbMissingBanner] = useState(false);

  // --- Configuración & Dispositivos ---
  const [config, setConfig] = useState<RegularizacionConfig>(DEFAULT_REGULARIZACION_CONFIG);
  const canUseSupervision = isAdmin || config.parametros?.habilitar_supervision_operadores !== false;
  const [extendedScreenOpen, setExtendedScreenOpen] = useState(false);
  const [biometricStatus, setBiometricStatus] = useState<'checking' | 'online' | 'offline'>('checking');
  const [readerConnected, setReaderConnected] = useState(false);
  const [printers, setPrinters] = useState<Array<{ name: string; isDefault: boolean }>>([]);
  const [selectedPrinter, setSelectedPrinter] = useState<string>(() => getSavedPrinterName() || '');
  const [escuelasCatalog, setEscuelasCatalog] = useState<
    Array<{ codigo_carrera?: string | null; nombre?: string | null; area?: string | null; filial?: string | null }>
  >([]);

  // --- Flujo de Atención ---
  const [phase, setPhase] = useState<'search' | 'precheck' | 'wizard' | 'closing' | 'completed'>('search');
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<Participant[]>([]);

  // Ingresante activo y sus ingresos múltiples
  const [allDniAdmissions, setAllDniAdmissions] = useState<Participant[]>([]);
  const [selectedParticipant, setSelectedParticipant] = useState<Participant | null>(null);
  const [pagoRecord, setPagoRecord] = useState<RegularizacionHabilitado | null>(null);
  const [activeReserva, setActiveReserva] = useState<VacancyReservationDetail | null>(null);
  const [existingRegWarning, setExistingRegWarning] = useState<RegularizacionIngresante | null>(null);
  const [observacionAnulacion, setObservacionAnulacion] = useState('');

  // Checklist de documentos (Paso 2 — Pre-regularización)
  const [documentos, setDocumentos] = useState<RegularizacionDocumentoEntregado[]>([]);
  const [matchedModalityLabel, setMatchedModalityLabel] = useState<string | null>(null);

  // Datos personales editables (Paso 3 — Wizard)
  const [isEditingDocument, setIsEditingDocument] = useState(false);
  const [personalForm, setPersonalForm] = useState({
    tipo_documento: 'DNI',
    CODPOSTULANTE: '',
    NOMBRE: '',
    fecha_nacimiento: '',
    sexo: '',
    telefono: '',
    email: '',
    direccion: '',
    ubigeo_domicilio: '',
    ubigeo: '',
    colegio: '',
    promedio_colegio: '',
    discapacidad: 'Ninguna',
  });
  const [domicilioUbigeoLabel, setDomicilioUbigeoLabel] = useState('');
  const [domicilioDistritoQuery, setDomicilioDistritoQuery] = useState('');
  const [domicilioDistritoResults, setDomicilioDistritoResults] = useState<any[]>([]);
  const [ubigeoLabel, setUbigeoLabel] = useState('');
  const [ubigeoQuery, setUbigeoQuery] = useState('');
  const [ubigeoResults, setUbigeoResults] = useState<any[]>([]);
  const [resolvedSchoolInfo, setResolvedSchoolInfo] = useState<{
    codigo_modular: string;
    nombre_ie: string;
    distrito?: string;
    provincia?: string;
    departamento?: string;
    tipo_gestion?: string;
  } | null>(null);
  const [showSchoolSearch, setShowSchoolSearch] = useState(false);
  const [schoolSearchQuery, setSchoolSearchQuery] = useState('');
  const [schoolSearchResults, setSchoolSearchResults] = useState<any[]>([]);
  const [searchingSchool, setSearchingSchool] = useState(false);
  const [wizardStepIndex, setWizardStepIndex] = useState(0);
  const [verifiedSteps, setVerifiedSteps] = useState<Record<string, boolean>>({});
  const [savingPersonal, setSavingPersonal] = useState(false);

  // Paso 4 — Ticket + Huella + Firma en Celular
  const [activeRegId, setActiveRegId] = useState<string | null>(null);
  const [ticketImpreso, setTicketImpreso] = useState(false);
  const [printingTicket, setPrintingTicket] = useState(false);
  const [capturingFingerprint, setCapturingFingerprint] = useState(false);
  const [huellaUrl, setHuellaUrl] = useState<string | null>(null);
  const [firmaQueueId, setFirmaQueueId] = useState<string | null>(null);
  const [waitingSignature, setWaitingSignature] = useState(false);
  const [firmaUrl, setFirmaUrl] = useState<string | null>(null);
  const [finalizing, setFinalizing] = useState(false);
  const manualHuellaInputRef = useRef<HTMLInputElement>(null);

  // --- Historial de Operador (Mis Regularizaciones) ---
  const [historyList, setHistoryList] = useState<RegularizacionIngresante[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [historyDateFilter, setHistoryDateFilter] = useState(() => new Date().toISOString().slice(0, 10));
  const [historyShowAllDates, setHistoryShowAllDates] = useState(false);

  // ============================================================================
  // 1. INICIALIZACIÓN: CONFIG, ESTACIONES, IMPRESORAS, BIOMETRÍA
  // ============================================================================
  const fetchConfig = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('regularizacion_config')
        .select('*')
        .eq('id', 'default')
        .maybeSingle();
      if (error) {
        if (error.code === 'PGRST205' || error.code === '42P01') {
          setDbMissingBanner(true);
        }
        return;
      }
      if (data) {
        setDbMissingBanner(false);
        setConfig({
          id: data.id || 'default',
          updated_at: data.updated_at,
          updated_by: data.updated_by,
          requisitos_generales: Array.isArray(data.requisitos_generales)
            ? data.requisitos_generales
            : DEFAULT_REGULARIZACION_CONFIG.requisitos_generales,
          requisitos_por_modalidad: data.requisitos_por_modalidad || {},
          parametros: {
            ...DEFAULT_REGULARIZACION_CONFIG.parametros,
            ...(data.parametros || {}),
          },
        });
      }
    } catch {
      // keep default config
    }
  }, []);

  const fetchEstaciones = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('regularizacion_estaciones')
        .select('*')
        .order('station_id', { ascending: true });
      if (error) {
        if (error.code === 'PGRST205' || error.code === '42P01') setDbMissingBanner(true);
        return;
      }
      if (data) {
        setEstaciones(data as RegularizacionEstacion[]);
        if (stationId) {
          const mine = (data as RegularizacionEstacion[]).find((e) => e.station_id === stationId);
          if (mine) {
            setQrLocked(Boolean(mine.qr_bloqueado));
            setLinkedMobileLabel(mine.qr_bloqueado ? mine.mobile_label || null : null);
          }
        }
      }
    } catch {}
  }, [stationId]);

  const checkBiometricBridge = useCallback(async () => {
    setBiometricStatus('checking');
    try {
      const ctrl = new AbortController();
      const timeout = setTimeout(() => ctrl.abort(), 2500);
      const res = await fetch(`${BIOMETRIC_URL}/ping`, { signal: ctrl.signal });
      clearTimeout(timeout);
      if (res.ok) {
        const json = await res.json();
        setBiometricStatus('online');
        setReaderConnected(Boolean(json?.readerConnected));
        return;
      }
    } catch {}
    setBiometricStatus('offline');
    setReaderConnected(false);
  }, []);

  const fetchHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const myDni = String((user as any).dni || user.id || '').trim();
      const myName = String(user.name || '').trim().replace(/"/g, '');
      let query = supabase
        .from('regularizacion_ingresantes')
        .select(
          'id, created_at, dni, nombres_apellidos, carrera, modalidad, semestre, anio, numero_ingreso, anula_ingresos_previos, ingresos_previos, documentos_entregados, firma_url, huella_url, station_id, operador_dni, operador_nombre, estado, datos_actualizados'
        )
        .order('created_at', { ascending: false })
        .limit(250);

      // Mis Regularizaciones siempre filtra estrictamente al operador/usuario logueado
      if (myDni && myName) {
        query = query.or(`operador_dni.eq."${myDni}",operador_nombre.eq."${myName}"`);
      } else if (myDni) {
        query = query.eq('operador_dni', myDni);
      } else if (myName) {
        query = query.eq('operador_nombre', myName);
      }

      const { data, error } = await query;
      if (error) {
        if (error.code === 'PGRST205' || error.code === '42P01') setDbMissingBanner(true);
        return;
      }
      if (data) setHistoryList(data as RegularizacionIngresante[]);
    } catch {} finally {
      setLoadingHistory(false);
    }
  }, [user]);

  useEffect(() => {
    fetchConfig();
    fetchEstaciones();
    checkBiometricBridge();
    fetchHistory();

    supabase
      .from('cv_escuelas')
      .select('codigo_carrera, nombre, area, filial')
      .then(({ data }) => {
        if (Array.isArray(data)) setEscuelasCatalog(data);
      });

    getAvailablePrinters().then((list) => {
      setPrinters(list);
      if (!selectedPrinter && list.length > 0) {
        const thermal = list.find((p) => /pos|thermal|ticket|tp-?300|80mm/i.test(p.name));
        if (thermal) {
          setSelectedPrinter(thermal.name);
          savePrinterName(thermal.name);
        }
      }
    });

    const electronAPI = (window as any).electronAPI;
    let unsubClosed: (() => void) | undefined;
    if (electronAPI?.getExtendedScreenStatus) {
      electronAPI.getExtendedScreenStatus().then((st: any) => {
        if (st?.isOpen) setExtendedScreenOpen(true);
      });
    }
    if (electronAPI?.onExtendedScreenClosed) {
      unsubClosed = electronAPI.onExtendedScreenClosed(() => setExtendedScreenOpen(false));
    }
    return () => {
      if (unsubClosed) unsubClosed();
    };
  }, []);

  // Generar QR oficial `ADMISION_MESA:MESA-XX` al cambiar stationId
  useEffect(() => {
    if (!stationId) return;
    QRCode.toDataURL(`ADMISION_MESA:${stationId}`, {
      width: 280,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((url) => setQrDataUrl(url))
      .catch(() => {});
  }, [stationId]);

  // Latido (heartbeat) de estación cada 30s para mantener el bloqueo anti-colisión
  useEffect(() => {
    if (!stationId || showStationSelector) return;

    const sendHeartbeat = async () => {
      try {
        await supabase.from('regularizacion_estaciones').upsert(
          [
            {
              station_id: stationId,
              pc_instance_id: pcInstanceId,
              pc_label: (window as any).electronAPI ? 'Electron Desktop' : 'Navegador Web',
              operador_dni: (user as any).dni || user.id,
              operador_nombre: user.name,
              pc_heartbeat_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            },
          ],
          { onConflict: 'station_id' }
        );
      } catch {}
    };

    sendHeartbeat();
    const interval = setInterval(sendHeartbeat, 30000);
    return () => clearInterval(interval);
  }, [stationId, showStationSelector, pcInstanceId, user]);

  // Refrescar lista de estaciones mientras el selector está abierto
  useEffect(() => {
    if (!showStationSelector) return;
    fetchEstaciones();
    const t = setInterval(fetchEstaciones, 8000);
    return () => clearInterval(t);
  }, [showStationSelector, fetchEstaciones]);

  // Mantener refs actualizadas para cleanup/beforeunload y transiciones Realtime
  useEffect(() => {
    qrLockedRef.current = qrLocked;
  }, [qrLocked]);

  useEffect(() => {
    pendingSignRef.current = { stationId, waitingSignature, firmaQueueId };
  }, [stationId, waitingSignature, firmaQueueId]);

  // Helper para cancelar firmas pendientes de una estación (soporta keepalive al cerrar pestaña/app)
  const cancelPendingSignaturesForStation = useCallback(async (stId: string, useKeepalive = false) => {
    if (!stId) return;
    try {
      if (useKeepalive && typeof fetch !== 'undefined') {
        const sbUrl = (import.meta as any).env?.VITE_SUPABASE_URL || DEFAULT_URL;
        const envKey =
          (import.meta as any).env?.VITE_SUPABASE_ANON_KEY || (import.meta as any).env?.VITE_SUPABASE_KEY;
        const apiKey =
          envKey && (envKey.startsWith('eyJ') || envKey.startsWith('sb_publishable_'))
            ? envKey
            : VALID_ANON_KEY;
        fetch(
          `${sbUrl}/rest/v1/regularizacion_firma_cola?station_id=eq.${encodeURIComponent(stId)}&status=eq.pendiente`,
          {
            method: 'PATCH',
            keepalive: true,
            headers: {
              apikey: apiKey,
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ status: 'cancelado' }),
          }
        ).catch(() => {});
        return;
      }

      await supabase
        .from('regularizacion_firma_cola')
        .update({ status: 'cancelado' })
        .eq('station_id', stId)
        .eq('status', 'pendiente');
    } catch {}
  }, []);

  // Cancelar automáticamente cualquier firma pendiente si el operador cierra la app o cambia de módulo
  useEffect(() => {
    const handleBeforeUnload = () => {
      const cur = pendingSignRef.current;
      if (cur.stationId && (cur.waitingSignature || cur.firmaQueueId)) {
        cancelPendingSignaturesForStation(cur.stationId, true);
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      const cur = pendingSignRef.current;
      if (cur.stationId && (cur.waitingSignature || cur.firmaQueueId)) {
        cancelPendingSignaturesForStation(cur.stationId, true);
      }
    };
  }, [cancelPendingSignaturesForStation]);

  // Detección automática en vivo del celular vinculado (Realtime en regularizacion_estaciones + respaldo 3s mientras modal QR está abierto)
  useEffect(() => {
    if (!stationId) return;

    const applyStationRow = (row: any) => {
      if (!row) return;
      const nextLocked = Boolean(row.qr_bloqueado);
      const nextLabel = nextLocked ? row.mobile_label || null : null;
      const wasLocked = qrLockedRef.current;

      setQrLocked(nextLocked);
      setLinkedMobileLabel(nextLabel);

      if (!wasLocked && nextLocked) {
        notify(
          `Celular Android vinculado a ${stationId}${nextLabel ? ` (${nextLabel})` : ''}.`,
          'success'
        );
      } else if (wasLocked && !nextLocked) {
        notify(`Celular desvinculado de ${stationId}.`, 'info');
      }
    };

    // 1. Lectura inicial liviana (solo 3 columnas)
    supabase
      .from('regularizacion_estaciones')
      .select('qr_bloqueado, mobile_device_id, mobile_label')
      .eq('station_id', stationId)
      .maybeSingle()
      .then(({ data }) => {
        if (data) {
          setQrLocked(Boolean(data.qr_bloqueado));
          setLinkedMobileLabel(data.qr_bloqueado ? data.mobile_label || null : null);
        }
      });

    // 2. Suscripción Realtime a regularizacion_estaciones (0 egress en reposo, instantáneo al vincular/desvincular en AdmisionApp)
    const channel = supabase
      .channel(`reg-estacion-${stationId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'regularizacion_estaciones',
          filter: `station_id=eq.${stationId}`,
        },
        (payload: any) => {
          applyStationRow(payload?.new);
        }
      )
      .subscribe();

    // 3. Respaldo de polling cada 3s ÚNICAMENTE mientras el modal QR está abierto (mientras escanea)
    let qrPoller: any = null;
    if (qrModalOpen) {
      qrPoller = setInterval(async () => {
        try {
          const { data } = await supabase
            .from('regularizacion_estaciones')
            .select('qr_bloqueado, mobile_device_id, mobile_label')
            .eq('station_id', stationId)
            .maybeSingle();
          if (data) applyStationRow(data);
        } catch {}
      }, 3000);
    }

    return () => {
      if (qrPoller) clearInterval(qrPoller);
      supabase.removeChannel(channel);
    };
  }, [stationId, qrModalOpen, notify]);

  // Resolver Área (A, B, C, D) desde cv_escuelas por código de carrera o nombre normalizado
  const resolveCareerArea = useCallback(
    (carrera?: string | null, codigoCarrera?: string | null): string | null => {
      if (escuelasCatalog.length === 0) return null;
      const cleanCode = String(codigoCarrera || '').trim();
      if (cleanCode) {
        const byCode = escuelasCatalog.find((e) => String(e.codigo_carrera || '').trim() === cleanCode);
        if (byCode?.area) return String(byCode.area).trim().toUpperCase();
      }
      const norm = (s?: string | null) =>
        String(s || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toUpperCase()
          .replace(/\s+/g, ' ')
          .trim();
      const targetName = norm(carrera);
      if (!targetName) return null;
      const exact = escuelasCatalog.find((e) => norm(e.nombre) === targetName);
      if (exact?.area) return String(exact.area).trim().toUpperCase();
      const partial = escuelasCatalog.find((e) => {
        const en = norm(e.nombre);
        return en.length >= 5 && (targetName.includes(en) || en.includes(targetName));
      });
      return partial?.area ? String(partial.area).trim().toUpperCase() : null;
    },
    [escuelasCatalog]
  );

  const selectedParticipantArea = useMemo(
    () =>
      selectedParticipant
        ? resolveCareerArea(selectedParticipant.CARRERA, selectedParticipant.codigo_carrera)
        : null,
    [selectedParticipant, resolveCareerArea]
  );

  // ============================================================================
  // 2. VALIDACIÓN DE PROCESO ACTIVO (HASTA 3 SEMESTRES) + RESERVA DE VACANTE
  // ============================================================================
  const activeProcessesList = useMemo(() => {
    const arr = Array.isArray(config.parametros?.procesos_activos)
      ? config.parametros.procesos_activos.filter(Boolean)
      : [];
    if (arr.length > 0) return arr.map((s) => s.trim().toUpperCase());
    if (config.parametros?.proceso_activo?.trim()) {
      return [config.parametros.proceso_activo.trim().toUpperCase()];
    }
    return [];
  }, [config.parametros]);

  const processValidation = useMemo(() => {
    if (!selectedParticipant) {
      return {
        ok: true,
        viaReserva: false,
        hasActiveFilter: activeProcessesList.length > 0,
        label: '',
        detail: '',
        procesoDisplay: '',
        reservaAviso: null as string | null,
      };
    }

    const partSem = String(selectedParticipant.SEMESTRE || selectedParticipant.ANIO || '').trim().toUpperCase();
    const resStartSem = String(activeReserva?.starting_semester || '').trim().toUpperCase();
    const resIngresoSem = String(activeReserva?.semestre_ingreso || partSem).trim().toUpperCase();
    const resNum = activeReserva?.batch?.resolution_number || '';

    if (activeProcessesList.length === 0) {
      const viaRes = Boolean(activeReserva && resStartSem && resStartSem !== partSem);
      const display = viaRes ? `${resStartSem} (RESERVA ${resIngresoSem})` : partSem;
      return {
        ok: true,
        viaReserva: viaRes,
        hasActiveFilter: false,
        label: viaRes ? `RESERVA DE VACANTE (INICIA ${resStartSem})` : `PROCESO ${partSem}`,
        detail: viaRes ? `Ingresó en ${resIngresoSem}${resNum ? ` • Res. ${resNum}` : ''}` : '',
        procesoDisplay: display,
        reservaAviso: viaRes
          ? `RESERVA DE VACANTE: Ingresó en ${resIngresoSem} → Inicia estudios en ${resStartSem}${resNum ? ` (Res. ${resNum})` : ''}`
          : null,
      };
    }

    if (activeProcessesList.includes(partSem)) {
      return {
        ok: true,
        viaReserva: false,
        hasActiveFilter: true,
        label: `APTO — PROCESO ACTIVO (${partSem})`,
        detail: `Coincide con los procesos habilitados (${activeProcessesList.join(', ')}).`,
        procesoDisplay: partSem,
        reservaAviso: null,
      };
    }

    if (activeReserva && !activeReserva.is_withdrawn && resStartSem && activeProcessesList.includes(resStartSem)) {
      const display = `${resStartSem} (RESERVA ${resIngresoSem})`;
      return {
        ok: true,
        viaReserva: true,
        hasActiveFilter: true,
        label: `APTO POR RESERVA DE VACANTE (${display})`,
        detail: `Ingresante ${resIngresoSem} con inicio autorizado en ${resStartSem}${resNum ? ` • Res. ${resNum}` : ''}.`,
        procesoDisplay: display,
        reservaAviso: `HABILITADO POR RESERVA DE VACANTE: Ingresó en ${resIngresoSem} → Inicia en ${resStartSem}${resNum ? ` (Res. ${resNum})` : ''}`,
      };
    }

    return {
      ok: false,
      viaReserva: false,
      hasActiveFilter: true,
      label: `FUERA DE PROCESO ACTIVO (${partSem || 'SIN SEMESTRE'})`,
      detail: `Los procesos activos son ${activeProcessesList.join(', ')} y este DNI no registra Reserva de Vacante con inicio en dichos semestres.`,
      procesoDisplay: partSem,
      reservaAviso: null,
    };
  }, [selectedParticipant, activeProcessesList, activeReserva]);

  // ============================================================================
  // 2B. CÁLCULO DE REINGRESOS Y CAMPOS DEL WIZARD
  // ============================================================================
  const { ingresosPrevios, numeroIngreso, anulaIngresosPrevios, avisoIngresosPrevios } = useMemo(() => {
    if (!selectedParticipant || allDniAdmissions.length <= 1) {
      return {
        ingresosPrevios: [] as RegularizacionIngresoPrevio[],
        numeroIngreso: 1,
        anulaIngresosPrevios: false,
        avisoIngresosPrevios: null as string | null,
      };
    }

    const others = allDniAdmissions
      .filter((p) => p.id !== selectedParticipant.id)
      .map((p) => ({
        id: p.id,
        carrera: p.CARRERA || 'No especificada',
        modalidad: p.MODALIDAD || '-',
        semestre: p.SEMESTRE || '-',
        anio: p.ANIO || '-',
        fecha_ingreso: p.FECHAINGRESO || '',
        nota: p.NOTA || '',
        omerito: p.OMERITO || '',
        filial: p.FILIAL || '',
      }));

    const num = allDniAdmissions.length;
    const summaryList = others.map((o) => `${o.carrera} (${o.semestre || o.anio})`).join(', ');
    const aviso = `${num}° ingreso: se anula ingreso previo en ${summaryList}`;
    return {
      ingresosPrevios: others,
      numeroIngreso: num,
      anulaIngresosPrevios: others.length > 0,
      avisoIngresosPrevios: others.length > 0 ? aviso : null,
    };
  }, [selectedParticipant, allDniAdmissions]);

  const wizardFields: RegularizacionWizardFieldItem[] = useMemo(() => {
    if (!selectedParticipant) return [];
    const paddedBirthUbigeo = personalForm.ubigeo ? personalForm.ubigeo.trim().padStart(6, '0') : '';
    const paddedDomUbigeo = personalForm.ubigeo_domicilio
      ? personalForm.ubigeo_domicilio.trim().padStart(6, '0')
      : '';
    const schoolDisplayName = resolvedSchoolInfo
      ? resolvedSchoolInfo.nombre_ie
      : personalForm.colegio || '—';
    const schoolLocationLine = resolvedSchoolInfo
      ? [
          resolvedSchoolInfo.departamento,
          resolvedSchoolInfo.provincia,
          resolvedSchoolInfo.distrito,
        ]
          .filter(Boolean)
          .join(' / ')
      : '';

    return [
      {
        key: 'DOCUMENTO',
        label: `Documento de Identidad (${personalForm.tipo_documento || 'DNI'})`,
        value: `${personalForm.tipo_documento || 'DNI'}: ${personalForm.CODPOSTULANTE || selectedParticipant.CODPOSTULANTE || '—'}`,
        sublabel: 'Verifique tipo de documento (DNI / CE / Pasaporte) y número exacto',
        editable: true,
        verified: Boolean(verifiedSteps['DOCUMENTO']),
      },
      {
        key: 'NOMBRE',
        label: 'Apellidos y Nombres',
        value: personalForm.NOMBRE || '—',
        sublabel: 'Verifique ortografía exacta, tildes y orden de apellidos según documento',
        editable: true,
        verified: Boolean(verifiedSteps['NOMBRE']),
      },
      {
        key: 'ACADEMICO',
        label: 'Carrera, Área, Modalidad y Proceso',
        value: selectedParticipant.CARRERA || '—',
        sublabel: `${selectedParticipantArea ? `ÁREA ${selectedParticipantArea} • ` : ''}${selectedParticipant.MODALIDAD || ''} • Proceso ${processValidation.procesoDisplay || selectedParticipant.SEMESTRE || selectedParticipant.ANIO || ''} • Puesto ${selectedParticipant.OMERITO || '-'} • Nota ${selectedParticipant.NOTA || '-'}`,
        editable: false,
        verified: Boolean(verifiedSteps['ACADEMICO']),
      },
      {
        key: 'NACIMIENTO_SEXO',
        label: 'Fecha de Nacimiento y Sexo',
        value: `${personalForm.fecha_nacimiento || 'SIN FECHA'}  •  ${personalForm.sexo || 'SIN SEXO'}`,
        sublabel: 'Confirme fecha exacta (AAAA-MM-DD) y sexo según documento',
        editable: true,
        verified: Boolean(verifiedSteps['NACIMIENTO_SEXO']),
      },
      {
        key: 'TELEFONO',
        label: 'Teléfono / Celular',
        value: personalForm.telefono || '—',
        sublabel: 'Número activo de contacto del ingresante',
        editable: true,
        verified: Boolean(verifiedSteps['TELEFONO']),
      },
      {
        key: 'EMAIL',
        label: 'Correo Electrónico',
        value: personalForm.email || '—',
        sublabel: 'Correo personal para notificaciones institucionales',
        editable: true,
        verified: Boolean(verifiedSteps['EMAIL']),
      },
      {
        key: 'DIRECCION',
        label: 'Dirección y Distrito de Domicilio',
        value: personalForm.direccion || '—',
        sublabel: domicilioUbigeoLabel
          ? `${domicilioUbigeoLabel}${paddedDomUbigeo ? ` • Ubigeo: ${paddedDomUbigeo}` : ''}`
          : paddedDomUbigeo
            ? `Ubigeo Domicilio: ${paddedDomUbigeo}`
            : 'Domicilio actual de residencia y distrito',
        editable: true,
        verified: Boolean(verifiedSteps['DIRECCION']),
      },
      {
        key: 'UBIGEO',
        label: 'Lugar de Nacimiento (Ubigeo)',
        value: ubigeoLabel || (paddedBirthUbigeo ? `UBIGEO ${paddedBirthUbigeo}` : '—'),
        sublabel: paddedBirthUbigeo
          ? `Ubigeo: ${paddedBirthUbigeo}`
          : 'Departamento / Provincia / Distrito de nacimiento',
        editable: true,
        verified: Boolean(verifiedSteps['UBIGEO']),
      },
      {
        key: 'COLEGIO_DISCAP',
        label: 'Colegio, Promedio y Discapacidad',
        value: schoolDisplayName,
        sublabel: `${schoolLocationLine ? `${schoolLocationLine} • ` : ''}${resolvedSchoolInfo?.codigo_modular ? `Cód. Modular: ${resolvedSchoolInfo.codigo_modular} • ` : ''}Promedio: ${personalForm.promedio_colegio || '—'} • Discapacidad: ${personalForm.discapacidad || 'Ninguna'}`,
        editable: true,
        verified: Boolean(verifiedSteps['COLEGIO_DISCAP']),
      },
    ];
  }, [
    selectedParticipant,
    selectedParticipantArea,
    processValidation.procesoDisplay,
    personalForm,
    domicilioUbigeoLabel,
    ubigeoLabel,
    resolvedSchoolInfo,
    verifiedSteps,
  ]);

  // Construir estado sincronizado para Pantalla 2 (Ingresante)
  const currentScreenState: RegularizacionScreenState = useMemo(() => {
    let mode: RegularizacionScreenState['mode'] = 'idle';
    if (phase === 'precheck') mode = 'precheck';
    else if (phase === 'wizard') mode = 'wizard';
    else if (phase === 'closing') mode = waitingSignature ? 'signing' : 'biometric';
    else if (phase === 'completed') mode = 'completed';

    return {
      stationId: stationId || 'MESA-01',
      mode,
      updatedAt: Date.now(),
      ingresante: selectedParticipant
        ? {
            dni: personalForm.CODPOSTULANTE || selectedParticipant.CODPOSTULANTE,
            nombres: personalForm.NOMBRE || selectedParticipant.NOMBRE,
            carrera: selectedParticipant.CARRERA,
            modalidad: selectedParticipant.MODALIDAD,
            semestre: processValidation.procesoDisplay || selectedParticipant.SEMESTRE,
            anio: selectedParticipant.ANIO,
            nota: selectedParticipant.NOTA,
            omerito: selectedParticipant.OMERITO,
            filial: selectedParticipant.FILIAL,
          }
        : null,
      numeroIngreso,
      anulaIngresosPrevios,
      ingresosPrevios,
      avisoIngresosPrevios,
      pagoVerificado: pagoRecord ? pagoRecord.habilitado : false,
      reciboPago: pagoRecord?.recibo_pago || null,
      reservaVacanteAviso: processValidation.reservaAviso,
      documentos,
      wizardStepIndex,
      wizardFields,
      ticketImpreso,
      huellaCapturando: capturingFingerprint,
      huellaUrl,
      firmaEsperando: waitingSignature,
      firmaUrl,
    };
  }, [
    stationId,
    phase,
    selectedParticipant,
    personalForm.NOMBRE,
    personalForm.CODPOSTULANTE,
    processValidation.procesoDisplay,
    processValidation.reservaAviso,
    numeroIngreso,
    anulaIngresosPrevios,
    ingresosPrevios,
    avisoIngresosPrevios,
    pagoRecord,
    documentos,
    wizardStepIndex,
    wizardFields,
    ticketImpreso,
    capturingFingerprint,
    huellaUrl,
    waitingSignature,
    firmaUrl,
  ]);

  // Transmitir estado en vivo a Pantalla 2 cada vez que cambia algo
  useEffect(() => {
    broadcastExtendedScreenState(currentScreenState);
  }, [currentScreenState]);

  // Helper: resolver cualquier código de ubigeo (con o sin cero inicial) contra tabla `ubigeos`
  const resolveUbigeoCode = useCallback(async (rawCode?: string | null): Promise<string> => {
    const clean = String(rawCode || '').replace(/\D/g, '').trim();
    if (clean.length < 5) return '';
    const padded6 = clean.padStart(6, '0');
    const unpadded = clean.replace(/^0+/, '');
    const { data } = await supabase
      .from('ubigeos')
      .select('ubigeo, departamento, provincia, distrito')
      .or(`ubigeo.eq.${padded6},ubigeo.eq.${unpadded}`)
      .limit(1);
    if (data && data[0]) {
      const u: any = data[0];
      return [u.departamento, u.provincia, u.distrito]
        .filter(Boolean)
        .map((s) => String(s).trim().toUpperCase())
        .join(' / ');
    }
    return '';
  }, []);

  // Resolver etiqueta de Ubigeo de NACIMIENTO cuando cambia `personalForm.ubigeo`
  useEffect(() => {
    let active = true;
    resolveUbigeoCode(personalForm.ubigeo).then((label) => {
      if (active) setUbigeoLabel(label);
    });
    return () => {
      active = false;
    };
  }, [personalForm.ubigeo, resolveUbigeoCode]);

  // Resolver etiqueta de Ubigeo de DOMICILIO cuando cambia `personalForm.ubigeo_domicilio`
  useEffect(() => {
    let active = true;
    resolveUbigeoCode(personalForm.ubigeo_domicilio).then((label) => {
      if (active) setDomicilioUbigeoLabel(label);
    });
    return () => {
      active = false;
    };
  }, [personalForm.ubigeo_domicilio, resolveUbigeoCode]);

  // Buscador rápido por DISTRITO para Nacimiento (`ubigeos`)
  useEffect(() => {
    const q = ubigeoQuery.trim();
    if (q.length < 2) {
      setUbigeoResults([]);
      return;
    }
    const t = setTimeout(async () => {
      const { data } = await supabase
        .from('ubigeos')
        .select('ubigeo, departamento, provincia, distrito')
        .or(`distrito.ilike.%${q}%,provincia.ilike.%${q}%,departamento.ilike.%${q}%,ubigeo.ilike.%${q}%`)
        .order('distrito', { ascending: true })
        .limit(12);
      setUbigeoResults(data || []);
    }, 220);
    return () => clearTimeout(t);
  }, [ubigeoQuery]);

  // Buscador rápido por DISTRITO para Domicilio (`ubigeos`)
  useEffect(() => {
    const q = domicilioDistritoQuery.trim();
    if (q.length < 2) {
      setDomicilioDistritoResults([]);
      return;
    }
    const t = setTimeout(async () => {
      const { data } = await supabase
        .from('ubigeos')
        .select('ubigeo, departamento, provincia, distrito')
        .or(`distrito.ilike.%${q}%,provincia.ilike.%${q}%,departamento.ilike.%${q}%,ubigeo.ilike.%${q}%`)
        .order('distrito', { ascending: true })
        .limit(12);
      setDomicilioDistritoResults(data || []);
    }, 220);
    return () => clearTimeout(t);
  }, [domicilioDistritoQuery]);

  // Auto-resolver nombre oficial del colegio desde `colegios` cuando `personalForm.colegio` es un código modular
  useEffect(() => {
    const raw = (personalForm.colegio || '').trim();
    if (!raw) {
      setResolvedSchoolInfo(null);
      return;
    }
    let active = true;
    const isCode = /^\d{5,8}$/.test(raw);
    if (isCode) {
      const unpadded = raw.replace(/^0+/, '');
      const padded7 = raw.padStart(7, '0');
      supabase
        .from('colegios')
        .select('codigo_modular, nombre_ie, distrito, provincia, departamento, tipo_gestion')
        .or(`codigo_modular.eq.${raw},codigo_modular.eq.${unpadded},codigo_modular.eq.${padded7}`)
        .limit(1)
        .then(({ data }) => {
          if (active) {
            if (data && data[0]) {
              setResolvedSchoolInfo(data[0] as any);
            } else {
              setResolvedSchoolInfo(null);
            }
          }
        });
    } else {
      // Si ya viene guardado como nombre de colegio, mantenerlo si coincide con el resuelto o limpiar código
      setResolvedSchoolInfo((prev) => (prev && prev.nombre_ie === raw ? prev : null));
    }
    return () => {
      active = false;
    };
  }, [personalForm.colegio]);

  // Buscador de Colegios con lupa (`colegios`) por nombre o código modular
  useEffect(() => {
    const q = schoolSearchQuery.trim();
    if (!showSchoolSearch || q.length < 2) {
      setSchoolSearchResults([]);
      return;
    }
    const t = setTimeout(async () => {
      setSearchingSchool(true);
      try {
        const pattern = q.replace(/\s+/g, '%');
        const unpadded = q.replace(/^0+/, '');
        const { data } = await supabase
          .from('colegios')
          .select('id, codigo_modular, nombre_ie, nivel_modalidad, tipo_gestion, distrito, provincia, departamento')
          .or(`nombre_ie.ilike.%${pattern}%,codigo_modular.ilike.%${q}%,codigo_modular.eq.${unpadded || q}`)
          .order('nombre_ie', { ascending: true })
          .limit(12);
        setSchoolSearchResults(data || []);
      } finally {
        setSearchingSchool(false);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [schoolSearchQuery, showSchoolSearch]);

  // ============================================================================
  // 3. SELECCIÓN DE ESTACIÓN Y BLOQUEO ANTI-COLISIÓN
  // ============================================================================
  const handleClaimStation = async (chosenStation: string) => {
    const existing = estaciones.find((e) => e.station_id === chosenStation);
    const lastHb = existing?.pc_heartbeat_at ? new Date(existing.pc_heartbeat_at).getTime() : 0;
    const occupiedByOther =
      Boolean(existing?.pc_instance_id) &&
      existing?.pc_instance_id !== pcInstanceId &&
      Date.now() - lastHb < 120000;

    if (occupiedByOther && !isAdmin) {
      notify(
        `${chosenStation} está ocupada actualmente por ${existing?.operador_nombre || 'otra PC'}. Elija otra máquina libre.`,
        'error'
      );
      return;
    }

    try {
      await supabase.from('regularizacion_estaciones').upsert(
        [
          {
            station_id: chosenStation,
            pc_instance_id: pcInstanceId,
            pc_label: (window as any).electronAPI ? 'Electron Desktop' : 'Navegador Web',
            operador_dni: (user as any).dni || user.id,
            operador_nombre: user.name,
            pc_heartbeat_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
        { onConflict: 'station_id' }
      );
    } catch {
      // Continuar incluso si la tabla aún no fue migrada
    }

    setStationId(chosenStation);
    setQrLocked(Boolean(existing?.qr_bloqueado));
    setLinkedMobileLabel(existing?.qr_bloqueado ? existing?.mobile_label || null : null);
    try {
      localStorage.setItem(REGULARIZACION_STATION_KEY, chosenStation);
    } catch {}
    setShowStationSelector(false);
    notify(`Ventanilla ${chosenStation} asignada a esta PC.`, 'success');
    fetchEstaciones();
  };

  const handleReleaseCurrentStation = async () => {
    if (stationId) {
      if (waitingSignature || firmaQueueId) {
        await cancelPendingSignaturesForStation(stationId, false);
        setWaitingSignature(false);
        setFirmaQueueId(null);
      }
      try {
        await supabase
          .from('regularizacion_estaciones')
          .update({
            pc_instance_id: null,
            pc_heartbeat_at: null,
            operador_nombre: null,
            operador_dni: null,
            updated_at: new Date().toISOString(),
          })
          .eq('station_id', stationId)
          .eq('pc_instance_id', pcInstanceId);
      } catch {}
    }
    setLinkedMobileLabel(null);
    setShowStationSelector(true);
    fetchEstaciones();
  };

  const handleToggleQrLock = async (lockState: boolean) => {
    setQrLocked(lockState);
    if (!lockState) {
      setLinkedMobileLabel(null);
      setWaitingSignature(false);
      setFirmaQueueId(null);
    }
    if (!stationId) return;
    try {
      await supabase
        .from('regularizacion_estaciones')
        .update({
          qr_bloqueado: lockState,
          ...(lockState ? {} : { mobile_device_id: null, mobile_label: null, mobile_heartbeat_at: null }),
          updated_at: new Date().toISOString(),
        })
        .eq('station_id', stationId);

      if (!lockState) {
        await cancelPendingSignaturesForStation(stationId, false);
      }

      notify(
        lockState
          ? `QR de ${stationId} bloqueado (celular vinculado).`
          : `Celular desvinculado de ${stationId} y solicitudes pendientes canceladas.`,
        'info'
      );
    } catch {}
  };

  const handleToggleExtendedScreen = async () => {
    if (extendedScreenOpen) {
      await closeExtendedScreenWindow();
      setExtendedScreenOpen(false);
      notify('Pantalla Extendida cerrada.', 'info');
    } else {
      const res = await openExtendedScreenWindow(currentScreenState);
      if (res.ok) {
        setExtendedScreenOpen(true);
        notify(res.message || 'Pantalla Extendida activa.', 'success');
      } else {
        notify(res.message || 'No se pudo abrir Pantalla Extendida.', 'error');
      }
    }
  };

  // ============================================================================
  // 4. BÚSQUEDA DE INGRESANTE + PAGO + REQUISITOS POR MODALIDAD
  // ============================================================================
  const loadParticipantFullContext = async (participant: Participant) => {
    setSearching(true);
    try {
      const dni = (participant.CODPOSTULANTE || '').trim();

      // 1. Traer TODOS los ingresos históricos, pago, reserva de vacante y datos complementarios de postulaciones
      const [allAdmRes, habRes, prevRegRes, reservaRes, postulacionRes] = await Promise.all([
        supabase.from('participantes').select('*').eq('CODPOSTULANTE', dni),
        supabase.from('regularizacion_habilitados').select('*').eq('dni', dni).order('created_at', { ascending: false }).limit(1),
        supabase
          .from('regularizacion_ingresantes')
          .select('id, created_at, dni, nombres_apellidos, semestre, carrera, modalidad, station_id, operador_nombre, estado, datos_actualizados')
          .eq('dni', dni)
          .eq('estado', 'Completado')
          .order('created_at', { ascending: false })
          .limit(5),
        supabase
          .from('reserva_vacantes_detalles')
          .select('*, batch:reserva_vacantes_bloques(*)')
          .eq('student_code', dni),
        supabase
          .from('postulaciones')
          .select('tipo_documento, ubigeo_domicilio, ubigeo_nacimiento, colegio_codigo, colegio_nombre, direccion')
          .eq('dni', dni)
          .order('id', { ascending: false })
          .limit(1),
      ]);

      const admissions = ((allAdmRes.data || [participant]) as Participant[]).sort(
        (a, b) => parseSemesterRank(b.ANIO, b.SEMESTRE) - parseSemesterRank(a.ANIO, a.SEMESTRE)
      );

      // Mantener el seleccionado (o el más reciente si vino de búsqueda directa por DNI)
      const activeAdm = admissions.find((a) => a.id === participant.id) || admissions[0];
      setAllDniAdmissions(admissions);
      setSelectedParticipant(activeAdm);

      const hab = habRes.data && habRes.data[0] ? (habRes.data[0] as RegularizacionHabilitado) : null;
      setPagoRecord(hab);

      // Reserva de vacante activa (priorizar la que coincide con procesos activos y no retirada)
      const reservas = ((reservaRes.data || []) as VacancyReservationDetail[]).filter((r) => !r.is_withdrawn);
      const matchedReserva =
        reservas.find((r) =>
          activeProcessesList.includes(String(r.starting_semester || '').trim().toUpperCase())
        ) ||
        reservas[0] ||
        null;
      setActiveReserva(matchedReserva);

      // Advertir "Ya regularizado" SOLO si ya existe una regularización completada para ESTE mismo semestre/proceso (no de años pasados)
      const targetSems = new Set<string>(
        [
          String(activeAdm.SEMESTRE || '').trim().toUpperCase(),
          String(matchedReserva?.starting_semester || '').trim().toUpperCase(),
        ].filter(Boolean)
      );
      const prevRegsList = (prevRegRes.data || []) as RegularizacionIngresante[];
      const prevReg =
        prevRegsList.find((r) => {
          const rSem = String(r.semestre || '').trim().toUpperCase();
          const rResInicio = String(r.datos_actualizados?.reserva_vacante?.semestre_inicio || '').trim().toUpperCase();
          return targetSems.has(rSem) || (rResInicio && targetSems.has(rResInicio));
        }) || null;
      setExistingRegWarning(prevReg);

      const postulacionExtra: any = postulacionRes.data && postulacionRes.data[0] ? postulacionRes.data[0] : null;

      // Inicializar datos personales editables (precargando tipo_documento y ubigeo_domicilio desde participantes o postulaciones)
      const initTipoDoc =
        String((activeAdm as any).tipo_documento || postulacionExtra?.tipo_documento || 'DNI').trim().toUpperCase();
      const initUbigeoDom = String(
        (activeAdm as any).ubigeo_domicilio || postulacionExtra?.ubigeo_domicilio || ''
      ).trim();
      const initUbigeoNac = String(activeAdm.ubigeo || postulacionExtra?.ubigeo_nacimiento || '').trim();
      const initColegio = String(activeAdm.colegio || postulacionExtra?.colegio_codigo || '').trim();
      const initDiscap = String(activeAdm.discapacidad || '').trim() || 'Ninguna';

      setIsEditingDocument(false);
      setShowSchoolSearch(false);
      setSchoolSearchQuery('');
      setSchoolSearchResults([]);
      setDomicilioDistritoQuery('');
      setDomicilioDistritoResults([]);
      setUbigeoQuery('');
      setUbigeoResults([]);

      setPersonalForm({
        tipo_documento: ['DNI', 'CE', 'PASAPORTE'].includes(initTipoDoc) ? initTipoDoc : 'DNI',
        CODPOSTULANTE: activeAdm.CODPOSTULANTE || '',
        NOMBRE: activeAdm.NOMBRE || '',
        fecha_nacimiento: activeAdm.fecha_nacimiento || '',
        sexo: activeAdm.sexo || '',
        telefono: activeAdm.telefono || '',
        email: activeAdm.email || '',
        direccion: activeAdm.direccion || postulacionExtra?.direccion || '',
        ubigeo_domicilio: initUbigeoDom,
        ubigeo: initUbigeoNac,
        colegio: initColegio,
        promedio_colegio: activeAdm.promedio_colegio || '',
        discapacidad: initDiscap,
      });

      // Resolver checklist de requisitos según familia de modalidad
      const { items, matchedModality, detectedFamily } = resolveRequirementsForModality(config, activeAdm.MODALIDAD);
      setMatchedModalityLabel(matchedModality || `${detectedFamily} (usando base)`);
      setDocumentos(items.map((r) => ({ ...r, entregado: false })));

      // Reset estados del flujo
      setObservacionAnulacion('');
      setWizardStepIndex(0);
      setVerifiedSteps({});
      setActiveRegId(null);
      setTicketImpreso(false);
      setHuellaUrl(null);
      setFirmaUrl(null);
      setFirmaQueueId(null);
      setWaitingSignature(false);
      setSearchResults([]);
      setPhase('precheck');
    } catch (err: any) {
      notify(`Error consultando ingresante: ${err?.message}`, 'error');
    } finally {
      setSearching(false);
    }
  };

  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;
    setSearching(true);
    try {
      const isPureDigits = /^\d{7,10}$/.test(q);
      const query = isPureDigits
        ? supabase.from('participantes').select('*').eq('CODPOSTULANTE', q).limit(20)
        : supabase
            .from('participantes')
            .select('*')
            .or(`CODPOSTULANTE.ilike.%${q}%,NOMBRE.ilike.%${q}%`)
            .limit(25);

      const { data, error } = await query;
      if (error) throw error;
      const rows = (data || []) as Participant[];
      if (rows.length === 0) {
        setSearchResults([]);
        notify(`No se encontró ningún ingresante con "${q}" en participantes.`, 'warning');
        return;
      }

      // Agrupar por DNI si es búsqueda exacta para entrar directo al más reciente
      if (isPureDigits) {
        const sorted = [...rows].sort(
          (a, b) => parseSemesterRank(b.ANIO, b.SEMESTRE) - parseSemesterRank(a.ANIO, a.SEMESTRE)
        );
        await loadParticipantFullContext(sorted[0]);
      } else {
        // Deduplicar por DNI mostrando el ingreso más reciente en resultados
        const byDni = new Map<string, Participant>();
        rows
          .sort((a, b) => parseSemesterRank(b.ANIO, b.SEMESTRE) - parseSemesterRank(a.ANIO, a.SEMESTRE))
          .forEach((r) => {
            if (!byDni.has(r.CODPOSTULANTE)) byDni.set(r.CODPOSTULANTE, r);
          });
        const uniqueList = Array.from(byDni.values());
        if (uniqueList.length === 1) {
          await loadParticipantFullContext(uniqueList[0]);
        } else {
          setSearchResults(uniqueList);
        }
      }
    } catch (err: any) {
      notify(`Error buscando ingresante: ${err?.message}`, 'error');
    } finally {
      setSearching(false);
    }
  };

  const handleQuickEnablePaymentAsAdmin = async () => {
    if (!isAdmin || !selectedParticipant) return;
    try {
      const payload = {
        dni: selectedParticipant.CODPOSTULANTE,
        nombre: selectedParticipant.NOMBRE,
        recibo_pago: 'HABILITADO-ADMIN',
        proceso: selectedParticipant.SEMESTRE || config.parametros.proceso_activo || null,
        modalidad: selectedParticipant.MODALIDAD,
        habilitado: true,
        cargado_por: user.name,
      };
      const { data, error } = await supabase
        .from('regularizacion_habilitados')
        .insert([payload])
        .select()
        .single();
      if (error) throw error;
      setPagoRecord(data as RegularizacionHabilitado);
      notify('DNI habilitado en padrón de pagos por Administrador.', 'success');
    } catch (err: any) {
      notify(`Error al habilitar: ${err?.message}`, 'error');
    }
  };

  // ============================================================================
  // 5. WIZARD PASO A PASO -> GUARDAR SOLO DATOS PERSONALES
  // ============================================================================
  const canStartRegularization = useMemo(() => {
    if (!selectedParticipant) return false;
    const paymentOk = !config.parametros.exigir_padron_pagos || Boolean(pagoRecord?.habilitado) || isAdmin;
    // Bloqueo estricto de procesos activos para TODOS (incluido Administrador):
    // Si hay procesos activos configurados (ej. 2027-I), no se permite continuar con ingresos de otros años salvo Reserva de Vacante activa.
    const processOk = !processValidation.hasActiveFilter || processValidation.ok;
    const mandatoryPending = documentos.some((d) => d.obligatorio && !d.entregado);
    const docsOk = !config.parametros.exigir_todos_requisitos || !mandatoryPending;
    return paymentOk && processOk && docsOk;
  }, [selectedParticipant, config.parametros, pagoRecord, processValidation.hasActiveFilter, processValidation.ok, isAdmin, documentos]);

  const handleSavePersonalAndContinue = async () => {
    if (!selectedParticipant) return;
    setSavingPersonal(true);
    try {
      const editableKeys = [
        'CODPOSTULANTE',
        'tipo_documento',
        'NOMBRE',
        'fecha_nacimiento',
        'sexo',
        'telefono',
        'email',
        'direccion',
        'ubigeo_domicilio',
        'ubigeo',
        'colegio',
        'promedio_colegio',
        'discapacidad',
      ] as const;

      const updatePayload: Record<string, any> = {};
      const diffAntes: Record<string, any> = {};
      const diffDespues: Record<string, any> = {};

      editableKeys.forEach((k) => {
        const prevVal = String((selectedParticipant as any)[k] || '').trim();
        const nextVal = String((personalForm as any)[k] || '').trim();
        if (prevVal !== nextVal) {
          updatePayload[k] = nextVal || null;
          diffAntes[k] = prevVal || null;
          diffDespues[k] = nextVal || null;
        }
      });

      if (Object.keys(updatePayload).length > 0) {
        const { error } = await supabase
          .from('participantes')
          .update(updatePayload)
          .eq('id', selectedParticipant.id);

        if (error) {
          // Si las columnas opcionales tipo_documento / ubigeo_domicilio aún no existen en participantes, reintentar sin ellas
          if (error.code === '42703' || error.code === 'PGRST204') {
            const fallbackPayload = { ...updatePayload };
            delete fallbackPayload.tipo_documento;
            delete fallbackPayload.ubigeo_domicilio;
            if (Object.keys(fallbackPayload).length > 0) {
              const { error: retryErr } = await supabase
                .from('participantes')
                .update(fallbackPayload)
                .eq('id', selectedParticipant.id);
              if (retryErr) throw retryErr;
            }
          } else {
            throw error;
          }
        }
        setSelectedParticipant((prev) => (prev ? { ...prev, ...updatePayload } : prev));
        notify(`Se actualizaron ${Object.keys(updatePayload).length} datos personales.`, 'success');
      }

      const effectiveDocNum = (personalForm.CODPOSTULANTE || selectedParticipant.CODPOSTULANTE).trim();

      // Crear o actualizar registro borrador en regularizacion_ingresantes
      const regPayload = {
        participante_id: selectedParticipant.id,
        dni: effectiveDocNum,
        nombres_apellidos: (personalForm.NOMBRE || selectedParticipant.NOMBRE).toUpperCase(),
        carrera: selectedParticipant.CARRERA,
        modalidad: selectedParticipant.MODALIDAD,
        semestre: selectedParticipant.SEMESTRE,
        anio: selectedParticipant.ANIO,
        datos_actualizados: {
          antes: diffAntes,
          despues: diffDespues,
          campos_modificados: Object.keys(updatePayload),
          area: selectedParticipantArea,
          tipo_documento: personalForm.tipo_documento,
          ubigeo_domicilio: personalForm.ubigeo_domicilio || null,
          ubigeo_domicilio_texto: domicilioUbigeoLabel || null,
          ubigeo_nacimiento_texto: ubigeoLabel || null,
          colegio_nombre: resolvedSchoolInfo?.nombre_ie || personalForm.colegio || null,
          colegio_codigo_modular: resolvedSchoolInfo?.codigo_modular || personalForm.colegio || null,
          proceso_display: processValidation.procesoDisplay || selectedParticipant.SEMESTRE || null,
          codigo_matricula: selectedParticipant.codigo_matricula || null,
          nota: selectedParticipant.NOTA || null,
          omerito: selectedParticipant.OMERITO || null,
          filial: selectedParticipant.FILIAL || null,
          reserva_vacante: processValidation.viaReserva
            ? {
                semestre_ingreso: activeReserva?.semestre_ingreso || selectedParticipant.SEMESTRE,
                semestre_inicio: activeReserva?.starting_semester,
                resolucion: activeReserva?.batch?.resolution_number || null,
              }
            : null,
        },
        documentos_entregados: documentos,
        ingresos_previos: ingresosPrevios,
        numero_ingreso: numeroIngreso,
        anula_ingresos_previos: anulaIngresosPrevios,
        observacion_anulacion: observacionAnulacion.trim() || avisoIngresosPrevios || null,
        station_id: stationId,
        operador_dni: (user as any).dni || user.id,
        operador_nombre: user.name,
        estado: 'En Proceso',
      };

      if (activeRegId) {
        const { error } = await supabase
          .from('regularizacion_ingresantes')
          .update(regPayload)
          .eq('id', activeRegId);
        if (error) throw error;
      } else {
        const { data, error } = await supabase
          .from('regularizacion_ingresantes')
          .insert([regPayload])
          .select()
          .single();
        if (error) throw error;
        if (data?.id) setActiveRegId(data.id);
      }

      setPhase('closing');
    } catch (err: any) {
      notify(`Error guardando verificación: ${err?.message}`, 'error');
    } finally {
      setSavingPersonal(false);
    }
  };

  // ============================================================================
  // 6. PASO 4: TICKETS 80MM (CORTE AUTOMÁTICO) + HUELLA DIGITALPERSONA + FIRMA ANDROID
  // ============================================================================
  const handlePrintTicket = async (printMode: RegularizacionPrintMode = 'all') => {
    if (!selectedParticipant) return;
    setPrintingTicket(true);
    try {
      const res = await printRegularizacionTicket80mm(
        {
          stationId: stationId || 'MESA-01',
          operadorNombre: user.name,
          dni: personalForm.CODPOSTULANTE || selectedParticipant.CODPOSTULANTE,
          tipoDocumento: personalForm.tipo_documento || 'DNI',
          nombresApellidos: personalForm.NOMBRE || selectedParticipant.NOMBRE,
          carrera: selectedParticipant.CARRERA,
          area: selectedParticipantArea,
          modalidad: selectedParticipant.MODALIDAD,
          semestre: selectedParticipant.SEMESTRE,
          anio: selectedParticipant.ANIO,
          procesoDisplay: processValidation.procesoDisplay || selectedParticipant.SEMESTRE || selectedParticipant.ANIO,
          codigoMatricula: selectedParticipant.codigo_matricula || null,
          nota: selectedParticipant.NOTA,
          omerito: selectedParticipant.OMERITO,
          filial: selectedParticipant.FILIAL,
          reciboPago: pagoRecord?.recibo_pago || null,
          numeroIngreso,
          anulaIngresosPrevios,
          ingresosPrevios,
          documentos,
          textoConformidad: config.parametros.texto_conformidad_ticket,
          codigoControl: activeRegId ? activeRegId.slice(0, 8).toUpperCase() : undefined,
        },
        selectedPrinter || undefined,
        printMode
      );

      if (res.success) {
        setTicketImpreso(true);
        if (activeRegId) {
          await supabase
            .from('regularizacion_ingresantes')
            .update({ ticket_impreso: true })
            .eq('id', activeRegId);
        }
        const totalSent = res.ticketsPrinted || (anulaIngresosPrevios ? 3 : 2);
        notify(
          printMode === 'all' || printMode === 'both'
            ? `Enviados ${totalSent} tickets con corte automático (Constancia Art. 74°${anulaIngresosPrevios ? ' + Anulación Ingresos Previos' : ''} + Resumen con código de barras).`
            : printMode === 'caratula'
              ? 'Ticket Resumen para Documentos (código de barras) enviado a impresora.'
              : printMode === 'anulacion'
                ? 'Ticket de Anulación de Ingresos Previos enviado a impresora.'
                : 'Constancia de Ingreso (Art. 74°) enviada a impresora térmica 80mm.',
          'success'
        );
      } else {
        notify(res.error || 'No se pudo imprimir el ticket.', 'error');
      }
    } finally {
      setPrintingTicket(false);
    }
  };

  const uploadFingerprintDataUrl = async (rawDataUrl: string) => {
    if (!selectedParticipant) return;
    const enhanced = await enhanceFingerprintForPrint(rawDataUrl);
    const blob = dataUrlToBlob(enhanced);
    const filePath = `regularizacion/huellas/${selectedParticipant.CODPOSTULANTE}_${Date.now()}.png`;
    const { error: uploadErr } = await supabase.storage
      .from('documentos')
      .upload(filePath, blob, { contentType: 'image/png', cacheControl: '31536000', upsert: true });
    if (uploadErr) throw uploadErr;

    const { data: pub } = supabase.storage.from('documentos').getPublicUrl(filePath);
    const publicUrl = pub.publicUrl;
    setHuellaUrl(publicUrl);

    if (activeRegId) {
      await supabase
        .from('regularizacion_ingresantes')
        .update({ huella_url: publicUrl })
        .eq('id', activeRegId);
    }
    notify('Huella digital capturada y guardada correctamente.', 'success');
  };

  const handleCaptureFingerprint = async () => {
    if (!selectedParticipant) return;
    setCapturingFingerprint(true);
    try {
      const res = await fetch(`${BIOMETRIC_URL}/capture`);
      if (!res.ok) throw new Error('No se pudo comunicar con BiometricBridge.exe (puerto 8081).');
      const data = await res.json();
      const imgBase64 = data?.imageBase64 || data?.image;
      if (!data?.success || !imgBase64) {
        throw new Error(data?.error || data?.message || 'No se capturó ninguna huella.');
      }
      await uploadFingerprintDataUrl(imgBase64);
    } catch (err: any) {
      notify(err?.message || 'Verifique que BiometricBridge.exe y el lector DigitalPersona estén conectados.', 'error');
    } finally {
      setCapturingFingerprint(false);
    }
  };

  const handleManualFingerprintUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCapturingFingerprint(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      await uploadFingerprintDataUrl(dataUrl);
    } catch (err: any) {
      notify(`Error subiendo imagen de huella: ${err?.message}`, 'error');
    } finally {
      setCapturingFingerprint(false);
      if (manualHuellaInputRef.current) manualHuellaInputRef.current.value = '';
    }
  };

  const handleRequestMobileSignature = async () => {
    if (!selectedParticipant || !stationId) return;
    setWaitingSignature(true);
    setFirmaUrl(null);
    try {
      // 1. Cancelar pendientes previos de esta misma ventanilla para evitar cruces
      await supabase
        .from('regularizacion_firma_cola')
        .update({ status: 'cancelado' })
        .eq('station_id', stationId)
        .eq('status', 'pendiente');

      // 2. Insertar nueva orden exacta según contrato compartido con AdmisionApp
      const docsResumen = documentos
        .filter((d) => d.entregado)
        .map((d) => d.nombre)
        .join(' • ');

      const queuePayload = {
        station_id: stationId,
        regularizacion_id: activeRegId,
        dni: personalForm.CODPOSTULANTE || selectedParticipant.CODPOSTULANTE,
        nombres_apellidos: (personalForm.NOMBRE || selectedParticipant.NOMBRE).toUpperCase(),
        carrera: selectedParticipant.CARRERA,
        modalidad: selectedParticipant.MODALIDAD,
        semestre: processValidation.procesoDisplay || selectedParticipant.SEMESTRE || selectedParticipant.ANIO,
        documentos_resumen: docsResumen || 'Documentos verificados en ventanilla',
        aviso_ingresos_previos: avisoIngresosPrevios,
        status: 'pendiente',
      };

      const { data, error } = await supabase
        .from('regularizacion_firma_cola')
        .insert([queuePayload])
        .select()
        .single();
      if (error) throw error;

      setFirmaQueueId(data.id);
      notify(`Solicitud de firma enviada al celular vinculado a ${stationId}.`, 'info');
    } catch (err: any) {
      setWaitingSignature(false);
      notify(`Error al enviar a cola de firma: ${err?.message}`, 'error');
    }
  };

  const handleCancelMobileSignature = async () => {
    if (firmaQueueId) {
      try {
        await supabase
          .from('regularizacion_firma_cola')
          .update({ status: 'cancelado' })
          .eq('id', firmaQueueId);
      } catch {}
    }
    setWaitingSignature(false);
    setFirmaQueueId(null);
  };

  // Escucha en tiempo real (Realtime + polling 2s) de la cola de firma Android
  useEffect(() => {
    if (!waitingSignature || !firmaQueueId) return;
    let resolved = false;

    const handleSignatureReceived = async (url: string) => {
      if (resolved) return;
      resolved = true;
      setFirmaUrl(url);
      setWaitingSignature(false);
      // Bloquear automáticamente el QR de la mesa porque ya se confirmó actividad del celular vinculado
      setQrLocked(true);
      try {
        if (activeRegId) {
          await supabase
            .from('regularizacion_ingresantes')
            .update({ firma_url: url })
            .eq('id', activeRegId);
        }
        if (stationId) {
          await supabase
            .from('regularizacion_estaciones')
            .update({
              qr_bloqueado: true,
              mobile_heartbeat_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            })
            .eq('station_id', stationId);
        }
      } catch {}
      notify('¡Firma recibida desde el celular Android!', 'success');
    };

    // 1. Supabase Realtime
    const channel = supabase
      .channel(`reg-firma-${firmaQueueId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'regularizacion_firma_cola',
          filter: `id=eq.${firmaQueueId}`,
        },
        (payload: any) => {
          const row = payload?.new;
          if (row?.status === 'firmado' && row?.firma_url) {
            handleSignatureReceived(row.firma_url);
          } else if (row?.status === 'cancelado') {
            setWaitingSignature(false);
          }
        }
      )
      .subscribe();

    // 2. Respaldo de polling cada 4 segundos (Realtime ya entrega en <300ms; reduce consultas a la mitad)
    const poller = setInterval(async () => {
      if (resolved) return;
      try {
        const { data } = await supabase
          .from('regularizacion_firma_cola')
          .select('status, firma_url')
          .eq('id', firmaQueueId)
          .maybeSingle();
        if (data?.status === 'firmado' && data?.firma_url) {
          handleSignatureReceived(data.firma_url);
        } else if (data?.status === 'cancelado') {
          setWaitingSignature(false);
        }
      } catch {}
    }, 4000);

    return () => {
      clearInterval(poller);
      supabase.removeChannel(channel);
    };
  }, [waitingSignature, firmaQueueId, activeRegId, stationId]);

  const handleFinalizeAttention = async () => {
    if (!selectedParticipant || !activeRegId) return;
    setFinalizing(true);
    try {
      const { data: finalizedRow, error } = await supabase
        .from('regularizacion_ingresantes')
        .update({
          firma_url: firmaUrl,
          huella_url: huellaUrl,
          ticket_impreso: ticketImpreso,
          documentos_entregados: documentos,
          observacion_anulacion: observacionAnulacion.trim() || avisoIngresosPrevios || null,
          estado: 'Completado',
        })
        .eq('id', activeRegId)
        .select(
          'id, created_at, dni, nombres_apellidos, carrera, modalidad, semestre, anio, numero_ingreso, anula_ingresos_previos, ingresos_previos, documentos_entregados, firma_url, huella_url, station_id, operador_dni, operador_nombre, estado, datos_actualizados'
        )
        .single();
      if (error) throw error;

      setPhase('completed');
      notify('Regularización completada y guardada en la planilla oficial.', 'success');
      // Insertar localmente en Mis Regularizaciones sin descargar 250 filas repetidas (ahorro masivo de egress)
      if (finalizedRow) {
        const typedRow = finalizedRow as RegularizacionIngresante;
        setHistoryList((prev) => [typedRow, ...prev.filter((r) => r.id !== typedRow.id)]);
      }
    } catch (err: any) {
      notify(`Error al finalizar regularización: ${err?.message}`, 'error');
    } finally {
      setFinalizing(false);
    }
  };

  const resetForNextEntrant = () => {
    if (waitingSignature && firmaQueueId) {
      handleCancelMobileSignature();
    }
    setPhase('search');
    setSearchQuery('');
    setSearchResults([]);
    setAllDniAdmissions([]);
    setSelectedParticipant(null);
    setPagoRecord(null);
    setExistingRegWarning(null);
    setDocumentos([]);
    setWizardStepIndex(0);
    setVerifiedSteps({});
    setActiveRegId(null);
    setTicketImpreso(false);
    setHuellaUrl(null);
    setFirmaUrl(null);
    setFirmaQueueId(null);
    setWaitingSignature(false);
  };

  // ============================================================================
  // 7. HISTORIAL DEL OPERADOR (MIS REGULARIZACIONES)
  // ============================================================================
  const filteredHistory = useMemo(() => {
    const myDni = String((user as any).dni || user.id || '').trim();
    const myName = String(user.name || '').trim().toLowerCase();

    return historyList.filter((rec) => {
      const recDni = String(rec.operador_dni || '').trim();
      const recName = String(rec.operador_nombre || '').trim().toLowerCase();
      const isMine = (myDni && recDni === myDni) || (myName && recName === myName);
      if (!isMine) return false;
      if (!historyShowAllDates && historyDateFilter) {
        const recDate = (rec.created_at || '').slice(0, 10);
        if (recDate !== historyDateFilter) return false;
      }
      if (historySearch.trim()) {
        const q = historySearch.trim().toLowerCase();
        const match =
          (rec.dni || '').toLowerCase().includes(q) ||
          (rec.nombres_apellidos || '').toLowerCase().includes(q) ||
          (rec.carrera || '').toLowerCase().includes(q) ||
          (rec.modalidad || '').toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [historyList, user, historyShowAllDates, historyDateFilter, historySearch]);

  const handleReprintFromRecord = useCallback(
    async (rec: RegularizacionIngresante, mode: 'both' | 'caratula') => {
      const hasPrev =
        Boolean(rec.anula_ingresos_previos) ||
        (Array.isArray(rec.ingresos_previos) && rec.ingresos_previos.length > 0) ||
        Number(rec.numero_ingreso || 1) > 1;
      const res = await printRegularizacionTicket80mm(
        {
          stationId: rec.station_id || stationId || 'MESA-01',
          operadorNombre: rec.operador_nombre || user.name,
          dni: rec.dni,
          nombresApellidos: rec.nombres_apellidos,
          carrera: rec.carrera || '',
          area: rec.datos_actualizados?.area || resolveCareerArea(rec.carrera, null),
          modalidad: rec.modalidad || '',
          semestre: rec.semestre || '',
          anio: rec.anio || '',
          procesoDisplay: rec.datos_actualizados?.proceso_display || rec.semestre || '',
          tipoDocumento: rec.datos_actualizados?.tipo_documento || 'DNI',
          codigoMatricula: rec.datos_actualizados?.codigo_matricula || null,
          nota: rec.datos_actualizados?.nota || undefined,
          omerito: rec.datos_actualizados?.omerito || undefined,
          filial: rec.datos_actualizados?.filial || undefined,
          numeroIngreso: rec.numero_ingreso || 1,
          anulaIngresosPrevios: hasPrev,
          ingresosPrevios: rec.ingresos_previos || [],
          documentos: rec.documentos_entregados || [],
          textoConformidad: config.parametros.texto_conformidad_ticket,
          codigoControl: rec.id.slice(0, 8).toUpperCase(),
        },
        selectedPrinter || undefined,
        mode === 'both' ? 'all' : 'caratula'
      );
      if (res.success) {
        const count = res.ticketsPrinted || (mode === 'caratula' ? 1 : hasPrev ? 3 : 2);
        notify(
          mode === 'caratula'
            ? `Ticket Resumen (código de barras) de ${rec.dni} enviado a impresora.`
            : `Reimpresos ${count} tickets con corte automático para DNI ${rec.dni}${hasPrev ? ' (incluye Aviso de Anulación)' : ''}.`,
          'success'
        );
      } else {
        notify(res.error || 'No se pudo reimprimir el ticket.', 'error');
      }
    },
    [stationId, user.name, resolveCareerArea, config.parametros.texto_conformidad_ticket, selectedPrinter]
  );

  const stationOptions = useMemo(() => {
    const count = Math.max(1, Math.min(30, config.parametros?.cantidad_mesas || 12));
    return Array.from({ length: count }, (_, i) => `MESA-${String(i + 1).padStart(2, '0')}`);
  }, [config.parametros?.cantidad_mesas]);

  const activeField = wizardFields[wizardStepIndex];

  // ============================================================================
  // RENDER
  // ============================================================================
  return (
    <div className="p-4 sm:p-6 max-w-[1440px] mx-auto space-y-5 animate-in fade-in duration-300">
      {/* Alerta si aún no se ejecutó el SQL en Supabase */}
      {dbMissingBanner && (
        <div className="p-4 rounded-2xl bg-amber-50 border-2 border-amber-300 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="material-symbols-outlined text-amber-600 text-2xl">database</span>
            <div>
              <p className="text-xs font-black uppercase text-amber-900">
                Migración SQL pendiente en Supabase
              </p>
              <p className="text-xs text-amber-800 font-medium mt-0.5">
                Ejecute una sola vez el script <code>frontend/supabase_regularizacion_migration.sql</code> en su SQL Editor de Supabase para habilitar las 5 tablas de Regularización.
              </p>
            </div>
          </div>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('admin')}
              className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black uppercase"
            >
              Ver en Herramientas
            </button>
          )}
        </div>
      )}

      {/* BARRA SUPERIOR DE VENTANILLA */}
      <div className="bg-slate-900 text-white rounded-2xl p-4 shadow-lg flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="size-11 rounded-xl bg-[#7B1523] border border-rose-400/30 flex items-center justify-center shadow-md">
            <span className="material-symbols-outlined text-2xl">how_to_reg</span>
          </div>
          <div>
            <h1 className="text-lg font-black uppercase tracking-tight leading-tight">
              Regularización de Información y Documentos
            </h1>
            <p className="text-[11px] font-bold text-slate-400 uppercase tracking-widest">
              Doble Pantalla • Biometría DigitalPersona • Firma Android • Ticket 80mm
            </p>
          </div>
        </div>

        {/* Controles de Estación, Pantalla Extendida, QR y Dispositivos */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Estación actual */}
          <button
            type="button"
            onClick={handleReleaseCurrentStation}
            className="h-9 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-black uppercase flex items-center gap-1.5"
            title="Cambiar o liberar número de máquina"
          >
            <span className="material-symbols-outlined text-[16px] text-amber-400">desktop_windows</span>
            <span className="text-amber-300">{stationId || 'SIN MESA'}</span>
            <span className="material-symbols-outlined text-[14px] text-slate-400">swap_horiz</span>
          </button>

          {/* QR Celular Android */}
          {stationId && (
            <button
              type="button"
              onClick={() => setQrModalOpen(true)}
              className={`h-9 px-3 rounded-xl border text-xs font-black uppercase flex items-center gap-1.5 transition-colors ${
                qrLocked
                  ? 'bg-emerald-900/70 border-emerald-500/60 text-emerald-200 hover:bg-emerald-800/70'
                  : 'bg-indigo-700 hover:bg-indigo-600 border-indigo-500 text-white'
              }`}
              title={
                qrLocked
                  ? `Celular vinculado${linkedMobileLabel ? `: ${linkedMobileLabel}` : ''}`
                  : 'Mostrar QR de emparejamiento para AdmisionApp Android'
              }
            >
              <span className="material-symbols-outlined text-[16px]">
                {qrLocked ? 'smartphone' : 'qr_code_2'}
              </span>
              <span className="max-w-[170px] truncate">
                {qrLocked ? linkedMobileLabel || 'Celular Vinculado' : 'QR Celular'}
              </span>
            </button>
          )}

          {/* Pantalla Extendida (Monitor 2) */}
          <button
            type="button"
            onClick={handleToggleExtendedScreen}
            className={`h-9 px-3.5 rounded-xl border text-xs font-black uppercase flex items-center gap-1.5 transition-all ${
              extendedScreenOpen
                ? 'bg-emerald-600 hover:bg-emerald-700 border-emerald-400 text-white shadow-md'
                : 'bg-[#7B1523] hover:bg-red-800 border-rose-500/50 text-white'
            }`}
          >
            <span className="material-symbols-outlined text-[17px]">
              {extendedScreenOpen ? 'connected_tv' : 'cast'}
            </span>
            <span>{extendedScreenOpen ? 'Pantalla 2 Activa' : 'Pantalla Extendida'}</span>
          </button>

          {/* Estado Lector DigitalPersona */}
          <button
            type="button"
            onClick={checkBiometricBridge}
            className={`h-9 px-2.5 rounded-xl border text-[11px] font-black uppercase flex items-center gap-1 ${
              biometricStatus === 'online'
                ? 'bg-slate-800 border-emerald-500/50 text-emerald-300'
                : 'bg-slate-800 border-slate-700 text-slate-400'
            }`}
            title="Verificar estado de BiometricBridge.exe (localhost:8081)"
          >
            <span className="material-symbols-outlined text-[16px]">fingerprint</span>
            <span className="hidden xl:inline">
              {biometricStatus === 'online'
                ? readerConnected
                  ? 'Lector OK'
                  : 'Bridge OK'
                : 'Sin Lector'}
            </span>
          </button>

          {/* Impresora 80mm (Electron) */}
          {printers.length > 0 && (
            <select
              value={selectedPrinter}
              onChange={(e) => {
                setSelectedPrinter(e.target.value);
                savePrinterName(e.target.value);
              }}
              className="h-9 px-2.5 rounded-xl bg-slate-800 border border-slate-700 text-[11px] font-bold text-slate-200 max-w-[160px] truncate outline-none"
              title="Impresora térmica 80mm"
            >
              <option value="">Impresora Predet.</option>
              {printers.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* PESTAÑAS INTERNAS */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-2">
        <button
          type="button"
          onClick={() => setActiveTab('atencion')}
          className={`px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 transition-all ${
            activeTab === 'atencion'
              ? 'bg-[#7B1523] text-white shadow-sm'
              : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
          }`}
        >
          <span className="material-symbols-outlined text-[17px]">support_agent</span>
          Atención en Ventanilla
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('mis_atenciones');
            fetchHistory();
          }}
          className={`px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 transition-all ${
            activeTab === 'mis_atenciones'
              ? 'bg-[#7B1523] text-white shadow-sm'
              : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
          }`}
        >
          <span className="material-symbols-outlined text-[17px]">assignment_ind</span>
          Mis Regularizaciones ({historyList.length})
        </button>

        {canUseSupervision && (
          <button
            type="button"
            onClick={() => setActiveTab('supervision')}
            className={`px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 transition-all ${
              activeTab === 'supervision'
                ? 'bg-slate-900 text-amber-300 shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <span className="material-symbols-outlined text-[17px]">qr_code_scanner</span>
            Supervisión Física
          </button>
        )}

        {isAdmin && (
          <button
            type="button"
            onClick={() => setActiveTab('avance_admin')}
            className={`px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 transition-all ${
              activeTab === 'avance_admin'
                ? 'bg-[#7B1523] text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            <span className="material-symbols-outlined text-[17px]">analytics</span>
            Avance y Planilla Oficial (Admin)
          </button>
        )}

        {isAdmin && (
          <button
            type="button"
            onClick={() => setActiveTab('admin')}
            className={`px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 transition-all ml-auto ${
              activeTab === 'admin'
                ? 'bg-slate-900 text-amber-300 shadow-sm'
                : 'bg-amber-50 border border-amber-300 text-amber-900 hover:bg-amber-100'
            }`}
          >
            <span className="material-symbols-outlined text-[17px]">admin_panel_settings</span>
            Herramientas y Config. (Solo Admin)
          </button>
        )}
      </div>

      {/* ==================================================================== */}
      {/* TAB 1: ATENCIÓN EN VENTANILLA                                        */}
      {/* ==================================================================== */}
      {activeTab === 'atencion' && (
        <>
          {/* PASO 0: SELECTOR OBLIGATORIO DE NÚMERO DE MÁQUINA (ANTI-COLISIÓN) */}
          {showStationSelector ? (
            <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm max-w-4xl mx-auto space-y-6">
              <div className="text-center space-y-2">
                <div className="size-16 rounded-2xl bg-rose-50 text-[#7B1523] border border-rose-200 mx-auto flex items-center justify-center">
                  <span className="material-symbols-outlined text-4xl">desktop_windows</span>
                </div>
                <h2 className="text-xl sm:text-2xl font-black text-slate-900 uppercase tracking-tight">
                  Paso Inicial: Seleccione el N° de Máquina / Ventanilla
                </h2>
                <p className="text-xs sm:text-sm text-slate-500 font-medium max-w-xl mx-auto">
                  Cada computadora tiene una mesa fija para enlazar su celular Android de firma sin cruzarse con otras ventanillas. Las mesas ocupadas por otra PC aparecen bloqueadas.
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                {stationOptions.map((st) => {
                  const rec = estaciones.find((e) => e.station_id === st);
                  const lastHb = rec?.pc_heartbeat_at ? new Date(rec.pc_heartbeat_at).getTime() : 0;
                  const isMine = rec?.pc_instance_id === pcInstanceId;
                  const isOccupiedByOther =
                    Boolean(rec?.pc_instance_id) && !isMine && Date.now() - lastHb < 120000;

                  return (
                    <button
                      key={st}
                      type="button"
                      disabled={isOccupiedByOther && !isAdmin}
                      onClick={() => handleClaimStation(st)}
                      className={`p-4 rounded-2xl border-2 text-left transition-all flex flex-col gap-1.5 ${
                        isOccupiedByOther
                          ? isAdmin
                            ? 'border-rose-300 bg-rose-50/70 hover:border-rose-500 cursor-pointer'
                            : 'border-rose-200 bg-rose-50/60 opacity-65 cursor-not-allowed'
                          : isMine
                            ? 'border-emerald-500 bg-emerald-50 shadow-sm'
                            : 'border-slate-200 bg-slate-50 hover:border-[#7B1523] hover:bg-rose-50/40'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-base font-black text-slate-900">{st}</span>
                        <span
                          className={`size-2.5 rounded-full ${
                            isOccupiedByOther
                              ? 'bg-rose-500'
                              : isMine
                                ? 'bg-emerald-500'
                                : 'bg-slate-300'
                          }`}
                        />
                      </div>
                      <span
                        className={`text-[10px] font-black uppercase ${
                          isOccupiedByOther
                            ? 'text-rose-700'
                            : isMine
                              ? 'text-emerald-700'
                              : 'text-slate-500'
                        }`}
                      >
                        {isOccupiedByOther
                          ? `🔒 Ocupada (${rec?.operador_nombre?.split(' ')[0] || 'PC'})`
                          : isMine
                            ? '✓ Tu PC actual'
                            : 'Disponible'}
                      </span>
                      {rec?.qr_bloqueado && (
                        <span className="text-[9px] font-bold text-indigo-700">📱 Celular vinculado</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {/* PASO 1: BUSCADOR DE INGRESANTE */}
              {phase === 'search' && (
                <div className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm max-w-3xl mx-auto space-y-5">
                  <div className="text-center space-y-1">
                    <span className="px-3 py-1 rounded-full bg-rose-50 border border-rose-200 text-[#7B1523] text-[10px] font-black uppercase tracking-widest">
                      Ventanilla Activa: {stationId}
                    </span>
                    <h2 className="text-2xl font-black text-slate-900 uppercase tracking-tight pt-1">
                      Buscar Ingresante para Regularización
                    </h2>
                    <p className="text-xs text-slate-500 font-medium">
                      Escanee el DNI con lector de código de barras o busque por apellidos y nombres.
                    </p>
                  </div>

                  <form onSubmit={handleSearch} className="flex gap-2">
                    <div className="relative flex-1">
                      <span className="material-symbols-outlined absolute left-4 top-1/2 -translate-y-1/2 text-slate-400">
                        badge
                      </span>
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Ingrese DNI (8 dígitos) o Apellidos y Nombres..."
                        autoFocus
                        className="w-full h-14 pl-12 pr-4 rounded-2xl border-2 border-slate-200 bg-slate-50 focus:bg-white focus:border-[#7B1523] outline-none font-bold text-base transition-all"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={searching || !searchQuery.trim()}
                      className="h-14 px-7 rounded-2xl bg-[#7B1523] hover:bg-red-900 text-white font-black uppercase text-xs tracking-widest shadow-md flex items-center gap-2 disabled:opacity-50"
                    >
                      <span className="material-symbols-outlined">
                        {searching ? 'progress_activity' : 'search'}
                      </span>
                      Buscar
                    </button>
                  </form>

                  {/* Resultados múltiples por nombre */}
                  {searchResults.length > 0 && (
                    <div className="border border-slate-200 rounded-2xl overflow-hidden divide-y divide-slate-100">
                      {searchResults.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => loadParticipantFullContext(p)}
                          className="w-full p-3.5 hover:bg-rose-50/50 text-left flex items-center justify-between gap-3 transition-colors"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-black text-slate-900 uppercase truncate">{p.NOMBRE}</p>
                            <p className="text-xs font-bold text-slate-500">
                              DNI: <span className="font-mono text-slate-800">{p.CODPOSTULANTE}</span> • {p.CARRERA} •{' '}
                              {p.MODALIDAD} ({p.SEMESTRE})
                            </p>
                          </div>
                          <span className="px-3 py-1.5 rounded-xl bg-[#7B1523] text-white text-[10px] font-black uppercase shrink-0">
                            Seleccionar →
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* PASO 2: COMPUERTA PRE-REGULARIZACIÓN (PAGO + REINGRESOS + CHECKLIST POR MODALIDAD) */}
              {phase === 'precheck' && selectedParticipant && (
                <div className="space-y-5">
                  {/* Cabecera del Ingresante + Selector si tiene múltiples ingresos */}
                  <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded-lg bg-slate-900 text-amber-300 font-mono text-xs font-black">
                          DNI: {selectedParticipant.CODPOSTULANTE}
                        </span>
                        <span className="px-2.5 py-0.5 rounded-lg bg-rose-100 text-[#7B1523] text-xs font-black uppercase">
                          {numeroIngreso}° Ingreso
                        </span>
                        {existingRegWarning && (
                          <span className="px-2.5 py-0.5 rounded-lg bg-amber-100 border border-amber-300 text-amber-900 text-[11px] font-black uppercase">
                            ⚠️ Ya regularizado el {new Date(existingRegWarning.created_at).toLocaleDateString('es-PE')}
                          </span>
                        )}
                      </div>
                      <h2 className="text-xl sm:text-2xl font-black text-slate-900 uppercase">
                        {selectedParticipant.NOMBRE}
                      </h2>
                      <p className="text-sm font-bold text-slate-600">
                        {selectedParticipant.CARRERA} — <span className="text-[#7B1523]">{selectedParticipant.MODALIDAD}</span>{' '}
                        ({selectedParticipant.SEMESTRE || selectedParticipant.ANIO})
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      {allDniAdmissions.length > 1 && (
                        <select
                          value={selectedParticipant.id}
                          onChange={(e) => {
                            const found = allDniAdmissions.find((a) => a.id === e.target.value);
                            if (found) loadParticipantFullContext(found);
                          }}
                          className="h-10 px-3 rounded-xl border border-slate-300 text-xs font-bold bg-slate-50"
                          title="Seleccionar qué ingreso desea regularizar"
                        >
                          {allDniAdmissions.map((a) => (
                            <option key={a.id} value={a.id}>
                              Regularizar: {a.SEMESTRE} — {a.CARRERA}
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        onClick={resetForNextEntrant}
                        className="h-10 px-3.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-black uppercase"
                      >
                        Cambiar DNI
                      </button>
                    </div>
                  </div>

                  {/* Alerta de Proceso Activo / Reserva de Vacante */}
                  {(processValidation.hasActiveFilter || processValidation.viaReserva) && (
                    <div
                      className={`p-4 rounded-2xl border-2 flex flex-wrap items-center justify-between gap-3 ${
                        processValidation.viaReserva
                          ? 'bg-sky-50 border-sky-400 text-sky-950'
                          : processValidation.ok
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                            : 'bg-rose-50 border-rose-500 text-rose-900'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <span className="material-symbols-outlined text-3xl">
                          {processValidation.viaReserva
                            ? 'event_available'
                            : processValidation.ok
                              ? 'verified'
                              : 'block'}
                        </span>
                        <div>
                          <p className="text-xs font-black uppercase tracking-wider">
                            {processValidation.ok
                              ? processValidation.label
                              : `BLOQUEADO: ${processValidation.label}`}
                          </p>
                          <p className="text-xs font-bold opacity-90">
                            {processValidation.ok
                              ? processValidation.detail
                              : `${processValidation.detail} No se permite continuar (aplica a operadores y administrador).`}
                          </p>
                        </div>
                      </div>
                      {processValidation.viaReserva && (
                        <span className="px-3 py-1 rounded-xl bg-sky-600 text-white text-[11px] font-black uppercase">
                          Ticket: {processValidation.procesoDisplay}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Alerta de Verificación de Pago */}
                  <div
                    className={`p-4 rounded-2xl border-2 flex flex-wrap items-center justify-between gap-3 ${
                      pagoRecord?.habilitado
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                        : config.parametros.exigir_padron_pagos
                          ? 'bg-rose-50 border-rose-400 text-rose-900'
                          : 'bg-amber-50 border-amber-300 text-amber-900'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span className="material-symbols-outlined text-3xl">
                        {pagoRecord?.habilitado ? 'verified' : 'payments'}
                      </span>
                      <div>
                        <p className="text-xs font-black uppercase tracking-wider">
                          {pagoRecord?.habilitado
                            ? 'PAGO VERIFICADO EN PADRÓN — INGRESANTE HABILITADO'
                            : config.parametros.exigir_padron_pagos
                              ? 'BLOQUEADO: EL DNI NO FIGURA EN EL PADRÓN DE PAGOS HABILITADOS'
                              : 'AVISO: EL DNI NO FIGURA EN EL PADRÓN DE PAGOS (MODO INFORMATIVO)'}
                        </p>
                        <p className="text-xs font-bold opacity-85">
                          {pagoRecord?.habilitado
                            ? `Recibo: ${pagoRecord.recibo_pago || 'Registrado'} ${pagoRecord.monto ? `• Monto: ${pagoRecord.monto}` : ''} ${pagoRecord.proceso ? `• Proceso: ${pagoRecord.proceso}` : ''}`
                            : 'Verifique el voucher físico del estudiante o solicite al Administrador cargarlo en el padrón.'}
                        </p>
                      </div>
                    </div>

                    {!pagoRecord?.habilitado && isAdmin && (
                      <button
                        type="button"
                        onClick={handleQuickEnablePaymentAsAdmin}
                        className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase"
                      >
                        + Habilitar DNI Ahora (Admin)
                      </button>
                    )}
                  </div>

                  {/* Alerta de Reingreso (2°, 3° Ingreso — Anulación de ingresos previos) */}
                  {anulaIngresosPrevios && (
                    <div className="p-4 rounded-2xl bg-red-50 border-2 border-red-400 space-y-2">
                      <div className="flex items-center gap-2 text-red-900">
                        <span className="material-symbols-outlined text-red-600 text-2xl">warning</span>
                        <h3 className="text-sm font-black uppercase">
                          ATENCIÓN: {numeroIngreso}° INGRESO — SE ANULAN INGRESOS ANTERIORES
                        </h3>
                      </div>
                      <p className="text-xs font-bold text-red-800">
                        Este DNI presenta {ingresosPrevios.length} ingreso(s) previo(s) en la tabla{' '}
                        <code>participantes</code> que quedan anulados al concretar este nuevo ingreso:
                      </p>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {ingresosPrevios.map((prev, idx) => (
                          <div
                            key={prev.id || idx}
                            className="p-2.5 rounded-xl bg-white border border-red-200 text-xs font-bold text-red-900"
                          >
                            <div className="uppercase font-black">{prev.carrera}</div>
                            <div className="text-[11px] text-red-700">
                              {prev.modalidad} • Semestre: {prev.semestre || prev.anio} • Nota: {prev.nota || '-'}
                            </div>
                          </div>
                        ))}
                      </div>
                      <input
                        type="text"
                        value={observacionAnulacion}
                        onChange={(e) => setObservacionAnulacion(e.target.value)}
                        placeholder="Observación adicional de anulación (opcional)..."
                        className="w-full h-9 px-3 rounded-xl border border-red-200 bg-white text-xs font-bold text-slate-800 outline-none focus:border-red-500"
                      />
                    </div>
                  )}

                  {/* Checklist Pre-Regularización según Modalidad + Marcar Todos */}
                  <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                      <div>
                        <h3 className="text-sm font-black uppercase text-slate-900 flex items-center gap-2">
                          <span className="material-symbols-outlined text-[#7B1523]">fact_check</span>
                          Verificación Previa de Requisitos ({documentos.filter((d) => d.entregado).length}/{documentos.length})
                        </h3>
                        <p className="text-[11px] font-bold text-slate-500">
                          {matchedModalityLabel
                            ? `Lista personalizada para modalidad: ${matchedModalityLabel}`
                            : 'Aplicando lista de Requisitos Generales (Base)'}
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const allChecked = documentos.every((d) => d.entregado);
                            setDocumentos((prev) => prev.map((d) => ({ ...d, entregado: !allChecked })));
                          }}
                          className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase flex items-center gap-1.5 shadow-sm"
                        >
                          <span className="material-symbols-outlined text-[16px]">done_all</span>
                          {documentos.every((d) => d.entregado) ? 'Desmarcar Todos' : 'Marcar Todos'}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {documentos.map((doc) => (
                        <label
                          key={doc.id}
                          className={`p-3.5 rounded-xl border-2 flex items-center gap-3 cursor-pointer transition-all ${
                            doc.entregado
                              ? 'border-emerald-500 bg-emerald-50/70'
                              : 'border-slate-200 bg-slate-50 hover:border-slate-300'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={doc.entregado}
                            onChange={() =>
                              setDocumentos((prev) =>
                                prev.map((item) =>
                                  item.id === doc.id ? { ...item, entregado: !item.entregado } : item
                                )
                              )
                            }
                            className="size-5 rounded accent-emerald-600 shrink-0"
                          />
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-black text-slate-800">{doc.nombre}</p>
                            <span
                              className={`text-[10px] font-black uppercase ${
                                doc.obligatorio ? 'text-rose-600' : 'text-slate-400'
                              }`}
                            >
                              {doc.obligatorio ? 'Obligatorio' : 'Opcional'}
                            </span>
                          </div>
                        </label>
                      ))}
                    </div>

                    <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100">
                      <p className="text-xs font-bold text-slate-500">
                        {!canStartRegularization
                          ? 'Complete los requisitos obligatorios (y verifique el pago si está exigido) para iniciar.'
                          : 'Requisitos conformes. Puede iniciar la verificación guiada en Pantalla 2.'}
                      </p>
                      <button
                        type="button"
                        disabled={!canStartRegularization}
                        onClick={() => {
                          setWizardStepIndex(0);
                          setPhase('wizard');
                        }}
                        className="h-12 px-6 rounded-2xl bg-[#7B1523] hover:bg-red-900 disabled:opacity-40 text-white text-xs font-black uppercase tracking-widest shadow-md flex items-center gap-2"
                      >
                        <span>Iniciar Regularización Paso a Paso</span>
                        <span className="material-symbols-outlined">arrow_forward</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* PASO 3: ASISTENTE PASO A PASO (SINCRONIZADO EN VIVO CON PANTALLA 2) */}
              {phase === 'wizard' && selectedParticipant && activeField && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                  {/* Columna izquierda: Lista de pasos */}
                  <div className="lg:col-span-4 bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-2">
                    <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                      <h3 className="text-xs font-black uppercase tracking-widest text-slate-500">
                        Pasos de Verificación
                      </h3>
                      <span className="text-xs font-black text-[#7B1523]">
                        {wizardStepIndex + 1} / {wizardFields.length}
                      </span>
                    </div>

                    {wizardFields.map((f, idx) => {
                      const isCurrent = idx === wizardStepIndex;
                      const isDone = Boolean(verifiedSteps[f.key]);
                      return (
                        <button
                          key={f.key}
                          type="button"
                          onClick={() => setWizardStepIndex(idx)}
                          className={`w-full text-left px-3 py-2.5 rounded-xl border-2 flex items-center justify-between gap-2 transition-all ${
                            isCurrent
                              ? 'border-[#7B1523] bg-rose-50 text-[#7B1523]'
                              : isDone
                                ? 'border-emerald-200 bg-emerald-50/50 text-emerald-900'
                                : 'border-slate-100 bg-slate-50 text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-[11px] font-black uppercase truncate">
                              {idx + 1}. {f.label}
                            </div>
                            <div className="text-[10px] font-bold opacity-75 truncate">{f.value}</div>
                          </div>
                          <span className="material-symbols-outlined text-[18px] shrink-0">
                            {isDone ? 'check_circle' : f.editable ? 'edit' : 'lock'}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Columna derecha: Editor del Campo Activo */}
                  <div className="lg:col-span-8 bg-white rounded-2xl border border-slate-200 p-6 shadow-sm flex flex-col justify-between gap-6">
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                        <div>
                          <span className="text-[10px] font-black uppercase tracking-widest text-[#7B1523]">
                            Mostrando en Pantalla 2 (Ingresante) • Paso {wizardStepIndex + 1} de {wizardFields.length}
                          </span>
                          <h2 className="text-xl font-black text-slate-900 uppercase">{activeField.label}</h2>
                        </div>
                        <span
                          className={`px-3 py-1 rounded-full text-[10px] font-black uppercase ${
                            activeField.editable
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          {activeField.editable ? 'Dato Personal Editable' : 'Solo Lectura (Oficial)'}
                        </span>
                      </div>

                      {/* Controles específicos por campo */}
                      {activeField.key === 'DOCUMENTO' && (
                        <div className="space-y-4">
                          <div className="p-5 rounded-2xl bg-slate-50 border-2 border-slate-200 space-y-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <p className="text-xs font-black uppercase text-slate-500">
                                  Tipo y Número de Documento de Identidad
                                </p>
                                <p className="text-[11px] text-slate-400 font-medium">
                                  Bloqueado por seguridad para evitar borrar dígitos por error. Use el lápiz solo si el ingresante usa C.E. / Pasaporte o requiere corrección.
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => setIsEditingDocument((prev) => !prev)}
                                className={`px-3.5 py-2 rounded-xl text-xs font-black uppercase flex items-center gap-1.5 border transition-colors ${
                                  isEditingDocument
                                    ? 'bg-emerald-600 border-emerald-600 text-white'
                                    : 'bg-white border-slate-300 text-slate-700 hover:border-[#7B1523] hover:text-[#7B1523]'
                                }`}
                                title="Activar o bloquear edición de documento"
                              >
                                <span className="material-symbols-outlined text-[16px]">
                                  {isEditingDocument ? 'lock_open' : 'edit'}
                                </span>
                                {isEditingDocument ? 'Bloquear Edición' : 'Editar Documento'}
                              </button>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                              <div>
                                <label className="text-[10px] font-black uppercase text-slate-500 block mb-1">
                                  Tipo de Documento
                                </label>
                                <select
                                  value={personalForm.tipo_documento}
                                  disabled={!isEditingDocument}
                                  onChange={(e) =>
                                    setPersonalForm((prev) => ({ ...prev, tipo_documento: e.target.value }))
                                  }
                                  className="w-full h-12 px-3 rounded-xl border-2 border-slate-300 bg-white font-black text-sm disabled:bg-slate-100 disabled:text-slate-600 outline-none focus:border-[#7B1523]"
                                >
                                  <option value="DNI">DNI</option>
                                  <option value="CE">Carnet de Extranjería (CE)</option>
                                  <option value="PASAPORTE">Pasaporte</option>
                                </select>
                              </div>
                              <div className="sm:col-span-2">
                                <label className="text-[10px] font-black uppercase text-slate-500 block mb-1">
                                  Número de Documento
                                </label>
                                <input
                                  type="text"
                                  value={personalForm.CODPOSTULANTE}
                                  disabled={!isEditingDocument}
                                  onChange={(e) =>
                                    setPersonalForm((prev) => ({
                                      ...prev,
                                      CODPOSTULANTE: e.target.value.toUpperCase().trim(),
                                    }))
                                  }
                                  className="w-full h-12 px-4 rounded-xl border-2 border-slate-300 bg-white font-mono font-black text-xl tracking-wider disabled:bg-slate-100 disabled:text-slate-700 outline-none focus:border-[#7B1523]"
                                />
                              </div>
                            </div>
                          </div>
                        </div>
                      )}

                      {activeField.key === 'NOMBRE' && (
                        <div className="space-y-2">
                          <label className="text-xs font-black uppercase text-slate-500">
                            Apellidos y Nombres (Formato Oficial)
                          </label>
                          <input
                            type="text"
                            value={personalForm.NOMBRE}
                            onChange={(e) =>
                              setPersonalForm((prev) => ({ ...prev, NOMBRE: e.target.value.toUpperCase() }))
                            }
                            className="w-full h-14 px-4 rounded-2xl border-2 border-slate-300 focus:border-[#7B1523] outline-none text-lg font-black uppercase"
                          />
                        </div>
                      )}

                      {activeField.key === 'ACADEMICO' && (
                        <div className="p-5 rounded-2xl bg-slate-100 border border-slate-200 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-black uppercase text-slate-500">Carrera Profesional</p>
                            {selectedParticipantArea && (
                              <span className="px-2.5 py-0.5 rounded-lg bg-slate-900 text-amber-300 text-xs font-black uppercase">
                                ÁREA {selectedParticipantArea}
                              </span>
                            )}
                          </div>
                          <p className="text-xl font-black text-[#7B1523] uppercase">{selectedParticipant.CARRERA}</p>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 text-xs font-bold">
                            <div>
                              <span className="text-slate-400 block text-[10px]">MODALIDAD</span>
                              {selectedParticipant.MODALIDAD}
                            </div>
                            <div>
                              <span className="text-slate-400 block text-[10px]">PROCESO</span>
                              {processValidation.procesoDisplay || selectedParticipant.SEMESTRE || selectedParticipant.ANIO}
                            </div>
                            <div>
                              <span className="text-slate-400 block text-[10px]">ORDEN MÉRITO</span>
                              {selectedParticipant.OMERITO || '-'}
                            </div>
                            <div>
                              <span className="text-slate-400 block text-[10px]">NOTA</span>
                              {selectedParticipant.NOTA || '-'}
                            </div>
                          </div>
                        </div>
                      )}

                      {activeField.key === 'NACIMIENTO_SEXO' && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label className="text-xs font-black uppercase text-slate-500 block mb-1">
                              Fecha de Nacimiento
                            </label>
                            <input
                              type="date"
                              value={personalForm.fecha_nacimiento}
                              onChange={(e) =>
                                setPersonalForm((prev) => ({ ...prev, fecha_nacimiento: e.target.value }))
                              }
                              className="w-full h-12 px-4 rounded-xl border-2 border-slate-300 focus:border-[#7B1523] outline-none font-bold"
                            />
                          </div>
                          <div>
                            <label className="text-xs font-black uppercase text-slate-500 block mb-1">Sexo</label>
                            <select
                              value={personalForm.sexo}
                              onChange={(e) => setPersonalForm((prev) => ({ ...prev, sexo: e.target.value }))}
                              className="w-full h-12 px-4 rounded-xl border-2 border-slate-300 focus:border-[#7B1523] outline-none font-bold bg-white"
                            >
                              <option value="">-- Seleccione --</option>
                              <option value="MASCULINO">MASCULINO</option>
                              <option value="FEMENINO">FEMENINO</option>
                            </select>
                          </div>
                        </div>
                      )}

                      {activeField.key === 'TELEFONO' && (
                        <div>
                          <label className="text-xs font-black uppercase text-slate-500 block mb-1">
                            Teléfono / Celular
                          </label>
                          <input
                            type="text"
                            value={personalForm.telefono}
                            onChange={(e) => setPersonalForm((prev) => ({ ...prev, telefono: e.target.value }))}
                            placeholder="Ej: 984123456"
                            className="w-full h-14 px-4 rounded-2xl border-2 border-slate-300 focus:border-[#7B1523] outline-none text-lg font-black"
                          />
                        </div>
                      )}

                      {activeField.key === 'EMAIL' && (
                        <div>
                          <label className="text-xs font-black uppercase text-slate-500 block mb-1">
                            Correo Electrónico
                          </label>
                          <input
                            type="email"
                            value={personalForm.email}
                            onChange={(e) =>
                              setPersonalForm((prev) => ({ ...prev, email: e.target.value.trim() }))
                            }
                            placeholder="ejemplo@gmail.com"
                            className="w-full h-14 px-4 rounded-2xl border-2 border-slate-300 focus:border-[#7B1523] outline-none text-base font-bold"
                          />
                        </div>
                      )}

                      {activeField.key === 'DIRECCION' && (
                        <div className="space-y-4">
                          <div>
                            <label className="text-xs font-black uppercase text-slate-500 block mb-1">
                              Dirección Actual (Av. / Calle / Urb. / N°)
                            </label>
                            <input
                              type="text"
                              value={personalForm.direccion}
                              onChange={(e) =>
                                setPersonalForm((prev) => ({ ...prev, direccion: e.target.value.toUpperCase() }))
                              }
                              placeholder="AV. / CALLE / URB. / N°..."
                              className="w-full h-14 px-4 rounded-2xl border-2 border-slate-300 focus:border-[#7B1523] outline-none text-base font-bold uppercase"
                            />
                          </div>

                          <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5">
                            <label className="text-xs font-black uppercase text-slate-600 block">
                              Distrito de Domicilio (escriba el distrito para elegir rápido)
                            </label>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                              <div className="sm:col-span-2 relative">
                                <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-[18px]">
                                  location_on
                                </span>
                                <input
                                  type="text"
                                  value={domicilioDistritoQuery}
                                  onChange={(e) => setDomicilioDistritoQuery(e.target.value)}
                                  placeholder="Tipee el distrito (ej: Wanchaq, San Sebastian, Sicuani)..."
                                  className="w-full h-11 pl-10 pr-3 rounded-xl border-2 border-slate-300 bg-white focus:border-[#7B1523] outline-none text-xs font-bold"
                                />
                              </div>
                              <input
                                type="text"
                                value={personalForm.ubigeo_domicilio}
                                onChange={(e) =>
                                  setPersonalForm((prev) => ({ ...prev, ubigeo_domicilio: e.target.value }))
                                }
                                placeholder="Ubigeo (6 díg.)"
                                className="h-11 px-3 rounded-xl border-2 border-slate-300 bg-white focus:border-[#7B1523] outline-none font-mono font-black text-xs"
                              />
                            </div>

                            {domicilioUbigeoLabel && (
                              <div className="text-xs font-black text-emerald-800 bg-emerald-50 border border-emerald-200 px-3 py-2 rounded-xl flex items-center justify-between gap-2">
                                <span>📍 {domicilioUbigeoLabel}</span>
                                <span className="font-mono text-[11px]">
                                  Ubigeo: {personalForm.ubigeo_domicilio.padStart(6, '0')}
                                </span>
                              </div>
                            )}

                            {domicilioDistritoResults.length > 0 && (
                              <div className="border border-slate-200 bg-white rounded-xl divide-y divide-slate-100 max-h-48 overflow-y-auto shadow-sm">
                                {domicilioDistritoResults.map((u, i) => {
                                  const padded = String(u.ubigeo || '').padStart(6, '0');
                                  const label = `${String(u.departamento || '').toUpperCase()} / ${String(u.provincia || '').toUpperCase()} / ${String(u.distrito || '').toUpperCase()}`;
                                  return (
                                    <button
                                      key={i}
                                      type="button"
                                      onClick={() => {
                                        setPersonalForm((prev) => ({ ...prev, ubigeo_domicilio: padded }));
                                        setDomicilioUbigeoLabel(label);
                                        setDomicilioDistritoQuery('');
                                        setDomicilioDistritoResults([]);
                                      }}
                                      className="w-full text-left px-3 py-2 hover:bg-rose-50 text-xs font-bold flex items-center justify-between gap-2"
                                    >
                                      <span>
                                        <b className="text-[#7B1523]">{u.distrito}</b> — {u.provincia} ({u.departamento})
                                      </span>
                                      <span className="font-mono text-[11px] text-slate-500">{padded}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      {activeField.key === 'UBIGEO' && (
                        <div className="space-y-3">
                          {ubigeoLabel && (
                            <div className="p-4 rounded-2xl bg-emerald-50 border-2 border-emerald-300 flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <span className="text-[10px] font-black uppercase text-emerald-700 block">
                                  Ubicación de Nacimiento Actual (mostrada en Pantalla 2)
                                </span>
                                <p className="text-lg font-black text-emerald-950">{ubigeoLabel}</p>
                              </div>
                              <span className="px-3 py-1 rounded-xl bg-white border border-emerald-300 font-mono text-xs font-black text-emerald-800">
                                Ubigeo: {personalForm.ubigeo.padStart(6, '0')}
                              </span>
                            </div>
                          )}

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div className="sm:col-span-2 relative">
                              <label className="text-xs font-black uppercase text-slate-500 block mb-1">
                                Buscar por Distrito de Nacimiento
                              </label>
                              <input
                                type="text"
                                value={ubigeoQuery}
                                onChange={(e) => setUbigeoQuery(e.target.value)}
                                placeholder="Escriba el distrito (ej: Cusco, Wanchaq, Sicuani, Abancay)..."
                                className="w-full h-12 px-4 rounded-xl border-2 border-slate-300 focus:border-[#7B1523] outline-none font-bold text-sm"
                              />
                            </div>
                            <div>
                              <label className="text-xs font-black uppercase text-slate-500 block mb-1">
                                Código Ubigeo
                              </label>
                              <input
                                type="text"
                                value={personalForm.ubigeo}
                                onChange={(e) => setPersonalForm((prev) => ({ ...prev, ubigeo: e.target.value }))}
                                placeholder="Ej: 080101"
                                className="w-full h-12 px-4 rounded-xl border-2 border-slate-300 focus:border-[#7B1523] outline-none font-mono font-black"
                              />
                            </div>
                          </div>

                          {ubigeoResults.length > 0 && (
                            <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-52 overflow-y-auto shadow-sm">
                              {ubigeoResults.map((u, i) => {
                                const padded = String(u.ubigeo || '').padStart(6, '0');
                                const label = `${String(u.departamento || '').toUpperCase()} / ${String(u.provincia || '').toUpperCase()} / ${String(u.distrito || '').toUpperCase()}`;
                                return (
                                  <button
                                    key={i}
                                    type="button"
                                    onClick={() => {
                                      setPersonalForm((prev) => ({ ...prev, ubigeo: padded }));
                                      setUbigeoLabel(label);
                                      setUbigeoQuery('');
                                      setUbigeoResults([]);
                                    }}
                                    className="w-full text-left px-3.5 py-2.5 hover:bg-rose-50 text-xs font-bold flex items-center justify-between gap-2"
                                  >
                                    <span>
                                      <b className="text-[#7B1523]">{u.distrito}</b> — {u.provincia} ({u.departamento})
                                    </span>
                                    <span className="font-mono text-slate-500">{padded}</span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}

                      {activeField.key === 'COLEGIO_DISCAP' && (
                        <div className="space-y-4">
                          {/* Colegio con nombre resuelto + Lupa de búsqueda en tabla `colegios` */}
                          <div className="p-4 rounded-2xl bg-slate-50 border-2 border-slate-200 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <label className="text-[10px] font-black uppercase text-slate-500 block">
                                  Colegio de Procedencia (Mostrado por Nombre)
                                </label>
                                <p className="text-base font-black text-slate-900 uppercase mt-0.5">
                                  {resolvedSchoolInfo
                                    ? resolvedSchoolInfo.nombre_ie
                                    : personalForm.colegio || 'SIN COLEGIO REGISTRADO'}
                                </p>
                                {resolvedSchoolInfo && (
                                  <p className="text-[11px] font-bold text-slate-500">
                                    Cód. Modular: <span className="font-mono text-slate-700">{resolvedSchoolInfo.codigo_modular}</span>
                                    {resolvedSchoolInfo.tipo_gestion ? ` • ${resolvedSchoolInfo.tipo_gestion}` : ''}
                                    {resolvedSchoolInfo.distrito
                                      ? ` • ${resolvedSchoolInfo.departamento || ''} / ${resolvedSchoolInfo.provincia || ''} / ${resolvedSchoolInfo.distrito}`
                                      : ''}
                                  </p>
                                )}
                              </div>

                              <button
                                type="button"
                                onClick={() => setShowSchoolSearch((prev) => !prev)}
                                className="px-3.5 py-2 rounded-xl bg-[#7B1523] hover:bg-red-900 text-white text-xs font-black uppercase flex items-center gap-1.5 shadow-xs"
                                title="Buscar colegio en catálogo oficial por nombre o código modular"
                              >
                                <span className="material-symbols-outlined text-[16px]">search</span>
                                {showSchoolSearch ? 'Cerrar Buscador' : 'Buscar Colegio'}
                              </button>
                            </div>

                            {showSchoolSearch && (
                              <div className="space-y-2 pt-2 border-t border-slate-200">
                                <div className="relative">
                                  <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-[18px]">
                                    search
                                  </span>
                                  <input
                                    type="text"
                                    value={schoolSearchQuery}
                                    onChange={(e) => setSchoolSearchQuery(e.target.value)}
                                    autoFocus
                                    placeholder="Busque por nombre de colegio o código modular (ej: Ciencias, Garcilaso, 0234567)..."
                                    className="w-full h-11 pl-10 pr-4 rounded-xl border-2 border-[#7B1523]/40 bg-white focus:border-[#7B1523] outline-none text-xs font-bold"
                                  />
                                </div>
                                {searchingSchool && (
                                  <p className="text-[11px] font-bold text-slate-400">Buscando en tabla colegios...</p>
                                )}
                                {schoolSearchResults.length > 0 && (
                                  <div className="border border-slate-200 bg-white rounded-xl divide-y divide-slate-100 max-h-52 overflow-y-auto shadow-sm">
                                    {schoolSearchResults.map((col) => (
                                      <button
                                        key={col.id || col.codigo_modular}
                                        type="button"
                                        onClick={() => {
                                          setPersonalForm((prev) => ({
                                            ...prev,
                                            colegio: String(col.codigo_modular || col.nombre_ie),
                                          }));
                                          setResolvedSchoolInfo({
                                            codigo_modular: col.codigo_modular,
                                            nombre_ie: col.nombre_ie,
                                            distrito: col.distrito,
                                            provincia: col.provincia,
                                            departamento: col.departamento,
                                            tipo_gestion: col.tipo_gestion,
                                          });
                                          setShowSchoolSearch(false);
                                          setSchoolSearchQuery('');
                                          setSchoolSearchResults([]);
                                        }}
                                        className="w-full text-left px-3 py-2.5 hover:bg-rose-50 transition-colors flex items-center justify-between gap-2"
                                      >
                                        <div className="min-w-0">
                                          <p className="text-xs font-black text-slate-900 uppercase truncate">
                                            {col.nombre_ie}
                                          </p>
                                          <p className="text-[10px] font-bold text-slate-500 truncate">
                                            {col.distrito} / {col.provincia} / {col.departamento}
                                            {col.tipo_gestion ? ` • ${col.tipo_gestion}` : ''}
                                          </p>
                                        </div>
                                        <span className="font-mono text-[10px] font-black px-2 py-0.5 rounded bg-slate-100 text-slate-700 shrink-0">
                                          {col.codigo_modular}
                                        </span>
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div>
                              <label className="text-xs font-black uppercase text-slate-500 block mb-1">
                                Promedio Escolar
                              </label>
                              <input
                                type="text"
                                value={personalForm.promedio_colegio}
                                onChange={(e) =>
                                  setPersonalForm((prev) => ({ ...prev, promedio_colegio: e.target.value }))
                                }
                                className="w-full h-12 px-4 rounded-xl border-2 border-slate-300 focus:border-[#7B1523] outline-none font-bold"
                              />
                            </div>
                            <div className="sm:col-span-2">
                              <label className="text-xs font-black uppercase text-slate-500 block mb-1">
                                Discapacidad (Catálogo Oficial)
                              </label>
                              <select
                                value={personalForm.discapacidad || 'Ninguna'}
                                onChange={(e) =>
                                  setPersonalForm((prev) => ({
                                    ...prev,
                                    discapacidad: e.target.value,
                                  }))
                                }
                                className="w-full h-12 px-3 rounded-xl border-2 border-slate-300 focus:border-[#7B1523] outline-none font-bold bg-white text-sm"
                              >
                                {personalForm.discapacidad &&
                                  !DISCAPACIDADES_OFICIALES.includes(personalForm.discapacidad) && (
                                    <option value={personalForm.discapacidad}>
                                      {personalForm.discapacidad}
                                    </option>
                                  )}
                                {DISCAPACIDADES_OFICIALES.map((disc) => (
                                  <option key={disc} value={disc}>
                                    {disc}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Botones de navegación del Wizard */}
                    <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          if (wizardStepIndex === 0) setPhase('precheck');
                          else setWizardStepIndex((i) => Math.max(0, i - 1));
                        }}
                        className="h-12 px-5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-black uppercase flex items-center gap-1.5"
                      >
                        <span className="material-symbols-outlined text-[18px]">arrow_back</span>
                        {wizardStepIndex === 0 ? 'Volver a Requisitos' : 'Campo Anterior'}
                      </button>

                      {wizardStepIndex < wizardFields.length - 1 ? (
                        <button
                          type="button"
                          onClick={() => {
                            setVerifiedSteps((prev) => ({ ...prev, [activeField.key]: true }));
                            setWizardStepIndex((i) => Math.min(wizardFields.length - 1, i + 1));
                          }}
                          className="h-12 px-6 rounded-xl bg-[#7B1523] hover:bg-red-900 text-white text-xs font-black uppercase tracking-wider shadow-md flex items-center gap-2"
                        >
                          <span>Confirmar y Siguiente</span>
                          <span className="material-symbols-outlined text-[18px]">arrow_forward</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={savingPersonal}
                          onClick={() => {
                            setVerifiedSteps((prev) => ({ ...prev, [activeField.key]: true }));
                            handleSavePersonalAndContinue();
                          }}
                          className="h-12 px-6 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase tracking-wider shadow-md flex items-center gap-2 disabled:opacity-60"
                        >
                          <span className="material-symbols-outlined text-[18px]">
                            {savingPersonal ? 'progress_activity' : 'check_circle'}
                          </span>
                          <span>
                            {savingPersonal ? 'Guardando...' : 'Guardar Datos y Pasar a Ticket / Huella / Firma'}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* PASO 4: TICKET 80MM + HUELLA PC + FIRMA EN CELULAR ANDROID */}
              {phase === 'closing' && selectedParticipant && (
                <div className="space-y-5">
                  <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <span className="text-[10px] font-black uppercase tracking-widest text-emerald-700">
                        Datos Personales Verificados • Paso Final de Ventanilla ({stationId})
                      </span>
                      <h2 className="text-lg font-black text-slate-900 uppercase">
                        {personalForm.NOMBRE || selectedParticipant.NOMBRE} — DNI {selectedParticipant.CODPOSTULANTE}
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPhase('wizard')}
                      className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-black uppercase"
                    >
                      ◀ Volver a Datos
                    </button>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                    {/* 1. TICKET TÉRMICO 80MM */}
                    <div className="bg-white rounded-2xl border-2 border-slate-200 p-5 shadow-sm flex flex-col justify-between gap-4">
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="size-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center">
                            <span className="material-symbols-outlined">receipt_long</span>
                          </span>
                          {ticketImpreso && (
                            <span className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase">
                              ✓ Impreso
                            </span>
                          )}
                        </div>
                        <h3 className="text-base font-black text-slate-900 uppercase">
                          1. Tickets Térmicos 80mm ({anulaIngresosPrevios ? '3 Tickets' : '2 Tickets'} c/ Corte Automático)
                        </h3>
                        <p className="text-xs text-slate-500 font-medium">
                          Imprime con <b>corte automático</b>: (1) <b>Constancia de Ingreso Art. 74°</b> con Escudo UNSAAC y Cód. Matrícula
                          {anulaIngresosPrevios ? ', (2) Aviso de Anulación de Ingresos Previos' : ''}, y ({anulaIngresosPrevios ? '3' : '2'}){' '}
                          <b>Resumen para Documentos</b> con Área {selectedParticipantArea ? `(${selectedParticipantArea})` : ''} y <b>DNI en código de barras</b>.
                        </p>
                      </div>

                      <div className="space-y-2">
                        <button
                          type="button"
                          disabled={printingTicket}
                          onClick={() => handlePrintTicket('all')}
                          className="h-12 w-full rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2"
                        >
                          <span className="material-symbols-outlined">print</span>
                          {printingTicket
                            ? `Imprimiendo ${anulaIngresosPrevios ? '3' : '2'} tickets...`
                            : ticketImpreso
                              ? `Reimprimir Todos (${anulaIngresosPrevios ? '3' : '2'} Tickets)`
                              : `Imprimir ${anulaIngresosPrevios ? '3' : '2'} Tickets (Corte Automático)`}
                        </button>
                        <div className={`grid ${anulaIngresosPrevios ? 'grid-cols-3' : 'grid-cols-2'} gap-1.5`}>
                          <button
                            type="button"
                            disabled={printingTicket}
                            onClick={() => handlePrintTicket('constancia')}
                            className="py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-black uppercase"
                          >
                            1. Constancia
                          </button>
                          {anulaIngresosPrevios && (
                            <button
                              type="button"
                              disabled={printingTicket}
                              onClick={() => handlePrintTicket('anulacion')}
                              className="py-1.5 rounded-lg bg-rose-100 hover:bg-rose-200 text-rose-800 text-[10px] font-black uppercase"
                            >
                              2. Anulación
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={printingTicket}
                            onClick={() => handlePrintTicket('caratula')}
                            className="py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-black uppercase"
                          >
                            {anulaIngresosPrevios ? '3. Carátula' : '2. Carátula'}
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* 2. HUELLA DIGITAL EN PC (DIGITALPERSONA) */}
                    <div className="bg-white rounded-2xl border-2 border-slate-200 p-5 shadow-sm flex flex-col justify-between gap-4">
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="size-10 rounded-xl bg-sky-100 text-sky-800 flex items-center justify-center">
                            <span className="material-symbols-outlined">fingerprint</span>
                          </span>
                          {huellaUrl && (
                            <span className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase">
                              ✓ Capturada
                            </span>
                          )}
                        </div>
                        <h3 className="text-base font-black text-slate-900 uppercase">
                          2. Huella Digital (PC)
                        </h3>
                        <p className="text-xs text-slate-500 font-medium">
                          Captura el PNG vía <code>BiometricBridge.exe</code> (DigitalPersona) y lo sube a Supabase para la planilla impresa.
                        </p>

                        {huellaUrl && (
                          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex justify-center">
                            <img src={huellaUrl} alt="Huella capturada" className="h-28 object-contain" />
                          </div>
                        )}
                      </div>

                      <div className="space-y-2">
                        <button
                          type="button"
                          disabled={capturingFingerprint}
                          onClick={handleCaptureFingerprint}
                          className="h-12 w-full rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2"
                        >
                          <span className="material-symbols-outlined">
                            {capturingFingerprint ? 'progress_activity' : 'fingerprint'}
                          </span>
                          {capturingFingerprint
                            ? 'Coloque el dedo en el lector...'
                            : huellaUrl
                              ? 'Recapturar Huella'
                              : 'Capturar Huella (Lector PC)'}
                        </button>
                        <input
                          ref={manualHuellaInputRef}
                          type="file"
                          accept="image/png,image/jpeg"
                          onChange={handleManualFingerprintUpload}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => manualHuellaInputRef.current?.click()}
                          className="w-full py-1.5 text-[10px] font-bold text-slate-400 hover:text-slate-700 uppercase"
                        >
                          O adjuntar imagen PNG manual
                        </button>
                      </div>
                    </div>

                    {/* 3. FIRMA EN CELULAR ANDROID (AdmisionApp) */}
                    <div className="bg-white rounded-2xl border-2 border-slate-200 p-5 shadow-sm flex flex-col justify-between gap-4">
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="size-10 rounded-xl bg-violet-100 text-violet-800 flex items-center justify-center">
                            <span className="material-symbols-outlined">draw</span>
                          </span>
                          {firmaUrl ? (
                            <span className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase">
                              ✓ Firmado
                            </span>
                          ) : waitingSignature ? (
                            <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 text-[10px] font-black uppercase animate-pulse">
                              Esperando Celular...
                            </span>
                          ) : null}
                        </div>
                        <h3 className="text-base font-black text-slate-900 uppercase">
                          3. Firma en Celular ({stationId})
                        </h3>
                        <p className="text-xs text-slate-500 font-medium">
                          Envía los datos a <code>AdmisionApp</code> en el celular vinculado a <b>{stationId}</b> y recibe la firma horizontal automáticamente.
                        </p>

                        {firmaUrl && (
                          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex justify-center">
                            <img src={firmaUrl} alt="Firma recibida" className="h-24 object-contain" />
                          </div>
                        )}
                      </div>

                      <div className="space-y-2">
                        {waitingSignature ? (
                          <button
                            type="button"
                            onClick={handleCancelMobileSignature}
                            className="h-12 w-full rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2"
                          >
                            <span className="material-symbols-outlined animate-spin">progress_activity</span>
                            Esperando en {stationId} (Cancelar)
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={handleRequestMobileSignature}
                            className="h-12 w-full rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2"
                          >
                            <span className="material-symbols-outlined">send_to_mobile</span>
                            {firmaUrl ? 'Solicitar Nueva Firma' : `Enviar a Celular (${stationId})`}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setQrModalOpen(true)}
                          className="w-full py-1.5 text-[10px] font-bold text-indigo-600 hover:underline uppercase"
                        >
                          Ver QR de vinculación ({stationId})
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Botón Finalizar Atención */}
                  <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
                    <div className="text-xs font-bold text-slate-600">
                      Estado: Ticket {ticketImpreso ? '✅' : '⏳'} • Huella {huellaUrl ? '✅' : '⏳'} • Firma{' '}
                      {firmaUrl ? '✅' : '⏳'}
                    </div>
                    <button
                      type="button"
                      disabled={finalizing}
                      onClick={handleFinalizeAttention}
                      className="h-12 px-8 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase tracking-widest shadow-md flex items-center gap-2 disabled:opacity-60"
                    >
                      <span className="material-symbols-outlined">task_alt</span>
                      {finalizing ? 'Finalizando...' : 'Finalizar Atención y Guardar en Planilla'}
                    </button>
                  </div>
                </div>
              )}

              {/* PASO 5: COMPLETADO */}
              {phase === 'completed' && selectedParticipant && (
                <div className="bg-white rounded-3xl border-2 border-emerald-300 p-8 shadow-sm max-w-2xl mx-auto text-center space-y-5">
                  <div className="size-20 rounded-full bg-emerald-100 text-emerald-600 mx-auto flex items-center justify-center">
                    <span className="material-symbols-outlined text-5xl">check_circle</span>
                  </div>
                  <div className="space-y-1">
                    <h2 className="text-2xl font-black text-emerald-800 uppercase">
                      ¡Regularización Registrada con Éxito!
                    </h2>
                    <p className="text-sm font-black text-slate-800 uppercase">
                      {personalForm.NOMBRE || selectedParticipant.NOMBRE} — DNI {selectedParticipant.CODPOSTULANTE}
                    </p>
                    <p className="text-xs font-bold text-slate-500">
                      {selectedParticipant.CARRERA} ({selectedParticipant.SEMESTRE}) • {stationId}
                    </p>
                  </div>

                  <div className="flex flex-wrap justify-center gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => handlePrintTicket('all')}
                      className="h-11 px-5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-black uppercase flex items-center gap-1.5"
                    >
                      <span className="material-symbols-outlined text-[18px]">print</span>
                      Reimprimir Todos ({anulaIngresosPrevios ? '3' : '2'} Tickets)
                    </button>
                    <button
                      type="button"
                      onClick={resetForNextEntrant}
                      className="h-11 px-7 rounded-xl bg-[#7B1523] hover:bg-red-900 text-white text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-md"
                    >
                      <span className="material-symbols-outlined text-[18px]">person_search</span>
                      Atender Siguiente Ingresante
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* ==================================================================== */}
      {/* TAB 2: MIS REGULARIZACIONES (OPERADOR Y ADMIN — SOLO SUS ATENCIONES) */}
      {/* ==================================================================== */}
      {activeTab === 'mis_atenciones' && (
        <div className="space-y-4">
          <div className="p-3.5 rounded-2xl bg-sky-50 border border-sky-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="material-symbols-outlined text-sky-700 text-xl">assignment_ind</span>
              <div>
                <p className="text-xs font-black text-sky-950 uppercase">
                  Mis Regularizaciones — Operador: {user.name}
                </p>
                <p className="text-[11px] font-medium text-sky-800">
                  Historial exclusivo de los ingresantes que usted regularizó. Las imágenes de firma y huella se cargan solo al hacer clic en "Ver" para ahorrar ancho de banda.
                </p>
              </div>
            </div>
            <span className="px-3 py-1 rounded-full bg-white border border-sky-200 text-sky-800 text-xs font-black whitespace-nowrap">
              {filteredHistory.length} atendidos
            </span>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Buscar DNI, nombre o carrera..."
                className="h-10 px-3.5 rounded-xl border border-slate-300 text-xs font-bold w-64 outline-none focus:border-[#7B1523]"
              />
              <input
                type="date"
                value={historyDateFilter}
                disabled={historyShowAllDates}
                onChange={(e) => setHistoryDateFilter(e.target.value)}
                className="h-10 px-3 rounded-xl border border-slate-300 text-xs font-bold disabled:opacity-40"
              />
              <label className="flex items-center gap-1.5 text-xs font-bold text-slate-600 cursor-pointer px-2">
                <input
                  type="checkbox"
                  checked={historyShowAllDates}
                  onChange={(e) => setHistoryShowAllDates(e.target.checked)}
                />
                Todas las fechas
              </label>
            </div>

            <button
              type="button"
              onClick={fetchHistory}
              className="h-10 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-black uppercase flex items-center gap-1.5"
            >
              <span className="material-symbols-outlined text-[16px]">refresh</span>
              Actualizar
            </button>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-black uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="py-3 px-3 text-center">N°</th>
                    <th className="py-3 px-3">DNI</th>
                    <th className="py-3 px-3">Apellidos y Nombres</th>
                    <th className="py-3 px-3">Carrera / Modalidad</th>
                    <th className="py-3 px-3 text-center">Ingreso</th>
                    <th className="py-3 px-3 text-center">Firma</th>
                    <th className="py-3 px-3 text-center">Huella</th>
                    <th className="py-3 px-3">Mesa / Fecha</th>
                    <th className="py-3 px-3 text-right">Tickets</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {loadingHistory ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-slate-400 font-bold">
                        Cargando sus regularizaciones...
                      </td>
                    </tr>
                  ) : filteredHistory.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-slate-400 font-bold">
                        Aún no registra atenciones para los filtros seleccionados.
                      </td>
                    </tr>
                  ) : (
                    filteredHistory.map((rec, idx) => (
                      <tr key={rec.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 text-center font-black text-slate-400">{idx + 1}</td>
                        <td className="py-2.5 px-3 font-mono font-black text-slate-800">{rec.dni}</td>
                        <td className="py-2.5 px-3 font-black text-slate-900 uppercase">
                          {rec.nombres_apellidos}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-bold text-slate-800 uppercase">{rec.carrera}</div>
                          <div className="text-[10px] font-bold text-slate-500">
                            {rec.modalidad} ({rec.datos_actualizados?.proceso_display || rec.semestre || rec.anio})
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                              rec.anula_ingresos_previos
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-emerald-100 text-emerald-800'
                            }`}
                          >
                            {rec.numero_ingreso || 1}° {rec.anula_ingresos_previos ? '(Anula ant.)' : ''}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-center">
                          {rec.firma_url ? (
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewMedia({
                                  title: `Firma — ${rec.nombres_apellidos} (${rec.dni})`,
                                  url: rec.firma_url!,
                                })
                              }
                              className="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[10px] font-black uppercase"
                            >
                              ✓ Ver
                            </button>
                          ) : (
                            <span className="text-[10px] text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-center">
                          {rec.huella_url ? (
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewMedia({
                                  title: `Huella — ${rec.nombres_apellidos} (${rec.dni})`,
                                  url: rec.huella_url!,
                                })
                              }
                              className="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[10px] font-black uppercase"
                            >
                              ✓ Ver
                            </button>
                          ) : (
                            <span className="text-[10px] text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-[11px] font-bold text-slate-600">
                          <div>{rec.station_id || '-'}</div>
                          <div className="text-[10px] text-slate-400">
                            {new Date(rec.created_at).toLocaleString('es-PE', {
                              day: '2-digit',
                              month: '2-digit',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleReprintFromRecord(rec, 'both')}
                              className="px-2 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-black uppercase inline-flex items-center gap-1"
                              title="Reimprimir todos los tickets con corte automático"
                            >
                              <span className="material-symbols-outlined text-[14px]">print</span>
                              {rec.anula_ingresos_previos ? '3x 80mm' : '2x 80mm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleReprintFromRecord(rec, 'caratula')}
                              className="px-2 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[10px] font-black uppercase inline-flex items-center gap-1"
                              title="Reimprimir solo Resumen para Documentos con código de barras"
                            >
                              <span className="material-symbols-outlined text-[14px]">barcode</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 2B: SUPERVISIÓN FÍSICA (PISTOLA CÓDIGO DE BARRAS / POSTA TURNOS) */}
      {/* ==================================================================== */}
      {activeTab === 'supervision' && canUseSupervision && (
        <RegularizationSupervision
          user={user}
          config={config}
          resolveCareerArea={resolveCareerArea}
          notify={notify}
        />
      )}

      {/* ==================================================================== */}
      {/* TAB 3: AVANCE POR ÁREAS Y PLANILLA OFICIAL ART. 74 (SOLO ADMIN)      */}
      {/* ==================================================================== */}
      {activeTab === 'avance_admin' && isAdmin && (
        <RegularizationAdminDashboard
          user={user}
          config={config}
          resolveCareerArea={resolveCareerArea}
          notify={notify}
          onReprintTicket={handleReprintFromRecord}
        />
      )}

      {/* ==================================================================== */}
      {/* TAB 3: HERRAMIENTAS Y CONFIGURACIÓN (SOLO ADMINISTRADOR)             */}
      {/* ==================================================================== */}
      {activeTab === 'admin' && isAdmin && (
        <RegularizationAdminTools
          user={user}
          config={config}
          onConfigSaved={setConfig}
          estaciones={estaciones}
          onRefreshEstaciones={fetchEstaciones}
          notify={notify}
          sqlMigrationText={SHORT_SQL_HINT}
        />
      )}

      {/* ==================================================================== */}
      {/* MODAL QR DE VINCULACIÓN DE CELULAR ANDROID (CON CANDADO ANTI-ERROR)  */}
      {/* ==================================================================== */}
      {qrModalOpen && stationId && (
        <div className="fixed inset-0 z-[120] bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full overflow-hidden">
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
              <div>
                <h3 className="text-base font-black uppercase">Vincular Celular Android ({stationId})</h3>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                  AdmisionApp • Pad de Firma Horizontal
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQrModalOpen(false)}
                className="size-8 rounded-full hover:bg-white/10 flex items-center justify-center"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <div className="p-6 text-center space-y-4">
              {qrLocked ? (
                <div className="p-6 rounded-2xl bg-emerald-50 border-2 border-emerald-300 space-y-3">
                  <span className="material-symbols-outlined text-5xl text-emerald-600">smartphone</span>
                  <h4 className="text-base font-black uppercase text-emerald-900">
                    QR Bloqueado — Celular Vinculado a {stationId}
                  </h4>
                  {linkedMobileLabel && (
                    <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white border border-emerald-300 text-emerald-900 text-xs font-black">
                      <span className="material-symbols-outlined text-[15px] text-emerald-600">verified</span>
                      <span>{linkedMobileLabel}</span>
                    </div>
                  )}
                  <p className="text-xs text-emerald-800 font-medium">
                    El código QR está oculto por seguridad para evitar que otro celular escanee esta ventanilla por error. Al desvincular también se cancelará cualquier firma pendiente.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleToggleQrLock(false)}
                    className="px-4 py-2 rounded-xl bg-white border-2 border-emerald-400 text-emerald-800 text-xs font-black uppercase hover:bg-emerald-100"
                  >
                    Desvincular y Mostrar QR de Nuevo
                  </button>
                </div>
              ) : (
                <>
                  <p className="text-xs font-bold text-slate-600">
                    Escanee este código QR <b>una sola vez</b> desde <b>AdmisionApp → Pad de Firma</b> al inicio de la jornada:
                  </p>
                  <div className="p-4 bg-white border-2 border-slate-200 rounded-2xl inline-block shadow-inner">
                    {qrDataUrl ? (
                      <img src={qrDataUrl} alt={`QR ${stationId}`} className="size-56 object-contain" />
                    ) : (
                      <div className="size-56 flex items-center justify-center text-xs text-slate-400">
                        Generando QR...
                      </div>
                    )}
                  </div>
                  <div className="font-mono text-xs font-black bg-slate-100 text-slate-800 py-2 px-4 rounded-xl inline-block border border-slate-200">
                    ADMISION_MESA:{stationId}
                  </div>
                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={() => handleToggleQrLock(true)}
                      className="w-full h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase flex items-center justify-center gap-1.5"
                    >
                      <span className="material-symbols-outlined text-[18px]">lock</span>
                      Ya escaneé en mi celular — Bloquear QR
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
      {/* MODAL VISTA PREVIA BAJO DEMANDA DE FIRMA / HUELLA (AHORRO EGRESS) */}
      {previewMedia && (
        <div
          className="fixed inset-0 z-[130] bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPreviewMedia(null)}
        >
          <div
            className="bg-white rounded-3xl shadow-2xl max-w-md w-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 bg-slate-900 text-white flex items-center justify-between gap-2">
              <h3 className="text-xs font-black uppercase truncate">{previewMedia.title}</h3>
              <button
                type="button"
                onClick={() => setPreviewMedia(null)}
                className="size-8 rounded-full hover:bg-white/10 flex items-center justify-center shrink-0"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="p-6 bg-slate-50 flex items-center justify-center">
              <img
                src={previewMedia.url}
                alt={previewMedia.title}
                className="max-h-72 object-contain bg-white border border-slate-200 rounded-xl p-2 shadow-sm"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
