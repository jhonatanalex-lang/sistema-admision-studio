import { BiometricEnrollModal } from "../components/BiometricEnrollModal";
import React, { useState, useEffect, useRef, useMemo } from 'react';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { supabase } from '../lib/supabaseClient';
import { User, PersonalDirectorio, PersonalProceso, PersonalNecesidad, PersonalSorteo, CVModalidad, PersonalCargo } from '../types';
import { useReactToPrint } from 'react-to-print';
import { ScheduleBuilderModal } from '../components/ScheduleBuilderModal';
import { RubroAttendanceModal } from '../components/RubroAttendanceModal';
import { generateStaffNotificationHtml } from '../lib/staffEmailTemplate';
import { fetchShiftAlertsConfig, makeRubroAlertKey, setRubroShiftAlertEnabled } from '../lib/shiftAlertsService';

interface StaffManagementProps {
  user: User;
  notify: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}

const DEFAULT_CARGOS = [
  'VERIFICACIÓN DE DOCUMENTOS Y FOTOGRAFÍA',
  'RECEPCIÓN DE EXPEDIENTES DE INGRESANTES',
  'SERVICIO DE CARPETEROS',
  'SERVICIOS DIVERSOS',
  'SERVICIO DE SEGURIDAD (SOLO VARONES)',
  'SERVICIO DE LIMPIEZA DE PABELLONES Y SSHH',
  'CAMAROGRAFOS',
  'PERIFONISTA'
];

type TabConfig = 'directorio' | 'procesos' | 'sorteos';

