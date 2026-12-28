import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { supabase } from '../lib/supabaseClient';
import {
  RegularizacionConfig,
  RegularizacionIngresante,
  RegularizacionLlamadaLog,
  ToastMessage,
  User,
} from '../types';

interface RegularizationSupervisionProps {
  user: User;
  config: RegularizacionConfig;
  resolveCareerArea: (carrera?: string | null, codigoCarrera?: string | null) => string | null;
  notify: (msg: string, type?: ToastMessage['type']) => void;
}

const ARCHIVADOR_STORAGE_KEY = 'unsaac_reg_supervision_ubicacion';

const PRESET_OBSERVACIONES = [
  'Falta Certificado de Estudios original',
  'Certificado sin visado / incompleto',
  'Copia de DNI ilegible o faltante',
  'Falta documento específico de modalidad',
  'Falta firma o huella en sistema',
  'Datos personales por corregir',
];

const parseSemRank = (sem: string): number => {
  const m = String(sem || '').match(/(20\d{2}|19\d{2})/);
  const y = m ? parseInt(m[1], 10) : 0;
  const u = String(sem || '').toUpperCase();
  const h = u.includes('II') ? 2 : u.includes('I') ? 1 : 0;
  return y * 10 + h;
};

const matchesSelectedProcess = (rec: RegularizacionIngresante, processCode: string): boolean => {
  const target = processCode.trim().toUpperCase();
  if (!target) return true;
  const regSem = String(rec.semestre || '').trim().toUpperCase();
  const procDisp = String(rec.datos_actualizados?.proceso_display || '').trim().toUpperCase();
  const resInicio = String(rec.datos_actualizados?.reserva_vacante?.semestre_inicio || '').trim().toUpperCase();
  return regSem === target || resInicio === target || procDisp.startsWith(target);
};

// Tonos breves Web Audio API (sin archivos externos ni egress)
function playBeep(type: 'ok' | 'warn' | 'error') {
  try {
    const AudioCtx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (type === 'ok') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.setValueAtTime(1180, ctx.currentTime + 0.08);
      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
      osc.start();
      osc.stop(ctx.currentTime + 0.22);
    } else if (type === 'warn') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(520, ctx.currentTime);
      gain.gain.setValueAtTime(0.14, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
      osc.start();
      osc.stop(ctx.currentTime + 0.28);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(240, ctx.currentTime);
      gain.gain.setValueAtTime(0.14, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.start();
      osc.stop(ctx.currentTime + 0.35);
    }
  } catch {}
}

