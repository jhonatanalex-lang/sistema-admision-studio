
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { supabase } from '../lib/supabaseClient';
import { User, ToastMessage, CalendarEvent, EventoPersonalAsignado, ColegioItinerario } from '../types';
import { motion, AnimatePresence } from 'motion/react';
import { 
  format, 
  startOfMonth, 
  endOfMonth, 
  startOfWeek, 
  endOfWeek, 
  eachDayOfInterval, 
  isSameMonth, 
  isSameDay, 
  addMonths, 
  subMonths,
  addWeeks,
  subWeeks,
  parseISO,
  isWithinInterval,
  addDays,
  differenceInCalendarDays,
  differenceInCalendarMonths
} from 'date-fns';
import { es } from 'date-fns/locale';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

interface CalendarEventsProps {
  user: User;
  notify: (msg: string, type?: ToastMessage['type']) => void;
}

const EVENT_TYPES = [
  { label: 'Inscripción', color: 'bg-emerald-600', text: 'text-emerald-900', bg: 'bg-emerald-100/90', border: 'border-emerald-600', darkBg: 'bg-emerald-950/80', darkText: 'text-emerald-200', darkBorder: 'border-emerald-400', dot: 'bg-emerald-500' },
  { label: 'Examen', color: 'bg-rose-600', text: 'text-rose-900', bg: 'bg-rose-100/90', border: 'border-rose-600', darkBg: 'bg-rose-950/80', darkText: 'text-rose-200', darkBorder: 'border-rose-400', dot: 'bg-rose-500' },
  { label: 'Reunión', color: 'bg-amber-600', text: 'text-amber-950', bg: 'bg-amber-100/90', border: 'border-amber-600', darkBg: 'bg-amber-950/80', darkText: 'text-amber-200', darkBorder: 'border-amber-400', dot: 'bg-amber-500' },
  { label: 'Evento', color: 'bg-sky-600', text: 'text-sky-900', bg: 'bg-sky-100/90', border: 'border-sky-600', darkBg: 'bg-sky-950/80', darkText: 'text-sky-200', darkBorder: 'border-sky-400', dot: 'bg-sky-500' },
  { label: 'Feriado', color: 'bg-purple-700', text: 'text-purple-950', bg: 'bg-purple-100/95', border: 'border-purple-700', darkBg: 'bg-purple-950/85', darkText: 'text-purple-200', darkBorder: 'border-purple-400', dot: 'bg-purple-500' },
  { label: 'Visita a Colegios', color: 'bg-violet-600', text: 'text-violet-900', bg: 'bg-violet-100/90', border: 'border-violet-600', darkBg: 'bg-violet-950/80', darkText: 'text-violet-200', darkBorder: 'border-violet-400', dot: 'bg-violet-500' },
  { label: 'Gira Vocacional', color: 'bg-teal-600', text: 'text-teal-900', bg: 'bg-teal-100/90', border: 'border-teal-600', darkBg: 'bg-teal-950/80', darkText: 'text-teal-200', darkBorder: 'border-teal-400', dot: 'bg-teal-400' },
  { label: 'Feria Vocacional', color: 'bg-pink-600', text: 'text-pink-900', bg: 'bg-pink-100/90', border: 'border-pink-600', darkBg: 'bg-pink-950/80', darkText: 'text-pink-200', darkBorder: 'border-pink-400', dot: 'bg-pink-500' },
  { label: 'Capacitación', color: 'bg-orange-600', text: 'text-orange-950', bg: 'bg-orange-100/90', border: 'border-orange-600', darkBg: 'bg-orange-950/80', darkText: 'text-orange-200', darkBorder: 'border-orange-400', dot: 'bg-orange-500' },
  { label: 'Otro', color: 'bg-slate-600', text: 'text-slate-800', bg: 'bg-slate-200/80', border: 'border-slate-500', darkBg: 'bg-slate-800/90', darkText: 'text-slate-200', darkBorder: 'border-slate-400', dot: 'bg-slate-400' },
];

const PROCESS_PALETTES = [
    { bg: 'bg-indigo-100/90', text: 'text-indigo-950', border: 'border-indigo-600', dot: 'bg-indigo-500', darkBg: 'bg-indigo-950/80', darkText: 'text-indigo-200', darkBorder: 'border-indigo-400' },
    { bg: 'bg-teal-100/90', text: 'text-teal-950', border: 'border-teal-600', dot: 'bg-teal-500', darkBg: 'bg-teal-950/80', darkText: 'text-teal-200', darkBorder: 'border-teal-400' },
    { bg: 'bg-pink-100/90', text: 'text-pink-950', border: 'border-pink-600', dot: 'bg-pink-500', darkBg: 'bg-pink-950/80', darkText: 'text-pink-200', darkBorder: 'border-pink-400' },
    { bg: 'bg-orange-100/90', text: 'text-orange-950', border: 'border-orange-600', dot: 'bg-orange-500', darkBg: 'bg-orange-950/80', darkText: 'text-orange-200', darkBorder: 'border-orange-400' },
    { bg: 'bg-violet-100/90', text: 'text-violet-950', border: 'border-violet-600', dot: 'bg-violet-500', darkBg: 'bg-violet-950/80', darkText: 'text-violet-200', darkBorder: 'border-violet-400' },
    { bg: 'bg-blue-100/90', text: 'text-blue-950', border: 'border-blue-600', dot: 'bg-blue-500', darkBg: 'bg-blue-950/80', darkText: 'text-blue-200', darkBorder: 'border-blue-400' },
];

const MONTH_NAMES_ES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
];

const WEEKDAY_HEADERS_MON = [
  { short: 'Lun', full: 'Lunes', isWeekend: false },
  { short: 'Mar', full: 'Martes', isWeekend: false },
  { short: 'Mié', full: 'Miércoles', isWeekend: false },
  { short: 'Jue', full: 'Jueves', isWeekend: false },
  { short: 'Vie', full: 'Viernes', isWeekend: false },
  { short: 'Sáb', full: 'Sábado', isWeekend: true },
  { short: 'Dom', full: 'Domingo', isWeekend: true },
];

const CALENDAR_DARK_MODE_KEY = 'unsaac_calendar_dark_mode';

export const getProcessColor = (proceso: string | undefined) => {
    if (!proceso || proceso.trim() === '') return null;
    let hash = 0;
    for (let i = 0; i < proceso.length; i++) {
        hash = proceso.charCodeAt(i) + ((hash << 5) - hash);
    }
    const index = Math.abs(hash) % PROCESS_PALETTES.length;
    return PROCESS_PALETTES[index];
};

