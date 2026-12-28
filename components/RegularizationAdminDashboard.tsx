import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { supabase } from '../lib/supabaseClient';
import {
  Participant,
  RegularizacionConfig,
  RegularizacionIngresante,
  ToastMessage,
  User,
  VacancyReservationDetail,
} from '../types';
import {
  exportOfficialRegularizacionPlanillaPdf,
  exportRegularizacionPlanillaPdf,
  OfficialPlanillaRow,
  OfficialPlanillaSection,
} from '../lib/regularizationPlanillaPdf';

interface RegularizationAdminDashboardProps {
  user: User;
  config: RegularizacionConfig;
  resolveCareerArea: (carrera?: string | null, codigoCarrera?: string | null) => string | null;
  notify: (msg: string, type?: ToastMessage['type']) => void;
  onReprintTicket: (rec: RegularizacionIngresante, mode: 'both' | 'caratula') => void;
}

interface UnifiedEntrantRow {
  dni: string;
  nombres: string;
  carrera: string;
  codigo_carrera?: string | null;
  area?: string | null;
  filial?: string | null;
  modalidad: string;
  semestre: string;
  fechaIngreso?: string | null;
  omerito: string;
  nota: string;
  esReserva: boolean;
  semestreIngresoOriginal?: string | null;
  regRecord: RegularizacionIngresante | null;
}

const parseSemRank = (sem: string): number => {
  const m = String(sem || '').match(/(20\d{2}|19\d{2})/);
  const y = m ? parseInt(m[1], 10) : 0;
  const u = String(sem || '').toUpperCase();
  const h = u.includes('II') ? 2 : u.includes('I') ? 1 : 0;
  return y * 10 + h;
};

const parseMeritNum = (val?: string | null): number => {
  const n = parseInt(String(val || '').replace(/\D/g, ''), 10);
  return isNaN(n) ? 999999 : n;
};

