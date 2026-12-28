import React, { useEffect, useState } from 'react';
import { RegularizacionScreenState } from '../types';
import { subscribeExtendedScreenState, UNSAAC_ESCUDO_FALLBACK_URL } from '../lib/regularizationSync';

const UNSAAC_ESCUDO_LOCAL = './escudo_unsaac_oficial.png';

export const RegularizationScreen: React.FC = () => {
  const [screenState, setScreenState] = useState<RegularizacionScreenState>({
    stationId: 'MESA-01',
    mode: 'idle',
    updatedAt: Date.now(),
  });
  const [clock, setClock] = useState(() =>
    new Date().toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })
  );

  useEffect(() => {
    const unsub = subscribeExtendedScreenState((incoming) => {
      setScreenState(incoming);
    });
    const timer = setInterval(() => {
      setClock(new Date().toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' }));
    }, 15000);
    return () => {
      unsub();
      clearInterval(timer);
    };
  }, []);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  };

  const fields = screenState.wizardFields || [];
  const stepIdx = Math.min(Math.max(0, screenState.wizardStepIndex || 0), Math.max(0, fields.length - 1));
  const activeField = fields[stepIdx] || null;
  const progressPct = fields.length > 0 ? Math.round(((stepIdx + 1) / fields.length) * 100) : 0;

  return (
    <div className="min-h-screen w-full bg-[#090E1A] text-white flex flex-col select-none overflow-hidden">
      {/* Encabezado Institucional Permanente */}
      <header className="px-6 py-4 bg-gradient-to-r from-[#5C0F1A] via-[#7B1523] to-[#5C0F1A] border-b border-rose-400/20 flex items-center justify-between gap-4 shrink-0 shadow-lg">
        <div className="flex items-center gap-4 min-w-0">
          <div className="size-14 rounded-2xl bg-white/95 p-1.5 shadow-md flex items-center justify-center shrink-0">
            <img
              src={UNSAAC_ESCUDO_LOCAL}
              onError={(e) => {
                const img = e.currentTarget;
                if (img.dataset.fallbackApplied) return;
                img.dataset.fallbackApplied = '1';
                img.src = UNSAAC_ESCUDO_FALLBACK_URL;
              }}
              alt="UNSAAC"
              className="w-full h-full object-contain"
            />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-extrabold uppercase tracking-[0.22em] text-amber-300 truncate">
              Universidad Nacional de San Antonio Abad del Cusco
            </p>
            <h1 className="text-xl md:text-2xl font-black uppercase tracking-tight text-white truncate">
              Dirección de Admisión • Regularización de Ingresantes
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="px-4 py-2 rounded-2xl bg-black/35 border border-white/15 text-center">
            <div className="text-[10px] font-bold uppercase tracking-widest text-rose-200">Ventanilla</div>
            <div className="text-lg md:text-xl font-black tracking-wider text-amber-300">
              {screenState.stationId || 'MESA-01'}
            </div>
          </div>
          <div className="hidden sm:block px-3.5 py-2 rounded-2xl bg-black/25 border border-white/10 font-mono text-lg font-black text-slate-100">
            {clock}
          </div>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="size-11 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 flex items-center justify-center transition-colors"
            title="Pantalla Completa (F11)"
          >
            <span className="material-symbols-outlined text-xl">fullscreen</span>
          </button>
        </div>
      </header>

      {/* Banner de Reserva de Vacante (cuando un ingresante de semestre anterior inicia en el proceso activo) */}
      {screenState.mode !== 'idle' && screenState.reservaVacanteAviso && (
        <div className="px-6 py-2.5 bg-sky-900/90 border-b border-sky-400/50 flex items-center justify-center gap-2.5 shrink-0">
          <span className="material-symbols-outlined text-2xl text-sky-300">event_available</span>
          <p className="text-xs md:text-sm font-black uppercase tracking-wide text-sky-100">
            {screenState.reservaVacanteAviso}
          </p>
        </div>
      )}

      {/* Banner Persistente de Alerta de Reingreso (2°, 3° Ingreso) */}
      {screenState.mode !== 'idle' && screenState.anulaIngresosPrevios && (
        <div className="px-6 py-3.5 bg-gradient-to-r from-red-700 via-rose-700 to-red-700 border-b-2 border-amber-300/80 flex items-center justify-center gap-3 shrink-0 shadow-md">
          <span className="material-symbols-outlined text-3xl text-amber-300 animate-pulse shrink-0">
            warning
          </span>
          <div className="text-center md:text-left">
            <p className="text-sm md:text-base font-black uppercase tracking-wide text-amber-200">
              ATENCIÓN: {screenState.numeroIngreso || 2}° INGRESO REGISTRADO — SE ANULAN INGRESOS ANTERIORES
            </p>
            {screenState.avisoIngresosPrevios && (
              <p className="text-xs md:text-sm font-bold text-white/95 mt-0.5">
                {screenState.avisoIngresosPrevios}
              </p>
            )}
          </div>
        </div>
      )}

      {/* CUERPO PRINCIPAL SEGÚN ESTADO */}
      <main className="flex-1 flex flex-col p-6 md:p-8 overflow-y-auto">
        {/* 1. MODO ESPERA */}
        {screenState.mode === 'idle' && (
          <div className="flex-1 flex flex-col items-center justify-center text-center max-w-4xl mx-auto gap-6">
            <div className="size-28 rounded-3xl bg-[#7B1523]/25 border-2 border-rose-500/40 flex items-center justify-center shadow-2xl">
              <span className="material-symbols-outlined text-6xl text-rose-400">how_to_reg</span>
            </div>
            <div className="space-y-3">
              <p className="text-sm md:text-base font-black uppercase tracking-[0.3em] text-amber-300">
                Ventanilla {screenState.stationId || 'MESA-01'} Lista para Atender
              </p>
              <h2 className="text-4xl md:text-6xl font-black tracking-tight text-white leading-tight">
                Bienvenido(a) a Regularización
              </h2>
              <p className="text-lg md:text-2xl text-slate-300 font-medium max-w-2xl mx-auto">
                Por favor, presente su <b className="text-white">DNI original</b> y sus{' '}
                <b className="text-white">documentos completos</b> al operador de ventanilla.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 w-full mt-4">
              {[
                { icon: 'fact_check', title: '1. Requisitos', desc: 'Verificación de documentos y pago' },
                { icon: 'visibility', title: '2. Confirmar Datos', desc: 'Revise cada dato en esta pantalla' },
                { icon: 'fingerprint', title: '3. Huella y Firma', desc: 'Registro biométrico y constancia' },
              ].map((step) => (
                <div
                  key={step.title}
                  className="p-5 rounded-2xl bg-slate-900/90 border border-slate-700/80 flex flex-col items-center gap-2"
                >
                  <span className="material-symbols-outlined text-4xl text-amber-400">{step.icon}</span>
                  <h3 className="text-base font-black uppercase text-white">{step.title}</h3>
                  <p className="text-sm text-slate-400 font-medium">{step.desc}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 2. MODO PRE-VERIFICACIÓN (PAGO + CHECKLIST DE DOCUMENTOS) */}
        {screenState.mode === 'precheck' && screenState.ingresante && (
          <div className="flex-1 flex flex-col gap-6 max-w-6xl w-full mx-auto justify-center">
            <div className="p-6 rounded-3xl bg-slate-900 border border-slate-700 flex flex-wrap items-center justify-between gap-4">
              <div>
                <span className="text-xs font-black uppercase tracking-widest text-amber-300">
                  Verificación Previa de Requisitos
                </span>
                <h2 className="text-3xl md:text-4xl font-black text-white mt-1 uppercase">
                  {screenState.ingresante.nombres}
                </h2>
                <p className="text-lg md:text-xl font-bold text-slate-300 mt-1">
                  DNI: <span className="text-amber-300 font-mono">{screenState.ingresante.dni}</span> •{' '}
                  {screenState.ingresante.carrera}
                </p>
                <p className="text-sm font-bold text-slate-400 uppercase mt-0.5">
                  {screenState.ingresante.modalidad} — {screenState.ingresante.semestre}
                </p>
              </div>

              {screenState.pagoVerificado !== null && screenState.pagoVerificado !== undefined && (
                <div
                  className={`px-5 py-3 rounded-2xl border-2 text-center ${
                    screenState.pagoVerificado
                      ? 'bg-emerald-950/80 border-emerald-500 text-emerald-200'
                      : 'bg-amber-950/80 border-amber-500 text-amber-200'
                  }`}
                >
                  <div className="text-xs font-black uppercase tracking-widest">Estado de Pago</div>
                  <div className="text-xl font-black mt-0.5 flex items-center gap-2 justify-center">
                    <span className="material-symbols-outlined">
                      {screenState.pagoVerificado ? 'verified' : 'warning'}
                    </span>
                    {screenState.pagoVerificado ? 'HABILITADO' : 'POR VERIFICAR'}
                  </div>
                </div>
              )}
            </div>

            <div className="p-6 rounded-3xl bg-slate-900/80 border border-slate-700/90">
              <h3 className="text-sm font-black uppercase tracking-widest text-slate-300 mb-4 flex items-center gap-2">
                <span className="material-symbols-outlined text-amber-400">checklist</span>
                Documentos Requeridos para su Modalidad
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {(screenState.documentos || []).map((doc) => (
                  <div
                    key={doc.id}
                    className={`p-4 rounded-2xl border-2 flex items-center gap-3.5 transition-all ${
                      doc.entregado
                        ? 'bg-emerald-950/60 border-emerald-500 text-white'
                        : 'bg-slate-800/70 border-slate-700 text-slate-300'
                    }`}
                  >
                    <span
                      className={`material-symbols-outlined text-3xl shrink-0 ${
                        doc.entregado ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    >
                      {doc.entregado ? 'check_circle' : 'radio_button_unchecked'}
                    </span>
                    <div className="min-w-0">
                      <p className="text-base md:text-lg font-bold leading-snug">{doc.nombre}</p>
                      <span className="text-[11px] font-black uppercase tracking-wider opacity-75">
                        {doc.entregado ? 'Entregado' : doc.obligatorio ? 'Obligatorio' : 'Opcional'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* 3. MODO WIZARD PASO A PASO (CAMPO GIGANTE RESALTADO) */}
        {screenState.mode === 'wizard' && activeField && (
          <div className="flex-1 flex flex-col gap-6 max-w-6xl w-full mx-auto">
            {/* Barra de Progreso */}
            <div className="space-y-2 shrink-0">
              <div className="flex items-center justify-between text-sm font-black uppercase tracking-widest">
                <span className="text-amber-300">
                  Verificación de Datos — Paso {stepIdx + 1} de {fields.length}
                </span>
                <span className="text-slate-300">{progressPct}% completado</span>
              </div>
              <div className="h-3 w-full rounded-full bg-slate-800 overflow-hidden border border-slate-700">
                <div
                  className="h-full bg-gradient-to-r from-[#7B1523] via-rose-500 to-amber-400 transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>

            {/* Tarjeta Gigante del Campo Actual */}
            <div className="flex-1 flex flex-col items-center justify-center p-8 md:p-12 rounded-[32px] bg-gradient-to-b from-slate-900 to-[#111A2E] border-2 border-amber-400/70 shadow-2xl text-center relative overflow-hidden">
              <span className="px-4 py-1.5 rounded-full bg-amber-400/20 border border-amber-400/50 text-amber-300 text-xs md:text-sm font-black uppercase tracking-[0.2em] mb-4">
                Por favor verifique si este dato es correcto
              </span>

              <h2 className="text-xl md:text-2xl font-black uppercase tracking-[0.18em] text-rose-300 mb-4">
                {activeField.label}
              </h2>

              <div
                className={`text-4xl sm:text-5xl md:text-6xl font-black tracking-tight leading-tight max-w-5xl break-words ${
                  activeField.value && activeField.value.trim() !== '' && activeField.value !== '—'
                    ? 'text-white'
                    : 'text-amber-400 italic'
                }`}
              >
                {activeField.value && activeField.value.trim() !== '' ? activeField.value : 'SIN REGISTRAR — DICTAR AL OPERADOR'}
              </div>

              {activeField.sublabel && (
                <p className="mt-5 text-lg md:text-2xl font-bold text-sky-300 max-w-4xl">
                  {activeField.sublabel}
                </p>
              )}

              <div className="mt-8 flex items-center gap-3">
                <span
                  className={`px-4 py-1.5 rounded-xl text-xs font-black uppercase tracking-widest border ${
                    activeField.editable
                      ? 'bg-emerald-950/70 border-emerald-500/50 text-emerald-300'
                      : 'bg-slate-800 border-slate-600 text-slate-300'
                  }`}
                >
                  {activeField.editable
                    ? 'Dato Personal • Si hay error, indíquelo para corregir ahora'
                    : 'Dato Oficial de Ingreso (Solo Verificación)'}
                </span>
              </div>
            </div>

            {/* Tira Inferior de Pasos */}
            <div className="grid grid-cols-3 md:grid-cols-9 gap-2 shrink-0">
              {fields.map((f, idx) => {
                const isCurrent = idx === stepIdx;
                const isDone = idx < stepIdx || f.verified;
                return (
                  <div
                    key={f.key}
                    className={`px-2.5 py-2 rounded-xl border text-center transition-all ${
                      isCurrent
                        ? 'bg-amber-400 text-slate-950 border-amber-300 scale-105 shadow-lg'
                        : isDone
                          ? 'bg-emerald-950/70 border-emerald-600/60 text-emerald-200'
                          : 'bg-slate-900 border-slate-800 text-slate-500'
                    }`}
                  >
                    <div className="text-[10px] font-black uppercase truncate">{f.label}</div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 4. MODO TICKET + HUELLA + FIRMA EN CELULAR */}
        {(screenState.mode === 'biometric' || screenState.mode === 'signing') && screenState.ingresante && (
          <div className="flex-1 flex flex-col gap-6 max-w-6xl w-full mx-auto justify-center">
            <div className="text-center">
              <p className="text-xs font-black uppercase tracking-[0.25em] text-amber-300">
                Paso Final — Registro Biométrico y Conformidad
              </p>
              <h2 className="text-3xl md:text-4xl font-black text-white uppercase mt-1">
                {screenState.ingresante.nombres}
              </h2>
              <p className="text-lg font-bold text-slate-300">
                DNI: {screenState.ingresante.dni} • {screenState.ingresante.carrera}
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {/* Tarjeta 1: Ticket Constancia */}
              <div
                className={`p-6 rounded-3xl border-2 flex flex-col items-center justify-center text-center gap-3 ${
                  screenState.ticketImpreso
                    ? 'bg-emerald-950/50 border-emerald-500'
                    : 'bg-slate-900 border-slate-700'
                }`}
              >
                <span
                  className={`material-symbols-outlined text-6xl ${
                    screenState.ticketImpreso ? 'text-emerald-400' : 'text-slate-400'
                  }`}
                >
                  {screenState.ticketImpreso ? 'receipt_long' : 'print'}
                </span>
                <h3 className="text-xl font-black uppercase">1. Constancia Térmica</h3>
                <p className="text-sm font-bold text-slate-300">
                  {screenState.ticketImpreso ? 'Ticket impreso correctamente' : 'Pendiente de impresión'}
                </p>
              </div>

              {/* Tarjeta 2: Huella Digital */}
              <div
                className={`p-6 rounded-3xl border-2 flex flex-col items-center justify-center text-center gap-3 ${
                  screenState.huellaUrl
                    ? 'bg-emerald-950/50 border-emerald-500'
                    : screenState.huellaCapturando
                      ? 'bg-amber-950/50 border-amber-400 animate-pulse'
                      : 'bg-slate-900 border-slate-700'
                }`}
              >
                {screenState.huellaUrl ? (
                  <div className="bg-white p-2 rounded-2xl shadow-md">
                    <img src={screenState.huellaUrl} alt="Huella" className="h-28 w-24 object-contain" />
                  </div>
                ) : (
                  <span
                    className={`material-symbols-outlined text-6xl ${
                      screenState.huellaCapturando ? 'text-amber-300' : 'text-sky-400'
                    }`}
                  >
                    fingerprint
                  </span>
                )}
                <h3 className="text-xl font-black uppercase">2. Huella Digital</h3>
                <p className="text-sm font-bold text-slate-200">
                  {screenState.huellaUrl
                    ? 'Huella registrada con éxito'
                    : screenState.huellaCapturando
                      ? 'COLOQUE SU DEDO ÍNDICE EN EL LECTOR...'
                      : 'Esperando lectura en ventanilla'}
                </p>
              </div>

              {/* Tarjeta 3: Firma en Celular */}
              <div
                className={`p-6 rounded-3xl border-2 flex flex-col items-center justify-center text-center gap-3 ${
                  screenState.firmaUrl
                    ? 'bg-emerald-950/50 border-emerald-500'
                    : screenState.firmaEsperando
                      ? 'bg-amber-950/50 border-amber-400 animate-pulse'
                      : 'bg-slate-900 border-slate-700'
                }`}
              >
                {screenState.firmaUrl ? (
                  <div className="bg-white px-4 py-2 rounded-2xl shadow-md w-full flex items-center justify-center">
                    <img src={screenState.firmaUrl} alt="Firma" className="h-24 max-w-full object-contain" />
                  </div>
                ) : (
                  <span
                    className={`material-symbols-outlined text-6xl ${
                      screenState.firmaEsperando ? 'text-amber-300' : 'text-violet-400'
                    }`}
                  >
                    draw
                  </span>
                )}
                <h3 className="text-xl font-black uppercase">3. Firma de Conformidad</h3>
                <p className="text-sm font-bold text-slate-200">
                  {screenState.firmaUrl
                    ? 'Firma recibida correctamente'
                    : screenState.firmaEsperando
                      ? 'POR FAVOR FIRME EN LA PANTALLA DEL CELULAR'
                      : 'Esperando solicitud de firma'}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* 5. MODO COMPLETADO */}
        {screenState.mode === 'completed' && (
          <div className="flex-1 flex flex-col items-center justify-center text-center max-w-4xl mx-auto gap-6">
            <div className="size-32 rounded-full bg-emerald-500/20 border-4 border-emerald-400 flex items-center justify-center shadow-2xl">
              <span className="material-symbols-outlined text-7xl text-emerald-400">check_circle</span>
            </div>
            <h2 className="text-4xl md:text-6xl font-black text-emerald-300 uppercase tracking-tight">
              ¡Regularización Completada!
            </h2>
            {screenState.ingresante && (
              <div className="space-y-2">
                <p className="text-2xl md:text-3xl font-black text-white uppercase">
                  {screenState.ingresante.nombres}
                </p>
                <p className="text-lg md:text-xl font-bold text-slate-300">
                  {screenState.ingresante.carrera} • {screenState.ingresante.semestre}
                </p>
              </div>
            )}
            <p className="text-lg md:text-2xl font-bold text-amber-300 mt-2">
              Recoja su ticket constancia. ¡Bienvenido(a) a la UNSAAC!
            </p>
          </div>
        )}
      </main>

      <footer className="px-6 py-2.5 bg-black/40 border-t border-white/10 flex items-center justify-between text-xs font-bold text-slate-400 shrink-0">
        <span>Sistema de Admisión UNSAAC • Pantalla del Ingresante</span>
        <span>Sincronización en vivo • {screenState.stationId || 'MESA-01'}</span>
      </footer>
    </div>
  );
};
