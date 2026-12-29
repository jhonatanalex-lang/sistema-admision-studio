
export interface User {
  id: string;
  dni?: string;
  name: string;
  email: string;
  role: 'Administrador' | 'Director' | 'Operador';
  avatar?: string;
  permissions?: string[];
  archivado?: boolean | null;
  archivado_at?: string | null;
  archivado_motivo?: string | null;
  // Sesión temporal derivada de Personal Sorteado Confirmado (sin ensuciar tabla usuarios)
  isTemporarySorteo?: boolean;
  sorteoProcesoId?: string;
  sorteoCargo?: string;
  sorteoClaveHash?: string;
}

// Added missing interface for ChatBot
export interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  timestamp: Date;
}

export interface InventoryItem {
  id: string;
  codigo_barras: string;
  nombre_bien: string;
  descripcion_estado: string;
  estado_actual: 'Disponible' | 'Prestado' | 'En Mantenimiento';
  created_at: string;
}

export interface LoanRecord {
  id: string;
  bien_id: string;
  prestatario_dni: string;
  prestatario_nombre: string;
  prestatario_correo: string;
  prestatario_celular: string;
  fecha_salida: string;
  fecha_limite: string;
  fecha_recepcion: string | null;
  estado_prestamo: 'Activo' | 'Devuelto' | 'Vencido';
  firma_url: string | null;
  usuario_entrega: string;
  usuario_recepcion: string | null;
  created_at: string;
  inventario_bienes?: InventoryItem; // For joined queries
}

export interface ToastMessage {
  id: string;
  message: string;
  type: 'success' | 'error' | 'warning' | 'info';
}

export interface NavItem {
  label: string;
  icon: string;
  path: string;
  roles?: string[];
}

export interface StatCardProps {
  title: string;
  value: string | number;
  change?: string;
  changeType?: 'positive' | 'negative' | 'neutral';
  icon: string;
  color: string; 
  subtext: string;
}

export interface ActivityLog {
  id: string;
  fileId: string;
  actionType: string;
  actionIcon: string;
  actionColor: string;
  user: string;
  userAvatar: string;
  status: string;
  statusColor: string;
  time: string;
}

// Added missing interface for Logs page
export interface LogEntry {
  id: string;
  user: string;
  email: string;
  avatar: string;
  action: string;
  actionColor: string;
  timestamp: string;
  ip: string;
}

export interface IncomingFile {
  id: string;
  number: string;
  subject: string;
  dateTime: string;
  type: 'General' | 'Especial';
  status: 'Pendiente' | 'En Progreso' | 'Atendido' | 'Archivado' | 'Derivado' | 'Devuelto';
  assigned_to?: string | null;
  assigned_at?: string | null;
  assigned_by?: string | null;
  assignment_notes?: string | null;
  assignment_type?: 'action' | 'info' | null;
  assignment_status?: 'pending' | 'completed' | null;
}

export interface OutgoingFile {
  id: string;
  docType: string;
  docNumber: string; 
  refNumber: string; 
  subject: string;
  destination?: string;
  rawDestination?: string;
  status?: 'Pendiente' | 'Finalizado' | 'Observado' | 'Archivado';
  pdfUrl?: string; 
  dateTime: string;
  isSystemGenerated?: boolean;
  hasAttachedPdf?: boolean;
  studentName?: string;
}

export interface TrackingEvent {
  id: string;
  expediente_id: string;
  action_type: string;
  description: string;
  user_name: string;
  created_at: string;
}

export interface CVEscuela {
  id: string;
  nombre: string;
  codigo_carrera: string;
  siglas?: string;
  area: string;
  filial: string;
  is_hidden?: boolean;
  orden?: number;
  alias?: string;
  created_at: string;
}

export interface CVCuadroAnual {
  id: string;
  anio: string;
  estado: 'Borrador' | 'Aprobado';
  resolucion_id?: string;
  recepcion_abierta?: boolean;
  created_at: string;
  resolution_number?: string | null;
  resolution_pdf?: string | null;
}