export const RegularizationAdminDashboard: React.FC<RegularizationAdminDashboardProps> = ({
  user,
  config,
  resolveCareerArea,
  notify,
  onReprintTicket,
}) => {
  const [subView, setSubView] = useState<'avance' | 'detalle'>('avance');
  const [availableProcesses, setAvailableProcesses] = useState<string[]>([]);
  const [selectedProcess, setSelectedProcess] = useState<string>(() => {
    const actives = config.parametros?.procesos_activos || [];
    return actives[0] || config.parametros?.proceso_activo || '';
  });

  const [loading, setLoading] = useState(false);
  const [processEntrants, setProcessEntrants] = useState<UnifiedEntrantRow[]>([]);
  const [allRegularizaciones, setAllRegularizaciones] = useState<RegularizacionIngresante[]>([]);

  // Filtros de Avance & Planilla
  const [filterModalidad, setFilterModalidad] = useState<string>('Todas');
  const [filterArea, setFilterArea] = useState<string>('Todas');
  const [schoolSearch, setSchoolSearch] = useState<string>('');
  const [exportingPdf, setExportingPdf] = useState(false);
  const [pdfProgressText, setPdfProgressText] = useState('');

  // Filtros de tabla operativa detallada
  const [detailSearch, setDetailSearch] = useState('');
  const [detailOperator, setDetailOperator] = useState('Todos');
  const [detailDate, setDetailDate] = useState('');
  const [detailVisibleCount, setDetailVisibleCount] = useState(120);
  const [previewMedia, setPreviewMedia] = useState<{ title: string; url: string } | null>(null);

  // 1. Cargar lista de procesos/semestres existentes (fuentes rápidas + más recientes primero)
  useEffect(() => {
    const loadProcesses = async () => {
      try {
        const semSet = new Set<string>();
        const [cvRes, rRes, pRecentRes] = await Promise.all([
          supabase.from('cv_modalidades').select('semestre').not('semestre', 'is', null).limit(500),
          supabase.from('reserva_vacantes_detalles').select('starting_semester').not('starting_semester', 'is', null).limit(500),
          supabase.from('participantes').select('SEMESTRE').not('SEMESTRE', 'is', null).order('created_at', { ascending: false }).limit(500),
        ]);
        (cvRes.data || []).forEach((x: any) => {
          const s = String(x?.semestre || '').trim().toUpperCase();
          if (s && s !== '-') semSet.add(s);
        });
        (rRes.data || []).forEach((x: any) => {
          const s = String(x?.starting_semester || '').trim().toUpperCase();
          if (s && s !== '-') semSet.add(s);
        });
        (pRecentRes.data || []).forEach((x: any) => {
          const s = String(x?.SEMESTRE || '').trim().toUpperCase();
          if (s && s !== '-') semSet.add(s);
        });
        (config.parametros?.procesos_activos || []).forEach((s) => {
          if (s && s.trim()) semSet.add(s.trim().toUpperCase());
        });
        if (config.parametros?.proceso_activo) {
          semSet.add(config.parametros.proceso_activo.trim().toUpperCase());
        }
        const sorted = Array.from(semSet).sort((a, b) => parseSemRank(b) - parseSemRank(a) || b.localeCompare(a));
        setAvailableProcesses(sorted);
        if (!selectedProcess && sorted.length > 0) {
          setSelectedProcess(sorted[0]);
        }
      } catch {}
    };
    loadProcesses();
  }, [config.parametros?.procesos_activos, config.parametros?.proceso_activo]);

  // 2. Cargar TODOS los ingresantes del proceso seleccionado (paginado > 1000) + Reservas + Regularizaciones (paginado > 1000)
  const fetchProcessAdvance = useCallback(async () => {
    if (!selectedProcess) return;
    setLoading(true);
    try {
      // Paginación en bloques de 1000 con columnas específicas (mínimo egress en Supabase)
      const allParts: Participant[] = [];
      let start = 0;
      const step = 1000;
      while (true) {
        const { data, error } = await supabase
          .from('participantes')
          .select('id, CODPOSTULANTE, NOMBRE, CARRERA, codigo_carrera, FILIAL, MODALIDAD, SEMESTRE, ANIO, NOTA, OMERITO, FECHAINGRESO')
          .eq('SEMESTRE', selectedProcess)
          .range(start, start + step - 1);
        if (error) throw error;
        const batch = (data || []) as Participant[];
        allParts.push(...batch);
        if (batch.length < step) break;
        start += step;
      }

      // Reservas de vacante con inicio en este proceso (paginado si supera 1000)
      const activeReservasAll: VacancyReservationDetail[] = [];
      let resStart = 0;
      while (true) {
        const { data, error } = await supabase
          .from('reserva_vacantes_detalles')
          .select('id, student_code, student_name, carrera, starting_semester, admission_modality, is_withdrawn')
          .eq('starting_semester', selectedProcess)
          .range(resStart, resStart + step - 1);
        if (error) {
          console.warn('[RegularizationAdminDashboard] Error cargando reservas:', error);
          break;
        }
        const batch = (data || []) as VacancyReservationDetail[];
        activeReservasAll.push(...batch);
        if (batch.length < step) break;
        resStart += step;
      }

      // Regularizaciones completadas PAGINADAS en bloques de 1000 (supera el tope PostgREST max_rows=1000)
      const baseRegCols =
        'id, created_at, dni, nombres_apellidos, carrera, modalidad, semestre, anio, firma_url, huella_url, station_id, operador_dni, operador_nombre, estado, numero_ingreso, anula_ingresos_previos, ingresos_previos, documentos_entregados, datos_actualizados';
      const completedRegs: RegularizacionIngresante[] = [];
      let regStart = 0;
      let includeSupCol = true;
      while (true) {
        const cols = includeSupCol ? `${baseRegCols}, supervision_estado` : baseRegCols;
        const { data, error } = await supabase
          .from('regularizacion_ingresantes')
          .select(cols)
          .eq('estado', 'Completado')
          .order('created_at', { ascending: false })
          .range(regStart, regStart + step - 1);

        if (error) {
          if (includeSupCol && (error.code === '42703' || error.code === 'PGRST204')) {
            includeSupCol = false;
            continue;
          }
          throw error;
        }
        const batch = (data || []) as unknown as RegularizacionIngresante[];
        completedRegs.push(...batch);
        if (batch.length < step) break;
        regStart += step;
      }

      setAllRegularizaciones(completedRegs);

      // Mapear regularizaciones aplicables a este proceso por DNI
      const regByDni = new Map<string, RegularizacionIngresante>();
      completedRegs.forEach((reg) => {
        const regSem = String(reg.semestre || '').trim().toUpperCase();
        const procDisp = String(reg.datos_actualizados?.proceso_display || '').trim().toUpperCase();
        const resInicio = String(reg.datos_actualizados?.reserva_vacante?.semestre_inicio || '').trim().toUpperCase();
        const matchesThisProcess =
          regSem === selectedProcess ||
          resInicio === selectedProcess ||
          procDisp.startsWith(selectedProcess);

        if (matchesThisProcess && !regByDni.has(reg.dni)) {
          regByDni.set(reg.dni, reg);
        }
      });

      // Unificar ingresantes directos del proceso
      const unifiedMap = new Map<string, UnifiedEntrantRow>();
      allParts.forEach((p) => {
        const dni = String(p.CODPOSTULANTE || '').trim();
        if (!dni) return;
        const regRecord = regByDni.get(dni) || null;
        unifiedMap.set(dni, {
          dni,
          nombres: (regRecord?.nombres_apellidos || p.NOMBRE || '').toUpperCase(),
          carrera: (p.CARRERA || '').toUpperCase(),
          codigo_carrera: p.codigo_carrera,
          area: regRecord?.datos_actualizados?.area || resolveCareerArea(p.CARRERA, p.codigo_carrera),
          filial: p.FILIAL,
          modalidad: (p.MODALIDAD || 'SIN MODALIDAD').toUpperCase(),
          semestre: selectedProcess,
          fechaIngreso: p.FECHAINGRESO || null,
          omerito: p.OMERITO || '-',
          nota: p.NOTA || '-',
          esReserva: false,
          regRecord,
        });
      });

      // Sumar ingresantes habilitados por Reserva de Vacante (no retirados) que inician en este proceso
      const activeReservas = activeReservasAll.filter((r) => !r.is_withdrawn);

      // Enriquecer notas, mérito, filial y semestre original de las reservas desde `participantes`
      const reservaDnis = Array.from(
        new Set(
          activeReservas
            .map((r) => String(r.student_code || '').trim())
            .filter((dni) => dni && !unifiedMap.has(dni))
        )
      );
      const reservaParticipantMap = new Map<string, Participant>();
      for (let i = 0; i < reservaDnis.length; i += 150) {
        const chunk = reservaDnis.slice(i, i + 150);
        const { data: pRows } = await supabase
          .from('participantes')
          .select('id, CODPOSTULANTE, NOMBRE, CARRERA, codigo_carrera, FILIAL, MODALIDAD, SEMESTRE, ANIO, NOTA, OMERITO, FECHAINGRESO')
          .in('CODPOSTULANTE', chunk);
        ((pRows || []) as Participant[]).forEach((p) => {
          const dni = String(p.CODPOSTULANTE || '').trim();
          if (!dni) return;
          const prev = reservaParticipantMap.get(dni);
          // Priorizar el registro cuya carrera coincida o el más reciente
          if (!prev || parseSemRank(p.SEMESTRE || p.ANIO) >= parseSemRank(prev.SEMESTRE || prev.ANIO)) {
            reservaParticipantMap.set(dni, p);
          }
        });
      }

      activeReservas.forEach((r) => {
        const dni = String(r.student_code || '').trim();
        if (!dni || unifiedMap.has(dni)) return;
        const regRecord = regByDni.get(dni) || null;
        const pOrig = reservaParticipantMap.get(dni);
        const carreraFinal = (r.carrera || pOrig?.CARRERA || '').toUpperCase();
        const modFinal = (r.admission_modality || pOrig?.MODALIDAD || 'RESERVA DE VACANTE').trim().toUpperCase();
        unifiedMap.set(dni, {
          dni,
          nombres: (regRecord?.nombres_apellidos || r.student_name || pOrig?.NOMBRE || '').toUpperCase(),
          carrera: carreraFinal,
          codigo_carrera: pOrig?.codigo_carrera || null,
          area: regRecord?.datos_actualizados?.area || resolveCareerArea(carreraFinal, pOrig?.codigo_carrera),
          filial: pOrig?.FILIAL || 'CUSCO',
          modalidad: modFinal,
          semestre: selectedProcess,
          fechaIngreso: pOrig?.FECHAINGRESO || null,
          omerito: pOrig?.OMERITO || '-',
          nota: pOrig?.NOTA || '-',
          esReserva: true,
          semestreIngresoOriginal: pOrig?.SEMESTRE || pOrig?.ANIO || null,
          regRecord,
        });
      });

      setProcessEntrants(Array.from(unifiedMap.values()));
    } catch (err: any) {
      notify(`Error cargando avance del proceso: ${err?.message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [selectedProcess, resolveCareerArea, notify]);

  useEffect(() => {
    fetchProcessAdvance();
  }, [fetchProcessAdvance]);

  // 3. Cálculos de KPIs, Avance por Modalidad, Avance por Escuela y Avance por Operador
  const stats = useMemo(() => {
    const total = processEntrants.length;
    const regularizados = processEntrants.filter((e) => Boolean(e.regRecord)).length;
    const faltantes = Math.max(0, total - regularizados);
    const pct = total > 0 ? Math.round((regularizados / total) * 100) : 0;

    // Por modalidad (identificando si corresponde a Reserva de Vacante)
    const modMap = new Map<
      string,
      { modalidad: string; total: number; regularizados: number; reservasCount: number }
    >();
    processEntrants.forEach((e) => {
      const key = e.modalidad || 'SIN MODALIDAD';
      const cur = modMap.get(key) || { modalidad: key, total: 0, regularizados: 0, reservasCount: 0 };
      cur.total += 1;
      if (e.regRecord) cur.regularizados += 1;
      if (e.esReserva) cur.reservasCount += 1;
      modMap.set(key, cur);
    });
    const byModalidad = Array.from(modMap.values()).sort((a, b) => b.total - a.total);

    // Por escuela (respetando filtro de modalidad/área + conteo de supervisión física)
    const escMap = new Map<
      string,
      {
        carrera: string;
        area: string;
        modalidad?: string;
        total: number;
        regularizados: number;
        conformes: number;
        observados: number;
      }
    >();
    processEntrants
      .filter((e) => {
        if (filterModalidad !== 'Todas' && e.modalidad !== filterModalidad) return false;
        if (filterArea !== 'Todas' && (e.area || '') !== filterArea) return false;
        return true;
      })
      .forEach((e) => {
        const key = e.carrera || 'SIN CARRERA';
        const cur = escMap.get(key) || {
          carrera: key,
          area: e.area || '—',
          total: 0,
          regularizados: 0,
          conformes: 0,
          observados: 0,
        };
        cur.total += 1;
        if (e.regRecord) {
          cur.regularizados += 1;
          const sup = e.regRecord.supervision_estado || 'PENDIENTE';
          if (sup === 'CONFORME' || sup === 'SUBSANADO') cur.conformes += 1;
          else if (sup === 'OBSERVADO') cur.observados += 1;
        }
        escMap.set(key, cur);
      });
    const byEscuela = Array.from(escMap.values())
      .filter((x) => !schoolSearch.trim() || x.carrera.toLowerCase().includes(schoolSearch.trim().toLowerCase()))
      .sort((a, b) => a.carrera.localeCompare(b.carrera, 'es'));

    // Agrupar escuelas por Área (A, B, C, D, y otras)
    const areaOrder = ['A', 'B', 'C', 'D'];
    const areaGroupMap = new Map<
      string,
      {
        area: string;
        total: number;
        regularizados: number;
        observados: number;
        escuelas: Array<{
          carrera: string;
          area: string;
          total: number;
          regularizados: number;
          conformes: number;
          observados: number;
        }>;
      }
    >();
    byEscuela.forEach((esc) => {
      const aKey = areaOrder.includes(esc.area) ? esc.area : 'OTRAS';
      const grp = areaGroupMap.get(aKey) || {
        area: aKey,
        total: 0,
        regularizados: 0,
        observados: 0,
        escuelas: [],
      };
      grp.total += esc.total;
      grp.regularizados += esc.regularizados;
      grp.observados += esc.observados;
      grp.escuelas.push(esc);
      areaGroupMap.set(aKey, grp);
    });
    const byAreaGroups = Array.from(areaGroupMap.values()).sort((a, b) => {
      const ia = areaOrder.indexOf(a.area);
      const ib = areaOrder.indexOf(b.area);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });

    // Por operador (de los regularizados de este proceso)
    const opMap = new Map<string, { operador: string; count: number; mesas: Set<string> }>();
    processEntrants.forEach((e) => {
      if (!e.regRecord) return;
      const opName = e.regRecord.operador_nombre || 'Sin operador';
      const cur = opMap.get(opName) || { operador: opName, count: 0, mesas: new Set<string>() };
      cur.count += 1;
      if (e.regRecord.station_id) cur.mesas.add(e.regRecord.station_id);
      opMap.set(opName, cur);
    });
    const byOperador = Array.from(opMap.values()).sort((a, b) => b.count - a.count);

    return { total, regularizados, faltantes, pct, byModalidad, byEscuela, byAreaGroups, byOperador };
  }, [processEntrants, filterModalidad, filterArea, schoolSearch]);

  // 4. Generador de Planilla Oficial Art. 74 (incluyendo NO REGULARIZÓ)
  const handleDownloadOfficialPlanilla = async (
    targetModalidad?: string,
    targetCarrera?: string,
    targetArea?: string
  ) => {
    const subset = processEntrants.filter((e) => {
      if (targetModalidad && targetModalidad !== 'Todas' && e.modalidad !== targetModalidad) return false;
      if (targetCarrera && e.carrera !== targetCarrera) return false;
      if (targetArea && targetArea !== 'Todas') {
        const eArea = ['A', 'B', 'C', 'D'].includes(e.area || '') ? e.area : 'OTRAS';
        if (eArea !== targetArea) return false;
      } else if (!targetCarrera && filterArea !== 'Todas' && (e.area || '') !== filterArea) {
        return false;
      }
      return true;
    });

    if (subset.length === 0) {
      notify('No hay ingresantes en la selección para generar la planilla.', 'warning');
      return;
    }

    // Agrupar en secciones oficiales (Modalidad + Escuela Profesional)
    const sectionMap = new Map<string, OfficialPlanillaSection>();
    subset.forEach((e) => {
      const secKey = `${e.modalidad}|||${e.carrera}`;
      if (!sectionMap.has(secKey)) {
        sectionMap.set(secKey, {
          proceso: selectedProcess,
          modalidad: e.modalidad,
          escuela: e.carrera,
          area: e.area,
          filial: e.filial,
          fechaIngreso: e.fechaIngreso || null,
          rows: [],
        });
      }
      const sec = sectionMap.get(secKey)!;
      if (!sec.fechaIngreso && e.fechaIngreso) sec.fechaIngreso = e.fechaIngreso;

      const row: OfficialPlanillaRow = {
        dni: e.dni,
        nombres: e.nombres,
        omerito: e.omerito,
        nota: e.nota,
        regularizado: Boolean(e.regRecord),
        firmaUrl: e.regRecord?.firma_url || null,
        huellaUrl: e.regRecord?.huella_url || null,
        esReserva: e.esReserva,
        semestreIngresoOriginal: e.semestreIngresoOriginal,
        anulaPrevios: Boolean(e.regRecord?.anula_ingresos_previos),
        numeroIngreso: e.regRecord?.numero_ingreso || 1,
      };
      sec.rows.push(row);
    });

    // Ordenar secciones por Modalidad y Escuela, y dentro de cada sección por Orden de Mérito
    const sections = Array.from(sectionMap.values())
      .map((sec) => ({
        ...sec,
        rows: [...sec.rows].sort(
          (a, b) => parseMeritNum(a.omerito) - parseMeritNum(b.omerito) || a.nombres.localeCompare(b.nombres, 'es')
        ),
      }))
      .sort(
        (a, b) => a.modalidad.localeCompare(b.modalidad, 'es') || a.escuela.localeCompare(b.escuela, 'es')
      );

    setExportingPdf(true);
    setPdfProgressText('Preparando planilla...');
    try {
      const suffix = targetCarrera
        ? `${selectedProcess}_${targetCarrera}`
        : targetArea && targetArea !== 'Todas'
          ? `${selectedProcess}_AREA_${targetArea}`
          : targetModalidad && targetModalidad !== 'Todas'
            ? `${selectedProcess}_${targetModalidad}`
            : `${selectedProcess}_COMPLETA`;

      await exportOfficialRegularizacionPlanillaPdf(sections, {
        operadorNombre: user.name,
        filenameSuffix: suffix,
        onProgress: (loaded, total) => setPdfProgressText(`Imágenes ${loaded}/${total}...`),
      });
      notify(
        `Planilla Oficial Art. 74 descargada (${sections.length} sección(es), ${subset.length} ingresantes).`,
        'success'
      );
    } catch (err: any) {
      notify(`Error generando Planilla PDF: ${err?.message}`, 'error');
    } finally {
      setExportingPdf(false);
      setPdfProgressText('');
    }
  };

  // Registros filtrados para la vista de Auditoría por Operador
  const operatorOptions = useMemo(() => {
    const s = new Set<string>();
    allRegularizaciones.forEach((r) => {
      if (r.operador_nombre) s.add(r.operador_nombre);
    });
    return Array.from(s).sort((a, b) => a.localeCompare(b, 'es'));
  }, [allRegularizaciones]);

  const filteredDetailRecords = useMemo(() => {
    return allRegularizaciones.filter((r) => {
      if (detailOperator !== 'Todos' && r.operador_nombre !== detailOperator) return false;
      if (detailDate && (r.created_at || '').slice(0, 10) !== detailDate) return false;
      if (detailSearch.trim()) {
        const q = detailSearch.trim().toLowerCase();
        return (
          (r.dni || '').toLowerCase().includes(q) ||
          (r.nombres_apellidos || '').toLowerCase().includes(q) ||
          (r.carrera || '').toLowerCase().includes(q) ||
          (r.operador_nombre || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [allRegularizaciones, detailOperator, detailDate, detailSearch]);

  return (
    <div className="space-y-5">
      {/* Barra superior del Tablero Admin */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 bg-slate-100 px-3 py-1.5 rounded-xl border border-slate-200">
            <span className="text-[10px] font-black uppercase text-slate-500">Proceso:</span>
            <select
              value={selectedProcess}
              onChange={(e) => {
                setSelectedProcess(e.target.value);
                setFilterModalidad('Todas');
              }}
              className="bg-transparent text-xs font-black text-[#7B1523] uppercase outline-none cursor-pointer"
            >
              {availableProcesses.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>

          <div className="flex bg-slate-100 p-1 rounded-xl border border-slate-200">
            <button
              type="button"
              onClick={() => setSubView('avance')}
              className={`px-3 py-1 rounded-lg text-[11px] font-black uppercase transition-colors ${
                subView === 'avance' ? 'bg-[#7B1523] text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Avance y Planilla Art. 74
            </button>
            <button
              type="button"
              onClick={() => setSubView('detalle')}
              className={`px-3 py-1 rounded-lg text-[11px] font-black uppercase transition-colors ${
                subView === 'detalle' ? 'bg-[#7B1523] text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Auditoría por Operador ({allRegularizaciones.length})
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={fetchProcessAdvance}
            disabled={loading}
            className="h-9 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-black uppercase flex items-center gap-1"
          >
            <span className={`material-symbols-outlined text-[16px] ${loading ? 'animate-spin' : ''}`}>
              refresh
            </span>
            Actualizar
          </button>

          <button
            type="button"
            disabled={exportingPdf || processEntrants.length === 0}
            onClick={() => handleDownloadOfficialPlanilla(filterModalidad)}
            className="h-9 px-4 rounded-xl bg-[#7B1523] hover:bg-red-900 text-white text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-sm disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-[17px]">picture_as_pdf</span>
            {exportingPdf
              ? pdfProgressText || 'Generando Planilla...'
              : filterModalidad !== 'Todas'
                ? 'Planilla Art. 74 (Modalidad)'
                : `Descargar Planilla Oficial ${selectedProcess}`}
          </button>
        </div>
      </div>

      {/* VISTA 1: TABLERO DE AVANCE POR MODALIDAD Y ESCUELA + PLANILLA ART. 74 */}
      {subView === 'avance' && (
        <>
          {/* KPIs Globales */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                Total Ingresantes ({selectedProcess})
              </p>
              <p className="text-3xl font-black text-slate-900 mt-1">{stats.total}</p>
              <p className="text-[11px] font-bold text-slate-500 mt-0.5">
                Incluye reservas con inicio {selectedProcess}
              </p>
            </div>

            <div className="bg-emerald-50 rounded-2xl border border-emerald-200 p-4 shadow-sm">
              <p className="text-[10px] font-black uppercase tracking-widest text-emerald-700">
                Ya Regularizaron
              </p>
              <div className="flex items-baseline justify-between mt-1">
                <p className="text-3xl font-black text-emerald-900">{stats.regularizados}</p>
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-600 text-white text-xs font-black">
                  {stats.pct}%
                </span>
              </div>
              <div className="mt-2 h-2 w-full rounded-full bg-emerald-200 overflow-hidden">
                <div className="h-full bg-emerald-600 transition-all" style={{ width: `${stats.pct}%` }} />
              </div>
            </div>

            <div className="bg-rose-50 rounded-2xl border border-rose-200 p-4 shadow-sm">
              <p className="text-[10px] font-black uppercase tracking-widest text-rose-700">
                Faltan / No Regularizaron (Art. 74)
              </p>
              <p className="text-3xl font-black text-rose-900 mt-1">{stats.faltantes}</p>
              <p className="text-[11px] font-bold text-rose-700 mt-0.5">
                Saldrán como "NO REGULARIZÓ" en Planilla
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                Avance por Operador
              </p>
              {stats.byOperador.length === 0 ? (
                <p className="text-xs font-bold text-slate-400 mt-2">Sin atenciones aún</p>
              ) : (
                <div className="mt-1.5 space-y-1 max-h-20 overflow-y-auto">
                  {stats.byOperador.map((op) => (
                    <div key={op.operador} className="flex items-center justify-between text-xs font-bold">
                      <span className="text-slate-700 truncate pr-2">{op.operador}</span>
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-900 font-black shrink-0">
                        {op.count}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Avance por Modalidad + Avance por Escuela */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Modalidades */}
            <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
              <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between bg-slate-50">
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-700">
                  Avance por Modalidad ({stats.byModalidad.length})
                </h3>
                {filterModalidad !== 'Todas' && (
                  <button
                    type="button"
                    onClick={() => setFilterModalidad('Todas')}
                    className="text-[10px] font-black text-[#7B1523] uppercase hover:underline"
                  >
                    Ver Todas
                  </button>
                )}
              </div>

              <div className="divide-y divide-slate-100 max-h-[520px] overflow-y-auto">
                {loading ? (
                  <p className="p-6 text-center text-xs font-bold text-slate-400">Calculando avance...</p>
                ) : stats.byModalidad.length === 0 ? (
                  <p className="p-6 text-center text-xs font-bold text-slate-400">
                    Sin ingresantes registrados en {selectedProcess}.
                  </p>
                ) : (
                  stats.byModalidad.map((m) => {
                    const pct = m.total > 0 ? Math.round((m.regularizados / m.total) * 100) : 0;
                    const isActive = filterModalidad === m.modalidad;
                    return (
                      <div
                        key={m.modalidad}
                        onClick={() => setFilterModalidad(isActive ? 'Todas' : m.modalidad)}
                        className={`p-3.5 cursor-pointer transition-colors ${
                          isActive ? 'bg-rose-50 border-l-4 border-l-[#7B1523]' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-black text-slate-900 uppercase leading-snug">
                              {m.modalidad}
                            </p>
                            {m.reservasCount > 0 && (
                              <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 border border-sky-200 text-[9px] font-black uppercase">
                                Reserva de Vacante ({m.reservasCount})
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            disabled={exportingPdf}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDownloadOfficialPlanilla(m.modalidad);
                            }}
                            className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-[#7B1523] text-white text-[9px] font-black uppercase shrink-0 flex items-center gap-1"
                            title="Descargar Planilla Oficial Art. 74 de toda esta modalidad"
                          >
                            <span className="material-symbols-outlined text-[13px]">picture_as_pdf</span>
                            PDF
                          </button>
                        </div>
                        <div className="mt-1.5 flex items-center justify-between text-[11px] font-bold">
                          <span className="text-emerald-700">
                            {m.regularizados} / {m.total} regularizados
                          </span>
                          <span className="text-rose-600">
                            Faltan {m.total - m.regularizados} ({pct}%)
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-200 overflow-hidden">
                          <div className="h-full bg-[#7B1523]" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Escuelas Profesionales — Divididas por Áreas (A, B, C, D) */}
            <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
              <div className="px-4 py-3 border-b border-slate-100 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-black uppercase tracking-wider text-slate-700">
                    Avance por Escuelas dividido por Áreas ({stats.byEscuela.length})
                  </h3>
                  <p className="text-[10px] font-bold text-slate-500">
                    Agrupado por Área A, B, C y D • Descarga directa de Planilla Art. 74 por Área o Escuela
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <select
                    value={filterArea}
                    onChange={(e) => setFilterArea(e.target.value)}
                    className="h-8 px-2 rounded-lg border border-slate-300 bg-white text-[11px] font-black uppercase"
                  >
                    <option value="Todas">Todas Áreas</option>
                    <option value="A">Área A</option>
                    <option value="B">Área B</option>
                    <option value="C">Área C</option>
                    <option value="D">Área D</option>
                  </select>
                  <input
                    type="text"
                    value={schoolSearch}
                    onChange={(e) => setSchoolSearch(e.target.value)}
                    placeholder="Filtrar escuela..."
                    className="h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-bold w-40 outline-none focus:border-[#7B1523]"
                  />
                </div>
              </div>

              <div className="overflow-y-auto max-h-[560px] p-3 space-y-4">
                {loading ? (
                  <p className="p-6 text-center text-xs font-bold text-slate-400">Cargando escuelas por áreas...</p>
                ) : stats.byAreaGroups.length === 0 ? (
                  <p className="p-6 text-center text-xs font-bold text-slate-400">
                    Sin escuelas para los filtros seleccionados.
                  </p>
                ) : (
                  stats.byAreaGroups.map((grp) => {
                    const areaPct = grp.total > 0 ? Math.round((grp.regularizados / grp.total) * 100) : 0;
                    const areaFaltan = grp.total - grp.regularizados;
                    const areaTheme: Record<string, string> = {
                      A: 'bg-sky-900 text-white border-sky-800',
                      B: 'bg-emerald-900 text-white border-emerald-800',
                      C: 'bg-amber-900 text-white border-amber-800',
                      D: 'bg-violet-900 text-white border-violet-800',
                      OTRAS: 'bg-slate-800 text-white border-slate-700',
                    };
                    const areaTitles: Record<string, string> = {
                      A: 'ÁREA A — Ingenierías y Ciencias Exactas',
                      B: 'ÁREA B — Ciencias de la Salud y Biología',
                      C: 'ÁREA C — Ciencias Empresariales y Económicas',
                      D: 'ÁREA D — Ciencias Sociales y Humanidades',
                      OTRAS: 'SIN ÁREA ASIGNADA',
                    };

                    return (
                      <div
                        key={grp.area}
                        className="rounded-xl border border-slate-200 overflow-hidden shadow-xs"
                      >
                        {/* Cabecera de Área */}
                        <div
                          className={`px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 ${
                            areaTheme[grp.area] || areaTheme.OTRAS
                          }`}
                        >
                          <div>
                            <div className="text-xs font-black uppercase tracking-wide">
                              {areaTitles[grp.area] || `ÁREA ${grp.area}`}
                            </div>
                            <div className="text-[10px] font-bold opacity-90">
                              {grp.escuelas.length} escuela(s) • {grp.regularizados}/{grp.total} regularizados ({areaPct}%) • Faltan {areaFaltan}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={exportingPdf}
                            onClick={() => handleDownloadOfficialPlanilla(filterModalidad, undefined, grp.area)}
                            className="px-2.5 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-white text-[10px] font-black uppercase inline-flex items-center gap-1 border border-white/20"
                            title={`Descargar Planilla Oficial Art. 74 de toda el Área ${grp.area}`}
                          >
                            <span className="material-symbols-outlined text-[14px]">picture_as_pdf</span>
                            PDF Área {grp.area}
                          </button>
                        </div>

                        {/* Tabla de escuelas de esta Área */}
                        <table className="w-full text-left border-collapse">
                          <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-black uppercase text-slate-500">
                            <tr>
                              <th className="py-2 px-3">Escuela Profesional</th>
                              <th className="py-2 px-2 text-center">Avance</th>
                              <th className="py-2 px-2 text-center">Faltan</th>
                              <th className="py-2 px-3 text-right">Planilla</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 text-xs bg-white">
                            {grp.escuelas.map((esc) => {
                              const pct = esc.total > 0 ? Math.round((esc.regularizados / esc.total) * 100) : 0;
                              const faltan = esc.total - esc.regularizados;
                              return (
                                <tr key={esc.carrera} className="hover:bg-slate-50">
                                  <td className="py-2 px-3">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <p className="font-black text-slate-900 uppercase">{esc.carrera}</p>
                                      {esc.observados > 0 && (
                                        <span
                                          className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-200 text-[9px] font-black uppercase"
                                          title="Expedientes físicos observados pendientes de subsanación"
                                        >
                                          ⚠ {esc.observados} Obs.
                                        </span>
                                      )}
                                      {esc.conformes > 0 && (
                                        <span
                                          className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[9px] font-black uppercase"
                                          title="Expedientes físicos verificados conformes"
                                        >
                                          ✓ {esc.conformes} Fís.
                                        </span>
                                      )}
                                    </div>
                                    <div className="mt-1 h-1.5 w-32 rounded-full bg-slate-200 overflow-hidden">
                                      <div className="h-full bg-emerald-600" style={{ width: `${pct}%` }} />
                                    </div>
                                  </td>
                                  <td className="py-2 px-2 text-center font-black text-emerald-700">
                                    {esc.regularizados}/{esc.total} ({pct}%)
                                  </td>
                                  <td className="py-2 px-2 text-center font-black text-rose-600">
                                    {faltan}
                                  </td>
                                  <td className="py-2 px-3 text-right">
                                    <button
                                      type="button"
                                      disabled={exportingPdf}
                                      onClick={() => handleDownloadOfficialPlanilla(filterModalidad, esc.carrera)}
                                      className="px-2.5 py-1 rounded-lg bg-[#7B1523] hover:bg-red-900 text-white text-[10px] font-black uppercase inline-flex items-center gap-1"
                                      title="Descargar Planilla Oficial Art. 74 de esta escuela"
                                    >
                                      <span className="material-symbols-outlined text-[14px]">picture_as_pdf</span>
                                      PDF
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {/* VISTA 2: AUDITORÍA DETALLADA CON OPERADOR Y REPORTE OPERATIVO */}
      {subView === 'detalle' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={detailSearch}
                onChange={(e) => setDetailSearch(e.target.value)}
                placeholder="Buscar DNI, ingresante, carrera o operador..."
                className="h-9 px-3 rounded-xl border border-slate-300 text-xs font-bold w-64 outline-none focus:border-[#7B1523]"
              />
              <select
                value={detailOperator}
                onChange={(e) => setDetailOperator(e.target.value)}
                className="h-9 px-3 rounded-xl border border-slate-300 text-xs font-bold bg-white"
              >
                <option value="Todos">Todos los Operadores</option>
                {operatorOptions.map((op) => (
                  <option key={op} value={op}>
                    {op}
                  </option>
                ))}
              </select>
              <input
                type="date"
                value={detailDate}
                onChange={(e) => setDetailDate(e.target.value)}
                className="h-9 px-3 rounded-xl border border-slate-300 text-xs font-bold"
              />
              {detailDate && (
                <button
                  type="button"
                  onClick={() => setDetailDate('')}
                  className="text-xs font-bold text-rose-600 hover:underline"
                >
                  Limpiar fecha
                </button>
              )}
            </div>

            <button
              type="button"
              disabled={filteredDetailRecords.length === 0}
              onClick={() =>
                exportRegularizacionPlanillaPdf(filteredDetailRecords, {
                  operadorNombre: user.name,
                })
              }
              className="h-9 px-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-black uppercase flex items-center gap-1.5 disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-[16px]">print</span>
              Reporte Operativo ({filteredDetailRecords.length})
            </button>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-black uppercase text-slate-500">
                  <tr>
                    <th className="py-3 px-3 text-center">N°</th>
                    <th className="py-3 px-3">DNI</th>
                    <th className="py-3 px-3">Ingresante</th>
                    <th className="py-3 px-3">Carrera / Modalidad</th>
                    <th className="py-3 px-3">Operador / Mesa</th>
                    <th className="py-3 px-3 text-center">Firma</th>
                    <th className="py-3 px-3 text-center">Huella</th>
                    <th className="py-3 px-3 text-right">Tickets</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredDetailRecords.slice(0, detailVisibleCount).map((rec, idx) => (
                    <tr key={rec.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-3 text-center font-black text-slate-400">{idx + 1}</td>
                      <td className="py-2.5 px-3 font-mono font-black text-slate-800">{rec.dni}</td>
                      <td className="py-2.5 px-3 font-black text-slate-900 uppercase">
                        {rec.nombres_apellidos}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-bold text-slate-800 uppercase">{rec.carrera}</div>
                        <div className="text-[10px] font-bold text-slate-500">
                          {rec.modalidad} ({rec.datos_actualizados?.proceso_display || rec.semestre})
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-black text-slate-800">{rec.operador_nombre || '—'}</div>
                        <div className="text-[10px] font-bold text-slate-500">
                          {rec.station_id || '-'} •{' '}
                          {new Date(rec.created_at).toLocaleString('es-PE', {
                            day: '2-digit',
                            month: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </div>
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
                      <td className="py-2.5 px-3 text-right">
                        <div className="inline-flex gap-1">
                          <button
                            type="button"
                            onClick={() => onReprintTicket(rec, 'both')}
                            className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-black uppercase"
                          >
                            {rec.anula_ingresos_previos ? '3x 80mm' : '2x 80mm'}
                          </button>
                          <button
                            type="button"
                            onClick={() => onReprintTicket(rec, 'caratula')}
                            className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[10px] font-black uppercase"
                            title="Solo Resumen para Documentos (Barras)"
                          >
                            <span className="material-symbols-outlined text-[13px]">barcode</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {filteredDetailRecords.length > detailVisibleCount && (
              <div className="p-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs">
                <span className="font-bold text-slate-500">
                  Mostrando {detailVisibleCount} de {filteredDetailRecords.length} registros
                </span>
                <button
                  type="button"
                  onClick={() => setDetailVisibleCount((c) => c + 150)}
                  className="px-3.5 py-1.5 rounded-xl bg-slate-900 hover:bg-[#7B1523] text-white font-black uppercase text-[11px]"
                >
                  Mostrar 150 más
                </button>
              </div>
            )}
          </div>
        </div>
      )}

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