export const RegularizationSupervision: React.FC<RegularizationSupervisionProps> = ({
  user,
  config,
  resolveCareerArea,
  notify,
}) => {
  // 1. Selección estricta de Proceso (evita cruzar 2027-I con 2027-II)
  const [availableProcesses, setAvailableProcesses] = useState<string[]>([]);
  const [selectedProcess, setSelectedProcess] = useState<string>(() => {
    const actives = config.parametros?.procesos_activos || [];
    return actives[0] || config.parametros?.proceso_activo || '';
  });

  // Filtros de jornada
  const [dateFilter, setDateFilter] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [showAllDates, setShowAllDates] = useState<boolean>(false);
  const [selectedDeskFilter, setSelectedDeskFilter] = useState<string>('Todas');

  // Datos cargados del proceso (columnas livianas — mínimo egress)
  const [records, setRecords] = useState<RegularizacionIngresante[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [missingColumnsWarn, setMissingColumnsWarn] = useState<boolean>(false);

  // Pistola código de barras & modo
  const [scanInput, setScanInput] = useState<string>('');
  const [rapidMode, setRapidMode] = useState<boolean>(false);
  const [ubicacionFisica, setUbicacionFisica] = useState<string>(() => {
    try {
      return localStorage.getItem(ARCHIVADOR_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const scanInputRef = useRef<HTMLInputElement>(null);

  // Expediente activo en pantalla tras pistoleo o clic
  const [activeRecord, setActiveRecord] = useState<RegularizacionIngresante | null>(null);
  const [activeContact, setActiveContact] = useState<{ telefono?: string | null; email?: string | null } | null>(null);
  const [scanBanner, setScanBanner] = useState<{
    tone: 'success' | 'warning' | 'error' | 'info';
    title: string;
    detail: string;
  } | null>(null);

  // Formulario de Observación
  const [showObserveForm, setShowObserveForm] = useState<boolean>(false);
  const [obsSelectedDocs, setObsSelectedDocs] = useState<string[]>([]);
  const [obsText, setObsText] = useState<string>('');
  const [savingAction, setSavingAction] = useState<boolean>(false);

  // Subvistas operativas + paginación DOM (evita tirones con 1,000+ filas)
  const [subTab, setSubTab] = useState<'arqueo' | 'observados' | 'conformes'>('arqueo');
  const [listSearch, setListSearch] = useState<string>('');
  const [pendingVisibleCount, setPendingVisibleCount] = useState<number>(100);
  const [verifiedVisibleCount, setVerifiedVisibleCount] = useState<number>(100);
  const scanBusyRef = useRef<boolean>(false);

  // Registro rápido de llamada en Cola de Observados (posta entre turnos)
  const [callNoteById, setCallNoteById] = useState<Record<string, string>>({});
  const [contactsCache, setContactsCache] = useState<Record<string, { telefono?: string | null; email?: string | null }>>({});
  const [savingCallId, setSavingCallId] = useState<string | null>(null);

  const refocusScanner = useCallback(() => {
    setTimeout(() => {
      scanInputRef.current?.focus();
    }, 60);
  }, []);

  // Persistir etiqueta de archivador/paquete
  useEffect(() => {
    try {
      localStorage.setItem(ARCHIVADOR_STORAGE_KEY, ubicacionFisica);
    } catch {}
  }, [ubicacionFisica]);

  // Cargar procesos disponibles (fuentes rápidas + más recientes primero — evita escanear 92k filas al azar)
  useEffect(() => {
    const loadProcesses = async () => {
      const semSet = new Set<string>();
      (config.parametros?.procesos_activos || []).forEach((s) => s && semSet.add(s.trim().toUpperCase()));
      if (config.parametros?.proceso_activo) semSet.add(config.parametros.proceso_activo.trim().toUpperCase());

      try {
        const [cvRes, rRes, pRecentRes, regRes] = await Promise.all([
          supabase.from('cv_modalidades').select('semestre').not('semestre', 'is', null).limit(500),
          supabase.from('reserva_vacantes_detalles').select('starting_semester').not('starting_semester', 'is', null).limit(500),
          supabase.from('participantes').select('SEMESTRE').not('SEMESTRE', 'is', null).order('created_at', { ascending: false }).limit(500),
          supabase.from('regularizacion_ingresantes').select('semestre').not('semestre', 'is', null).order('created_at', { ascending: false }).limit(300),
        ]);
        (cvRes.data || []).forEach((r: any) => r.semestre && semSet.add(String(r.semestre).trim().toUpperCase()));
        (rRes.data || []).forEach((r: any) => r.starting_semester && semSet.add(String(r.starting_semester).trim().toUpperCase()));
        (pRecentRes.data || []).forEach((r: any) => r.SEMESTRE && semSet.add(String(r.SEMESTRE).trim().toUpperCase()));
        (regRes.data || []).forEach((r: any) => r.semestre && semSet.add(String(r.semestre).trim().toUpperCase()));
      } catch {}

      const sorted = Array.from(semSet).sort((a, b) => parseSemRank(b) - parseSemRank(a));
      setAvailableProcesses(sorted);
      setSelectedProcess((prev) => prev || sorted[0] || '');
    };
    loadProcesses();
  }, [config.parametros?.procesos_activos, config.parametros?.proceso_activo]);

  const FULL_SUPERVISION_COLS =
    'id, created_at, dni, nombres_apellidos, carrera, modalidad, semestre, anio, estado, firma_url, huella_url, station_id, operador_dni, operador_nombre, numero_ingreso, anula_ingresos_previos, documentos_entregados, datos_actualizados, supervision_estado, supervision_observacion, supervision_docs_observados, supervision_por, supervision_at, ubicacion_fisica, seguimiento_llamadas';
  const BASE_SUPERVISION_COLS =
    'id, created_at, dni, nombres_apellidos, carrera, modalidad, semestre, anio, estado, firma_url, huella_url, station_id, operador_dni, operador_nombre, numero_ingreso, anula_ingresos_previos, documentos_entregados, datos_actualizados';

  // Cargar TODAS las regularizaciones del proceso paginadas en bloques de 1,000 (supera PostgREST max_rows=1000)
  const fetchRecords = useCallback(async () => {
    if (!selectedProcess) return;
    setLoading(true);
    try {
      const allRows: RegularizacionIngresante[] = [];
      let start = 0;
      const step = 1000;
      let useFullCols = true;

      while (true) {
        const cols = useFullCols ? FULL_SUPERVISION_COLS : BASE_SUPERVISION_COLS;
        const { data, error } = await supabase
          .from('regularizacion_ingresantes')
          .select(cols)
          .in('estado', ['Completado', 'En Proceso'])
          .order('created_at', { ascending: false })
          .range(start, start + step - 1);

        if (error) {
          if (useFullCols && (error.code === '42703' || error.code === 'PGRST204')) {
            useFullCols = false;
            setMissingColumnsWarn(true);
            continue;
          }
          throw error;
        }
        const batch = (data || []) as unknown as RegularizacionIngresante[];
        allRows.push(...batch);
        if (batch.length < step) break;
        start += step;
      }

      if (useFullCols) setMissingColumnsWarn(false);
      const filtered = allRows.filter((r) => matchesSelectedProcess(r, selectedProcess));
      setRecords(filtered);
    } catch (err: any) {
      notify(`Error cargando expedientes para supervisión: ${err?.message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [selectedProcess, notify]);

  // Índice O(1) por DNI priorizando siempre 'Completado' sobre borradores 'En Proceso'
  const recordsByDni = useMemo(() => {
    const map = new Map<string, RegularizacionIngresante>();
    for (const r of records) {
      const key = String(r.dni || '').trim().toUpperCase();
      if (!key) continue;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, r);
      } else if (existing.estado !== 'Completado' && r.estado === 'Completado') {
        map.set(key, r);
      }
    }
    return map;
  }, [records]);

  useEffect(() => {
    fetchRecords();
  }, [fetchRecords]);

  // Cargar teléfono y correo bajo demanda para un DNI
  const fetchContactForDni = useCallback(
    async (dni: string) => {
      const clean = dni.trim();
      if (!clean) return null;
      if (contactsCache[clean]) return contactsCache[clean];
      try {
        const { data } = await supabase
          .from('participantes')
          .select('telefono, email')
          .eq('CODPOSTULANTE', clean)
          .order('created_at', { ascending: false })
          .limit(1);
        const info = data && data[0] ? { telefono: data[0].telefono, email: data[0].email } : { telefono: null, email: null };
        setContactsCache((prev) => ({ ...prev, [clean]: info }));
        return info;
      } catch {
        return null;
      }
    },
    [contactsCache]
  );

  // Precargar teléfonos para la Cola de Observados (1 consulta liviana en lote)
  const observedRecords = useMemo(
    () => records.filter((r) => (r.supervision_estado || 'PENDIENTE') === 'OBSERVADO'),
    [records]
  );

  useEffect(() => {
    if (subTab !== 'observados' || observedRecords.length === 0) return;
    const missingDnis = Array.from(
      new Set(observedRecords.map((r) => r.dni).filter((d) => d && !contactsCache[d]))
    );
    if (missingDnis.length === 0) return;
    supabase
      .from('participantes')
      .select('CODPOSTULANTE, telefono, email')
      .in('CODPOSTULANTE', missingDnis.slice(0, 150))
      .then(({ data }) => {
        if (!data) return;
        setContactsCache((prev) => {
          const next = { ...prev };
          data.forEach((p: any) => {
            if (p.CODPOSTULANTE && !next[p.CODPOSTULANTE]) {
              next[p.CODPOSTULANTE] = { telefono: p.telefono, email: p.email };
            }
          });
          return next;
        });
      });
  }, [subTab, observedRecords, contactsCache]);

  // Guardar estado de supervisión en Supabase y actualizar estado local al instante
  const applySupervisionUpdate = useCallback(
    async (
      rec: RegularizacionIngresante,
      nextStatus: 'CONFORME' | 'OBSERVADO' | 'SUBSANADO',
      options?: {
        observacion?: string | null;
        docsObservados?: string[];
        alsoCompleteEstado?: boolean;
      }
    ) => {
      setSavingAction(true);
      try {
        const nowIso = new Date().toISOString();
        const payload: Record<string, any> = {
          supervision_estado: nextStatus,
          supervision_por: user.name,
          supervision_at: nowIso,
          ubicacion_fisica: ubicacionFisica.trim() || rec.ubicacion_fisica || null,
        };

        if (nextStatus === 'OBSERVADO') {
          payload.supervision_observacion = (options?.observacion || '').trim() || 'Observado en revisión física';
          payload.supervision_docs_observados = options?.docsObservados || [];
        } else {
          // Al pasar a CONFORME / SUBSANADO se limpia observación pendiente pero se guarda trazabilidad
          if (nextStatus === 'CONFORME') {
            payload.supervision_observacion = null;
            payload.supervision_docs_observados = [];
          }
        }

        if (options?.alsoCompleteEstado) {
          payload.estado = 'Completado';
        }

        const { error } = await supabase
          .from('regularizacion_ingresantes')
          .update(payload)
          .eq('id', rec.id);

        if (error) {
          if (error.code === '42703' || error.code === 'PGRST204') {
            setMissingColumnsWarn(true);
            throw new Error(
              'Faltan las columnas de Supervisión Física en regularizacion_ingresantes. Ejecute el SQL actualizado en Supabase.'
            );
          }
          throw error;
        }

        const updatedRec: RegularizacionIngresante = {
          ...rec,
          ...payload,
        };

        setRecords((prev) => prev.map((r) => (r.id === rec.id ? updatedRec : r)));
        setActiveRecord(updatedRec);
        setShowObserveForm(false);
        setObsText('');
        setObsSelectedDocs([]);

        if (nextStatus === 'OBSERVADO') {
          playBeep('warn');
          setScanBanner({
            tone: 'warning',
            title: `EXPEDIENTE OBSERVADO — ${rec.dni}`,
            detail: `${rec.nombres_apellidos} pasó a la Cola de Observados para llamada y subsanación.`,
          });
          notify(`Expediente ${rec.dni} marcado como OBSERVADO.`, 'warning');
        } else {
          playBeep('ok');
          setScanBanner({
            tone: 'success',
            title: `${nextStatus === 'SUBSANADO' ? 'SUBSANADO Y CONFORME' : 'VERIFICADO CONFORME'} — ${rec.dni}`,
            detail: `${rec.nombres_apellidos}${payload.ubicacion_fisica ? ` • Guardado en: ${payload.ubicacion_fisica}` : ''}`,
          });
          notify(`${rec.dni} marcado como ${nextStatus}.`, 'success');
        }

        refocusScanner();
      } catch (err: any) {
        playBeep('error');
        notify(err?.message || 'Error guardando supervisión.', 'error');
      } finally {
        setSavingAction(false);
      }
    },
    [user.name, ubicacionFisica, notify, refocusScanner]
  );

  // Abrir un expediente para inspección
  const openRecordForInspection = useCallback(
    async (rec: RegularizacionIngresante) => {
      setActiveRecord(rec);
      setShowObserveForm(false);
      setObsSelectedDocs(rec.supervision_docs_observados || []);
      setObsText(rec.supervision_observacion || '');
      const contact = await fetchContactForDni(rec.dni);
      setActiveContact(contact);
    },
    [fetchContactForDni]
  );

  // Manejador principal del lector de código de barras (Enter automático + búsqueda O(1) + fallback en vivo a BD)
  const handleBarcodeSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const raw = scanInput.trim();
    if (!raw) return;
    if (scanBusyRef.current) return;

    const cleanDni = raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    setScanInput('');

    if (!selectedProcess) {
      notify('Seleccione primero el Proceso activo para supervisar.', 'warning');
      return;
    }

    scanBusyRef.current = true;
    try {
      // 1. Búsqueda instantánea O(1) en memoria (priorizando Completado sobre En Proceso)
      let exactMatch = recordsByDni.get(cleanDni);

      // 2. Fallback en vivo a Supabase: si un estudiante acaba de terminar en otra mesa hace 5 segundos
      //    y aún no se recargó la lista, lo traemos al instante sin obligar a presionar "Actualizar".
      if (!exactMatch) {
        const { data: liveRows } = await supabase
          .from('regularizacion_ingresantes')
          .select(missingColumnsWarn ? BASE_SUPERVISION_COLS : FULL_SUPERVISION_COLS)
          .eq('dni', cleanDni)
          .in('estado', ['Completado', 'En Proceso'])
          .order('created_at', { ascending: false })
          .limit(5);

        const rows = (liveRows || []) as unknown as RegularizacionIngresante[];
        const matchingLive =
          rows.find((r) => matchesSelectedProcess(r, selectedProcess) && r.estado === 'Completado') ||
          rows.find((r) => matchesSelectedProcess(r, selectedProcess));

        if (matchingLive) {
          exactMatch = matchingLive;
          setRecords((prev) => (prev.some((x) => x.id === matchingLive.id) ? prev : [matchingLive, ...prev]));
        } else {
          playBeep('error');
          setActiveRecord(null);
          setActiveContact(null);
          if (rows.length > 0) {
            const otherSems = rows
              .map((o) => o.datos_actualizados?.proceso_display || o.semestre || 'Otro proceso')
              .join(', ');
            setScanBanner({
              tone: 'error',
              title: `DNI ${cleanDni} NO PERTENECE A ${selectedProcess}`,
              detail: `Este DNI no tiene regularización en ${selectedProcess}. Solo registra trámite anterior en: ${otherSems}.`,
            });
          } else {
            setScanBanner({
              tone: 'error',
              title: `NO REGULARIZADO EN SISTEMA — DNI ${cleanDni}`,
              detail: `El DNI ${cleanDni} no figura en regularizacion_ingresantes para el proceso ${selectedProcess}. Verifique con el operador o en Atención en Ventanilla.`,
            });
          }
          refocusScanner();
          return;
        }
      }

      const supEstado = exactMatch.supervision_estado || 'PENDIENTE';

      // Caso 1: Regularización incompleta ('En Proceso') -> alerta naranja inmediata
      if (exactMatch.estado === 'En Proceso') {
        playBeep('error');
        await openRecordForInspection(exactMatch);
        setScanBanner({
          tone: 'warning',
          title: `REGULARIZACIÓN INCOMPLETA EN SISTEMA ("En Proceso") — ${exactMatch.dni}`,
          detail: `Atendido en ${exactMatch.station_id || 'Mesa'} por ${exactMatch.operador_nombre || 'Operador'}. Revise si ya tiene Firma y Huella para finalizarlo o márquelo como OBSERVADO.`,
        });
        return;
      }

      // Caso 2: Ya estaba OBSERVADO -> abrir ficha con alerta roja para subsanación
      if (supEstado === 'OBSERVADO') {
        playBeep('warn');
        await openRecordForInspection(exactMatch);
        setScanBanner({
          tone: 'warning',
          title: `EXPEDIENTE OBSERVADO PREVIAMENTE — ${exactMatch.dni}`,
          detail: `Motivo: ${exactMatch.supervision_observacion || 'Sin detalle'}. Si el estudiante ya trajo lo faltante, presione "SUBSANADO → CONFORME (F2)".`,
        });
        return;
      }

      // Caso 3: Ya estaba CONFORME o SUBSANADO -> aviso de duplicado
      if (supEstado === 'CONFORME' || supEstado === 'SUBSANADO') {
        playBeep('warn');
        await openRecordForInspection(exactMatch);
        const when = exactMatch.supervision_at
          ? new Date(exactMatch.supervision_at).toLocaleString('es-PE', {
              day: '2-digit',
              month: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
            })
          : '';
        setScanBanner({
          tone: 'info',
          title: `YA VERIFICADO COMO ${supEstado} — ${exactMatch.dni}`,
          detail: `Revisado por ${exactMatch.supervision_por || 'Supervisor'} ${when ? `el ${when}` : ''}${exactMatch.ubicacion_fisica ? ` • Archivador: ${exactMatch.ubicacion_fisica}` : ''}.`,
        });
        refocusScanner();
        return;
      }

      // Caso 4: Regularización 'Completado' y aún 'PENDIENTE' de supervisión física
      if (rapidMode) {
        await applySupervisionUpdate(exactMatch, 'CONFORME');
        return;
      }

      playBeep('ok');
      await openRecordForInspection(exactMatch);
      setScanBanner({
        tone: 'info',
        title: `COINCIDENCIA EXACTA (${selectedProcess}) — ${exactMatch.dni}`,
        detail: `Verifique físicamente los documentos del fólder y presione CONFORME (F2) u OBSERVADO.`,
      });
    } finally {
      scanBusyRef.current = false;
    }
  };

  // Atajo de teclado F2 para aprobar CONFORME / SUBSANADO rápidamente
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'F2' && activeRecord && !showObserveForm && !savingAction) {
        ev.preventDefault();
        if (activeRecord.estado === 'En Proceso') {
          if (activeRecord.firma_url && activeRecord.huella_url) {
            applySupervisionUpdate(activeRecord, 'CONFORME', { alsoCompleteEstado: true });
          }
          return;
        }
        const targetStatus = activeRecord.supervision_estado === 'OBSERVADO' ? 'SUBSANADO' : 'CONFORME';
        applySupervisionUpdate(activeRecord, targetStatus);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeRecord, showObserveForm, savingAction, applySupervisionUpdate]);

  // Registrar llamada / nota en la Cola de Observados (posta entre turnos)
  const handleAddCallLog = async (
    rec: RegularizacionIngresante,
    customNota?: string,
    medio: 'llamada' | 'whatsapp' | 'presencial' = 'llamada'
  ) => {
    const nota = (customNota ?? callNoteById[rec.id] ?? '').trim();
    if (!nota) {
      notify('Escriba una nota breve del contacto o use los botones rápidos.', 'warning');
      return;
    }
    setSavingCallId(rec.id);
    try {
      const entry: RegularizacionLlamadaLog = {
        fecha: new Date().toISOString(),
        usuario: user.name,
        nota,
        medio,
      };
      const nextLogs = [entry, ...(rec.seguimiento_llamadas || [])];
      const { error } = await supabase
        .from('regularizacion_ingresantes')
        .update({ seguimiento_llamadas: nextLogs })
        .eq('id', rec.id);
      if (error) throw error;

      setRecords((prev) => prev.map((r) => (r.id === rec.id ? { ...r, seguimiento_llamadas: nextLogs } : r)));
      if (activeRecord?.id === rec.id) {
        setActiveRecord({ ...activeRecord, seguimiento_llamadas: nextLogs });
      }
      setCallNoteById((prev) => ({ ...prev, [rec.id]: '' }));
      notify('Seguimiento de contacto registrado para el siguiente turno.', 'success');
    } catch (err: any) {
      notify(`Error guardando seguimiento: ${err?.message}`, 'error');
    } finally {
      setSavingCallId(null);
    }
  };

  const openWhatsAppForObserved = (rec: RegularizacionIngresante, rawPhone?: string | null) => {
    const digits = String(rawPhone || '').replace(/\D/g, '');
    if (digits.length < 9) {
      notify('Este ingresante no tiene un número de celular válido registrado.', 'warning');
      return;
    }
    const phone51 = digits.startsWith('51') ? digits : `51${digits}`;
    const obs = rec.supervision_observacion || 'observación pendiente en sus documentos físicos';
    const msg = `Estimado(a) ${rec.nombres_apellidos} (DNI ${rec.dni}), le saludamos de la Dirección de Admisión UNSAAC. Al verificar su expediente físico de Regularización (${selectedProcess} - ${rec.carrera}), se detectó la siguiente observación: "${obs}". Por favor acercarse a la brevedad a nuestras oficinas para subsanar antes del cierre del Art. 74°.`;
    window.open(`https://wa.me/${phone51}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
    handleAddCallLog(rec, 'Mensaje de subsanación enviado por WhatsApp', 'whatsapp');
  };

  // Registros filtrados por fecha para Arqueo del Día
  const dateScopedRecords = useMemo(() => {
    if (showAllDates || !dateFilter) return records;
    return records.filter((r) => (r.created_at || '').slice(0, 10) === dateFilter);
  }, [records, showAllDates, dateFilter]);

  // Estadísticas y Arqueo por Mesa / Operador
  const arqueoStats = useMemo(() => {
    let conformes = 0;
    let observados = 0;
    let pendientes = 0;
    let incompletos = 0;

    const deskMap = new Map<
      string,
      {
        key: string;
        station: string;
        operador: string;
        total: number;
        conformes: number;
        observados: number;
        pendientes: number;
        incompletos: number;
      }
    >();

    dateScopedRecords.forEach((r) => {
      const sup = r.supervision_estado || 'PENDIENTE';
      const isInc = r.estado === 'En Proceso';
      if (isInc) incompletos++;
      if (sup === 'CONFORME' || sup === 'SUBSANADO') conformes++;
      else if (sup === 'OBSERVADO') observados++;
      else pendientes++;

      const st = r.station_id || 'SIN MESA';
      const op = r.operador_nombre || 'Sin Operador';
      const k = `${st} — ${op}`;
      const cur = deskMap.get(k) || {
        key: k,
        station: st,
        operador: op,
        total: 0,
        conformes: 0,
        observados: 0,
        pendientes: 0,
        incompletos: 0,
      };
      cur.total++;
      if (isInc) cur.incompletos++;
      if (sup === 'CONFORME' || sup === 'SUBSANADO') cur.conformes++;
      else if (sup === 'OBSERVADO') cur.observados++;
      else cur.pendientes++;
      deskMap.set(k, cur);
    });

    const byDesk = Array.from(deskMap.values()).sort(
      (a, b) => b.pendientes - a.pendientes || a.station.localeCompare(b.station)
    );

    return {
      total: dateScopedRecords.length,
      conformes,
      observados,
      pendientes,
      incompletos,
      byDesk,
    };
  }, [dateScopedRecords]);

  // Listas para cada subpestaña
  const pendingList = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    return dateScopedRecords.filter((r) => {
      const sup = r.supervision_estado || 'PENDIENTE';
      if (sup !== 'PENDIENTE' && r.estado !== 'En Proceso') return false;
      const deskKey = `${r.station_id || 'SIN MESA'} — ${r.operador_nombre || 'Sin Operador'}`;
      if (selectedDeskFilter !== 'Todas' && deskKey !== selectedDeskFilter) return false;
      if (!q) return true;
      return (
        (r.dni || '').toLowerCase().includes(q) ||
        (r.nombres_apellidos || '').toLowerCase().includes(q) ||
        (r.carrera || '').toLowerCase().includes(q) ||
        (r.operador_nombre || '').toLowerCase().includes(q)
      );
    });
  }, [dateScopedRecords, selectedDeskFilter, listSearch]);

  const verifiedList = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    return records.filter((r) => {
      const sup = r.supervision_estado || 'PENDIENTE';
      if (sup !== 'CONFORME' && sup !== 'SUBSANADO') return false;
      if (!q) return true;
      return (
        (r.dni || '').toLowerCase().includes(q) ||
        (r.nombres_apellidos || '').toLowerCase().includes(q) ||
        (r.carrera || '').toLowerCase().includes(q) ||
        (r.ubicacion_fisica || '').toLowerCase().includes(q) ||
        (r.supervision_por || '').toLowerCase().includes(q)
      );
    });
  }, [records, listSearch]);

  return (
    <div className="space-y-5">
      {/* Alerta si aún no se ejecutó el SQL de columnas de supervisión */}
      {missingColumnsWarn && (
        <div className="p-4 rounded-2xl bg-amber-50 border-2 border-amber-300 text-amber-950 text-xs font-bold flex items-start gap-3">
          <span className="material-symbols-outlined text-amber-600 text-2xl shrink-0">database</span>
          <div>
            <p className="font-black uppercase">Columnas de Supervisión Física pendientes en Supabase</p>
            <p className="mt-0.5 font-medium">
              Ejecute las líneas del paso 10 de <code>supabase_regularizacion_migration.sql</code> en su SQL Editor para guardar estados de supervisión, archivador y llamadas entre turnos.
            </p>
          </div>
        </div>
      )}

      {/* BARRA SUPERIOR: PROCESO ACTIVO OBLIGATORIO + MODO ESCANEO + ARCHIVADOR */}
      <div className="bg-white rounded-2xl border-2 border-slate-200 p-4 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-3">
            <div className="size-11 rounded-xl bg-slate-900 text-amber-300 flex items-center justify-center shrink-0">
              <span className="material-symbols-outlined text-2xl">qr_code_scanner</span>
            </div>
            <div>
              <h2 className="text-base font-black uppercase text-slate-900 leading-tight">
                Supervisión Física de Expedientes (Posta entre Turnos)
              </h2>
              <p className="text-[11px] font-bold text-slate-500">
                Pistolee el código de barras del Ticket 3 para cotejar físicamente el fólder con el proceso seleccionado.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 bg-rose-50 border-2 border-[#7B1523]/30 px-2.5 py-1 rounded-xl">
              <span className="text-[10px] font-black uppercase text-[#7B1523]">Proceso a Supervisar:</span>
              <select
                value={selectedProcess}
                onChange={(e) => {
                  setSelectedProcess(e.target.value);
                  setActiveRecord(null);
                  setScanBanner(null);
                  setSelectedDeskFilter('Todas');
                }}
                className="h-7 px-2 rounded-lg bg-white border border-rose-200 text-xs font-black uppercase text-slate-900 outline-none"
              >
                {availableProcesses.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={fetchRecords}
              className="h-9 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-black uppercase flex items-center gap-1"
            >
              <span className="material-symbols-outlined text-[16px]">refresh</span>
              Actualizar
            </button>
          </div>
        </div>

        {/* ZONA DE PISTOLEO PRINCIPAL */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-end">
          <form onSubmit={handleBarcodeSubmit} className="lg:col-span-6 space-y-1">
            <label className="text-[10px] font-black uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[15px] text-[#7B1523]">barcode_reader</span>
              Pistolear Código de Barras (Ticket 3) o Digitar DNI + Enter
            </label>
            <div className="flex gap-2">
              <input
                ref={scanInputRef}
                type="text"
                autoFocus
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                placeholder={`Escanear DNI de ${selectedProcess || 'proceso'}...`}
                className="flex-1 h-12 px-4 rounded-xl border-2 border-[#7B1523] bg-rose-50/30 font-mono text-base font-black text-slate-900 outline-none focus:bg-white shadow-xs"
              />
              <button
                type="submit"
                className="h-12 px-5 rounded-xl bg-[#7B1523] hover:bg-red-900 text-white text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-sm"
              >
                <span className="material-symbols-outlined text-[18px]">search</span>
                Verificar
              </button>
            </div>
          </form>

          <div className="lg:col-span-3 space-y-1">
            <label className="text-[10px] font-black uppercase tracking-wider text-slate-500 block">
              Paquete / Archivador (Opcional)
            </label>
            <input
              type="text"
              value={ubicacionFisica}
              onChange={(e) => setUbicacionFisica(e.target.value.toUpperCase())}
              placeholder="Ej. CAJA-01 ÁREA A"
              className="w-full h-12 px-3.5 rounded-xl border border-slate-300 bg-slate-50 focus:bg-white text-xs font-black uppercase outline-none focus:border-slate-900"
            />
          </div>

          <div className="lg:col-span-3 space-y-1">
            <label className="text-[10px] font-black uppercase tracking-wider text-slate-500 block">
              Modo de Pistoleo
            </label>
            <button
              type="button"
              onClick={() => {
                setRapidMode((prev) => !prev);
                refocusScanner();
              }}
              className={`w-full h-12 px-3.5 rounded-xl border-2 text-xs font-black uppercase flex items-center justify-center gap-2 transition-all ${
                rapidMode
                  ? 'bg-emerald-600 border-emerald-700 text-white shadow-sm'
                  : 'bg-slate-100 border-slate-300 text-slate-700 hover:bg-slate-200'
              }`}
              title="En Modo Ráfaga, cada ticket válido se marca CONFORME automáticamente al pistolear"
            >
              <span className="material-symbols-outlined text-[18px]">
                {rapidMode ? 'bolt' : 'fact_check'}
              </span>
              {rapidMode ? 'Modo Ráfaga (Auto-OK)' : 'Modo Revisión Detallada'}
            </button>
          </div>
        </div>

        {/* Banner de resultado del último pistoleo */}
        {scanBanner && (
          <div
            className={`p-3.5 rounded-xl border-2 flex items-center justify-between gap-3 ${
              scanBanner.tone === 'success'
                ? 'bg-emerald-50 border-emerald-400 text-emerald-950'
                : scanBanner.tone === 'warning'
                  ? 'bg-amber-50 border-amber-400 text-amber-950'
                  : scanBanner.tone === 'error'
                    ? 'bg-rose-50 border-rose-500 text-rose-950'
                    : 'bg-sky-50 border-sky-400 text-sky-950'
            }`}
          >
            <div className="flex items-center gap-2.5">
              <span className="material-symbols-outlined text-2xl shrink-0">
                {scanBanner.tone === 'success'
                  ? 'check_circle'
                  : scanBanner.tone === 'warning'
                    ? 'warning'
                    : scanBanner.tone === 'error'
                      ? 'error'
                      : 'info'}
              </span>
              <div>
                <p className="text-xs font-black uppercase">{scanBanner.title}</p>
                <p className="text-xs font-semibold opacity-90">{scanBanner.detail}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setScanBanner(null);
                refocusScanner();
              }}
              className="size-7 rounded-lg hover:bg-black/10 flex items-center justify-center shrink-0"
            >
              <span className="material-symbols-outlined text-[18px]">close</span>
            </button>
          </div>
        )}
      </div>

      {/* FICHA DEL EXPEDIENTE ESCANEADO */}
      {activeRecord && (
        <div className="bg-white rounded-2xl border-2 border-slate-900 shadow-md overflow-hidden animate-in fade-in duration-150">
          <div className="px-5 py-3.5 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-amber-400 text-slate-950 text-[10px] font-black uppercase font-mono">
                  DNI {activeRecord.dni}
                </span>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-black uppercase ${
                    activeRecord.estado === 'En Proceso'
                      ? 'bg-amber-500 text-white'
                      : (activeRecord.supervision_estado || 'PENDIENTE') === 'CONFORME' ||
                          activeRecord.supervision_estado === 'SUBSANADO'
                        ? 'bg-emerald-500 text-white'
                        : activeRecord.supervision_estado === 'OBSERVADO'
                          ? 'bg-rose-600 text-white'
                          : 'bg-slate-700 text-slate-200'
                  }`}
                >
                  {activeRecord.estado === 'En Proceso'
                    ? 'INCOMPLETO EN SISTEMA'
                    : activeRecord.supervision_estado || 'PENDIENTE DE REVISIÓN'}
                </span>
                {activeRecord.operador_nombre === user.name && (
                  <span className="px-2 py-0.5 rounded bg-white/15 text-slate-200 text-[10px] font-bold uppercase">
                    Mismo operador
                  </span>
                )}
              </div>
              <h3 className="text-lg font-black uppercase mt-1">{activeRecord.nombres_apellidos}</h3>
              <p className="text-xs font-bold text-slate-300 uppercase">
                {activeRecord.carrera}
                {resolveCareerArea(activeRecord.carrera, null)
                  ? ` (ÁREA ${resolveCareerArea(activeRecord.carrera, null)})`
                  : ''}{' '}
                • {activeRecord.modalidad} •{' '}
                {activeRecord.datos_actualizados?.proceso_display || activeRecord.semestre}
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                setActiveRecord(null);
                refocusScanner();
              }}
              className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-black uppercase"
            >
              Cerrar Ficha
            </button>
          </div>

          <div className="p-5 space-y-4">
            {/* Datos de Ventanilla + Contacto del Ingresante */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
                <span className="text-[10px] font-black uppercase text-slate-400">Atendido en Ventanilla</span>
                <p className="font-black text-slate-900">{activeRecord.operador_nombre || '—'}</p>
                <p className="text-[11px] font-bold text-slate-600">
                  {activeRecord.station_id || 'Sin mesa'} •{' '}
                  {new Date(activeRecord.created_at).toLocaleString('es-PE', {
                    day: '2-digit',
                    month: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </p>
              </div>

              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
                <span className="text-[10px] font-black uppercase text-slate-400">Validación Biométrica</span>
                <div className="flex flex-wrap gap-2 pt-0.5">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                      activeRecord.firma_url
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-rose-100 text-rose-800'
                    }`}
                  >
                    {activeRecord.firma_url ? '✓ Firma OK' : '✕ Falta Firma'}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                      activeRecord.huella_url
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-rose-100 text-rose-800'
                    }`}
                  >
                    {activeRecord.huella_url ? '✓ Huella OK' : '✕ Falta Huella'}
                  </span>
                </div>
                {activeRecord.anula_ingresos_previos && (
                  <p className="text-[10px] font-black text-rose-700 uppercase pt-0.5">
                    ⚠ {activeRecord.numero_ingreso}° Ingreso (Anula anterior)
                  </p>
                )}
              </div>

              <div className="p-3 rounded-xl bg-sky-50 border border-sky-200 text-xs space-y-1">
                <span className="text-[10px] font-black uppercase text-sky-700">Contacto del Ingresante</span>
                <p className="font-black text-sky-950 font-mono text-sm">
                  {activeContact?.telefono || 'Sin teléfono'}
                </p>
                <p className="text-[11px] font-bold text-sky-800 truncate">
                  {activeContact?.email || 'Sin correo'}
                </p>
              </div>
            </div>

            {/* Checklist físico reportado por ventanilla */}
            <div className="space-y-2">
              <p className="text-[11px] font-black uppercase text-slate-600">
                Documentos reportados como entregados en ventanilla ({(activeRecord.documentos_entregados || []).filter((d) => d.entregado).length}/{(activeRecord.documentos_entregados || []).length}):
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {(activeRecord.documentos_entregados || []).map((doc) => {
                  const isFlagged = obsSelectedDocs.includes(doc.nombre);
                  return (
                    <div
                      key={doc.id}
                      onClick={() => {
                        if (!showObserveForm) return;
                        setObsSelectedDocs((prev) =>
                          prev.includes(doc.nombre) ? prev.filter((n) => n !== doc.nombre) : [...prev, doc.nombre]
                        );
                      }}
                      className={`p-2.5 rounded-xl border text-xs flex items-center justify-between gap-2 ${
                        showObserveForm ? 'cursor-pointer' : ''
                      } ${
                        isFlagged
                          ? 'bg-rose-50 border-rose-400 text-rose-900'
                          : doc.entregado
                            ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                            : 'bg-slate-50 border-slate-200 text-slate-500'
                      }`}
                    >
                      <span className="font-bold">
                        {isFlagged ? '⚠ ' : doc.entregado ? '✓ ' : '○ '}
                        {doc.nombre}
                      </span>
                      {doc.obligatorio && (
                        <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600 shrink-0">
                          Oblig.
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Panel de observación desplegable */}
            {showObserveForm && (
              <div className="p-4 rounded-2xl bg-rose-50 border-2 border-rose-300 space-y-3">
                <p className="text-xs font-black uppercase text-rose-900">
                  Registrar Observación Física (haga clic arriba en los documentos con problema o seleccione un motivo):
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {PRESET_OBSERVACIONES.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() =>
                        setObsText((prev) => (prev ? `${prev} • ${preset}` : preset))
                      }
                      className="px-2.5 py-1 rounded-lg bg-white hover:bg-rose-100 border border-rose-200 text-[11px] font-bold text-rose-900"
                    >
                      + {preset}
                    </button>
                  ))}
                </div>
                <textarea
                  rows={2}
                  value={obsText}
                  onChange={(e) => setObsText(e.target.value)}
                  placeholder="Detalle exacto de la observación para que el turno correspondiente llame al estudiante..."
                  className="w-full p-3 rounded-xl border border-rose-300 bg-white text-xs font-bold outline-none focus:border-rose-600"
                />
                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowObserveForm(false)}
                    className="h-10 px-4 rounded-xl bg-white border border-slate-300 text-slate-700 text-xs font-black uppercase"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={savingAction}
                    onClick={() =>
                      applySupervisionUpdate(activeRecord, 'OBSERVADO', {
                        observacion: obsText || obsSelectedDocs.join(', '),
                        docsObservados: obsSelectedDocs,
                      })
                    }
                    className="h-10 px-5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black uppercase flex items-center gap-1.5 shadow-sm disabled:opacity-50"
                  >
                    <span className="material-symbols-outlined text-[17px]">report</span>
                    Guardar como OBSERVADO
                  </button>
                </div>
              </div>
            )}

            {/* Botones de decisión rápida */}
            {!showObserveForm && (
              <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setShowObserveForm(true)}
                  className="h-12 px-5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-800 border-2 border-rose-300 text-xs font-black uppercase flex items-center gap-1.5"
                >
                  <span className="material-symbols-outlined text-[18px]">report_problem</span>
                  Marcar OBSERVADO (Falta Documento)
                </button>

                {activeRecord.estado === 'En Proceso' ? (
                  activeRecord.firma_url && activeRecord.huella_url ? (
                    <button
                      type="button"
                      disabled={savingAction}
                      onClick={() =>
                        applySupervisionUpdate(activeRecord, 'CONFORME', { alsoCompleteEstado: true })
                      }
                      className="h-12 px-6 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase tracking-wider flex items-center gap-2 shadow-md disabled:opacity-50"
                    >
                      <span className="material-symbols-outlined">verified</span>
                      Finalizar Regularización y Dar CONFORME (F2)
                    </button>
                  ) : (
                    <div className="px-4 py-2.5 rounded-xl bg-amber-100 border border-amber-300 text-amber-950 text-xs font-black">
                      No puede aprobarse CONFORME: falta {!activeRecord.firma_url ? 'Firma' : ''}{' '}
                      {!activeRecord.firma_url && !activeRecord.huella_url ? 'y ' : ''}
                      {!activeRecord.huella_url ? 'Huella' : ''}. Márquelo como OBSERVADO.
                    </div>
                  )
                ) : (
                  <button
                    type="button"
                    disabled={savingAction}
                    onClick={() =>
                      applySupervisionUpdate(
                        activeRecord,
                        activeRecord.supervision_estado === 'OBSERVADO' ? 'SUBSANADO' : 'CONFORME'
                      )
                    }
                    className="h-12 px-7 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase tracking-wider flex items-center gap-2 shadow-md disabled:opacity-50"
                  >
                    <span className="material-symbols-outlined">check_circle</span>
                    {activeRecord.supervision_estado === 'OBSERVADO'
                      ? 'SUBSANADO → CONFORME (F2)'
                      : 'EXPEDIENTE CONFORME (F2)'}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUBPESTAÑAS OPERATIVAS DE SUPERVISIÓN */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white p-2 rounded-2xl border border-slate-200 shadow-sm">
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setSubTab('arqueo')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black uppercase flex items-center gap-1.5 ${
              subTab === 'arqueo' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <span className="material-symbols-outlined text-[16px]">inventory_2</span>
            Arqueo / Sin Escanear ({arqueoStats.pendientes})
          </button>

          <button
            type="button"
            onClick={() => setSubTab('observados')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black uppercase flex items-center gap-1.5 ${
              subTab === 'observados'
                ? 'bg-rose-600 text-white'
                : observedRecords.length > 0
                  ? 'bg-rose-50 text-rose-800 border border-rose-200 hover:bg-rose-100'
                  : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <span className="material-symbols-outlined text-[16px]">phone_in_talk</span>
            Cola de Observados / Llamadas ({observedRecords.length})
          </button>

          <button
            type="button"
            onClick={() => setSubTab('conformes')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black uppercase flex items-center gap-1.5 ${
              subTab === 'conformes' ? 'bg-emerald-700 text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <span className="material-symbols-outlined text-[16px]">verified</span>
            Verificados ({verifiedList.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {subTab === 'arqueo' && (
            <>
              <input
                type="date"
                value={dateFilter}
                disabled={showAllDates}
                onChange={(e) => setDateFilter(e.target.value)}
                className="h-9 px-2.5 rounded-xl border border-slate-300 text-xs font-bold disabled:opacity-40"
              />
              <label className="flex items-center gap-1.5 text-xs font-bold text-slate-600 cursor-pointer px-1">
                <input
                  type="checkbox"
                  checked={showAllDates}
                  onChange={(e) => setShowAllDates(e.target.checked)}
                />
                Todo {selectedProcess}
              </label>
            </>
          )}
          <input
            type="text"
            value={listSearch}
            onChange={(e) => setListSearch(e.target.value)}
            placeholder="Filtrar DNI, nombre, archivador..."
            className="h-9 px-3 rounded-xl border border-slate-300 text-xs font-bold w-52 outline-none focus:border-[#7B1523]"
          />
        </div>
      </div>

      {/* SUBVISTA A: ARQUEO DEL DÍA POR MESA + FÓLDERES SIN ESCANEAR */}
      {subTab === 'arqueo' && (
        <div className="space-y-4">
          {/* KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-xs">
              <span className="text-[10px] font-black uppercase text-slate-400">Regularizados</span>
              <p className="text-2xl font-black text-slate-900 mt-0.5">{arqueoStats.total}</p>
            </div>
            <div className="bg-white rounded-2xl border border-emerald-200 p-3.5 shadow-xs">
              <span className="text-[10px] font-black uppercase text-emerald-700">Físico Conforme</span>
              <p className="text-2xl font-black text-emerald-700 mt-0.5">{arqueoStats.conformes}</p>
            </div>
            <div className="bg-white rounded-2xl border border-amber-200 p-3.5 shadow-xs">
              <span className="text-[10px] font-black uppercase text-amber-700">Sin Escanear</span>
              <p className="text-2xl font-black text-amber-600 mt-0.5">{arqueoStats.pendientes}</p>
            </div>
            <div className="bg-white rounded-2xl border border-rose-200 p-3.5 shadow-xs">
              <span className="text-[10px] font-black uppercase text-rose-700">Observados</span>
              <p className="text-2xl font-black text-rose-600 mt-0.5">{arqueoStats.observados}</p>
            </div>
            <div className="bg-white rounded-2xl border border-orange-200 p-3.5 shadow-xs">
              <span className="text-[10px] font-black uppercase text-orange-700">En Proceso (Inc.)</span>
              <p className="text-2xl font-black text-orange-600 mt-0.5">{arqueoStats.incompletos}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Arqueo por Mesa / Operador */}
            <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-xs font-black uppercase text-slate-700">
                  Arqueo por Mesa y Operador ({arqueoStats.byDesk.length})
                </h3>
                {selectedDeskFilter !== 'Todas' && (
                  <button
                    type="button"
                    onClick={() => setSelectedDeskFilter('Todas')}
                    className="text-[10px] font-black text-[#7B1523] uppercase hover:underline"
                  >
                    Ver Todas
                  </button>
                )}
              </div>
              <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
                {arqueoStats.byDesk.length === 0 ? (
                  <p className="p-6 text-center text-xs font-bold text-slate-400">
                    Sin atenciones en la fecha seleccionada.
                  </p>
                ) : (
                  arqueoStats.byDesk.map((d) => {
                    const active = selectedDeskFilter === d.key;
                    return (
                      <div
                        key={d.key}
                        onClick={() => setSelectedDeskFilter(active ? 'Todas' : d.key)}
                        className={`p-3 cursor-pointer transition-colors ${
                          active ? 'bg-rose-50 border-l-4 border-l-[#7B1523]' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="px-1.5 py-0.5 rounded bg-slate-900 text-amber-300 text-[10px] font-black uppercase mr-1.5">
                              {d.station}
                            </span>
                            <span className="text-xs font-black text-slate-900 truncate">{d.operador}</span>
                          </div>
                          <span className="text-xs font-black text-slate-600 shrink-0">{d.total} reg.</span>
                        </div>
                        <div className="flex flex-wrap gap-2 mt-1.5 text-[10px] font-black uppercase">
                          <span className="text-emerald-700">✓ {d.conformes} conf.</span>
                          <span className={d.pendientes > 0 ? 'text-amber-700' : 'text-slate-400'}>
                            • {d.pendientes} sin escanear
                          </span>
                          {d.observados > 0 && <span className="text-rose-600">• {d.observados} obs.</span>}
                          {d.incompletos > 0 && <span className="text-orange-600">• {d.incompletos} inc.</span>}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Lista de Fólderes Faltantes por Escanear */}
            <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-xs font-black uppercase text-slate-700">
                  Fólderes Pendientes de Escanear ({pendingList.length})
                </h3>
                <span className="text-[10px] font-bold text-slate-500">
                  {selectedDeskFilter === 'Todas' ? 'Todas las mesas' : selectedDeskFilter}
                </span>
              </div>
              <div className="overflow-x-auto max-h-[420px]">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 sticky top-0 text-[10px] font-black uppercase text-slate-500">
                    <tr>
                      <th className="py-2.5 px-3">DNI</th>
                      <th className="py-2.5 px-3">Ingresante / Carrera</th>
                      <th className="py-2.5 px-3">Mesa / Operador</th>
                      <th className="py-2.5 px-3 text-right">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {loading ? (
                      <tr>
                        <td colSpan={4} className="py-8 text-center text-slate-400 font-bold">
                          Cargando expedientes...
                        </td>
                      </tr>
                    ) : pendingList.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-8 text-center text-emerald-700 font-black">
                          ¡Todo escaneado! No quedan fólderes pendientes para este filtro.
                        </td>
                      </tr>
                    ) : (
                      pendingList.slice(0, pendingVisibleCount).map((rec) => (
                        <tr key={rec.id} className="hover:bg-slate-50">
                          <td className="py-2.5 px-3 font-mono font-black text-slate-800">{rec.dni}</td>
                          <td className="py-2.5 px-3">
                            <div className="font-black text-slate-900 uppercase">{rec.nombres_apellidos}</div>
                            <div className="text-[10px] font-bold text-slate-500 uppercase">
                              {rec.carrera}
                              {rec.estado === 'En Proceso' && (
                                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-orange-100 text-orange-800">
                                  EN PROCESO
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-[11px] font-bold text-slate-600">
                            <div>{rec.station_id || '-'}</div>
                            <div className="text-[10px] text-slate-400">{rec.operador_nombre || '-'}</div>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => openRecordForInspection(rec)}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-[#7B1523] text-white text-[10px] font-black uppercase"
                            >
                              Revisar
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              {pendingList.length > pendingVisibleCount && (
                <div className="p-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs">
                  <span className="font-bold text-slate-500">
                    Mostrando {pendingVisibleCount} de {pendingList.length} pendientes
                  </span>
                  <button
                    type="button"
                    onClick={() => setPendingVisibleCount((c) => c + 100)}
                    className="px-3 py-1 rounded-lg bg-slate-900 hover:bg-[#7B1523] text-white font-black uppercase text-[10px]"
                  >
                    Ver 100 más
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SUBVISTA B: COLA COMPARTIDA DE OBSERVADOS Y LLAMADAS (POSTA ENTRE TURNOS) */}
      {subTab === 'observados' && (
        <div className="space-y-3">
          {observedRecords.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-emerald-700 font-black text-sm">
              No hay expedientes observados pendientes en {selectedProcess}.
            </div>
          ) : (
            observedRecords
              .filter((r) => {
                const q = listSearch.trim().toLowerCase();
                if (!q) return true;
                return (
                  (r.dni || '').toLowerCase().includes(q) ||
                  (r.nombres_apellidos || '').toLowerCase().includes(q) ||
                  (r.carrera || '').toLowerCase().includes(q) ||
                  (r.supervision_observacion || '').toLowerCase().includes(q)
                );
              })
              .map((rec) => {
                const contact = contactsCache[rec.dni];
                const logs = rec.seguimiento_llamadas || [];
                return (
                  <div
                    key={rec.id}
                    className="bg-white rounded-2xl border-2 border-rose-200 p-4 shadow-sm space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-black uppercase">
                            OBSERVADO
                          </span>
                          <span className="font-mono text-xs font-black text-slate-800">DNI {rec.dni}</span>
                          <span className="text-[11px] font-bold text-slate-500">
                            Atendió: {rec.operador_nombre || '—'} ({rec.station_id || '-'}) • Observó:{' '}
                            {rec.supervision_por || '—'}
                          </span>
                        </div>
                        <h4 className="text-base font-black text-slate-900 uppercase">{rec.nombres_apellidos}</h4>
                        <p className="text-xs font-bold text-slate-600 uppercase">
                          {rec.carrera} • {rec.modalidad}
                        </p>
                        <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-900">
                          Motivo: {rec.supervision_observacion || 'Sin detalle'}
                        </div>
                      </div>

                      <div className="flex flex-col items-end gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="px-2.5 py-1.5 rounded-xl bg-sky-50 border border-sky-200 text-sky-900 font-mono text-xs font-black">
                            📞 {contact?.telefono || 'Sin tel.'}
                          </span>
                          <button
                            type="button"
                            onClick={() => openWhatsAppForObserved(rec, contact?.telefono)}
                            className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black uppercase flex items-center gap-1"
                          >
                            <span className="material-symbols-outlined text-[15px]">chat</span>
                            WhatsApp
                          </button>
                          <button
                            type="button"
                            onClick={() => applySupervisionUpdate(rec, 'SUBSANADO')}
                            className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-emerald-700 text-white text-[11px] font-black uppercase flex items-center gap-1"
                          >
                            <span className="material-symbols-outlined text-[15px]">task_alt</span>
                            Subsanar → Conforme
                          </button>
                        </div>
                        <span className="text-[10px] font-black uppercase text-slate-500">
                          {logs.length === 0 ? '⚠ SIN LLAMAR AÚN' : `${logs.length} contacto(s) registrados`}
                        </span>
                      </div>
                    </div>

                    {/* Registro de posta entre turnos */}
                    <div className="pt-2 border-t border-slate-100 space-y-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <input
                          type="text"
                          value={callNoteById[rec.id] || ''}
                          onChange={(e) =>
                            setCallNoteById((prev) => ({ ...prev, [rec.id]: e.target.value }))
                          }
                          placeholder="Registrar resultado de llamada para el siguiente turno..."
                          className="flex-1 min-w-[220px] h-9 px-3 rounded-xl border border-slate-300 text-xs font-bold outline-none focus:border-slate-900"
                        />
                        <button
                          type="button"
                          disabled={savingCallId === rec.id}
                          onClick={() => handleAddCallLog(rec, 'Llamado — No contestó', 'llamada')}
                          className="h-9 px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-black uppercase"
                        >
                          No contestó
                        </button>
                        <button
                          type="button"
                          disabled={savingCallId === rec.id}
                          onClick={() =>
                            handleAddCallLog(rec, 'Contestó — Prometió acercarse a subsanar', 'llamada')
                          }
                          className="h-9 px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-black uppercase"
                        >
                          Vendrá a subsanar
                        </button>
                        <button
                          type="button"
                          disabled={savingCallId === rec.id}
                          onClick={() => handleAddCallLog(rec)}
                          className="h-9 px-3.5 rounded-xl bg-[#7B1523] hover:bg-red-900 text-white text-[10px] font-black uppercase"
                        >
                          Guardar Nota
                        </button>
                      </div>

                      {logs.length > 0 && (
                        <div className="bg-slate-50 rounded-xl p-2.5 space-y-1">
                          {logs.slice(0, 4).map((l, idx) => (
                            <div key={idx} className="text-[11px] font-semibold text-slate-700 flex flex-wrap gap-1.5">
                              <span className="font-mono text-[10px] text-slate-400">
                                {new Date(l.fecha).toLocaleString('es-PE', {
                                  day: '2-digit',
                                  month: '2-digit',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </span>
                              <span className="font-black text-slate-900">{l.usuario}:</span>
                              <span>{l.nota}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
          )}
        </div>
      )}

      {/* SUBVISTA C: VERIFICADOS (CONFORMES / SUBSANADOS) */}
      {subTab === 'conformes' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-black uppercase text-slate-500">
                <tr>
                  <th className="py-3 px-3 text-center">N°</th>
                  <th className="py-3 px-3">DNI</th>
                  <th className="py-3 px-3">Ingresante / Carrera</th>
                  <th className="py-3 px-3">Estado</th>
                  <th className="py-3 px-3">Archivador / Paquete</th>
                  <th className="py-3 px-3">Supervisó / Hora</th>
                  <th className="py-3 px-3 text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {verifiedList.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-400 font-bold">
                      Aún no hay expedientes verificados como conformes en {selectedProcess}.
                    </td>
                  </tr>
                ) : (
                  verifiedList.slice(0, verifiedVisibleCount).map((rec, idx) => (
                    <tr key={rec.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-3 text-center font-black text-slate-400">{idx + 1}</td>
                      <td className="py-2.5 px-3 font-mono font-black text-slate-800">{rec.dni}</td>
                      <td className="py-2.5 px-3">
                        <div className="font-black text-slate-900 uppercase">{rec.nombres_apellidos}</div>
                        <div className="text-[10px] font-bold text-slate-500 uppercase">{rec.carrera}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                            rec.supervision_estado === 'SUBSANADO'
                              ? 'bg-sky-100 text-sky-800'
                              : 'bg-emerald-100 text-emerald-800'
                          }`}
                        >
                          {rec.supervision_estado}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] font-black text-slate-700">
                        {rec.ubicacion_fisica || '—'}
                      </td>
                      <td className="py-2.5 px-3 text-[11px] font-bold text-slate-600">
                        <div>{rec.supervision_por || '—'}</div>
                        <div className="text-[10px] text-slate-400">
                          {rec.supervision_at
                            ? new Date(rec.supervision_at).toLocaleString('es-PE', {
                                day: '2-digit',
                                month: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit',
                              })
                            : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => openRecordForInspection(rec)}
                          className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-black uppercase"
                        >
                          Ver
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {verifiedList.length > verifiedVisibleCount && (
            <div className="p-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs">
              <span className="font-bold text-slate-500">
                Mostrando {verifiedVisibleCount} de {verifiedList.length} verificados
              </span>
              <button
                type="button"
                onClick={() => setVerifiedVisibleCount((c) => c + 100)}
                className="px-3.5 py-1.5 rounded-xl bg-slate-900 hover:bg-[#7B1523] text-white font-black uppercase text-[11px]"
              >
                Ver 100 más
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