export interface CVModalidad {
  id: string;
  cuadro_id: string;
  semestre: string;
  nombre: string;
  peso_porcentaje: string;
  orden: number;
  created_at: string;
}

export interface PersonalCargo {
  id: string;
  nombre: string;
  created_at?: string;
}

export interface CVVacante {
  id: string;
  escuela_id: string;
  modalidad_id: string;
  cantidad: number;
}

// Added missing interface for Templates page
export interface Template {
  id: string;
  name: string;
  description: string;
  content: string;
  category: string;
  lastModified: string;
  thumbnail: string;
}

export interface Resolution {
  id: string;
  number: string;
  date: string;
  subject: string;
  subtitle?: string;
  tag?: string;
  tagColor?: string;
  pdfUrl?: string;
  parentId?: string; 
  children?: Resolution[]; 
}

// Added missing interface for Resignations page
export interface Resignation {
  id: string;
  student_name: string;
  student_code: string;
  school: string;
  semester: string;
  expediente_number: string;
  informe_number: string;
  informe_pdf?: string;
  status: 'Pendiente Resolución' | 'Finalizado';
  resolution_number?: string;
  resolution_date?: string;
  resolution_pdf?: string;
  created_at: string;
  modality?: string;
  duplicateIds?: string[];
}

export interface PaymentRegistry {
  id: string;
  created_at: string;
  concurso: string;
  dni: string;
  student_name: string;
  phone: string;
  birth_date: string;
  age: number | string;
  parent_name: string;
  parent_phone: string;
  payment_date: string;
  amount: string;
  reason: string;
  type: 'Devolución' | 'Transferencia';
  target_exam?: string; 
  status: 'Pendiente Originales' | 'Observado' | 'Apto' | 'En Bloque' | 'Finalizado' | 'Rechazado';
  incoming_file_number?: string; 
  outgoing_doc_number?: string;
  resolution_number?: string;
  resolution_date?: string;
  resolution_pdf?: string;
  transfer_notified?: boolean;
  rejection_reason?: string;
  rejection_date?: string;
  rejected_by?: string;
  previous_block_id?: string;
}

export interface Participant {
  id: string; 
  CODPOSTULANTE: string; 
  NOMBRE: string;   
  CARRERA: string;           
  codigo_carrera?: string;
  FILIAL: string;            
  MODALIDAD: string;         
  SEMESTRE: string;          
  ANIO: string; 
  NOTA: string;         
  OMERITO: string;      
  FECHAINGRESO: string;     
  created_at: string;
  telefono?: string | null;
  email?: string | null;
  direccion?: string | null;
  colegio?: string | null;
  promedio_colegio?: string | null;
  ubigeo?: string | null;
  fecha_nacimiento?: string | null;
  sexo?: string | null;
  discapacidad?: string | null;
  nota_examen_anulado?: string | null;
  resolucion_anulacion?: string | null;
  fecha_examen_anulado?: string | null;
  tipo_documento?: string | null;
  ubigeo_domicilio?: string | null;
  codigo_matricula?: string | null;
}

export interface AttendanceRecord {
  id: string;
  user_id: string;
  dni: string;
  nombre?: string;
  tipo: 'INGRESO' | 'SALIDA';
  fecha: string; // YYYY-MM-DD
  hora: string;  // HH:MM:SS
  timestamp: string;
  created_at: string;
  usuarios?: {
    name: string;
    avatar?: string;
  };
}

export interface VacancyReservationBatch {
    id: string;
    created_at: string;
    report_code: string;
    expediente_number: string;
    status: 'Tramite' | 'Finalizado';
    resolution_number?: string;
    resolution_date?: string;
    resolution_pdf?: string;
}

export interface VacancyReservationDetail {
    id: string;
    batch_id: string;
    student_code: string;
    student_name: string;
    carrera: string;
    starting_semester: string;
    grade_level?: string;
    admission_modality?: string;
    semestre_ingreso?: string;
    is_withdrawn?: boolean;
    withdrawal_resolution_number?: string;
    withdrawal_resolution_date?: string;
    withdrawal_resolution_pdf?: string;
    batch?: VacancyReservationBatch;
    admission_options?: Participant[];
}

