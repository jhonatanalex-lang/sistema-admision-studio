import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import QRCode from 'qrcode';
import { supabase } from '../lib/supabaseClient';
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
} from '../types';
import {
  broadcastExtendedScreenState,
  closeExtendedScreenWindow,
  dataUrlToBlob,
  DEFAULT_REGULARIZACION_CONFIG,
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
import { exportRegularizacionPlanillaPdf } from '../lib/regularizationPlanillaPdf';
import { RegularizationAdminTools } from '../components/RegularizationAdminTools';

interface RegularizationProps {
  user: User;
  notify: (msg: string, type?: ToastMessage['type']) => void;
}

const BIOMETRIC_URL = 'http://localhost:8081';

const SHORT_SQL_HINT = `-- Ejecute el archivo frontend/supabase_regularizacion_migration.sql en el SQL Editor de Supabase
-- Crea: regularizacion_ingresantes, regularizacion_firma_cola, regularizacion_estaciones, regularizacion_config, regularizacion_habilitados`;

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
  const [activeTab, setActiveTab] = useState<'atencion' | 'historial' | 'admin'>('atencion');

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
  const [dbMissingBanner, setDbMissingBanner] = useState(false);

  // --- Configuración & Dispositivos ---
  const [config, setConfig] = useState<RegularizacionConfig>(DEFAULT_REGULARIZACION_CONFIG);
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
  const [existingRegWarning, setExistingRegWarning] = useState<RegularizacionIngresante | null>(null);
  const [observacionAnulacion, setObservacionAnulacion] = useState('');

  // Checklist de documentos (Paso 2 — Pre-regularización)
  const [documentos, setDocumentos] = useState<RegularizacionDocumentoEntregado[]>([]);
  const [matchedModalityLabel, setMatchedModalityLabel] = useState<string | null>(null);

  // Datos personales editables (Paso 3 — Wizard)
  const [personalForm, setPersonalForm] = useState({
    NOMBRE: '',
    fecha_nacimiento: '',
    sexo: '',
    telefono: '',
    email: '',
    direccion: '',
    ubigeo: '',
    colegio: '',
    promedio_colegio: '',
    discapacidad: '',
  });
  const [ubigeoLabel, setUbigeoLabel] = useState('');
  const [ubigeoQuery, setUbigeoQuery] = useState('');
  const [ubigeoResults, setUbigeoResults] = useState<any[]>([]);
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

  // --- Historial y Planilla Final ---
  const [historyList, setHistoryList] = useState<RegularizacionIngresante[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [historyDateFilter, setHistoryDateFilter] = useState(() => new Date().toISOString().slice(0, 10));
  const [historyShowAllDates, setHistoryShowAllDates] = useState(false);
  const [historyStationFilter, setHistoryStationFilter] = useState('Todas');
  const [exportingPdf, setExportingPdf] = useState(false);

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
      const { data, error } = await supabase
        .from('regularizacion_ingresantes')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(500);
      if (error) {
        if (error.code === 'PGRST205' || error.code === '42P01') setDbMissingBanner(true);
        return;
      }
      if (data) setHistoryList(data as RegularizacionIngresante[]);
    } catch {} finally {
      setLoadingHistory(false);
    }
  }, []);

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
  // 2. CÁLCULO DE REINGRESOS Y CAMPOS DEL WIZARD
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
    return [
      {
        key: 'NOMBRE',
        label: 'Apellidos y Nombres',
        value: personalForm.NOMBRE || '—',
        sublabel: 'Verifique ortografía exacta, tildes y orden de apellidos según DNI',
        editable: true,
        verified: Boolean(verifiedSteps['NOMBRE']),
      },
      {
        key: 'CODPOSTULANTE',
        label: 'Documento de Identidad (DNI)',
        value: selectedParticipant.CODPOSTULANTE || '—',
        sublabel: 'Dato oficial del concurso de admisión (solo verificación)',
        editable: false,
        verified: Boolean(verifiedSteps['CODPOSTULANTE']),
      },
      {
        key: 'ACADEMICO',
        label: 'Carrera, Modalidad y Proceso',
        value: selectedParticipant.CARRERA || '—',
        sublabel: `${selectedParticipant.MODALIDAD || ''} • Semestre ${selectedParticipant.SEMESTRE || selectedParticipant.ANIO || ''} • Puesto ${selectedParticipant.OMERITO || '-'} • Nota ${selectedParticipant.NOTA || '-'}`,
        editable: false,
        verified: Boolean(verifiedSteps['ACADEMICO']),
      },
      {
        key: 'NACIMIENTO_SEXO',
        label: 'Fecha de Nacimiento y Sexo',
        value: `${personalForm.fecha_nacimiento || 'SIN FECHA'}  •  ${personalForm.sexo || 'SIN SEXO'}`,
        sublabel: 'Confirme fecha exacta (AAAA-MM-DD) y sexo según DNI',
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
        label: 'Dirección Actual',
        value: personalForm.direccion || '—',
        sublabel: 'Domicilio actual de residencia',
        editable: true,
        verified: Boolean(verifiedSteps['DIRECCION']),
      },
      {
        key: 'UBIGEO',
        label: 'Ubigeo / Procedencia',
        value: ubigeoLabel || personalForm.ubigeo || '—',
        sublabel: personalForm.ubigeo ? `Código Ubigeo: ${personalForm.ubigeo}` : 'Distrito / Provincia / Departamento',
        editable: true,
        verified: Boolean(verifiedSteps['UBIGEO']),
      },
      {
        key: 'COLEGIO_DISCAP',
        label: 'Colegio, Promedio y Discapacidad',
        value: personalForm.colegio || '—',
        sublabel: `Promedio Escolar: ${personalForm.promedio_colegio || '—'}  •  Discapacidad: ${personalForm.discapacidad || 'Ninguna'}`,
        editable: true,
        verified: Boolean(verifiedSteps['COLEGIO_DISCAP']),
      },
    ];
  }, [selectedParticipant, personalForm, ubigeoLabel, verifiedSteps]);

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
            dni: selectedParticipant.CODPOSTULANTE,
            nombres: personalForm.NOMBRE || selectedParticipant.NOMBRE,
            carrera: selectedParticipant.CARRERA,
            modalidad: selectedParticipant.MODALIDAD,
            semestre: selectedParticipant.SEMESTRE,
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

  // Resolver etiqueta de Ubigeo cuando cambia `personalForm.ubigeo`
  useEffect(() => {
    const code = (personalForm.ubigeo || '').trim();
    if (code.length < 6) {
      setUbigeoLabel('');
      return;
    }
    let active = true;
    supabase
      .from('ubigeos')
      .select('ubigeo_inei, ubigeo_reniec, departamento, provincia, distrito')
      .or(`ubigeo_inei.eq.${code},ubigeo_reniec.eq.${code}`)
      .limit(1)
      .then(({ data }) => {
        if (active && data && data[0]) {
          const u: any = data[0];
          setUbigeoLabel(`${u.distrito || ''} / ${u.provincia || ''} / ${u.departamento || ''}`.trim());
        }
      });
    return () => {
      active = false;
    };
  }, [personalForm.ubigeo]);

  // Buscador de Ubigeos
  useEffect(() => {
    const q = ubigeoQuery.trim();
    if (q.length < 2) {
      setUbigeoResults([]);
      return;
    }
    const t = setTimeout(async () => {
      const { data } = await supabase
        .from('ubigeos')
        .select('ubigeo_inei, ubigeo_reniec, departamento, provincia, distrito')
        .or(`distrito.ilike.%${q}%,provincia.ilike.%${q}%,ubigeo_inei.ilike.%${q}%,ubigeo_reniec.ilike.%${q}%`)
        .limit(8);
      setUbigeoResults(data || []);
    }, 250);
    return () => clearTimeout(t);
  }, [ubigeoQuery]);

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
    try {
      localStorage.setItem(REGULARIZACION_STATION_KEY, chosenStation);
    } catch {}
    setShowStationSelector(false);
    notify(`Ventanilla ${chosenStation} asignada a esta PC.`, 'success');
    fetchEstaciones();
  };

  const handleReleaseCurrentStation = async () => {
    if (stationId) {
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
    setShowStationSelector(true);
    fetchEstaciones();
  };

  const handleToggleQrLock = async (lockState: boolean) => {
    setQrLocked(lockState);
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
      notify(
        lockState
          ? `QR de ${stationId} bloqueado (celular vinculado).`
          : `QR de ${stationId} desbloqueado para vincular nuevo celular.`,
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

      // 1. Traer TODOS los ingresos históricos de ese DNI en `participantes`
      const [allAdmRes, habRes, prevRegRes] = await Promise.all([
        supabase.from('participantes').select('*').eq('CODPOSTULANTE', dni),
        supabase.from('regularizacion_habilitados').select('*').eq('dni', dni).order('created_at', { ascending: false }).limit(1),
        supabase
          .from('regularizacion_ingresantes')
          .select('*')
          .eq('dni', dni)
          .eq('estado', 'Completado')
          .order('created_at', { ascending: false })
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

      const prevReg =
        prevRegRes.data && prevRegRes.data[0] ? (prevRegRes.data[0] as RegularizacionIngresante) : null;
      setExistingRegWarning(prevReg);

      // Inicializar datos personales editables
      setPersonalForm({
        NOMBRE: activeAdm.NOMBRE || '',
        fecha_nacimiento: activeAdm.fecha_nacimiento || '',
        sexo: activeAdm.sexo || '',
        telefono: activeAdm.telefono || '',
        email: activeAdm.email || '',
        direccion: activeAdm.direccion || '',
        ubigeo: activeAdm.ubigeo || '',
        colegio: activeAdm.colegio || '',
        promedio_colegio: activeAdm.promedio_colegio || '',
        discapacidad: activeAdm.discapacidad || '',
      });

      // Resolver checklist de requisitos según su modalidad
      const { items, matchedModality } = resolveRequirementsForModality(config, activeAdm.MODALIDAD);
      setMatchedModalityLabel(matchedModality);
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
    const mandatoryPending = documentos.some((d) => d.obligatorio && !d.entregado);
    const docsOk = !config.parametros.exigir_todos_requisitos || !mandatoryPending;
    return paymentOk && docsOk;
  }, [selectedParticipant, config.parametros, pagoRecord, isAdmin, documentos]);

  const handleSavePersonalAndContinue = async () => {
    if (!selectedParticipant) return;
    setSavingPersonal(true);
    try {
      const editableKeys = [
        'NOMBRE',
        'fecha_nacimiento',
        'sexo',
        'telefono',
        'email',
        'direccion',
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
        if (error) throw error;
        setSelectedParticipant((prev) => (prev ? { ...prev, ...updatePayload } : prev));
        notify(`Se actualizaron ${Object.keys(updatePayload).length} datos personales en participantes.`, 'success');
      }

      // Crear o actualizar registro borrador en regularizacion_ingresantes
      const regPayload = {
        participante_id: selectedParticipant.id,
        dni: selectedParticipant.CODPOSTULANTE,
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
  // 6. PASO 4: TICKET 80MM + HUELLA DIGITALPERSONA + FIRMA ANDROID
  // ============================================================================
  const handlePrintTicket = async (printMode: RegularizacionPrintMode = 'both') => {
    if (!selectedParticipant) return;
    setPrintingTicket(true);
    try {
      const res = await printRegularizacionTicket80mm(
        {
          stationId: stationId || 'MESA-01',
          operadorNombre: user.name,
          dni: selectedParticipant.CODPOSTULANTE,
          nombresApellidos: personalForm.NOMBRE || selectedParticipant.NOMBRE,
          carrera: selectedParticipant.CARRERA,
          area: selectedParticipantArea,
          modalidad: selectedParticipant.MODALIDAD,
          semestre: selectedParticipant.SEMESTRE,
          anio: selectedParticipant.ANIO,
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
        notify(
          printMode === 'both'
            ? 'Enviados 2 tickets: Constancia de Ingreso + Carátula para Documentos (con código de barras).'
            : printMode === 'caratula'
              ? 'Ticket Carátula para Documentos (código de barras) enviado a impresora.'
              : 'Constancia de Ingreso enviada a impresora térmica 80mm.',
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
      .upload(filePath, blob, { contentType: 'image/png', upsert: true });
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
        dni: selectedParticipant.CODPOSTULANTE,
        nombres_apellidos: (personalForm.NOMBRE || selectedParticipant.NOMBRE).toUpperCase(),
        carrera: selectedParticipant.CARRERA,
        modalidad: selectedParticipant.MODALIDAD,
        semestre: selectedParticipant.SEMESTRE || selectedParticipant.ANIO,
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

    // 2. Respaldo de polling cada 2 segundos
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
    }, 2000);

    return () => {
      clearInterval(poller);
      supabase.removeChannel(channel);
    };
  }, [waitingSignature, firmaQueueId, activeRegId, stationId]);

  const handleFinalizeAttention = async () => {
    if (!selectedParticipant || !activeRegId) return;
    setFinalizing(true);
    try {
      const { error } = await supabase
        .from('regularizacion_ingresantes')
        .update({
          firma_url: firmaUrl,
          huella_url: huellaUrl,
          ticket_impreso: ticketImpreso,
          documentos_entregados: documentos,
          observacion_anulacion: observacionAnulacion.trim() || avisoIngresosPrevios || null,
          estado: 'Completado',
        })
        .eq('id', activeRegId);
      if (error) throw error;

      setPhase('completed');
      notify('Regularización completada y guardada en la planilla oficial.', 'success');
      fetchHistory();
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
  // 7. HISTORIAL Y PLANILLA CONSOLIDADA
  // ============================================================================
  const filteredHistory = useMemo(() => {
    return historyList.filter((rec) => {
      if (!historyShowAllDates && historyDateFilter) {
        const recDate = (rec.created_at || '').slice(0, 10);
        if (recDate !== historyDateFilter) return false;
      }
      if (historyStationFilter !== 'Todas' && rec.station_id !== historyStationFilter) {
        return false;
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
  }, [historyList, historyShowAllDates, historyDateFilter, historyStationFilter, historySearch]);

  const handleExportPlanillaPdf = async () => {
    if (filteredHistory.length === 0) {
      notify('No hay registros filtrados para imprimir en la planilla.', 'warning');
      return;
    }
    setExportingPdf(true);
    try {
      await exportRegularizacionPlanillaPdf(filteredHistory, {
        fechaFiltro: historyShowAllDates ? 'Todas las fechas' : historyDateFilter,
        stationFiltro: historyStationFilter,
        operadorNombre: user.name,
      });
      notify('Planilla Consolidada PDF generada con firmas y huellas.', 'success');
    } catch (err: any) {
      notify(`Error generando Planilla PDF: ${err?.message}`, 'error');
    } finally {
      setExportingPdf(false);
    }
  };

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
              title="Mostrar QR de emparejamiento para AdmisionApp Android"
            >
              <span className="material-symbols-outlined text-[16px]">
                {qrLocked ? 'lock' : 'qr_code_2'}
              </span>
              <span>{qrLocked ? 'Celular Vinculado' : 'QR Celular'}</span>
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
            setActiveTab('historial');
            fetchHistory();
          }}
          className={`px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 transition-all ${
            activeTab === 'historial'
              ? 'bg-[#7B1523] text-white shadow-sm'
              : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
          }`}
        >
          <span className="material-symbols-outlined text-[17px]">assignment</span>
          Historial y Planilla Final ({historyList.length})
        </button>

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

                      {activeField.key === 'CODPOSTULANTE' && (
                        <div className="p-5 rounded-2xl bg-slate-100 border border-slate-200">
                          <p className="text-xs font-black uppercase text-slate-500">DNI / Código Postulante</p>
                          <p className="text-3xl font-mono font-black text-slate-900 mt-1">
                            {selectedParticipant.CODPOSTULANTE}
                          </p>
                          <p className="text-xs text-slate-500 mt-2 font-medium">
                            Este campo es identificador oficial del examen y no es editable aquí.
                          </p>
                        </div>
                      )}

                      {activeField.key === 'ACADEMICO' && (
                        <div className="p-5 rounded-2xl bg-slate-100 border border-slate-200 space-y-2">
                          <p className="text-xs font-black uppercase text-slate-500">Carrera Profesional</p>
                          <p className="text-xl font-black text-[#7B1523] uppercase">{selectedParticipant.CARRERA}</p>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 text-xs font-bold">
                            <div>
                              <span className="text-slate-400 block text-[10px]">MODALIDAD</span>
                              {selectedParticipant.MODALIDAD}
                            </div>
                            <div>
                              <span className="text-slate-400 block text-[10px]">SEMESTRE</span>
                              {selectedParticipant.SEMESTRE || selectedParticipant.ANIO}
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
                        <div>
                          <label className="text-xs font-black uppercase text-slate-500 block mb-1">
                            Dirección Actual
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
                      )}

                      {activeField.key === 'UBIGEO' && (
                        <div className="space-y-3">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label className="text-xs font-black uppercase text-slate-500 block mb-1">
                                Código Ubigeo (6 dígitos)
                              </label>
                              <input
                                type="text"
                                value={personalForm.ubigeo}
                                onChange={(e) => setPersonalForm((prev) => ({ ...prev, ubigeo: e.target.value }))}
                                placeholder="Ej: 080108"
                                className="w-full h-12 px-4 rounded-xl border-2 border-slate-300 focus:border-[#7B1523] outline-none font-mono font-black"
                              />
                            </div>
                            <div>
                              <label className="text-xs font-black uppercase text-slate-500 block mb-1">
                                Buscar Distrito / Provincia
                              </label>
                              <input
                                type="text"
                                value={ubigeoQuery}
                                onChange={(e) => setUbigeoQuery(e.target.value)}
                                placeholder="Ej: Wanchaq, Sicuani..."
                                className="w-full h-12 px-4 rounded-xl border-2 border-slate-300 focus:border-[#7B1523] outline-none font-bold"
                              />
                            </div>
                          </div>
                          {ubigeoLabel && (
                            <p className="text-xs font-black text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-2 rounded-xl">
                              Ubicación resuelta: {ubigeoLabel}
                            </p>
                          )}
                          {ubigeoResults.length > 0 && (
                            <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-44 overflow-y-auto">
                              {ubigeoResults.map((u, i) => (
                                <button
                                  key={i}
                                  type="button"
                                  onClick={() => {
                                    const code = u.ubigeo_inei || u.ubigeo_reniec || '';
                                    setPersonalForm((prev) => ({ ...prev, ubigeo: code }));
                                    setUbigeoLabel(`${u.distrito} / ${u.provincia} / ${u.departamento}`);
                                    setUbigeoQuery('');
                                    setUbigeoResults([]);
                                  }}
                                  className="w-full text-left px-3 py-2 hover:bg-rose-50 text-xs font-bold flex justify-between"
                                >
                                  <span>
                                    {u.distrito} — {u.provincia} ({u.departamento})
                                  </span>
                                  <span className="font-mono text-slate-500">
                                    {u.ubigeo_inei || u.ubigeo_reniec}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {activeField.key === 'COLEGIO_DISCAP' && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <div className="sm:col-span-2">
                            <label className="text-xs font-black uppercase text-slate-500 block mb-1">
                              Colegio de Procedencia
                            </label>
                            <input
                              type="text"
                              value={personalForm.colegio}
                              onChange={(e) =>
                                setPersonalForm((prev) => ({ ...prev, colegio: e.target.value.toUpperCase() }))
                              }
                              className="w-full h-12 px-4 rounded-xl border-2 border-slate-300 focus:border-[#7B1523] outline-none font-bold uppercase"
                            />
                          </div>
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
                          <div className="sm:col-span-3">
                            <label className="text-xs font-black uppercase text-slate-500 block mb-1">
                              Discapacidad (Opcional)
                            </label>
                            <input
                              type="text"
                              value={personalForm.discapacidad}
                              onChange={(e) =>
                                setPersonalForm((prev) => ({
                                  ...prev,
                                  discapacidad: e.target.value.toUpperCase(),
                                }))
                              }
                              placeholder="Ej: Ninguna / Visual / Motriz..."
                              className="w-full h-12 px-4 rounded-xl border-2 border-slate-300 focus:border-[#7B1523] outline-none font-bold"
                            />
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
                          1. Constancia + Ticket Documentos (2x 80mm)
                        </h3>
                        <p className="text-xs text-slate-500 font-medium">
                          Imprime <b>2 tickets</b>: (1) Constancia de Ingreso y (2) Carátula para engrapar con Proceso, Área {selectedParticipantArea ? `(${selectedParticipantArea})` : ''}, Modalidad, Carrera y <b>DNI en código de barras</b>.
                        </p>
                      </div>

                      <div className="space-y-2">
                        <button
                          type="button"
                          disabled={printingTicket}
                          onClick={() => handlePrintTicket('both')}
                          className="h-12 w-full rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2"
                        >
                          <span className="material-symbols-outlined">print</span>
                          {printingTicket
                            ? 'Imprimiendo 2 tickets...'
                            : ticketImpreso
                              ? 'Reimprimir Ambos (2 Tickets)'
                              : 'Imprimir Constancia + Carátula'}
                        </button>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            disabled={printingTicket}
                            onClick={() => handlePrintTicket('constancia')}
                            className="py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-black uppercase"
                          >
                            Solo Constancia
                          </button>
                          <button
                            type="button"
                            disabled={printingTicket}
                            onClick={() => handlePrintTicket('caratula')}
                            className="py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-black uppercase"
                          >
                            Solo Carátula (Barras)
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
                      onClick={() => handlePrintTicket('both')}
                      className="h-11 px-5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-black uppercase flex items-center gap-1.5"
                    >
                      <span className="material-symbols-outlined text-[18px]">print</span>
                      Reimprimir Ambos Tickets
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
      {/* TAB 2: HISTORIAL Y PLANILLA FINAL PDF                                */}
      {/* ==================================================================== */}
      {activeTab === 'historial' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Buscar DNI, nombre o carrera..."
                className="h-10 px-3.5 rounded-xl border border-slate-300 text-xs font-bold w-60 outline-none focus:border-[#7B1523]"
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
              <select
                value={historyStationFilter}
                onChange={(e) => setHistoryStationFilter(e.target.value)}
                className="h-10 px-3 rounded-xl border border-slate-300 text-xs font-bold bg-white"
              >
                <option value="Todas">Todas las Ventanillas</option>
                {stationOptions.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={fetchHistory}
                className="h-10 px-3.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-black uppercase"
              >
                Actualizar
              </button>
              <button
                type="button"
                disabled={exportingPdf || filteredHistory.length === 0}
                onClick={handleExportPlanillaPdf}
                className="h-10 px-4 rounded-xl bg-[#7B1523] hover:bg-red-900 text-white text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-sm disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-[18px]">picture_as_pdf</span>
                {exportingPdf ? 'Generando Planilla...' : `Imprimir Planilla PDF (${filteredHistory.length})`}
              </button>
            </div>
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
                    <th className="py-3 px-3 text-right">Ticket</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {loadingHistory ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-slate-400 font-bold">
                        Cargando historial de regularizaciones...
                      </td>
                    </tr>
                  ) : filteredHistory.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-slate-400 font-bold">
                        No hay regularizaciones registradas para los filtros seleccionados.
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
                            {rec.modalidad} ({rec.semestre || rec.anio})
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
                            <img
                              src={rec.firma_url}
                              alt="Firma"
                              className="h-10 max-w-[90px] mx-auto object-contain bg-white border border-slate-200 rounded p-0.5"
                            />
                          ) : (
                            <span className="text-[10px] text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-center">
                          {rec.huella_url ? (
                            <img
                              src={rec.huella_url}
                              alt="Huella"
                              className="h-10 w-8 mx-auto object-contain bg-white border border-slate-200 rounded p-0.5"
                            />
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
                              onClick={() =>
                                printRegularizacionTicket80mm(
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
                                    numeroIngreso: rec.numero_ingreso || 1,
                                    anulaIngresosPrevios: Boolean(rec.anula_ingresos_previos),
                                    ingresosPrevios: rec.ingresos_previos || [],
                                    documentos: rec.documentos_entregados || [],
                                    textoConformidad: config.parametros.texto_conformidad_ticket,
                                    codigoControl: rec.id.slice(0, 8).toUpperCase(),
                                  },
                                  selectedPrinter || undefined,
                                  'both'
                                )
                              }
                              className="px-2 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-black uppercase inline-flex items-center gap-1"
                              title="Reimprimir ambos tickets (Constancia + Carátula c/ barras)"
                            >
                              <span className="material-symbols-outlined text-[14px]">print</span>
                              2x 80mm
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                printRegularizacionTicket80mm(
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
                                    numeroIngreso: rec.numero_ingreso || 1,
                                    anulaIngresosPrevios: Boolean(rec.anula_ingresos_previos),
                                    ingresosPrevios: rec.ingresos_previos || [],
                                    documentos: rec.documentos_entregados || [],
                                    textoConformidad: config.parametros.texto_conformidad_ticket,
                                    codigoControl: rec.id.slice(0, 8).toUpperCase(),
                                  },
                                  selectedPrinter || undefined,
                                  'caratula'
                                )
                              }
                              className="px-2 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[10px] font-black uppercase inline-flex items-center gap-1"
                              title="Reimprimir solo Carátula para Documentos con código de barras"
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
                  <span className="material-symbols-outlined text-5xl text-emerald-600">lock</span>
                  <h4 className="text-base font-black uppercase text-emerald-900">
                    QR Bloqueado — Celular Vinculado a {stationId}
                  </h4>
                  <p className="text-xs text-emerald-800 font-medium">
                    El código QR está oculto por seguridad para evitar que otro celular escanee esta ventanilla por error.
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
    </div>
  );
};
