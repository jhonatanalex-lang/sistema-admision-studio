import React, { useState, useEffect, useRef } from 'react';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { supabase } from '../lib/supabaseClient';
import {
  RegularizacionConfig,
  RegularizacionEstacion,
  RegularizacionHabilitado,
  RegularizacionRequisito,
  ToastMessage,
  User,
} from '../types';
import {
  CANONICAL_MODALITY_FAMILIES,
  DEFAULT_ACCESO_SORTEO,
  DEFAULT_REGULARIZACION_REQUISITOS,
} from '../lib/regularizationSync';
import { RegularizationSorteoAccessPanel } from './RegularizationSorteoAccessPanel';

interface RegularizationAdminToolsProps {
  user: User;
  config: RegularizacionConfig;
  onConfigSaved: (next: RegularizacionConfig) => void;
  estaciones: RegularizacionEstacion[];
  onRefreshEstaciones: () => void;
  notify: (msg: string, type?: ToastMessage['type']) => void;
  sqlMigrationText: string;
}

export const RegularizationAdminTools: React.FC<RegularizationAdminToolsProps> = ({
  user,
  config,
  onConfigSaved,
  estaciones,
  onRefreshEstaciones,
  notify,
  sqlMigrationText,
}) => {
  const [section, setSection] = useState<'requisitos' | 'pagos' | 'sorteo' | 'parametros'>('requisitos');

  // --- A. Requisitos por Modalidad (agrupado por familia canónica sin año) ---
  const [draftConfig, setDraftConfig] = useState<RegularizacionConfig>(config);
  const [availableModalities, setAvailableModalities] = useState<string[]>(CANONICAL_MODALITY_FAMILIES);
  const [availableProcesses, setAvailableProcesses] = useState<string[]>([]);
  const [customProcessInput, setCustomProcessInput] = useState('');
  const [selectedModalityKey, setSelectedModalityKey] = useState<string>('__GENERAL__');
  const [customModalityInput, setCustomModalityInput] = useState('');
  const [newReqName, setNewReqName] = useState('');
  const [newReqMandatory, setNewReqMandatory] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);

  // --- B. Padrón de Habilitados (Pagos) ---
  const [habilitados, setHabilitados] = useState<RegularizacionHabilitado[]>([]);
  const [loadingHabilitados, setLoadingHabilitados] = useState(false);
  const [habSearch, setHabSearch] = useState('');
  const [bulkDniText, setBulkDniText] = useState('');
  const [bulkProceso, setBulkProceso] = useState(config.parametros?.proceso_activo || '');
  const [singleDni, setSingleDni] = useState('');
  const [singleNombre, setSingleNombre] = useState('');
  const [singleRecibo, setSingleRecibo] = useState('');
  const [singleMonto, setSingleMonto] = useState('');
  const [singleProceso, setSingleProceso] = useState(config.parametros?.proceso_activo || '');
  const [importingPagos, setImportingPagos] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // --- C. Carga Masiva de Códigos de Matrícula a participantes.codigo_matricula ---
  const [matriculaProcess, setMatriculaProcess] = useState(
    (config.parametros?.procesos_activos || [])[0] || config.parametros?.proceso_activo || ''
  );
  const [importingMatriculas, setImportingMatriculas] = useState(false);
  const matriculaFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraftConfig(config);
  }, [config]);

  useEffect(() => {
    loadModalitiesAndProcesses();
    fetchHabilitados();
  }, []);

  const parseSemRank = (sem: string): number => {
    const m = String(sem || '').match(/(20\d{2}|19\d{2})/);
    const y = m ? parseInt(m[1], 10) : 0;
    const u = String(sem || '').toUpperCase();
    const h = u.includes('II') ? 2 : u.includes('I') ? 1 : 0;
    return y * 10 + h;
  };

  const loadModalitiesAndProcesses = async () => {
    // 1. Familias canónicas limpias (sin años) + cualquier llave personalizada ya guardada
    const modSet = new Set<string>(CANONICAL_MODALITY_FAMILIES);
    Object.keys(config.requisitos_por_modalidad || {}).forEach((k) => {
      if (k && k.trim()) modSet.add(k.trim().toUpperCase());
    });
    setAvailableModalities(Array.from(modSet));

    // 2. Semestres reales desde participantes + reserva_vacantes_detalles (del más reciente al más antiguo)
    try {
      const semSet = new Set<string>();
      const [partSemRes, resSemRes, cvModRes] = await Promise.all([
        supabase.from('participantes').select('SEMESTRE').not('SEMESTRE', 'is', null).order('created_at', { ascending: false }).limit(500),
        supabase.from('reserva_vacantes_detalles').select('starting_semester').not('starting_semester', 'is', null).limit(500),
        supabase.from('cv_modalidades').select('semestre').not('semestre', 'is', null).limit(500),
      ]);

      (partSemRes.data || []).forEach((r: any) => {
        const s = String(r?.SEMESTRE || '').trim().toUpperCase();
        if (s && s !== '-') semSet.add(s);
      });
      (resSemRes.data || []).forEach((r: any) => {
        const s = String(r?.starting_semester || '').trim().toUpperCase();
        if (s && s !== '-') semSet.add(s);
      });
      (cvModRes.data || []).forEach((r: any) => {
        const s = String(r?.semestre || '').trim().toUpperCase();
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
    } catch {
      // ignore
    }
  };

  const fetchHabilitados = async () => {
    setLoadingHabilitados(true);
    try {
      const allHab: RegularizacionHabilitado[] = [];
      let start = 0;
      const step = 1000;
      while (true) {
        const { data, error } = await supabase
          .from('regularizacion_habilitados')
          .select('id, created_at, dni, nombre, recibo_pago, monto, fecha_pago, proceso, modalidad, observacion, habilitado, cargado_por')
          .order('created_at', { ascending: false })
          .range(start, start + step - 1);
        if (error) break;
        const batch = (data || []) as RegularizacionHabilitado[];
        allHab.push(...batch);
        if (batch.length < step) break;
        start += step;
      }
      setHabilitados(allHab);
    } catch (err) {
      console.error('Error cargando habilitados:', err);
    } finally {
      setLoadingHabilitados(false);
    }
  };

  // --- Helpers Requisitos ---
  const currentReqList: RegularizacionRequisito[] =
    selectedModalityKey === '__GENERAL__'
      ? draftConfig.requisitos_generales || []
      : draftConfig.requisitos_por_modalidad?.[selectedModalityKey] || [];

  const updateCurrentReqList = (nextList: RegularizacionRequisito[]) => {
    if (selectedModalityKey === '__GENERAL__') {
      setDraftConfig((prev) => ({ ...prev, requisitos_generales: nextList }));
    } else {
      setDraftConfig((prev) => ({
        ...prev,
        requisitos_por_modalidad: {
          ...(prev.requisitos_por_modalidad || {}),
          [selectedModalityKey]: nextList,
        },
      }));
    }
  };

  const handleAddRequirement = () => {
    const clean = newReqName.trim();
    if (!clean) return;
    const item: RegularizacionRequisito = {
      id: `req_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      nombre: clean,
      obligatorio: newReqMandatory,
    };
    updateCurrentReqList([...currentReqList, item]);
    setNewReqName('');
  };

  const handleCopyGeneralToModality = () => {
    if (selectedModalityKey === '__GENERAL__') return;
    const base =
      draftConfig.requisitos_generales?.length > 0
        ? draftConfig.requisitos_generales
        : DEFAULT_REGULARIZACION_REQUISITOS;
    updateCurrentReqList(base.map((r) => ({ ...r })));
    notify('Requisitos base copiados a esta modalidad. Recuerde Guardar Configuración.', 'info');
  };

  const handleAddCustomModality = () => {
    const clean = customModalityInput.trim().toUpperCase();
    if (!clean) return;
    if (!availableModalities.includes(clean)) {
      setAvailableModalities((prev) => [...prev, clean].sort((a, b) => a.localeCompare(b, 'es')));
    }
    setSelectedModalityKey(clean);
    setCustomModalityInput('');
  };

  const handleSaveConfig = async (overrideAcceso?: any) => {
    setSavingConfig(true);
    try {
      const effectiveConfig: RegularizacionConfig = overrideAcceso
        ? {
            ...draftConfig,
            parametros: {
              ...draftConfig.parametros,
              acceso_sorteo: overrideAcceso,
            },
          }
        : draftConfig;

      const payload = {
        id: 'default',
        updated_at: new Date().toISOString(),
        updated_by: user.name,
        requisitos_generales: effectiveConfig.requisitos_generales,
        requisitos_por_modalidad: effectiveConfig.requisitos_por_modalidad,
        parametros: effectiveConfig.parametros,
      };
      const { error } = await supabase.from('regularizacion_config').upsert([payload], { onConflict: 'id' });
      if (error) throw error;
      setDraftConfig(effectiveConfig);
      onConfigSaved(effectiveConfig);
      if (!overrideAcceso) {
        notify('Configuración de Regularización guardada para todas las ventanillas.', 'success');
      }
    } catch (err: any) {
      notify(`Error al guardar configuración: ${err?.message || 'Verifique migración SQL'}`, 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  // --- Helpers Padrón de Pagos / Habilitados ---
  const insertHabilitadosBatch = async (rows: Array<Partial<RegularizacionHabilitado>>) => {
    const cleanMap = new Map<string, Partial<RegularizacionHabilitado>>();
    rows.forEach((r) => {
      const cleanDni = String(r.dni || '').replace(/\D/g, '').trim();
      if (cleanDni.length >= 7) {
        cleanMap.set(cleanDni, {
          dni: cleanDni,
          nombre: (r.nombre || '').toString().trim().toUpperCase() || null,
          recibo_pago: (r.recibo_pago || '').toString().trim() || null,
          monto: (r.monto || '').toString().trim() || null,
          fecha_pago: (r.fecha_pago || '').toString().trim() || null,
          proceso: (r.proceso || bulkProceso || draftConfig.parametros.proceso_activo || '').toString().trim() || null,
          modalidad: (r.modalidad || '').toString().trim().toUpperCase() || null,
          observacion: (r.observacion || '').toString().trim() || null,
          habilitado: true,
          cargado_por: user.name,
        });
      }
    });

    const uniqueRows = Array.from(cleanMap.values());
    if (uniqueRows.length === 0) {
      notify('No se detectaron DNIs válidos (mínimo 7-8 dígitos).', 'warning');
      return;
    }

    setImportingPagos(true);
    try {
      // Evitar duplicados exactos por DNI eliminando los que ya existían antes de reinsertar actualizados
      const dnis = uniqueRows.map((r) => r.dni as string);
      for (let i = 0; i < dnis.length; i += 200) {
        const chunkDnis = dnis.slice(i, i + 200);
        await supabase.from('regularizacion_habilitados').delete().in('dni', chunkDnis);
      }
      for (let i = 0; i < uniqueRows.length; i += 200) {
        const chunk = uniqueRows.slice(i, i + 200);
        const { error } = await supabase.from('regularizacion_habilitados').insert(chunk);
        if (error) throw error;
      }
      notify(`Se cargaron ${uniqueRows.length} ingresantes habilitados (con pago).`, 'success');
      await fetchHabilitados();
    } catch (err: any) {
      notify(`Error al cargar padrón: ${err?.message || 'Error desconocido'}`, 'error');
    } finally {
      setImportingPagos(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      let rawRows: Record<string, any>[] = [];
      if (file.name.toLowerCase().endsWith('.csv')) {
        rawRows = await new Promise<Record<string, any>[]>((resolve, reject) => {
          Papa.parse(file, {
            header: true,
            skipEmptyLines: true,
            complete: (res) => resolve((res.data || []) as Record<string, any>[]),
            error: reject,
          });
        });
      } else {
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        rawRows = XLSX.utils.sheet_to_json<Record<string, any>>(ws, { defval: '' });
      }

      const pickCol = (row: Record<string, any>, patterns: RegExp[]): string => {
        for (const [k, v] of Object.entries(row)) {
          if (patterns.some((rx) => rx.test(k))) {
            const s = String(v ?? '').trim();
            if (s) return s;
          }
        }
        return '';
      };

      const parsed = rawRows.map((row) => ({
        dni: pickCol(row, [/dni/i, /codpostulante/i, /documento/i, /num_doc/i]),
        nombre: pickCol(row, [/nombre/i, /apellidos/i, /estudiante/i, /ingresante/i]),
        recibo_pago: pickCol(row, [/recibo/i, /voucher/i, /boucher/i, /operacion/i, /comprobante/i]),
        monto: pickCol(row, [/monto/i, /importe/i, /pago/i]),
        fecha_pago: pickCol(row, [/fecha/i]),
        proceso: pickCol(row, [/proceso/i, /semestre/i]),
        modalidad: pickCol(row, [/modalidad/i]),
      }));

      await insertHabilitadosBatch(parsed);
    } catch (err: any) {
      notify(`Error leyendo archivo: ${err?.message || 'Formato inválido'}`, 'error');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleBulkPasteImport = async () => {
    const lines = bulkDniText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const rows = lines.map((line) => {
      const parts = line.split(/[\t,;]+/).map((p) => p.trim());
      return {
        dni: parts[0] || '',
        nombre: parts[1] || '',
        recibo_pago: parts[2] || '',
        proceso: bulkProceso,
      };
    });
    await insertHabilitadosBatch(rows);
    setBulkDniText('');
  };

  const handleAddSingleHabilitado = async () => {
    const cleanDni = singleDni.replace(/\D/g, '').trim();
    if (cleanDni.length < 7) {
      notify('Ingrese un DNI válido (8 dígitos).', 'warning');
      return;
    }
    await insertHabilitadosBatch([
      {
        dni: cleanDni,
        nombre: singleNombre,
        recibo_pago: singleRecibo,
        monto: singleMonto,
        proceso: singleProceso,
      },
    ]);
    setSingleDni('');
    setSingleNombre('');
    setSingleRecibo('');
    setSingleMonto('');
  };

  const handleToggleHabilitado = async (item: RegularizacionHabilitado) => {
    try {
      const { error } = await supabase
        .from('regularizacion_habilitados')
        .update({ habilitado: !item.habilitado })
        .eq('id', item.id);
      if (error) throw error;
      setHabilitados((prev) => prev.map((h) => (h.id === item.id ? { ...h, habilitado: !h.habilitado } : h)));
    } catch (err: any) {
      notify(err?.message || 'Error actualizando estado', 'error');
    }
  };

  const handleDeleteHabilitado = async (id: string) => {
    try {
      const { error } = await supabase.from('regularizacion_habilitados').delete().eq('id', id);
      if (error) throw error;
      setHabilitados((prev) => prev.filter((h) => h.id !== id));
    } catch (err: any) {
      notify(err?.message || 'Error eliminando registro', 'error');
    }
  };

  const handleForceReleaseStation = async (stationId: string) => {
    try {
      const { error } = await supabase
        .from('regularizacion_estaciones')
        .update({
          pc_instance_id: null,
          pc_heartbeat_at: null,
          operador_nombre: null,
          operador_dni: null,
          mobile_device_id: null,
          mobile_heartbeat_at: null,
          qr_bloqueado: false,
          updated_at: new Date().toISOString(),
        })
        .eq('station_id', stationId);
      if (error) throw error;
      notify(`Estación ${stationId} liberada correctamente.`, 'success');
      onRefreshEstaciones();
    } catch (err: any) {
      notify(`Error liberando estación: ${err?.message}`, 'error');
    }
  };

  const handleUploadMatriculasFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportingMatriculas(true);
    try {
      const ext = file.name.split('.').pop()?.toLowerCase();
      let rawRows: any[] = [];
      if (ext === 'csv' || ext === 'txt') {
        const text = await file.text();
        const parsed = Papa.parse(text, { header: true, skipEmptyLines: true });
        rawRows = (parsed.data || []) as any[];
      } else {
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        rawRows = XLSX.utils.sheet_to_json(ws, { defval: '' }) as any[];
      }

      const pairs: Array<{ dni: string; codigo: string }> = [];
      rawRows.forEach((row) => {
        const keys = Object.keys(row || {});
        const findVal = (regex: RegExp) => {
          const k = keys.find((key) => regex.test(key.toLowerCase()));
          return k ? String(row[k] ?? '').trim() : '';
        };
        const dni = findVal(/dni|doc|codpostulante|documento|identidad/).replace(/\D/g, '');
        const codigo = findVal(/matricula|cod_mat|codigo_mat|cod_alu|codigo_alu|codigo/);
        if (dni.length >= 6 && codigo) {
          pairs.push({ dni, codigo });
        }
      });

      if (pairs.length === 0) {
        notify('No se detectaron columnas DNI y CODIGO_MATRICULA válidas en el archivo.', 'warning');
        return;
      }

      const targetSem = matriculaProcess.trim().toUpperCase();
      let updated = 0;
      let notFound = 0;

      for (let i = 0; i < pairs.length; i += 15) {
        const chunk = pairs.slice(i, i + 15);
        await Promise.all(
          chunk.map(async ({ dni, codigo }) => {
            let q = supabase
              .from('participantes')
              .update({ codigo_matricula: codigo })
              .eq('CODPOSTULANTE', dni);
            if (targetSem) {
              q = q.eq('SEMESTRE', targetSem);
            }
            const { data, error } = await q.select('id');
            if (error) {
              if (error.code === '42703' || error.code === 'PGRST204') {
                throw new Error(
                  'Falta la columna codigo_matricula en participantes. Ejecute: ALTER TABLE public.participantes ADD COLUMN IF NOT EXISTS codigo_matricula text;'
                );
              }
              return;
            }
            if (data && data.length > 0) updated += data.length;
            else notFound += 1;
          })
        );
      }

      notify(
        `Códigos de matrícula cargados: ${updated} actualizado(s)${notFound > 0 ? `, ${notFound} DNI(s) no encontrados` : ''}.`,
        'success'
      );
    } catch (err: any) {
      notify(err?.message || 'Error cargando códigos de matrícula.', 'error');
    } finally {
      setImportingMatriculas(false);
      if (matriculaFileRef.current) matriculaFileRef.current.value = '';
    }
  };

  const filteredHab = habilitados.filter((h) => {
    const q = habSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      (h.dni || '').toLowerCase().includes(q) ||
      (h.nombre || '').toLowerCase().includes(q) ||
      (h.recibo_pago || '').toLowerCase().includes(q) ||
      (h.proceso || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-5">
      {/* Sub-navegación de Herramientas Admin */}
      <div className="bg-white rounded-2xl border border-slate-200 p-2 flex flex-wrap items-center justify-between gap-2 shadow-sm">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: 'requisitos', label: 'Requisitos por Modalidad', icon: 'checklist' },
              { id: 'pagos', label: `Padrón de Pagos (${habilitados.length})`, icon: 'payments' },
              { id: 'sorteo', label: 'Acceso Sorteados', icon: 'badge' },
              { id: 'parametros', label: 'Reglas, Mesas y SQL', icon: 'tune' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSection(t.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-1.5 transition-all ${
                section === t.id
                  ? 'bg-[#7B1523] text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <span className="material-symbols-outlined text-[16px]">{t.icon}</span>
              {t.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => handleSaveConfig()}
          disabled={savingConfig}
          className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-sm disabled:opacity-60"
        >
          <span className="material-symbols-outlined text-[16px]">
            {savingConfig ? 'progress_activity' : 'save'}
          </span>
          {savingConfig ? 'Guardando...' : 'Guardar Configuración'}
        </button>
      </div>

      {/* SECCIÓN A: REQUISITOS POR MODALIDAD */}
      {section === 'requisitos' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Columna izquierda: Selector de Modalidades */}
          <div className="lg:col-span-4 bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-col gap-3">
            <h3 className="text-xs font-black uppercase tracking-widest text-slate-500">
              1. Seleccione Tipo de Modalidad (Aplica a todos los años)
            </h3>

            <button
              type="button"
              onClick={() => setSelectedModalityKey('__GENERAL__')}
              className={`w-full text-left p-3 rounded-xl border-2 transition-all flex items-center justify-between ${
                selectedModalityKey === '__GENERAL__'
                  ? 'border-[#7B1523] bg-rose-50 text-[#7B1523]'
                  : 'border-slate-200 hover:bg-slate-50 text-slate-700'
              }`}
            >
              <div>
                <p className="text-xs font-black uppercase">Requisitos Generales (Base)</p>
                <p className="text-[10px] text-slate-500 font-bold">
                  Se aplica a modalidades sin lista específica
                </p>
              </div>
              <span className="px-2 py-0.5 rounded-full bg-white border text-[10px] font-black">
                {draftConfig.requisitos_generales?.length || 0}
              </span>
            </button>

            <div className="flex gap-1.5">
              <input
                type="text"
                value={customModalityInput}
                onChange={(e) => setCustomModalityInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleAddCustomModality()}
                placeholder="Agregar modalidad manual..."
                className="flex-1 h-9 px-3 rounded-lg border border-slate-300 text-xs font-bold uppercase outline-none focus:border-[#7B1523]"
              />
              <button
                type="button"
                onClick={handleAddCustomModality}
                className="px-3 h-9 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-black uppercase"
              >
                +
              </button>
            </div>

            <div className="space-y-1.5 max-h-[380px] overflow-y-auto pr-1">
              {availableModalities.map((mod) => {
                const count = draftConfig.requisitos_por_modalidad?.[mod]?.length || 0;
                const active = selectedModalityKey === mod;
                return (
                  <button
                    key={mod}
                    type="button"
                    onClick={() => setSelectedModalityKey(mod)}
                    className={`w-full text-left px-3 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-between gap-2 transition-colors ${
                      active
                        ? 'border-[#7B1523] bg-rose-50 text-[#7B1523]'
                        : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <span className="truncate uppercase">{mod}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-black shrink-0 ${
                        count > 0 ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-400'
                      }`}
                    >
                      {count > 0 ? `${count} req.` : 'Usa base'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Columna derecha: Editor de Requisitos */}
          <div className="lg:col-span-8 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                  Editando lista de documentos para:
                </span>
                <h4 className="text-base font-black text-slate-900 uppercase">
                  {selectedModalityKey === '__GENERAL__'
                    ? 'REQUISITOS GENERALES (BASE)'
                    : selectedModalityKey}
                </h4>
              </div>

              {selectedModalityKey !== '__GENERAL__' && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleCopyGeneralToModality}
                    className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-black uppercase"
                  >
                    Copiar desde Base
                  </button>
                  {currentReqList.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const nextMap = { ...(draftConfig.requisitos_por_modalidad || {}) };
                        delete nextMap[selectedModalityKey];
                        setDraftConfig((prev) => ({ ...prev, requisitos_por_modalidad: nextMap }));
                      }}
                      className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-black uppercase"
                    >
                      Volver a Base
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Agregar nuevo requisito */}
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={newReqName}
                onChange={(e) => setNewReqName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleAddRequirement()}
                placeholder="Ej: Constancia de Primer Puesto / Resolución de Discapacidad CONADIS..."
                className="flex-1 min-w-[220px] h-11 px-3.5 rounded-xl border border-slate-300 text-xs font-bold outline-none focus:border-[#7B1523]"
              />
              <label className="flex items-center gap-1.5 px-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newReqMandatory}
                  onChange={(e) => setNewReqMandatory(e.target.checked)}
                />
                Obligatorio
              </label>
              <button
                type="button"
                onClick={handleAddRequirement}
                className="h-11 px-4 rounded-xl bg-[#7B1523] hover:bg-red-900 text-white text-xs font-black uppercase flex items-center gap-1"
              >
                <span className="material-symbols-outlined text-[16px]">add</span>
                Agregar
              </button>
            </div>

            {/* Lista */}
            {currentReqList.length === 0 ? (
              <div className="p-8 rounded-2xl border-2 border-dashed border-slate-200 text-center text-slate-500 text-xs font-bold">
                Esta modalidad actualmente hereda los <b>Requisitos Generales (Base)</b>. Presione{' '}
                <b>"Copiar desde Base"</b> o agregue requisitos específicos arriba.
              </div>
            ) : (
              <div className="space-y-2">
                {currentReqList.map((req, idx) => (
                  <div
                    key={req.id}
                    className="p-3 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2.5 flex-1 min-w-0">
                      <span className="size-6 rounded-lg bg-slate-200 text-slate-700 text-[10px] font-black flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <input
                        type="text"
                        value={req.nombre}
                        onChange={(e) => {
                          const next = currentReqList.map((r) =>
                            r.id === req.id ? { ...r, nombre: e.target.value } : r
                          );
                          updateCurrentReqList(next);
                        }}
                        className="flex-1 bg-white px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-800 outline-none focus:border-[#7B1523]"
                      />
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          const next = currentReqList.map((r) =>
                            r.id === req.id ? { ...r, obligatorio: !r.obligatorio } : r
                          );
                          updateCurrentReqList(next);
                        }}
                        className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase border ${
                          req.obligatorio
                            ? 'bg-rose-100 text-rose-800 border-rose-200'
                            : 'bg-slate-100 text-slate-600 border-slate-200'
                        }`}
                      >
                        {req.obligatorio ? 'Obligatorio' : 'Opcional'}
                      </button>
                      <button
                        type="button"
                        onClick={() => updateCurrentReqList(currentReqList.filter((r) => r.id !== req.id))}
                        className="size-8 rounded-lg bg-white border border-slate-200 hover:bg-rose-50 hover:text-rose-600 text-slate-400 flex items-center justify-center"
                        title="Eliminar requisito"
                      >
                        <span className="material-symbols-outlined text-[16px]">delete</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* SECCIÓN B: PADRÓN DE HABILITADOS / PAGOS */}
      {section === 'pagos' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Carga CSV / Excel */}
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-col gap-3">
              <h4 className="text-xs font-black uppercase tracking-widest text-slate-700 flex items-center gap-1.5">
                <span className="material-symbols-outlined text-emerald-600 text-lg">upload_file</span>
                Cargar Excel / CSV de Pagos
              </h4>
              <p className="text-[11px] text-slate-500 font-medium">
                Detecta columnas: <b>DNI</b> (o CODPOSTULANTE), <b>NOMBRE</b>, <b>RECIBO/VOUCHER</b>, <b>MONTO</b>, <b>PROCESO</b>.
              </p>
              <input
                type="text"
                value={bulkProceso}
                onChange={(e) => setBulkProceso(e.target.value)}
                placeholder="Proceso por defecto (ej. 2026-I)"
                className="h-9 px-3 rounded-lg border border-slate-300 text-xs font-bold outline-none focus:border-[#7B1523]"
              />
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.xlsx,.xls"
                onChange={handleImportFile}
                className="hidden"
              />
              <button
                type="button"
                disabled={importingPagos}
                onClick={() => fileInputRef.current?.click()}
                className="mt-auto h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-[18px]">table_view</span>
                {importingPagos ? 'Importando...' : 'Seleccionar Excel / CSV'}
              </button>
            </div>

            {/* Pegado Rápido de DNIs */}
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-col gap-2.5">
              <h4 className="text-xs font-black uppercase tracking-widest text-slate-700 flex items-center gap-1.5">
                <span className="material-symbols-outlined text-indigo-600 text-lg">content_paste</span>
                Pegado Rápido de DNIs
              </h4>
              <textarea
                value={bulkDniText}
                onChange={(e) => setBulkDniText(e.target.value)}
                placeholder={'Pegue un DNI por línea (opcional: DNI, Nombre, Recibo)\n71234567\n72345678, PEREZ LOPEZ JUAN, 001-452'}
                className="flex-1 min-h-[90px] p-2.5 rounded-xl border border-slate-300 text-xs font-mono outline-none focus:border-[#7B1523] resize-none"
              />
              <button
                type="button"
                disabled={importingPagos || !bulkDniText.trim()}
                onClick={handleBulkPasteImport}
                className="h-10 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black uppercase disabled:opacity-50"
              >
                Importar Lista Pegada
              </button>
            </div>

            {/* Alta Individual (1 DNI) */}
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-col gap-2">
              <h4 className="text-xs font-black uppercase tracking-widest text-slate-700 flex items-center gap-1.5">
                <span className="material-symbols-outlined text-[#7B1523] text-lg">person_add</span>
                Habilitar 1 Ingresante (Manual)
              </h4>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={singleDni}
                  onChange={(e) => setSingleDni(e.target.value)}
                  placeholder="DNI *"
                  className="h-9 px-2.5 rounded-lg border border-slate-300 text-xs font-bold outline-none focus:border-[#7B1523]"
                />
                <input
                  type="text"
                  value={singleRecibo}
                  onChange={(e) => setSingleRecibo(e.target.value)}
                  placeholder="N° Recibo / Voucher"
                  className="h-9 px-2.5 rounded-lg border border-slate-300 text-xs font-bold outline-none focus:border-[#7B1523]"
                />
              </div>
              <input
                type="text"
                value={singleNombre}
                onChange={(e) => setSingleNombre(e.target.value)}
                placeholder="Apellidos y Nombres (opcional)"
                className="h-9 px-2.5 rounded-lg border border-slate-300 text-xs font-bold outline-none focus:border-[#7B1523]"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={singleMonto}
                  onChange={(e) => setSingleMonto(e.target.value)}
                  placeholder="Monto (ej. S/ 50)"
                  className="h-9 px-2.5 rounded-lg border border-slate-300 text-xs font-bold outline-none focus:border-[#7B1523]"
                />
                <input
                  type="text"
                  value={singleProceso}
                  onChange={(e) => setSingleProceso(e.target.value)}
                  placeholder="Proceso"
                  className="h-9 px-2.5 rounded-lg border border-slate-300 text-xs font-bold outline-none focus:border-[#7B1523]"
                />
              </div>
              <button
                type="button"
                disabled={importingPagos || !singleDni.trim()}
                onClick={handleAddSingleHabilitado}
                className="mt-auto h-10 rounded-xl bg-[#7B1523] hover:bg-red-900 text-white text-xs font-black uppercase disabled:opacity-50"
              >
                Agregar al Padrón
              </button>
            </div>
          </div>

          {/* Tabla de Habilitados */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-black uppercase tracking-widest text-slate-700">
                Padrón Cargado ({filteredHab.length} registros)
              </h4>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={habSearch}
                  onChange={(e) => setHabSearch(e.target.value)}
                  placeholder="Buscar por DNI, nombre o recibo..."
                  className="h-9 px-3 rounded-lg border border-slate-300 text-xs font-bold w-64 outline-none focus:border-[#7B1523]"
                />
                <button
                  type="button"
                  onClick={fetchHabilitados}
                  className="h-9 px-3 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700"
                >
                  Actualizar
                </button>
              </div>
            </div>

            <div className="overflow-x-auto max-h-[380px]">
              <table className="w-full text-left border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 sticky top-0">
                  <tr className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                    <th className="py-2.5 px-4">DNI</th>
                    <th className="py-2.5 px-4">Nombre</th>
                    <th className="py-2.5 px-4">Recibo / Monto</th>
                    <th className="py-2.5 px-4">Proceso</th>
                    <th className="py-2.5 px-4">Estado</th>
                    <th className="py-2.5 px-4 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {loadingHabilitados ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400 font-bold">
                        Cargando padrón...
                      </td>
                    </tr>
                  ) : filteredHab.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400 font-bold">
                        No hay registros en el padrón de pagos.
                      </td>
                    </tr>
                  ) : (
                    filteredHab.slice(0, 200).map((item) => (
                      <tr key={item.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono font-black text-slate-800">{item.dni}</td>
                        <td className="py-2.5 px-4 font-bold text-slate-700">{item.nombre || '—'}</td>
                        <td className="py-2.5 px-4 text-slate-600">
                          {item.recibo_pago || '—'} {item.monto ? `(${item.monto})` : ''}
                        </td>
                        <td className="py-2.5 px-4 text-slate-500 font-bold">{item.proceso || '—'}</td>
                        <td className="py-2.5 px-4">
                          <button
                            type="button"
                            onClick={() => handleToggleHabilitado(item)}
                            className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                              item.habilitado
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-rose-100 text-rose-700'
                            }`}
                          >
                            {item.habilitado ? 'Habilitado' : 'Bloqueado'}
                          </button>
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteHabilitado(item.id)}
                            className="p-1 text-slate-400 hover:text-rose-600"
                            title="Eliminar"
                          >
                            <span className="material-symbols-outlined text-[16px]">delete</span>
                          </button>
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

      {/* SECCIÓN C: PARÁMETROS, MONITOR DE ESTACIONES Y SQL */}
      {section === 'parametros' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
            <h4 className="text-xs font-black uppercase tracking-widest text-slate-700">
              Reglas Operativas de Ventanilla
            </h4>

            <label className="flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={draftConfig.parametros.exigir_padron_pagos}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    parametros: { ...prev.parametros, exigir_padron_pagos: e.target.checked },
                  }))
                }
              />
              <div>
                <p className="text-xs font-black text-slate-800 uppercase">
                  Exigir obligatoriamente que el DNI figure en el Padrón de Pagos
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Si está activo, los operadores no podrán iniciar la regularización de DNIs que no figuren como habilitados. (El Administrador siempre puede habilitar al instante).
                </p>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={draftConfig.parametros.exigir_todos_requisitos}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    parametros: { ...prev.parametros, exigir_todos_requisitos: e.target.checked },
                  }))
                }
              />
              <div>
                <p className="text-xs font-black text-slate-800 uppercase">
                  Exigir marcar todos los requisitos obligatorios antes de iniciar
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Bloquea el botón "Iniciar Regularización" hasta verificar todos los documentos obligatorios de la modalidad.
                </p>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={draftConfig.parametros.habilitar_supervision_operadores !== false}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    parametros: { ...prev.parametros, habilitar_supervision_operadores: e.target.checked },
                  }))
                }
              />
              <div>
                <p className="text-xs font-black text-slate-800 uppercase">
                  Habilitar pestaña Supervisión Física para operadores (Turno de escaneo)
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Activado por defecto para que el último turno rotativo pueda pistolear y verificar los fólderes físicos de todas las mesas y gestionar la cola de observados.
                </p>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={
                  Boolean(draftConfig.parametros.exigir_proceso_activo) ||
                  (draftConfig.parametros.procesos_activos || []).length > 0
                }
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    parametros: {
                      ...prev.parametros,
                      exigir_proceso_activo: e.target.checked,
                      procesos_activos: e.target.checked ? prev.parametros.procesos_activos || [] : [],
                      proceso_activo: e.target.checked ? prev.parametros.proceso_activo || '' : '',
                    },
                  }))
                }
              />
              <div>
                <p className="text-xs font-black text-slate-800 uppercase">
                  Bloqueo estricto de Proceso Activo (aplica a Operadores y Administrador)
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Mientras haya al menos un semestre seleccionado abajo, nadie podrá continuar con ingresantes de años pasados salvo que cuenten con Reserva de Vacante vigente cuyo semestre de inicio coincida.
                </p>
              </div>
            </label>

            {/* Selector inteligente de hasta 3 Procesos Activos (del más reciente al más antiguo) */}
            <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="text-[10px] font-black uppercase text-slate-700 block">
                    Procesos / Semestres Activos para Regularización (máx. 3)
                  </span>
                  <span className="text-[10px] text-slate-500 font-medium">
                    Incluye automáticamente ingresantes antiguos con Reserva de Vacante cuyo inicio coincida.
                  </span>
                </div>
                <span className="px-2 py-0.5 rounded-full bg-white border text-[10px] font-black text-[#7B1523]">
                  {(draftConfig.parametros.procesos_activos || []).length}/3
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {availableProcesses.slice(0, 18).map((sem) => {
                  const selectedList = draftConfig.parametros.procesos_activos || [];
                  const isSelected = selectedList.includes(sem);
                  return (
                    <button
                      key={sem}
                      type="button"
                      onClick={() => {
                        let next: string[];
                        if (isSelected) {
                          next = selectedList.filter((s) => s !== sem);
                        } else {
                          if (selectedList.length >= 3) {
                            notify('Puede seleccionar máximo 3 semestres activos a la vez.', 'warning');
                            return;
                          }
                          next = [...selectedList, sem];
                        }
                        setDraftConfig((prev) => ({
                          ...prev,
                          parametros: {
                            ...prev.parametros,
                            procesos_activos: next,
                            proceso_activo: next[0] || '',
                            exigir_proceso_activo: next.length > 0,
                          },
                        }));
                      }}
                      className={`px-2.5 py-1 rounded-lg border text-[11px] font-black uppercase transition-all ${
                        isSelected
                          ? 'bg-[#7B1523] text-white border-[#7B1523] shadow-xs'
                          : 'bg-white text-slate-700 border-slate-300 hover:border-[#7B1523]'
                      }`}
                    >
                      {isSelected ? '✓ ' : ''}
                      {sem}
                    </button>
                  );
                })}
              </div>

              <div className="flex gap-1.5 pt-1">
                <input
                  type="text"
                  value={customProcessInput}
                  onChange={(e) => setCustomProcessInput(e.target.value.toUpperCase())}
                  placeholder="Agregar otro semestre (ej. 2027-I)..."
                  className="flex-1 h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-bold uppercase outline-none focus:border-[#7B1523]"
                />
                <button
                  type="button"
                  onClick={() => {
                    const clean = customProcessInput.trim().toUpperCase();
                    if (!clean) return;
                    if (!availableProcesses.includes(clean)) {
                      setAvailableProcesses((prev) => [clean, ...prev]);
                    }
                    const current = draftConfig.parametros.procesos_activos || [];
                    if (!current.includes(clean) && current.length < 3) {
                      const next = [...current, clean];
                      setDraftConfig((prev) => ({
                        ...prev,
                        parametros: { ...prev.parametros, procesos_activos: next, proceso_activo: next[0] || '' },
                      }));
                    }
                    setCustomProcessInput('');
                  }}
                  className="px-3 h-8 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-[10px] font-black uppercase"
                >
                  + Añadir
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-[10px] font-black uppercase text-slate-500">Cantidad de Mesas</span>
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={draftConfig.parametros.cantidad_mesas || 12}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({
                      ...prev,
                      parametros: {
                        ...prev.parametros,
                        cantidad_mesas: Math.max(1, Math.min(30, Number(e.target.value) || 12)),
                      },
                    }))
                  }
                  className="h-10 px-3 rounded-xl border border-slate-300 text-xs font-black"
                />
              </label>

              <div className="flex flex-col justify-end">
                <div className="p-2.5 rounded-xl bg-slate-100 border border-slate-200 text-[11px] font-bold text-slate-600">
                  Activos:{' '}
                  <span className="text-[#7B1523] font-black">
                    {(draftConfig.parametros.procesos_activos || []).length > 0
                      ? (draftConfig.parametros.procesos_activos || []).join(', ')
                      : 'Todos los procesos (sin filtro)'}
                  </span>
                </div>
              </div>
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-black uppercase text-slate-500">
                Texto de Conformidad en Ticket Térmico 80mm
              </span>
              <textarea
                value={draftConfig.parametros.texto_conformidad_ticket || ''}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    parametros: { ...prev.parametros, texto_conformidad_ticket: e.target.value },
                  }))
                }
                rows={3}
                className="p-3 rounded-xl border border-slate-300 text-xs font-medium resize-none"
              />
            </label>
          </div>

          <div className="space-y-4">
            {/* Estaciones activas y liberación forzada */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-black uppercase tracking-widest text-slate-700">
                  Control de Estaciones / Máquinas Activas
                </h4>
                <button
                  type="button"
                  onClick={onRefreshEstaciones}
                  className="text-[11px] font-bold text-[#7B1523] hover:underline"
                >
                  Actualizar
                </button>
              </div>
              {estaciones.length === 0 ? (
                <p className="text-xs text-slate-400 font-bold py-4 text-center">
                  Ninguna estación registrada aún.
                </p>
              ) : (
                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {estaciones.map((est) => {
                    const lastHb = est.pc_heartbeat_at ? new Date(est.pc_heartbeat_at).getTime() : 0;
                    const isOnline = Date.now() - lastHb < 120000;
                    return (
                      <div
                        key={est.station_id}
                        className="p-3 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-2"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-black text-slate-900">{est.station_id}</span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase ${
                                isOnline ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-500'
                              }`}
                            >
                              {isOnline ? 'En uso' : 'Libre'}
                            </span>
                            {est.qr_bloqueado && (
                              <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-indigo-100 text-indigo-800">
                                QR Bloqueado
                              </span>
                            )}
                          </div>
                          <p className="text-[10px] text-slate-500 font-bold mt-0.5">
                            Operador: {est.operador_nombre || '—'}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleForceReleaseStation(est.station_id)}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[10px] font-black uppercase"
                        >
                          Liberar
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Carga Masiva de Códigos de Matrícula (para Ticket 1 Constancia Art. 74°) */}
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
              <div>
                <h3 className="text-xs font-black uppercase text-slate-800 flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[#7B1523] text-[18px]">badge</span>
                  Códigos de Matrícula (Ticket Constancia)
                </h3>
                <p className="text-[11px] text-slate-500 font-medium mt-0.5">
                  Suba un Excel o CSV con columnas <code>DNI</code> y <code>CODIGO_MATRICULA</code> para asignar el código en <code>participantes</code>.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={matriculaProcess}
                  onChange={(e) => setMatriculaProcess(e.target.value)}
                  className="h-9 px-2.5 rounded-xl border border-slate-300 bg-white text-xs font-black uppercase flex-1 min-w-[140px]"
                >
                  <option value="">Todos los semestres del DNI</option>
                  {availableProcesses.slice(0, 15).map((sem) => (
                    <option key={sem} value={sem}>
                      Solo proceso {sem}
                    </option>
                  ))}
                </select>
                <input
                  ref={matriculaFileRef}
                  type="file"
                  accept=".xlsx,.xls,.csv,.txt"
                  onChange={handleUploadMatriculasFile}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={importingMatriculas}
                  onClick={() => matriculaFileRef.current?.click()}
                  className="h-9 px-3.5 rounded-xl bg-[#7B1523] hover:bg-red-900 text-white text-xs font-black uppercase flex items-center gap-1.5 disabled:opacity-50"
                >
                  <span className="material-symbols-outlined text-[16px]">upload_file</span>
                  {importingMatriculas ? 'Cargando...' : 'Subir Excel/CSV'}
                </button>
              </div>
            </div>

            {/* Utilidad SQL */}
            <div className="bg-slate-900 text-slate-100 rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black uppercase text-amber-300">
                  Script SQL de Tablas en Supabase
                </span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(sqlMigrationText);
                    notify('Script SQL copiado al portapapeles.', 'success');
                  }}
                  className="px-3 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[10px] font-black uppercase"
                >
                  Copiar SQL
                </button>
              </div>
              <p className="text-[11px] text-slate-400">
                Si aún no ha ejecutado la migración en Supabase SQL Editor, copie el script de{' '}
                <code>supabase_regularizacion_migration.sql</code> y ejecútelo una sola vez.
              </p>
            </div>
          </div>
        </div>
      )}
      {/* SECCIÓN C2: ACCESO TEMPORAL PERSONAL SORTEADO (CONFIRMADOS) */}
      {section === 'sorteo' && (
        <RegularizationSorteoAccessPanel
          acceso={draftConfig.parametros.acceso_sorteo || DEFAULT_ACCESO_SORTEO}
          onChange={(nextAcceso) =>
            setDraftConfig((prev) => ({
              ...prev,
              parametros: { ...prev.parametros, acceso_sorteo: nextAcceso },
            }))
          }
          onSaveAndPersist={(override) => handleSaveConfig(override)}
          savingConfig={savingConfig}
          notify={notify}
        />
      )}
    </div>
  );
};