export const StaffManagement: React.FC<StaffManagementProps> = ({ user, notify }) => {
  const [activeTab, setActiveTab] = useState<TabConfig>('directorio');
  const [loading, setLoading] = useState(false);

  // Directorio State
  const [directorio, setDirectorio] = useState<PersonalDirectorio[]>([]);
  const [enrollModalOpen, setEnrollModalOpen] = useState(false);
  const [enrollPerson, setEnrollPerson] = useState<any | null>(null);
  const [dirSearch, setDirSearch] = useState('');
  const [dirPage, setDirPage] = useState(0);
  const [dirTotalItems, setDirTotalItems] = useState(0);
  const [dirSearchTrigger, setDirSearchTrigger] = useState(0); // To trigger fetch on search button/enter
  
  const [showAddDirModal, setShowAddDirModal] = useState(false);
  const [editingDirPersonId, setEditingDirPersonId] = useState<string | null>(null);
  const [newDirPerson, setNewDirPerson] = useState({ dni: '', nombre: '', condicion: '', departamento_cargo: '', escuela_profesional: '', correo: '', telefono: '' });
  const dirFileInput = useRef<HTMLInputElement>(null);

  // Procesos State
  const [procesos, setProcesos] = useState<PersonalProceso[]>([]);
  const [modalidades, setModalidades] = useState<any[]>([]); // For selector
  const [simulacrosList, setSimulacrosList] = useState<{ id: string; nombre: string; fecha?: string }[]>([]);
  const [asociadoTipo, setAsociadoTipo] = useState<'modalidad' | 'simulacro' | 'libre'>('modalidad');
  const [newProcesoSimulacro, setNewProcesoSimulacro] = useState('');
  const [newProcesoAsociadoLibre, setNewProcesoAsociadoLibre] = useState('');
  const [selectedProceso, setSelectedProceso] = useState<PersonalProceso | null>(null);
  const [necesidades, setNecesidades] = useState<PersonalNecesidad[]>([]);
  
  // New Proceso Form
  const [showNewProceso, setShowNewProceso] = useState(false);
  const [newProcesoName, setNewProcesoName] = useState('');
  const [newProcesoModalidad, setNewProcesoModalidad] = useState('');
  const [newNecesidades, setNewNecesidades] = useState<{cargo: string, cantidad: number, isCustom?: boolean}[]>([]);

  // Cargos State
  const [dbCargos, setDbCargos] = useState<PersonalCargo[]>([]);

  // Helper de normalización para asegurar consistencia
  const normalizeCargoName = (c: string): string => {
    const raw = (c || '').replace(/\s+/g, ' ').trim().toUpperCase();
    if (raw === 'CAMAROGRAFO' || raw === 'CAMAROGRAFOS') return 'CAMAROGRAFOS';
    if (raw === 'PERIFONEO' || raw === 'PERIFONISTA') return 'PERIFONISTA';
    if (raw.includes('LIMPIEZA') && (raw.includes('HIGIÉNICO') || raw.includes('HIGIENICO') || raw.includes('PABELLÓN') || raw.includes('PABELLON') || raw.includes('SSHH'))) {
      return 'SERVICIO DE LIMPIEZA DE PABELLONES Y SSHH';
    }
    if (raw.includes('REVISIÓN Y RECEPCION') || raw.includes('REVISION Y RECEPCION') || raw.includes('RECEPCIÓN DE EXPEDIENTES') || raw.includes('RECEPCION DE EXPEDIENTES')) {
      return 'RECEPCIÓN DE EXPEDIENTES DE INGRESANTES';
    }
    if (raw.startsWith('SERVICIOS DIVERSOS')) {
      return 'SERVICIOS DIVERSOS';
    }
    if (raw.startsWith('SERVICIO DE SEGURIDAD')) {
      return 'SERVICIO DE SEGURIDAD (SOLO VARONES)';
    }
    return raw;
  };

  // Sorteos State
  const [sorteos, setSorteos] = useState<PersonalSorteo[]>([]);
  const [selectedSorteoProceso, setSelectedSorteoProceso] = useState<string>('');
  const [isImportSorteosModalOpen, setIsImportSorteosModalOpen] = useState(false);
  const sortFileInput = useRef<HTMLInputElement>(null);

  // Catálogo unificado disponible para este proceso (Cargos permanentes + Necesidades registradas + Sorteados)
  const availableProcessCargos = useMemo(() => {
      const set = new Set<string>();
      necesidades.forEach(n => { if (n.cargo) set.add(normalizeCargoName(n.cargo)); });
      sorteos.forEach(s => { if (s.cargo) set.add(normalizeCargoName(s.cargo)); });
      dbCargos.forEach(c => { if (c.nombre) set.add(normalizeCargoName(c.nombre)); });
      return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [dbCargos, necesidades, sorteos]);

  // Schedule Builder State
  const [scheduleBuilderOpen, setScheduleBuilderOpen] = useState(false);
  const [scheduleBuilderCargo, setScheduleBuilderCargo] = useState('');
  const [scheduleBuilderProcesoName, setScheduleBuilderProcesoName] = useState('');
  const [scheduleBuilderUsers, setScheduleBuilderUsers] = useState<any[]>([]);

  // Rubro Attendance State
  const [rubroAttendanceOpen, setRubroAttendanceOpen] = useState(false);
  const [rubroAttendanceCargo, setRubroAttendanceCargo] = useState('');
  const [rubroAttendanceProcesoName, setRubroAttendanceProcesoName] = useState('');
  const [rubroAttendanceSorteos, setRubroAttendanceSorteos] = useState<PersonalSorteo[]>([]);

  // Shift Cron Alert Toggle State (ON/OFF per proceso+cargo)
  const [enabledAlertRubros, setEnabledAlertRubros] = useState<Record<string, boolean>>({});
  const [togglingAlertKey, setTogglingAlertKey] = useState<string | null>(null);

  // -> New states for Edit Necesidades and Sorteo Manual/Filters
  const [isEditingNecesidades, setIsEditingNecesidades] = useState(false);
  const [editNecesidadesRows, setEditNecesidadesRows] = useState<{id?: string, cargo: string, cantidad: number, isCustom?: boolean}[]>([]);

  const [showAddSorteo, setShowAddSorteo] = useState(false);
  const [newSorteo, setNewSorteo] = useState({ dni: '', nombres: '', cargo: '', condicion_sorteo: 'Titular', email_personal: '', telefono: '' });
  
  // Autocomplete states
  const [dirSearchResults, setDirSearchResults] = useState<PersonalDirectorio[]>([]);
  const [showDirSearch, setShowDirSearch] = useState(false);

  // Modal de Consulta de DNI Nuevo (Directorio local -> Historial -> RENIEC / APIsPERU)
  const [showDniLookupModal, setShowDniLookupModal] = useState(false);
  const [dniLookupTarget, setDniLookupTarget] = useState<'sorteo' | 'directorio'>('sorteo');
  const [dniLookupInput, setDniLookupInput] = useState('');
  const [dniLookupLoading, setDniLookupLoading] = useState(false);
  const [dniLookupError, setDniLookupError] = useState('');
  const [dniLookupSaveToDir, setDniLookupSaveToDir] = useState(true);
  const [dniLookupCondicion, setDniLookupCondicion] = useState('EXTERNO');
  const [dniLookupArea, setDniLookupArea] = useState('');
  const [dniLookupResult, setDniLookupResult] = useState<{
    dni: string;
    nombre: string;
    source: 'directorio' | 'historial' | 'apisperu';
    email?: string;
    telefono?: string;
    area?: string;
    condicion?: string;
  } | null>(null);

  const [sorteoFilters, setSorteoFilters] = useState<{
    search: string;
    cargos: string[];
    condicion: string;
    estado: string;
    huella: string;
  }>({ search: '', cargos: [], condicion: '', estado: '', huella: '' });
  const [showCargoFilterDropdown, setShowCargoFilterDropdown] = useState(false);
  const [cargoFilterSearch, setCargoFilterSearch] = useState('');
  const cargoDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showCargoFilterDropdown) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (cargoDropdownRef.current && !cargoDropdownRef.current.contains(e.target as Node)) {
        setShowCargoFilterDropdown(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowCargoFilterDropdown(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showCargoFilterDropdown]);

  // WhatsApp Notification State
  const [showWhatsAppModal, setShowWhatsAppModal] = useState(false);
  const [whatsAppTemplate, setWhatsAppTemplate] = useState('');
  const [whatsAppFechaLimite, setWhatsAppFechaLimite] = useState('');
  const [whatsAppFechaExamen, setWhatsAppFechaExamen] = useState('');
  const [whatsAppCurrentIdx, setWhatsAppCurrentIdx] = useState(0);

  // Email Notification Modal State
  const [showEmailModal, setShowEmailModal] = useState(false);
  const [emailTemplate, setEmailTemplate] = useState('');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailFechaLimite, setEmailFechaLimite] = useState('');
  const [emailFechaExamen, setEmailFechaExamen] = useState('');
  const [emailProgress, setEmailProgress] = useState<{ current: number, sent: number, failed: number, total: number, message: string } | null>(null);
  const cancelEmailRef = useRef(false);
  const [emailModalTab, setEmailModalTab] = useState<'form' | 'preview'>('form');

  // Communication Modal State
  const [showCommModal, setShowCommModal] = useState(false);
  const [commSubject, setCommSubject] = useState('');
  const [commMessage, setCommMessage] = useState('');
  const [commAttachments, setCommAttachments] = useState<{filename: string, content: string}[]>([]);

  // Reject Modal State
  const [showRejectModal, setShowRejectModal] = useState<{ isOpen: boolean; sorteoId: string | null }>({ isOpen: false, sorteoId: null });
  const [rejectReason, setRejectReason] = useState('');
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [showConfirmProgress, setShowConfirmProgress] = useState(false);
  const [isProgressMinimized, setIsProgressMinimized] = useState(false);
  const [pinnedCargo, setPinnedCargo] = useState<string>('');
  const [showShareTrackingModal, setShowShareTrackingModal] = useState(false);
  const [shareSelectedCargos, setShareSelectedCargos] = useState<string[]>([]);
  const [shareExpiryPreset, setShareExpiryPreset] = useState<'24h' | '48h' | '7d' | 'custom' | 'never'>('48h');
  const [shareCustomExpiry, setShareCustomExpiry] = useState('');
  const [shareTitle, setShareTitle] = useState('');
  const [trackingLinksList, setTrackingLinksList] = useState<any[]>([]);
  const [loadingTrackingLinks, setLoadingTrackingLinks] = useState(false);
  const [creatingTrackingLink, setCreatingTrackingLink] = useState(false);
  const [showNotifyMenu, setShowNotifyMenu] = useState(false);
  const [showActionsMenu, setShowActionsMenu] = useState(false);
  const notifyMenuRef = useRef<HTMLDivElement>(null);
  const actionsMenuRef = useRef<HTMLDivElement>(null);
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);

  useEffect(() => {
    setShowConfirmProgress(false);
    setIsProgressMinimized(false);
    setSorteoFilters(prev => ({ ...prev, cargos: [] }));
    if (selectedSorteoProceso) {
      try {
        setPinnedCargo(localStorage.getItem(`pinned_cargo_${selectedSorteoProceso}`) || '');
      } catch {
        setPinnedCargo('');
      }
    } else {
      setPinnedCargo('');
    }
  }, [selectedSorteoProceso]);

  const togglePinCargo = (cargoName: string) => {
    setPinnedCargo(prev => {
      const next = prev === cargoName ? '' : cargoName;
      if (selectedSorteoProceso) {
        try {
          if (next) localStorage.setItem(`pinned_cargo_${selectedSorteoProceso}`, next);
          else localStorage.removeItem(`pinned_cargo_${selectedSorteoProceso}`);
        } catch { /* ignore storage errors */ }
      }
      return next;
    });
  };

  const buildTrackingPublicUrl = (token: string) => {
    return `${window.location.origin}/#/seguimiento-personal?token=${encodeURIComponent(token)}`;
  };

  const fetchTrackingLinks = async (procesoId: string) => {
    if (!procesoId) return;
    setLoadingTrackingLinks(true);
    try {
      const { data, error } = await supabase
        .from('personal_tracking_links')
        .select('*')
        .eq('proceso_id', procesoId)
        .order('created_at', { ascending: false });
      if (!error && data) {
        setTrackingLinksList(data);
      }
    } catch {
      /* ignore if table not created yet */
    } finally {
      setLoadingTrackingLinks(false);
    }
  };

  const openShareTrackingModal = () => {
    const defaultCargos = pinnedCargo
      ? [pinnedCargo]
      : sorteoDashboardStats.length > 0
        ? [sorteoDashboardStats[0].cargo]
        : [];
    setShareSelectedCargos(defaultCargos);
    setShareExpiryPreset('48h');
    setShareCustomExpiry('');
    setShareTitle('');
    setShowShareTrackingModal(true);
    if (selectedSorteoProceso) {
      fetchTrackingLinks(selectedSorteoProceso);
    }
  };

  const createTrackingLink = async () => {
    if (!selectedSorteoProceso) return;
    if (shareSelectedCargos.length === 0) {
      notify('Selecciona al menos un rubro para compartir.', 'warning');
      return;
    }
    let expiresAt: string | null = null;
    const now = Date.now();
    if (shareExpiryPreset === '24h') expiresAt = new Date(now + 24 * 3600 * 1000).toISOString();
    else if (shareExpiryPreset === '48h') expiresAt = new Date(now + 48 * 3600 * 1000).toISOString();
    else if (shareExpiryPreset === '7d') expiresAt = new Date(now + 7 * 24 * 3600 * 1000).toISOString();
    else if (shareExpiryPreset === 'custom') {
      if (!shareCustomExpiry) {
        notify('Selecciona la fecha y hora límite de vigencia.', 'warning');
        return;
      }
      expiresAt = new Date(shareCustomExpiry).toISOString();
    }

    setCreatingTrackingLink(true);
    try {
      const token =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID().replace(/-/g, '')
          : Math.random().toString(36).slice(2) + Date.now().toString(36);

      const { data, error } = await supabase
        .from('personal_tracking_links')
        .insert([{
          token,
          proceso_id: selectedSorteoProceso,
          cargos: shareSelectedCargos,
          titulo: shareTitle.trim() || null,
          activo: true,
          expires_at: expiresAt,
          created_by: user?.name || 'Sistema'
        }])
        .select()
        .single();

      if (error) throw error;

      const url = buildTrackingPublicUrl(token);
      try {
        await navigator.clipboard.writeText(url);
        notify('Enlace generado y copiado al portapapeles.', 'success');
      } catch {
        notify('Enlace generado correctamente.', 'success');
      }
      if (data) setTrackingLinksList(prev => [data, ...prev]);
    } catch (err: any) {
      notify(err?.message || 'Error al generar enlace. Verifica que la tabla personal_tracking_links exista en Supabase.', 'error');
    } finally {
      setCreatingTrackingLink(false);
    }
  };

  const toggleTrackingLinkActive = async (linkId: string, currentActive: boolean) => {
    try {
      const { error } = await supabase
        .from('personal_tracking_links')
        .update({ activo: !currentActive })
        .eq('id', linkId);
      if (error) throw error;
      setTrackingLinksList(prev => prev.map(l => (l.id === linkId ? { ...l, activo: !currentActive } : l)));
      notify(!currentActive ? 'Enlace reactivado.' : 'Enlace desactivado.', 'info');
    } catch (err: any) {
      notify(err?.message || 'Error al actualizar enlace', 'error');
    }
  };

  useEffect(() => {
    if (!showNotifyMenu && !showActionsMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (notifyMenuRef.current && !notifyMenuRef.current.contains(e.target as Node)) {
        setShowNotifyMenu(false);
      }
      if (actionsMenuRef.current && !actionsMenuRef.current.contains(e.target as Node)) {
        setShowActionsMenu(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowNotifyMenu(false);
        setShowActionsMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showNotifyMenu, showActionsMenu]);

  // Print Ref
  const printSorteosRef = useRef<HTMLDivElement>(null);
  const handlePrintSorteos = useReactToPrint({
      contentRef: printSorteosRef,
      documentTitle: 'Reporte_Personal_Sorteado',
      pageStyle: `
        @page { size: A4 portrait; margin: 12mm 10mm; }
        @media print {
          html, body {
            color-scheme: light !important;
            background-color: #ffffff !important;
            background: #ffffff !important;
            color: #0f172a !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
            margin: 0 !important;
            padding: 0 !important;
          }
          * {
            color-scheme: light !important;
          }
        }
      `
  });

  const handleGeneratePDF = () => {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const procesoNombre = procesos.find(p => p.id === selectedSorteoProceso)?.nombre || 'Proceso de Admisión';

    // Header formal UNSAAC
    doc.setFontSize(13);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42); // slate-900
    doc.text('REPORTE DE SORTEOS Y PERSONAL ASIGNADO', 14, 15);

    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(71, 85, 105); // slate-600
    doc.text(`Proceso: ${procesoNombre}`, 14, 21);
    doc.text(`Total Listados: ${filteredSorteos.length} personas | Emisión: ${new Date().toLocaleString('es-PE')}`, 14, 26);

    const headers = [['N°', 'DNI', 'Nombres y Apellidos', 'Condición', 'Cargo Asignado', 'Teléfono / Correo', 'Estado']];
    const rows = filteredSorteos.map((s, idx) => [
      idx + 1,
      s.dni || '-',
      s.nombres || '-',
      s.condicion_sorteo || '-',
      s.cargo || '-',
      `${s.telefono || '-'}\n${s.email_personal || ''}`.trim(),
      s.estado_confirmacion || '-'
    ]);

    autoTable(doc, {
      head: headers,
      body: rows,
      startY: 30,
      theme: 'grid',
      styles: {
        fontSize: 8,
        cellPadding: 2.5,
        textColor: [15, 23, 42],
        fillColor: [255, 255, 255],
        lineColor: [203, 213, 225],
        lineWidth: 0.1,
        font: 'helvetica'
      },
      headStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        fontSize: 8,
        halign: 'left'
      },
      columnStyles: {
        0: { halign: 'center', cellWidth: 10 },
        1: { cellWidth: 20 },
        2: { cellWidth: 50, fontStyle: 'bold' },
        3: { cellWidth: 24 },
        4: { cellWidth: 38 },
        5: { cellWidth: 30, fontSize: 7.5 },
        6: { cellWidth: 20, halign: 'center' }
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252]
      },
      margin: { top: 30, left: 10, right: 10, bottom: 15 },
      didDrawPage: (data) => {
        const pageCount = (doc as any).internal.getNumberOfPages();
        doc.setFontSize(8);
        doc.setTextColor(148, 163, 184);
        doc.text(
          `Página ${data.pageNumber} de ${pageCount}`,
          doc.internal.pageSize.getWidth() / 2,
          doc.internal.pageSize.getHeight() - 8,
          { align: 'center' }
        );
      }
    });

    const safeFilename = `Reporte_Personal_Sorteado_${procesoNombre.replace(/\s+/g, '_').substring(0, 30)}.pdf`;
    doc.save(safeFilename);
    setIsReportModalOpen(false);
    if (notify) {
      notify('Reporte en PDF generado y descargado exitosamente.', 'success');
    }
  };

  const handleGenerateExcel = async () => {
      const normalizeDni = (d?: string | null) => String(d || '').trim().replace(/\D/g, '').padStart(8, '0');
      const uniqueDnis = Array.from(new Set(filteredSorteos.map(s => normalizeDni(s.dni)).filter(Boolean)));
      const dirMap = new Map<string, { condicion?: string; categoria_regimen?: string; departamento_cargo?: string; escuela_profesional?: string }>();

      if (uniqueDnis.length > 0) {
          const chunkSize = 200;
          for (let i = 0; i < uniqueDnis.length; i += chunkSize) {
              const chunk = uniqueDnis.slice(i, i + chunkSize);
              const { data: dirRows } = await supabase
                  .from('personal_directorio')
                  .select('dni, condicion, categoria_regimen, departamento_cargo, escuela_profesional')
                  .in('dni', chunk);
              if (dirRows) {
                  dirRows.forEach((d: any) => {
                      const key = normalizeDni(d.dni);
                      if (key && !dirMap.has(key)) dirMap.set(key, d);
                  });
              }
          }
      }

      const data = filteredSorteos.map(s => {
          const dir = dirMap.get(normalizeDni(s.dni));
          const condicionDir = [
              dir?.condicion || '',
              dir?.categoria_regimen ? `(${dir.categoria_regimen})` : ''
          ].filter(Boolean).join(' ');
          return {
              'DNI': s.dni,
              'Nombres': s.nombres,
              'Cargo': s.cargo,
              'Condición': s.condicion_sorteo,
              'Condición (Dir.)': condicionDir,
              'Cargo / Dept': dir?.departamento_cargo || '',
              'Esc. Profesional': dir?.escuela_profesional || '',
              'Huella Asignada': s.has_fingerprint ? 'SÍ' : 'NO',
              'Estado': s.estado_confirmacion,
              'Correo': s.email_personal,
              'Teléfono': s.telefono,
          };
      });

      const worksheet = XLSX.utils.json_to_sheet(data);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, "Reporte_Personal");
      XLSX.writeFile(workbook, "Reporte_Personal_Sorteado.xlsx");
      setIsReportModalOpen(false);
  };

  useEffect(() => {
    fetchDbCargos();
    fetchSimulacros();
    if (activeTab === 'directorio') {
      fetchDirectorio();
    } else if (activeTab === 'procesos') {
      fetchProcesos();
      fetchModalidades();
      fetchSimulacros();
    } else if (activeTab === 'sorteos') {
      fetchProcesos();
    }
  }, [activeTab, dirPage, dirSearchTrigger]);

  const loadShiftAlertsConfig = async () => {
    const cfg = await fetchShiftAlertsConfig();
    const map: Record<string, boolean> = {};
    Object.entries(cfg.enabled_rubros || {}).forEach(([k, v]) => {
      if (v && v.enabled) map[k] = true;
    });
    setEnabledAlertRubros(map);
  };

  const handleToggleShiftAlert = async (cargoName: string) => {
    if (!selectedSorteoProceso) return;
    const key = makeRubroAlertKey(selectedSorteoProceso, cargoName);
    const nextEnabled = !enabledAlertRubros[key];
    const procesoNombre = procesos.find(p => p.id === selectedSorteoProceso)?.nombre || '';
    setTogglingAlertKey(key);
    try {
      const updated = await setRubroShiftAlertEnabled(selectedSorteoProceso, cargoName, nextEnabled, procesoNombre);
      const map: Record<string, boolean> = {};
      Object.entries(updated.enabled_rubros || {}).forEach(([k, v]) => {
        if (v && v.enabled) map[k] = true;
      });
      setEnabledAlertRubros(map);
      notify(
        nextEnabled
          ? `Aviso automático (20 min antes) activado para ${cargoName}.`
          : `Aviso automático pausado para ${cargoName}.`,
        nextEnabled ? 'success' : 'info'
      );
    } catch (err: any) {
      notify(`No se pudo actualizar el aviso automático: ${err.message}`, 'error');
    } finally {
      setTogglingAlertKey(null);
    }
  };

  useEffect(() => {
      if (activeTab === 'sorteos' && selectedSorteoProceso) {
          fetchSorteos(selectedSorteoProceso);
          fetchNecesidades(selectedSorteoProceso);
          loadShiftAlertsConfig();

          // 1. Canal Realtime Dual (Broadcast instantáneo + Postgres Changes)
          const liveChannel = supabase.channel('sorteos-live-tracking')
              .on('broadcast', { event: 'sorteo-status-changed' }, (data: any) => {
                  const p = data.payload;
                  if (p && (!p.procesoId || p.procesoId === selectedSorteoProceso)) {
                      console.log('[Realtime Broadcast] Status changed:', p);
                      // Actualización reactiva instantánea en estado local
                      setSorteos(prev => prev.map(item => item.id === p.sorteoId ? {
                          ...item,
                          estado_confirmacion: p.estado,
                          motivo_rechazo: p.motivo !== undefined ? p.motivo : item.motivo_rechazo
                      } : item));

                      // Notificación visual al operador
                      if (p.estado === 'Confirmado') {
                          notify(`🟢 ${p.nombres || 'Personal'} CONFIRMÓ su asistencia (${p.cargo || ''})`, 'success');
                      } else if (p.estado === 'Rechazado') {
                          notify(`🔴 ${p.nombres || 'Personal'} DECLINÓ su participación${p.motivo ? `: ${p.motivo}` : ''}`, 'warning');
                      }

                      // Re-sincronizar silenciosamente para asegurar consistencia total de necesidades y contadores
                      fetchSorteos(selectedSorteoProceso, true);
                  }
              })
              .on('postgres_changes', 
                  { event: '*', schema: 'public', table: 'personal_sorteos', filter: `proceso_id=eq.${selectedSorteoProceso}` }, 
                  (payload) => {
                      console.log('[Realtime Postgres] Change received:', payload);
                      fetchSorteos(selectedSorteoProceso, true);
                  }
              )
              .subscribe();

          // 2. Respaldo ligero solo cada 5 minutos y únicamente si la pestaña está visible (evita consumo excesivo de cuota Supabase; Realtime ya actualiza al instante)
          const pollInterval = setInterval(() => {
              if (typeof document === 'undefined' || document.visibilityState === 'visible') {
                  fetchSorteos(selectedSorteoProceso, true);
              }
          }, 5 * 60 * 1000);

          return () => {
              supabase.removeChannel(liveChannel);
              clearInterval(pollInterval);
          };
      }
  }, [selectedSorteoProceso, activeTab]);

  const fetchDirectorio = async () => {
    setLoading(true);
    const from = dirPage * 100;
    const to = from + 99;
    
    let query = supabase.from('personal_directorio').select('*', { count: 'exact' });
    
    if (dirSearch.trim()) {
        const term = `%${dirSearch.trim().toUpperCase()}%`;
        query = query.or(`nombre.ilike.${term},dni.ilike.${term}`);
    }
    
    const { data, error, count } = await query.order('nombre', { ascending: true }).range(from, to);
    
    if (!error && data) {
        // Obtenemos los DNIs limpios de esta página para verificar si tienen huella
        const dnis = data.map(d => (d.dni ? String(d.dni).trim() : '')).filter(Boolean);
        let enrolledDnis = new Set<string>();
        
        if (dnis.length > 0) {
            const { data: fingerprints } = await supabase
                .from('fingerprint_templates')
                .select('dni')
                .in('dni', dnis);
                
            if (fingerprints) {
                fingerprints.forEach(f => {
                    if (f.dni) enrolledDnis.add(String(f.dni).trim());
                });
            }
        }

        const dataWithFingerprintInfo = data.map(d => ({
            ...d,
            has_fingerprint: enrolledDnis.has(d.dni ? String(d.dni).trim() : '')
        }));

        setDirectorio(dataWithFingerprintInfo);
        if (count !== null) setDirTotalItems(count);
    }
    setLoading(false);
  };

  const handleSearchDirectorio = () => {
    setDirPage(0);
    setDirSearchTrigger(prev => prev + 1);
  };

  const handleEditDirPerson = (person: PersonalDirectorio) => {
    setEditingDirPersonId(person.id);
    setNewDirPerson({
      dni: person.dni || '',
      nombre: person.nombre || '',
      condicion: person.condicion || '',
      departamento_cargo: person.departamento_cargo || '',
      escuela_profesional: person.escuela_profesional || '',
      correo: person.correo || '',
      telefono: person.telefono || ''
    });
    setShowAddDirModal(true);
  };

  const handleSaveAddDirPerson = async () => {
    if (!newDirPerson.dni || !newDirPerson.nombre) {
        notify('Debe ingresar al menos DNI y Apellidos Nombres', 'warning'); return;
    }
    setLoading(true);
    try {
        const payload = {
            dni: newDirPerson.dni,
            nombre: newDirPerson.nombre.toUpperCase(),
            condicion: newDirPerson.condicion,
            departamento_cargo: newDirPerson.departamento_cargo,
            escuela_profesional: newDirPerson.escuela_profesional,
            correo: newDirPerson.correo,
            telefono: newDirPerson.telefono
        };
        
        if (editingDirPersonId) {
            const { error } = await supabase.from('personal_directorio').update(payload).eq('id', editingDirPersonId);
            if (error) throw error;
            notify('Datos actualizados exitosamente.', 'success');
        } else {
            const { error } = await supabase.from('personal_directorio').insert([payload]);
            if (error) throw error;
            notify('Personal añadido al directorio exitosamente.', 'success');
        }
        
        setShowAddDirModal(false);
        setEditingDirPersonId(null);
        setNewDirPerson({ dni: '', nombre: '', condicion: '', departamento_cargo: '', escuela_profesional: '', correo: '', telefono: '' });
        fetchDirectorio();
    } catch(err: any) {
        notify(err.message, 'error');
    } finally {
        setLoading(false);
    }
  };

  const fetchDbCargos = async () => {
    const { data, error } = await supabase.from('personal_cargos').select('*').order('nombre');
    if (!error && data) setDbCargos(data);
  };

  const fetchProcesos = async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from('personal_procesos')
      .select('*, cv_modalidades(id, nombre), simulacros(id, nombre, fecha)')
      .order('created_at', { ascending: false });
    
    if (error) {
        console.error("Error al obtener procesos:", error);
        notify("Error al cargar procesos. Revisa si falta la llave foránea en Supabase.", "error");
    }

    if (!error && data) {
         const formattedData = data.map(d => ({
             ...d,
             modalidad: Array.isArray(d.cv_modalidades) ? d.cv_modalidades[0] : d.cv_modalidades,
             simulacro: Array.isArray(d.simulacros) ? d.simulacros[0] : d.simulacros
         }));
         setProcesos(formattedData as any[]);
    }
    setLoading(false);
  };

  const fetchSimulacros = async () => {
    try {
      const { data, error } = await supabase
        .from('simulacros')
        .select('id, nombre, fecha')
        .order('created_at', { ascending: false });
      if (!error && data) setSimulacrosList(data);
    } catch (e) {
      console.warn("No se pudo cargar tabla simulacros:", e);
    }
  };

  const fetchModalidades = async () => {
    const { data, error } = await supabase.from('cv_modalidades').select('id, nombre, cv_cuadros_anuales!inner(anio, estado)').eq('cv_cuadros_anuales.estado', 'Aprobado');
    // Fetch currently active (or recent) modalities via query join
    if (!error && data) {
        setModalidades(data);
    }
  };

  const fetchNecesidades = async (procesoId: string) => {
    setLoading(true);
    const { data, error } = await supabase.from('personal_necesidades').select('*').eq('proceso_id', procesoId);
    if (!error && data) setNecesidades(data);
    setLoading(false);
  }

  const fetchSorteos = async (procesoId: string, silent = false) => {
      if (!silent) setLoading(true);
      const { data, error } = await supabase.from('personal_sorteos').select('*').eq('proceso_id', procesoId);
      if (!error && data) {
          const dnis = Array.from(new Set(data.map(d => (d.dni ? String(d.dni).trim() : '')).filter(Boolean)));
          const enrolledDnis = new Set<string>();

          if (dnis.length > 0) {
              const chunkSize = 200;
              for (let i = 0; i < dnis.length; i += chunkSize) {
                  const chunk = dnis.slice(i, i + chunkSize);
                  const { data: fingerprints, error: fpErr } = await supabase
                      .from('fingerprint_templates')
                      .select('dni')
                      .in('dni', chunk);
                  if (!fpErr && fingerprints) {
                      fingerprints.forEach(f => {
                          if (f.dni) enrolledDnis.add(String(f.dni).trim());
                      });
                  }
              }
          }

          const dataWithFingerprints = data.map(d => ({
              ...d,
              has_fingerprint: enrolledDnis.has(d.dni ? String(d.dni).trim() : '')
          }));

          setSorteos(dataWithFingerprints);
      }
      if (!silent) setLoading(false);
  }

  // == Directorio Functions ==
  const handleDirectorioUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLoading(true);
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: async (results) => {
        try {
          const validRecords = results.data.map((row: any) => ({
            cod_trab: row['COD. TRAB.'] || row['COD. TRAB'] || row['cod_trab'] || '',
            dni: row['DNI'] || row['dni'] || '',
            nombre: row['NOMBRE'] || row['NOMBRES'] || row['nombre'] || '',
            condicion: row['CONDICION'] || row['condicion'] || '',
            categoria_regimen: row['CATEGORIA REGIMEN / GRUPO NIVEL'] || row['CATEGORIA'] || '',
            facultad_dependencia: row['FACULTAD / DEPENDENCIA'] || row['FACULTAD'] || '',
            departamento_cargo: row['DEPARTAMENTO / CARGO'] || row['DEPARTAMENTO'] || '',
            escuela_profesional: row['ESCUELA PROFESIONAL'] || row['ESCUELA'] || ''
          })).filter(r => r.dni && r.nombre);

          if (validRecords.length === 0) {
              notify('No se encontraron registros válidos (debe tener DNI y NOMBRE)', 'error');
              setLoading(false);
              return;
          }

          // Insert or upsert
          // Note: using insert. A robust mechanism might upsert by DNI if constraint exists,
          // but for now we just insert or update via direct JS check.
          // Simplest is to just insert. I will use standard insert.
          const { error } = await supabase.from('personal_directorio').insert(validRecords);
          if (error) {
              throw error;
          }
          notify(`Importados ${validRecords.length} registros exitosamente.`);
          fetchDirectorio();
        } catch (err: any) {
             notify(err.message || 'Error en importación', 'error');
        } finally {
            setLoading(false);
            if (dirFileInput.current) dirFileInput.current.value = '';
        }
      }
    });
  };

  // == Procesos Functions ==
  const handleEditNecesidades = () => {
      setEditNecesidadesRows(necesidades.map(n => ({ 
          id: n.id, 
          cargo: n.cargo, 
          cantidad: n.cantidad_requerida,
          isCustom: !dbCargos.some(c => normalizeCargoName(c.nombre) === normalizeCargoName(n.cargo))
      })));
      setIsEditingNecesidades(true);
  }

  const handleSaveEditedNecesidades = async () => {
      if (!selectedProceso) return;
      setLoading(true);
      try {
          const { error: delError } = await supabase.from('personal_necesidades').delete().eq('proceso_id', selectedProceso.id);
          if (delError) throw delError;

          const necToInsert = editNecesidadesRows
              .filter(n => n.cargo && n.cargo.trim() && n.cantidad > 0)
              .map(n => ({
                  proceso_id: selectedProceso.id,
                  cargo: normalizeCargoName(n.cargo),
                  cantidad_requerida: n.cantidad
              }));

          if (necToInsert.length > 0) {
              const { error: insError } = await supabase.from('personal_necesidades').insert(necToInsert);
              if (insError) throw insError;
          }

          notify('Cuadro de necesidades actualizado', 'success');
          setIsEditingNecesidades(false);
          fetchNecesidades(selectedProceso.id);
      } catch(err:any) {
          notify(err.message, 'error');
      } finally {
          setLoading(false);
      }
  }

  const handleAddNecesidadRow = (isCustom = false) => {
      setNewNecesidades([...newNecesidades, { 
          cargo: isCustom ? '' : (availableProcessCargos[0] || (dbCargos.length > 0 ? dbCargos[0].nombre : '')), 
          cantidad: 0,
          isCustom 
      }]);
  }

  const handleUpdateNecesidad = (idx: number, field: string, value: any) => {
      const updated = [...newNecesidades];
      updated[idx] = { ...updated[idx], [field]: value };
      setNewNecesidades(updated);
  }

  const handleDeleteNecesidad = (idx: number) => {
      const updated = newNecesidades.filter((_, i) => i !== idx);
      setNewNecesidades(updated);
  }

  const handleSaveProceso = async () => {
      if (!newProcesoName.trim()) {
          notify('Por favor, ingresa el nombre del proceso.', 'warning');
          return;
      }
      if (asociadoTipo === 'modalidad' && !newProcesoModalidad) {
          notify('Por favor, selecciona una modalidad oficial del catálogo.', 'warning');
          return;
      }
      if (asociadoTipo === 'simulacro' && !newProcesoSimulacro) {
          notify('Por favor, selecciona un simulacro existente.', 'warning');
          return;
      }
      if (asociadoTipo === 'libre' && !newProcesoAsociadoLibre.trim()) {
          notify('Por favor, escribe la denominación del evento operativo.', 'warning');
          return;
      }

      setLoading(true);
      try {
          const insertPayload: any = {
              nombre: newProcesoName.trim().toUpperCase(),
              estado: 'Borrador'
          };

          if (asociadoTipo === 'modalidad') {
              insertPayload.modalidad_id = newProcesoModalidad;
              insertPayload.simulacro_id = null;
              insertPayload.asociado_custom = null;
          } else if (asociadoTipo === 'simulacro') {
              insertPayload.modalidad_id = null;
              insertPayload.simulacro_id = newProcesoSimulacro;
              insertPayload.asociado_custom = null;
          } else {
              insertPayload.modalidad_id = null;
              insertPayload.simulacro_id = null;
              insertPayload.asociado_custom = newProcesoAsociadoLibre.trim().toUpperCase();
          }

          const { data: proceso, error: procError } = await supabase.from('personal_procesos')
              .insert([insertPayload])
              .select()
              .single();

          if (procError) throw procError;

          const validNec = newNecesidades
              .filter(n => n.cargo && n.cargo.trim() && n.cantidad > 0)
              .map(n => ({
                  proceso_id: proceso.id,
                  cargo: normalizeCargoName(n.cargo),
                  cantidad_requerida: n.cantidad
              }));

          if (validNec.length > 0) {
              const { error: necError } = await supabase.from('personal_necesidades').insert(validNec);
              if (necError) throw necError;
          }
          
          notify('Proceso y requerimientos guardados correctamente.', 'success');
          setShowNewProceso(false);
          setNewProcesoName('');
          setNewProcesoModalidad('');
          setNewProcesoSimulacro('');
          setNewProcesoAsociadoLibre('');
          setNewNecesidades([]);
          setAsociadoTipo('modalidad');
          fetchProcesos();
      } catch (err: any) {
          notify(err.message, 'error');
      } finally {
          setLoading(false);
      }
  }

  const showProcesoDetails = (proceso: PersonalProceso) => {
      setSelectedProceso(proceso);
      setIsEditingNecesidades(false);
      fetchNecesidades(proceso.id);
  }

  // == Sorteos Functions ==
  const handleSorteoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedSorteoProceso) return;
    setLoading(true);
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: async (results) => {
        try {
          const rawRecords = results.data as any[];
          const validRecords = rawRecords.map((row: any) => {
            const rawCargo = row['cargo'] || row['CARGO'] || '';
            const rawDni = row['dni'] || row['DNI'] || '';
            const rawNombres = row['nombres'] || row['NOMBRES'] || '';
            const rawSorteado = row['sorteado'] || row['SORTEADO'] || 'Suplente';
            const rawEmail = row['emailpersonal'] || row['EMAILPERSONAL'] || row['email'] || row['correo'] || '';
            const rawTel = row['telefono'] || row['TELEFONO'] || '';

            let cleanDni = String(rawDni).trim().replace(/\D/g, '');
            if (cleanDni.length > 0 && cleanDni.length < 8) {
              cleanDni = cleanDni.padStart(8, '0');
            }

            return {
              proceso_id: selectedSorteoProceso,
              cargo: normalizeCargoName(rawCargo),
              dni: cleanDni,
              nombres: String(rawNombres).trim().toUpperCase(),
              condicion_sorteo: String(rawSorteado).trim().toLowerCase().includes('titu') ? 'Titular' : 'Suplente',
              email_personal: String(rawEmail).trim(),
              telefono: String(rawTel).trim(),
              estado_confirmacion: 'Pendiente'
            };
          }).filter(r => r.dni && r.nombres && r.cargo);

          if (validRecords.length === 0) {
              notify('No se encontraron registros válidos en el CSV (debe contener CARGO, DNI y NOMBRES).', 'error');
              setLoading(false);
              return;
          }

          // 1. Deduplicar internamente en el CSV por DNI
          const seenCsvDnis = new Set<string>();
          const dedupedCsvRecords: any[] = [];
          for (const r of validRecords) {
              if (!seenCsvDnis.has(r.dni)) {
                  seenCsvDnis.add(r.dni);
                  dedupedCsvRecords.push(r);
              }
          }

          // 2. Consultar DNIs que ya están sorteados en este proceso para no duplicar
          const { data: existingSorteosData } = await supabase
              .from('personal_sorteos')
              .select('dni')
              .eq('proceso_id', selectedSorteoProceso);

          const existingDniSet = new Set((existingSorteosData || []).map((s: any) => s.dni));
          const newRecordsToInsert = dedupedCsvRecords.filter(r => !existingDniSet.has(r.dni));
          const omittedCount = validRecords.length - newRecordsToInsert.length;

          if (newRecordsToInsert.length === 0) {
              notify(`Todos los registros (${validRecords.length}) ya se encuentran registrados en este proceso. No se crearon duplicados.`, 'info');
              setLoading(false);
              if (sortFileInput.current) sortFileInput.current.value = '';
              return;
          }

          // Auto-registro inteligente de cargos no contemplados previamente en el proceso
          const { data: currentNec } = await supabase
              .from('personal_necesidades')
              .select('*')
              .eq('proceso_id', selectedSorteoProceso);
          
          const existingMap = new Map<string, any>();
          (currentNec || []).forEach(n => existingMap.set(normalizeCargoName(n.cargo), n));

          // Agrupar titulares por cargo para cantidad base
          const titularesCountByCargo = new Map<string, number>();
          newRecordsToInsert.forEach(r => {
              if (r.condicion_sorteo === 'Titular') {
                  titularesCountByCargo.set(r.cargo, (titularesCountByCargo.get(r.cargo) || 0) + 1);
              }
          });

          const uniqueCargosInCSV = Array.from(new Set(newRecordsToInsert.map(r => r.cargo)));
          const missingCargos = uniqueCargosInCSV.filter(c => !existingMap.has(c));

          let newCargosAdded = 0;
          if (missingCargos.length > 0) {
              const necToInsert = missingCargos.map(cargoName => ({
                  proceso_id: selectedSorteoProceso,
                  cargo: cargoName,
                  cantidad_requerida: Math.max(1, titularesCountByCargo.get(cargoName) || 1)
              }));
              const { error: necInsErr } = await supabase.from('personal_necesidades').insert(necToInsert);
              if (!necInsErr) newCargosAdded = necToInsert.length;
          }

          const { error } = await supabase.from('personal_sorteos').insert(newRecordsToInsert);
          if (error) throw error;
          
          // Sincronizar directorio
          const recordsToSync = newRecordsToInsert.filter(r => r.email_personal || r.telefono);
          if (recordsToSync.length > 0) {
              const syncPromises = recordsToSync.map(r => {
                  const updateData: any = {};
                  if (r.email_personal) updateData.correo = r.email_personal;
                  if (r.telefono) updateData.telefono = r.telefono;
                  return supabase.from('personal_directorio').update(updateData).eq('dni', r.dni);
              });
              await Promise.allSettled(syncPromises);
          }

          let msg = `Importados ${newRecordsToInsert.length} sorteados nuevos exitosamente.`;
          if (omittedCount > 0) {
              msg += ` (Se omitieron ${omittedCount} registros duplicados o ya existentes en este proceso).`;
          }
          if (newCargosAdded > 0) {
              msg += ` Se incorporaron ${newCargosAdded} cargo(s) nuevo(s) al cuadro de necesidades.`;
          }
          notify(msg, 'success');
          
          fetchSorteos(selectedSorteoProceso);
          fetchNecesidades(selectedSorteoProceso);
        } catch (err: any) {
             notify(err.message, 'error');
        } finally {
            setLoading(false);
            if (sortFileInput.current) sortFileInput.current.value = '';
        }
      }
    });
  };

  const handleDownloadSorteosTemplate = () => {
    const templateData = [
      {
        CARGO: 'DOCENTE DE AULA',
        DNI: '12345678',
        NOMBRES: 'JUAN PEREZ',
        SORTEADO: 'Titular',
        EMAILPERSONAL: 'juan@example.com',
        TELEFONO: '987654321'
      }
    ];
    const csv = Papa.unparse(templateData, { delimiter: ';' });
    const blob = new Blob([new Uint8Array([0xEF, 0xBB, 0xBF]), csv], { type: 'text/csv;charset=utf-8;' }); // Add BOM
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', 'Plantilla_Sorteos.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

// Removed old notifyAllSorteados

  const confirmParticipant = async (sorteoId: string, newState: 'Confirmado' | 'Rechazado' | 'Pendiente', motivo?: string) => {
      try {
          if (newState === 'Rechazado' && motivo === undefined) {
              setRejectReason('');
              setShowRejectModal({ isOpen: true, sorteoId });
              return;
          }
          
          const updateData: any = { estado_confirmacion: newState };
          if (newState === 'Rechazado') {
              updateData.motivo_rechazo = motivo || null;
          }

          // Optimistic update
          setSorteos(prev => prev.map(s => s.id === sorteoId ? { ...s, ...updateData } : s));

          if (newState === 'Rechazado') {
              setShowRejectModal({ isOpen: false, sorteoId: null });
              notify('Participación rechazada exitosamente', 'success');
          } else {
             notify(`Estado cambiado a ${newState}`, 'success');
          }

          const { error } = await supabase.from('personal_sorteos').update(updateData).eq('id', sorteoId);
          if (error) throw error;
          
          const s = sorteos.find(x => x.id === sorteoId);
          if (s) {
              const auditDesc = newState === 'Confirmado' 
                 ? `Confirmó manualmente la participación de ${s.nombres} para el cargo de ${s.cargo}`
                 : `Rechazó manualmente la participación de ${s.nombres} para el cargo de ${s.cargo} (Motivo: ${motivo})`;
              await supabase.from('tramite_seguimiento').insert([{
                  action_type: 'Estado',
                  description: auditDesc,
                  user_name: user?.name || 'Sistema'
              }]);

              // Difundir broadcast a los demás operadores
              try {
                  const bc = supabase.channel('sorteos-live-tracking');
                  bc.subscribe(async (st) => {
                      if (st === 'SUBSCRIBED') {
                          await bc.send({
                              type: 'broadcast',
                              event: 'sorteo-status-changed',
                              payload: {
                                  sorteoId,
                                  estado: newState,
                                  procesoId: selectedSorteoProceso,
                                  nombres: s.nombres,
                                  cargo: s.cargo,
                                  motivo
                              }
                          });
                          setTimeout(() => supabase.removeChannel(bc), 1200);
                      }
                  });
              } catch (bcErr) {
                  console.warn('Broadcast error:', bcErr);
              }
          }
          
          fetchSorteos(selectedSorteoProceso, true); // silent reload in background
      } catch(err: any) {
          notify(err.message, 'error');
          if (selectedSorteoProceso) fetchSorteos(selectedSorteoProceso); // rollback
      }
  }

  const handleSaveNewSorteo = async () => {
      if(!selectedSorteoProceso || !newSorteo.dni || !newSorteo.nombres || !newSorteo.cargo) {
          notify('Por favor completa DNI, Nombres y Cargo', 'warning'); return;
      }
      setLoading(true);
      try {
          const normCargo = normalizeCargoName(newSorteo.cargo);

          // Si el cargo no existía en necesidades de este proceso, registrarlo automáticamente
          const existsInNec = necesidades.some(n => normalizeCargoName(n.cargo) === normCargo);
          if (!existsInNec) {
              await supabase.from('personal_necesidades').insert([{
                  proceso_id: selectedSorteoProceso,
                  cargo: normCargo,
                  cantidad_requerida: newSorteo.condicion_sorteo === 'Titular' ? 1 : 0
              }]);
              fetchNecesidades(selectedSorteoProceso);
          }

          let normDni = newSorteo.dni.trim().replace(/\D/g, '');
          if (normDni.length > 0 && normDni.length < 8) {
              normDni = normDni.padStart(8, '0');
          }

          // Verificar si ya está registrado en este proceso
          const { data: existingDniCheck } = await supabase
              .from('personal_sorteos')
              .select('id')
              .eq('proceso_id', selectedSorteoProceso)
              .eq('dni', normDni)
              .maybeSingle();

          if (existingDniCheck) {
              notify(`El DNI ${normDni} ya se encuentra registrado en este proceso de sorteo.`, 'error');
              setLoading(false);
              return;
          }

          const { error } = await supabase.from('personal_sorteos').insert([{
              proceso_id: selectedSorteoProceso,
              dni: normDni,
              nombres: newSorteo.nombres.trim().toUpperCase(),
              cargo: normCargo,
              condicion_sorteo: newSorteo.condicion_sorteo,
              email_personal: newSorteo.email_personal.trim(),
              telefono: newSorteo.telefono.trim(),
              estado_confirmacion: 'Pendiente'
          }]);
          if (error) throw error;
          
          // Sincronizar correo y teléfono en la tabla directorio si existen
          if (newSorteo.email_personal || newSorteo.telefono) {
              const updateData: any = {};
              if (newSorteo.email_personal) updateData.correo = newSorteo.email_personal.trim();
              if (newSorteo.telefono) updateData.telefono = newSorteo.telefono.trim();
              
              await supabase.from('personal_directorio').update(updateData).eq('dni', newSorteo.dni.trim());
          }

          notify('Personal añadido manualmente', 'success');
          setShowAddSorteo(false);
          setNewSorteo({ dni: '', nombres: '', cargo: '', condicion_sorteo: 'Titular', email_personal: '', telefono: '' });
          fetchSorteos(selectedSorteoProceso);
      } catch(err:any) {
           notify(err.message, 'error');
      } finally {
          setLoading(false);
      }
  };

  // == Autocomplete logic flexible para Nombres o DNI ==
  const searchDirectorioAutocomplete = async (term: string) => {
      setNewSorteo(prev => ({ ...prev, nombres: term }));
      const cleanTerm = term.trim();
      if (cleanTerm.length < 2) {
          setDirSearchResults([]);
          setShowDirSearch(false);
          return;
      }

      try {
          let query = supabase.from('personal_directorio').select('*');
          
          if (/^\d+$/.test(cleanTerm)) {
              // Búsqueda numérica directa por DNI o código de trabajador
              query = query.or(`dni.ilike.%${cleanTerm}%,cod_trab.ilike.%${cleanTerm}%`);
          } else {
              // Búsqueda por palabras (permite buscar en cualquier orden sin importar guiones ni mayúsculas)
              const words = cleanTerm.split(/\s+/).filter(w => w.length >= 2);
              if (words.length > 1) {
                  for (const w of words) {
                      query = query.ilike('nombre', `%${w}%`);
                  }
              } else if (words.length === 1) {
                  query = query.or(`nombre.ilike.%${words[0]}%,dni.ilike.%${words[0]}%`);
              }
          }

          const { data } = await query.limit(25);
          if (data) {
              setDirSearchResults(data);
              setShowDirSearch(data.length > 0);
          }
      } catch (err) {
          console.error('Error buscando en directorio:', err);
      }
  };

  const handleDniInputChange = async (dniVal: string) => {
      setNewSorteo(prev => ({ ...prev, dni: dniVal }));
      const cleanDni = dniVal.trim();
      
      if (cleanDni.length >= 3) {
          try {
              const { data } = await supabase.from('personal_directorio')
                  .select('*')
                  .ilike('dni', `%${cleanDni}%`)
                  .limit(15);
              
              if (data && data.length > 0) {
                  // Si hay coincidencia exacta de 8 dígitos, autocompletar datos de inmediato
                  if (cleanDni.length === 8 && data.some(p => p.dni === cleanDni)) {
                      const exact = data.find(p => p.dni === cleanDni);
                      if (exact) {
                          handleSelectPersonForSorteo(exact);
                          return;
                      }
                  }
                  setDirSearchResults(data);
                  setShowDirSearch(true);
              } else {
                  setDirSearchResults([]);
                  setShowDirSearch(false);
              }
          } catch (err) {
              console.error('Error autocompletando DNI:', err);
          }
      } else {
          setDirSearchResults([]);
          setShowDirSearch(false);
      }
  };

  const openDniLookupModal = (target: 'sorteo' | 'directorio' = 'sorteo', prefillDni = '') => {
      const digitsOnly = String(prefillDni || '').replace(/\D/g, '').slice(0, 8);
      setDniLookupTarget(target);
      setDniLookupInput(digitsOnly);
      setDniLookupError('');
      setDniLookupResult(null);
      setDniLookupSaveToDir(target === 'sorteo');
      setDniLookupCondicion('EXTERNO');
      setDniLookupArea('');
      setShowDniLookupModal(true);
  };

  const fetchDniViaServerProxy = async (cleanDni: string) => {
      const candidates = window.location.protocol === 'file:'
          ? [`http://127.0.0.1:5000/api/dni/${cleanDni}`, `http://localhost:5000/api/dni/${cleanDni}`]
          : [`/api/dni/${cleanDni}`, `http://127.0.0.1:5000/api/dni/${cleanDni}`];

      let lastErr = 'No se pudo consultar el servicio de DNI.';
      for (const url of candidates) {
          try {
              const res = await fetch(url);
              const contentType = res.headers.get('content-type') || '';
              if (!contentType.includes('application/json')) continue;
              const json = await res.json();
              if (res.ok && json?.success) return json;
              lastErr = json?.error || `HTTP ${res.status}`;
              if (res.status === 400 || res.status === 404) throw new Error(lastErr);
          } catch (err: any) {
              lastErr = err?.message || lastErr;
              if (/El DNI debe|No se encontraron datos|No se encontró información/i.test(lastErr)) {
                  throw err;
              }
          }
      }
      throw new Error(lastErr);
  };

  const handleSearchDniLookup = async () => {
      const cleanDni = dniLookupInput.replace(/\D/g, '').trim();
      if (!/^\d{8}$/.test(cleanDni)) {
          setDniLookupError('Ingresa un DNI válido de exactamente 8 dígitos numéricos.');
          setDniLookupResult(null);
          return;
      }

      setDniLookupLoading(true);
      setDniLookupError('');
      setDniLookupResult(null);

      try {
          // 1. Verificar primero en personal_directorio (0 consumo de cuota)
          const { data: dirHit } = await supabase
              .from('personal_directorio')
              .select('dni, nombre, condicion, departamento_cargo, correo, telefono')
              .eq('dni', cleanDni)
              .maybeSingle();

          if (dirHit) {
              let email = dirHit.correo || '';
              let telefono = dirHit.telefono || '';
              if (!email || !telefono) {
                  const { data: extra } = await supabase
                      .from('personal_sorteos')
                      .select('email_personal, telefono')
                      .eq('dni', cleanDni)
                      .order('created_at', { ascending: false })
                      .limit(1)
                      .maybeSingle();
                  if (!email && extra?.email_personal) email = extra.email_personal;
                  if (!telefono && extra?.telefono) telefono = extra.telefono;
              }
              setDniLookupResult({
                  dni: cleanDni,
                  nombre: String(dirHit.nombre || '').toUpperCase(),
                  source: 'directorio',
                  email,
                  telefono,
                  area: dirHit.departamento_cargo || '',
                  condicion: dirHit.condicion || ''
              });
              return;
          }

          // 2. Verificar en historial de sorteos previos (0 consumo de cuota)
          const { data: histHit } = await supabase
              .from('personal_sorteos')
              .select('dni, nombres, email_personal, telefono')
              .eq('dni', cleanDni)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();

          if (histHit && histHit.nombres) {
              setDniLookupResult({
                  dni: cleanDni,
                  nombre: String(histHit.nombres).toUpperCase(),
                  source: 'historial',
                  email: histHit.email_personal || '',
                  telefono: histHit.telefono || ''
              });
              return;
          }

          // 3. Consultar RENIEC vía proxy APIsPERU en servidor
          const apiData = await fetchDniViaServerProxy(cleanDni);
          setDniLookupResult({
              dni: cleanDni,
              nombre: String(apiData.nombreCompleto || '').toUpperCase(),
              source: 'apisperu'
          });
      } catch (err: any) {
          setDniLookupError(err?.message || 'No se pudo obtener datos para ese DNI.');
      } finally {
          setDniLookupLoading(false);
      }
  };

  const handleConfirmDniLookup = async () => {
      if (!dniLookupResult) return;
      const finalNombre = dniLookupResult.nombre.trim().toUpperCase();
      if (!finalNombre) {
          setDniLookupError('El campo de apellidos y nombres no puede quedar vacío.');
          return;
      }

      setDniLookupLoading(true);
      try {
          if (dniLookupTarget === 'sorteo' && dniLookupResult.source !== 'directorio' && dniLookupSaveToDir) {
              const { data: already } = await supabase
                  .from('personal_directorio')
                  .select('id')
                  .eq('dni', dniLookupResult.dni)
                  .maybeSingle();

              if (!already) {
                  const cond = dniLookupCondicion.trim().toUpperCase() || 'EXTERNO';
                  const { error: insErr } = await supabase.from('personal_directorio').insert([{
                      dni: dniLookupResult.dni,
                      nombre: finalNombre,
                      condicion: cond,
                      categoria_regimen: cond,
                      departamento_cargo: dniLookupArea.trim().toUpperCase() || 'PERSONAL EXTERNO',
                      facultad_dependencia: '',
                      escuela_profesional: '',
                      correo: dniLookupResult.email || null,
                      telefono: dniLookupResult.telefono || null
                  }]);
                  if (insErr) throw insErr;
                  fetchDirectorio();
              }
          }

          if (dniLookupTarget === 'sorteo') {
              setNewSorteo(prev => ({
                  ...prev,
                  dni: dniLookupResult.dni,
                  nombres: finalNombre,
                  email_personal: dniLookupResult.email || prev.email_personal,
                  telefono: dniLookupResult.telefono || prev.telefono
              }));
              setDirSearchResults([]);
              setShowDirSearch(false);
              notify('DNI y nombre aplicados al formulario. Selecciona el cargo y guarda.', 'success');
          } else {
              setNewDirPerson(prev => ({
                  ...prev,
                  dni: dniLookupResult.dni,
                  nombre: finalNombre,
                  condicion: prev.condicion || dniLookupCondicion
              }));
              notify('Datos rellenados desde consulta DNI.', 'success');
          }

          setShowDniLookupModal(false);
      } catch (err: any) {
          setDniLookupError(err?.message || 'Error al registrar en directorio.');
      } finally {
          setDniLookupLoading(false);
      }
  };

  const handleSelectPersonForSorteo = async (person: PersonalDirectorio) => {
      let email = newSorteo.email_personal;
      let telefono = newSorteo.telefono;
      
      const { data } = await supabase.from('personal_sorteos')
          .select('email_personal, telefono')
          .eq('dni', person.dni)
          .not('email_personal', 'is', null)
          .order('created_at', { ascending: false })
          .limit(1);

      if (data && data.length > 0) {
          if (data[0].email_personal) email = data[0].email_personal;
          if (data[0].telefono) telefono = data[0].telefono;
      }

      setNewSorteo({
          ...newSorteo,
          dni: person.dni,
          nombres: person.nombre,
          email_personal: email,
          telefono: telefono
      });
      setShowDirSearch(false);
  };

  // == Filtros Memorizados y Ordenamiento ==
  const filteredSorteos = useMemo(() => {
        let result = sorteos.filter(s => {
            const searchVal = sorteoFilters.search.toLowerCase();
            const matchSearch = searchVal === '' || s.dni.includes(searchVal) || s.nombres.toLowerCase().includes(searchVal);
            const matchCargo = sorteoFilters.cargos.length === 0 || sorteoFilters.cargos.includes(s.cargo);
            const matchCondicion = sorteoFilters.condicion === '' || s.condicion_sorteo === sorteoFilters.condicion;
            
            let matchEstado = true;
            const isExpired = s.fecha_limite_confirmacion && new Date(s.fecha_limite_confirmacion).getTime() < new Date().getTime();
            
            if (sorteoFilters.estado === 'Expirado') {
                matchEstado = s.estado_confirmacion === 'Pendiente' && isExpired;
            } else if (sorteoFilters.estado === 'Pendiente') {
                matchEstado = s.estado_confirmacion === 'Pendiente' && !isExpired;
            } else if (sorteoFilters.estado !== '') {
                matchEstado = s.estado_confirmacion === sorteoFilters.estado;
            }

            let matchHuella = true;
            if (sorteoFilters.huella === 'con_huella') {
                matchHuella = !!s.has_fingerprint;
            } else if (sorteoFilters.huella === 'sin_huella') {
                matchHuella = !s.has_fingerprint;
            }

            return matchSearch && matchCargo && matchCondicion && matchEstado && matchHuella;
        });
      
      // Order by Cargo first, then Condicion (Titular first), then Name
      result.sort((a, b) => {
          const cargoCompare = (a.cargo || '').localeCompare(b.cargo || '');
          if (cargoCompare !== 0) return cargoCompare;
          
          const condA = (a.condicion_sorteo || '').toUpperCase();
          const condB = (b.condicion_sorteo || '').toUpperCase();
          if (condA === 'TITULAR' && condB !== 'TITULAR') return -1;
          if (condA !== 'TITULAR' && condB === 'TITULAR') return 1;

          return (a.nombres || '').localeCompare(b.nombres || '');
      });
      return result;
  }, [sorteos, sorteoFilters]);

  // == Huella Stats Summary ==
  const huellaStats = useMemo(() => {
      const total = sorteos.length;
      const conHuella = sorteos.filter(s => s.has_fingerprint).length;
      const sinHuella = total - conHuella;
      return { total, conHuella, sinHuella };
  }, [sorteos]);

  // == Dashboard Summary ==
  const sorteoDashboardStats = useMemo(() => {
      if (!selectedSorteoProceso) return [];
      return necesidades.map(nec => {
          const normNecCargo = normalizeCargoName(nec.cargo);
          const matchingSorteos = sorteos.filter(s => normalizeCargoName(s.cargo) === normNecCargo);
          const confirmados = matchingSorteos.filter(s => s.estado_confirmacion === 'Confirmado').length;
          
          const nowMs = Date.now();
          const pendientes = matchingSorteos.filter(s => 
              s.estado_confirmacion === 'Pendiente' && 
              s.notificado && 
              (!s.fecha_limite_confirmacion || new Date(s.fecha_limite_confirmacion).getTime() >= nowMs)
          ).length;
          const expirados = matchingSorteos.filter(s =>
              s.estado_confirmacion === 'Pendiente' &&
              !!s.fecha_limite_confirmacion &&
              new Date(s.fecha_limite_confirmacion).getTime() < nowMs
          ).length;
          const rechazados = matchingSorteos.filter(s => s.estado_confirmacion === 'Rechazado').length;

          return {
              cargo: nec.cargo,
              requerida: nec.cantidad_requerida,
              confirmados,
              pendientes,
              expirados,
              rechazados
          };
      }).sort((a, b) => a.cargo.localeCompare(b.cargo));
  }, [necesidades, sorteos, selectedSorteoProceso]);

  const getDefaultWhatsAppTemplate = () => {
      return `*UNSAAC - DIRECCIÓN DE ADMISIÓN*
Estimado(a) *{nombre}*,

Le recordamos que se le ha remitido una convocatoria formal para su designación en el sorteo como *{cargo}* para el *{proceso}*.

- *Fecha del Examen:* {fecha_examen}
- *Fecha y Hora Límite:* {fecha_limite}
- *Correo remitido:* {correo}

Por favor, revise su bandeja de entrada (o carpeta de no deseados/spam) y confirme o decline su disponibilidad respondiendo a través de los botones oficiales incluidos en dicho correo electrónico.

_Si ya respondió a esta convocatoria mediante su correo electrónico, por favor ignore este mensaje._`;
  };

  const buildWhatsAppText = (persona: PersonalSorteo, customTmpl?: string, fExamen?: string, fLimite?: string) => {
      const resolvePublicUrl = () => {
          let origin = window.location.origin;
          if (origin.includes('localhost') && import.meta.env.VITE_API_URL) {
              origin = import.meta.env.VITE_API_URL;
          }
          return origin;
      };

      const proc = procesos.find(p => p.id === persona.proceso_id || p.id === selectedSorteoProceso);
      const procNombre = proc?.nombre || 'PROCESO DE ADMISIÓN';
      const userEmail = persona.email_personal || 'su correo registrado';

      const limVal = fLimite || whatsAppFechaLimite || emailFechaLimite || persona.fecha_limite_confirmacion;
      const formattedLimite = limVal 
          ? new Date(limVal).toLocaleString('es-PE', { dateStyle: 'long', timeStyle: 'short' })
          : 'a la brevedad';

      const examVal = fExamen || whatsAppFechaExamen || emailFechaExamen || 'próximamente';
      const tmpl = customTmpl || whatsAppTemplate || getDefaultWhatsAppTemplate();

      return tmpl
          .replace(/{nombre}/g, persona.nombres)
          .replace(/{cargo}/g, persona.cargo)
          .replace(/{proceso}/g, procNombre)
          .replace(/{fecha_examen}/g, examVal)
          .replace(/{fecha_limite}/g, formattedLimite)
          .replace(/{correo}/g, userEmail)
          .replace(/{enlace_confirmacion}/g, '')
          .replace(/{enlace_si}/g, '')
          .replace(/{enlace_no}/g, '');
  };

  const openWhatsAppChat = (persona: PersonalSorteo, customTmpl?: string) => {
      if (!persona.telefono) {
          notify(`La persona ${persona.nombres} no tiene número de celular registrado.`, 'warning');
          return;
      }
      const rawDigits = String(persona.telefono).replace(/\D/g, '');
      const cleanPhone = rawDigits.length >= 9 ? rawDigits.slice(-9) : rawDigits;
      if (cleanPhone.length !== 9 || !cleanPhone.startsWith('9')) {
          notify(`El número ${persona.telefono} no parece ser un celular válido de 9 dígitos.`, 'warning');
          return;
      }

      const msg = buildWhatsAppText(persona, customTmpl);
      const url = `https://wa.me/51${cleanPhone}?text=${encodeURIComponent(msg)}`;
      window.open(url, '_blank');
  };

  const handleOpenWhatsAppModal = () => {
      const pendientes = filteredSorteos.filter(s => s.estado_confirmacion === 'Pendiente' && s.telefono);
      if (pendientes.length === 0) {
          notify('No hay personas en estado PENDIENTE con celular registrado en la lista visible.', 'info');
          return;
      }
      if (!whatsAppTemplate) {
          setWhatsAppTemplate(getDefaultWhatsAppTemplate());
      }
      if (!whatsAppFechaExamen && emailFechaExamen) setWhatsAppFechaExamen(emailFechaExamen);
      if (!whatsAppFechaLimite && emailFechaLimite) setWhatsAppFechaLimite(emailFechaLimite);
      setWhatsAppCurrentIdx(0);
      setShowWhatsAppModal(true);
  };

  const handleOpenEmailModal = () => {
    const pendientes = filteredSorteos.filter(s => s.estado_confirmacion === 'Pendiente' && s.email_personal && !s.notificado);
    if (pendientes.length === 0) {
        notify('No hay personal en la lista actual que falte notificar (pendientes con correo).', 'info');
        return;
    }
    const proc = procesos.find(p => p.id === selectedSorteoProceso);
    const procNombre = proc?.nombre || 'proceso de admisión';
    
    setEmailModalTab('form');
    setEmailSubject(`Convocatoria ${procNombre}`);
    setEmailFechaLimite('');
    setEmailFechaExamen('');
    setEmailTemplate(`Estimado/a **{nombre}**,

Reciba un cordial saludo.

Por medio del presente, se le comunica que, según el sorteo público realizado para la designación de personal que participará en el **${procNombre}**, usted ha resultado seleccionado/a para desempeñar la función que se detalla en el siguiente cuadro.

Le solicitamos indicar su disponibilidad mediante la opción **confirmar o declinar virtual** a la brevedad posible dentro del plazo indicado.

Agradecemos de antemano su valiosa colaboración y compromiso con el normal desarrollo del concurso de admisión.`);
    setShowEmailModal(true);
  };

  const sleepWithCancel = async (ms: number) => {
    const step = 250;
    for (let elapsed = 0; elapsed < ms; elapsed += step) {
      if (cancelEmailRef.current) break;
      await new Promise(resolve => setTimeout(resolve, Math.min(step, ms - elapsed)));
    }
  };

  const sendEmailWithRetry = async (payload: Record<string, any>): Promise<{ ok: boolean; error?: string }> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (cancelEmailRef.current) return { ok: false, error: 'Envío detenido por el usuario' };
      try {
        const res = await fetch('/api/send-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.ok) return { ok: true };

        let errMsg = `HTTP ${res.status}`;
        try {
          const errData = await res.json();
          if (errData?.error) errMsg = errData.error;
        } catch { /* ignore non-JSON body */ }

        if (attempt === 0 && !cancelEmailRef.current) {
          await sleepWithCancel(3000);
          continue;
        }
        return { ok: false, error: errMsg };
      } catch (err: any) {
        if (attempt === 0 && !cancelEmailRef.current) {
          await sleepWithCancel(3000);
          continue;
        }
        return { ok: false, error: err?.message || 'Error de red' };
      }
    }
    return { ok: false, error: 'No se pudo enviar el correo' };
  };

  const sendEmailNotifications = async () => {
    if (!emailFechaLimite || !emailFechaExamen) {
        notify('Por favor completa la Fecha del Examen y la Fecha Límite', 'warning');
        return;
    }

    const pendientes = filteredSorteos.filter(s => s.estado_confirmacion === 'Pendiente' && s.email_personal && !s.notificado); // Solo no notificados
    
    setShowEmailModal(false);
    setLoading(true);
    cancelEmailRef.current = false;
    let successCount = 0;
    let failedCount = 0;
    let lastError = '';
    
    setEmailProgress({ current: 0, sent: 0, failed: 0, total: pendientes.length, message: `Iniciando envío a ${pendientes.length} personas...` });

    try {
        for (let i = 0; i < pendientes.length; i++) {
            if (cancelEmailRef.current) break;
            const persona = pendientes[i];
            
            setEmailProgress({ 
                current: i + 1,
                sent: successCount,
                failed: failedCount,
                total: pendientes.length, 
                message: `Enviando correo a ${persona.nombres} (${i + 1}/${pendientes.length})...` 
            });

            const proc = procesos.find(p => p.id === selectedSorteoProceso);
            const procNombre = proc?.nombre || 'Proceso de Admisión UNSAAC';

            const resolvePublicUrl = () => {
                let origin = window.location.origin;
                if (origin.includes('localhost') && import.meta.env.VITE_API_URL) {
                    origin = import.meta.env.VITE_API_URL;
                }
                return origin;
            };
            const confirmLinkBase = `${resolvePublicUrl()}/#/staff-confirm?id=${persona.id}`;
            const confirmUrl = `${confirmLinkBase}&action=confirm`;
            const declineUrl = `${confirmLinkBase}&action=decline`;
            const formattedLimite = emailFechaLimite 
                ? new Date(emailFechaLimite).toLocaleString('es-PE', { dateStyle: 'long', timeStyle: 'short' })
                : '';

            const body = emailTemplate
                .replace(/\*\*(.*?)\*\*/g, '$1')
                .replace(/{nombre}/g, persona.nombres)
                .replace(/{cargo}/g, persona.cargo)
                .replace(/{fecha_examen}/g, emailFechaExamen)
                .replace(/{fecha_limite}/g, formattedLimite)
                .replace(/{enlace_confirmacion}/g, `Confirmar: ${confirmUrl}\nRechazar: ${declineUrl}`);
                
            const htmlBody = generateStaffNotificationHtml({
                nombres: persona.nombres,
                dni: persona.dni || '',
                cargo: persona.cargo,
                procesoNombre: procNombre,
                fechaExamen: emailFechaExamen,
                fechaLimite: emailFechaLimite,
                customMessage: emailTemplate,
                confirmUrl,
                declineUrl
            });

            const result = await sendEmailWithRetry({
                to: persona.email_personal,
                subject: emailSubject,
                text: body,
                html: htmlBody
            });

            if (result.ok) {
                const { error } = await supabase
                    .from('personal_sorteos')
                    .update({ 
                        notificado: true,
                        fecha_limite_confirmacion: emailFechaLimite ? new Date(emailFechaLimite).toISOString() : null
                    })
                    .eq('id', persona.id);
                
                if (!error) {
                    successCount++;
                    setSorteos(prev => prev.map(s => s.id === persona.id ? { ...s, notificado: true } : s));
                } else {
                    failedCount++;
                    lastError = error.message;
                }
            } else {
                failedCount++;
                if (result.error) lastError = result.error;
                console.error(`Error enviando notificación a ${persona.email_personal}:`, result.error);
            }

            if (i < pendientes.length - 1 && !cancelEmailRef.current) {
                if ((i + 1) % 50 === 0) {
                    setEmailProgress({
                        current: i + 1,
                        sent: successCount,
                        failed: failedCount,
                        total: pendientes.length,
                        message: `Pausa breve de 5 s tras 50 envíos para evitar límite de correo...`
                    });
                    await sleepWithCancel(5000);
                } else {
                    await sleepWithCancel(900);
                }
            }
        }

        if (cancelEmailRef.current) {
            notify(`Envío detenido: ${successCount} enviados, ${failedCount} fallidos de ${pendientes.length}.`, 'warning');
        } else if (successCount > 0) {
            if (failedCount === 0) {
                notify(`¡Se notificó a las ${successCount} personas exitosamente!`, 'success');
            } else {
                notify(`Se notificó a ${successCount} de ${pendientes.length} personas (${failedCount} fallaron).`, 'warning');
            }
        } else {
            notify(`Hubo un error al enviar las notificaciones${lastError ? `: ${lastError}` : '. Verifica tu configuración de correo.'}`, 'error');
        }
    } catch (e: any) {
        console.error(e);
        notify('Error al enviar notificaciones: ' + e.message, 'error');
    } finally {
        setLoading(false);
        setEmailProgress(null);
    }
  };

  const handleOpenCommModal = () => {
    const targets = filteredSorteos.filter(s => s.email_personal);
    if (targets.length === 0) {
        notify('No hay personal visible con correo registrado para comunicar.', 'info');
        return;
    }
    setCommSubject('');
    setCommMessage('Estimado(a) {nombre},\n\nLe enviamos este comunicado respecto a su participación como {cargo}.\n\nAtentamente,\nDirección de Admisión');
    setCommAttachments([]);
    setShowCommModal(true);
  };

  const handleCommFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    
    const newAttachments = [];
    for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (file.size > 5 * 1024 * 1024) {
            notify(`El archivo ${file.name} supera los 5MB y fue ignorado.`, 'warning');
            continue;
        }
        try {
            const base64 = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.readAsDataURL(file);
                reader.onload = () => resolve(reader.result as string);
                reader.onerror = error => reject(error);
            });
            newAttachments.push({ filename: file.name, content: base64 });
        } catch (error) {
            console.error("Error reading file", error);
        }
    }
    setCommAttachments(prev => [...prev, ...newAttachments]);
    e.target.value = ''; // Reset
  };

  const removeCommAttachment = (index: number) => {
      setCommAttachments(prev => prev.filter((_, i) => i !== index));
  };

  const sendCommEmails = async () => {
    if (!commSubject || !commMessage) {
        notify('Por favor completa el asunto y el mensaje', 'warning');
        return;
    }

    const targets = filteredSorteos.filter(s => s.email_personal);
    setShowCommModal(false);
    setLoading(true);
    cancelEmailRef.current = false;
    let successCount = 0;
    let failedCount = 0;
    
    setEmailProgress({ current: 0, sent: 0, failed: 0, total: targets.length, message: `Enviando comunicados a ${targets.length} personas...` });

    try {
        for (let i = 0; i < targets.length; i++) {
            if (cancelEmailRef.current) break;
            const persona = targets[i];
            
            setEmailProgress({ 
                current: i + 1,
                sent: successCount,
                failed: failedCount,
                total: targets.length, 
                message: `Enviando correo a ${persona.nombres} (${i + 1}/${targets.length})...` 
            });

            const htmlBody = commMessage
                .replace(/\n/g, '<br/>')
                .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
                .replace(/{nombre}/g, persona.nombres)
                .replace(/{cargo}/g, persona.cargo);
            
            const result = await sendEmailWithRetry({
                to: persona.email_personal,
                subject: commSubject,
                html: htmlBody,
                attachments: commAttachments.length > 0 ? commAttachments : undefined
            });

            if (!result.ok) {
                failedCount++;
                console.error(`Error enviando comunicado a ${persona.email_personal}:`, result.error);
            } else {
                successCount++;
            }

            if (i < targets.length - 1 && !cancelEmailRef.current) {
                if ((i + 1) % 50 === 0) {
                    setEmailProgress({
                        current: i + 1,
                        sent: successCount,
                        failed: failedCount,
                        total: targets.length,
                        message: `Pausa breve de 5 s tras 50 envíos para evitar límite de correo...`
                    });
                    await sleepWithCancel(5000);
                } else {
                    await sleepWithCancel(900);
                }
            }
        }
        if (cancelEmailRef.current) {
            notify(`Envío detenido: ${successCount} enviados, ${failedCount} fallidos de ${targets.length}.`, 'warning');
        } else {
            notify(`Se enviaron ${successCount} de ${targets.length} comunicados correctamente.`, failedCount > 0 ? 'warning' : 'success');
        }
        
        // Log in audit
        if (successCount > 0) {
            await supabase.from('tramite_seguimiento').insert([{
                action_type: 'Notificación',
                description: `Se envió comunicado masivo ("${commSubject}") a ${successCount} personas del proceso actual.`,
                user_name: user?.name || 'Sistema'
            }]);
        }
    } catch (e: any) {
        console.error(e);
        notify('Error al enviar comunicados: ' + e.message, 'error');
    } finally {
        setLoading(false);
        setEmailProgress(null);
    }
  };

  const getCargoColorStyle = (cargo: string) => {
      if (!cargo) return 'hover:bg-slate-50';
      const colors = [
          'border-l-blue-500 bg-blue-100 hover:bg-blue-200',
          'border-l-emerald-500 bg-emerald-100 hover:bg-emerald-200',
          'border-l-amber-500 bg-amber-100 hover:bg-amber-200',
          'border-l-purple-500 bg-purple-100 hover:bg-purple-200',
          'border-l-rose-500 bg-rose-100 hover:bg-rose-200',
          'border-l-teal-500 bg-teal-100 hover:bg-teal-200',
          'border-l-indigo-500 bg-indigo-100 hover:bg-indigo-200',
          'border-l-orange-500 bg-orange-100 hover:bg-orange-200'
      ];
      let hash = 0;
      for (let i = 0; i < cargo.length; i++) {
          hash = cargo.charCodeAt(i) + ((hash << 5) - hash);
      }
      return 'border-l-4 ' + colors[Math.abs(hash) % colors.length];
  };

  // Extraer valores únicos para dropdowns
  const uniqueCargosSorteos = useMemo(() => Array.from(new Set(sorteos.map(s => s.cargo))).filter(Boolean).sort((a, b) => a.localeCompare(b)), [sorteos]);
  const cargoCountsSorteos = useMemo(() => {
    const counts: Record<string, number> = {};
    sorteos.forEach(s => {
      if (s.cargo) counts[s.cargo] = (counts[s.cargo] || 0) + 1;
    });
    return counts;
  }, [sorteos]);
  const toggleCargoFilter = (cargoName: string) => {
    setSorteoFilters(prev => ({
      ...prev,
      cargos: prev.cargos.includes(cargoName)
        ? prev.cargos.filter(c => c !== cargoName)
        : [...prev.cargos, cargoName]
    }));
  };
  const uniqueCondicionesSorteos = useMemo(() => Array.from(new Set(sorteos.map(s => s.condicion_sorteo))).filter(Boolean), [sorteos]);
  const uniqueEstadosSorteos = ['Pendiente', 'Confirmado', 'Rechazado', 'Expirado'];


  return (
    <div className={`p-4 w-full flex flex-col gap-3 h-full ${activeTab === 'sorteos' ? 'overflow-hidden' : 'overflow-y-auto'}`}>
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
         <div className="flex items-center gap-2.5">
            <span className="material-symbols-outlined text-primary text-2xl">badge</span>
            <div>
               <h1 className="text-lg font-black text-slate-900 tracking-tight leading-tight">
                  Gestión de Personal y Procesos
               </h1>
               <p className="text-slate-500 text-xs">Directorio, cuadros de necesidades y confirmación de personal.</p>
            </div>
         </div>

         <div className="flex bg-slate-100 p-1 justify-start rounded-xl w-fit">
           <button 
             onClick={() => { setActiveTab('directorio'); setSelectedProceso(null); }}
             className={`px-3.5 py-1.5 text-xs font-black uppercase tracking-wider rounded-lg transition-all ${activeTab === 'directorio' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
           >
             Directorio
           </button>
           <button 
             onClick={() => { setActiveTab('procesos'); }}
             className={`px-3.5 py-1.5 text-xs font-black uppercase tracking-wider rounded-lg transition-all ${activeTab === 'procesos' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
           >
             Procesos y Necesidades
           </button>
           <button 
             onClick={() => { setActiveTab('sorteos'); setSelectedProceso(null); }}
             className={`px-3.5 py-1.5 text-xs font-black uppercase tracking-wider rounded-lg transition-all ${activeTab === 'sorteos' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
           >
             Sorteos y Confirmación
           </button>
         </div>
      </div>

      {loading && <div className="text-slate-500 text-xs text-center py-4">Cargando...</div>}

      {/* DIRECTORIO TAB */}
      {!loading && activeTab === 'directorio' && (
          <div className="flex flex-col gap-6">
              <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col xl:flex-row xl:items-start justify-between gap-4">
                  <div className="flex-1">
                      <h3 className="text-sm font-bold text-slate-900 mb-4">Gestión del Directorio</h3>
                      
                      <div className="flex flex-col sm:flex-row gap-3">
                        <div className="relative flex-1 max-w-sm">
                            <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-[18px]">search</span>
                            <input 
                                type="text" 
                                placeholder="Buscar por DNI o Apellidos..." 
                                value={dirSearch}
                                onChange={e => setDirSearch(e.target.value)}
                                onKeyDown={e => e.key === 'Enter' && handleSearchDirectorio()}
                                className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-xl text-xs font-medium focus:ring-1 focus:ring-primary outline-none bg-slate-50"
                            />
    </div>
                        <button onClick={handleSearchDirectorio} className="bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 shadow-sm">
                            Buscar
                        </button>
    </div>
    </div>

                  <div className="flex flex-col sm:flex-row gap-3">
                      <div>
                          <p className="text-xs text-slate-500 mb-2 font-medium">CSVs válidos: COD. TRAB., DNI, NOMBRE...</p>
                          <input type="file" accept=".csv" ref={dirFileInput} onChange={handleDirectorioUpload} className="hidden" id="dir-csv-upload" />
                          <label htmlFor="dir-csv-upload" className="bg-slate-900 hover:bg-black text-white px-4 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-2 shadow-sm w-full sm:w-auto">
                             <span className="material-symbols-outlined text-[18px]">upload</span>
                             Importar CSV
                          </label>
    </div>
                      
                      <div className="flex items-end">
                         <button onClick={() => setShowAddDirModal(true)} className="bg-primary hover:bg-primary/90 text-white px-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 shadow-sm w-full sm:w-auto">
                             <span className="material-symbols-outlined text-[18px]">person_add</span>
                             Agregar
                         </button>
    </div>
    </div>
    </div>

              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                  <div className="p-4 border-b border-slate-100 flex items-center justify-between">
                     <h3 className="font-bold text-slate-900">Directorio Actual (Muestra)</h3>
                     <span className="text-xs font-black bg-slate-100 text-slate-600 px-2 py-1 rounded-md">{directorio.length} registros</span>
    </div>
                  <div className="overflow-x-auto max-h-[500px]">
                      <table className="w-full text-left border-collapse">
                          <thead className="bg-slate-50 uppercase text-[10px] font-black text-slate-500 tracking-wider sticky top-0">
                              <tr>
                                  <th className="p-4 border-b border-slate-200">DNI</th>
                                  <th className="p-4 border-b border-slate-200">Nombres</th>
                                  <th className="p-4 border-b border-slate-200">Condición</th>
                                  <th className="p-4 border-b border-slate-200">Cargo / Dept</th>
                                  <th className="p-4 border-b border-slate-200">Esc. Profesional</th>
                                   <th className="p-4 border-b border-slate-200">Contactos</th>
                                   <th className="p-4 border-b border-slate-200 text-center">Acciones</th>
                              </tr>
                          </thead>
                          <tbody className="text-xs text-slate-700 divide-y divide-slate-100">
                              {directorio.map(p => (
                                  <tr key={p.id} className="hover:bg-slate-50">
                                      <td className="p-4 font-mono font-medium">{p.dni}</td>
                                      <td className="p-4 font-bold">{p.nombre}</td>
                                      <td className="p-4">{p.condicion} {p.categoria_regimen && <span className="text-slate-400">({p.categoria_regimen})</span>}</td>
                                      <td className="p-4">{p.departamento_cargo}</td>
                                      <td className="p-4">{p.escuela_profesional}</td>
                                      <td className="p-4 text-[10px] min-w-[120px]">
                                         {p.correo && <p className="text-primary truncate max-w-[150px]">{p.correo}</p>}
                                         {p.telefono && <p className="text-slate-500">{p.telefono}</p>}
                                         {(!p.correo && !p.telefono) && <span className="text-slate-400 italic">Sin datos</span>}
                                      </td>
                                      <td className="p-4 flex items-center justify-center gap-1">
                                         <button onClick={() => { setEnrollPerson(p); setEnrollModalOpen(true); }} className={`px-2 py-1.5 flex items-center gap-1 rounded-lg transition-colors text-[10px] font-bold uppercase tracking-wider ${p.has_fingerprint ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200' : 'text-slate-400 hover:text-emerald-600 hover:bg-emerald-50'}`} title="Enrolar/Verificar Huella">
                                            {p.has_fingerprint ? (
                                                <>
                                                    <span className="material-symbols-outlined text-[16px]">check_circle</span>
                                                    Enrolado
                                                </>
                                            ) : (
                                                <span className="material-symbols-outlined text-[18px]">fingerprint</span>
                                            )}
                                         </button>
                                         <button onClick={() => handleEditDirPerson(p)} className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors" title="Editar Personal">
                                            <span className="material-symbols-outlined text-[18px]">edit</span>
                                         </button>
                                      </td>
                                  </tr>
                              ))}
                              {directorio.length === 0 && (
                                  <tr>
                                      <td colSpan={7} className="p-8 text-center text-slate-500">No hay registros de personal.</td>
                                  </tr>
                              )}
                          </tbody>
                      </table>
    </div>
                  
                  {dirTotalItems > 0 && (
                      <div className="p-4 border-t border-slate-100 flex items-center justify-between text-xs font-medium text-slate-500 bg-slate-50">
                          <div>
                              Mostrando {dirPage * 100 + 1} a {Math.min((dirPage + 1) * 100, dirTotalItems)} de {dirTotalItems} resultados
    </div>
                          <div className="flex items-center gap-2">
                              <button 
                                  disabled={dirPage === 0} 
                                  onClick={() => setDirPage(p => Math.max(0, p - 1))}
                                  className="p-1 rounded hover:bg-slate-200 disabled:opacity-50 transition-colors"
                              >
                                  <span className="material-symbols-outlined text-[18px]">chevron_left</span>
                              </button>
                              <span className="font-bold text-slate-700">Página {dirPage + 1}</span>
                              <button 
                                  disabled={(dirPage + 1) * 100 >= dirTotalItems} 
                                  onClick={() => setDirPage(p => p + 1)}
                                  className="p-1 rounded hover:bg-slate-200 disabled:opacity-50 transition-colors"
                              >
                                  <span className="material-symbols-outlined text-[18px]">chevron_right</span>
                              </button>
    </div>
    </div>
                  )}
    </div>
    </div>
      )}

      {/* PROCESOS TAB */}
      {!loading && activeTab === 'procesos' && !selectedProceso && (
          <div className="flex flex-col gap-6">
             <div className="flex items-center justify-between">
                <h3 className="font-black text-slate-900">Procesos de Admisión</h3>
                <button onClick={() => setShowNewProceso(!showNewProceso)} className="bg-primary hover:bg-primary/90 text-white px-4 py-2 rounded-xl text-xs font-bold transition-all inline-flex items-center gap-2">
                   <span className="material-symbols-outlined text-[18px]">{showNewProceso ? 'close' : 'add'}</span>
                   {showNewProceso ? 'Cancelar' : 'Nuevo Proceso'}
                </button>
    </div>

             {showNewProceso && (
                 <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col gap-6 animate-in slide-in-from-top-4">
                    <h4 className="font-bold text-slate-900">Crear Cuadro de Necesidades</h4>
                    
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="flex flex-col gap-2">
                           <label className="text-xs font-bold text-slate-700">Nombre del Proceso</label>
                           <input type="text" value={newProcesoName} onChange={e => setNewProcesoName(e.target.value.toUpperCase())} className="border border-slate-200 rounded-xl p-3 text-sm focus:border-primary focus:ring-1 focus:ring-primary outline-none" placeholder="Ej. PERSONAL SIMULACRO 2026-II" />
                        </div>

                        <div className="flex flex-col gap-2">
                           <label className="text-xs font-bold text-slate-700">Origen del Asociado</label>
                           <div className="flex bg-slate-100 p-1 rounded-xl border border-slate-200 gap-1">
                               <button
                                   type="button"
                                   onClick={() => setAsociadoTipo('modalidad')}
                                   className={`flex-1 py-2 px-3 text-xs font-bold rounded-lg transition-all ${asociadoTipo === 'modalidad' ? 'bg-white text-primary shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
                               >
                                   Modalidad Oficial
                               </button>
                               <button
                                   type="button"
                                   onClick={() => setAsociadoTipo('simulacro')}
                                   className={`flex-1 py-2 px-3 text-xs font-bold rounded-lg transition-all ${asociadoTipo === 'simulacro' ? 'bg-white text-primary shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
                               >
                                   Simulacro
                               </button>
                               <button
                                   type="button"
                                   onClick={() => setAsociadoTipo('libre')}
                                   className={`flex-1 py-2 px-3 text-xs font-bold rounded-lg transition-all ${asociadoTipo === 'libre' ? 'bg-white text-primary shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
                               >
                                   Asociado Libre
                               </button>
                           </div>
                        </div>
                    </div>

                    <div className="flex flex-col gap-2">
                        {asociadoTipo === 'modalidad' && (
                            <div className="flex flex-col gap-1.5 animate-in fade-in">
                               <label className="text-xs font-bold text-slate-700">Modalidad Oficial Aprobada (Cuadro de Vacantes)</label>
                               <select value={newProcesoModalidad} onChange={e => setNewProcesoModalidad(e.target.value)} className="border border-slate-200 rounded-xl p-3 text-sm focus:border-primary focus:ring-1 focus:ring-primary outline-none bg-white">
                                   <option value="">-- Seleccionar Modalidad --</option>
                                   {modalidades.map(m => (
                                       <option key={m.id} value={m.id}>{m.nombre} ({m.cv_cuadros_anuales?.anio})</option>
                                   ))}
                               </select>
                            </div>
                        )}

                        {asociadoTipo === 'simulacro' && (
                            <div className="flex flex-col gap-1.5 animate-in fade-in">
                               <label className="text-xs font-bold text-slate-700">Simulacro Registrado</label>
                               <select value={newProcesoSimulacro} onChange={e => setNewProcesoSimulacro(e.target.value)} className="border border-slate-200 rounded-xl p-3 text-sm focus:border-primary focus:ring-1 focus:ring-primary outline-none bg-white">
                                   <option value="">-- Seleccionar Simulacro --</option>
                                   {simulacrosList.map(s => (
                                       <option key={s.id} value={s.id}>{s.nombre} {s.fecha ? `• ${s.fecha}` : ''}</option>
                                   ))}
                               </select>
                            </div>
                        )}

                        {asociadoTipo === 'libre' && (
                            <div className="flex flex-col gap-1.5 animate-in fade-in">
                               <label className="text-xs font-bold text-slate-700">Denominación del Evento Operativo o Jornada</label>
                               <input 
                                   type="text" 
                                   value={newProcesoAsociadoLibre} 
                                   onChange={e => setNewProcesoAsociadoLibre(e.target.value.toUpperCase())} 
                                   placeholder="Ej. SIMULACRO 2026 O JORNADA DE CAPACITACIÓN" 
                                   className="border border-slate-200 rounded-xl p-3 text-sm focus:border-primary focus:ring-1 focus:ring-primary outline-none uppercase font-medium" 
                               />
                            </div>
                        )}
                    </div>

                    <div className="flex flex-col gap-4 mt-2">
                        <div className="flex items-center justify-between">
                           <div>
                              <label className="text-xs font-bold text-slate-700">Necesidades por Cargo</label>
                              <p className="text-[11px] text-slate-400">Selecciona del catálogo o escribe un nuevo cargo exclusivo para este proceso.</p>
                           </div>
                           <div className="flex items-center gap-2">
                               <button type="button" onClick={() => handleAddNecesidadRow(false)} className="text-xs font-bold text-primary hover:text-primary/80 flex items-center gap-1 bg-primary/10 hover:bg-primary/20 px-3 py-1.5 rounded-lg transition-colors">
                                   <span className="material-symbols-outlined text-[16px]">list</span> Añadir de Lista
                               </button>
                               <button type="button" onClick={() => handleAddNecesidadRow(true)} className="text-xs font-bold text-slate-700 hover:text-slate-900 flex items-center gap-1 bg-slate-100 hover:bg-slate-200 px-3 py-1.5 rounded-lg transition-colors">
                                   <span className="material-symbols-outlined text-[16px]">add_circle</span> + Nuevo Cargo Libre
                               </button>
                           </div>
                        </div>
                        
                        {newNecesidades.map((n, idx) => (
                            <div key={idx} className="flex gap-3 items-center bg-slate-50 p-3 rounded-xl border border-slate-200">
                                <div className="flex-1 flex items-center gap-2">
                                   {n.isCustom ? (
                                       <div className="flex-1 flex items-center gap-2">
                                           <input 
                                               type="text" 
                                               value={n.cargo} 
                                               onChange={e => handleUpdateNecesidad(idx, 'cargo', e.target.value.toUpperCase())} 
                                               placeholder="ESCRIBA EL NUEVO CARGO (EJ. CONTROLADOR SIMULACRO)..." 
                                               className="w-full text-xs p-2.5 border border-primary/50 bg-white rounded-lg outline-none uppercase font-bold text-slate-800 placeholder:text-slate-400 focus:ring-1 focus:ring-primary"
                                           />
                                           <button 
                                               type="button" 
                                               onClick={() => handleUpdateNecesidad(idx, 'isCustom', false)}
                                               className="p-2 text-slate-500 hover:text-slate-800 bg-white border border-slate-200 rounded-lg shrink-0 text-xs font-medium flex items-center gap-1"
                                               title="Cambiar a selección de catálogo"
                                           >
                                               <span className="material-symbols-outlined text-[16px]">list</span> Elegir de lista
                                           </button>
                                       </div>
                                   ) : (
                                       <div className="flex-1 flex items-center gap-2">
                                           <select 
                                               value={n.cargo} 
                                               onChange={e => handleUpdateNecesidad(idx, 'cargo', e.target.value)} 
                                               className="w-full text-xs p-2.5 border border-slate-200 bg-white rounded-lg outline-none uppercase font-bold text-slate-700"
                                           >
                                               <option value="">-- SELECCIONAR CARGO --</option>
                                               {availableProcessCargos.map(cName => <option key={cName} value={cName}>{cName}</option>)}
                                           </select>
                                           <button 
                                               type="button" 
                                               onClick={() => handleUpdateNecesidad(idx, 'isCustom', true)}
                                               className="p-2 text-primary hover:text-primary/80 bg-white border border-primary/20 rounded-lg shrink-0 text-xs font-bold flex items-center gap-1"
                                               title="Escribir cargo libre"
                                           >
                                               <span className="material-symbols-outlined text-[16px]">edit</span> Escribir cargo nuevo
                                           </button>
                                       </div>
                                   )}
                                </div>
                                <div className="w-32 flex items-center gap-2 shrink-0">
                                    <span className="text-xs text-slate-500 font-bold">Cant:</span>
                                    <input type="number" min="0" value={n.cantidad} onChange={e => handleUpdateNecesidad(idx, 'cantidad', parseInt(e.target.value)||0)} className="w-20 text-xs p-2 border border-slate-200 bg-white rounded-lg outline-none text-right font-mono font-bold" />
                                </div>
                                <button type="button" onClick={() => handleDeleteNecesidad(idx)} className="text-red-400 hover:text-red-600 p-1.5 shrink-0 transition-colors">
                                    <span className="material-symbols-outlined">delete</span>
                                </button>
                            </div>
                        ))}

                        {newNecesidades.length === 0 && (
                            <p className="text-xs text-slate-400 italic text-center py-3 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                                No has agregado requerimientos. Puedes pulsar "Añadir de Lista" o "+ Nuevo Cargo Libre".
                            </p>
                        )}
                    </div>

                    <div className="flex justify-end gap-2 mt-4 pt-4 border-t border-slate-100">
                        <button type="button" onClick={() => setShowNewProceso(false)} className="px-5 py-2.5 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 transition-colors">
                            Cancelar
                        </button>
                        <button type="button" onClick={handleSaveProceso} className="bg-slate-900 hover:bg-black text-white px-6 py-2.5 rounded-xl text-xs font-bold transition-all shadow-md active:scale-95">
                            Guardar Proceso
                        </button>
                    </div>
                 </div>
             )}

             <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                 {procesos.map(proc => (
                     <div key={proc.id} onClick={() => showProcesoDetails(proc)} className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm hover:border-primary hover:shadow-md cursor-pointer transition-all flex flex-col gap-3 group">
                        <div className="flex justify-between items-start">
                            <span className="material-symbols-outlined text-slate-300 group-hover:text-primary transition-colors text-3xl">assignment</span>
                            <span className={`px-2 py-1 text-[10px] font-black rounded uppercase tracking-widest ${proc.estado === 'Borrador' ? 'bg-slate-100 text-slate-500' : 'bg-green-100 text-green-700'}`}>{proc.estado}</span>
    </div>
                        <div>
                           <h4 className="font-black text-slate-800 text-sm leading-tight">{proc.nombre}</h4>
                           <p className="text-xs text-slate-500 font-medium mt-1 truncate">{(proc as any).modalidad?.nombre || (proc as any).simulacro?.nombre || proc.asociado_custom || 'General'}</p>
    </div>
    </div>
                 ))}
                 {procesos.length === 0 && !showNewProceso && (
                     <div className="col-span-full text-center text-slate-500 py-10 bg-white rounded-2xl border border-dashed border-slate-300">
                         No hay procesos creados. Crea el primero.
    </div>
                 )}
    </div>
    </div>
      )}

      {/* DETALLE DEL PROCESO */}
      {!loading && activeTab === 'procesos' && selectedProceso && (
          <div className="flex flex-col gap-6 animate-in slide-in-from-right-4">
             <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                    <button onClick={() => setSelectedProceso(null)} className="p-2 bg-white border border-slate-200 rounded-full hover:bg-slate-50 transition-all text-slate-500 shadow-sm">
                       <span className="material-symbols-outlined">arrow_back</span>
                    </button>
                    <div>
                      <h3 className="font-black text-slate-900 text-lg">{selectedProceso.nombre}</h3>
                      <p className="text-xs font-bold text-slate-500 uppercase tracking-widest">Requerimientos de Personal</p>
    </div>
    </div>
                {!isEditingNecesidades ? (
                    <button onClick={handleEditNecesidades} className="bg-primary hover:bg-primary/90 text-white px-4 py-2 rounded-xl text-xs font-bold transition-all shadow-md flex items-center gap-1">
                        <span className="material-symbols-outlined text-[16px]">edit</span> Editar Cuadro
                    </button>
                ) : (
                    <div className="flex gap-2">
                        <button onClick={() => setIsEditingNecesidades(false)} className="bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 px-4 py-2 rounded-xl text-xs font-bold transition-all shadow-sm">
                           Cancelar
                        </button>
                        <button onClick={handleSaveEditedNecesidades} className="bg-slate-900 hover:bg-black text-white px-4 py-2 rounded-xl text-xs font-bold transition-all shadow-md flex items-center gap-1">
                           <span className="material-symbols-outlined text-[16px]">save</span> Guardar
                        </button>
    </div>
                )}
    </div>

             <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                {!isEditingNecesidades ? (
                    <table className="w-full text-left">
                        <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-black text-slate-500 uppercase tracking-widest">
                           <tr>
                               <th className="p-4">Cargo / Función</th>
                               <th className="p-4 text-right">Cantidad Requerida</th>
                           </tr>
                        </thead>
                        <tbody className="text-xs text-slate-800 divide-y divide-slate-100 font-bold">
                            {necesidades.map(n => (
                                <tr key={n.id}>
                                    <td className="p-4">{n.cargo}</td>
                                    <td className="p-4 text-right">{n.cantidad_requerida}</td>
                                </tr>
                            ))}
                            {necesidades.length === 0 && (
                                <tr>
                                    <td colSpan={2} className="p-8 text-center text-slate-500">No hay roles definidos. Haz clic en "Editar Cuadro".</td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                ) : (
                    <div className="p-6 flex flex-col gap-4">
                        <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                            <span className="text-xs font-bold text-slate-500">Filas de Requerimiento:</span>
                            <div className="flex items-center gap-2">
                                <button 
                                    type="button" 
                                    onClick={() => setEditNecesidadesRows([...editNecesidadesRows, { cargo: availableProcessCargos[0] || (dbCargos[0]?.nombre || ''), cantidad: 0, isCustom: false }])} 
                                    className="text-xs font-bold text-primary hover:text-primary/80 flex items-center gap-1 bg-primary/10 px-3 py-1.5 rounded-lg"
                                >
                                    <span className="material-symbols-outlined text-[16px]">list</span> Añadir de Lista
                                </button>
                                <button 
                                    type="button" 
                                    onClick={() => setEditNecesidadesRows([...editNecesidadesRows, { cargo: '', cantidad: 0, isCustom: true }])} 
                                    className="text-xs font-bold text-slate-700 hover:text-slate-900 flex items-center gap-1 bg-slate-100 px-3 py-1.5 rounded-lg"
                                >
                                    <span className="material-symbols-outlined text-[16px]">add_circle</span> + Nuevo Cargo Libre
                                </button>
                            </div>
                        </div>

                        {editNecesidadesRows.map((n, idx) => (
                            <div key={idx} className="flex gap-3 items-center bg-slate-50 p-3 rounded-xl border border-slate-200">
                                <div className="flex-1 flex items-center gap-2">
                                   {n.isCustom ? (
                                       <div className="flex-1 flex items-center gap-2">
                                           <input 
                                               type="text" 
                                               value={n.cargo} 
                                               onChange={e => {
                                                   const updated = [...editNecesidadesRows];
                                                   updated[idx].cargo = e.target.value.toUpperCase();
                                                   setEditNecesidadesRows(updated);
                                               }} 
                                               placeholder="ESCRIBA EL NUEVO CARGO..." 
                                               className="w-full text-xs p-2.5 border border-primary/50 bg-white rounded-lg outline-none uppercase font-bold text-slate-800 focus:ring-1 focus:ring-primary"
                                           />
                                           <button 
                                               type="button" 
                                               onClick={() => {
                                                   const updated = [...editNecesidadesRows];
                                                   updated[idx].isCustom = false;
                                                   setEditNecesidadesRows(updated);
                                               }}
                                               className="p-2 text-slate-500 hover:text-slate-800 bg-white border border-slate-200 rounded-lg shrink-0 text-xs font-medium flex items-center gap-1"
                                               title="Cambiar a selección de catálogo"
                                           >
                                               <span className="material-symbols-outlined text-[16px]">list</span> Elegir de lista
                                           </button>
                                       </div>
                                   ) : (
                                       <div className="flex-1 flex items-center gap-2">
                                           <select 
                                               value={n.cargo} 
                                               onChange={e => {
                                                   const updated = [...editNecesidadesRows];
                                                   updated[idx].cargo = e.target.value;
                                                   setEditNecesidadesRows(updated);
                                               }} 
                                               className="w-full text-xs p-2.5 border border-slate-200 bg-white rounded-lg outline-none uppercase font-bold text-slate-700"
                                           >
                                               <option value="">-- SELECCIONAR CARGO --</option>
                                               {availableProcessCargos.map(cName => <option key={cName} value={cName}>{cName}</option>)}
                                           </select>
                                           <button 
                                               type="button" 
                                               onClick={() => {
                                                   const updated = [...editNecesidadesRows];
                                                   updated[idx].isCustom = true;
                                                   setEditNecesidadesRows(updated);
                                               }}
                                               className="p-2 text-primary hover:text-primary/80 bg-white border border-primary/20 rounded-lg shrink-0 text-xs font-bold flex items-center gap-1"
                                               title="Escribir cargo libre"
                                           >
                                               <span className="material-symbols-outlined text-[16px]">edit</span> Escribir cargo nuevo
                                           </button>
                                       </div>
                                   )}
                                </div>
                                <div className="w-32 flex items-center gap-2 shrink-0">
                                    <span className="text-xs text-slate-500 font-bold">Cant:</span>
                                    <input 
                                        type="number" 
                                        min="0" 
                                        value={n.cantidad} 
                                        onChange={e => {
                                            const updated = [...editNecesidadesRows];
                                            updated[idx].cantidad = parseInt(e.target.value) || 0;
                                            setEditNecesidadesRows(updated);
                                        }} 
                                        className="w-20 text-xs p-2 border border-slate-200 bg-white rounded-lg outline-none text-right font-mono font-bold" 
                                    />
                                </div>
                                <button 
                                    type="button" 
                                    onClick={() => {
                                        const updated = editNecesidadesRows.filter((_, i) => i !== idx);
                                        setEditNecesidadesRows(updated);
                                    }} 
                                    className="text-red-400 hover:text-red-600 p-1.5 shrink-0 transition-colors"
                                >
                                    <span className="material-symbols-outlined">delete</span>
                                </button>
                            </div>
                        ))}
                    </div>
                )}
    </div>
    </div>
      )}

      {/* SORTEOS TAB */}
      {!loading && activeTab === 'sorteos' && (
          <div className={isFullScreen ? "fixed inset-0 z-[100] bg-slate-50 flex flex-col h-screen overflow-hidden p-4 gap-3" : "flex flex-col gap-3 flex-1 min-h-0"}>
              
              {isFullScreen && (
                  <div className="bg-white px-4 py-2.5 rounded-xl border border-slate-200 flex items-center justify-between shadow-sm shrink-0">
                      <h2 className="font-bold text-base text-slate-800 flex items-center gap-2">
                         <span className="material-symbols-outlined text-primary">fullscreen</span>
                         Modo Extendido - Sorteos y Confirmación
                      </h2>
                      <button onClick={() => setIsFullScreen(false)} className="px-3.5 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-lg text-slate-700 font-bold transition-colors text-xs flex items-center gap-1.5">
                          <span className="material-symbols-outlined text-[16px]">close_fullscreen</span> Salir
                      </button>
                  </div>
              )}

              {/* COMPACT 1-ROW TOOLBAR */}
              <div className="bg-white px-3 py-2.5 rounded-xl border border-slate-200 shadow-sm flex flex-wrap gap-2.5 items-center justify-between shrink-0 relative z-40">
                  {/* Select Process + Live Dot */}
                  <div className="flex items-center gap-2.5 flex-1 min-w-[260px] max-w-2xl">
                      <div className="flex items-center gap-2 flex-1 bg-slate-50 rounded-lg px-2 py-1 border border-slate-200/80 focus-within:border-primary focus-within:ring-1 focus-within:ring-primary transition-all">
                          <span className="material-symbols-outlined text-[18px] text-slate-400 shrink-0">event_list</span>
                          <select value={selectedSorteoProceso} onChange={e => setSelectedSorteoProceso(e.target.value)} className="border-none bg-transparent font-black text-slate-800 text-xs sm:text-sm focus:ring-0 outline-none cursor-pointer py-1 w-full truncate">
                               <option value="">-- Seleccionar Proceso --</option>
                               {procesos.map(p => {
                                   const sub = (p as any).modalidad?.nombre || (p as any).simulacro?.nombre || p.asociado_custom || '';
                                   return (
                                       <option key={p.id} value={p.id}>{p.nombre} {sub ? `(${sub})` : ''}</option>
                                   );
                               })}
                          </select>
                      </div>
                      {selectedSorteoProceso && (
                          <div className="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold select-none shrink-0" title="Monitoreo en tiempo real activo. Las confirmaciones y declinaciones se reflejan automáticamente.">
                              <span className="relative flex h-2 w-2">
                                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                              </span>
                              <span>En vivo</span>
                          </div>
                      )}
                  </div>

                  {/* Compact Grouped Actions */}
                  {selectedSorteoProceso && (
                      <div className="flex items-center gap-2 shrink-0">
                          <input type="file" accept=".csv" ref={sortFileInput} onChange={handleSorteoUpload} className="hidden" id="sorteo-csv" />

                          {/* Dropdown: Notificar */}
                          <div className="relative" ref={notifyMenuRef}>
                              <button
                                  type="button"
                                  onClick={() => { setShowNotifyMenu(v => !v); setShowActionsMenu(false); }}
                                  className="bg-primary hover:bg-primary/90 text-white px-3.5 py-2 rounded-lg text-xs font-bold shadow-sm flex items-center gap-1.5 transition-colors"
                              >
                                  <span className="material-symbols-outlined text-[16px]">forward_to_inbox</span>
                                  <span>Notificar</span>
                                  <span className="material-symbols-outlined text-[16px] opacity-80">expand_more</span>
                              </button>
                              {showNotifyMenu && (
                                  <div className="absolute right-0 top-full mt-1.5 w-56 bg-white border border-slate-200 rounded-xl shadow-xl z-50 py-1 overflow-hidden">
                                      <button
                                          type="button"
                                          onClick={() => { setShowNotifyMenu(false); handleOpenEmailModal(); }}
                                          className="w-full text-left px-3.5 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 transition-colors"
                                      >
                                          <span className="material-symbols-outlined text-[17px] text-primary">mail</span>
                                          <div>
                                              <div>Notificar por Correo</div>
                                              <div className="text-[10px] font-normal text-slate-400">Pendientes visibles sin notificar</div>
                                          </div>
                                      </button>
                                      <button
                                          type="button"
                                          onClick={() => { setShowNotifyMenu(false); handleOpenCommModal(); }}
                                          className="w-full text-left px-3.5 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 transition-colors border-t border-slate-100"
                                      >
                                          <span className="material-symbols-outlined text-[17px] text-blue-600">campaign</span>
                                          <div>
                                              <div>Comunicado a Visibles</div>
                                              <div className="text-[10px] font-normal text-slate-400">Aviso general con adjuntos</div>
                                          </div>
                                      </button>
                                  </div>
                              )}
                          </div>

                          {/* Dropdown: Acciones (Importar, Añadir, Reportes) */}
                          <div className="relative" ref={actionsMenuRef}>
                              <button
                                  type="button"
                                  onClick={() => { setShowActionsMenu(v => !v); setShowNotifyMenu(false); }}
                                  className="bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 px-3.5 py-2 rounded-lg text-xs font-bold shadow-sm flex items-center gap-1.5 transition-colors"
                              >
                                  <span className="material-symbols-outlined text-[16px]">tune</span>
                                  <span>Acciones</span>
                                  <span className="material-symbols-outlined text-[16px] text-slate-400">expand_more</span>
                              </button>
                              {showActionsMenu && (
                                  <div className="absolute right-0 top-full mt-1.5 w-52 bg-white border border-slate-200 rounded-xl shadow-xl z-50 py-1 overflow-hidden">
                                      <button
                                          type="button"
                                          onClick={() => { setShowActionsMenu(false); setIsImportSorteosModalOpen(true); }}
                                          className="w-full text-left px-3.5 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 transition-colors"
                                      >
                                          <span className="material-symbols-outlined text-[17px] text-slate-500">upload_file</span>
                                          <span>Importar CSV</span>
                                      </button>
                                      <button
                                          type="button"
                                          onClick={() => { setShowActionsMenu(false); setShowAddSorteo(v => !v); }}
                                          className="w-full text-left px-3.5 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 transition-colors border-t border-slate-100"
                                      >
                                          <span className="material-symbols-outlined text-[17px] text-indigo-600">{showAddSorteo ? 'close' : 'person_add'}</span>
                                          <span>{showAddSorteo ? 'Cerrar formulario Añadir' : 'Añadir persona'}</span>
                                      </button>
                                      <button
                                          type="button"
                                          onClick={() => { setShowActionsMenu(false); setIsReportModalOpen(true); }}
                                          className="w-full text-left px-3.5 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 transition-colors border-t border-slate-100"
                                      >
                                          <span className="material-symbols-outlined text-[17px] text-emerald-600">print</span>
                                          <span>Reportes (PDF / Excel)</span>
                                      </button>
                                  </div>
                              )}
                          </div>

                          {!isFullScreen && (
                              <button
                                  type="button"
                                  onClick={() => setIsFullScreen(true)}
                                  title="Modo Extendido (Pantalla completa)"
                                  className="bg-slate-800 text-white p-2 rounded-lg hover:bg-slate-900 shadow-sm flex items-center justify-center transition-colors"
                              >
                                  <span className="material-symbols-outlined text-[18px]">fullscreen</span>
                              </button>
                          )}
                      </div>
                  )}
              </div>

              {selectedSorteoProceso && (
                  <div className={`flex gap-3 animate-in fade-in flex-1 min-h-0 overflow-hidden ${isFullScreen ? 'flex-row' : 'flex-col'}`}>
                     
                     {/* LEFT COLUMN (Table & Tools) */}
                     <div className="flex flex-col gap-3 flex-1 min-h-0 overflow-hidden">
                         {/* Compact 1-Line Progress Strip + Modal for Cargo Cards */}
                         {!isFullScreen && sorteoDashboardStats.length > 0 && (() => {
                             const totalConfirmados = sorteoDashboardStats.reduce((acc, s) => acc + s.confirmados, 0);
                             const totalRequeridos = sorteoDashboardStats.reduce((acc, s) => acc + s.requerida, 0);
                             const totalPendientes = sorteoDashboardStats.reduce((acc, s) => acc + s.pendientes, 0);
                             const pctGlobal = totalRequeridos > 0 ? Math.min(100, Math.round((totalConfirmados / totalRequeridos) * 100)) : 0;
                             const pinnedStat = pinnedCargo ? sorteoDashboardStats.find(s => s.cargo === pinnedCargo) : null;
                             const pinnedPct = pinnedStat && pinnedStat.requerida > 0 ? Math.min(100, Math.round((pinnedStat.confirmados / pinnedStat.requerida) * 100)) : 0;
                             return (
                             <>
                                 <div className="bg-white rounded-xl border border-slate-200 shadow-sm shrink-0 px-4 py-2 flex flex-wrap items-center justify-between gap-3">
                                     <div className="flex flex-wrap items-center gap-2.5">
                                         <span className="material-symbols-outlined text-primary text-[18px]">monitoring</span>
                                         <span className="font-bold text-slate-900 text-xs sm:text-sm">Progreso de Confirmaciones</span>
                                         <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                                             {totalConfirmados} / {totalRequeridos} confirmados
                                         </span>
                                         {totalPendientes > 0 && (
                                             <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                                                 {totalPendientes} pendientes
                                             </span>
                                         )}
                                         <div className="hidden sm:flex items-center gap-2 ml-1">
                                             <div className="w-24 bg-slate-100 rounded-full h-2 overflow-hidden border border-slate-200">
                                                 <div className="bg-emerald-500 h-full transition-all duration-300" style={{ width: `${pctGlobal}%` }} />
                                             </div>
                                             <span className="text-[11px] font-bold text-slate-500">{pctGlobal}%</span>
                                         </div>

                                         {pinnedStat && (
                                             <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-amber-50/90 border border-amber-200 text-amber-950 ml-1 shadow-2xs">
                                                 <span className="material-symbols-outlined text-[15px] text-amber-600">push_pin</span>
                                                 <span className="text-[11px] font-black uppercase tracking-tight max-w-[200px] truncate" title={pinnedStat.cargo}>
                                                     {pinnedStat.cargo}
                                                 </span>
                                                 <span className={`text-[11px] font-black ${pinnedPct >= 100 ? 'text-emerald-700' : 'text-amber-900'}`}>
                                                     {pinnedStat.confirmados} / {pinnedStat.requerida}
                                                 </span>
                                                 <div className="hidden md:flex items-center gap-1.5">
                                                     <div className="w-16 bg-amber-100 rounded-full h-1.5 overflow-hidden border border-amber-200/80">
                                                         <div className={`h-full transition-all duration-300 ${pinnedPct >= 100 ? 'bg-emerald-500' : 'bg-amber-500'}`} style={{ width: `${pinnedPct}%` }} />
                                                     </div>
                                                     <span className="text-[10px] font-bold text-amber-700">{pinnedPct}%</span>
                                                 </div>
                                                 {pinnedStat.pendientes > 0 && (
                                                     <span className="text-[10px] font-bold text-indigo-700 bg-white/80 px-1.5 py-0.5 rounded border border-amber-200/80">
                                                         {pinnedStat.pendientes} pend.
                                                     </span>
                                                 )}
                                                 <button
                                                     type="button"
                                                     onClick={() => togglePinCargo(pinnedStat.cargo)}
                                                     title="Desanclar rubro"
                                                     className="text-amber-600 hover:text-rose-600 hover:bg-amber-100 rounded p-0.5 transition-colors leading-none"
                                                 >
                                                     <span className="material-symbols-outlined text-[14px]">close</span>
                                                 </button>
                                             </div>
                                         )}
                                     </div>

                                     <button
                                         type="button"
                                         onClick={() => { setIsProgressMinimized(false); setShowConfirmProgress(true); }}
                                         className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 transition-colors"
                                     >
                                         <span className="material-symbols-outlined text-[16px]">grid_view</span>
                                         Cuadro por Cargo
                                     </button>
                                 </div>

                                 {showConfirmProgress && !isProgressMinimized && (
                                     <div className="fixed inset-0 z-[220] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs" onClick={() => setShowConfirmProgress(false)}>
                                         <div className="bg-white rounded-2xl w-full max-w-5xl max-h-[85vh] shadow-2xl border border-slate-200 flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
                                             <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
                                                 <div className="flex items-center gap-2.5">
                                                     <span className="material-symbols-outlined text-primary">monitoring</span>
                                                     <h3 className="font-bold text-slate-900 text-sm">Progreso por Cargo</h3>
                                                     <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-white text-slate-700 border border-slate-200">
                                                         {totalConfirmados} / {totalRequeridos} confirmados
                                                     </span>
                                                 </div>
                                                 <div className="flex items-center gap-1.5">
                                                     <button
                                                         type="button"
                                                         onClick={openShareTrackingModal}
                                                         title="Generar enlace público de solo lectura por rubro"
                                                         className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 text-xs font-bold transition-colors"
                                                     >
                                                         <span className="material-symbols-outlined text-[15px]">share</span>
                                                         Compartir link
                                                     </button>
                                                     <button
                                                         type="button"
                                                         onClick={() => setIsProgressMinimized(true)}
                                                         title="Minimizar en esquina (seguir viendo en vivo)"
                                                         className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-200/60 transition-colors flex items-center gap-1 text-xs font-bold"
                                                     >
                                                         <span className="material-symbols-outlined text-[18px]">picture_in_picture_alt</span>
                                                     </button>
                                                     <button type="button" onClick={() => setShowConfirmProgress(false)} title="Cerrar" className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition-colors">
                                                         <span className="material-symbols-outlined text-[20px]">close</span>
                                                     </button>
                                                 </div>
                                             </div>
                                             <div className="p-5 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                                     {sorteoDashboardStats.map(stat => {
                                         const pct = stat.requerida > 0 ? Math.round((stat.confirmados / stat.requerida) * 100) : 0;
                                         const isPinned = pinnedCargo === stat.cargo;
                                         return (
                                            <div key={stat.cargo} className={`p-3 rounded-xl border bg-white flex flex-col relative overflow-hidden transition-all hover:bg-slate-50 ${isPinned ? 'border-amber-400 ring-1 ring-amber-300' : pct >= 100 ? 'border-emerald-200' : 'border-slate-200'}`}>
                                                <div className="flex items-start justify-between gap-2 mb-2 min-h-[28px]">
                                                    <div className="font-bold text-[10px] text-slate-600 uppercase tracking-wider leading-tight">{stat.cargo}</div>
                                                    <button
                                                        type="button"
                                                        onClick={() => togglePinCargo(stat.cargo)}
                                                        title={isPinned ? 'Desanclar de la barra' : 'Anclar en barra de progreso'}
                                                        className={`p-1 rounded-lg transition-colors shrink-0 ${
                                                            isPinned
                                                                ? 'bg-amber-100 text-amber-700 hover:bg-amber-200'
                                                                : 'text-slate-400 hover:text-amber-600 hover:bg-slate-100'
                                                        }`}
                                                    >
                                                        <span className="material-symbols-outlined text-[15px]">push_pin</span>
                                                    </button>
                                                </div>
                                                <div className="flex items-end gap-1.5">
                                                    <span className={`text-2xl font-black leading-none ${pct >= 100 ? 'text-emerald-600' : 'text-slate-900'}`}>{stat.confirmados}</span>
                                                    <span className="text-xs font-medium text-slate-500 mb-0.5 whitespace-nowrap">/ {stat.requerida} requeridos</span>
    </div>
                                                <div className="mt-2 flex flex-wrap items-center gap-1.5 mb-2">
                                                    <span className="text-[10px] font-bold text-indigo-600 flex items-center gap-1 bg-indigo-50 px-1.5 py-0.5 rounded">
                                                        <span className="material-symbols-outlined text-[13px]">hourglass_top</span>
                                                        {stat.pendientes} pend.
                                                    </span>
                                                    <span className={`text-[10px] font-bold flex items-center gap-0.5 px-1.5 py-0.5 rounded ${stat.expirados > 0 ? 'bg-orange-50 text-orange-700' : 'bg-slate-50 text-slate-400'}`} title="Expirados">
                                                        <span className="material-symbols-outlined text-[12px]">timer_off</span>
                                                        {stat.expirados} exp.
                                                    </span>
                                                    <span className={`text-[10px] font-bold flex items-center gap-0.5 px-1.5 py-0.5 rounded ${stat.rechazados > 0 ? 'bg-rose-50 text-rose-700' : 'bg-slate-50 text-slate-400'}`} title="Rechazados">
                                                        <span className="material-symbols-outlined text-[12px]">cancel</span>
                                                        {stat.rechazados} rech.
                                                    </span>
                                                </div>
                                                
                                                {stat.confirmados > 0 && (() => {
                                                    const hasExistingSchedule = sorteos.some(
                                                        s => s.cargo === stat.cargo && 
                                                             s.estado_confirmacion === 'Confirmado' && 
                                                             s.horario_data && 
                                                             Array.isArray(s.horario_data) && 
                                                             s.horario_data.length > 0
                                                    );
                                                    return (
                                                        <div className="mt-2 flex flex-col gap-1.5 w-full">
                                                            <button 
                                                                onClick={() => {
                                                                    const filtered = sorteos.filter(s => s.cargo === stat.cargo && s.estado_confirmacion === 'Confirmado');
                                                                    setScheduleBuilderUsers(filtered);
                                                                    setScheduleBuilderCargo(stat.cargo);
                                                                    setScheduleBuilderProcesoName(procesos.find(p => p.id === selectedSorteoProceso)?.nombre || 'Proceso Activo');
                                                                    setScheduleBuilderOpen(true);
                                                                }}
                                                                className={`w-full text-[10px] font-black uppercase tracking-wider py-1.5 rounded-lg active:scale-95 transition-all flex items-center justify-center gap-1 ${
                                                                    hasExistingSchedule 
                                                                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100' 
                                                                        : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                                                                }`}
                                                            >
                                                                <span className="material-symbols-outlined text-[14px]">
                                                                    {hasExistingSchedule ? 'calendar_month' : 'calendar_add_on'}
                                                                </span> 
                                                                {hasExistingSchedule ? 'Ver Horario' : 'Generar Horario'}
                                                            </button>

                                                            {hasExistingSchedule && (() => {
                                                                const alertKey = makeRubroAlertKey(selectedSorteoProceso, stat.cargo);
                                                                const isAlertActive = !!enabledAlertRubros[alertKey];
                                                                return (
                                                                    <>
                                                                        <button 
                                                                            onClick={() => {
                                                                                const filtered = sorteos.filter(s => s.cargo === stat.cargo && s.estado_confirmacion === 'Confirmado');
                                                                                setRubroAttendanceSorteos(filtered);
                                                                                setRubroAttendanceCargo(stat.cargo);
                                                                                setRubroAttendanceProcesoName(procesos.find(p => p.id === selectedSorteoProceso)?.nombre || 'Proceso Activo');
                                                                                setRubroAttendanceOpen(true);
                                                                            }}
                                                                            className="w-full text-[10px] font-black uppercase tracking-wider py-1.5 rounded-lg active:scale-95 transition-all flex items-center justify-center gap-1 bg-rose-600 text-white hover:bg-rose-700 shadow-sm"
                                                                        >
                                                                            <span className="material-symbols-outlined text-[14px]">
                                                                                fingerprint
                                                                            </span> 
                                                                            Control de Asistencia
                                                                        </button>
                                                                        <div
                                                                            className="flex items-center justify-between px-2.5 py-1 rounded-lg bg-slate-50/80 border border-slate-200/70"
                                                                            title="Enviar aviso automático por correo 20 min antes a quienes les toque laborar hoy"
                                                                        >
                                                                            <span className="text-[10px] font-bold text-slate-600 flex items-center gap-1">
                                                                                <span className={`material-symbols-outlined text-[13px] ${isAlertActive ? 'text-emerald-600' : 'text-slate-400'}`}>
                                                                                    notifications_active
                                                                                </span>
                                                                                Aviso 20m
                                                                            </span>
                                                                            <button
                                                                                type="button"
                                                                                role="switch"
                                                                                aria-checked={isAlertActive}
                                                                                disabled={togglingAlertKey === alertKey}
                                                                                onClick={() => handleToggleShiftAlert(stat.cargo)}
                                                                                className={`relative inline-flex h-4 w-7 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none disabled:opacity-50 ${
                                                                                    isAlertActive ? 'bg-emerald-500' : 'bg-slate-300'
                                                                                }`}
                                                                            >
                                                                                <span
                                                                                    className={`pointer-events-none inline-block h-3 w-3 transform rounded-full bg-white shadow transition duration-200 ease-in-out ${
                                                                                        isAlertActive ? 'translate-x-3' : 'translate-x-0'
                                                                                    }`}
                                                                                />
                                                                            </button>
                                                                        </div>
                                                                    </>
                                                                );
                                                            })()}
    </div>
                                                    );
                                                })()}

                                                <div className="absolute bottom-0 left-0 h-1.5 bg-slate-100 w-full" />
                                                <div className={`absolute bottom-0 left-0 h-1.5 transition-all ${pct >= 100 ? 'bg-emerald-500' : 'bg-primary'}`} style={{ width: `${Math.min(pct, 100)}%` }} />
    </div>
                                         )
                                     })}
                                             </div>
                                         </div>
                                     </div>
                                 )}

                                 {showConfirmProgress && isProgressMinimized && (
                                     <div className="fixed bottom-4 right-4 z-[220] w-80 bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col">
                                         <div className="px-3.5 py-2.5 bg-slate-900 text-white flex items-center justify-between gap-2">
                                             <div className="flex items-center gap-2 min-w-0">
                                                 <span className="relative flex h-2 w-2 shrink-0">
                                                     <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                                                     <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400"></span>
                                                 </span>
                                                 <span className="text-xs font-bold truncate">Progreso en vivo</span>
                                                 <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-white/15 text-white shrink-0">
                                                     {totalConfirmados}/{totalRequeridos}
                                                 </span>
                                             </div>
                                             <div className="flex items-center gap-0.5 shrink-0">
                                                 <button
                                                     type="button"
                                                     onClick={() => setIsProgressMinimized(false)}
                                                     title="Expandir cuadro"
                                                     className="p-1 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
                                                 >
                                                     <span className="material-symbols-outlined text-[16px]">open_in_full</span>
                                                 </button>
                                                 <button
                                                     type="button"
                                                     onClick={() => { setIsProgressMinimized(false); setShowConfirmProgress(false); }}
                                                     title="Cerrar"
                                                     className="p-1 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
                                                 >
                                                     <span className="material-symbols-outlined text-[16px]">close</span>
                                                 </button>
                                             </div>
                                         </div>
                                         <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
                                             {[...sorteoDashboardStats]
                                                 .sort((a, b) => (a.cargo === pinnedCargo ? -1 : b.cargo === pinnedCargo ? 1 : 0))
                                                 .map(stat => {
                                                     const pct = stat.requerida > 0 ? Math.min(100, Math.round((stat.confirmados / stat.requerida) * 100)) : 0;
                                                     const isPinned = pinnedCargo === stat.cargo;
                                                     return (
                                                         <div key={stat.cargo} className={`px-3.5 py-2 flex flex-col gap-1 ${isPinned ? 'bg-amber-50/70' : 'hover:bg-slate-50'}`}>
                                                             <div className="flex items-center justify-between gap-2">
                                                                 <span className="text-[10px] font-bold text-slate-700 uppercase truncate flex items-center gap-1" title={stat.cargo}>
                                                                     {isPinned && <span className="material-symbols-outlined text-[12px] text-amber-600 shrink-0">push_pin</span>}
                                                                     <span className="truncate">{stat.cargo}</span>
                                                                 </span>
                                                                 <span className={`text-[11px] font-black shrink-0 ${pct >= 100 ? 'text-emerald-600' : 'text-slate-900'}`}>
                                                                     {stat.confirmados}/{stat.requerida}
                                                                 </span>
                                                             </div>
                                                             <div className="flex items-center justify-between gap-2">
                                                                 <div className="flex-1 bg-slate-100 rounded-full h-1.5 overflow-hidden">
                                                                     <div className={`h-full transition-all duration-300 ${pct >= 100 ? 'bg-emerald-500' : 'bg-primary'}`} style={{ width: `${pct}%` }} />
                                                                 </div>
                                                                 <div className="flex items-center gap-1.5 text-[9px] font-bold shrink-0">
                                                                     {stat.pendientes > 0 && <span className="text-indigo-600">{stat.pendientes}p</span>}
                                                                     {stat.expirados > 0 && <span className="text-orange-600">{stat.expirados}e</span>}
                                                                     {stat.rechazados > 0 && <span className="text-rose-600">{stat.rechazados}r</span>}
                                                                 </div>
                                                             </div>
                                                         </div>
                                                     );
                                                 })}
                                         </div>
                                     </div>
                                 )}
                             </>
                             );
                         })()}

                         {showAddSorteo && (
                             <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm flex flex-col gap-4 overflow-visible relative border-t-4 border-t-slate-800 shrink-0">
                             <div className="flex flex-wrap items-center justify-between gap-2">
                                 <h4 className="font-bold text-slate-900 text-sm">Añadir Persona al Sorteo</h4>
                                 <button
                                     type="button"
                                     onClick={() => openDniLookupModal('sorteo', newSorteo.dni)}
                                     className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 transition-colors"
                                     title="Buscar datos oficiales por número de DNI (RENIEC / APIsPERU) si no figura en el directorio"
                                 >
                                     <span className="material-symbols-outlined text-[16px]">person_search</span>
                                     Nuevo DNI (RENIEC)
                                 </button>
                             </div>
                             <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                                 <div className="relative">
                                     <input 
                                         type="text" 
                                         placeholder="DNI (8 dígitos para autocompletar)" 
                                         value={newSorteo.dni} 
                                         onChange={e => handleDniInputChange(e.target.value)} 
                                         className="w-full border border-slate-200 rounded-lg p-2.5 text-xs focus:ring-1 focus:ring-primary outline-none font-mono font-bold" 
                                     />
                                     {/^\d{8}$/.test(newSorteo.dni.trim()) && !showDirSearch && !newSorteo.nombres.trim() && (
                                         <button
                                             type="button"
                                             onClick={() => openDniLookupModal('sorteo', newSorteo.dni)}
                                             className="mt-1 text-[11px] font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-1"
                                         >
                                             <span className="material-symbols-outlined text-[14px]">search</span>
                                             ¿No figura en Directorio? Buscar {newSorteo.dni.trim()} en RENIEC
                                         </button>
                                     )}
                                 </div>
                                 
                                 <div className="relative">
                                     <input 
                                         type="text" 
                                         placeholder="NOMBRES O DNI (Escribe para buscar)" 
                                         value={newSorteo.nombres} 
                                         onChange={e => searchDirectorioAutocomplete(e.target.value)} 
                                         onFocus={() => { if (dirSearchResults.length > 0) setShowDirSearch(true); }} 
                                         className="w-full border border-slate-200 rounded-lg p-2.5 text-xs focus:ring-1 focus:ring-primary outline-none uppercase font-bold" 
                                     />
                                     {showDirSearch && (
                                         <div className="absolute z-50 top-full mt-1 left-0 right-0 bg-white border border-slate-200 rounded-xl shadow-2xl overflow-hidden max-h-64 overflow-y-auto">
                                            <div className="p-2 bg-slate-50 border-b border-slate-100 text-[10px] font-bold text-slate-500 flex justify-between items-center">
                                                <span>COINCIDENCIAS EN DIRECTORIO ({dirSearchResults.length})</span>
                                                <button onClick={() => setShowDirSearch(false)} className="text-slate-400 hover:text-slate-700">✕</button>
                                            </div>
                                            {dirSearchResults.map(p => (
                                                <button 
                                                    key={p.id} 
                                                    onClick={() => handleSelectPersonForSorteo(p)} 
                                                    className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 border-b border-slate-100 last:border-0 transition-colors flex flex-col gap-0.5"
                                                >
                                                    <div className="text-xs font-bold text-slate-800">{p.nombre}</div>
                                                    <div className="flex items-center gap-2 text-[10px] text-slate-500">
                                                        <span className="font-mono font-bold bg-slate-100 px-1.5 py-0.5 rounded text-slate-700 border border-slate-200">{p.dni}</span>
                                                        <span>{p.departamento_cargo || p.condicion || 'Sin Área'}</span>
                                                        {p.telefono && <span className="text-slate-400">· Cel: {p.telefono}</span>}
                                                    </div>
                                                </button>
                                            ))}
                                            <button onClick={() => setShowDirSearch(false)} className="w-full text-center text-[10px] font-bold text-slate-400 p-2 bg-slate-50 hover:text-slate-600">Cerrar sugerencias</button>
                                         </div>
                                     )}
                                 </div>
                                 
                                 <select value={newSorteo.cargo} onChange={e=>setNewSorteo({...newSorteo, cargo: e.target.value})} className="border border-slate-200 rounded-lg p-2.5 text-xs focus:ring-1 focus:ring-primary outline-none uppercase font-bold text-slate-700">
                                       <option value="">-- SELECCIONAR CARGO --</option>
                                       {availableProcessCargos.map(cName => <option key={cName} value={cName}>{cName}</option>)}
                                 </select>
                                 
                                 <select value={newSorteo.condicion_sorteo} onChange={e=>setNewSorteo({...newSorteo, condicion_sorteo: e.target.value})} className="border border-slate-200 rounded-lg p-2.5 text-xs focus:ring-1 focus:ring-primary outline-none">
                                     <option value="Titular">Titular</option>
                                     <option value="Suplente">Suplente</option>
                                 </select>
                                 <input type="email" placeholder="CORREO ELECTRÓNICO (Opcional)" value={newSorteo.email_personal} onChange={e=>setNewSorteo({...newSorteo, email_personal: e.target.value})} className="border border-slate-200 rounded-lg p-2.5 text-xs focus:ring-1 focus:ring-primary outline-none" />
                                 <input type="text" placeholder="TELÉFONO (Opcional)" value={newSorteo.telefono} onChange={e=>setNewSorteo({...newSorteo, telefono: e.target.value})} className="border border-slate-200 rounded-lg p-2.5 text-xs focus:ring-1 focus:ring-primary outline-none" />
    </div>
                             <div className="flex justify-end pt-2 border-t border-slate-100">
                                 <button onClick={handleSaveNewSorteo} className="bg-slate-900 hover:bg-black text-white px-6 py-2 rounded-lg text-xs font-bold transition-all shadow-md">Guardar</button>
    </div>
    </div>
                     )}

                     {/* Table Container */}
                     <div className="bg-white rounded-xl border border-slate-200 shadow-sm flex flex-col flex-1 min-h-0 overflow-hidden">
                        <div className="px-3 py-2 border-b border-slate-100 bg-slate-50 rounded-t-xl flex flex-col gap-2 relative z-30 shrink-0">
                            <div className="flex flex-wrap gap-2 items-center">
                                <div className="flex bg-white border border-slate-200 rounded-lg overflow-hidden focus-within:ring-1 focus-within:ring-primary">
                                    <span className="material-symbols-outlined text-slate-400 px-2 py-1.5 text-[17px]">search</span>
                                    <input type="text" placeholder="Buscar DNI o Nombre..." value={sorteoFilters.search} onChange={e => setSorteoFilters({...sorteoFilters, search: e.target.value})} className="py-1.5 pr-2 text-xs outline-none w-48 sm:w-56 text-slate-700 font-medium" />
                                </div>

                                {/* Selector múltiple de Cargos */}
                                <div className="relative" ref={cargoDropdownRef}>
                                    <button
                                        type="button"
                                        onClick={() => setShowCargoFilterDropdown(v => !v)}
                                        className={`p-2 px-3 text-xs border rounded-lg outline-none cursor-pointer flex items-center gap-2 transition-colors ${
                                            sorteoFilters.cargos.length > 0
                                                ? 'bg-indigo-50 border-indigo-300 text-indigo-800 font-bold'
                                                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                                        }`}
                                    >
                                        <span className="max-w-[230px] truncate">
                                            {sorteoFilters.cargos.length === 0
                                                ? 'Todos los Cargos'
                                                : sorteoFilters.cargos.length === 1
                                                    ? sorteoFilters.cargos[0]
                                                    : `${sorteoFilters.cargos.length} cargos seleccionados`}
                                        </span>
                                        {sorteoFilters.cargos.length > 0 && (
                                            <span className="px-1.5 py-0.5 text-[10px] font-black rounded-full bg-indigo-600 text-white leading-none">
                                                {sorteoFilters.cargos.length}
                                            </span>
                                        )}
                                        <span className="material-symbols-outlined text-[16px] text-slate-400">
                                            {showCargoFilterDropdown ? 'expand_less' : 'expand_more'}
                                        </span>
                                    </button>

                                    {showCargoFilterDropdown && (
                                        <div className="absolute left-0 top-full mt-1.5 w-80 bg-white border border-slate-200 rounded-xl shadow-2xl z-50 overflow-hidden flex flex-col">
                                            <div className="p-2 border-b border-slate-100 bg-slate-50 flex items-center justify-between gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => setSorteoFilters(prev => ({ ...prev, cargos: [] }))}
                                                    className={`text-[11px] font-bold px-2 py-1 rounded-md transition-colors ${
                                                        sorteoFilters.cargos.length === 0
                                                            ? 'bg-slate-800 text-white'
                                                            : 'text-slate-600 hover:bg-slate-200'
                                                    }`}
                                                >
                                                    Todos los Cargos
                                                </button>
                                                <div className="flex items-center gap-1">
                                                    {sorteoFilters.cargos.length > 0 && (
                                                        <button
                                                            type="button"
                                                            onClick={() => setSorteoFilters(prev => ({ ...prev, cargos: [] }))}
                                                            className="text-[11px] font-bold text-rose-600 hover:bg-rose-50 px-2 py-1 rounded-md"
                                                        >
                                                            Limpiar ({sorteoFilters.cargos.length})
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        onClick={() => setShowCargoFilterDropdown(false)}
                                                        className="text-[11px] font-bold text-indigo-700 hover:bg-indigo-50 px-2 py-1 rounded-md"
                                                    >
                                                        Listo
                                                    </button>
                                                </div>
                                            </div>

                                            {uniqueCargosSorteos.length > 5 && (
                                                <div className="p-2 border-b border-slate-100">
                                                    <input
                                                        type="text"
                                                        placeholder="Filtrar cargo..."
                                                        value={cargoFilterSearch}
                                                        onChange={e => setCargoFilterSearch(e.target.value)}
                                                        className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg outline-none focus:border-indigo-400"
                                                    />
                                                </div>
                                            )}

                                            <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
                                                {uniqueCargosSorteos
                                                    .filter(c => !cargoFilterSearch.trim() || c.toLowerCase().includes(cargoFilterSearch.trim().toLowerCase()))
                                                    .map(c => {
                                                        const checked = sorteoFilters.cargos.includes(c);
                                                        return (
                                                            <label
                                                                key={c}
                                                                className={`flex items-center justify-between gap-2 px-3 py-2 text-xs cursor-pointer transition-colors select-none ${
                                                                    checked ? 'bg-indigo-50/70 text-indigo-900 font-bold' : 'hover:bg-slate-50 text-slate-700'
                                                                }`}
                                                            >
                                                                <span className="flex items-center gap-2 min-w-0">
                                                                    <input
                                                                        type="checkbox"
                                                                        checked={checked}
                                                                        onChange={() => toggleCargoFilter(c)}
                                                                        className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 shrink-0"
                                                                    />
                                                                    <span className="truncate" title={c}>{c}</span>
                                                                </span>
                                                                <span className="text-[10px] font-mono font-bold text-slate-400 shrink-0">
                                                                    {cargoCountsSorteos[c] || 0}
                                                                </span>
                                                            </label>
                                                        );
                                                    })}
                                            </div>
                                        </div>
                                    )}
                                </div>

                                <select value={sorteoFilters.condicion} onChange={e => setSorteoFilters({...sorteoFilters, condicion: e.target.value})} className="py-1.5 px-2.5 text-xs border border-slate-200 rounded-lg outline-none cursor-pointer bg-white">
                                    <option value="">Toda Condición</option>
                                    {uniqueCondicionesSorteos.map(c => <option key={c} value={c}>{c}</option>)}
                                </select>
                                <select value={sorteoFilters.estado} onChange={e => setSorteoFilters({...sorteoFilters, estado: e.target.value})} className="py-1.5 px-2.5 text-xs border border-slate-200 rounded-lg outline-none cursor-pointer bg-white">
                                    <option value="">Todos los Estados</option>
                                    {uniqueEstadosSorteos.map(e => <option key={e} value={e}>{e}</option>)}
                                </select>
                                <select value={sorteoFilters.huella} onChange={e => setSorteoFilters({...sorteoFilters, huella: e.target.value})} className="py-1.5 px-2.5 text-xs border border-slate-200 rounded-lg outline-none cursor-pointer bg-white font-medium text-slate-700">
                                    <option value="">Todas las Huellas ({huellaStats.total})</option>
                                    <option value="con_huella">🟢 Con Huella ({huellaStats.conHuella})</option>
                                    <option value="sin_huella">🔴 Sin Huella ({huellaStats.sinHuella})</option>
                                </select>
                                {(sorteoFilters.search || sorteoFilters.cargos.length > 0 || sorteoFilters.condicion || sorteoFilters.estado || sorteoFilters.huella) && (
                                    <button
                                        type="button"
                                        onClick={() => setSorteoFilters({ search: '', cargos: [], condicion: '', estado: '', huella: '' })}
                                        className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-rose-600 bg-rose-50 hover:bg-rose-100 border border-rose-200 transition-colors"
                                    >
                                        ✕ Limpiar
                                    </button>
                                )}
                                <span className="ml-auto text-[11px] font-bold text-slate-500">
                                    Mostrando {filteredSorteos.length} de {sorteos.length}
                                </span>
                            </div>

                            {sorteoFilters.cargos.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                    <span className="text-[10px] font-bold text-slate-400 uppercase">Cargos activos:</span>
                                    {sorteoFilters.cargos.map(c => (
                                        <button
                                            key={c}
                                            type="button"
                                            onClick={() => toggleCargoFilter(c)}
                                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 text-indigo-800 border border-indigo-200 hover:bg-indigo-200/70 transition-colors"
                                            title="Quitar cargo del filtro"
                                        >
                                            <span>{c}</span>
                                            <span className="text-indigo-500 font-black">×</span>
                                        </button>
                                    ))}
                                    <button
                                        type="button"
                                        onClick={() => setSorteoFilters(prev => ({ ...prev, cargos: [] }))}
                                        className="text-[11px] font-bold text-rose-600 hover:underline ml-1"
                                    >
                                        Quitar todos
                                    </button>
                                </div>
                            )}
                        </div>
                        <div className="flex-1 min-h-0 overflow-auto">
                            <table className="w-full text-left border-collapse">
                                <thead className="bg-slate-50 uppercase text-[10px] font-black text-slate-500 tracking-wider sticky top-0 z-10 shadow-xs">
                                   <tr>
                                       <th className="py-2.5 px-3 border-b border-slate-200 text-center w-12">N°</th>
                                       <th className="py-2.5 px-3 border-b border-slate-200">Personal</th>
                                       <th className="py-2.5 px-3 border-b border-slate-200">Cargo</th>
                                       <th className="py-2.5 px-3 border-b border-slate-200">Condición</th>
                                       <th className="py-2.5 px-3 border-b border-slate-200">Contacto</th>
                                       <th className="py-2.5 px-3 border-b border-slate-200">Estado Confirmación</th>
                                       <th className="py-2.5 px-3 border-b border-slate-200 text-center">Acción Manual</th>
                                   </tr>
                                </thead>
                                <tbody className="text-xs text-slate-700 divide-y divide-slate-100">
                                   {filteredSorteos.map((s, idx) => (
                                       <tr key={s.id} className={`transition-all border-b border-slate-100 last:border-b-0 ${getCargoColorStyle(s.cargo)}`}>
                                           <td className="py-2 px-3 font-mono font-bold text-slate-400 text-center">
                                              {idx + 1}
                                           </td>
                                           <td className="py-2 px-3">
                                              <div className="flex items-center gap-2.5">
                                                 {/* LED Indicador de Huella Asignada */}
                                                 <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        setEnrollPerson({
                                                            id: s.id,
                                                            dni: s.dni,
                                                            nombre: s.nombres,
                                                            nombres: s.nombres,
                                                            cargo: s.cargo,
                                                            departamento_cargo: s.cargo,
                                                            condicion: s.condicion_sorteo,
                                                            has_fingerprint: s.has_fingerprint
                                                        });
                                                        setEnrollModalOpen(true);
                                                    }}
                                                    className="group/led relative p-0.5 rounded-full hover:bg-slate-100 transition-all focus:outline-none flex-shrink-0"
                                                    title={s.has_fingerprint ? "Huella Asignada: REGISTRADA (Clic para verificar o re-enrolar)" : "Huella Asignada: NO REGISTRADA (Clic para enrolar huella)"}
                                                 >
                                                    <span 
                                                        className={`inline-block w-2.5 h-2.5 rounded-full transition-transform group-hover/led:scale-125 ${
                                                            s.has_fingerprint 
                                                                ? 'bg-emerald-500 ring-2 ring-emerald-200 shadow-[0_0_8px_rgba(16,185,129,0.85)]' 
                                                                : 'bg-rose-500 ring-2 ring-rose-200 shadow-[0_0_8px_rgba(244,63,94,0.75)]'
                                                        }`}
                                                    />
                                                 </button>

                                                 <div className="min-w-0">
                                                    <p className="font-bold text-slate-900 leading-tight flex items-center gap-1">
                                                       <span className="truncate">{s.nombres}</span>
                                                       {s.notificado && <span className="bg-blue-100 text-blue-700 text-[8px] px-1.5 py-0.5 rounded-sm font-black uppercase tracking-wider ml-1 flex-shrink-0" title="Notificado por Correo">Notificado</span>}
                                                    </p>
                                                    <p className="font-mono text-[10px] text-slate-500 mt-0.5">{s.dni}</p>
                                                 </div>
                                              </div>
                                           </td>
                                           <td className="py-2 px-3 font-bold text-slate-700 text-[10px] uppercase leading-tight max-w-[210px]">
                                              {s.cargo}
                                           </td>
                                           <td className="py-2 px-3">
                                              <span className={`px-2 py-0.5 rounded-md font-black text-[9px] uppercase tracking-wider ${s.condicion_sorteo.toLowerCase() === 'titular' ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-500'}`}>
                                                 {s.condicion_sorteo}
                                              </span>
                                           </td>
                                           <td className="py-2 px-3 text-[11px]">
                                              {s.email_personal && <p className="text-primary truncate max-w-[240px]" title={s.email_personal}>{s.email_personal}</p>}
                                              {s.telefono && (
                                                  <div className="flex items-center gap-1 mt-0.5">
                                                      <span className="text-slate-500 font-mono">{s.telefono}</span>
                                                      <button 
                                                          type="button"
                                                          onClick={(e) => { e.stopPropagation(); openWhatsAppChat(s); }} 
                                                          title="Enviar Recordatorio por WhatsApp" 
                                                          className="text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50 p-0.5 rounded transition-colors inline-flex items-center"
                                                      >
                                                          <span className="material-symbols-outlined text-[15px]">chat</span>
                                                      </button>
                                                  </div>
                                              )}
                                           </td>
                                       <td className="py-2 px-3">
                                           {s.estado_confirmacion === 'Pendiente' && (!s.fecha_limite_confirmacion || new Date(s.fecha_limite_confirmacion).getTime() >= new Date().getTime()) && <span className="bg-yellow-100 text-yellow-700 px-2 py-0.5 rounded font-bold text-[10px] uppercase">Pendiente</span>}
                                           {s.estado_confirmacion === 'Pendiente' && s.fecha_limite_confirmacion && new Date(s.fecha_limite_confirmacion).getTime() < new Date().getTime() && <span title="Tiempo límite finalizado" className="bg-orange-100 text-orange-800 px-2 py-0.5 rounded font-bold text-[10px] uppercase flex items-center gap-1 w-fit cursor-help"><span className="material-symbols-outlined text-[14px]">timer_off</span>Expirado</span>}
                                           {s.estado_confirmacion === 'Confirmado' && <span className="bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded font-bold text-[10px] uppercase flex items-center gap-1 w-fit"><span className="material-symbols-outlined text-[14px]">check_circle</span>Confirmado</span>}
                                           {s.estado_confirmacion === 'Rechazado' && (
                                               <span title={s.motivo_rechazo || 'Sin motivo'} className="bg-red-100 text-red-700 px-2 py-0.5 rounded font-bold text-[10px] uppercase flex items-center gap-1 w-fit cursor-help">
                                                   <span className="material-symbols-outlined text-[14px]">cancel</span>Rechazado
                                               </span>
                                           )}
                                       </td>
                                           <td className="py-2 px-3">
                                                <div className="flex gap-1 justify-center">
                                                    {s.telefono && (
                                                        <button 
                                                            type="button"
                                                            onClick={() => openWhatsAppChat(s)} 
                                                            title="Enviar Recordatorio WhatsApp con Enlace Tokenizado" 
                                                            className="p-1.5 rounded-lg bg-emerald-50 text-emerald-600 hover:bg-emerald-100 transition-colors"
                                                        >
                                                           <span className="material-symbols-outlined text-[16px]">chat</span>
                                                        </button>
                                                    )}
                                                    <button 
                                                        type="button"
                                                        onClick={() => {
                                                            setEnrollPerson({
                                                                id: s.id,
                                                                dni: s.dni,
                                                                nombre: s.nombres,
                                                                nombres: s.nombres,
                                                                cargo: s.cargo,
                                                                departamento_cargo: s.cargo,
                                                                condicion: s.condicion_sorteo,
                                                                has_fingerprint: s.has_fingerprint
                                                            });
                                                            setEnrollModalOpen(true);
                                                        }}
                                                        title={s.has_fingerprint ? "Verificar / Actualizar Huella Digital" : "Enrolar Huella Digital"}
                                                        className={`p-1.5 rounded-lg transition-colors ${
                                                            s.has_fingerprint 
                                                                ? 'bg-emerald-50 text-emerald-600 hover:bg-emerald-100' 
                                                                : 'bg-slate-100 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50'
                                                        }`}
                                                    >
                                                       <span className="material-symbols-outlined text-[16px]">fingerprint</span>
                                                    </button>
                                                    <button onClick={() => confirmParticipant(s.id, 'Confirmado')} title="Confirmar Manual" className="p-1.5 rounded-lg bg-emerald-50 text-emerald-600 hover:bg-emerald-100 transition-colors">
                                                       <span className="material-symbols-outlined text-[16px]">how_to_reg</span>
                                                    </button>
                                                    <button onClick={() => confirmParticipant(s.id, 'Rechazado')} title="Marcar Rechazo" className="p-1.5 rounded-lg bg-red-50 text-red-600 hover:bg-red-100 transition-colors">
                                                       <span className="material-symbols-outlined text-[16px]">person_off</span>
                                                    </button>
                                                </div>
                                           </td>
                                       </tr>
                                   ))}
                                   {filteredSorteos.length === 0 && (
                                       <tr><td colSpan={7} className="text-center p-8 text-slate-500">No hay registros que coincidan con los filtros o aún no hay personal asignado para este proceso.</td></tr>
                                   )}
                                </tbody>
                            </table>
    </div>
    </div>
    </div>

                  {/* Dashboard (Right Side when fullscreen) */}
                  {isFullScreen && sorteoDashboardStats.length > 0 && (
                      <div className="w-80 flex-shrink-0 flex flex-col gap-3 overflow-y-auto pr-1 pb-4">
                          <div className="sticky top-0 bg-slate-50 pb-2 z-10 border-b border-slate-200/50 mb-1">
                              <h4 className="font-bold text-slate-800 flex items-center gap-2">
                                 <span className="material-symbols-outlined text-primary">monitoring</span>
                                 Progreso
                              </h4>
    </div>
                          {sorteoDashboardStats.map(stat => {
                              const pct = stat.requerida > 0 ? Math.round((stat.confirmados / stat.requerida) * 100) : 0;
                              return (
                                 <div key={stat.cargo} className={`p-3 rounded-xl border bg-white flex flex-col relative overflow-hidden transition-all hover:bg-slate-50 shadow-sm ${pct >= 100 ? 'border-emerald-200' : 'border-slate-200'}`}>
                                     <div className="font-bold text-[10px] text-slate-600 uppercase tracking-wider mb-2 leading-tight min-h-[28px]">{stat.cargo}</div>
                                     <div className="flex items-end gap-1.5 mb-2">
                                         <span className={`text-3xl font-black leading-none tracking-tighter ${pct >= 100 ? 'text-emerald-600' : 'text-slate-900'}`}>{stat.confirmados}</span>
                                         <span className="text-xs font-medium text-slate-500 mb-0.5 whitespace-nowrap">/ {stat.requerida}</span>
    </div>
                                     <div className="text-[10px] font-bold text-blue-600 flex items-center gap-1 bg-blue-50 w-fit px-1.5 py-0.5 rounded border border-blue-100">
                                         <span className="material-symbols-outlined text-[14px]">hourglass_top</span>
                                         {stat.pendientes} pendientes
    </div>
                                     <div className="absolute bottom-0 left-0 h-1.5 bg-slate-100 w-full" />
                                     <div className={`absolute bottom-0 left-0 h-1.5 transition-all ${pct >= 100 ? 'bg-emerald-500' : 'bg-primary'}`} style={{ width: `${Math.min(pct, 100)}%` }} />
    </div>
                              )
                          })}
    </div>
                  )}
    </div>
              )}
    </div>
      )}

      {/* Add Directorio Person Modal */}
      {showAddDirModal && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-in fade-in">
            <div className="bg-white rounded-2xl w-full max-w-lg shadow-xl overflow-hidden flex flex-col">
                <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
                    <h3 className="font-bold text-slate-900 flex items-center gap-2">
                        <span className="material-symbols-outlined text-primary">{editingDirPersonId ? 'edit' : 'person_add'}</span> 
                        {editingDirPersonId ? 'Editar Personal' : 'Agregar Persona al Directorio'}
                    </h3>
                    <button onClick={() => { setShowAddDirModal(false); setEditingDirPersonId(null); setNewDirPerson({ dni: '', nombre: '', condicion: '', departamento_cargo: '', escuela_profesional: '', correo: '', telefono: '' }); }} className="text-slate-400 hover:text-slate-600">
                        <span className="material-symbols-outlined">close</span>
                    </button>
    </div>
                <div className="p-5 overflow-y-auto max-h-[70vh] flex flex-col gap-4 text-sm">
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="block text-xs font-bold text-slate-500 mb-1">DNI *</label>
                            <div className="flex gap-1.5">
                                <input type="text" value={newDirPerson.dni} onChange={e=>setNewDirPerson({...newDirPerson, dni: e.target.value})} className="w-full border border-slate-200 rounded-lg p-2 outline-none focus:border-primary focus:ring-1 focus:ring-primary font-mono" />
                                {!editingDirPersonId && (
                                    <button
                                        type="button"
                                        onClick={() => openDniLookupModal('directorio', newDirPerson.dni)}
                                        className="px-2.5 py-2 rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 text-xs font-bold flex items-center shrink-0"
                                        title="Buscar nombres por DNI (RENIEC / APIsPERU)"
                                    >
                                        <span className="material-symbols-outlined text-[16px]">person_search</span>
                                    </button>
                                )}
                            </div>
    </div>
                        <div>
                            <label className="block text-xs font-bold text-slate-500 mb-1">Condición</label>
                            <input type="text" value={newDirPerson.condicion} onChange={e=>setNewDirPerson({...newDirPerson, condicion: e.target.value})} className="w-full border border-slate-200 rounded-lg p-2 outline-none focus:border-primary focus:ring-1 focus:ring-primary uppercase" placeholder="Ej. NOMBRADO" />
    </div>
    </div>
                    <div>
                        <label className="block text-xs font-bold text-slate-500 mb-1">Nombres y Apellidos *</label>
                        <input type="text" value={newDirPerson.nombre} onChange={e=>setNewDirPerson({...newDirPerson, nombre: e.target.value})} className="w-full border border-slate-200 rounded-lg p-2 outline-none focus:border-primary focus:ring-1 focus:ring-primary" placeholder="Ej. LOPEZ PEREZ JUAN" />
    </div>
                    <div>
                        <label className="block text-xs font-bold text-slate-500 mb-1">Cargo / Departamento</label>
                        <input type="text" value={newDirPerson.departamento_cargo} onChange={e=>setNewDirPerson({...newDirPerson, departamento_cargo: e.target.value})} className="w-full border border-slate-200 rounded-lg p-2 outline-none focus:border-primary focus:ring-1 focus:ring-primary" />
    </div>
                    <div>
                        <label className="block text-xs font-bold text-slate-500 mb-1">Escuela Profesional</label>
                        <input type="text" value={newDirPerson.escuela_profesional} onChange={e=>setNewDirPerson({...newDirPerson, escuela_profesional: e.target.value})} className="w-full border border-slate-200 rounded-lg p-2 outline-none focus:border-primary focus:ring-1 focus:ring-primary" />
    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="block text-xs font-bold text-slate-500 mb-1">Correo Electrónico</label>
                            <input type="email" value={newDirPerson.correo} onChange={e=>setNewDirPerson({...newDirPerson, correo: e.target.value})} className="w-full border border-slate-200 rounded-lg p-2 outline-none focus:border-primary focus:ring-1 focus:ring-primary" />
    </div>
                        <div>
                            <label className="block text-xs font-bold text-slate-500 mb-1">Teléfono</label>
                            <input type="tel" value={newDirPerson.telefono} onChange={e=>setNewDirPerson({...newDirPerson, telefono: e.target.value})} className="w-full border border-slate-200 rounded-lg p-2 outline-none focus:border-primary focus:ring-1 focus:ring-primary" />
    </div>
    </div>
    </div>
                <div className="p-4 border-t border-slate-100 flex justify-end gap-3 bg-slate-50">
                    <button onClick={() => { setShowAddDirModal(false); setEditingDirPersonId(null); setNewDirPerson({ dni: '', nombre: '', condicion: '', departamento_cargo: '', escuela_profesional: '', correo: '', telefono: '' }); }} className="px-5 py-2 rounded-xl text-sm font-bold text-slate-600 hover:bg-slate-200 transition-colors">Cancelar</button>
                    <button onClick={handleSaveAddDirPerson} disabled={loading} className="px-5 py-2 rounded-xl text-sm font-bold text-white bg-primary hover:bg-primary/90 transition-colors flex items-center gap-2">
                        <span className="material-symbols-outlined text-[18px]">save</span> Guardar
                    </button>
    </div>
    </div>
    </div>
      )}

      {/* Email Notification Modal */}
      {showEmailModal && (() => {
        const samplePerson = filteredSorteos.find(s => s.estado_confirmacion === 'Pendiente' && s.email_personal && !s.notificado) || filteredSorteos[0] || { nombres: 'DOCENTE / ADMINISTRATIVO DE EJEMPLO', dni: '12345678', cargo: 'CONTROL DE AULA' };
        const proc = procesos.find(p => p.id === selectedSorteoProceso);
        const procNombre = proc?.nombre || 'PROCESO DE ADMISIÓN UNSAAC';
        const previewHtml = generateStaffNotificationHtml({
            nombres: samplePerson.nombres,
            dni: samplePerson.dni || '12345678',
            cargo: samplePerson.cargo,
            procesoNombre: procNombre,
            fechaExamen: emailFechaExamen || 'Domingo, 17 de Mayo de 2026',
            fechaLimite: emailFechaLimite || new Date(Date.now() + 86400000 * 2).toISOString(),
            customMessage: emailTemplate,
            confirmUrl: '#',
            declineUrl: '#'
        });

        return (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
            <div className="bg-white rounded-2xl w-full max-w-3xl shadow-xl overflow-hidden flex flex-col max-h-[92vh]">
                <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
                    <div className="flex items-center gap-3">
                        <h3 className="font-bold text-slate-900 flex items-center gap-2">
                            <span className="material-symbols-outlined text-primary">mail</span> 
                            Notificación Institucional de Personal
                        </h3>
                        {/* Pestañas de Vista */}
                        <div className="flex items-center bg-slate-200/80 p-0.5 rounded-lg border border-slate-300">
                            <button
                                type="button"
                                onClick={() => setEmailModalTab('form')}
                                className={`px-2.5 py-1 text-xs font-bold rounded-md flex items-center gap-1 transition-all ${
                                    emailModalTab === 'form' 
                                        ? 'bg-white text-slate-900 shadow-sm' 
                                        : 'text-slate-600 hover:text-slate-900'
                                }`}
                            >
                                <span className="material-symbols-outlined text-[15px]">edit_note</span> Redacción
                            </button>
                            <button
                                type="button"
                                onClick={() => setEmailModalTab('preview')}
                                className={`px-2.5 py-1 text-xs font-bold rounded-md flex items-center gap-1 transition-all ${
                                    emailModalTab === 'preview' 
                                        ? 'bg-primary text-white shadow-sm' 
                                        : 'text-slate-600 hover:text-slate-900'
                                }`}
                            >
                                <span className="material-symbols-outlined text-[15px]">visibility</span> Vista Previa Gmail
                            </button>
                        </div>
                    </div>
                    <button onClick={() => setShowEmailModal(false)} className="text-slate-400 hover:text-slate-600">
                        <span className="material-symbols-outlined">close</span>
                    </button>
                </div>

                <div className="p-4 overflow-y-auto flex-1 flex flex-col gap-4">
                    {emailModalTab === 'form' ? (
                        <>
                            <div className="bg-blue-50 text-blue-800 p-3 rounded-lg text-sm flex gap-2">
                                <span className="material-symbols-outlined text-[20px]">info</span>
                                <p>Se enviará este correo a <strong>{filteredSorteos.filter(s => s.estado_confirmacion === 'Pendiente' && s.email_personal && !s.notificado).length}</strong> persona(s) con correo registrado que están PENDIENTES de notificación.</p>
                            </div>

                            <div>
                                <label className="block text-xs font-bold tracking-wider text-slate-500 mb-1">ASUNTO DEL CORREO</label>
                                <input type="text" value={emailSubject} onChange={e => setEmailSubject(e.target.value)} className="w-full border border-slate-200 rounded-lg p-2.5 text-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary font-bold text-slate-800" />
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div className="bg-blue-50/50 p-3 rounded-xl border border-blue-100">
                                    <label className="block text-xs font-bold tracking-wider text-blue-800 mb-1">
                                        FECHA DEL EXAMEN <span className="text-blue-500 font-normal normal-case">(Ej. Domingo, 17 de Mayo)</span>
                                    </label>
                                    <input 
                                        type="text" 
                                        value={emailFechaExamen} 
                                        onChange={e => setEmailFechaExamen(e.target.value)} 
                                        placeholder="Escribe la fecha aquí..."
                                        className="w-full border border-blue-200 rounded-lg p-2 text-sm outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500" 
                                    />
                                </div>
                                <div className="bg-amber-50/50 p-3 rounded-xl border border-amber-100">
                                    <label className="block text-xs font-bold tracking-wider text-amber-800 mb-1">
                                        FECHA LÍMITE DE RESPUESTA
                                    </label>
                                    <input 
                                        type="datetime-local" 
                                        value={emailFechaLimite} 
                                        onChange={e => setEmailFechaLimite(e.target.value)} 
                                        className="w-full border border-amber-200 rounded-lg p-2 text-sm outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500" 
                                    />
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs font-bold tracking-wider text-slate-500 mb-1">CUERPO DEL MENSAJE (Personalizable)</label>
                                <div className="text-xs text-slate-500 mb-2 leading-relaxed bg-slate-100 p-2.5 rounded-lg">
                                    <strong>Etiquetas dinámicas:</strong> <code>{'{nombre}'}</code>, <code>{'{cargo}'}</code>, <code>{'{fecha_examen}'}</code>, <code>{'{fecha_limite}'}</code>.<br/>
                                    <span className="text-emerald-700 font-medium">✨ Incluye automáticamente la Cabecera Institucional UNSAAC, la Ficha de Asignación, el Contador de Plazo y los Botones Dinámicos de confirmación.</span>
                                </div>
                                <textarea 
                                    value={emailTemplate} 
                                    onChange={e => setEmailTemplate(e.target.value)} 
                                    className="w-full border border-slate-200 rounded-lg p-3 text-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary font-mono bg-slate-50 min-h-[220px]"
                                ></textarea>
                            </div>
                        </>
                    ) : (
                        <div className="flex-1 flex flex-col gap-2">
                            <div className="bg-emerald-50 border border-emerald-200 p-2.5 rounded-lg text-xs text-emerald-900 flex items-center justify-between">
                                <span>📱 <strong>Vista previa exacta en Gmail:</strong> Así visualizará el personal sorteado el correo tanto en celular como en computadora.</span>
                            </div>
                            <div className="border border-slate-200 rounded-xl overflow-hidden min-h-[460px] bg-slate-100">
                                <iframe 
                                    title="Vista Previa de Correo"
                                    srcDoc={previewHtml}
                                    className="w-full h-full min-h-[460px] border-none bg-white"
                                />
                            </div>
                        </div>
                    )}
                </div>
                <div className="p-4 border-t border-slate-100 flex items-center justify-between bg-slate-50">
                    <div>
                        {emailModalTab === 'form' ? (
                            <button 
                                type="button"
                                onClick={() => setEmailModalTab('preview')}
                                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 transition-colors flex items-center gap-1.5 shadow-sm"
                            >
                                <span className="material-symbols-outlined text-[16px]">visibility</span> Ver Vista Previa Gmail
                            </button>
                        ) : (
                            <button 
                                type="button"
                                onClick={() => setEmailModalTab('form')}
                                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 transition-colors flex items-center gap-1.5 shadow-sm"
                            >
                                <span className="material-symbols-outlined text-[16px]">edit_note</span> Volver a Editar
                            </button>
                        )}
                    </div>
                    <div className="flex gap-3">
                        <button onClick={() => setShowEmailModal(false)} className="px-5 py-2 rounded-xl text-sm font-bold text-slate-600 hover:bg-slate-200 transition-colors">Cancelar</button>
                        <button onClick={sendEmailNotifications} className="px-5 py-2 rounded-xl text-sm font-bold text-white bg-primary hover:bg-primary/90 transition-colors flex items-center gap-2 shadow-sm">
                            <span className="material-symbols-outlined text-[18px]">send</span> Enviar Notificaciones
                        </button>
                    </div>
                </div>
            </div>
        </div>
        );
      })()}

      {/* WhatsApp Reminder Modal */}
      {showWhatsAppModal && (() => {
        const whatsAppPendientes = filteredSorteos.filter(s => s.estado_confirmacion === 'Pendiente' && s.telefono);
        const currentPerson = whatsAppPendientes[whatsAppCurrentIdx] || whatsAppPendientes[0];
        const previewMsg = currentPerson ? buildWhatsAppText(currentPerson, whatsAppTemplate, whatsAppFechaExamen, whatsAppFechaLimite) : '';

        return (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-in fade-in">
              <div className="bg-white rounded-2xl w-full max-w-5xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
                  {/* Modal Header */}
                  <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-emerald-600 text-white">
                      <div className="flex items-center gap-2.5">
                          <span className="material-symbols-outlined text-[24px]">chat</span>
                          <div>
                              <h3 className="font-bold text-base leading-tight">Recordatorio de Confirmación por WhatsApp</h3>
                              <p className="text-xs text-emerald-100 font-medium">Envía recordatorios oficiales indicando al personal revisar su correo para confirmar su participación.</p>
                          </div>
                      </div>
                      <button onClick={() => setShowWhatsAppModal(false)} className="text-emerald-100 hover:text-white p-1 rounded-lg transition-colors">
                          <span className="material-symbols-outlined">close</span>
                      </button>
                  </div>

                  {/* Modal Body: 2 Columns */}
                  <div className="p-5 overflow-y-auto flex-1 grid grid-cols-1 lg:grid-cols-12 gap-5">
                      {/* Left Column: Config & Template (7 cols) */}
                      <div className="lg:col-span-7 flex flex-col gap-4">
                          <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 p-3 rounded-xl text-xs flex gap-2.5 items-start">
                              <span className="material-symbols-outlined text-emerald-600 text-[20px] shrink-0">info</span>
                              <div>
                                  Se detectaron <strong>{whatsAppPendientes.length}</strong> persona(s) con estado <strong>PENDIENTE</strong> y número de celular registrado. Puedes enviar a cada uno abriendo directamente su chat oficial en WhatsApp con el mensaje pre-llenado.
                              </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                                  <label className="block text-xs font-bold text-slate-700 mb-1">
                                      FECHA DEL EXAMEN <span className="text-slate-400 font-normal">(Ej. Domingo 02 de Noviembre)</span>
                                  </label>
                                  <input 
                                      type="text" 
                                      value={whatsAppFechaExamen} 
                                      onChange={e => setWhatsAppFechaExamen(e.target.value)} 
                                      placeholder="Escribe la fecha del evento..."
                                      className="w-full border border-slate-200 rounded-lg p-2 text-xs outline-none bg-white focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500" 
                                  />
                              </div>

                              <div className="bg-amber-50/60 p-3 rounded-xl border border-amber-200">
                                  <label className="block text-xs font-bold text-amber-900 mb-1">
                                      FECHA Y HORA LÍMITE DE RESPUESTA
                                  </label>
                                  <input 
                                      type="datetime-local" 
                                      value={whatsAppFechaLimite} 
                                      onChange={e => setWhatsAppFechaLimite(e.target.value)} 
                                      className="w-full border border-amber-200 rounded-lg p-2 text-xs outline-none bg-white focus:border-amber-500 focus:ring-1 focus:ring-amber-500" 
                                  />
                              </div>
                          </div>

                          <div>
                              <div className="flex items-center justify-between mb-1">
                                  <label className="text-xs font-bold text-slate-700">PLANTILLA DEL MENSAJE DE WHATSAPP</label>
                                  <button 
                                      type="button" 
                                      onClick={() => setWhatsAppTemplate(getDefaultWhatsAppTemplate())} 
                                      className="text-[11px] font-bold text-emerald-700 hover:underline flex items-center gap-0.5"
                                  >
                                      <span className="material-symbols-outlined text-[13px]">refresh</span> Restaurar Predeterminada
                                  </button>
                              </div>

                              <div className="text-[11px] text-slate-500 mb-2 bg-slate-50 p-2.5 rounded-lg border border-slate-200 leading-relaxed">
                                  <span className="font-bold text-slate-700">Etiquetas disponibles:</span> <br/>
                                  <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 mt-1 font-mono text-[10px]">
                                      <span><code>{'{nombre}'}</code> : Nombre completo</span>
                                      <span><code>{'{cargo}'}</code> : Cargo asignado</span>
                                      <span><code>{'{proceso}'}</code> : Nombre del proceso</span>
                                      <span><code>{'{correo}'}</code> : Correo del destinatario</span>
                                      <span><code>{'{fecha_examen}'}</code> : Fecha del examen</span>
                                      <span><code>{'{fecha_limite}'}</code> : Fecha y hora límite</span>
                                  </div>
                                  <p className="mt-1.5 text-slate-400 text-[10px]">Formato WhatsApp: Usa <code>*texto*</code> para negrita y <code>_texto_</code> para cursiva.</p>
                              </div>

                              <textarea 
                                  value={whatsAppTemplate} 
                                  onChange={e => setWhatsAppTemplate(e.target.value)} 
                                  rows={11}
                                  className="w-full border border-slate-200 rounded-xl p-3 text-xs outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 font-mono bg-slate-50/50"
                              ></textarea>
                          </div>
                      </div>

                      {/* Right Column: Interactive WhatsApp Preview & Queue (5 cols) */}
                      <div className="lg:col-span-5 flex flex-col gap-4 border-t lg:border-t-0 lg:border-l lg:border-slate-200 lg:pl-5">
                          {/* Queue navigation */}
                          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 flex flex-col gap-2">
                              <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                                  <span>Cola de Pendientes ({whatsAppPendientes.length})</span>
                                  <span className="text-emerald-700 font-mono">{whatsAppPendientes.length > 0 ? `${whatsAppCurrentIdx + 1} de ${whatsAppPendientes.length}` : '0 de 0'}</span>
                              </div>

                              {whatsAppPendientes.length > 0 && currentPerson && (
                                  <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                                      <p className="font-bold text-xs text-slate-900 leading-tight truncate">{currentPerson.nombres}</p>
                                      <div className="flex items-center justify-between text-[11px] text-slate-500 mt-1 font-mono">
                                          <span>DNI: {currentPerson.dni}</span>
                                          <span className="text-emerald-700 font-bold flex items-center gap-0.5">
                                              <span className="material-symbols-outlined text-[13px]">phone_iphone</span>
                                              {currentPerson.telefono}
                                          </span>
                                      </div>
                                      <p className="text-[10px] text-slate-400 uppercase mt-0.5 font-bold truncate">{currentPerson.cargo}</p>
                                  </div>
                              )}

                              <div className="flex gap-2 items-center">
                                  <button 
                                      type="button"
                                      disabled={whatsAppCurrentIdx <= 0}
                                      onClick={() => setWhatsAppCurrentIdx(prev => Math.max(0, prev - 1))}
                                      className="flex-1 py-1.5 px-2 bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 rounded-lg text-xs font-bold text-slate-700 transition-colors flex items-center justify-center gap-1"
                                  >
                                      <span className="material-symbols-outlined text-[16px]">arrow_back</span> Anterior
                                  </button>
                                  <button 
                                      type="button"
                                      disabled={whatsAppCurrentIdx >= whatsAppPendientes.length - 1}
                                      onClick={() => setWhatsAppCurrentIdx(prev => Math.min(whatsAppPendientes.length - 1, prev + 1))}
                                      className="flex-1 py-1.5 px-2 bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 rounded-lg text-xs font-bold text-slate-700 transition-colors flex items-center justify-center gap-1"
                                  >
                                      Siguiente <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                                  </button>
                              </div>
                          </div>

                          {/* Quick launcher button for current person */}
                          {currentPerson && (
                              <button 
                                  type="button"
                                  onClick={() => {
                                      openWhatsAppChat(currentPerson, whatsAppTemplate);
                                      if (whatsAppCurrentIdx < whatsAppPendientes.length - 1) {
                                          setWhatsAppCurrentIdx(prev => prev + 1);
                                      }
                                  }}
                                  className="w-full bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white py-3 px-4 rounded-xl font-bold text-xs shadow-md transition-all flex items-center justify-center gap-2 border-b-2 border-emerald-800"
                              >
                                  <span className="material-symbols-outlined text-[18px]">chat</span>
                                  <span>Abrir WhatsApp de {currentPerson.nombres.split(' ')[0]}</span>
                                  <span className="material-symbols-outlined text-[16px] ml-auto">open_in_new</span>
                              </button>
                          )}

                          {/* WhatsApp Chat Bubble Preview */}
                          <div className="flex-1 flex flex-col">
                              <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1 flex items-center gap-1">
                                  <span className="material-symbols-outlined text-[14px] text-emerald-600">visibility</span> Vista Previa en WhatsApp
                              </label>
                              <div className="bg-[#efeae2] p-3 rounded-2xl border border-slate-200 flex-1 overflow-y-auto max-h-[320px] flex flex-col justify-end">
                                  <div className="bg-[#dcf8c6] text-slate-800 text-xs p-3 rounded-xl rounded-tr-none shadow-sm border border-[#c7ecb6] leading-relaxed whitespace-pre-wrap font-sans">
                                      {previewMsg || 'No hay destinatarios pendientes seleccionados.'}
                                      <div className="text-[9px] text-slate-500 text-right mt-1.5 flex items-center justify-end gap-1">
                                          <span>10:30 AM</span>
                                          <span className="material-symbols-outlined text-[12px] text-blue-500">done_all</span>
                                      </div>
                                  </div>
                              </div>
                          </div>
                      </div>
                  </div>

                  {/* Modal Footer */}
                  <div className="p-4 border-t border-slate-100 flex items-center justify-between bg-slate-50">
                      <p className="text-xs text-slate-500 font-medium">
                          Al presionar "Abrir WhatsApp", se abrirá una nueva pestaña con el chat oficial pre-cargado.
                      </p>
                      <button 
                          type="button"
                          onClick={() => setShowWhatsAppModal(false)} 
                          className="px-6 py-2 rounded-xl text-xs font-bold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 transition-colors shadow-sm"
                      >
                          Cerrar
                      </button>
                  </div>
              </div>
          </div>
        );
      })()}

      {/* Communication Modal */}
      {showCommModal && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
            <div className="bg-white rounded-2xl w-full max-w-2xl shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
                <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
                    <h3 className="font-bold text-slate-900 flex items-center gap-2">
                        <span className="material-symbols-outlined text-blue-600">campaign</span> 
                        Comunicado a Visibles
                    </h3>
                    <button onClick={() => setShowCommModal(false)} className="text-slate-400 hover:text-slate-600">
                        <span className="material-symbols-outlined">close</span>
                    </button>
    </div>
                <div className="p-4 overflow-y-auto flex-1 flex flex-col gap-4">
                    <div className="bg-blue-50 text-blue-800 p-3 rounded-lg text-sm flex gap-2">
                        <span className="material-symbols-outlined text-[20px]">info</span>
                        <p>Se enviará este comunicado a <strong>{filteredSorteos.filter(s => s.email_personal).length}</strong> persona(s) visible(s) en la tabla que tienen correo registrado.</p>
    </div>

                    <div>
                        <label className="block text-xs font-bold tracking-wider text-slate-500 mb-1">ASUNTO DEL COMUNICADO</label>
                        <input type="text" value={commSubject} onChange={e => setCommSubject(e.target.value)} className="w-full border border-slate-200 rounded-lg p-2.5 text-sm outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 font-bold text-slate-800" placeholder="Ej. Cambio de horario..." />
    </div>

                    <div>
                        <label className="block text-xs font-bold tracking-wider text-slate-500 mb-1">CUERPO DEL COMUNICADO</label>
                        <div className="text-xs text-slate-500 mb-2 leading-relaxed bg-slate-100 p-2 rounded-lg">
                            <strong>Etiquetas dinámicas (se reemplazan solas):</strong> <br/>
                            <div className="grid grid-cols-2 gap-1 mt-1">
                                <span><code>{'{nombre}'}</code> = Nombre de la persona</span>
                                <span><code>{'{cargo}'}</code> = Cargo asignado</span>
    </div>
                            <div className="mt-2"><strong>Formato:</strong> Usa <code>**texto**</code> para poner palabras en <strong>negrilla</strong> y la tecla enter para saltos de línea.</div>
    </div>
                        <textarea 
                            value={commMessage} 
                            onChange={e => setCommMessage(e.target.value)} 
                            className="w-full border border-slate-200 rounded-lg p-3 text-sm outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 font-sans bg-slate-50 min-h-[200px]"
                        ></textarea>
    </div>

                    <div>
                        <label className="block text-xs font-bold tracking-wider text-slate-500 mb-2">ARCHIVOS ADJUNTOS (Max 5MB cada uno)</label>
                        <div className="flex items-center gap-3">
                            <label className="cursor-pointer bg-slate-100 hover:bg-slate-200 text-slate-700 px-4 py-2 rounded-lg text-sm font-bold flex items-center gap-2 transition-colors border border-slate-300">
                                <span className="material-symbols-outlined text-[18px]">attach_file</span> Adjuntar Archivo
                                <input type="file" multiple className="hidden" onChange={handleCommFileChange} />
                            </label>
    </div>
                        {commAttachments.length > 0 && (
                            <div className="mt-3 flex flex-col gap-2">
                                {commAttachments.map((att, idx) => (
                                    <div key={idx} className="flex items-center justify-between bg-blue-50 border border-blue-100 p-2 rounded-lg text-sm">
                                        <div className="flex items-center gap-2 text-blue-700 truncate">
                                            <span className="material-symbols-outlined text-[18px]">insert_drive_file</span>
                                            <span className="truncate max-w-[400px]">{att.filename}</span>
    </div>
                                        <button onClick={() => removeCommAttachment(idx)} className="text-red-500 hover:bg-red-100 p-1 rounded-full transition-colors">
                                            <span className="material-symbols-outlined text-[18px] block">delete</span>
                                        </button>
    </div>
                                ))}
    </div>
                        )}
    </div>
    </div>
                <div className="p-4 border-t border-slate-100 flex justify-end gap-3 bg-slate-50">
                    <button onClick={() => setShowCommModal(false)} className="px-5 py-2 rounded-xl text-sm font-bold text-slate-600 hover:bg-slate-200 transition-colors">Cancelar</button>
                    <button onClick={sendCommEmails} className="px-5 py-2 rounded-xl text-sm font-bold text-white bg-blue-600 hover:bg-blue-700 transition-colors flex items-center gap-2">
                        <span className="material-symbols-outlined text-[18px]">send</span> Enviar Comunicado
                    </button>
    </div>
    </div>
    </div>
      )}

      {/* Share Tracking Link Modal */}
      {showShareTrackingModal && (
        <div className="fixed inset-0 z-[260] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs" onClick={() => setShowShareTrackingModal(false)}>
          <div className="bg-white rounded-2xl w-full max-w-2xl max-h-[88vh] shadow-2xl border border-slate-200 flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-indigo-600">share</span>
                <div>
                  <h3 className="font-bold text-slate-900 text-sm">Compartir Seguimiento (Solo Lectura)</h3>
                  <p className="text-[11px] text-slate-500">Enlace móvil para ver avances, llamar o enviar WhatsApp sin poder editar datos.</p>
                </div>
              </div>
              <button type="button" onClick={() => setShowShareTrackingModal(false)} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60">
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>

            <div className="p-5 overflow-y-auto flex flex-col gap-4">
              {/* Select Cargos */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-black text-slate-600 uppercase tracking-wider">Rubros incluidos ({shareSelectedCargos.length})</label>
                  <div className="flex items-center gap-2 text-[11px] font-bold">
                    <button type="button" onClick={() => setShareSelectedCargos(sorteoDashboardStats.map(s => s.cargo))} className="text-indigo-600 hover:underline">Todos</button>
                    <span className="text-slate-300">|</span>
                    <button type="button" onClick={() => setShareSelectedCargos([])} className="text-slate-500 hover:underline">Ninguno</button>
                  </div>
                </div>
                <div className="max-h-40 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100">
                  {sorteoDashboardStats.map(stat => {
                    const checked = shareSelectedCargos.includes(stat.cargo);
                    return (
                      <label key={stat.cargo} className={`flex items-center justify-between px-3 py-2 text-xs cursor-pointer ${checked ? 'bg-indigo-50/70 font-bold text-indigo-900' : 'hover:bg-slate-50 text-slate-700'}`}>
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => setShareSelectedCargos(prev => prev.includes(stat.cargo) ? prev.filter(c => c !== stat.cargo) : [...prev, stat.cargo])}
                            className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                          <span className="truncate">{stat.cargo}</span>
                        </span>
                        <span className="text-[10px] font-mono text-slate-400 shrink-0">{stat.confirmados}/{stat.requerida}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Title + Expiry */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Título opcional</label>
                  <input
                    type="text"
                    placeholder="Ej. Seguimiento Jurado Receptor"
                    value={shareTitle}
                    onChange={e => setShareTitle(e.target.value)}
                    className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-indigo-400"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Vigencia del enlace</label>
                  <select
                    value={shareExpiryPreset}
                    onChange={e => setShareExpiryPreset(e.target.value as any)}
                    className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs font-bold text-slate-700 bg-white outline-none focus:border-indigo-400"
                  >
                    <option value="24h">24 horas</option>
                    <option value="48h">48 horas (Recomendado)</option>
                    <option value="7d">7 días</option>
                    <option value="custom">Fecha y hora exacta...</option>
                    <option value="never">Sin límite (hasta revocar)</option>
                  </select>
                </div>
              </div>

              {shareExpiryPreset === 'custom' && (
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Fecha y hora límite</label>
                  <input
                    type="datetime-local"
                    value={shareCustomExpiry}
                    onChange={e => setShareCustomExpiry(e.target.value)}
                    className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-indigo-400"
                  />
                </div>
              )}

              <button
                type="button"
                onClick={createTrackingLink}
                disabled={creatingTrackingLink || shareSelectedCargos.length === 0}
                className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center gap-2 shadow-sm disabled:opacity-50 transition-colors"
              >
                <span className="material-symbols-outlined text-[17px]">add_link</span>
                {creatingTrackingLink ? 'Generando enlace...' : 'Generar y copiar enlace'}
              </button>

              {/* Existing Links List */}
              <div className="border-t border-slate-100 pt-3">
                <h4 className="text-xs font-black text-slate-600 uppercase tracking-wider mb-2">
                  Enlaces generados en este proceso ({trackingLinksList.length})
                </h4>
                {loadingTrackingLinks ? (
                  <p className="text-xs text-slate-400 py-3 text-center">Cargando enlaces...</p>
                ) : trackingLinksList.length === 0 ? (
                  <p className="text-xs text-slate-400 py-3 text-center">Aún no hay enlaces generados para este proceso.</p>
                ) : (
                  <div className="flex flex-col gap-2 max-h-52 overflow-y-auto">
                    {trackingLinksList.map(link => {
                      const isExpired = link.expires_at && new Date(link.expires_at).getTime() < Date.now();
                      const isUsable = link.activo && !isExpired;
                      const url = buildTrackingPublicUrl(link.token);
                      return (
                        <div key={link.id} className={`p-3 rounded-xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${isUsable ? 'bg-white border-slate-200' : 'bg-slate-50 border-slate-200/70 opacity-75'}`}>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${!link.activo ? 'bg-slate-200 text-slate-600' : isExpired ? 'bg-orange-100 text-orange-800' : 'bg-emerald-100 text-emerald-800'}`}>
                                {!link.activo ? 'Desactivado' : isExpired ? 'Expirado' : 'Activo'}
                              </span>
                              <span className="font-bold text-slate-800 truncate">
                                {link.titulo || `${(link.cargos || []).length} rubro(s)`}
                              </span>
                            </div>
                            <p className="text-[10px] text-slate-500 truncate mt-0.5" title={(link.cargos || []).join(', ')}>
                              {(link.cargos || []).join(', ')}
                            </p>
                            <p className="text-[10px] text-slate-400 mt-0.5">
                              {link.expires_at
                                ? `Vence: ${new Date(link.expires_at).toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short' })}`
                                : 'Sin fecha límite'}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await navigator.clipboard.writeText(url);
                                  notify('Enlace copiado al portapapeles.', 'success');
                                } catch {
                                  notify(url, 'info');
                                }
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-[11px] flex items-center gap-1"
                            >
                              <span className="material-symbols-outlined text-[14px]">content_copy</span> Copiar
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleTrackingLinkActive(link.id, link.activo)}
                              className={`px-2.5 py-1.5 rounded-lg font-bold text-[11px] ${link.activo ? 'bg-rose-50 hover:bg-rose-100 text-rose-700' : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700'}`}
                            >
                              {link.activo ? 'Desactivar' : 'Reactivar'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Import Sorteos Modal */}
      {isImportSorteosModalOpen && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
            <div className="bg-white rounded-2xl w-full max-w-lg shadow-xl overflow-hidden flex flex-col">
                <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
                    <h3 className="font-bold text-slate-900 flex items-center gap-2">
                        <span className="material-symbols-outlined text-primary">upload_file</span> 
                        Importar Sorteo y Conformación
                    </h3>
                    <button onClick={() => setIsImportSorteosModalOpen(false)} className="text-slate-400 hover:text-slate-600">
                        <span className="material-symbols-outlined">close</span>
                    </button>
    </div>
                <div className="p-6 overflow-y-auto flex-1 flex flex-col gap-6">
                    <div>
                        <p className="text-sm text-slate-600 mb-4">
                            Para importar el personal de manera masiva mediante un archivo CSV, asegúrate de que el documento incluya exactamente las siguientes cabeceras:
                        </p>
                        <div className="grid grid-cols-2 gap-2 mb-4">
                            <div className="bg-slate-50 p-2 rounded border border-slate-200 text-xs font-mono font-bold text-slate-700">CARGO</div>
                            <div className="bg-slate-50 p-2 rounded border border-slate-200 text-xs font-mono font-bold text-slate-700">DNI</div>
                            <div className="bg-slate-50 p-2 rounded border border-slate-200 text-xs font-mono font-bold text-slate-700">NOMBRES</div>
                            <div className="bg-slate-50 p-2 rounded border border-slate-200 text-xs font-mono font-bold text-slate-700">SORTEADO</div>
                            <div className="bg-slate-50 p-2 rounded border border-slate-200 text-xs font-mono font-bold text-slate-700">EMAILPERSONAL</div>
                            <div className="bg-slate-50 p-2 rounded border border-slate-200 text-xs font-mono font-bold text-slate-700">TELEFONO</div>
    </div>
                        <p className="text-xs text-slate-500 bg-blue-50 text-blue-800 p-3 rounded-lg border border-blue-100">
                            <strong>Nota:</strong> Puedes descargar una plantilla de ejemplo para llenarla con tus datos. El campo <span className="font-mono">SORTEADO</span> debe contener el valor "Titular" o "Suplente".
                        </p>
    </div>
    </div>
                <div className="p-4 border-t border-slate-100 flex justify-between gap-3 bg-slate-50">
                    <button onClick={handleDownloadSorteosTemplate} className="px-5 py-2 rounded-xl text-sm font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 transition-colors flex items-center gap-2">
                        <span className="material-symbols-outlined text-[18px]">download</span> Descargar Plantilla
                    </button>
                    <div className="flex gap-2">
                        <button onClick={() => setIsImportSorteosModalOpen(false)} className="px-5 py-2 rounded-xl text-sm font-bold text-slate-600 hover:bg-slate-200 transition-colors">Cancelar</button>
                        <button onClick={() => { setIsImportSorteosModalOpen(false); document.getElementById('sorteo-csv')?.click(); }} className="px-5 py-2 rounded-xl text-sm font-bold text-white bg-slate-900 hover:bg-black transition-colors flex items-center gap-2">
                            <span className="material-symbols-outlined text-[18px]">upload</span> Subir CSV
                        </button>
    </div>
    </div>
    </div>
    </div>
      )}

      {/* Reject Modal */}
      {showRejectModal.isOpen && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
            <div className="bg-white rounded-2xl w-full max-w-md shadow-xl overflow-hidden flex flex-col">
                <div className="p-4 border-b border-red-100 flex items-center justify-between bg-red-50">
                    <h3 className="font-bold text-red-900 flex items-center gap-2">
                        <span className="material-symbols-outlined text-red-600">person_off</span> 
                        Marcar Rechazo
                    </h3>
                    <button onClick={() => setShowRejectModal({ isOpen: false, sorteoId: null })} className="text-red-400 hover:text-red-600">
                        <span className="material-symbols-outlined">close</span>
                    </button>
    </div>
                <div className="p-4 overflow-y-auto flex-1 flex flex-col gap-4">
                    <p className="text-sm text-slate-600">Por favor, indique el motivo por el cual la persona rechaza su participación (opcional).</p>
                    <textarea 
                        value={rejectReason} 
                        onChange={e => setRejectReason(e.target.value)} 
                        placeholder="Ejemplo: Problemas de salud, viaje programado..."
                        className="w-full border border-slate-200 rounded-lg p-3 text-sm outline-none focus:border-red-400 focus:ring-1 focus:ring-red-400 min-h-[120px]"
                    ></textarea>
    </div>
                <div className="p-4 border-t border-slate-100 flex justify-end gap-3 bg-slate-50">
                    <button onClick={() => setShowRejectModal({ isOpen: false, sorteoId: null })} className="px-5 py-2 rounded-xl text-sm font-bold text-slate-600 hover:bg-slate-200 transition-colors">Cancelar</button>
                    <button 
                        onClick={() => {
                            if (showRejectModal.sorteoId) {
                                confirmParticipant(showRejectModal.sorteoId, 'Rechazado', rejectReason);
                            }
                        }} 
                        className="px-5 py-2 rounded-xl text-sm font-bold text-white bg-red-600 hover:bg-red-700 transition-colors flex items-center gap-2"
                    >
                        Confirmar Rechazo
                    </button>
    </div>
    </div>
    </div>
      )}

      {/* Report Modal */}
      {isReportModalOpen && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
            <div className="bg-white rounded-2xl w-full max-w-sm shadow-xl overflow-hidden flex flex-col">
                <div className="p-4 border-b border-slate-100 flex items-center justify-between">
                    <h3 className="font-bold text-slate-900 flex items-center gap-2">
                        <span className="material-symbols-outlined text-emerald-600">sim_card_download</span> 
                        Generar Reporte
                    </h3>
                    <button onClick={() => setIsReportModalOpen(false)} className="text-slate-400 hover:text-slate-600">
                        <span className="material-symbols-outlined">close</span>
                    </button>
    </div>
                <div className="p-6 flex flex-col gap-3">
                    <button 
                        onClick={handleGeneratePDF} 
                        className="w-full px-5 py-3.5 border border-slate-200 rounded-xl flex items-center gap-4 hover:border-emerald-500 hover:bg-emerald-50 transition-colors group text-left"
                    >
                        <div className="w-10 h-10 rounded-lg bg-emerald-100 text-emerald-600 flex items-center justify-center group-hover:bg-emerald-600 group-hover:text-white transition-colors">
                            <span className="material-symbols-outlined">picture_as_pdf</span>
                        </div>
                        <div>
                            <div className="font-bold text-slate-800">Descargar PDF (Recomendado)</div>
                            <div className="text-xs text-slate-500">Documento nítido sin fondos oscuros</div>
                        </div>
                    </button>
                    <button 
                        onClick={() => {
                            setIsReportModalOpen(false);
                            handlePrintSorteos();
                        }} 
                        className="w-full px-5 py-3.5 border border-slate-200 rounded-xl flex items-center gap-4 hover:border-blue-500 hover:bg-blue-50 transition-colors group text-left"
                    >
                        <div className="w-10 h-10 rounded-lg bg-blue-100 text-blue-600 flex items-center justify-center group-hover:bg-blue-600 group-hover:text-white transition-colors">
                            <span className="material-symbols-outlined">print</span>
                        </div>
                        <div>
                            <div className="font-bold text-slate-800">Imprimir / Vista Previa</div>
                            <div className="text-xs text-slate-500">Abre cuadro de diálogo de impresión</div>
                        </div>
                    </button>
                    <button 
                        onClick={handleGenerateExcel} 
                        className="w-full px-5 py-3.5 border border-slate-200 rounded-xl flex items-center gap-4 hover:border-green-500 hover:bg-green-50 transition-colors group text-left"
                    >
                        <div className="w-10 h-10 rounded-lg bg-green-100 text-green-600 flex items-center justify-center group-hover:bg-green-600 group-hover:text-white transition-colors">
                            <span className="material-symbols-outlined">table</span>
                        </div>
                        <div>
                            <div className="font-bold text-slate-800">Reporte en Excel</div>
                            <div className="text-xs text-slate-500">Hoja de cálculo (.xlsx) para exportar</div>
                        </div>
                    </button>
                </div>
                <div className="p-4 border-t border-slate-100 flex justify-end gap-3 bg-slate-50">
                    <button onClick={() => setIsReportModalOpen(false)} className="px-5 py-2 rounded-xl text-sm font-bold text-slate-600 hover:bg-slate-200 transition-colors">Cancelar</button>
                </div>
            </div>
        </div>
      )}

      {/* COMPONENTE OCULTO PARA IMPRESIÓN */}
      <div className="absolute left-[-9999px] top-[-9999px] opacity-0 pointer-events-none" aria-hidden="true">
        <div ref={printSorteosRef} style={{ padding: '20px', fontFamily: 'sans-serif', backgroundColor: '#ffffff', color: '#0f172a' }}>
          <style>{`
            @media print {
              @page { size: A4 portrait; margin: 15mm; }
              html, body {
                color-scheme: light !important;
                background-color: #ffffff !important;
                background: #ffffff !important;
                color: #0f172a !important;
                -webkit-print-color-adjust: exact !important;
                print-color-adjust: exact !important;
              }
              table { width: 100%; border-collapse: collapse; background-color: #ffffff !important; color: #0f172a !important; }
              th, td { border: 1px solid #cbd5e1; padding: 6px 8px; font-size: 11px; text-align: left; background-color: #ffffff !important; color: #0f172a !important; }
              th { background-color: #f1f5f9 !important; font-weight: bold; text-transform: uppercase; }
              tr:nth-child(even) td { background-color: #f8fafc !important; }
            }
          `}</style>
          
          <div style={{ textAlign: 'center', marginBottom: '20px' }}>
            <h2 style={{ fontSize: '20px', fontWeight: 'bold', margin: '0 0 5px 0' }}>Reporte de Sorteos y Personal</h2>
            <p style={{ fontSize: '12px', color: '#666', margin: 0 }}>
               Proceso: {procesos.find(p => p.id === selectedSorteoProceso)?.nombre || 'No seleccionado'}
            </p>
            <p style={{ fontSize: '12px', color: '#666', margin: '5px 0 0 0' }}>
               Total Listados: {filteredSorteos.length} personas
            </p>
    </div>

          <table>
            <thead>
              <tr>
                <th style={{ width: '40px', textAlign: 'center' }}>N°</th>
                <th>DNI</th>
                <th>Nombres</th>
                <th>Condición</th>
                <th>Cargo Asignado</th>
                <th>Celular / Correo</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {filteredSorteos.map((s, idx) => (
                <tr key={s.id}>
                  <td style={{ textAlign: 'center' }}>{idx + 1}</td>
                  <td>{s.dni}</td>
                  <td style={{ fontWeight: 'bold' }}>{s.nombres}</td>
                  <td>{s.condicion_sorteo}</td>
                  <td>{s.cargo}</td>
                  <td>
                    <div>{s.telefono || '-'}</div>
                    <div style={{ color: '#666', fontSize: '9px' }}>{s.email_personal || ''}</div>
                  </td>
                  <td>{s.estado_confirmacion}</td>
                </tr>
              ))}
              {filteredSorteos.length === 0 && (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', padding: '20px' }}>No hay registros para mostrar con los filtros actuales.</td>
                </tr>
              )}
            </tbody>
          </table>
    </div>
    </div>

      {/* Progress Overlay for Email Sending */}
      {emailProgress && (
          <div className="fixed inset-0 z-[300] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
              <div className="bg-white rounded-2xl w-full max-w-sm shadow-2xl p-6 flex flex-col items-center gap-4 text-center">
                  <div className="w-12 h-12 bg-blue-100 rounded-full flex items-center justify-center text-blue-600 mb-2">
                      <span className="material-symbols-outlined text-3xl animate-pulse">mail</span>
    </div>
                  <h3 className="text-lg font-bold text-slate-900">Enviando Notificaciones</h3>
                  <p className="text-sm text-slate-600">{emailProgress.message}</p>
                  
                  <div className="w-full bg-slate-100 rounded-full h-3 mb-2 overflow-hidden border border-slate-200">
                      <div 
                          className="bg-blue-600 h-3 rounded-full transition-all duration-300 ease-out" 
                          style={{ width: `${(emailProgress.current / emailProgress.total) * 100}%` }}
                      ></div>
    </div>
                  
                  <div className="flex justify-between w-full text-xs font-bold text-slate-500">
                      <span>
                          <span className="text-emerald-600">{emailProgress.sent} enviados</span>
                          {emailProgress.failed > 0 && (
                              <span className="text-rose-600 ml-2">· {emailProgress.failed} fallidos</span>
                          )}
                      </span>
                      <span>{emailProgress.current} / {emailProgress.total}</span>
    </div>
                  <button
                      type="button"
                      onClick={() => {
                          cancelEmailRef.current = true;
                          setEmailProgress(prev => prev ? { ...prev, message: 'Deteniendo envío después del correo actual...' } : null);
                      }}
                      className="mt-1 px-4 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition-colors"
                  >
                      Detener envío
                  </button>
    </div>
    </div>
      )}

      <ScheduleBuilderModal
          isOpen={scheduleBuilderOpen}
          onClose={() => {
              setScheduleBuilderOpen(false);
              if (selectedSorteoProceso) {
                  fetchSorteos(selectedSorteoProceso, true);
              }
          }}
          users={scheduleBuilderUsers}
          cargo={scheduleBuilderCargo}
          procesoName={scheduleBuilderProcesoName}
          procesoId={selectedSorteoProceso}
      />

      <RubroAttendanceModal
          isOpen={rubroAttendanceOpen}
          onClose={() => setRubroAttendanceOpen(false)}
          cargo={rubroAttendanceCargo}
          procesoName={rubroAttendanceProcesoName}
          procesoId={selectedSorteoProceso}
          eligibleSorteos={rubroAttendanceSorteos}
          user={user}
          notify={notify}
      />

      <BiometricEnrollModal
        isOpen={enrollModalOpen}
        onClose={() => {
          setEnrollModalOpen(false);
          setEnrollPerson(null);
          fetchDirectorio();
          if (selectedSorteoProceso) {
            fetchSorteos(selectedSorteoProceso, true);
          }
        }}
        person={enrollPerson}
        notify={notify}
      />

      {/* Modal de Consulta de DNI Nuevo (Directorio -> Historial -> RENIEC / APIsPERU) */}
      {showDniLookupModal && (
        <div className="fixed inset-0 z-[220] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl overflow-hidden flex flex-col border border-slate-200">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center">
                  <span className="material-symbols-outlined text-[20px]">badge</span>
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 text-sm">Buscar DNI Nuevo</h3>
                  <p className="text-[11px] text-slate-500">Verifica Directorio local y consulta RENIEC si falta</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowDniLookupModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-200/60"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>

            <div className="p-5 flex flex-col gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1.5">Número de DNI (8 dígitos)</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    maxLength={8}
                    autoFocus
                    placeholder="Ej. 41107084"
                    value={dniLookupInput}
                    onChange={e => {
                      setDniLookupInput(e.target.value.replace(/\D/g, '').slice(0, 8));
                      if (dniLookupError) setDniLookupError('');
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleSearchDniLookup();
                      }
                    }}
                    className="flex-1 border border-slate-200 rounded-xl px-3 py-2.5 text-sm font-mono font-bold tracking-wider outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                  />
                  <button
                    type="button"
                    onClick={handleSearchDniLookup}
                    disabled={dniLookupLoading}
                    className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-bold flex items-center gap-1.5 transition-colors shadow-sm shrink-0"
                  >
                    <span className="material-symbols-outlined text-[16px]">
                      {dniLookupLoading ? 'progress_activity' : 'search'}
                    </span>
                    {dniLookupLoading ? 'Buscando...' : 'Buscar'}
                  </button>
                </div>
              </div>

              {dniLookupError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-start gap-2">
                  <span className="material-symbols-outlined text-[16px] shrink-0 mt-0.5">error</span>
                  <span>{dniLookupError}</span>
                </div>
              )}

              {dniLookupResult && (
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                      DNI: {dniLookupResult.dni}
                    </span>
                    {dniLookupResult.source === 'directorio' && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                        Ya existe en Directorio (0 API)
                      </span>
                    )}
                    {dniLookupResult.source === 'historial' && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 border border-sky-200">
                        Historial de Sorteos (0 API)
                      </span>
                    )}
                    {dniLookupResult.source === 'apisperu' && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 border border-indigo-200">
                        RENIEC · APIsPERU
                      </span>
                    )}
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">
                      Apellidos y Nombres (Formato Oficial)
                    </label>
                    <input
                      type="text"
                      value={dniLookupResult.nombre}
                      onChange={e => setDniLookupResult({ ...dniLookupResult, nombre: e.target.value.toUpperCase() })}
                      className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs font-bold uppercase bg-white text-slate-900 outline-none focus:border-indigo-500"
                    />
                  </div>

                  {dniLookupResult.area && (
                    <div className="text-[11px] text-slate-600">
                      <span className="font-bold">Área/Condición actual:</span> {dniLookupResult.area} ({dniLookupResult.condicion || 'N/A'})
                    </div>
                  )}

                  {dniLookupTarget === 'sorteo' && dniLookupResult.source !== 'directorio' && (
                    <div className="pt-2 border-t border-slate-200 flex flex-col gap-2">
                      <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={dniLookupSaveToDir}
                          onChange={e => setDniLookupSaveToDir(e.target.checked)}
                          className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        Guardar también en la tabla Directorio
                      </label>

                      {dniLookupSaveToDir && (
                        <div className="grid grid-cols-2 gap-2 pl-6">
                          <div>
                            <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Condición</label>
                            <select
                              value={dniLookupCondicion}
                              onChange={e => setDniLookupCondicion(e.target.value)}
                              className="w-full border border-slate-200 rounded-lg px-2 py-1.5 text-xs bg-white font-semibold"
                            >
                              <option value="EXTERNO">EXTERNO</option>
                              <option value="CAS">CAS</option>
                              <option value="ACO">ACO</option>
                              <option value="ADA">ADA</option>
                              <option value="DOC">DOC</option>
                              <option value="DOA">DOA</option>
                              <option value="PRACTICANTE">PRACTICANTE</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Área (Opcional)</label>
                            <input
                              type="text"
                              placeholder="Ej. APOYO ADMISION"
                              value={dniLookupArea}
                              onChange={e => setDniLookupArea(e.target.value)}
                              className="w-full border border-slate-200 rounded-lg px-2 py-1.5 text-xs bg-white uppercase"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="p-4 border-t border-slate-100 bg-slate-50 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowDniLookupModal(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-200 transition-colors"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmDniLookup}
                disabled={!dniLookupResult || dniLookupLoading}
                className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-slate-900 hover:bg-black disabled:opacity-40 transition-colors flex items-center gap-1.5 shadow-sm"
              >
                <span className="material-symbols-outlined text-[16px]">check_circle</span>
                Aceptar y usar
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
