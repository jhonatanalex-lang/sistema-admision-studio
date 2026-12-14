import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabaseClient';

interface TrackingPerson {
  id: string;
  dni: string;
  nombres: string;
  cargo: string;
  condicion_sorteo: string;
  email_personal?: string | null;
  telefono?: string | null;
  estado_confirmacion: 'Pendiente' | 'Confirmado' | 'Rechazado' | string;
  notificado?: boolean;
  fecha_limite_confirmacion?: string | null;
  motivo_rechazo?: string | null;
}

interface TrackingPayload {
  titulo?: string | null;
  proceso: { id: string; nombre: string };
  cargos: string[];
  expires_at?: string | null;
  necesidades: { cargo: string; cantidad_requerida: number }[];
  personal: TrackingPerson[];
}

type StatusKey = 'todos' | 'confirmado' | 'pendiente' | 'expirado' | 'rechazado';

export const StaffTrackingPublic: React.FC = () => {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || '';

  const [data, setData] = useState<TrackingPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusKey>('todos');
  const [cargoFilter, setCargoFilter] = useState<string>('');

  const fetchTracking = async (silent = false) => {
    if (!token) {
      setErrorMsg('Enlace inválido: falta el token de seguimiento.');
      setLoading(false);
      return;
    }
    if (silent) setRefreshing(true);
    else setLoading(true);
    setErrorMsg('');

    try {
      const res = await fetch(`/api/staff-tracking?token=${encodeURIComponent(token)}`);
      const json = await res.json();
      if (!res.ok) {
        setErrorMsg(json?.error || 'No se pudo cargar el seguimiento.');
        setData(null);
      } else {
        setData(json);
        setLastUpdated(new Date());
      }
    } catch {
      setErrorMsg('Error de conexión al cargar el seguimiento.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchTracking(false);
    // Refresco de respaldo cada 5 minutos solo si la pestaña está visible (evita exceso de cuota Egress)
    const interval = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        fetchTracking(true);
      }
    }, 5 * 60 * 1000);
    return () => clearInterval(interval);
  }, [token]);

  // Suscripción en tiempo real a cambios de personal_sorteos del proceso (con debounce de 4s para evitar tormentas de consultas)
  useEffect(() => {
    const procesoId = data?.proceso?.id;
    if (!procesoId) return;

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const channel = supabase
      .channel(`tracking-live-${procesoId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'personal_sorteos',
          filter: `proceso_id=eq.${procesoId}`,
        },
        () => {
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            if (typeof document === 'undefined' || document.visibilityState === 'visible') {
              fetchTracking(true);
            }
          }, 4000);
        }
      )
      .subscribe();

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      supabase.removeChannel(channel);
    };
  }, [data?.proceso?.id, token]);

  const formatLimitDate = (iso?: string | null) => {
    if (!iso) return '';
    return new Date(iso).toLocaleString('es-PE', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const getEffectiveStatus = (p: TrackingPerson): Exclude<StatusKey, 'todos'> => {
    if (p.estado_confirmacion === 'Confirmado') return 'confirmado';
    if (p.estado_confirmacion === 'Rechazado') return 'rechazado';
    if (
      p.estado_confirmacion === 'Pendiente' &&
      p.fecha_limite_confirmacion &&
      new Date(p.fecha_limite_confirmacion).getTime() < Date.now()
    ) {
      return 'expirado';
    }
    return 'pendiente';
  };

  const stats = useMemo(() => {
    if (!data) {
      return { total: 0, requeridos: 0, confirmados: 0, pendientes: 0, expirados: 0, rechazados: 0, notificados: 0 };
    }
    const list = cargoFilter ? data.personal.filter(p => p.cargo === cargoFilter) : data.personal;
    const necs = cargoFilter ? data.necesidades.filter(n => n.cargo === cargoFilter) : data.necesidades;
    const requeridos = necs.reduce((acc, n) => acc + (Number(n.cantidad_requerida) || 0), 0);

    let confirmados = 0;
    let pendientes = 0;
    let expirados = 0;
    let rechazados = 0;
    let notificados = 0;

    for (const p of list) {
      if (p.notificado) notificados++;
      const st = getEffectiveStatus(p);
      if (st === 'confirmado') confirmados++;
      else if (st === 'expirado') expirados++;
      else if (st === 'rechazado') rechazados++;
      else pendientes++;
    }

    return { total: list.length, requeridos, confirmados, pendientes, expirados, rechazados, notificados };
  }, [data, cargoFilter]);

  const filteredList = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.personal.filter(p => {
      if (cargoFilter && p.cargo !== cargoFilter) return false;
      if (statusFilter !== 'todos' && getEffectiveStatus(p) !== statusFilter) return false;
      if (q) {
        const hay = `${p.nombres} ${p.dni} ${p.cargo} ${p.email_personal || ''} ${p.telefono || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, cargoFilter, statusFilter, search]);

  const formatPhoneForWa = (raw?: string | null) => {
    const digits = String(raw || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('51') && digits.length >= 11) return digits;
    if (digits.length === 9) return `51${digits}`;
    return digits;
  };

  const buildWaUrl = (p: TrackingPerson) => {
    const phone = formatPhoneForWa(p.telefono);
    if (!phone) return '#';
    const st = getEffectiveStatus(p);
    const procName = data?.proceso?.nombre || 'Proceso de Admisión UNSAAC';
    const msg =
      st === 'confirmado'
        ? `Estimado(a) ${p.nombres}, le saludamos de la Dirección de Admisión UNSAAC respecto a su participación como ${p.cargo} en ${procName}.`
        : `Estimado(a) ${p.nombres}, le recordamos revisar su correo (${p.email_personal || 'registrado'}) y confirmar su participación como ${p.cargo} para el ${procName}.`;
    return `https://wa.me/${phone}?text=${encodeURIComponent(msg)}`;
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6 text-center">
        <div className="w-10 h-10 border-4 border-primary/20 border-t-primary rounded-full animate-spin mb-3" />
        <p className="text-sm font-bold text-slate-600">Cargando seguimiento en vivo...</p>
      </div>
    );
  }

  if (errorMsg || !data) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-5">
        <div className="bg-white rounded-2xl border border-slate-200 shadow-lg max-w-md w-full p-6 text-center">
          <div className="w-14 h-14 mx-auto mb-3 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center">
            <span className="material-symbols-outlined text-3xl">link_off</span>
          </div>
          <h1 className="text-lg font-black text-slate-900 mb-1">Enlace no disponible</h1>
          <p className="text-sm text-slate-500">{errorMsg || 'El enlace de seguimiento no es válido.'}</p>
        </div>
      </div>
    );
  }

  const pct = stats.requeridos > 0 ? Math.min(100, Math.round((stats.confirmados / stats.requeridos) * 100)) : 0;

  return (
    <div className="min-h-screen bg-slate-50 pb-10">
      {/* Sticky Mobile-First Header */}
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200 shadow-2xs">
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="https://emxzawrphiwpxkxnjhsq.supabase.co/storage/v1/object/public/logos/logo%20admision.png"
              alt="UNSAAC Admisión"
              className="w-9 h-9 object-contain shrink-0"
              onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-black uppercase tracking-wider text-primary bg-primary/10 px-1.5 py-0.5 rounded">
                  Solo lectura
                </span>
                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                  <span className="relative flex h-1.5 w-1.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-500"></span>
                  </span>
                  En vivo
                </span>
              </div>
              <h1 className="text-sm sm:text-base font-black text-slate-900 truncate mt-0.5">
                {data.titulo || data.proceso.nombre}
              </h1>
            </div>
          </div>

          <button
            type="button"
            onClick={() => fetchTracking(true)}
            disabled={refreshing}
            className="shrink-0 p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 transition-colors disabled:opacity-50"
            title="Forzar actualización"
          >
            <span className={`material-symbols-outlined text-[18px] ${refreshing ? 'animate-spin' : ''}`}>refresh</span>
          </button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-3 sm:px-4 pt-3 flex flex-col gap-3">
        {/* Progress Summary Card */}
        <section className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-2xs">
          <div className="flex items-center justify-between gap-2 mb-2">
            <div>
              <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                {cargoFilter || (data.cargos.length === 1 ? data.cargos[0] : `${data.cargos.length} rubros autorizados`)}
              </p>
              <div className="flex items-baseline gap-1.5 mt-0.5">
                <span className="text-2xl font-black text-slate-900">{stats.confirmados}</span>
                <span className="text-xs font-semibold text-slate-500">
                  / {stats.requeridos || stats.total} confirmados ({pct}%)
                </span>
              </div>
            </div>
            {lastUpdated && (
              <span className="text-[10px] text-slate-400 font-medium text-right">
                Act. {lastUpdated.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })}
              </span>
            )}
          </div>

          <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden mb-3">
            <div className={`h-full transition-all duration-300 ${pct >= 100 ? 'bg-emerald-500' : 'bg-primary'}`} style={{ width: `${pct}%` }} />
          </div>

          <div className="grid grid-cols-4 gap-1.5 text-center">
            <div className="bg-blue-50/80 border border-blue-100 rounded-xl py-1.5 px-1">
              <div className="text-sm font-black text-blue-700">{stats.notificados}</div>
              <div className="text-[9px] font-bold text-blue-600 uppercase">Notificados</div>
            </div>
            <div className="bg-amber-50/80 border border-amber-100 rounded-xl py-1.5 px-1">
              <div className="text-sm font-black text-amber-700">{stats.pendientes}</div>
              <div className="text-[9px] font-bold text-amber-600 uppercase">Pendientes</div>
            </div>
            <div className="bg-orange-50/80 border border-orange-100 rounded-xl py-1.5 px-1">
              <div className="text-sm font-black text-orange-700">{stats.expirados}</div>
              <div className="text-[9px] font-bold text-orange-600 uppercase">Expirados</div>
            </div>
            <div className="bg-rose-50/80 border border-rose-100 rounded-xl py-1.5 px-1">
              <div className="text-sm font-black text-rose-700">{stats.rechazados}</div>
              <div className="text-[9px] font-bold text-rose-600 uppercase">Declinados</div>
            </div>
          </div>
        </section>

        {/* Search & Filters */}
        <section className="flex flex-col gap-2">
          <div className="flex gap-2">
            <div className="flex-1 flex items-center bg-white border border-slate-200 rounded-xl px-3 py-2 focus-within:ring-1 focus-within:ring-primary">
              <span className="material-symbols-outlined text-slate-400 text-[18px] mr-2">search</span>
              <input
                type="text"
                placeholder="Buscar por nombre o DNI..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="w-full text-xs sm:text-sm outline-none bg-transparent text-slate-800"
              />
              {search && (
                <button type="button" onClick={() => setSearch('')} className="text-slate-400 hover:text-slate-600">
                  <span className="material-symbols-outlined text-[16px]">close</span>
                </button>
              )}
            </div>

            {data.cargos.length > 1 && (
              <select
                value={cargoFilter}
                onChange={e => setCargoFilter(e.target.value)}
                className="bg-white border border-slate-200 rounded-xl px-2.5 py-2 text-xs font-bold text-slate-700 max-w-[160px] truncate outline-none"
              >
                <option value="">Todos los rubros</option>
                {data.cargos.map(c => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            )}
          </div>

          <div className="flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
            {([
              { key: 'todos', label: `Todos (${stats.total})` },
              { key: 'confirmado', label: `Confirmados (${stats.confirmados})` },
              { key: 'pendiente', label: `Pendientes (${stats.pendientes})` },
              { key: 'expirado', label: `Expirados (${stats.expirados})` },
              { key: 'rechazado', label: `Declinados (${stats.rechazados})` },
            ] as { key: StatusKey; label: string }[]).map(tab => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setStatusFilter(tab.key)}
                className={`shrink-0 px-3 py-1.5 rounded-full text-[11px] font-bold border transition-colors ${
                  statusFilter === tab.key
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </section>

        {/* Mobile-First Cards List */}
        <section className="flex flex-col gap-2">
          {filteredList.map((p, idx) => {
            const st = getEffectiveStatus(p);
            const cleanTel = String(p.telefono || '').replace(/\s+/g, '');
            return (
              <article key={p.id} className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-2xs flex flex-col gap-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[10px] font-mono font-bold text-slate-400">#{idx + 1}</span>
                      <span className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${p.condicion_sorteo?.toLowerCase() === 'titular' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'}`}>
                        {p.condicion_sorteo}
                      </span>
                      {p.notificado && (
                        <span className="px-1.5 py-0.5 rounded text-[9px] font-black uppercase bg-blue-100 text-blue-700">
                          Notificado
                        </span>
                      )}
                    </div>
                    <h2 className="text-sm font-black text-slate-900 leading-snug mt-1 break-words">{p.nombres}</h2>
                    <p className="text-[11px] font-mono text-slate-500">DNI: {p.dni}</p>
                    {data.cargos.length > 1 && (
                      <p className="text-[10px] font-bold text-slate-500 uppercase mt-0.5">{p.cargo}</p>
                    )}
                  </div>

                  <div className="shrink-0">
                    {st === 'confirmado' && (
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase">
                        <span className="material-symbols-outlined text-[13px]">check_circle</span> Confirmado
                      </span>
                    )}
                    {st === 'pendiente' && (
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-yellow-100 text-yellow-800 text-[10px] font-black uppercase">
                        Pendiente
                      </span>
                    )}
                    {st === 'expirado' && (
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-orange-100 text-orange-800 text-[10px] font-black uppercase">
                        <span className="material-symbols-outlined text-[13px]">timer_off</span> Expirado
                      </span>
                    )}
                    {st === 'rechazado' && (
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-100 text-rose-800 text-[10px] font-black uppercase">
                        <span className="material-symbols-outlined text-[13px]">cancel</span> Declinó
                      </span>
                    )}
                  </div>
                </div>

                {st === 'pendiente' && p.fecha_limite_confirmacion && (
                  <p className="text-[11px] text-amber-800 bg-amber-50/80 border border-amber-100 rounded-lg px-2.5 py-1.5 flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[14px] text-amber-600 shrink-0">schedule</span>
                    <span>Tiene hasta el <strong>{formatLimitDate(p.fecha_limite_confirmacion)}</strong> para ratificar.</span>
                  </p>
                )}

                {st === 'expirado' && p.fecha_limite_confirmacion && (
                  <p className="text-[11px] text-orange-800 bg-orange-50/80 border border-orange-100 rounded-lg px-2.5 py-1.5 flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[14px] text-orange-600 shrink-0">timer_off</span>
                    <span>Tuvo hasta el <strong>{formatLimitDate(p.fecha_limite_confirmacion)}</strong> para ratificar.</span>
                  </p>
                )}

                {st === 'rechazado' && p.motivo_rechazo && (
                  <p className="text-[11px] text-rose-700 bg-rose-50 border border-rose-100 rounded-lg px-2.5 py-1.5">
                    <strong>Motivo:</strong> {p.motivo_rechazo}
                  </p>
                )}

                <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex flex-col gap-0.5 text-[11px]">
                    {p.email_personal && (
                      <a href={`mailto:${p.email_personal}`} className="text-primary font-medium truncate max-w-[240px] hover:underline">
                        {p.email_personal}
                      </a>
                    )}
                    {cleanTel && (
                      <span className="font-mono text-slate-600 font-semibold">{cleanTel}</span>
                    )}
                  </div>

                  {cleanTel && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <a
                        href={`tel:${cleanTel}`}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition-colors"
                      >
                        <span className="material-symbols-outlined text-[15px]">call</span>
                        Llamar
                      </a>
                      <a
                        href={buildWaUrl(p)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors shadow-2xs"
                      >
                        <span className="material-symbols-outlined text-[15px]">chat</span>
                        WhatsApp
                      </a>
                    </div>
                  )}
                </div>
              </article>
            );
          })}

          {filteredList.length === 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500">
              No hay personal que coincida con el filtro seleccionado.
            </div>
          )}
        </section>
      </main>
    </div>
  );
};