export interface EventoPersonalAsignado {
  id: string;
  dni: string;
  nombre: string;
  telefono?: string;
  correo?: string;
  dependencia?: string;
  rol_comision?: 'Coordinador' | 'Expositor' | 'Apoyo Técnico' | 'Conductor' | 'Participante';
}

export interface ColegioItinerario {
  id?: string | number;
  codigo_modular?: string;
  nombre_ie: string;
  nivel_modalidad?: string;
  distrito: string;
  provincia: string;
  departamento?: string;
  dia_estimado?: string; // Ej: "Día 1 - Lunes" o fecha
}

export interface CalendarEvent {
  id: string;
  title: string;
  description?: string;
  start_date: string;
  end_date: string;
  type: 'Inscripción' | 'Examen' | 'Reunión' | 'Evento' | 'Feriado' | 'Visita a Colegios' | 'Gira Vocacional' | 'Feria Vocacional' | 'Capacitación' | 'Otro';
  color: string;
  proceso?: string; // Ej: Ordinario 2026-I
  audiencia?: 'Público General' | 'Personal Interno';
  created_at: string;
  user_id?: string;
  // Nuevos campos operativos:
  personal_asignado?: EventoPersonalAsignado[];
  lugar?: string; // Nombre del Colegio o Institución
  hora?: string;  // Hora de salida o encuentro (ej. "08:30 AM")
  estado_evento?: 'Programado' | 'En Curso' | 'Realizado' | 'Cancelado';
  colegios_itinerario?: ColegioItinerario[];
}

export interface PersonalDirectorio {
  id: string;
  cod_trab?: string;
  dni: string;
  nombre: string;
  condicion?: string;
  categoria_regimen?: string;
  facultad_dependencia?: string;
  departamento_cargo?: string;
  escuela_profesional?: string;
  correo?: string;
  telefono?: string;
  titulo_academico?: string;
  cargo_actual?: string;
  created_at: string;
  has_fingerprint?: boolean;
}

export interface ActaSesion {
  id: string;
  numero: string | null;
  fecha: string;
  titulo: string;
  tipo_sesion: 'Ordinaria' | 'Extraordinaria' | string;
  estado: 'Borrador' | 'Refinada' | 'Cerrada';
  contenido_bruto: string | null;
  contenido_refinado: string | null;
  archivo_pdf?: string | null;
  firmantes: ActaFirmante[];
  created_by?: string;
  created_at: string;
}

export interface ActaFirmante {
  id: string; // ID del personal
  nombre_formateado: string;
  cargo: string;
  firmado?: boolean;
}

export interface PersonalProceso {
  id: string;
  modalidad_id?: string | null;
  simulacro_id?: string | null;
  asociado_custom?: string | null;
  nombre: string;
  estado: 'Borrador' | 'Activo' | 'Finalizado';
  created_at: string;
  cv_modalidades?: CVModalidad; // joined relation
  simulacros?: { id: string; nombre: string; fecha?: string }; // joined relation
  modalidad?: { id: string; nombre: string };
  simulacro?: { id: string; nombre: string; fecha?: string };
}

export interface PersonalNecesidad {
  id: string;
  proceso_id: string;
  cargo: string;
  cantidad_requerida: number;
  created_at: string;
}

export interface Prospecto {
  id: string;
  nombre: string;
  dni: string;
  correo: string;
  celular: string;
  colegio_procedencia?: string;
  carrera_interes?: string;
  area_interes?: string;
  grado_academico?: string;
  modalidades_interes?: string[];
  region?: string;
  estado_contacto: string;
  fecha_registro: string;
  fecha_actualizacion?: string;
  suscrito: boolean;
  resultados_test: TestVocacionalResultado[];
}

export interface AdjudicationRanking {
  id: string;
  orden_merito: number;
  dni: string;
  nombre: string;
  area: string;
  nota: number;
  estado_asistencia: boolean;
  escuela_adjudicada: string | null;
  observacion: string | null;
  modalidad: string;
}