export const CalendarEvents: React.FC<CalendarEventsProps> = ({ user, notify }) => {
  const [currentMonth, setCurrentMonth] = useState(() => startOfMonth(new Date()));
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());
  const [viewMode, setViewMode] = useState<'month' | 'week' | 'agenda'>('month');
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem(CALENDAR_DARK_MODE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [showSidePanel, setShowSidePanel] = useState<boolean>(true);
  const [showMultiDayThreads, setShowMultiDayThreads] = useState<boolean>(true);

  const toggleDarkMode = useCallback(() => {
    setIsDarkMode(prev => {
      const next = !prev;
      try {
        window.localStorage.setItem(CALENDAR_DARK_MODE_KEY, String(next));
      } catch {}
      return next;
    });
  }, []);

  const [events, setEvents] = useState<CalendarEvent[]>([]);
  
  // Custom Filters
  const [filterProceso, setFilterProceso] = useState<string>('Todos');
  const [filterAudiencia, setFilterAudiencia] = useState<string>('Todas');
  const [filterTipo, setFilterTipo] = useState<string>('Todos');
  const [searchQuery, setSearchQuery] = useState<string>('');
  
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [exportStartMonth, setExportStartMonth] = useState(format(new Date(), 'yyyy-MM'));
  const [exportEndMonth, setExportEndMonth] = useState(format(addMonths(new Date(), 1), 'yyyy-MM'));
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
  const [hoveredEventId, setHoveredEventId] = useState<string | null>(null);

  // Form State with Operational Fields
  const [formData, setFormData] = useState({
    title: '',
    description: '',
    start_date: format(new Date(), 'yyyy-MM-dd'),
    end_date: format(new Date(), 'yyyy-MM-dd'),
    type: 'Evento' as CalendarEvent['type'],
    color: '#0ea5e9',
    proceso: '',
    audiencia: 'Público General' as CalendarEvent['audiencia'],
    lugar: '',
    hora: '',
    estado_evento: 'Programado' as NonNullable<CalendarEvent['estado_evento']>,
    personal_asignado: [] as EventoPersonalAsignado[],
    colegios_itinerario: [] as ColegioItinerario[]
  });

  // Variables de control condicional según el Tipo de Evento
  const isVisita = formData.type === 'Visita a Colegios';
  const isGira = formData.type === 'Gira Vocacional';
  const isFeria = formData.type === 'Feria Vocacional';
  const isCapacitacion = formData.type === 'Capacitación';
  // Define si el evento requiere campos operativos de campo
  const isFieldEvent = isVisita || isGira || isFeria || isCapacitacion;

  // Regiones principales de influencia de la UNSAAC
  const REGIONES_GIRA = ['Cusco', 'Apurímac', 'Puno', 'Madre de Dios', 'Todas'];
  const [selectedRegionColegio, setSelectedRegionColegio] = useState<string>('Cusco');

  // Helper para normalizar caracteres de departamentos de la BD
  const formatDepartamento = (dep?: string) => {
    if (!dep) return '';
    return dep
      .replace(/Apur.*mac/i, 'Apurímac')
      .replace(/Ã¡/g, 'á')
      .replace(/Ã©/g, 'é')
      .replace(/Ã­/g, 'í')
      .replace(/Ã³/g, 'ó')
      .replace(/Ãº/g, 'ú')
      .replace(/Ã±/g, 'ñ')
      .replace(/Ã‘/g, 'Ñ');
  };

  // Estados para autocompletado de Colegios
  const [colegioSearchTerm, setColegioSearchTerm] = useState('');
  const [colegioSearchResults, setColegioSearchResults] = useState<any[]>([]);
  const [showColegioDropdown, setShowColegioDropdown] = useState(false);
  const [isSearchingColegio, setIsSearchingColegio] = useState(false);
  const colegioDropdownRef = useRef<HTMLDivElement>(null);
  const lastSelectedColegioRef = useRef<string>('');

  // Efecto de búsqueda optimizado para Colegios por Región (con debounce y soporte interregional)
  useEffect(() => {
    const term = colegioSearchTerm.trim();
    if (!term || term === lastSelectedColegioRef.current) return;
    if (term.length < 2) {
      setColegioSearchResults([]);
      setShowColegioDropdown(false);
      return;
    }
    const queryPattern = term.replace(/\s+/g, '%');
    const timer = setTimeout(async () => {
      setIsSearchingColegio(true);
      try {
        let query = supabase
          .from('colegios')
          .select('id, codigo_modular, nombre_ie, nivel_modalidad, provincia, distrito, departamento')
          .or(`nombre_ie.ilike.%${queryPattern}%,distrito.ilike.%${queryPattern}%,provincia.ilike.%${queryPattern}%`)
          .order('nivel_modalidad', { ascending: false })
          .limit(8);

        // Si no es 'Todas', filtra por el departamento seleccionado
        if (selectedRegionColegio !== 'Todas') {
          const cleanRegion = selectedRegionColegio.startsWith('Apur')
            ? 'Apur'
            : selectedRegionColegio.replace(/í/g, '_').replace(/á/g, '_');
          query = query.ilike('departamento', `%${cleanRegion}%`);
        }

        const { data, error } = await query;
        if (!error && data && data.length > 0) {
          setColegioSearchResults(data);
          setShowColegioDropdown(true);
        } else {
          setColegioSearchResults([]);
          setShowColegioDropdown(false);
        }
      } catch (err) {
        console.error('Error buscando colegios:', err);
      } finally {
        setIsSearchingColegio(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [colegioSearchTerm, selectedRegionColegio]);

  const handleSelectColegio = (col: any) => {
    lastSelectedColegioRef.current = col.nombre_ie;
    setColegioSearchResults([]);
    setShowColegioDropdown(false);

    if (isGira) {
      handleAddColegioItinerario(col);
    } else {
      const depDisplay = formatDepartamento(col.departamento);
      const depSuffix = depDisplay && depDisplay.toUpperCase() !== 'CUSCO' ? `, ${depDisplay}` : '';
      const formattedLugar = `${col.nombre_ie} (${col.nivel_modalidad || 'Secundaria'} - ${col.distrito || col.provincia}${depSuffix})`;
      setFormData(prev => ({
        ...prev,
        lugar: formattedLugar,
        // Sugerir título si está vacío o es genérico
        title: (!prev.title || prev.title.startsWith('Visita a I.E.')) 
          ? `Visita a I.E. ${col.nombre_ie}` 
          : prev.title
      }));
      setColegioSearchTerm(col.nombre_ie);
    }
  };

  // Agregar colegio al Itinerario de la Gira Vocacional (guardando departamento)
  const handleAddColegioItinerario = (col: any) => {
    const isAlreadyAdded = formData.colegios_itinerario?.some(
      c => (col.codigo_modular && c.codigo_modular === col.codigo_modular) || 
           c.nombre_ie.toLowerCase().trim() === (col.nombre_ie || '').toLowerCase().trim()
    );
    if (isAlreadyAdded) {
      notify('Este colegio ya se encuentra en el itinerario de la gira', 'warning');
      setColegioSearchTerm('');
      lastSelectedColegioRef.current = '';
      return;
    }
    const depDisplay = formatDepartamento(col.departamento) || (selectedRegionColegio !== 'Todas' ? selectedRegionColegio : 'Cusco');
    const nuevoItem: ColegioItinerario = {
      id: col.id || Date.now().toString(),
      codigo_modular: col.codigo_modular,
      nombre_ie: col.nombre_ie,
      nivel_modalidad: col.nivel_modalidad || 'Secundaria',
      distrito: col.distrito || '',
      provincia: col.provincia || 'Cusco',
      departamento: depDisplay,
      dia_estimado: `Día ${(formData.colegios_itinerario?.length || 0) + 1}`
    };
    setFormData(prev => ({
      ...prev,
      colegios_itinerario: [...(prev.colegios_itinerario || []), nuevoItem],
      title: (!prev.title || prev.title.startsWith('Gira Vocacional')) 
        ? `Gira Vocacional: ${prev.lugar || col.provincia || depDisplay || 'Región'}` 
        : prev.title
    }));
    setColegioSearchTerm('');
    lastSelectedColegioRef.current = '';
    setColegioSearchResults([]);
    setShowColegioDropdown(false);
  };

  // Alias para compatibilidad
  const handleAddColegioToItinerario = handleAddColegioItinerario;

  // Agregar colegio manual o personalizado al Itinerario
  const handleAddCustomColegioItinerario = () => {
    const term = colegioSearchTerm.trim();
    if (!term) return;
    const depDisplay = selectedRegionColegio !== 'Todas' ? selectedRegionColegio : 'Cusco';
    const nuevoItem: ColegioItinerario = {
      id: Date.now().toString(),
      nombre_ie: term,
      nivel_modalidad: 'Secundaria',
      distrito: 'Por definir',
      provincia: formData.lugar?.split(/[:,-]/)[0]?.trim() || 'Provincia',
      departamento: depDisplay,
      dia_estimado: `Día ${(formData.colegios_itinerario?.length || 0) + 1}`
    };
    setFormData(prev => ({
      ...prev,
      colegios_itinerario: [...(prev.colegios_itinerario || []), nuevoItem]
    }));
    setColegioSearchTerm('');
    lastSelectedColegioRef.current = '';
    setColegioSearchResults([]);
    setShowColegioDropdown(false);
  };

  // Quitar colegio del itinerario
  const handleRemoveColegioItinerario = (index: number) => {
    setFormData(prev => ({
      ...prev,
      colegios_itinerario: (prev.colegios_itinerario || []).filter((_, i) => i !== index)
    }));
  };

  // Modificar día o turno estimado en el itinerario
  const handleUpdateColegioDia = (index: number, dia: string) => {
    setFormData(prev => ({
      ...prev,
      colegios_itinerario: (prev.colegios_itinerario || []).map((c, i) => 
        i === index ? { ...c, dia_estimado: dia } : c
      )
    }));
  };

  // Staff Search State for personal_directorio Autocomplete
  const [staffSearchTerm, setStaffSearchTerm] = useState('');
  const [staffSearchResults, setStaffSearchResults] = useState<any[]>([]);
  const [showStaffDropdown, setShowStaffDropdown] = useState(false);
  const staffDropdownRef = useRef<HTMLDivElement>(null);

  // Real-time Staff Search from personal_directorio with wildcard % for spaces
  useEffect(() => {
    const searchStaff = async () => {
      const term = staffSearchTerm.trim();
      if (term.length < 2) {
        setStaffSearchResults([]);
        setShowStaffDropdown(false);
        return;
      }
      const queryPattern = term.replace(/\s+/g, '%');
      try {
        const { data, error } = await supabase
          .from('personal_directorio')
          .select('*')
          .or(`nombre.ilike.%${queryPattern}%,dni.ilike.%${queryPattern}%`)
          .limit(10);
        if (!error && data) {
          setStaffSearchResults(data);
          setShowStaffDropdown(true);
        } else {
          setStaffSearchResults([]);
          setShowStaffDropdown(false);
        }
      } catch (err) {
        console.error('Error buscando en personal_directorio:', err);
      }
    };
    const debounceId = setTimeout(searchStaff, 250);
    return () => clearTimeout(debounceId);
  }, [staffSearchTerm]);

  // Click outside to close dropdowns (Staff & Colegios)
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (staffDropdownRef.current && !staffDropdownRef.current.contains(event.target as Node)) {
        setShowStaffDropdown(false);
      }
      if (colegioDropdownRef.current && !colegioDropdownRef.current.contains(event.target as Node)) {
        setShowColegioDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleAddStaff = (person: any) => {
    const alreadyExists = formData.personal_asignado.some(
      p => p.dni === person.dni || p.id === person.id
    );
    if (alreadyExists) {
      notify(`"${person.nombre}" ya está en la delegación de este evento.`, 'warning');
      return;
    }
    const defaultRol: EventoPersonalAsignado['rol_comision'] = 
      formData.personal_asignado.length === 0 ? 'Coordinador' : 'Participante';

    const newMember: EventoPersonalAsignado = {
      id: person.id || person.dni,
      dni: person.dni,
      nombre: person.nombre,
      telefono: person.telefono || '',
      correo: person.correo || '',
      dependencia: person.facultad_dependencia || person.departamento_cargo || '',
      rol_comision: defaultRol
    };

    setFormData(prev => ({
      ...prev,
      personal_asignado: [...prev.personal_asignado, newMember]
    }));
    setStaffSearchTerm('');
    setShowStaffDropdown(false);
    setStaffSearchResults([]);
  };

  const handleUpdateStaffRole = (dni: string, role: EventoPersonalAsignado['rol_comision']) => {
    setFormData(prev => ({
      ...prev,
      personal_asignado: prev.personal_asignado.map(m => m.dni === dni ? { ...m, rol_comision: role } : m)
    }));
  };

  const handleRemoveStaff = (dni: string) => {
    setFormData(prev => ({
      ...prev,
      personal_asignado: prev.personal_asignado.filter(m => m.dni !== dni)
    }));
  };

  // Generador de Ficha de Comisión y Hoja de Ruta de Giras Vocacionales en PDF
  const exportComisionPDF = (eventData?: CalendarEvent | null) => {
    const ev = eventData || selectedEvent || {
      id: 'preview',
      title: formData.title,
      description: formData.description,
      start_date: formData.start_date,
      end_date: formData.end_date,
      type: formData.type,
      color: formData.color,
      proceso: formData.proceso,
      audiencia: formData.audiencia,
      lugar: formData.lugar,
      hora: formData.hora,
      estado_evento: formData.estado_evento,
      personal_asignado: formData.personal_asignado,
      colegios_itinerario: formData.colegios_itinerario,
      created_at: new Date().toISOString()
    };

    if (!ev.title) {
      notify('Por favor ingrese al menos el título de la actividad para generar el documento', 'warning');
      return;
    }

    const isEvGira = ev.type === 'Gira Vocacional';

    try {
      const doc = new jsPDF('portrait');
      const pageWidth = doc.internal.pageSize.width;
      const pageHeight = doc.internal.pageSize.height;

      // Franja superior institucional rojo UNSAAC #7B1523
      doc.setFillColor(123, 21, 35);
      doc.rect(0, 0, pageWidth, 6, 'F');

      // Membrete Superior
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(13);
      doc.setTextColor(123, 21, 35);
      doc.text('UNIVERSIDAD NACIONAL DE SAN ANTONIO ABAD DEL CUSCO', pageWidth / 2, 17, { align: 'center' });

      doc.setFontSize(10.5);
      doc.setTextColor(70, 70, 70);
      doc.text('DIRECCIÓN DE ADMISIÓN', pageWidth / 2, 23, { align: 'center' });

      // Banner del Título Oficial
      doc.setFillColor(isEvGira ? 240 : 248, isEvGira ? 253 : 250, isEvGira ? 250 : 252);
      doc.setDrawColor(isEvGira ? 153 : 226, isEvGira ? 219 : 232, isEvGira ? 210 : 240);
      doc.roundedRect(14, 28, pageWidth - 28, 11, 2, 2, 'FD');
      doc.setFontSize(11);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(isEvGira ? 19 : 30, isEvGira ? 78 : 41, isEvGira ? 74 : 59);
      
      const docHeaderTitle = isEvGira 
        ? 'HOJA DE RUTA Y COMISIÓN DE DIFUSIÓN VOCACIONAL'
        : 'HOJA DE COMISIÓN DE VISITA INSTITUCIONAL';
      doc.text(docHeaderTitle, pageWidth / 2, 35, { align: 'center' });

      // Formatear Fechas del Viaje
      const isMultiDay = ev.start_date !== ev.end_date;
      const fechaTexto = isMultiDay
        ? `Del ${format(parseISO(ev.start_date), 'dd/MM/yyyy')} al ${format(parseISO(ev.end_date), 'dd/MM/yyyy')}`
        : format(parseISO(ev.start_date), 'dd/MM/yyyy');

      // 1. Tabla de Datos Operativos y Circuito
      const datosOperativosBody = isEvGira ? [
        ['ACTIVIDAD / GIRA:', (ev.title || '').toUpperCase()],
        ['CIRCUITO / ZONA PROVINCIAL:', (ev.lugar || 'No especificado').toUpperCase()],
        ['FECHAS DEL VIAJE (DESDE - HASTA):', fechaTexto],
        ['HORA DE SALIDA / PARTIDA:', ev.hora || '07:30 AM'],
        ['PROCESO DE ADMISIÓN:', ev.proceso || 'Institucional General'],
        ['ESTADO DE LA GIRA:', ev.estado_evento || 'Programado'],
        ['OBJETIVO / DESCRIPCIÓN:', ev.description || 'Promoción de la oferta académica y difusión de los concursos de admisión de la UNSAAC en colegios secundarios de la región.']
      ] : [
        ['ACTIVIDAD / EVENTO:', (ev.title || '').toUpperCase()],
        ['TIPO DE ACTIVIDAD:', ev.type || 'Evento'],
        ['COLEGIO / INSTITUCIÓN:', (ev.lugar || 'No especificado').toUpperCase()],
        ['FECHA PROGRAMADA:', fechaTexto],
        ['HORA DE ENCUENTRO / SALIDA:', ev.hora || 'Por coordinar'],
        ['PROCESO DE ADMISIÓN:', ev.proceso || 'Institucional General'],
        ['ESTADO DEL EVENTO:', ev.estado_evento || 'Programado'],
        ['OBJETIVO / DESCRIPCIÓN:', ev.description || 'Comisión oficial de difusión de carreras profesionales y orientación vocacional.']
      ];

      autoTable(doc, {
        startY: 42,
        margin: { left: 14, right: 14 },
        theme: 'plain',
        styles: { fontSize: 8.5, cellPadding: 2, textColor: [30, 41, 59] },
        columnStyles: {
          0: { fontStyle: 'bold', cellWidth: 62, textColor: [100, 116, 139] },
          1: { cellWidth: 'auto' },
        },
        body: datosOperativosBody
      });

      let currentY = (doc as any).lastAutoTable.finalY + 6;

      // 2. SI ES GIRA VOCACIONAL: TABLA DE RUTA DE COLEGIOS CON SELLO Y FIRMA
      if (isEvGira) {
        doc.setFontSize(10);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(19, 78, 74); // Teal oscuro
        doc.text('ITINERARIO DE COLEGIOS Y VISITAS (HOJA DE RUTA)', 14, currentY);

        const itinerario = ev.colegios_itinerario || [];
        const itinerarioTableData = itinerario.length > 0
          ? itinerario.map((col, idx) => [
              idx + 1,
              (col.nombre_ie || '').toUpperCase(),
              `${col.distrito || '-'} / ${col.provincia || 'Cusco'}${col.departamento && col.departamento.toUpperCase() !== 'CUSCO' ? ` (${col.departamento})` : ''}`,
              col.dia_estimado || `Día ${idx + 1}`,
              '' // Casillero en blanco para SELLO Y FIRMA DEL DIRECTOR
            ])
          : [
              ['1', (ev.lugar || 'COLEGIOS DE LA RUTA PROVINCIAL').toUpperCase(), 'CUSCO', 'Día 1', '']
            ];

        autoTable(doc, {
          startY: currentY + 3,
          margin: { left: 14, right: 14 },
          head: [['N°', 'COLEGIO / INSTITUCIÓN EDUCATIVA', 'DISTRITO / PROVINCIA', 'DÍA / TURNO', 'SELLO Y FIRMA DEL DIRECTOR']],
          body: itinerarioTableData,
          theme: 'grid',
          headStyles: {
            fillColor: [19, 78, 74],
            textColor: 255,
            fontSize: 7.5,
            fontStyle: 'bold',
            halign: 'center',
            valign: 'middle'
          },
          styles: {
            fontSize: 7.5,
            valign: 'middle',
            minCellHeight: 18, // Espacio amplio para sello físico y firma del director del colegio
            textColor: [30, 41, 59]
          },
          columnStyles: {
            0: { halign: 'center', cellWidth: 10 },
            1: { cellWidth: 62, fontStyle: 'bold' },
            2: { cellWidth: 44 },
            3: { halign: 'center', cellWidth: 26 },
            4: { cellWidth: 40 } // Sello y Firma del Director
          }
        });

        currentY = (doc as any).lastAutoTable.finalY + 6;
      }

      // 3. TABLA DE PERSONAL ASIGNADO / COMISIONADOS
      doc.setFontSize(10);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(123, 21, 35);
      doc.text(isEvGira ? 'PERSONAL COMISIONADO Y DELEGACIÓN INSTITUCIONAL' : 'DELEGACIÓN Y PERSONAL ASIGNADO', 14, currentY);

      const personal = ev.personal_asignado || [];
      const tableData = personal.length > 0
        ? personal.map((p, idx) => [
            idx + 1,
            (p.nombre || '').toUpperCase(),
            p.dni || '-',
            p.rol_comision || 'Participante',
            '' // Casillero en blanco para firma de asistencia
          ])
        : [['-', 'Sin integrantes registrados en la delegación oficial', '-', '-', '']];

      autoTable(doc, {
        startY: currentY + 3,
        margin: { left: 14, right: 14 },
        head: [['N°', 'APELLIDOS Y NOMBRES', 'DNI', 'CARGO / FUNCIÓN', 'FIRMA DE ASISTENCIA']],
        body: tableData,
        theme: 'grid',
        headStyles: {
          fillColor: [123, 21, 35],
          textColor: 255,
          fontSize: 7.5,
          fontStyle: 'bold',
          halign: 'center',
          valign: 'middle'
        },
        styles: {
          fontSize: 7.5,
          valign: 'middle',
          minCellHeight: 13,
          textColor: [30, 41, 59]
        },
        columnStyles: {
          0: { halign: 'center', cellWidth: 10 },
          1: { cellWidth: 78, fontStyle: 'bold' },
          2: { halign: 'center', cellWidth: 26 },
          3: { halign: 'center', cellWidth: 38 },
          4: { cellWidth: 30 }
        }
      });

      const afterTableY = (doc as any).lastAutoTable.finalY;

      // Sección de Firmas de Autoridad al pie
      const sigY = Math.max(afterTableY + 28, pageHeight - 38);

      doc.setDrawColor(180, 180, 180);
      doc.setLineWidth(0.5);

      // Firma Coordinador
      doc.line(24, sigY, 90, sigY);
      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(70, 70, 70);
      doc.text(isEvGira ? 'COORDINADOR(A) DE LA GIRA' : 'COORDINADOR(A) DE LA COMISIÓN', 57, sigY + 4.5, { align: 'center' });
      doc.setFont('helvetica', 'normal');
      doc.text('Firma y Post Firma', 57, sigY + 8.5, { align: 'center' });

      // Firma Dirección
      doc.line(pageWidth - 90, sigY, pageWidth - 24, sigY);
      doc.setFont('helvetica', 'bold');
      doc.text('DIRECCIÓN DE ADMISIÓN', pageWidth - 57, sigY + 4.5, { align: 'center' });
      doc.setFont('helvetica', 'normal');
      doc.text('UNSAAC - Visto Bueno', pageWidth - 57, sigY + 8.5, { align: 'center' });

      // Pie de Página
      doc.setFontSize(7);
      doc.setTextColor(140, 140, 140);
      doc.text(`Generado el ${format(new Date(), 'dd/MM/yyyy HH:mm')} - Sistema de Admisión UNSAAC`, 14, pageHeight - 5);

      const cleanTitle = (ev.title || (isEvGira ? 'gira_vocacional' : 'comision')).replace(/[^a-zA-Z0-9]/g, '_');
      const filename = isEvGira 
        ? `Hoja_Ruta_Gira_${cleanTitle}_${ev.start_date}.pdf`
        : `Ficha_Comision_${cleanTitle}_${ev.start_date}.pdf`;

      doc.save(filename);
      notify(isEvGira ? 'Hoja de Ruta de Gira Vocacional generada exitosamente' : 'Ficha de Comisión generada exitosamente', 'success');
    } catch (err: any) {
      console.error('Error generando documento PDF:', err);
      notify(`Error al exportar documento: ${err.message}`, 'error');
    }
  };

  // Extract unique process labels from data
  const procesosUnicos = useMemo(() => {
     const p = events.map(e => e.proceso).filter(Boolean);
     return ['Todos', ...Array.from(new Set(p))];
  }, [events]);

  const filteredEvents = useMemo(() => {
      return events.filter(e => {
         const matchProceso = filterProceso === 'Todos' || e.proceso === filterProceso;
         const matchAudiencia = filterAudiencia === 'Todas' || e.audiencia === filterAudiencia;
         const matchTipo = filterTipo === 'Todos' || e.type === filterTipo;
         const matchSearch = searchQuery.trim() === '' || 
           e.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
           (e.lugar && e.lugar.toLowerCase().includes(searchQuery.toLowerCase()));
         return matchProceso && matchAudiencia && matchTipo && matchSearch;
      });
  }, [events, filterProceso, filterAudiencia, filterTipo, searchQuery]);

  // Métricas del mes activo (actividades, feriados y plazos multi-día vigentes)
  const monthMetrics = useMemo(() => {
      const monthStart = startOfMonth(currentMonth);
      const monthEnd = endOfMonth(currentMonth);
      
      const monthEvents = filteredEvents.filter(e => {
          const s = parseISO(e.start_date);
          const end = parseISO(e.end_date);
          return s <= monthEnd && end >= monthStart;
      });

      const feriados = monthEvents.filter(e => e.type === 'Feriado').length;
      const plazos = monthEvents.filter(e => e.type !== 'Feriado' && e.start_date !== e.end_date).length;
      const actividades = monthEvents.length - feriados;

      return { actividades, feriados, plazos };
  }, [filteredEvents, currentMonth]);

  // Búsqueda Inteligente: saltar al mes y fecha del primer resultado
  useEffect(() => {
      if (searchQuery.trim() && filteredEvents.length > 0) {
          const firstMatch = [...filteredEvents].sort((a, b) => a.start_date.localeCompare(b.start_date))[0];
          if (firstMatch) {
              const matchDate = parseISO(firstMatch.start_date);
              setCurrentMonth(startOfMonth(matchDate));
              setSelectedDate(matchDate);
          }
      }
  }, [searchQuery]);

  useEffect(() => {
    fetchEvents();
  }, []);

  const fetchEvents = async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('eventos')
        .select('*')
        .order('start_date', { ascending: true });

      if (error) throw error;

      // Hydrate colegios_itinerario from column or embedded fallback metadata
      const parsedEvents = (data || []).map(ev => {
        let itinerario = ev.colegios_itinerario;
        let desc = ev.description || '';
        if (!itinerario && desc.includes('<!--ITINERARIO_DATA:')) {
          try {
            const match = desc.match(/<!--ITINERARIO_DATA:(.*?)-->/s);
            if (match && match[1]) {
              itinerario = JSON.parse(match[1]);
              desc = desc.replace(/<!--ITINERARIO_DATA:.*?-->/s, '').trim();
            }
          } catch (e) {
            console.warn('Error parsing itinerario fallback', e);
          }
        }
        return {
          ...ev,
          description: desc,
          colegios_itinerario: itinerario || []
        };
      });

      setEvents(parsedEvents);
    } catch (err: any) {
      notify(err.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    if (!formData.title.trim()) {
        notify('El título es requerido', 'warning');
        return;
    }

    // Check for Holiday overlap
    const newStartStr = formData.start_date;
    const newEndStr = formData.end_date;
    const newStart = parseISO(newStartStr);
    const newEnd = parseISO(newEndStr);
    const interval = { start: newStart, end: newEnd };
    const isMultiDay = newStartStr !== newEndStr;

    const holidays = events.filter(e => e.type === 'Feriado' && (!selectedEvent || e.id !== selectedEvent.id));
    const otherEvents = events.filter(e => e.type !== 'Feriado' && (!selectedEvent || e.id !== selectedEvent.id));

    // If saving a holiday, check if there are any single-day events in that range
    if (formData.type === 'Feriado') {
        const hasOverlapWithSingleDayEvents = otherEvents.some(e => {
            const isOtherMultiDay = e.start_date !== e.end_date;
            if (isOtherMultiDay) return false; // Permitimos que plazos largos existan sobre feriados

            const eStart = parseISO(e.start_date);
            const eEnd = parseISO(e.end_date);
            return isWithinInterval(eStart, interval) || isWithinInterval(eEnd, interval) || 
                   isWithinInterval(newStart, { start: eStart, end: eEnd });
        });
        if (hasOverlapWithSingleDayEvents) {
            notify('No se puede programar un feriado sobre días que ya tienen eventos únicos (1 día).', 'error');
            return;
        }
    } else {
        // Solo aplica la restricción del feriado si el evento normal a crear consta de 1 solo día
        if (!isMultiDay) {
            const hasHolidayOverlap = holidays.some(h => {
                const hStart = parseISO(h.start_date);
                const hEnd = parseISO(h.end_date);
                return isWithinInterval(hStart, interval) || isWithinInterval(hEnd, interval) || 
                       isWithinInterval(newStart, { start: hStart, end: hEnd });
            });
            if (hasHolidayOverlap) {
                notify('No se puede programar un evento único de 1 día en un FERIADO.', 'error');
                return;
            }
        }
    }
    
    setLoading(true);
    setShowDeleteConfirm(false);
    try {
      let finalDesc = formData.description?.trim() || '';
      if (isGira && formData.colegios_itinerario && formData.colegios_itinerario.length > 0) {
        finalDesc = `<!--ITINERARIO_DATA:${JSON.stringify(formData.colegios_itinerario)}-->\n${finalDesc}`.trim();
      }

      const eventData: any = {
        title: formData.title.trim(),
        description: finalDesc || null,
        start_date: formData.start_date,
        end_date: formData.end_date,
        type: formData.type,
        color: formData.color,
        proceso: formData.proceso?.trim() || null,
        audiencia: formData.audiencia,
        lugar: isFieldEvent ? (formData.lugar?.trim() || null) : null,
        hora: isFieldEvent ? (formData.hora?.trim() || null) : null,
        estado_evento: isFieldEvent ? (formData.estado_evento || 'Programado') : 'Programado',
        personal_asignado: isFieldEvent ? (formData.personal_asignado || []) : [],
        colegios_itinerario: isGira ? (formData.colegios_itinerario || []) : [],
        user_id: user.id
      };

      if (selectedEvent) {
        const { error } = await supabase
          .from('eventos')
          .update(eventData)
          .eq('id', selectedEvent.id);
        if (error) {
          if (error.code === '42703') {
            delete eventData.colegios_itinerario;
            const { error: retryErr } = await supabase.from('eventos').update(eventData).eq('id', selectedEvent.id);
            if (retryErr) throw retryErr;
          } else {
            throw error;
          }
        }
        notify('Evento actualizado exitosamente');
      } else {
        const { error } = await supabase
          .from('eventos')
          .insert([eventData]);
        if (error) {
          if (error.code === '42703') {
            delete eventData.colegios_itinerario;
            const { error: retryErr } = await supabase.from('eventos').insert([eventData]);
            if (retryErr) throw retryErr;
          } else {
            throw error;
          }
        }
        notify('Evento creado exitosamente');
      }

      setIsModalOpen(false);
      setSelectedEvent(null);
      setFormData({
        title: '',
        description: '',
        start_date: format(new Date(), 'yyyy-MM-dd'),
        end_date: format(new Date(), 'yyyy-MM-dd'),
        type: 'Evento',
        color: '#0ea5e9',
        proceso: '',
        audiencia: 'Público General',
        lugar: '',
        hora: '',
        estado_evento: 'Programado',
        personal_asignado: [],
        colegios_itinerario: []
      });
      lastSelectedColegioRef.current = '';
      setStaffSearchTerm('');
      setStaffSearchResults([]);
      setShowStaffDropdown(false);
      setColegioSearchTerm('');
      setColegioSearchResults([]);
      setShowColegioDropdown(false);
      setIsSearchingColegio(false);
      fetchEvents();
    } catch (err: any) {
      notify(err.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: string) => {
    setLoading(true);
    try {
      const { error } = await supabase
        .from('eventos')
        .delete()
        .eq('id', id);
      if (error) throw error;
      notify('Evento eliminado');
      setIsModalOpen(false);
      setSelectedEvent(null);
      setColegioSearchTerm('');
      setColegioSearchResults([]);
      setShowColegioDropdown(false);
      fetchEvents();
    } catch (err: any) {
      notify(err.message, 'error');
    } finally {
      setLoading(false);
      setShowDeleteConfirm(false);
    }
  };

  const exportToPDF = () => {
    const start = parseISO(`${exportStartMonth}-01`);
    const end = parseISO(`${exportEndMonth}-01`);
    const monthsDiff = differenceInCalendarMonths(end, start);
    
    if (monthsDiff < 0) {
        notify('El mes de fin no puede ser anterior al de inicio', 'warning');
        return;
    }

    const doc = new jsPDF('landscape'); // A4 APAISADO
    
    for (let m = 0; m <= monthsDiff; m++) {
        if (m > 0) doc.addPage('a4', 'landscape');
        const currentPDFMonth = addMonths(start, m);
        const monthStartPdf = startOfMonth(currentPDFMonth);
        const monthEndPdf = endOfMonth(monthStartPdf);

        const monthStr = format(currentPDFMonth, 'MMMM yyyy', { locale: es }).toUpperCase();
        
        let subTitleStr = '';
        if (filterProceso !== 'Todos') subTitleStr += ` - PROCESO: ${filterProceso}`;
        if (filterAudiencia !== 'Todas') subTitleStr += ` (${filterAudiencia})`;

        const titleBase = `CALENDARIO DE ACTIVIDADES DE LA DIRECCIÓN DE ADMISIÓN${subTitleStr}`;
        doc.setFontSize(12);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(165, 29, 45); // UNSAAC Red (from other reports)
        doc.text(titleBase, 10, 18);
        
        const textWidth = doc.getTextWidth(titleBase);
        doc.setTextColor(100, 100, 100); // gris
        doc.text(` - ${monthStr}`, 10 + textWidth, 18);
        
        const startOfGrid = startOfWeek(monthStartPdf, { weekStartsOn: 0 }); // Domingo
        const endOfGrid = endOfWeek(monthEndPdf, { weekStartsOn: 0 });
        const days = eachDayOfInterval({ start: startOfGrid, end: endOfGrid });
        
        const weeks = [];
        for (let i = 0; i < days.length; i += 7) {
          weeks.push(days.slice(i, i + 7));
        }
        
        const bodyData = weeks.map(week => {
          return week.map(day => {
            // USAR EVENTOS FILTRADOS AQUI PARA QUE LOS REPORTES SEAN ESPECIFICOS
            const dayEvents = filteredEvents.filter(event => {
                const s = parseISO(event.start_date);
                const e = parseISO(event.end_date);
                return isWithinInterval(day, { start: s, end: e });
            });
            let cellText = '';
            dayEvents.forEach(e => {
              const isStart = isSameDay(parseISO(e.start_date), day);
              const isEnd = isSameDay(parseISO(e.end_date), day);
              const isMultiDay = e.start_date !== e.end_date;
              const isMiddleDay = isMultiDay && !isStart && !isEnd;

              if (!isMiddleDay) {
                let prefix = '• ';
                if (isMultiDay && isStart) prefix = '[ INICIO ] ';
                if (isMultiDay && isEnd) prefix = '[ FIN ] ';
                cellText += `${prefix}${e.title.toUpperCase()}\n\n`; // Double newline para separar bien eventos visualmente
              }
            });
            return cellText.trimEnd();
          });
        });

        const pageWidth = doc.internal.pageSize.width;
        const tableMarginRight = 24;

        autoTable(doc, {
          startY: 23,
          margin: { left: 10, right: tableMarginRight, bottom: 10 },
          head: [['DOMINGO', 'LUNES', 'MARTES', 'MIÉRCOLES', 'JUEVES', 'VIERNES', 'SÁBADO']],
          body: bodyData,
          theme: 'grid',
          columnStyles: {
            0: { cellWidth: 20 }, // DOMINGO delgado
            1: { cellWidth: 40.5 },
            2: { cellWidth: 40.5 },
            3: { cellWidth: 40.5 },
            4: { cellWidth: 40.5 },
            5: { cellWidth: 40.5 },
            6: { cellWidth: 40.5 },
          },
          styles: {
            fontSize: 6,
            font: 'helvetica',
            valign: 'top',
            halign: 'left',
            minCellHeight: 28,
            lineWidth: 0.1,
            lineColor: [200, 200, 200],
            cellPadding: { top: 6, right: 2, bottom: 2, left: 2 }, // Top padding empuja el texto para que NO choque con el número
            textColor: [40, 40, 40],
            overflow: 'linebreak'
          },
          headStyles: {
            fillColor: [123, 21, 35], // Rojo institucional UNSAAC (mismo usado en Asistencias)
            textColor: 255,
            halign: 'center',
            valign: 'middle',
            fontStyle: 'bold',
            fontSize: 8,
          },
          didParseCell: function(data) {
            if (data.section === 'body') {
              const cellIndex = data.column.index;
              const weekIndex = data.row.index;
              const day = days[weekIndex * 7 + cellIndex];
              const dayEvents = getEventsForDay(day);

              const isTargetMonth = isSameMonth(day, currentPDFMonth);
              if (!isTargetMonth) {
                data.cell.styles.textColor = [160, 160, 160];
              }

              // Fondos dinámicos
              const feriado = dayEvents.find(e => e.type === 'Feriado');
              const examen = dayEvents.find(e => e.type === 'Examen');
              const inscripcion = dayEvents.find(e => e.type === 'Inscripción');

              if (feriado) {
                data.cell.styles.fillColor = [254, 202, 202]; // Rojo claro
                data.cell.styles.textColor = [153, 27, 27];
              } else if (examen) {
                data.cell.styles.fillColor = [254, 240, 138]; // Amarillo
              } else if (inscripcion) {
                data.cell.styles.fillColor = [241, 245, 249]; // Azul super claro/grisáceo
              } else if (cellIndex === 0) {
                data.cell.styles.fillColor = [248, 250, 252]; // Domingos
              }
            }
          },
          didDrawCell: function(data) {
            if (data.section === 'body') {
                const cellIndex = data.column.index;
                const weekIndex = data.row.index;
                const day = days[weekIndex * 7 + cellIndex];
                const isTargetMonth = isSameMonth(day, currentPDFMonth);
                
                // Dibujar el número en la esquina superior izquierda
                doc.setFontSize(9);
                doc.setFont('helvetica', isTargetMonth ? 'bold' : 'normal');
                
                const feriado = getEventsForDay(day).find(e => e.type === 'Feriado');
                if (!isTargetMonth) doc.setTextColor(160, 160, 160);
                else if (feriado) doc.setTextColor(153, 27, 27);
                else doc.setTextColor(40, 40, 40);
                
                doc.text(format(day, 'd'), data.cell.x + 2, data.cell.y + 4, { align: 'left' });
            }
          }
        });

        // Franja vertical derecha con el nombre del mes
        const finalY = (doc as any).lastAutoTable.finalY || 180;
        const endY = Math.max(finalY, 150);
        const startY = 23;

        
        doc.setFillColor(123, 21, 35); // Fondo rojo institucional
        doc.rect(pageWidth - 20, startY, 14, endY - startY, 'F');
        
        doc.setTextColor(255, 255, 255); // Texto blanco
        doc.setFontSize(16);
        doc.setFont('helvetica', 'bold');
        
        const monthNameSide = format(currentPDFMonth, 'MMMM', { locale: es }).toUpperCase();
        const chars = monthNameSide.split('');
        let currentY = startY + 15;
        
        chars.forEach(char => {
            doc.text(char, pageWidth - 13, currentY, { align: 'center' });
            currentY += 8;
        });
    }

    doc.save(`calendario_unsaac_${format(start, 'yyyyMM')}_al_${format(end, 'yyyyMM')}.pdf`);
    setIsExportModalOpen(false);
  };


  // Pre-parse filtered events once for O(1) lookups and smooth 60fps hover
  const parsedFilteredEvents = useMemo(() => {
    return filteredEvents.map((event) => {
      const start = parseISO(event.start_date);
      const end = parseISO(event.end_date);
      const isMultiDay = event.start_date !== event.end_date;
      const totalDays = Math.max(1, differenceInCalendarDays(end, start) + 1);
      return { event, start, end, isMultiDay, totalDays };
    });
  }, [filteredEvents]);

  const getEventsForDay = useCallback((day: Date) => {
    return parsedFilteredEvents
      .filter(({ start, end }) => isWithinInterval(day, { start, end }))
      .map(({ event }) => event);
  }, [parsedFilteredEvents]);

  // Visible grid days for focused Month View (Lunes a Domingo)
  const monthGridDays = useMemo(() => {
    const start = startOfWeek(startOfMonth(currentMonth), { weekStartsOn: 1 });
    const end = endOfWeek(endOfMonth(currentMonth), { weekStartsOn: 1 });
    return eachDayOfInterval({ start, end });
  }, [currentMonth]);

  // Visible 7 days for Week View (Lunes a Domingo around selectedDate)
  const weekDays = useMemo(() => {
    const start = startOfWeek(selectedDate, { weekStartsOn: 1 });
    const end = endOfWeek(selectedDate, { weekStartsOn: 1 });
    return eachDayOfInterval({ start, end });
  }, [selectedDate]);

  // Map visible dates -> parsed event entries
  const visibleEventsByDate = useMemo(() => {
    const map = new Map<string, typeof parsedFilteredEvents>();
    const targetDays = viewMode === 'week' ? weekDays : monthGridDays;
    for (const day of targetDays) {
      const key = format(day, 'yyyy-MM-dd');
      const dayMatches = parsedFilteredEvents.filter(({ start, end }) =>
        isWithinInterval(day, { start, end })
      );
      map.set(key, dayMatches);
    }
    return map;
  }, [parsedFilteredEvents, monthGridDays, weekDays, viewMode]);

  // Multi-day events spanning the current Week View
  const weekMultiDayEvents = useMemo(() => {
    if (weekDays.length === 0) return [];
    const wStart = weekDays[0];
    const wEnd = weekDays[weekDays.length - 1];
    return parsedFilteredEvents.filter(
      ({ isMultiDay, start, end }) => isMultiDay && start <= wEnd && end >= wStart
    );
  }, [parsedFilteredEvents, weekDays]);

  // Selected Day Side-Panel Data (Eventos del día + Plazos Vigentes + Próximos)
  const selectedDayData = useMemo(() => {
    const allOnDay = parsedFilteredEvents.filter(({ start, end }) =>
      isWithinInterval(selectedDate, { start, end })
    );

    const directEvents = allOnDay.filter(
      ({ isMultiDay, start, end }) =>
        !isMultiDay || isSameDay(start, selectedDate) || isSameDay(end, selectedDate)
    );

    const activeDeadlines = allOnDay
      .filter(({ isMultiDay }) => isMultiDay)
      .map((item) => {
        const currentDayNum = Math.min(
          item.totalDays,
          Math.max(1, differenceInCalendarDays(selectedDate, item.start) + 1)
        );
        const daysRemaining = Math.max(0, differenceInCalendarDays(item.end, selectedDate));
        const progress = Math.round((currentDayNum / item.totalDays) * 100);
        return { ...item, currentDayNum, daysRemaining, progress };
      })
      .sort((a, b) => a.daysRemaining - b.daysRemaining);

    const selectedDateKey = format(selectedDate, 'yyyy-MM-dd');
    const upcoming = parsedFilteredEvents
      .filter(({ event }) => event.start_date > selectedDateKey)
      .sort((a, b) => a.event.start_date.localeCompare(b.event.start_date))
      .slice(0, 6);

    return { directEvents, activeDeadlines, upcoming };
  }, [parsedFilteredEvents, selectedDate]);

  // Agenda / Timeline grouped by month
  const [agendaShowAllMonths, setAgendaShowAllMonths] = useState(false);
  const agendaMonthGroups = useMemo(() => {
    const activeMonthKey = format(currentMonth, 'yyyy-MM');
    const relevant = parsedFilteredEvents
      .filter(({ event }) => {
        if (agendaShowAllMonths || searchQuery.trim() || filterProceso !== 'Todos') return true;
        return event.end_date.slice(0, 7) >= activeMonthKey;
      })
      .sort((a, b) => a.event.start_date.localeCompare(b.event.start_date));

    const groups = new Map<string, { monthDate: Date; label: string; items: typeof parsedFilteredEvents }>();
    for (const item of relevant) {
      const mKey = item.event.start_date.slice(0, 7);
      if (!groups.has(mKey)) {
        const mDate = parseISO(`${mKey}-01`);
        groups.set(mKey, {
          monthDate: mDate,
          label: format(mDate, 'MMMM yyyy', { locale: es }),
          items: [],
        });
      }
      groups.get(mKey)!.items.push(item);
    }
    return Array.from(groups.entries());
  }, [parsedFilteredEvents, currentMonth, agendaShowAllMonths, searchQuery, filterProceso]);

  const availableYears = useMemo(() => {
    const thisYear = new Date().getFullYear();
    const yearSet = new Set<number>([thisYear - 2, thisYear - 1, thisYear, thisYear + 1, thisYear + 2, thisYear + 3]);
    yearSet.add(currentMonth.getFullYear());
    events.forEach((ev) => {
      const y = parseInt((ev.start_date || '').slice(0, 4), 10);
      if (!isNaN(y) && y >= 2020 && y <= 2035) yearSet.add(y);
    });
    return Array.from(yearSet).sort((a, b) => a - b);
  }, [events, currentMonth]);

  const hoveredParsedEvent = useMemo(
    () => (hoveredEventId ? parsedFilteredEvents.find((item) => item.event.id === hoveredEventId) || null : null),
    [hoveredEventId, parsedFilteredEvents]
  );

  // Navigation helpers
  const navigatePrev = useCallback(() => {
    if (viewMode === 'week') {
      const next = subWeeks(selectedDate, 1);
      setSelectedDate(next);
      setCurrentMonth(startOfMonth(next));
    } else {
      const next = subMonths(currentMonth, 1);
      setCurrentMonth(next);
      if (!isSameMonth(selectedDate, next)) setSelectedDate(startOfMonth(next));
    }
  }, [viewMode, selectedDate, currentMonth]);

  const navigateNext = useCallback(() => {
    if (viewMode === 'week') {
      const next = addWeeks(selectedDate, 1);
      setSelectedDate(next);
      setCurrentMonth(startOfMonth(next));
    } else {
      const next = addMonths(currentMonth, 1);
      setCurrentMonth(next);
      if (!isSameMonth(selectedDate, next)) setSelectedDate(startOfMonth(next));
    }
  }, [viewMode, selectedDate, currentMonth]);

  const goToToday = useCallback(() => {
    const today = new Date();
    setCurrentMonth(startOfMonth(today));
    setSelectedDate(today);
  }, []);

  const handleSelectMonthIndex = (monthIdx: number) => {
    const next = new Date(currentMonth.getFullYear(), monthIdx, 1);
    setCurrentMonth(next);
    setSelectedDate(next);
  };

  const handleSelectYear = (year: number) => {
    const next = new Date(year, currentMonth.getMonth(), 1);
    setCurrentMonth(next);
    setSelectedDate(next);
  };

  // Keyboard shortcuts: Escape closes fullscreen
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullScreen && !isModalOpen && !isExportModalOpen) {
        setIsFullScreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullScreen, isModalOpen, isExportModalOpen]);

  // Modal Open Helpers
  const openCreateModalForDate = useCallback((day: Date) => {
    const dateStr = format(day, 'yyyy-MM-dd');
    setSelectedEvent(null);
    setShowDeleteConfirm(false);
    setFormData({
      title: '',
      description: '',
      start_date: dateStr,
      end_date: dateStr,
      type: 'Evento',
      color: '#0ea5e9',
      proceso: filterProceso !== 'Todos' ? filterProceso : '',
      audiencia: 'Público General',
      lugar: '',
      hora: '',
      estado_evento: 'Programado',
      personal_asignado: [],
      colegios_itinerario: []
    });
    setStaffSearchTerm('');
    setStaffSearchResults([]);
    setShowStaffDropdown(false);
    lastSelectedColegioRef.current = '';
    setColegioSearchTerm('');
    setColegioSearchResults([]);
    setShowColegioDropdown(false);
    setIsSearchingColegio(false);
    setIsModalOpen(true);
  }, [filterProceso]);

  const openEditModal = useCallback((event: CalendarEvent) => {
    setSelectedEvent(event);
    setShowDeleteConfirm(false);
    setFormData({
      title: event.title,
      description: event.description || '',
      start_date: event.start_date,
      end_date: event.end_date,
      type: event.type,
      color: event.color,
      proceso: event.proceso || '',
      audiencia: event.audiencia || 'Público General',
      lugar: event.lugar || '',
      hora: event.hora || '',
      estado_evento: event.estado_evento || 'Programado',
      personal_asignado: Array.isArray(event.personal_asignado) ? event.personal_asignado : [],
      colegios_itinerario: Array.isArray(event.colegios_itinerario) ? event.colegios_itinerario : []
    });
    setStaffSearchTerm('');
    setStaffSearchResults([]);
    setShowStaffDropdown(false);
    lastSelectedColegioRef.current = event.type === 'Visita a Colegios' ? (event.lugar || '') : '';
    setColegioSearchTerm(event.type === 'Visita a Colegios' ? (event.lugar || '') : '');
    setColegioSearchResults([]);
    setShowColegioDropdown(false);
    setIsSearchingColegio(false);
    setIsModalOpen(true);
  }, []);

  const getEventVisuals = useCallback((event: CalendarEvent) => {
    const processPalette = getProcessColor(event.proceso);
    const typePalette = EVENT_TYPES.find((t) => t.label === event.type);

    if (event.type === 'Feriado' && typePalette) {
      return {
        bg: isDarkMode ? typePalette.darkBg : typePalette.bg,
        text: isDarkMode ? typePalette.darkText : typePalette.text,
        border: isDarkMode ? typePalette.darkBorder : typePalette.border,
        dot: typePalette.dot,
      };
    }

    if (processPalette) {
      return {
        bg: isDarkMode ? processPalette.darkBg : processPalette.bg,
        text: isDarkMode ? processPalette.darkText : processPalette.text,
        border: isDarkMode ? processPalette.darkBorder : processPalette.border,
        dot: processPalette.dot,
      };
    }

    return {
      bg: isDarkMode ? (typePalette?.darkBg || 'bg-slate-800') : (typePalette?.bg || 'bg-slate-200/80'),
      text: isDarkMode ? (typePalette?.darkText || 'text-slate-200') : (typePalette?.text || 'text-slate-800'),
      border: isDarkMode ? (typePalette?.darkBorder || 'border-slate-500') : (typePalette?.border || 'border-slate-500'),
      dot: typePalette?.dot || 'bg-slate-500',
    };
  }, [isDarkMode]);

  const hasActiveFilters = filterProceso !== 'Todos' || filterTipo !== 'Todos' || filterAudiencia !== 'Todas' || searchQuery.trim() !== '';

  const resetFilters = () => {
    setFilterProceso('Todos');
    setFilterTipo('Todos');
    setFilterAudiencia('Todas');
    setSearchQuery('');
  };

  const todayDate = new Date();
  const isViewingCurrentMonth = isSameMonth(currentMonth, todayDate);

  // Theme tokens (Modo Claro Reposado vs Modo Oscuro)
  const t = isDarkMode
    ? {
        canvas: 'bg-[#0B1120] text-slate-100',
        surface: 'bg-[#111827] border-slate-700/80',
        surfaceSubtle: 'bg-[#172033] border-slate-700/70',
        headerBar: 'bg-[#0F172A] border-slate-700/80',
        inputBg: 'bg-[#0B1120] border-slate-700 text-slate-100 placeholder:text-slate-500',
        textPrimary: 'text-slate-100',
        textSecondary: 'text-slate-400',
        cellActive: 'bg-[#151E32] border-slate-700/70 hover:bg-[#1A2540]',
        cellWeekend: 'bg-[#101828] border-slate-700/70 hover:bg-[#172238]',
        cellOutside: 'bg-[#090E1A] border-slate-800/80 text-slate-600 hover:bg-[#0E1526]',
        cellSelected: 'ring-2 ring-inset ring-rose-500 bg-rose-950/35',
        dayHeaderBg: 'bg-[#0F172A] border-slate-700/80',
        btnNeutral: 'bg-[#1A2438] border-slate-700 text-slate-200 hover:bg-[#23304A]',
        pillBg: 'bg-slate-800/90 text-slate-300 border-slate-700',
      }
    : {
        canvas: 'bg-[#E5E9F0] text-slate-800',
        surface: 'bg-[#F4F6FA] border-slate-300',
        surfaceSubtle: 'bg-[#EAEFF5] border-slate-300/90',
        headerBar: 'bg-[#1E293B] border-slate-800',
        inputBg: 'bg-[#FDFEFF] border-slate-300 text-slate-800 placeholder:text-slate-400',
        textPrimary: 'text-slate-900',
        textSecondary: 'text-slate-500',
        cellActive: 'bg-[#F9FAFC] border-slate-300/90 hover:bg-[#EEF3FA]',
        cellWeekend: 'bg-[#ECEFF5] border-slate-300/90 hover:bg-[#E2E8F2]',
        cellOutside: 'bg-[#DCE2EC]/80 border-slate-300/80 text-slate-400 hover:bg-[#D3DBE8]',
        cellSelected: 'ring-2 ring-inset ring-[#7B1523] bg-[#7B1523]/[0.07]',
        dayHeaderBg: 'bg-[#E2E8F0] border-slate-300',
        btnNeutral: 'bg-[#F8FAFC] border-slate-300 text-slate-700 hover:bg-slate-200/80',
        pillBg: 'bg-slate-200/80 text-slate-700 border-slate-300',
      };

  const getStatusBadgeStyle = (estado?: string) => {
    switch (estado) {
      case 'Realizado':
        return isDarkMode ? 'bg-emerald-950 text-emerald-300 border-emerald-700' : 'bg-emerald-100 text-emerald-800 border-emerald-300';
      case 'En Curso':
        return isDarkMode ? 'bg-amber-950 text-amber-300 border-amber-700' : 'bg-amber-100 text-amber-900 border-amber-300';
      case 'Cancelado':
        return isDarkMode ? 'bg-rose-950 text-rose-300 border-rose-700' : 'bg-rose-100 text-rose-800 border-rose-300';
      default:
        return isDarkMode ? 'bg-sky-950 text-sky-300 border-sky-700' : 'bg-sky-100 text-sky-800 border-sky-300';
    }
  };

  return (
    <div
      className={
        isFullScreen
          ? `fixed inset-0 z-[100] flex flex-col h-screen overflow-hidden p-3 sm:p-4 gap-3 transition-colors duration-200 ${t.canvas}`
          : `p-3 sm:p-5 h-full flex flex-col gap-3.5 animate-in fade-in duration-300 transition-colors ${t.canvas}`
      }
    >
      {/* BARRA SUPERIOR PRINCIPAL (Header Institucional + Navegación de Mes + Acciones) */}
      <div className={`rounded-2xl border shadow-sm shrink-0 overflow-hidden ${t.surface}`}>
        {/* Fila 1: Identidad, Selector de Mes/Año Prominente y Botones de Control */}
        <div className={`px-4 py-3 flex flex-wrap items-center justify-between gap-3 border-b ${t.headerBar} text-white`}>
          {/* Izquierda: Identidad + Switcher de Vistas */}
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-2.5">
              <div className="size-10 rounded-xl bg-[#7B1523] border border-rose-400/30 text-white flex items-center justify-center shadow-md shrink-0">
                <span className="material-symbols-outlined text-xl">calendar_month</span>
              </div>
              <div className="leading-tight">
                <h2 className="text-base sm:text-lg font-black uppercase tracking-tight text-white">
                  Agenda Institucional
                </h2>
                <p className="text-[10px] font-bold text-slate-300 uppercase tracking-widest">
                  Dirección de Admisión • UNSAAC
                </p>
              </div>
            </div>

            {/* Selector de Vista: Mes / Semana / Cronograma */}
            <div className="flex items-center bg-slate-900/70 p-1 rounded-xl border border-slate-700/80 ml-0 sm:ml-2">
              {(
                [
                  { id: 'month', label: 'Mes', icon: 'calendar_view_month' },
                  { id: 'week', label: 'Semana', icon: 'view_week' },
                  { id: 'agenda', label: 'Cronograma', icon: 'view_agenda' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setViewMode(tab.id)}
                  className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-[11px] font-black uppercase tracking-wider flex items-center gap-1.5 transition-all ${
                    viewMode === tab.id
                      ? 'bg-[#7B1523] text-white shadow-sm'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <span className="material-symbols-outlined text-[15px]">{tab.icon}</span>
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Centro: Navegación Inequívoca de Mes / Año + Botón HOY */}
          <div className="flex items-center gap-1.5 sm:gap-2 bg-slate-900/75 px-2 py-1.5 rounded-xl border border-slate-700/90">
            <button
              type="button"
              onClick={navigatePrev}
              className="size-8 rounded-lg hover:bg-slate-700/80 text-slate-200 flex items-center justify-center transition-colors"
              title={viewMode === 'week' ? 'Semana anterior' : 'Mes anterior'}
            >
              <span className="material-symbols-outlined text-[20px]">chevron_left</span>
            </button>

            <div className="flex items-center gap-1.5 px-1">
              <select
                value={currentMonth.getMonth()}
                onChange={(e) => handleSelectMonthIndex(Number(e.target.value))}
                aria-label="Seleccionar mes"
                className="bg-slate-800 hover:bg-slate-700 text-white text-xs sm:text-sm font-black uppercase tracking-wider px-2.5 py-1 rounded-lg border border-slate-600/80 outline-none cursor-pointer transition-colors"
              >
                {MONTH_NAMES_ES.map((mName, idx) => (
                  <option key={mName} value={idx} className="bg-slate-900 text-white">
                    {mName.toUpperCase()}
                  </option>
                ))}
              </select>

              <select
                value={currentMonth.getFullYear()}
                onChange={(e) => handleSelectYear(Number(e.target.value))}
                aria-label="Seleccionar año"
                className="bg-slate-800 hover:bg-slate-700 text-amber-300 text-xs sm:text-sm font-black px-2 py-1 rounded-lg border border-slate-600/80 outline-none cursor-pointer transition-colors"
              >
                {availableYears.map((yr) => (
                  <option key={yr} value={yr} className="bg-slate-900 text-white">
                    {yr}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={navigateNext}
              className="size-8 rounded-lg hover:bg-slate-700/80 text-slate-200 flex items-center justify-center transition-colors"
              title={viewMode === 'week' ? 'Semana siguiente' : 'Mes siguiente'}
            >
              <span className="material-symbols-outlined text-[20px]">chevron_right</span>
            </button>

            <div className="h-5 w-px bg-slate-700 mx-0.5" />

            <button
              type="button"
              onClick={goToToday}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-black uppercase tracking-wider transition-all flex items-center gap-1 ${
                isViewingCurrentMonth && isSameDay(selectedDate, todayDate)
                  ? 'bg-emerald-600/30 text-emerald-300 border border-emerald-500/40'
                  : 'bg-slate-700 hover:bg-slate-600 text-white'
              }`}
              title="Ir a la fecha de hoy"
            >
              <span className="material-symbols-outlined text-[14px]">today</span>
              <span>Hoy</span>
            </button>
          </div>

          {/* Derecha: Tema Oscuro/Claro, Panel Lateral, Pantalla Completa, PDF, Nuevo */}
          <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
            <button
              type="button"
              onClick={toggleDarkMode}
              className="h-9 px-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600/80 text-slate-100 text-[11px] font-black uppercase tracking-wider flex items-center gap-1.5 transition-colors"
              title={isDarkMode ? 'Cambiar a Modo Claro Reposado' : 'Activar Modo Oscuro (Descanso Visual)'}
            >
              <span className="material-symbols-outlined text-[17px] text-amber-300">
                {isDarkMode ? 'light_mode' : 'dark_mode'}
              </span>
              <span className="hidden 2xl:inline">{isDarkMode ? 'Claro' : 'Oscuro'}</span>
            </button>

            {viewMode === 'month' && (
              <button
                type="button"
                onClick={() => setShowSidePanel((prev) => !prev)}
                className={`h-9 px-2.5 rounded-xl border text-[11px] font-black uppercase tracking-wider flex items-center gap-1.5 transition-colors ${
                  showSidePanel
                    ? 'bg-slate-700 border-slate-500 text-white'
                    : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                }`}
                title={showSidePanel ? 'Ocultar panel lateral de agenda' : 'Mostrar panel lateral de agenda'}
              >
                <span className="material-symbols-outlined text-[17px]">right_panel_open</span>
                <span className="hidden 2xl:inline">Panel</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setIsFullScreen((prev) => !prev)}
              className="h-9 px-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600/80 text-slate-200 flex items-center justify-center transition-colors"
              title={isFullScreen ? 'Salir de Pantalla Completa (Esc)' : 'Pantalla Completa'}
            >
              <span className="material-symbols-outlined text-[18px]">
                {isFullScreen ? 'close_fullscreen' : 'fullscreen'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setExportStartMonth(format(currentMonth, 'yyyy-MM'));
                setExportEndMonth(format(addMonths(currentMonth, 1), 'yyyy-MM'));
                setIsExportModalOpen(true);
              }}
              className="h-9 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600/80 text-slate-100 text-[11px] font-black uppercase tracking-wider flex items-center gap-1.5 transition-colors"
              title="Exportar calendario mensual en PDF"
            >
              <span className="material-symbols-outlined text-[17px] text-rose-400">picture_as_pdf</span>
              <span className="hidden md:inline">PDF</span>
            </button>

            <button
              type="button"
              onClick={() => openCreateModalForDate(selectedDate)}
              className="h-9 px-3.5 rounded-xl bg-[#7B1523] hover:bg-[#961B2C] text-white text-[11px] font-black uppercase tracking-wider shadow-md flex items-center gap-1.5 active:scale-95 transition-all"
            >
              <span className="material-symbols-outlined text-[17px]">add</span>
              <span>Nuevo Evento</span>
            </button>
          </div>
        </div>

        {/* Fila 2: Filtros compactos + Métricas del mes + Control de Hilos Multi-día */}
        <div className={`px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 ${t.surfaceSubtle}`}>
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
            {/* Buscador */}
            <div className={`flex items-center gap-1.5 px-2.5 h-8 rounded-lg border ${t.inputBg} min-w-[170px] sm:w-52`}>
              <span className={`material-symbols-outlined text-[16px] ${t.textSecondary}`}>search</span>
              <input
                type="text"
                placeholder="Buscar evento o lugar..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full text-xs font-bold bg-transparent outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="text-slate-400 hover:text-rose-500"
                >
                  <span className="material-symbols-outlined text-[14px]">close</span>
                </button>
              )}
            </div>

            {/* Filtro Proceso */}
            <div className={`flex items-center gap-1 px-2 h-8 rounded-lg border ${t.inputBg}`}>
              <span className={`material-symbols-outlined text-[15px] ${t.textSecondary}`}>filter_alt</span>
              <select
                value={filterProceso}
                onChange={(e) => setFilterProceso(e.target.value)}
                className="text-[11px] font-extrabold uppercase bg-transparent outline-none cursor-pointer max-w-[160px] truncate"
              >
                {procesosUnicos.map((p) => (
                  <option key={p} value={p} className={isDarkMode ? 'bg-slate-900 text-slate-100' : 'bg-white text-slate-800'}>
                    {p === 'Todos' ? 'Todos los Procesos' : p}
                  </option>
                ))}
              </select>
            </div>

            {/* Filtro Tipo */}
            <div className={`flex items-center gap-1 px-2 h-8 rounded-lg border ${t.inputBg}`}>
              <span className={`material-symbols-outlined text-[15px] ${t.textSecondary}`}>category</span>
              <select
                value={filterTipo}
                onChange={(e) => setFilterTipo(e.target.value)}
                className="text-[11px] font-extrabold uppercase bg-transparent outline-none cursor-pointer"
              >
                <option value="Todos" className={isDarkMode ? 'bg-slate-900 text-slate-100' : 'bg-white text-slate-800'}>
                  Todos los Tipos
                </option>
                {EVENT_TYPES.map((et) => (
                  <option key={et.label} value={et.label} className={isDarkMode ? 'bg-slate-900 text-slate-100' : 'bg-white text-slate-800'}>
                    {et.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Filtro Audiencia */}
            <div className={`flex items-center gap-1 px-2 h-8 rounded-lg border ${t.inputBg}`}>
              <span className={`material-symbols-outlined text-[15px] ${t.textSecondary}`}>group</span>
              <select
                value={filterAudiencia}
                onChange={(e) => setFilterAudiencia(e.target.value)}
                className="text-[11px] font-extrabold uppercase bg-transparent outline-none cursor-pointer"
              >
                <option value="Todas" className={isDarkMode ? 'bg-slate-900 text-slate-100' : 'bg-white text-slate-800'}>
                  Todas las Audiencias
                </option>
                <option value="Público General" className={isDarkMode ? 'bg-slate-900 text-slate-100' : 'bg-white text-slate-800'}>
                  Público General
                </option>
                <option value="Personal Interno" className={isDarkMode ? 'bg-slate-900 text-slate-100' : 'bg-white text-slate-800'}>
                  Personal Interno
                </option>
              </select>
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className={`h-8 px-2.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-[10px] font-black uppercase tracking-wider flex items-center gap-1 transition-colors ${isDarkMode ? 'text-rose-300' : 'text-rose-700'}`}
              >
                <span className="material-symbols-outlined text-[14px]">filter_alt_off</span>
                Limpiar
              </button>
            )}
          </div>

          {/* Métricas del Mes + Control de Micro-hilos Multi-día */}
          <div className="flex items-center gap-2 flex-wrap">
            {viewMode === 'month' && (
              <button
                type="button"
                onClick={() => setShowMultiDayThreads((prev) => !prev)}
                className={`h-7 px-2.5 rounded-lg border text-[10px] font-black uppercase tracking-wider flex items-center gap-1.5 transition-colors ${
                  showMultiDayThreads
                    ? isDarkMode
                      ? 'bg-teal-950/80 border-teal-600/60 text-teal-300'
                      : 'bg-teal-100 border-teal-400 text-teal-900'
                    : t.btnNeutral
                }`}
                title="Mostrar u ocultar líneas delgadas de 3px en los días intermedios de plazos largos"
              >
                <span className="material-symbols-outlined text-[14px]">linear_scale</span>
                <span>Hilos multi-día: {showMultiDayThreads ? 'Visibles' : 'Solo hover'}</span>
              </button>
            )}

            <div className="flex items-center gap-1.5">
              <span className={`px-2 py-1 rounded-lg border text-[10px] font-black uppercase tracking-wider ${
                isDarkMode ? 'bg-indigo-950/80 border-indigo-700/70 text-indigo-200' : 'bg-indigo-100 border-indigo-300 text-indigo-900'
              }`}>
                {monthMetrics.actividades} Act.
              </span>
              {monthMetrics.plazos > 0 && (
                <span className={`px-2 py-1 rounded-lg border text-[10px] font-black uppercase tracking-wider ${
                  isDarkMode ? 'bg-emerald-950/80 border-emerald-700/70 text-emerald-200' : 'bg-emerald-100 border-emerald-300 text-emerald-900'
                }`}>
                  {monthMetrics.plazos} Plazos
                </span>
              )}
              {monthMetrics.feriados > 0 && (
                <span className={`px-2 py-1 rounded-lg border text-[10px] font-black uppercase tracking-wider ${
                  isDarkMode ? 'bg-purple-950/80 border-purple-700/70 text-purple-200' : 'bg-purple-100 border-purple-300 text-purple-900'
                }`}>
                  {monthMetrics.feriados} Fer.
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ÁREA PRINCIPAL DE CONTENIDO */}
      <div className="flex-1 min-h-0 flex gap-3.5 overflow-hidden">
        {/* ==================== VISTA 1: MES ENFOCADO (LUNES A DOMINGO) ==================== */}
        {viewMode === 'month' && (
          <>
            <div className={`flex-1 min-w-0 min-h-0 rounded-2xl border shadow-sm overflow-hidden flex flex-col ${t.surface}`}>
              {/* Sub-barra de mes + indicador interactivo al pasar el mouse sobre un plazo */}
              <div className={`px-4 py-2 border-b flex items-center justify-between gap-2 shrink-0 ${t.dayHeaderBg}`}>
                <div className="flex items-center gap-2 min-w-0">
                  <span className="size-2.5 rounded-full bg-[#7B1523] shrink-0" />
                  <h3 className={`text-sm sm:text-base font-black uppercase tracking-wider truncate ${t.textPrimary}`}>
                    {format(currentMonth, 'MMMM yyyy', { locale: es })}
                  </h3>
                  {!isViewingCurrentMonth && (
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${t.pillBg}`}>
                      Mes consultado
                    </span>
                  )}
                </div>

                {/* Indicador live del evento multi-día enfocado con hover */}
                {hoveredParsedEvent ? (
                  <div className={`hidden sm:flex items-center gap-2 px-2.5 py-1 rounded-lg border text-[11px] font-bold animate-in fade-in duration-150 max-w-[60%] ${
                    isDarkMode ? 'bg-slate-800 border-slate-600 text-slate-100' : 'bg-white border-slate-300 text-slate-800 shadow-xs'
                  }`}>
                    <span className={`size-2.5 rounded-full shrink-0 ${getEventVisuals(hoveredParsedEvent.event).dot}`} />
                    <span className="truncate uppercase font-black">{hoveredParsedEvent.event.title}</span>
                    <span className={`text-[10px] shrink-0 font-mono ${t.textSecondary}`}>
                      {hoveredParsedEvent.isMultiDay
                        ? `${format(hoveredParsedEvent.start, 'dd MMM', { locale: es })} → ${format(hoveredParsedEvent.end, 'dd MMM', { locale: es })} (${hoveredParsedEvent.totalDays}d)`
                        : format(hoveredParsedEvent.start, 'dd MMM yyyy', { locale: es })}
                    </span>
                  </div>
                ) : (
                  <span className={`hidden md:inline text-[10px] font-bold uppercase tracking-wider ${t.textSecondary}`}>
                    Clic en un día para ver detalle • Doble clic o “+” para crear
                  </span>
                )}
              </div>

              {/* Encabezados de días: Lunes a Domingo */}
              <div className={`grid grid-cols-7 border-b shrink-0 ${t.dayHeaderBg}`}>
                {WEEKDAY_HEADERS_MON.map((wd) => (
                  <div
                    key={wd.short}
                    className={`py-2 text-center border-r last:border-r-0 ${isDarkMode ? 'border-slate-700/70' : 'border-slate-300/80'} ${
                      wd.isWeekend
                        ? isDarkMode
                          ? 'bg-slate-900/70 text-rose-300'
                          : 'bg-slate-300/60 text-[#7B1523]'
                        : t.textSecondary
                    }`}
                  >
                    <span className="text-[11px] font-black uppercase tracking-[0.16em] hidden sm:inline">
                      {wd.full}
                    </span>
                    <span className="text-[11px] font-black uppercase tracking-wider sm:hidden">
                      {wd.short}
                    </span>
                  </div>
                ))}
              </div>

              {/* Grilla de 35 o 42 celdas (ajustada al alto disponible sin scroll infinito confuso) */}
              <div
                className="flex-1 min-h-0 overflow-y-auto grid grid-cols-7"
                style={{ gridAutoRows: 'minmax(112px, 1fr)' }}
              >
                {monthGridDays.map((day) => {
                  const dayKey = format(day, 'yyyy-MM-dd');
                  const dayEntries = visibleEventsByDate.get(dayKey) || [];
                  const isCurrentMonthDay = isSameMonth(day, currentMonth);
                  const isToday = isSameDay(day, todayDate);
                  const isSelected = isSameDay(day, selectedDate);
                  const dayOfWeek = day.getDay();
                  const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;

                  const hasHoliday = dayEntries.some(({ event }) => event.type === 'Feriado');

                  // Separar micro-hilos intermedios de etiquetas puntuales/inicio/fin
                  const middleThreadEntries = dayEntries.filter(
                    ({ isMultiDay, start, end }) =>
                      isMultiDay && !isSameDay(start, day) && !isSameDay(end, day)
                  );
                  const cardEntries = dayEntries.filter(
                    ({ isMultiDay, start, end }) =>
                      !isMultiDay || isSameDay(start, day) || isSameDay(end, day)
                  );

                  const isCellPartOfHovered =
                    Boolean(hoveredEventId) && dayEntries.some(({ event }) => event.id === hoveredEventId);

                  let cellClass = t.cellActive;
                  if (!isCurrentMonthDay) {
                    cellClass = t.cellOutside;
                  } else if (hasHoliday) {
                    cellClass = isDarkMode
                      ? 'bg-purple-950/35 border-slate-700/70 hover:bg-purple-950/50'
                      : 'bg-purple-100/55 border-slate-300/90 hover:bg-purple-100/80';
                  } else if (isWeekend) {
                    cellClass = t.cellWeekend;
                  }

                  const visibleCards = cardEntries.slice(0, 3);
                  const overflowCount = Math.max(0, cardEntries.length - visibleCards.length);

                  return (
                    <div
                      key={dayKey}
                      onClick={() => {
                        setSelectedDate(day);
                        if (!isCurrentMonthDay) setCurrentMonth(startOfMonth(day));
                      }}
                      onDoubleClick={() => openCreateModalForDate(day)}
                      className={`p-1.5 border-r border-b relative group flex flex-col cursor-pointer transition-all select-none ${cellClass} ${
                        isSelected ? t.cellSelected : ''
                      } ${
                        isCellPartOfHovered
                          ? isDarkMode
                            ? 'ring-1 ring-inset ring-amber-400/70'
                            : 'ring-1 ring-inset ring-indigo-500/70'
                          : ''
                      }`}
                    >
                      {/* Cabecera de celda: número + badge HOY + botón + */}
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <div className="flex items-center gap-1 min-w-0">
                          <span
                            className={`inline-flex items-center justify-center min-w-[24px] h-6 px-1.5 rounded-lg text-xs font-black transition-colors ${
                              isToday
                                ? 'bg-[#7B1523] text-white shadow-sm'
                                : !isCurrentMonthDay
                                  ? isDarkMode
                                    ? 'text-slate-600 text-[10px]'
                                    : 'text-slate-400 text-[10px]'
                                  : isSelected
                                    ? isDarkMode
                                      ? 'bg-rose-500/30 text-rose-200'
                                      : 'bg-[#7B1523]/15 text-[#7B1523]'
                                    : isWeekend
                                      ? isDarkMode
                                        ? 'text-rose-300/90'
                                        : 'text-slate-600'
                                      : t.textPrimary
                            }`}
                          >
                            {!isCurrentMonthDay || day.getDate() === 1
                              ? format(day, 'd MMM', { locale: es }).toUpperCase()
                              : format(day, 'd')}
                          </span>

                          {isToday && (
                            <span className={`text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded hidden xl:inline ${isDarkMode ? 'bg-rose-500/25 text-rose-200' : 'bg-[#7B1523]/15 text-[#7B1523]'}`}>
                              HOY
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedDate(day);
                            openCreateModalForDate(day);
                          }}
                          className={`size-6 rounded-lg flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity ${
                            isDarkMode
                              ? 'hover:bg-slate-700 text-slate-300'
                              : 'hover:bg-[#7B1523] hover:text-white text-slate-500'
                          }`}
                          title={`Agregar evento el ${format(day, "d 'de' MMMM", { locale: es })}`}
                        >
                          <span className="material-symbols-outlined text-[15px]">add</span>
                        </button>
                      </div>

                      {/* Franja de Micro-hilos (3px–5px) para días intermedios de eventos multi-día */}
                      {middleThreadEntries.length > 0 && (
                        <div className="flex flex-col gap-[3px] mb-1">
                          {middleThreadEntries.map(({ event, start, end, totalDays }) => {
                            const isHovered = hoveredEventId === event.id;
                            if (!showMultiDayThreads && !isHovered) return null;
                            const visuals = getEventVisuals(event);
                            const isDimmed = Boolean(hoveredEventId) && !isHovered;

                            return (
                              <button
                                key={`thread-${event.id}`}
                                type="button"
                                onMouseEnter={() => setHoveredEventId(event.id)}
                                onMouseLeave={() => setHoveredEventId(null)}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openEditModal(event);
                                }}
                                title={`${event.title} (${format(start, 'dd/MM')} al ${format(end, 'dd/MM')} • ${totalDays} días)`}
                                className={`w-full rounded-full transition-all duration-150 ${visuals.dot} ${
                                  isHovered
                                    ? 'h-[7px] opacity-100 ring-2 ring-offset-1 ring-slate-400/60'
                                    : isDimmed
                                      ? 'h-[3px] opacity-25'
                                      : isCurrentMonthDay
                                        ? 'h-[4px] opacity-80 hover:opacity-100'
                                        : 'h-[3px] opacity-40'
                                }`}
                              />
                            );
                          })}
                        </div>
                      )}

                      {/* Etiquetas de Eventos Puntuales / Inicio / Fin */}
                      <div className="space-y-1 flex-1 min-h-0">
                        {visibleCards.map(({ event, start, end, isMultiDay }) => {
                          const isStart = isSameDay(start, day);
                          const isEnd = isSameDay(end, day);
                          const isHovered = hoveredEventId === event.id;
                          const isDimmed = Boolean(hoveredEventId) && !isHovered;
                          const visuals = getEventVisuals(event);

                          return (
                            <button
                              key={event.id}
                              type="button"
                              onMouseEnter={() => setHoveredEventId(event.id)}
                              onMouseLeave={() => setHoveredEventId(null)}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedDate(day);
                                openEditModal(event);
                              }}
                              title={`${event.title}${event.hora ? ` • ${event.hora}` : ''}${event.lugar ? ` • ${event.lugar}` : ''}`}
                              className={`w-full text-left px-1.5 py-1 rounded-md border-l-[3px] transition-all flex items-start gap-1 ${visuals.bg} ${visuals.text} ${visuals.border} ${
                                isHovered
                                  ? 'ring-2 ring-offset-1 ring-slate-400/70 scale-[1.01] z-10'
                                  : isDimmed
                                    ? 'opacity-40'
                                    : isCurrentMonthDay
                                      ? 'opacity-100 hover:brightness-95'
                                      : 'opacity-65'
                              }`}
                            >
                              <span className="text-[10px] font-extrabold leading-tight line-clamp-2 w-full">
                                {isMultiDay && isStart && <span className="mr-0.5">▶</span>}
                                {isMultiDay && isEnd && !isStart && <span className="mr-0.5">■</span>}
                                {event.hora && (
                                  <span className="opacity-75 font-mono text-[9px] mr-1">{event.hora}</span>
                                )}
                                <span className="uppercase">{event.title}</span>
                                {event.personal_asignado && event.personal_asignado.length > 0 && (
                                  <span className="ml-1 inline-flex items-center text-[9px] font-black opacity-80">
                                    👥{event.personal_asignado.length}
                                  </span>
                                )}
                              </span>
                            </button>
                          );
                        })}

                        {overflowCount > 0 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedDate(day);
                              setShowSidePanel(true);
                            }}
                            className={`w-full text-center py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider transition-colors ${
                              isDarkMode
                                ? 'bg-slate-800 hover:bg-slate-700 text-amber-300'
                                : 'bg-slate-200/90 hover:bg-slate-300 text-slate-700'
                            }`}
                          >
                            +{overflowCount} más
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* PANEL LATERAL DERECHO: Agenda del Día Seleccionado + Plazos Vigentes + Próximos */}
            {showSidePanel && (
              <aside className={`hidden lg:flex w-[320px] xl:w-[350px] shrink-0 rounded-2xl border shadow-sm flex-col overflow-hidden ${t.surface}`}>
                {/* Cabecera del Día Seleccionado */}
                <div className={`px-4 py-3.5 border-b flex items-center justify-between gap-2 shrink-0 ${t.headerBar} text-white`}>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-black uppercase tracking-widest text-rose-300">
                        {format(selectedDate, 'EEEE', { locale: es })}
                      </span>
                      {isSameDay(selectedDate, todayDate) && (
                        <span className="px-1.5 py-0.5 rounded bg-[#7B1523] text-white text-[9px] font-black uppercase">
                          Hoy
                        </span>
                      )}
                    </div>
                    <h4 className="text-base font-black capitalize truncate text-white">
                      {format(selectedDate, "d 'de' MMMM yyyy", { locale: es })}
                    </h4>
                  </div>
                  <button
                    type="button"
                    onClick={() => openCreateModalForDate(selectedDate)}
                    className="size-9 rounded-xl bg-[#7B1523] hover:bg-[#961B2C] text-white flex items-center justify-center shadow-sm shrink-0 transition-colors"
                    title="Nuevo evento en esta fecha"
                  >
                    <span className="material-symbols-outlined text-[18px]">add</span>
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
                  {/* Bloque 1: Actividades Puntuales / Inicio / Fin del Día */}
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <span className={`text-[10px] font-black uppercase tracking-widest flex items-center gap-1.5 ${t.textSecondary}`}>
                        <span className={`material-symbols-outlined text-[15px] ${isDarkMode ? 'text-rose-400' : 'text-[#7B1523]'}`}>event_note</span>
                        Agenda del Día ({selectedDayData.directEvents.length})
                      </span>
                    </div>

                    {selectedDayData.directEvents.length === 0 ? (
                      <div className={`p-3.5 rounded-xl border border-dashed text-center ${
                        isDarkMode ? 'border-slate-700 bg-slate-900/40 text-slate-500' : 'border-slate-300 bg-slate-100/70 text-slate-500'
                      }`}>
                        <p className="text-xs font-bold">Sin eventos puntuales en esta fecha</p>
                        <button
                          type="button"
                          onClick={() => openCreateModalForDate(selectedDate)}
                          className={`mt-1.5 text-[11px] font-black hover:underline uppercase ${isDarkMode ? 'text-rose-400' : 'text-[#7B1523]'}`}
                        >
                          + Programar actividad
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {selectedDayData.directEvents.map(({ event, start, end, isMultiDay }) => {
                          const visuals = getEventVisuals(event);
                          const isStart = isSameDay(start, selectedDate);
                          const isEnd = isSameDay(end, selectedDate);
                          const isField = ['Visita a Colegios', 'Gira Vocacional', 'Feria Vocacional', 'Capacitación'].includes(event.type);

                          return (
                            <div
                              key={event.id}
                              onClick={() => openEditModal(event)}
                              onMouseEnter={() => setHoveredEventId(event.id)}
                              onMouseLeave={() => setHoveredEventId(null)}
                              className={`p-3 rounded-xl border-l-4 border cursor-pointer transition-all hover:shadow-sm ${visuals.bg} ${visuals.border} ${
                                isDarkMode ? 'border-r-slate-700/70 border-t-slate-700/70 border-b-slate-700/70' : 'border-r-slate-300/70 border-t-slate-300/70 border-b-slate-300/70'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <span className={`text-xs font-black uppercase leading-snug ${visuals.text}`}>
                                  {isMultiDay && isStart ? '▶ INICIO: ' : isMultiDay && isEnd ? '■ FIN: ' : ''}
                                  {event.title}
                                </span>
                                <span className={`text-[9px] font-black px-1.5 py-0.5 rounded border shrink-0 uppercase ${getStatusBadgeStyle(event.estado_evento)}`}>
                                  {event.estado_evento || 'Programado'}
                                </span>
                              </div>

                              <div className={`mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] font-bold ${isDarkMode ? 'text-slate-300' : 'text-slate-600'}`}>
                                <span className="inline-flex items-center gap-0.5">
                                  <span className="material-symbols-outlined text-[13px]">label</span>
                                  {event.type}
                                </span>
                                {event.hora && (
                                  <span className="inline-flex items-center gap-0.5">
                                    <span className="material-symbols-outlined text-[13px]">schedule</span>
                                    {event.hora}
                                  </span>
                                )}
                                {event.proceso && (
                                  <span className="inline-flex items-center gap-0.5 truncate max-w-[160px]">
                                    <span className="material-symbols-outlined text-[13px]">school</span>
                                    {event.proceso}
                                  </span>
                                )}
                              </div>

                              {event.lugar && (
                                <p className={`mt-1 text-[10px] font-bold truncate ${isDarkMode ? 'text-slate-300' : 'text-slate-700'}`}>
                                  📍 {event.lugar}
                                </p>
                              )}

                              {(isField || (event.personal_asignado && event.personal_asignado.length > 0)) && (
                                <div className={`mt-2 pt-1.5 border-t flex items-center justify-between gap-2 ${isDarkMode ? 'border-white/10' : 'border-black/10'}`}>
                                  <span className={`text-[10px] font-black ${visuals.text}`}>
                                    👥 {event.personal_asignado?.length || 0} comisionados
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      exportComisionPDF(event);
                                    }}
                                    className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase flex items-center gap-1 transition-colors ${
                                      isDarkMode
                                        ? 'bg-slate-900/70 hover:bg-slate-900 text-teal-300'
                                        : 'bg-white/80 hover:bg-white text-slate-800 border border-slate-300'
                                    }`}
                                  >
                                    <span className="material-symbols-outlined text-[13px]">picture_as_pdf</span>
                                    {event.type === 'Gira Vocacional' ? 'Hoja Ruta' : 'Ficha PDF'}
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Bloque 2: Plazos Vigentes en esta Fecha (Multi-día con barra de progreso) */}
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <span className={`text-[10px] font-black uppercase tracking-widest flex items-center gap-1.5 ${t.textSecondary}`}>
                        <span className={`material-symbols-outlined text-[15px] ${isDarkMode ? 'text-emerald-400' : 'text-emerald-600'}`}>timelapse</span>
                        Plazos Vigentes ({selectedDayData.activeDeadlines.length})
                      </span>
                    </div>

                    {selectedDayData.activeDeadlines.length === 0 ? (
                      <p className={`text-[11px] font-bold px-3 py-2 rounded-xl border ${
                        isDarkMode ? 'border-slate-800 bg-slate-900/40 text-slate-500' : 'border-slate-300/70 bg-slate-200/40 text-slate-500'
                      }`}>
                        No hay inscripciones ni giras de varios días activas en esta fecha.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {selectedDayData.activeDeadlines.map(({ event, start, end, currentDayNum, totalDays, daysRemaining, progress }) => {
                          const visuals = getEventVisuals(event);
                          return (
                            <div
                              key={`dl-${event.id}`}
                              onClick={() => openEditModal(event)}
                              onMouseEnter={() => setHoveredEventId(event.id)}
                              onMouseLeave={() => setHoveredEventId(null)}
                              className={`p-2.5 rounded-xl border cursor-pointer transition-all ${
                                isDarkMode
                                  ? 'bg-[#172033] border-slate-700 hover:border-slate-500'
                                  : 'bg-[#FDFEFF] border-slate-300 hover:border-slate-400 shadow-xs'
                              }`}
                            >
                              <div className="flex items-center gap-2">
                                <span className={`size-2.5 rounded-full shrink-0 ${visuals.dot}`} />
                                <p className={`text-[11px] font-black uppercase truncate flex-1 ${t.textPrimary}`}>
                                  {event.title}
                                </p>
                              </div>

                              <div className={`mt-1 flex items-center justify-between text-[10px] font-bold ${t.textSecondary}`}>
                                <span>
                                  {format(start, 'dd MMM', { locale: es })} → {format(end, 'dd MMM', { locale: es })}
                                </span>
                                <span className={daysRemaining <= 2 ? 'text-rose-500 font-black' : ''}>
                                  {daysRemaining === 0 ? 'Vence hoy' : `Faltan ${daysRemaining}d`}
                                </span>
                              </div>

                              <div className={`mt-1.5 h-1.5 w-full rounded-full overflow-hidden ${isDarkMode ? 'bg-slate-800' : 'bg-slate-200'}`}>
                                <div
                                  className={`h-full rounded-full transition-all ${visuals.dot}`}
                                  style={{ width: `${progress}%` }}
                                />
                              </div>
                              <div className={`mt-1 text-[9px] font-bold uppercase tracking-wider ${t.textSecondary}`}>
                                Día {currentDayNum} de {totalDays}{event.proceso ? ` • ${event.proceso}` : ''}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Bloque 3: Próximos Eventos */}
                  <div>
                    <span className={`text-[10px] font-black uppercase tracking-widest flex items-center gap-1.5 mb-2 ${t.textSecondary}`}>
                      <span className="material-symbols-outlined text-[15px] text-amber-500">upcoming</span>
                      Próximos Eventos
                    </span>

                    {selectedDayData.upcoming.length === 0 ? (
                      <p className={`text-[11px] font-bold px-3 py-2 rounded-xl border ${
                        isDarkMode ? 'border-slate-800 bg-slate-900/40 text-slate-500' : 'border-slate-300/70 bg-slate-200/40 text-slate-500'
                      }`}>
                        Sin eventos posteriores registrados.
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        {selectedDayData.upcoming.map(({ event, start }) => {
                          const visuals = getEventVisuals(event);
                          return (
                            <button
                              key={`up-${event.id}`}
                              type="button"
                              onClick={() => {
                                setCurrentMonth(startOfMonth(start));
                                setSelectedDate(start);
                              }}
                              className={`w-full text-left p-2 rounded-xl border flex items-center gap-2.5 transition-colors ${
                                isDarkMode
                                  ? 'bg-[#172033]/70 border-slate-800 hover:bg-[#1E2A42]'
                                  : 'bg-[#FDFEFF] border-slate-300/80 hover:bg-slate-200/60'
                              }`}
                            >
                              <div className={`w-10 py-1 rounded-lg text-center shrink-0 border ${
                                isDarkMode ? 'bg-slate-900 border-slate-700' : 'bg-slate-200/80 border-slate-300'
                              }`}>
                                <div className={`text-[9px] font-black uppercase leading-none ${isDarkMode ? 'text-rose-400' : 'text-[#7B1523]'}`}>
                                  {format(start, 'MMM', { locale: es })}
                                </div>
                                <div className={`text-sm font-black leading-tight ${t.textPrimary}`}>
                                  {format(start, 'd')}
                                </div>
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className={`text-[11px] font-black uppercase truncate ${t.textPrimary}`}>
                                  {event.title}
                                </p>
                                <div className="flex items-center gap-1.5 mt-0.5">
                                  <span className={`size-2 rounded-full shrink-0 ${visuals.dot}`} />
                                  <span className={`text-[10px] font-bold truncate ${t.textSecondary}`}>
                                    {event.type}{event.proceso ? ` • ${event.proceso}` : ''}
                                  </span>
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </aside>
            )}
          </>
        )}

        {/* ==================== VISTA 2: SEMANA DETALLADA (LUNES A DOMINGO) ==================== */}
        {viewMode === 'week' && (
          <div className={`flex-1 min-w-0 min-h-0 rounded-2xl border shadow-sm overflow-hidden flex flex-col ${t.surface}`}>
            {/* Cabecera de Semana */}
            <div className={`px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 shrink-0 ${t.dayHeaderBg}`}>
              <div className="flex items-center gap-2">
                <span className="size-2.5 rounded-full bg-[#7B1523]" />
                <h3 className={`text-sm sm:text-base font-black uppercase tracking-wider ${t.textPrimary}`}>
                  Semana del {format(weekDays[0], "d 'de' MMM", { locale: es })} al {format(weekDays[6], "d 'de' MMM yyyy", { locale: es })}
                </h3>
              </div>
              <span className={`text-[11px] font-bold ${t.textSecondary}`}>
                {weekMultiDayEvents.length} plazos continuos en esta semana
              </span>
            </div>

            {/* Banda superior compacta de Plazos Continuos de la Semana */}
            {weekMultiDayEvents.length > 0 && (
              <div className={`px-4 py-2 border-b flex flex-wrap items-center gap-1.5 shrink-0 ${t.surfaceSubtle}`}>
                <span className={`text-[10px] font-black uppercase tracking-wider mr-1 ${t.textSecondary}`}>
                  Plazos continuos:
                </span>
                {weekMultiDayEvents.map(({ event, start, end }) => {
                  const visuals = getEventVisuals(event);
                  return (
                    <button
                      key={`wk-md-${event.id}`}
                      type="button"
                      onClick={() => openEditModal(event)}
                      className={`px-2.5 py-1 rounded-lg border-l-4 text-[10px] font-black uppercase flex items-center gap-1.5 transition-all hover:brightness-95 ${visuals.bg} ${visuals.text} ${visuals.border}`}
                    >
                      <span>{event.title}</span>
                      <span className="opacity-75 font-mono">
                        ({format(start, 'dd/MM')}→{format(end, 'dd/MM')})
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* 7 Columnas de Días */}
            <div className="flex-1 min-h-0 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 overflow-y-auto">
              {weekDays.map((day) => {
                const dayKey = format(day, 'yyyy-MM-dd');
                const dayEntries = (visibleEventsByDate.get(dayKey) || []).filter(
                  ({ isMultiDay, start, end }) => !isMultiDay || isSameDay(start, day) || isSameDay(end, day)
                );
                const isToday = isSameDay(day, todayDate);
                const isSelected = isSameDay(day, selectedDate);
                const isWeekend = day.getDay() === 0 || day.getDay() === 6;

                return (
                  <div
                    key={dayKey}
                    onClick={() => setSelectedDate(day)}
                    className={`border-r border-b flex flex-col min-h-[260px] ${
                      isWeekend ? t.cellWeekend : t.cellActive
                    } ${isSelected ? t.cellSelected : ''}`}
                  >
                    <div className={`px-3 py-2 border-b flex items-center justify-between ${
                      isToday
                        ? 'bg-[#7B1523] text-white border-[#7B1523]'
                        : isDarkMode
                          ? 'bg-slate-900/70 border-slate-700/80'
                          : 'bg-slate-200/80 border-slate-300'
                    }`}>
                      <div>
                        <div className={`text-[10px] font-black uppercase tracking-widest ${isToday ? 'text-rose-200' : t.textSecondary}`}>
                          {format(day, 'EEEE', { locale: es })}
                        </div>
                        <div className={`text-sm font-black ${isToday ? 'text-white' : t.textPrimary}`}>
                          {format(day, 'd MMM', { locale: es }).toUpperCase()}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedDate(day);
                          openCreateModalForDate(day);
                        }}
                        className={`size-7 rounded-lg flex items-center justify-center transition-colors ${
                          isToday
                            ? 'bg-white/20 hover:bg-white/30 text-white'
                            : isDarkMode
                              ? 'hover:bg-slate-700 text-slate-300'
                              : 'hover:bg-slate-300 text-slate-600'
                        }`}
                        title="Agregar evento"
                      >
                        <span className="material-symbols-outlined text-[16px]">add</span>
                      </button>
                    </div>

                    <div className="p-2 space-y-2 flex-1 overflow-y-auto">
                      {dayEntries.length === 0 ? (
                        <p className={`text-[11px] font-bold text-center py-6 opacity-50 ${t.textSecondary}`}>
                          Libre
                        </p>
                      ) : (
                        dayEntries.map(({ event, start, end, isMultiDay }) => {
                          const visuals = getEventVisuals(event);
                          return (
                            <button
                              key={event.id}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openEditModal(event);
                              }}
                              className={`w-full text-left p-2.5 rounded-xl border-l-4 transition-all hover:brightness-95 ${visuals.bg} ${visuals.text} ${visuals.border}`}
                            >
                              <div className="text-[11px] font-black uppercase leading-snug">
                                {isMultiDay && isSameDay(start, day) ? '▶ ' : isMultiDay && isSameDay(end, day) ? '■ ' : ''}
                                {event.title}
                              </div>
                              <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] font-bold opacity-85">
                                {event.hora && <span>🕒 {event.hora}</span>}
                                <span>{event.type}</span>
                              </div>
                              {event.lugar && (
                                <p className="mt-1 text-[10px] font-bold opacity-80 truncate">📍 {event.lugar}</p>
                              )}
                              {event.personal_asignado && event.personal_asignado.length > 0 && (
                                <span className={`mt-1 inline-block text-[9px] font-black px-1.5 py-0.5 rounded ${isDarkMode ? 'bg-white/10' : 'bg-black/10'}`}>
                                  👥 {event.personal_asignado.length} asignados
                                </span>
                              )}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ==================== VISTA 3: CRONOGRAMA / LISTA POR MES ==================== */}
        {viewMode === 'agenda' && (
          <div className={`flex-1 min-w-0 min-h-0 rounded-2xl border shadow-sm overflow-hidden flex flex-col ${t.surface}`}>
            <div className={`px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 shrink-0 ${t.dayHeaderBg}`}>
              <div className="flex items-center gap-2">
                <span className="size-2.5 rounded-full bg-[#7B1523]" />
                <h3 className={`text-sm font-black uppercase tracking-wider ${t.textPrimary}`}>
                  Cronograma de Actividades ({agendaMonthGroups.reduce((acc, [, g]) => acc + g.items.length, 0)} eventos)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setAgendaShowAllMonths((prev) => !prev)}
                className={`px-3 py-1 rounded-lg border text-[11px] font-black uppercase tracking-wider transition-colors ${t.btnNeutral}`}
              >
                {agendaShowAllMonths ? 'Mostrando todos los meses' : `Desde ${format(currentMonth, 'MMM yyyy', { locale: es })} (Ver historial completo)`}
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-5">
              {agendaMonthGroups.length === 0 ? (
                <div className={`p-10 rounded-2xl border border-dashed text-center ${
                  isDarkMode ? 'border-slate-700 text-slate-400' : 'border-slate-300 text-slate-500'
                }`}>
                  <span className="material-symbols-outlined text-4xl opacity-50 mb-2">event_busy</span>
                  <p className="text-sm font-black uppercase">No se encontraron eventos para estos filtros</p>
                </div>
              ) : (
                agendaMonthGroups.map(([mKey, group]) => {
                  const feriadosCount = group.items.filter((i) => i.event.type === 'Feriado').length;
                  return (
                    <div key={mKey} className="space-y-2.5">
                      {/* Separador Pegajoso Inequívoco de Mes */}
                      <div className={`sticky top-0 z-10 px-4 py-2 rounded-xl border flex items-center justify-between shadow-xs ${
                        isDarkMode
                          ? 'bg-[#0F172A] border-slate-700 text-white'
                          : 'bg-[#1E293B] border-slate-800 text-white'
                      }`}>
                        <div className="flex items-center gap-2.5">
                          <span className="px-2 py-0.5 rounded bg-[#7B1523] text-white text-[10px] font-black uppercase">
                            {format(group.monthDate, 'yyyy')}
                          </span>
                          <h4 className="text-sm font-black uppercase tracking-widest">
                            {format(group.monthDate, 'MMMM', { locale: es })}
                          </h4>
                        </div>
                        <div className="flex items-center gap-2 text-[10px] font-black uppercase">
                          <span className="px-2 py-0.5 rounded bg-white/10 text-slate-200">
                            {group.items.length - feriadosCount} actividades
                          </span>
                          {feriadosCount > 0 && (
                            <span className="px-2 py-0.5 rounded bg-purple-500/30 text-purple-200">
                              {feriadosCount} feriados
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="space-y-2 pl-1">
                        {group.items.map(({ event, start, end, isMultiDay, totalDays }) => {
                          const visuals = getEventVisuals(event);
                          const isField = ['Visita a Colegios', 'Gira Vocacional', 'Feria Vocacional', 'Capacitación'].includes(event.type);

                          return (
                            <div
                              key={event.id}
                              onClick={() => openEditModal(event)}
                              className={`p-3.5 rounded-xl border border-l-4 cursor-pointer transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${visuals.border} ${
                                isDarkMode
                                  ? 'bg-[#151E32] border-r-slate-700/80 border-t-slate-700/80 border-b-slate-700/80 hover:bg-[#1B2740]'
                                  : 'bg-[#FDFEFF] border-r-slate-300 border-t-slate-300 border-b-slate-300 hover:bg-[#F1F5FA] shadow-xs'
                              }`}
                            >
                              <div className="flex items-start gap-3 min-w-0 flex-1">
                                {/* Fecha */}
                                <div className={`w-16 sm:w-20 py-1.5 px-2 rounded-xl border text-center shrink-0 ${
                                  isDarkMode ? 'bg-slate-900 border-slate-700' : 'bg-slate-200/75 border-slate-300'
                                }`}>
                                  <div className={`text-[10px] font-black uppercase ${isDarkMode ? 'text-rose-400' : 'text-[#7B1523]'}`}>
                                    {format(start, 'EEE', { locale: es })}
                                  </div>
                                  <div className={`text-lg font-black leading-tight ${t.textPrimary}`}>
                                    {format(start, 'dd')}
                                  </div>
                                  {isMultiDay && (
                                    <div className={`text-[9px] font-bold ${t.textSecondary}`}>
                                      al {format(end, 'dd MMM', { locale: es })}
                                    </div>
                                  )}
                                </div>

                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <h5 className={`text-sm font-black uppercase ${t.textPrimary}`}>
                                      {event.title}
                                    </h5>
                                    <span className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase ${visuals.bg} ${visuals.text}`}>
                                      {event.type}
                                    </span>
                                    {isMultiDay && (
                                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${t.pillBg}`}>
                                        {totalDays} días
                                      </span>
                                    )}
                                  </div>

                                  <div className={`mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-bold ${t.textSecondary}`}>
                                    {event.proceso && <span>🎓 {event.proceso}</span>}
                                    {event.hora && <span>🕒 {event.hora}</span>}
                                    {event.lugar && <span className="truncate max-w-md">📍 {event.lugar}</span>}
                                    {event.audiencia && <span>👤 {event.audiencia}</span>}
                                  </div>

                                  {event.description && (
                                    <p className={`mt-1 text-xs line-clamp-1 ${t.textSecondary}`}>
                                      {event.description}
                                    </p>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                                <span className={`px-2.5 py-1 rounded-lg border text-[10px] font-black uppercase ${getStatusBadgeStyle(event.estado_evento)}`}>
                                  {event.estado_evento || 'Programado'}
                                </span>
                                {(isField || (event.personal_asignado && event.personal_asignado.length > 0)) && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      exportComisionPDF(event);
                                    }}
                                    className={`px-2.5 py-1 rounded-lg border text-[10px] font-black uppercase flex items-center gap-1 transition-colors ${t.btnNeutral}`}
                                    title="Descargar documento PDF de la comisión"
                                  >
                                    <span className="material-symbols-outlined text-[14px]">picture_as_pdf</span>
                                    PDF
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {/* Modal */}
      <AnimatePresence>
        {isModalOpen && (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className={`bg-white rounded-[40px] shadow-2xl w-full overflow-hidden flex flex-col max-h-[92vh] transition-all ${isFieldEvent ? 'max-w-2xl' : 'max-w-lg'}`}
            >
              <div className="p-6 border-b border-slate-100 flex justify-between items-center bg-slate-50 shrink-0">
                <div className="flex items-center gap-3">
                  <div className="size-12 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shadow-lg shadow-indigo-100">
                    <span className="material-symbols-outlined text-2xl">
                      {selectedEvent ? 'edit_calendar' : 'add_task'}
                    </span>
                  </div>
                  <div>
                    <h3 className="text-xl font-black text-slate-900 uppercase tracking-tighter">
                      {selectedEvent ? 'Editar Evento' : 'Nuevo Evento'}
                    </h3>
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">{isFieldEvent ? 'Detalles operativos de campo y delegación' : 'Complete los detalles del evento'}</p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {(isFieldEvent || formData.personal_asignado.length > 0) && (
                    <button
                      type="button"
                      onClick={() => exportComisionPDF()}
                      className={`px-4 py-2 border rounded-xl text-xs font-black uppercase tracking-wider transition-all flex items-center gap-1.5 shadow-sm ${
                        isGira
                          ? 'bg-teal-50 border-teal-200 hover:bg-teal-100 text-teal-800'
                          : 'bg-violet-50 border-violet-200 hover:bg-violet-100 text-violet-800'
                      }`}
                      title={isGira ? "Imprimir Hoja de Ruta y Comisión de Difusión Vocacional (PDF)" : "Imprimir Ficha de Comisión (PDF)"}
                    >
                      <span className="material-symbols-outlined text-[18px]">
                        {isGira ? 'alt_route' : 'assignment'}
                      </span>
                      <span className="hidden sm:inline">
                        {isGira ? 'Hoja de Ruta PDF' : 'Ficha Comisión'}
                      </span>
                    </button>
                  )}
                  <button onClick={() => setIsModalOpen(false)} className="p-3 text-slate-400 hover:bg-white rounded-full transition-all shadow-sm">
                    <span className="material-symbols-outlined">close</span>
                  </button>
                </div>
              </div>

              <div className="p-6 md:p-8 space-y-6 overflow-y-auto max-h-[calc(92vh-170px)]">
                <div>
                  <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1">Título del Evento *</label>
                  <input
                    type="text"
                    value={formData.title}
                    onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                    className="w-full h-14 px-6 rounded-2xl border-2 border-slate-100 bg-slate-50 focus:border-indigo-600 focus:bg-white outline-none font-bold transition-all mt-2 text-sm"
                    placeholder="Ej. Visita Vocacional y Difusión 2026..."
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1">Fecha Inicio</label>
                    <input
                      type="date"
                      value={formData.start_date}
                      onChange={(e) => {
                          const newStart = e.target.value;
                          if (!selectedEvent || formData.start_date === formData.end_date) {
                              setFormData({ ...formData, start_date: newStart, end_date: newStart });
                          } else {
                              setFormData({ ...formData, start_date: newStart });
                          }
                      }}
                      className="w-full h-14 px-6 rounded-2xl border-2 border-slate-100 bg-slate-50 focus:border-indigo-600 focus:bg-white outline-none font-bold transition-all mt-2"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1">Fecha Fin</label>
                    <input
                      type="date"
                      value={formData.end_date}
                      min={formData.start_date}
                      onChange={(e) => setFormData({ ...formData, end_date: e.target.value })}
                      className="w-full h-14 px-6 rounded-2xl border-2 border-slate-100 bg-slate-50 focus:border-indigo-600 focus:bg-white outline-none font-bold transition-all mt-2"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1">Tipo de Evento</label>
                  <div className="grid grid-cols-3 gap-2 mt-2">
                    {EVENT_TYPES.map(type => (
                      <button
                        key={type.label}
                        type="button"
                        onClick={() => setFormData({ ...formData, type: type.label as any })}
                        className={`py-2.5 px-2 rounded-xl border-2 transition-all text-[10px] font-black uppercase tracking-tighter ${
                          formData.type === type.label 
                            ? `border-indigo-600 ${type.bg} text-indigo-700 shadow-sm` 
                            : 'border-slate-100 text-slate-400 hover:bg-slate-50'
                        }`}
                      >
                        {type.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 1. SECCIÓN DE SALIDA DE CAMPO (Visita a Colegios, Gira Vocacional, Feria o Capacitación) */}
                {isFieldEvent && (
                  <div className={`p-5 rounded-3xl border-2 flex flex-col gap-4 animate-in fade-in ${
                    isGira 
                      ? 'bg-teal-50/60 border-teal-200' 
                      : 'bg-violet-50/60 border-violet-100'
                  }`}>
                    <div className="flex items-center justify-between border-b pb-2 border-slate-200/60">
                      <div className="flex items-center gap-2">
                        <span className={`material-symbols-outlined text-lg ${isGira ? 'text-teal-600' : 'text-violet-600'}`}>
                          {isGira ? 'alt_route' : isVisita ? 'school' : isFeria ? 'campaign' : 'model_training'}
                        </span>
                        <h4 className={`text-xs font-black uppercase tracking-widest ${isGira ? 'text-teal-900' : 'text-violet-900'}`}>
                          {isGira 
                            ? 'Detalles de la Gira Vocacional (Ruta Multi-Colegio)' 
                            : isVisita 
                              ? 'Detalles de la Visita al Colegio' 
                              : 'Detalles Operativos de la Salida'}
                        </h4>
                      </div>
                      {isGira && (
                        <span className="text-[9px] font-black uppercase px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 border border-teal-200">
                          Multi-Colegio
                        </span>
                      )}
                    </div>

                    {/* A. CASO GIRA VOCACIONAL: Circuito Provincial + Buscador con '+ Agregar al Itinerario' + Lista Acumulada */}
                    {isGira && (
                      <div className="space-y-4">
                        {/* Campo Zona / Circuito Provincial */}
                        <div>
                          <label className="text-[10px] font-black text-slate-600 uppercase tracking-widest">
                            Zona / Circuito Provincial *
                          </label>
                          <input
                            type="text"
                            value={formData.lugar || ''}
                            onChange={(e) => {
                              const val = e.target.value;
                              setFormData(prev => ({
                                ...prev,
                                lugar: val,
                                title: (!prev.title || prev.title.startsWith('Gira Vocacional'))
                                  ? `Gira Vocacional: ${val || 'Cusco'}`
                                  : prev.title
                              }));
                            }}
                            placeholder="Ej: Provincias Altas: Canas, Canchis y Quispicanchi"
                            className="w-full h-12 px-4 rounded-xl border border-teal-200 bg-white focus:border-teal-600 outline-none font-bold text-xs mt-1 shadow-sm"
                          />
                        </div>

                        {/* Buscador de Colegios con Selector de Ámbito Geográfico */}
                        <div className="flex flex-col gap-2 relative" ref={colegioDropdownRef}>
                          <div className="flex flex-wrap justify-between items-center gap-2">
                            <label className="text-[10px] font-black text-slate-600 uppercase tracking-widest flex items-center gap-1">
                              <span className="material-symbols-outlined text-[15px] text-teal-600">public</span>
                              Ámbito Geográfico de Búsqueda
                            </label>
                            <div className="flex gap-1 bg-teal-100/70 p-0.5 rounded-lg">
                              {REGIONES_GIRA.map(reg => (
                                <button
                                  key={reg}
                                  type="button"
                                  onClick={() => {
                                    setSelectedRegionColegio(reg);
                                    lastSelectedColegioRef.current = '';
                                  }}
                                  className={`px-2 py-0.5 rounded-md text-[9px] font-black uppercase transition-all ${
                                    selectedRegionColegio === reg 
                                      ? 'bg-teal-700 text-white shadow-sm' 
                                      : 'text-teal-900 hover:text-teal-950 hover:bg-white/40'
                                  }`}
                                >
                                  {reg}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="flex gap-2">
                            <div className="relative flex-1">
                              <span className="material-symbols-outlined absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 text-lg">
                                search
                              </span>
                              <input
                                type="text"
                                value={colegioSearchTerm}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  if (val !== lastSelectedColegioRef.current) {
                                    lastSelectedColegioRef.current = '';
                                  }
                                  setColegioSearchTerm(val);
                                }}
                                onFocus={() => {
                                  if (colegioSearchResults.length > 0) setShowColegioDropdown(true);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    if (colegioSearchResults.length > 0) {
                                      handleSelectColegio(colegioSearchResults[0]);
                                    } else if (colegioSearchTerm.trim()) {
                                      handleAddCustomColegioItinerario();
                                    }
                                  }
                                }}
                                placeholder={
                                  selectedRegionColegio === 'Todas' 
                                    ? "Buscar colegio, distrito o provincia en todo el Perú..." 
                                    : `Buscar en ${selectedRegionColegio} (ej: colegio, distrito o provincia)...`
                                }
                                className="w-full h-12 pl-11 pr-4 rounded-xl border border-teal-200 bg-white focus:border-teal-600 outline-none font-bold text-xs shadow-sm"
                              />
                            </div>
                            <button
                              type="button"
                              onClick={handleAddCustomColegioItinerario}
                              disabled={!colegioSearchTerm.trim()}
                              className="px-4 h-12 bg-teal-600 hover:bg-teal-700 disabled:opacity-40 text-white rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-1.5 transition-all shadow-sm shrink-0"
                              title="Agregar al Itinerario"
                            >
                              <span className="material-symbols-outlined text-[18px]">add_location_alt</span>
                              <span className="hidden sm:inline">+ Agregar al Itinerario</span>
                              <span className="sm:hidden">+ Agregar</span>
                            </button>
                          </div>

                          {isSearchingColegio && (
                            <span className="text-[9px] font-bold text-teal-600 animate-pulse">
                              Buscando en {selectedRegionColegio === 'Todas' ? 'todas las regiones' : selectedRegionColegio}...
                            </span>
                          )}

                          {/* Dropdown de resultados de colegios con Región */}
                          {showColegioDropdown && colegioSearchResults.length > 0 && (
                            <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-teal-100 rounded-2xl shadow-2xl overflow-hidden z-50 max-h-60 overflow-y-auto">
                              {colegioSearchResults.map(col => (
                                <div
                                  key={col.id || col.codigo_modular}
                                  onClick={() => handleAddColegioToItinerario(col)}
                                  className="p-3 hover:bg-teal-50 cursor-pointer border-b border-slate-100 last:border-0 transition-colors flex items-center justify-between gap-2"
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="font-bold text-slate-900 text-xs truncate">{col.nombre_ie}</div>
                                    <div className="text-[10px] text-slate-500 flex items-center gap-2 mt-0.5">
                                      <span className="bg-slate-100 px-1.5 py-0.5 rounded font-mono text-[9px]">{col.nivel_modalidad || 'Secundaria'}</span>
                                      <span>📍 {col.distrito} - {col.provincia}</span>
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-2 shrink-0">
                                    <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-teal-100 text-teal-800 border border-teal-200">
                                      {formatDepartamento(col.departamento) || selectedRegionColegio}
                                    </span>
                                    <button
                                      type="button"
                                      className="px-2.5 py-1 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-[10px] font-black uppercase tracking-wider flex items-center gap-1 transition-colors"
                                    >
                                      <span className="material-symbols-outlined text-[14px]">add</span>
                                      <span>Agregar</span>
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Lista Acumulada del Itinerario de Colegios */}
                        <div>
                          <div className="flex justify-between items-center mb-1.5">
                            <label className="text-[10px] font-black text-slate-600 uppercase tracking-widest flex items-center gap-1">
                              <span className="material-symbols-outlined text-[16px] text-teal-600">route</span>
                              Itinerario de Colegios de la Gira ({formData.colegios_itinerario?.length || 0})
                            </label>
                            {formData.colegios_itinerario && formData.colegios_itinerario.length > 0 && (
                              <span className="text-[9px] font-bold text-slate-400">
                                Organice el día o turno de cada visita
                              </span>
                            )}
                          </div>

                          {formData.colegios_itinerario && formData.colegios_itinerario.length > 0 ? (
                            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                              {formData.colegios_itinerario.map((col, idx) => (
                                <div
                                  key={col.id || idx}
                                  className="p-3 bg-white border border-teal-100 rounded-2xl flex items-center justify-between gap-2.5 shadow-sm hover:border-teal-300 transition-all"
                                >
                                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                    <span className="size-6 rounded-lg bg-teal-50 text-teal-800 text-[10px] font-black flex items-center justify-center shrink-0">
                                      {idx + 1}
                                    </span>
                                    <div className="min-w-0 flex-1">
                                      <p className="text-xs font-black text-slate-800 truncate">
                                        {col.nombre_ie}
                                      </p>
                                      <p className="text-[10px] text-slate-500 font-bold truncate">
                                        📍 {col.distrito} • {col.provincia} {col.departamento && col.departamento.toUpperCase() !== 'CUSCO' ? `(${col.departamento})` : ''}
                                      </p>
                                    </div>
                                  </div>

                                  <div className="flex items-center gap-1.5 shrink-0">
                                    <input
                                      type="text"
                                      value={col.dia_estimado || ''}
                                      onChange={(e) => handleUpdateColegioDia(idx, e.target.value)}
                                      placeholder="Ej: Día 1 / Mañana"
                                      className="w-28 h-8 px-2 rounded-lg border border-slate-200 text-[11px] font-bold bg-slate-50 text-slate-700 outline-none focus:border-teal-600 text-center"
                                      title="Día o turno estimado para este colegio"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleRemoveColegioItinerario(idx)}
                                      className="size-8 rounded-lg bg-slate-50 border border-slate-200 hover:bg-rose-50 hover:border-rose-200 text-slate-400 hover:text-rose-600 flex items-center justify-center transition-colors"
                                      title="Quitar del itinerario"
                                    >
                                      <span className="material-symbols-outlined text-[16px]">close</span>
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div className="p-4 bg-white/70 border border-dashed border-teal-200 rounded-2xl text-center text-teal-700 text-xs font-bold">
                              Aún no ha agregado colegios al itinerario de esta gira. Busque por nombre o distrito arriba y presione <span className="font-extrabold underline">+ Agregar al Itinerario</span>.
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* B. CASO VISITA A COLEGIOS REGULAR (1 Colegio principal) */}
                    {isVisita && (
                      <div className="flex flex-col gap-2 relative" ref={colegioDropdownRef}>
                        <div className="flex flex-wrap justify-between items-center gap-2">
                          <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest">
                            Colegio / Destino
                          </label>
                          <div className="flex gap-1 bg-slate-100 p-0.5 rounded-lg">
                            {REGIONES_GIRA.map(reg => (
                              <button
                                key={reg}
                                type="button"
                                onClick={() => {
                                  setSelectedRegionColegio(reg);
                                  lastSelectedColegioRef.current = '';
                                }}
                                className={`px-2 py-0.5 rounded-md text-[9px] font-black uppercase transition-all ${
                                  selectedRegionColegio === reg 
                                    ? 'bg-violet-600 text-white shadow-sm' 
                                    : 'text-slate-600 hover:text-slate-900'
                                }`}
                              >
                                {reg}
                              </button>
                            ))}
                          </div>
                        </div>
                        <input
                          type="text"
                          value={colegioSearchTerm || formData.lugar || ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val !== lastSelectedColegioRef.current) {
                              lastSelectedColegioRef.current = '';
                            }
                            setColegioSearchTerm(val);
                            setFormData({ ...formData, lugar: val });
                          }}
                          onFocus={() => {
                            if (colegioSearchResults.length > 0) setShowColegioDropdown(true);
                          }}
                          placeholder={
                            selectedRegionColegio === 'Todas' 
                              ? "Buscar colegio, distrito o provincia en todo el Perú..." 
                              : `Buscar en ${selectedRegionColegio} (ej: colegio o distrito)...`
                          }
                          className="w-full h-12 px-4 rounded-xl border border-violet-200 bg-white focus:border-violet-600 outline-none font-bold text-xs shadow-sm"
                        />
                        {/* Dropdown de resultados de colegios mostrando la Región */}
                        {showColegioDropdown && colegioSearchResults.length > 0 && (
                          <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-slate-200 rounded-2xl shadow-xl overflow-hidden z-50 max-h-56 overflow-y-auto">
                            {colegioSearchResults.map(col => (
                              <div
                                key={col.id || col.codigo_modular}
                                onClick={() => handleSelectColegio(col)}
                                className="p-3 hover:bg-violet-50 cursor-pointer border-b border-slate-100 last:border-0 transition-colors flex justify-between items-center"
                              >
                                <div>
                                  <div className="font-bold text-slate-900 text-xs">{col.nombre_ie}</div>
                                  <div className="text-[10px] text-slate-500 flex items-center gap-2 mt-0.5">
                                    <span className="bg-slate-100 px-1 rounded font-mono text-[9px]">{col.nivel_modalidad || 'Secundaria'}</span>
                                    <span>📍 {col.distrito}, {col.provincia}</span>
                                  </div>
                                </div>
                                <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-violet-100 text-violet-700">
                                  {formatDepartamento(col.departamento) || selectedRegionColegio}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* C. CASO FERIA O CAPACITACIÓN: Input de lugar normal */}
                    {!isVisita && !isGira && (
                      <div>
                        <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest">Lugar o Sede</label>
                        <input
                          type="text"
                          value={formData.lugar || ''}
                          onChange={(e) => setFormData({ ...formData, lugar: e.target.value })}
                          placeholder="Ej: Paraninfo Universitario / Plaza Mayor"
                          className="w-full h-12 px-4 rounded-xl border border-violet-200 bg-white focus:border-violet-600 outline-none font-bold text-xs mt-1 shadow-sm"
                        />
                      </div>
                    )}

                    {/* Horario y Estado */}
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest">
                          {isGira ? 'Hora de Salida / Partida' : 'Hora de Salida / Turno'}
                        </label>
                        <input
                          type="text"
                          value={formData.hora || ''}
                          onChange={(e) => setFormData({ ...formData, hora: e.target.value })}
                          placeholder={isGira ? 'Ej: 07:00 AM' : 'Ej: 08:30 AM o Turno Mañana'}
                          className={`w-full h-12 px-4 rounded-xl border bg-white outline-none font-bold text-xs mt-1 shadow-sm ${
                            isGira ? 'border-teal-200 focus:border-teal-600' : 'border-violet-200 focus:border-violet-600'
                          }`}
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest">
                          {isGira ? 'Estado de la Gira' : 'Estado'}
                        </label>
                        <select
                          value={formData.estado_evento || 'Programado'}
                          onChange={(e) => setFormData({ ...formData, estado_evento: e.target.value as any })}
                          className={`w-full h-12 px-3 rounded-xl border bg-white outline-none font-bold text-xs mt-1 cursor-pointer shadow-sm ${
                            isGira ? 'border-teal-200 focus:border-teal-600' : 'border-violet-200 focus:border-violet-600'
                          }`}
                        >
                          <option value="Programado">🔵 Programado</option>
                          <option value="En Curso">🟡 En Curso</option>
                          <option value="Realizado">🟢 Realizado</option>
                          <option value="Cancelado">🔴 Cancelado</option>
                        </select>
                      </div>
                    </div>
                  </div>
                )}

                {/* 2. DELEGACIÓN / PERSONAL ASIGNADO (Solo si es Visita, Feria o Capacitación) */}
                {isFieldEvent && (
                  <div className="bg-slate-50 p-4 sm:p-5 rounded-3xl border-2 border-slate-100 space-y-3">
                    <div className="flex items-center justify-between">
                      <label className="text-[10px] font-black text-slate-600 uppercase tracking-widest flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-[18px] text-indigo-600">group</span>
                        Delegación / Personal Asignado ({formData.personal_asignado.length})
                      </label>
                      <span className="text-[9px] font-extrabold text-slate-400 uppercase tracking-wider bg-white px-2 py-0.5 rounded-full border border-slate-200">
                        personal_directorio
                      </span>
                    </div>

                    {/* Selector y Búsqueda en personal_directorio con comodines */}
                    <div className="relative" ref={staffDropdownRef}>
                      <span className="material-symbols-outlined absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 text-lg">
                        person_search
                      </span>
                      <input
                        type="text"
                        value={staffSearchTerm}
                        onChange={(e) => {
                          setStaffSearchTerm(e.target.value);
                          setShowStaffDropdown(true);
                        }}
                        onFocus={() => {
                          if (staffSearchResults.length > 0) setShowStaffDropdown(true);
                        }}
                        placeholder="Buscar trabajador por Apellidos, Nombres o DNI..."
                        className="w-full h-12 pl-12 pr-4 rounded-2xl border-2 border-slate-200 bg-white focus:border-indigo-600 outline-none font-bold text-xs transition-all shadow-sm"
                      />

                      {/* Dropdown de Autocompletado */}
                      {showStaffDropdown && staffSearchResults.length > 0 && (
                        <div className="absolute top-14 left-0 w-full z-[120] bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden max-h-60 overflow-y-auto">
                          {staffSearchResults.map((p) => {
                            const isAlreadyAdded = formData.personal_asignado.some(
                              (m) => m.dni === p.dni
                            );
                            return (
                              <div
                                key={p.id || p.dni}
                                onClick={() => {
                                  if (!isAlreadyAdded) handleAddStaff(p);
                                }}
                                className={`p-3 border-b border-slate-100 last:border-0 flex items-center justify-between transition-colors ${
                                  isAlreadyAdded
                                    ? 'bg-slate-50 opacity-60 cursor-not-allowed'
                                    : 'hover:bg-indigo-50/70 cursor-pointer'
                                }`}
                              >
                                <div className="min-w-0 flex-1 pr-2">
                                  <div className="font-black text-slate-800 text-xs truncate">{p.nombre}</div>
                                  <div className="flex items-center gap-2 mt-0.5 text-[10px] text-slate-500 font-bold">
                                    <span>DNI: {p.dni}</span>
                                    {p.telefono && <span>• Tel: {p.telefono}</span>}
                                    {p.facultad_dependencia && <span className="truncate">• {p.facultad_dependencia}</span>}
                                  </div>
                                </div>
                                {isAlreadyAdded ? (
                                  <span className="text-[9px] font-black text-slate-400 bg-slate-100 px-2 py-0.5 rounded-full uppercase">
                                    Asignado
                                  </span>
                                ) : (
                                  <span className="material-symbols-outlined text-indigo-600 text-xl shrink-0">
                                    add_circle
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Listado de Miembros Asignados */}
                    {formData.personal_asignado.length > 0 ? (
                      <div className="space-y-2 max-h-64 overflow-y-auto pr-1 pt-1">
                        {formData.personal_asignado.map((member, idx) => {
                          const cleanPhone = (member.telefono || '').replace(/\D/g, '');
                          const waPhone = cleanPhone.length === 9 ? `51${cleanPhone}` : cleanPhone;
                          const reminderMsg = `Estimado(a) ${member.nombre}, se le recuerda su participación en la comisión institucional: "${formData.title}" para ${formData.lugar || 'la actividad'}, programada el ${formData.start_date}${formData.hora ? ` a las ${formData.hora}` : ''}. Rol: ${member.rol_comision || 'Participante'}. UNSAAC Dirección de Admisión.`;
                          const waUrl = cleanPhone ? `https://wa.me/${waPhone}?text=${encodeURIComponent(reminderMsg)}` : null;

                          return (
                            <div
                              key={member.dni || idx}
                              className="p-3 bg-white border border-slate-200 rounded-2xl flex items-center justify-between gap-3 shadow-sm hover:border-indigo-200 transition-all"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <span className="size-6 rounded-lg bg-indigo-50 text-indigo-700 text-[10px] font-black flex items-center justify-center shrink-0">
                                    {idx + 1}
                                  </span>
                                  <p className="text-xs font-black text-slate-800 truncate">
                                    {member.nombre}
                                  </p>
                                </div>
                                <div className="flex items-center gap-3 text-[10px] text-slate-500 font-bold ml-8 mt-0.5">
                                  <span>DNI: {member.dni}</span>
                                  {member.telefono && <span>📱 {member.telefono}</span>}
                                  {member.dependencia && <span className="hidden md:inline truncate">• {member.dependencia}</span>}
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                {/* Rol en la comisión */}
                                <select
                                  value={member.rol_comision || 'Participante'}
                                  onChange={(e) => handleUpdateStaffRole(member.dni, e.target.value as any)}
                                  className="h-8 px-2 rounded-xl border border-slate-200 text-[11px] font-extrabold bg-slate-50 text-slate-700 outline-none focus:border-indigo-600 cursor-pointer"
                                >
                                  <option value="Coordinador">Coordinador</option>
                                  <option value="Expositor">Expositor</option>
                                  <option value="Apoyo Técnico">Apoyo Técnico</option>
                                  <option value="Conductor">Conductor</option>
                                  <option value="Participante">Participante</option>
                                </select>

                                {/* WhatsApp Directo */}
                                {waUrl ? (
                                  <a
                                    href={waUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="size-8 rounded-xl bg-emerald-50 text-emerald-600 hover:bg-emerald-500 hover:text-white flex items-center justify-center transition-colors border border-emerald-200"
                                    title={`Enviar recordatorio de comisión por WhatsApp a ${member.nombre}`}
                                  >
                                    <span className="material-symbols-outlined text-[16px]">chat</span>
                                  </a>
                                ) : (
                                  <span
                                    className="size-8 rounded-xl bg-slate-100 text-slate-300 flex items-center justify-center cursor-not-allowed"
                                    title="Sin número telefónico registrado"
                                  >
                                    <span className="material-symbols-outlined text-[16px]">chat</span>
                                  </span>
                                )}

                                {/* Eliminar miembro */}
                                <button
                                  type="button"
                                  onClick={() => handleRemoveStaff(member.dni)}
                                  className="size-8 rounded-xl bg-slate-50 border border-slate-200 hover:bg-rose-50 hover:border-rose-200 text-slate-400 hover:text-rose-600 flex items-center justify-center transition-colors"
                                  title="Quitar miembro"
                                >
                                  <span className="material-symbols-outlined text-[16px]">close</span>
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="p-3 bg-white border border-dashed border-slate-200 rounded-2xl text-center text-slate-400 text-xs font-bold">
                        Sin personal asignado a esta actividad. Busque por nombre o DNI arriba para añadir integrantes.
                      </div>
                    )}
                  </div>
                )}

                {/* 3. CONTEXTO Y PROCESO (Limpio para eventos regulares) */}
                <div>
                  <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1">Contexto y Proceso</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-2 bg-slate-50 p-4 rounded-2xl border-2 border-slate-100">
                    <div>
                        <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Proceso de Admisión (Opcional)</label>
                        <input
                            type="text"
                            list="procesos-list"
                            placeholder="Ej: Ordinario 2026-I"
                            value={formData.proceso}
                            onChange={(e) => setFormData({ ...formData, proceso: e.target.value })}
                            className="w-full h-11 px-4 rounded-xl border border-slate-200 focus:border-indigo-600 outline-none font-bold text-xs bg-white"
                        />
                        <datalist id="procesos-list">
                            {procesosUnicos.filter(p => p !== 'Todos').map(p => (
                                <option key={p} value={p} />
                            ))}
                        </datalist>
                    </div>

                    <div>
                        <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Audiencia</label>
                        <select
                          value={formData.audiencia}
                          onChange={(e) => setFormData({ ...formData, audiencia: e.target.value as any })}
                          className="w-full h-11 px-3 rounded-xl border border-slate-200 focus:border-indigo-600 outline-none font-bold text-xs bg-white cursor-pointer"
                        >
                          <option value="Público General">Público General</option>
                          <option value="Personal Interno">Personal Interno</option>
                        </select>
                    </div>
                  </div>
                </div>

                <div>
                  <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1">Descripción / Objetivos</label>
                  <textarea
                    value={formData.description}
                    onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                    className="w-full h-24 p-5 rounded-2xl border-2 border-slate-100 bg-slate-50 focus:border-indigo-600 focus:bg-white outline-none font-bold transition-all mt-2 resize-none text-xs"
                    placeholder="Detalles adicionales, objetivos de la visita o materiales a llevar..."
                  />
                </div>
              </div>

              <div className="p-6 bg-slate-50 border-t border-slate-100 flex gap-3 shrink-0">
                {selectedEvent && !showDeleteConfirm && (
                    <button
                        type="button"
                        onClick={() => setShowDeleteConfirm(true)}
                        className="size-14 bg-white border-2 border-red-100 text-red-500 rounded-2xl hover:bg-red-50 transition-all flex items-center justify-center shrink-0"
                        title="Eliminar Evento"
                    >
                        <span className="material-symbols-outlined">delete</span>
                    </button>
                )}
                {selectedEvent && showDeleteConfirm && (
                    <div className="flex bg-red-50 border-2 border-red-200 rounded-2xl overflow-hidden shadow-inner shrink-0">
                        <button
                            type="button"
                            onClick={() => handleDelete(selectedEvent.id)}
                            className="px-4 text-xs font-black tracking-widest text-white bg-red-500 hover:bg-red-600 transition-colors uppercase h-full flex items-center"
                        >
                            Confirmar
                        </button>
                        <button
                            type="button"
                            onClick={() => setShowDeleteConfirm(false)}
                            className="px-4 text-xs font-black tracking-widest text-red-700 hover:bg-red-100 transition-colors uppercase h-full flex items-center"
                        >
                            <span className="material-symbols-outlined text-[18px]">close</span>
                        </button>
                    </div>
                )}

                {(isFieldEvent || formData.personal_asignado.length > 0) && (
                  <button
                    type="button"
                    onClick={() => exportComisionPDF()}
                    className={`h-14 px-5 bg-white border-2 rounded-2xl text-xs font-black uppercase tracking-widest transition-all flex items-center justify-center gap-2 shrink-0 ${
                      isGira 
                        ? 'border-teal-200 text-teal-700 hover:bg-teal-50' 
                        : 'border-violet-200 text-violet-700 hover:bg-violet-50'
                    }`}
                    title={isGira ? "Imprimir Hoja de Ruta y Comisión de Difusión Vocacional en PDF" : "Imprimir Ficha de Comisión en PDF"}
                  >
                    <span className="material-symbols-outlined text-[20px]">
                      {isGira ? 'alt_route' : 'assignment'}
                    </span>
                    <span className="hidden md:inline">
                      {isGira ? 'Hoja de Ruta PDF' : 'Ficha PDF'}
                    </span>
                  </button>
                )}

                <button
                  onClick={handleSave}
                  disabled={loading}
                  className="flex-1 h-14 bg-indigo-600 text-white rounded-2xl text-xs font-black uppercase tracking-widest shadow-xl shadow-indigo-200 active:scale-95 transition-all flex items-center justify-center gap-2"
                >
                  {loading ? (
                      <span className="material-symbols-outlined animate-spin">progress_activity</span>
                  ) : (
                      <>
                        <span className="material-symbols-outlined">check_circle</span>
                        {selectedEvent ? 'Guardar Cambios' : 'Crear Evento'}
                      </>
                  )}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Export Modal */}
      <AnimatePresence>
        {isExportModalOpen && (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="bg-white rounded-[40px] shadow-2xl w-full max-w-sm overflow-hidden flex flex-col"
            >
              <div className="p-8 border-b border-slate-100 flex justify-between items-center bg-slate-50">
                <div className="flex items-center gap-3">
                  <div className="size-12 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shadow-lg shadow-indigo-100">
                    <span className="material-symbols-outlined text-2xl">
                      picture_as_pdf
                    </span>
                  </div>
                  <div>
                    <h3 className="text-xl font-black text-slate-900 uppercase tracking-tighter">
                      Exportar
                    </h3>
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Rango de meses</p>
                  </div>
                </div>
                <button onClick={() => setIsExportModalOpen(false)} className="p-3 text-slate-400 hover:bg-white rounded-full transition-all shadow-sm">
                  <span className="material-symbols-outlined">close</span>
                </button>
              </div>

              <div className="p-8 space-y-6">
                <div>
                  <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1">Desde</label>
                  <input
                    type="month"
                    value={exportStartMonth}
                    onChange={(e) => setExportStartMonth(e.target.value)}
                    className="w-full h-14 px-6 rounded-2xl border-2 border-slate-100 bg-slate-50 focus:border-indigo-600 focus:bg-white outline-none font-bold transition-all mt-2"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1">Hasta</label>
                  <input
                    type="month"
                    value={exportEndMonth}
                    min={exportStartMonth}
                    onChange={(e) => setExportEndMonth(e.target.value)}
                    className="w-full h-14 px-6 rounded-2xl border-2 border-slate-100 bg-slate-50 focus:border-indigo-600 focus:bg-white outline-none font-bold transition-all mt-2"
                  />
                </div>
              </div>

              <div className="p-8 bg-slate-50 border-t border-slate-100">
                <button
                  onClick={exportToPDF}
                  className="w-full h-14 bg-indigo-600 text-white rounded-2xl text-xs font-black uppercase tracking-widest shadow-xl shadow-indigo-200 active:scale-95 transition-all flex items-center justify-center gap-2"
                >
                  <span className="material-symbols-outlined">download</span>
                  Generar PDF
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};
