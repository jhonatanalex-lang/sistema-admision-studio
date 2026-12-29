import React, { useState, useEffect, useMemo, useRef } from 'react';
import { supabase } from '../lib/supabaseClient';
import { RegularizacionAccesoSorteo, ToastMessage } from '../types';
import { DEFAULT_ACCESO_SORTEO, generateEasyCampaignPassword } from '../lib/regularizationSync';

interface Props {
  acceso: RegularizacionAccesoSorteo;
  onChange: (next: RegularizacionAccesoSorteo) => void;
  onSaveAndPersist: (overrideAcceso?: RegularizacionAccesoSorteo) => Promise<void>;
  savingConfig: boolean;
  notify: (msg: string, type?: ToastMessage['type']) => void;
}

interface ProcesoSorteoItem {
  id: string;
  nombre: string;
  estado?: string;
}

interface SorteadoRow {
  id: string;
  proceso_id: string;
  cargo: string;
  dni: string;
  nombres: string;
  email_personal?: string | null;
  telefono?: string | null;
  estado_confirmacion?: string | null;
  condicion_sorteo?: string | null;
}

const SORTEO_TAB_OPTIONS = [
  { id: 'view_regularizacion', label: 'Regularización de Información y Documentos' },
  { id: 'view_busqueda', label: 'Búsqueda de Estudiante' },
  { id: 'view_pre_review', label: 'Pre-revisión de Postulantes' },
  { id: 'view_adjudicaciones', label: 'Adjudicaciones' },
  { id: 'view_control_ingreso', label: 'Control de Ingreso (Kiosko / Simulacro)' },
  { id: 'view_cuadro_vacantes', label: 'Cuadro de Vacantes' },
  { id: 'view_expedientes', label: 'Expedientes (Entrantes / Salida)' },
  { id: 'view_reserva', label: 'Reserva de Vacantes' },
];

function buildCredentialEmailHtml(params: {
  nombres: string;
  dni: string;
  cargo: string;
  procesoNombre: string;
  clave: string;
  fechaInicio?: string;
  fechaFin?: string;
  urlAcceso?: string;
  permisosLabels: string[];
}): string {
  const vigencia =
    params.fechaInicio || params.fechaFin
      ? `${params.fechaInicio || 'Inmediato'} al ${params.fechaFin || 'Cierre de campaña'}`
      : 'Durante la vigencia de la campaña activa';

  const urlBlock = params.urlAcceso
    ? `<div style="text-align:center;margin:20px 0;">
        <a href="${params.urlAcceso}" target="_blank" style="display:inline-block;background:#7B1523;color:#ffffff;font-weight:800;font-size:13px;text-decoration:none;padding:12px 24px;border-radius:10px;letter-spacing:0.5px;">
          INGRESAR AL SISTEMA DE ADMISIÓN
        </a>
        <div style="font-size:11px;color:#64748b;margin-top:6px;">${params.urlAcceso}</div>
      </div>`
    : '';

  return `
  <div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
    <div style="background:#7B1523;color:#ffffff;padding:22px 24px;text-align:center;">
      <div style="font-size:11px;font-weight:800;letter-spacing:1.5px;color:#fde68a;text-transform:uppercase;">
        Universidad Nacional de San Antonio Abad del Cusco
      </div>
      <div style="font-size:18px;font-weight:900;margin-top:4px;letter-spacing:0.4px;">
        DIRECCIÓN DE ADMISIÓN
      </div>
      <div style="font-size:12px;margin-top:4px;opacity:0.92;">
        Credenciales de Acceso Temporal — Personal Sorteado
      </div>
    </div>

    <div style="padding:24px;color:#1e293b;font-size:13px;line-height:1.55;">
      <p style="margin:0 0 12px 0;">Estimado(a) <strong>${params.nombres}</strong>,</p>
      <p style="margin:0 0 16px 0;">
        Al haber confirmado su participación en el cargo de <strong>${params.cargo}</strong> (${params.procesoNombre}), la Dirección de Admisión le ha habilitado el acceso temporal al Sistema de Gestión de Admisión con las siguientes credenciales:
      </p>

      <div style="background:#f8fafc;border:2px solid #7B1523;border-radius:12px;padding:16px 18px;margin:16px 0;">
        <table style="width:100%;border-collapse:collapse;font-size:14px;">
          <tr>
            <td style="padding:5px 0;color:#64748b;font-weight:700;width:44%;">USUARIO (DNI):</td>
            <td style="padding:5px 0;color:#0f172a;font-weight:900;font-family:monospace;font-size:17px;letter-spacing:1px;">${params.dni}</td>
          </tr>
          <tr>
            <td style="padding:5px 0;color:#64748b;font-weight:700;border-top:1px dashed #cbd5e1;">CONTRASEÑA:</td>
            <td style="padding:5px 0;color:#7B1523;font-weight:900;font-family:monospace;font-size:17px;letter-spacing:1px;border-top:1px dashed #cbd5e1;">${params.clave}</td>
          </tr>
        </table>
      </div>

      <div style="background:#f1f5f9;border-radius:10px;padding:12px 14px;font-size:12px;margin-bottom:14px;">
        <div><strong>Módulos habilitados:</strong> ${params.permisosLabels.join(', ')}</div>
        <div style="margin-top:4px;"><strong>Vigencia:</strong> ${vigencia}</div>
      </div>

      ${urlBlock}

      <p style="font-size:11.5px;color:#64748b;margin:16px 0 0 0;">
        Nota: Este acceso es personal e intransferible y se desactivará automáticamente al culminar la jornada o proceso de atención.
      </p>
    </div>

    <div style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:12px 24px;text-align:center;font-size:11px;color:#64748b;">
      Dirección de Admisión • UNSAAC Cusco
    </div>
  </div>`;
}