export interface AdjudicationVacancy {
  id: string;
  escuela: string;
  area: string;
  vacantes_totales: number;
  vacantes_disponibles: number;
  modalidad: string;
}

export interface TestVocacionalResultado {

  id: string;
  fecha: string;
  perfil: string;
  descripcion_perfil?: string;
  areas: { nombre: string; porcentaje: number; nivel: string }[];
  escuelas_recomendadas: { area: string; compatibilidad: number; carreras: string }[];
}

export interface PersonalSorteo {
  id: string;
  proceso_id: string;
  cargo: string;
  dni: string;
  nombres: string;
  condicion_sorteo: string; // Titular o Suplente
  email_personal?: string;
  telefono?: string;
  estado_confirmacion: 'Pendiente' | 'Confirmado' | 'Rechazado';
  directorio_id?: string;
  notificado?: boolean;
  motivo_rechazo?: string;
  fecha_limite_confirmacion?: string;
  horario_data?: any[];
  created_at: string;
  has_fingerprint?: boolean;
}

export interface PreRevisionArchivo {
  id?: string;
  modalidad_id: string;
  csv_data: any[];
  created_at?: string;
}

export interface BudgetRole {
  id: string;
  rubro: string;
  category: string;
  subcategory: string;
  role: string;
  condition: string;
  indicator: number;
  quantity: number;
  unit_cost: number;
  total: number;
}

export interface ExamBudgetRecord {
  id: string;
  cuadro_anual_id: string;
  modalidad_id: string;
  items: BudgetRole[];
  total_general: number;
  schedules?: RoleSchedule[];
  general_schedule?: any[];
  created_at: string;
  updated_at: string;
}

export interface ScheduleEvent {
  id: string;
  time: string;
  activity: string;
  location: string;
  date?: string;
  baseEventId?: string; // Enlace al evento del cronograma general
}

export interface RoleSchedule {
  id: string;
  roleName: string; // e.g., "Director General de Admisión"
  events: ScheduleEvent[];
  instructiveText?: string;
}

export interface CharlaDisponibilidad {
  id: string;
  fecha: string;
  turno: 'Mañana' | 'Tarde' | 'Manana';
  hora_inicio: string;
  hora_fin: string;
  modalidad_permitida: 'Presencial' | 'Virtual' | 'Ambas';
  cupo_maximo: number;
  cupo_reservado: number;
  activo: boolean;
  notas?: string;
  created_at?: string;
  updated_at?: string;
}

export interface CharlaSolicitud {
  id: string;
  codigo_seguimiento: string;
  token_acceso: string;
  colegio_id?: number | null;
  codigo_modular: string;
  nombre_ie: string;
  departamento: string;
  provincia: string;
  distrito: string;
  tipo_gestion: string;
  direccion_ie?: string;
  director_nombre: string;
  director_dni: string;
  director_telefono: string;
  director_email?: string;
  coordinador_nombre?: string;
  coordinador_telefono?: string;
  alumnos_4to: number;
  alumnos_5to: number;
  modalidad: 'Presencial' | 'Virtual';
  disponibilidad_id?: string | null;
  fecha_charla?: string | null;
  hora_charla?: string | null;
  oficio_pdf_url?: string;
  estado: 'Pendiente' | 'Aprobada para Reserva' | 'Cita Confirmada' | 'Observada' | 'Rechazada' | 'Completada';
  motivo_observacion?: string;
  ponente_id?: string | null;
  link_reunion?: string;
  notas_internas?: string;
  reviewed_by?: string;
  reviewed_at?: string;
  created_at: string;
  updated_at?: string;
  personal_directorio?: {
    id: string;
    nombre: string;
    cargo_actual?: string;
    telefono?: string;
  };
}

export interface Simulacro {
  id: string;
  nombre: string;
  fecha: string;
  estado: 'Activo' | 'En Curso' | 'Finalizado';
  sede?: string;
  created_at?: string;
  total_postulantes?: number;
  total_ingresados?: number;
  sedes_stats?: Record<string, { total: number; ingresados: number }>;
  calif_total_evaluados?: number;
  calif_total_ingresantes?: number;
  calif_fecha?: string;
}

export interface SimulacroPostulante {
  id?: string;
  simulacro_id: string;
  dni: string;
  nombres_apellidos: string;
  apellidos?: string;
  nombres?: string;
  sede?: string;
  aula?: string;
  carpeta?: string;
  carrera?: string;
  grupo?: string;
  pabellon?: string;
  nombre_pabellon?: string;
  puerta_ingreso?: string;
  ingreso_registrado: boolean;
  hora_ingreso?: string | null;
  created_at?: string;
}

export interface SimulacroResultadoItem {
  num?: number;
  dni: string;
  nombres: string;
  sede: string; // Filial (Quillabamba, Abancay, Andahuaylas, etc.)
  area: string; // Grupo / Área (A, B, C, D)
  carrera: string; // Escuela Profesional
  aula?: string;
  carpeta?: string;
  notaBase: number | 'NSP';
  bono: number;
  notaFinal: number | 'NSP';
  isNsp: boolean;
  observacion: string; // 'INGRESANTE' | '' | 'NSP'
  vacanteAsignada?: boolean;
  merito_carrera?: number;
  merito_area?: number;
}

export interface SimulacroComisionMiembro {
  nombre: string;
  cargo: string;
}

export interface SimulacroCalificacionConfig {
  simulacro_id: string;
  proceso_nombre: string;
  dependencia: string;
  bono_general: number;
  bono_areas: Record<string, number>;
  tratar_cero_como_nsp: boolean;
  comision: SimulacroComisionMiembro[];
  fecha_calificacion: string;
  vacantes_por_escuela?: Record<string, number>;
  bono_umbral_activo?: boolean;
  bono_umbral_corte?: number;
  bono_umbral_puntos?: number;
}

export interface SimulacroCalificacionConsolidado {
  id?: string;
  simulacro_id: string;
  archivo_nombre?: string;
  configuracion: SimulacroCalificacionConfig;
  resultados: SimulacroResultadoItem[];
  created_at?: string;
  updated_at?: string;
}

// --- MÓDULO: REGULARIZACIÓN DE INFORMACIÓN Y DOCUMENTOS ---
export interface RegularizacionRequisito {
  id: string;
  nombre: string;
  obligatorio: boolean;
}

export interface RegularizacionAccesoSorteo {
  habilitado: boolean;
  proceso_ids: string[];
  cargos: string[];
  clave_campana: string;
  fecha_inicio?: string; // YYYY-MM-DD opcional
  fecha_fin?: string;    // YYYY-MM-DD opcional
  permisos: string[];    // Mini-control de pestañas permitidas
  url_acceso?: string;   // URL web opcional para incluir en el correo
  notificados_dnis?: string[];
}

export interface RegularizacionParametros {
  exigir_padron_pagos: boolean;
  exigir_todos_requisitos: boolean;
  exigir_proceso_activo?: boolean;
  habilitar_supervision_operadores?: boolean;
  proceso_activo: string;
  procesos_activos?: string[];
  cantidad_mesas: number;
  texto_conformidad_ticket: string;
  acceso_sorteo?: RegularizacionAccesoSorteo;
}

export interface RegularizacionConfig {
  id: string;
  updated_at?: string;
  updated_by?: string | null;
  requisitos_generales: RegularizacionRequisito[];
  requisitos_por_modalidad: Record<string, RegularizacionRequisito[]>;
  parametros: RegularizacionParametros;
}

export interface RegularizacionHabilitado {
  id: string;
  created_at?: string;
  dni: string;
  nombre?: string | null;
  recibo_pago?: string | null;
  monto?: string | null;
  fecha_pago?: string | null;
  proceso?: string | null;
  modalidad?: string | null;
  observacion?: string | null;
  habilitado: boolean;
  cargado_por?: string | null;
}