async function sendCredentialEmail(payload: { to: string; subject: string; html: string; text: string }) {
  const endpoints = ['/api/send-email', '/.netlify/functions/send-email'];
  let lastError = 'No se pudo conectar con el servicio de correo.';

  for (const ep of endpoints) {
    try {
      const res = await fetch(ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) return { ok: true };
      const body = await res.json().catch(() => ({}));
      lastError = body?.error || `HTTP ${res.status}`;
    } catch (err: any) {
      lastError = err?.message || lastError;
    }
  }
  return { ok: false, error: lastError };
}

export const RegularizationSorteoAccessPanel: React.FC<Props> = ({
  acceso,
  onChange,
  onSaveAndPersist,
  savingConfig,
  notify,
}) => {
  const merged: RegularizacionAccesoSorteo = {
    ...DEFAULT_ACCESO_SORTEO,
    ...(acceso || {}),
  };

  const [procesos, setProcesos] = useState<ProcesoSorteoItem[]>([]);
  const [sorteados, setSorteados] = useState<SorteadoRow[]>([]);
  const [loadingProcesos, setLoadingProcesos] = useState(false);
  const [loadingSorteados, setLoadingSorteados] = useState(false);
  const [showClave, setShowClave] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');

  // Envío de correos
  const [sendingEmail, setSendingEmail] = useState(false);
  const [emailProgress, setEmailProgress] = useState<{ sent: number; failed: number; total: number } | null>(null);
  const cancelSendRef = useRef(false);

  // 1. Cargar lista de procesos de sorteo (más recientes primero)
  useEffect(() => {
    const loadProcesos = async () => {
      setLoadingProcesos(true);
      try {
        const { data } = await supabase
          .from('personal_procesos')
          .select('id, nombre, estado')
          .order('created_at', { ascending: false })
          .limit(30);
        if (data) setProcesos(data as ProcesoSorteoItem[]);
      } finally {
        setLoadingProcesos(false);
      }
    };
    loadProcesos();
  }, []);

  // 2. Cargar sorteados de los procesos seleccionados
  useEffect(() => {
    const ids = merged.proceso_ids || [];
    if (ids.length === 0) {
      setSorteados([]);
      return;
    }
    const loadSorteados = async () => {
      setLoadingSorteados(true);
      try {
        const { data } = await supabase
          .from('personal_sorteos')
          .select('id, proceso_id, cargo, dni, nombres, email_personal, telefono, estado_confirmacion, condicion_sorteo')
          .in('proceso_id', ids)
          .order('nombres', { ascending: true })
          .limit(1000);
        setSorteados((data || []) as SorteadoRow[]);
      } finally {
        setLoadingSorteados(false);
      }
    };
    loadSorteados();
  }, [JSON.stringify(merged.proceso_ids || [])]);

  // Cargos disponibles dentro de los procesos elegidos (con conteo de Confirmados)
  const cargoStats = useMemo(() => {
    const map = new Map<string, { cargo: string; confirmados: number; total: number }>();
    sorteados.forEach((s) => {
      const c = String(s.cargo || 'SIN CARGO').trim().toUpperCase();
      const cur = map.get(c) || { cargo: c, confirmados: 0, total: 0 };
      cur.total += 1;
      if (String(s.estado_confirmacion || '').trim().toLowerCase() === 'confirmado') {
        cur.confirmados += 1;
      }
      map.set(c, cur);
    });
    return Array.from(map.values()).sort((a, b) => b.confirmados - a.confirmados || a.cargo.localeCompare(b.cargo));
  }, [sorteados]);

  // Lista estricta de CONFIRMADOS habilitados según procesos + cargos elegidos
  const confirmedAuthorizedList = useMemo(() => {
    const allowedCargos = (merged.cargos || []).map((c) => c.trim().toUpperCase()).filter(Boolean);
    const q = searchTerm.trim().toLowerCase();
    return sorteados.filter((s) => {
      if (String(s.estado_confirmacion || '').trim().toLowerCase() !== 'confirmado') return false;
      const c = String(s.cargo || '').trim().toUpperCase();
      if (allowedCargos.length > 0 && !allowedCargos.includes(c)) return false;
      if (!q) return true;
      return (
        (s.dni || '').toLowerCase().includes(q) ||
        (s.nombres || '').toLowerCase().includes(q) ||
        (s.cargo || '').toLowerCase().includes(q) ||
        (s.email_personal || '').toLowerCase().includes(q)
      );
    });
  }, [sorteados, merged.cargos, searchTerm]);

  const notificadosSet = useMemo(
    () => new Set((merged.notificados_dnis || []).map((d) => String(d).trim())),
    [merged.notificados_dnis]
  );

  const pendingEmailCount = useMemo(
    () => confirmedAuthorizedList.filter((s) => s.email_personal && !notificadosSet.has(s.dni)).length,
    [confirmedAuthorizedList, notificadosSet]
  );

  const updateField = (patch: Partial<RegularizacionAccesoSorteo>) => {
    onChange({ ...merged, ...patch });
  };

  const toggleProceso = (id: string) => {
    const cur = merged.proceso_ids || [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    updateField({ proceso_ids: next });
  };

  const toggleCargo = (cargo: string) => {
    const cur = merged.cargos || [];
    const next = cur.includes(cargo) ? cur.filter((x) => x !== cargo) : [...cur, cargo];
    updateField({ cargos: next });
  };

  const togglePermiso = (permId: string) => {
    const cur = merged.permisos || ['view_regularizacion'];
    const next = cur.includes(permId) ? cur.filter((x) => x !== permId) : [...cur, permId];
    updateField({ permisos: next.length > 0 ? next : ['view_regularizacion'] });
  };

  const handleSendEmails = async (targets: SorteadoRow[]) => {
    const validTargets = targets.filter((t) => t.email_personal && t.email_personal.includes('@'));
    if (validTargets.length === 0) {
      notify('No hay personal confirmado con correo válido en la selección.', 'warning');
      return;
    }
    if (!merged.clave_campana?.trim()) {
      notify('Defina primero una Contraseña de Campaña antes de enviar los correos.', 'warning');
      return;
    }

    // Guardar la configuración primero para asegurar que la clave y permisos ya estén activos
    await onSaveAndPersist(merged);

    const procesoNameMap = new Map(procesos.map((p) => [p.id, p.nombre]));
    const permsLabels = (merged.permisos || ['view_regularizacion']).map(
      (pid) => SORTEO_TAB_OPTIONS.find((o) => o.id === pid)?.label || pid
    );
    const defaultUrl =
      merged.url_acceso?.trim() ||
      (typeof window !== 'undefined' && window.location.protocol.startsWith('http') ? window.location.origin : '');

    setSendingEmail(true);
    cancelSendRef.current = false;
    setEmailProgress({ sent: 0, failed: 0, total: validTargets.length });

    let sent = 0;
    let failed = 0;
    const newlyNotified = new Set<string>(merged.notificados_dnis || []);
    let lastErr = '';

    for (const person of validTargets) {
      if (cancelSendRef.current) break;
      const procName = procesoNameMap.get(person.proceso_id) || 'Proceso de Admisión UNSAAC';
      const html = buildCredentialEmailHtml({
        nombres: person.nombres,
        dni: person.dni,
        cargo: person.cargo,
        procesoNombre: procName,
        clave: merged.clave_campana.trim(),
        fechaInicio: merged.fecha_inicio,
        fechaFin: merged.fecha_fin,
        urlAcceso: defaultUrl,
        permisosLabels: permsLabels,
      });
      const text = `Estimado(a) ${person.nombres}: Su acceso temporal al Sistema de Admisión UNSAAC está habilitado. Usuario (DNI): ${person.dni} | Contraseña: ${merged.clave_campana.trim()}${defaultUrl ? ` | Enlace: ${defaultUrl}` : ''}`;

      const res = await sendCredentialEmail({
        to: person.email_personal!.trim(),
        subject: `Acceso Temporal Sistema de Admisión UNSAAC — ${person.cargo}`,
        html,
        text,
      });

      if (res.ok) {
        sent++;
        newlyNotified.add(person.dni);
      } else {
        failed++;
        lastErr = res.error || '';
      }
      setEmailProgress({ sent, failed, total: validTargets.length });
      if (validTargets.length > 1) {
        await new Promise((r) => setTimeout(r, 350));
      }
    }

    const updatedAcceso: RegularizacionAccesoSorteo = {
      ...merged,
      notificados_dnis: Array.from(newlyNotified),
    };
    onChange(updatedAcceso);
    await onSaveAndPersist(updatedAcceso);

    setSendingEmail(false);
    if (sent > 0 && failed === 0) {
      notify(`Correos de credenciales enviados correctamente a ${sent} persona(s).`, 'success');
    } else if (sent > 0) {
      notify(`Enviados ${sent} correo(s), fallaron ${failed} (${lastErr}).`, 'warning');
    } else {
      notify(
        `No se pudo enviar correos (${lastErr}). Nota: el envío directo usa el servidor Web/Netlify (/api/send-email).`,
        'error'
      );
    }
  };

  return (
    <div className="space-y-5">
      {/* Cabecera e Interruptor Principal */}
      <div
        className={`p-5 rounded-2xl border-2 flex flex-wrap items-center justify-between gap-4 transition-colors ${
          merged.habilitado
            ? 'bg-emerald-50 border-emerald-400'
            : 'bg-white border-slate-200'
        }`}
      >
        <div className="flex items-start gap-3">
          <div
            className={`size-11 rounded-xl flex items-center justify-center shrink-0 ${
              merged.habilitado ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-500'
            }`}
          >
            <span className="material-symbols-outlined text-2xl">badge</span>
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-black uppercase text-slate-900">
                Acceso Temporal de Personal Sorteado (Confirmados)
              </h3>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                  merged.habilitado ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-600'
                }`}
              >
                {merged.habilitado ? 'Activo' : 'Desactivado'}
              </span>
            </div>
            <p className="text-xs text-slate-600 font-medium mt-0.5 max-w-2xl">
              Permite que el personal sorteado <b>únicamente con estado Confirmado</b> ingrese con su <b>DNI + Clave de campaña</b> sin crear cuentas basura en la tabla <code>usuarios</code>. Al apagar este interruptor o vencer la fecha, su sesión se cierra automáticamente.
            </p>
          </div>
        </div>

        <label className="flex items-center gap-2.5 cursor-pointer bg-white px-4 py-2.5 rounded-xl border-2 border-slate-200 shadow-xs">
          <input
            type="checkbox"
            checked={Boolean(merged.habilitado)}
            onChange={(e) => updateField({ habilitado: e.target.checked })}
            className="size-5 accent-emerald-600"
          />
          <span className="text-xs font-black uppercase text-slate-800">
            {merged.habilitado ? 'Acceso Habilitado' : 'Activar Acceso'}
          </span>
        </label>
      </div>

      {/* Configuración en 2 Columnas */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Columna Izquierda: Procesos + Cargos */}
        <div className="lg:col-span-6 space-y-4">
          {/* 1. Procesos de Sorteo */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-700">
              1. Seleccione Proceso(s) de Sorteo ({(merged.proceso_ids || []).length})
            </h4>
            {loadingProcesos ? (
              <p className="text-xs text-slate-400 font-bold">Cargando procesos de sorteo...</p>
            ) : procesos.length === 0 ? (
              <p className="text-xs text-slate-400 font-bold">No hay procesos en Gestión de Personal.</p>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                {procesos.map((p) => {
                  const selected = (merged.proceso_ids || []).includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => toggleProceso(p.id)}
                      className={`w-full text-left px-3 py-2 rounded-xl border-2 text-xs font-bold flex items-center justify-between gap-2 transition-all ${
                        selected
                          ? 'border-[#7B1523] bg-rose-50 text-[#7B1523]'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <span className="uppercase truncate">{p.nombre}</span>
                      <span className="material-symbols-outlined text-[17px] shrink-0">
                        {selected ? 'check_circle' : 'radio_button_unchecked'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 2. Cargos Autorizados */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-black uppercase tracking-wider text-slate-700">
                2. Cargos Habilitados (Solo Confirmados)
              </h4>
              {(merged.cargos || []).length > 0 && (
                <button
                  type="button"
                  onClick={() => updateField({ cargos: [] })}
                  className="text-[10px] font-black uppercase text-rose-600 hover:underline"
                >
                  Limpiar cargos
                </button>
              )}
            </div>

            {loadingSorteados ? (
              <p className="text-xs text-slate-400 font-bold">Leyendo cargos del proceso...</p>
            ) : cargoStats.length === 0 ? (
              <p className="text-xs text-slate-400 font-bold">
                Seleccione al menos un proceso arriba para ver sus cargos.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                {cargoStats.map((c) => {
                  const selected = (merged.cargos || []).includes(c.cargo);
                  return (
                    <label
                      key={c.cargo}
                      className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 cursor-pointer transition-all ${
                        selected
                          ? 'bg-emerald-50 border-emerald-400 text-emerald-950'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => toggleCargo(c.cargo)}
                          className="size-4 accent-emerald-600 shrink-0"
                        />
                        <span className="text-xs font-black uppercase truncate">{c.cargo}</span>
                      </div>
                      <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200 text-[10px] font-black text-emerald-700 shrink-0">
                        {c.confirmados} conf. / {c.total}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Columna Derecha: Contraseña Sencilla + Vigencia + Mini-Control de Pestañas */}
        <div className="lg:col-span-6 space-y-4">
          {/* 3. Contraseña Sencilla y Vigencia */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-700">
              3. Clave Sencilla de Campaña y Vigencia
            </h4>

            <div className="space-y-1">
              <label className="text-[10px] font-black uppercase text-slate-500">
                Contraseña temporal (el Usuario siempre es su DNI)
              </label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <input
                    type={showClave ? 'text' : 'password'}
                    value={merged.clave_campana || ''}
                    onChange={(e) => updateField({ clave_campana: e.target.value.toUpperCase() })}
                    placeholder="Ej: REG2027"
                    className="w-full h-11 pl-3.5 pr-10 rounded-xl border-2 border-[#7B1523]/40 bg-rose-50/30 focus:bg-white font-mono text-base font-black tracking-wider uppercase outline-none focus:border-[#7B1523]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowClave((s) => !s)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    <span className="material-symbols-outlined text-[18px]">
                      {showClave ? 'visibility_off' : 'visibility'}
                    </span>
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    updateField({ clave_campana: generateEasyCampaignPassword() });
                    setShowClave(true);
                  }}
                  className="h-11 px-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-black uppercase flex items-center gap-1 whitespace-nowrap"
                >
                  <span className="material-symbols-outlined text-[16px]">auto_awesome</span>
                  Clave Fácil
                </button>
              </div>
              <p className="text-[10px] text-slate-500 font-medium">
                Al cambiar esta clave y guardar, cualquier sesión abierta con la clave anterior se desconectará automáticamente.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[10px] font-black uppercase text-slate-500 block">Válido Desde (Opc.)</span>
                <input
                  type="date"
                  value={merged.fecha_inicio || ''}
                  onChange={(e) => updateField({ fecha_inicio: e.target.value })}
                  className="w-full h-10 px-3 rounded-xl border border-slate-300 text-xs font-bold"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] font-black uppercase text-slate-500 block">Válido Hasta (Opc.)</span>
                <input
                  type="date"
                  value={merged.fecha_fin || ''}
                  onChange={(e) => updateField({ fecha_fin: e.target.value })}
                  className="w-full h-10 px-3 rounded-xl border border-slate-300 text-xs font-bold"
                />
              </label>
            </div>

            <label className="space-y-1 block">
              <span className="text-[10px] font-black uppercase text-slate-500 block">
                Enlace del Sistema en el Correo (Opcional)
              </span>
              <input
                type="text"
                value={merged.url_acceso || ''}
                onChange={(e) => updateField({ url_acceso: e.target.value })}
                placeholder="Ej: https://sistema-admision-unsaac.netlify.app"
                className="w-full h-9 px-3 rounded-xl border border-slate-300 text-xs font-bold outline-none focus:border-slate-900"
              />
            </label>
          </div>

          {/* 4. Mini-control de Pestañas Permitidas */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-700">
              4. Mini-Control de Pestañas Permitidas ({(merged.permisos || []).length})
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {SORTEO_TAB_OPTIONS.map((opt) => {
                const checked = (merged.permisos || ['view_regularizacion']).includes(opt.id);
                return (
                  <label
                    key={opt.id}
                    className={`p-2.5 rounded-xl border flex items-center gap-2 cursor-pointer transition-all ${
                      checked
                        ? 'bg-rose-50/80 border-[#7B1523]/50 text-slate-900'
                        : 'bg-slate-50 border-slate-200 text-slate-600'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => togglePermiso(opt.id)}
                      className="size-4 accent-[#7B1523] shrink-0"
                    />
                    <span className="text-[11px] font-bold leading-tight">{opt.label}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Lista de Personal Sorteado Confirmado + Envío de Correo de Credenciales */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-800">
              Personal Sorteado Confirmado con Acceso ({confirmedAuthorizedList.length})
            </h4>
            <p className="text-[11px] font-medium text-slate-500">
              Solo aparecen quienes tienen estado <b>Confirmado</b>. Si reemplaza a alguien en Gestión de Personal, aparecerá aquí automáticamente como <b>Pendiente de correo</b>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar DNI, nombre o correo..."
              className="h-9 px-3 rounded-xl border border-slate-300 bg-white text-xs font-bold w-48 outline-none focus:border-[#7B1523]"
            />

            {sendingEmail ? (
              <button
                type="button"
                onClick={() => {
                  cancelSendRef.current = true;
                }}
                className="h-9 px-3.5 rounded-xl bg-rose-600 text-white text-xs font-black uppercase flex items-center gap-1.5"
              >
                <span className="material-symbols-outlined text-[16px] animate-spin">progress_activity</span>
                Enviando {emailProgress ? `${emailProgress.sent + emailProgress.failed}/${emailProgress.total}` : '...'} (Detener)
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={savingConfig || pendingEmailCount === 0}
                  onClick={() =>
                    handleSendEmails(
                      confirmedAuthorizedList.filter((s) => s.email_personal && !notificadosSet.has(s.dni))
                    )
                  }
                  className="h-9 px-3.5 rounded-xl bg-[#7B1523] hover:bg-red-900 text-white text-xs font-black uppercase flex items-center gap-1.5 disabled:opacity-40"
                >
                  <span className="material-symbols-outlined text-[16px]">mail</span>
                  Notificar Pendientes ({pendingEmailCount})
                </button>
                <button
                  type="button"
                  disabled={savingConfig || confirmedAuthorizedList.length === 0}
                  onClick={() => {
                    if (
                      window.confirm(
                        `¿Enviar (o reenviar) el correo con Usuario DNI y Contraseña "${merged.clave_campana}" a las ${confirmedAuthorizedList.filter((s) => s.email_personal).length} personas confirmadas con correo?`
                      )
                    ) {
                      handleSendEmails(confirmedAuthorizedList);
                    }
                  }}
                  className="h-9 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-black uppercase flex items-center gap-1 disabled:opacity-40"
                >
                  <span className="material-symbols-outlined text-[15px]">forward_to_inbox</span>
                  Enviar a Todos
                </button>
              </>
            )}
          </div>
        </div>

        <div className="overflow-x-auto max-h-[380px]">
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 sticky top-0 text-[10px] font-black uppercase text-slate-500">
              <tr>
                <th className="py-2.5 px-3 text-center">N°</th>
                <th className="py-2.5 px-3">Usuario (DNI)</th>
                <th className="py-2.5 px-3">Apellidos y Nombres</th>
                <th className="py-2.5 px-3">Cargo</th>
                <th className="py-2.5 px-3">Correo Personal</th>
                <th className="py-2.5 px-3 text-center">Credenciales</th>
                <th className="py-2.5 px-3 text-right">Acción</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {confirmedAuthorizedList.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-400 font-bold">
                    Seleccione un proceso y cargo arriba para ver al personal confirmado.
                  </td>
                </tr>
              ) : (
                confirmedAuthorizedList.map((p, idx) => {
                  const alreadySent = notificadosSet.has(p.dni);
                  return (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="py-2 px-3 text-center font-black text-slate-400">{idx + 1}</td>
                      <td className="py-2 px-3 font-mono font-black text-slate-900">{p.dni}</td>
                      <td className="py-2 px-3 font-black text-slate-800 uppercase">{p.nombres}</td>
                      <td className="py-2 px-3 text-[11px] font-bold text-slate-600 uppercase">{p.cargo}</td>
                      <td className="py-2 px-3 text-[11px] font-mono text-slate-600">
                        {p.email_personal || <span className="text-rose-500 font-sans font-bold">Sin correo</span>}
                      </td>
                      <td className="py-2 px-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                            alreadySent
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {alreadySent ? '✓ Enviado' : 'Pendiente'}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right">
                        <button
                          type="button"
                          disabled={sendingEmail || !p.email_personal}
                          onClick={() => handleSendEmails([p])}
                          className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-[#7B1523] hover:text-white text-slate-700 text-[10px] font-black uppercase inline-flex items-center gap-1 disabled:opacity-40"
                        >
                          <span className="material-symbols-outlined text-[14px]">send</span>
                          {alreadySent ? 'Reenviar' : 'Enviar'}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