export interface RegularizacionEstacion {
  station_id: string;
  pc_instance_id?: string | null;
  pc_label?: string | null;
  operador_dni?: string | null;
  operador_nombre?: string | null;
  pc_heartbeat_at?: string | null;
  mobile_device_id?: string | null;
  mobile_label?: string | null;
  mobile_heartbeat_at?: string | null;
  qr_bloqueado?: boolean;
  updated_at?: string | null;
}

export interface RegularizacionDocumentoEntregado {
  id: string;
  nombre: string;
  obligatorio: boolean;
  entregado: boolean;
}

export interface RegularizacionIngresoPrevio {
  id?: string;
  carrera: string;
  modalidad: string;
  semestre: string;
  anio: string;
  filial?: string;
  fecha_ingreso?: string;
  nota?: string;
  omerito?: string;
}

export type RegularizacionSupervisionEstado = 'PENDIENTE' | 'CONFORME' | 'OBSERVADO' | 'SUBSANADO';

export interface RegularizacionLlamadaLog {
  fecha: string;
  usuario: string;
  nota: string;
  medio?: 'llamada' | 'whatsapp' | 'presencial';
}

export interface RegularizacionIngresante {
  id: string;
  created_at: string;
  participante_id?: string | null;
  dni: string;
  nombres_apellidos: string;
  carrera?: string | null;
  modalidad?: string | null;
  semestre?: string | null;
  anio?: string | null;
  datos_actualizados?: Record<string, any>;
  documentos_entregados?: RegularizacionDocumentoEntregado[];
  ingresos_previos?: RegularizacionIngresoPrevio[];
  numero_ingreso: number;
  anula_ingresos_previos: boolean;
  observacion_anulacion?: string | null;
  firma_url?: string | null;
  huella_url?: string | null;
  ticket_impreso?: boolean;
  station_id?: string | null;
  operador_dni?: string | null;
  operador_nombre?: string | null;
  estado: 'En Proceso' | 'Completado' | 'Anulado';
  // Supervisión Física de Documentos (Control de Calidad + Posta entre Turnos)
  supervision_estado?: RegularizacionSupervisionEstado | null;
  supervision_observacion?: string | null;
  supervision_docs_observados?: string[] | null;
  supervision_por?: string | null;
  supervision_at?: string | null;
  ubicacion_fisica?: string | null;
  seguimiento_llamadas?: RegularizacionLlamadaLog[] | null;
}

export interface RegularizacionFirmaCola {
  id: string;
  created_at: string;
  updated_at?: string;
  station_id: string;
  regularizacion_id?: string | null;
  dni: string;
  nombres_apellidos: string;
  carrera?: string | null;
  modalidad?: string | null;
  semestre?: string | null;
  documentos_resumen?: string | null;
  aviso_ingresos_previos?: string | null;
  status: 'pendiente' | 'firmado' | 'cancelado';
  firma_url?: string | null;
  firmado_at?: string | null;
}

export interface RegularizacionWizardFieldItem {
  key: string;
  label: string;
  value: string;
  sublabel?: string;
  editable: boolean;
  verified: boolean;
}

export interface RegularizacionScreenState {
  stationId: string;
  mode: 'idle' | 'precheck' | 'wizard' | 'biometric' | 'signing' | 'completed';
  updatedAt: number;
  ingresante?: {
    dni: string;
    nombres: string;
    carrera: string;
    modalidad: string;
    semestre: string;
    anio: string;
    nota?: string;
    omerito?: string;
    filial?: string;
  } | null;
  numeroIngreso?: number;
  anulaIngresosPrevios?: boolean;
  ingresosPrevios?: RegularizacionIngresoPrevio[];
  avisoIngresosPrevios?: string | null;
  pagoVerificado?: boolean | null;
  reciboPago?: string | null;
  reservaVacanteAviso?: string | null;
  documentos?: RegularizacionDocumentoEntregado[];
  wizardStepIndex?: number;
  wizardFields?: RegularizacionWizardFieldItem[];
  ticketImpreso?: boolean;
  huellaCapturando?: boolean;
  huellaUrl?: string | null;
  firmaEsperando?: boolean;
  firmaUrl?: string | null;
}

