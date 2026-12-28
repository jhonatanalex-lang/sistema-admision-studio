// Archivo principal de Expedientes Entrantes
import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import html2canvas from 'html2canvas';
import jsPDF from 'jspdf';
import { supabase } from '../lib/supabaseClient';
import { IncomingFile, Participant, Template, PaymentRegistry, Resignation, VacancyReservationBatch, User } from '../types';
import { UnifiedTimelineModal } from '../components/UnifiedTimelineModal';
import { ConcludeResignationModal, ConcludeResignationResult } from '../components/ConcludeResignationModal';
import { ConcludeReservationModal, ConcludeReservationResult } from '../components/ConcludeReservationModal';
import { 
  getUserInitials, 
  generateVerificationCode, 
  generateQrDataUrl, 
  registerDocumentEmission,
  getFormattedCurrentDate,
  CUSCO_DATE_REGEX
} from '../lib/templateVerification';
import { logAuditEvent, logOutgoingAction, logEmissionAction } from '../lib/auditLogger';
import { uploadPdfToStorageWithDrivePriority } from '../lib/googleDriveService';
import { DEFAULT_DESTINATIONS } from './OutgoingFiles';
import {
  formatOutgoingDestination,
  formatOutgoingDocTitle,
  isSerializedJsonDestination,
  parseOutgoingDestinationMeta,
  saveCustomOutgoingDestination,
  buildOutgoingDestinationsCatalog
} from '../lib/outgoingFormatters';



// Trámites recurrentes oficiales para selección rápida al registrar un nuevo expediente
const COMMON_SUBJECTS = [
  "INFORME ESTUDIANTE",
  "CONSTANCIA DE INGRESO",
  "INFORME DE RECTIFICACIÓN DE DATOS",
  "INFORME DE RENUNCIA",
  "DEVOLUCIÓN",
  "TRANSFERENCIA",
  "RECTIFICACIÓN DE DATOS JUDICIAL",
  "INFORME DE INCLUSIÓN"
];

// Palabras clave para identificar automáticamente si un expediente entrante corresponde a un flujo recurrente asistido
const RECURRENT_KEYWORDS = [
  "ESTUDIANTE",
  "CONSTANCIA",
  "RECTIFIC",
  "RENUNCIA",
  "DEVOLUCI",
  "TRANSFEREN",
  "INCLUSI",
  "JUDICIAL"
];

const STATUS_OPTIONS = ['Pendiente', 'En Progreso', 'Atendido', 'Archivado', 'Derivado', 'Devuelto'];

interface IncomingFilesProps {
  user: User;
  notify?: (message: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}

interface GroupedIncomingFile extends IncomingFile {
  count: number;
  history: {
    id: string;
    subject: string;
    dateTime: string;
    status: string;
  }[];
  outgoingDoc?: {
    id: string;
    doc_type: string;
    doc_number: string;
    ref_number?: string;
    pdf_url?: string | null;
    destination?: string;
    isGenerated?: boolean;
    created_at?: string;
  };
  pendingResignation?: Resignation;
  pendingReservationBatch?: VacancyReservationBatch;
}

const normalizeExpNumber = (raw?: string | null): string => {
  if (!raw) return '';
  return String(raw)
    .trim()
    .toUpperCase()
    .replace(/^(EXP(EDIENTE)?\.?\s*(N[°ºª.]?)?\s*:?\s*)/i, '')
    .trim();
};

const extractCoreDocSeqYear = (raw?: string | null): string => {
  if (!raw) return '';
  const m = String(raw).toUpperCase().match(/(\d{1,5})\s*-\s*(20\d{2})/);
  if (!m) return '';
  return `${parseInt(m[1], 10)}-${m[2]}`;
};

const extractResolutionHint = (rawText?: string | null): string => {
  if (!rawText) return '';
  const text = rawText.trim().toUpperCase();
  const fullMatch = text.match(/RESOLUCI[ÓO]N(?:\s+N[°º.]?)?\s*[0-9A-Z/-]+(?:-VRAC(?:-UNSAAC)?)?/i);
  if (fullMatch?.[0]) {
    return fullMatch[0].trim().toUpperCase();
  }
  const shortMatch = text.match(/\bR\.?\s*N[°º.]?\s*\d{1,5}\s*-\s*\d{4}[A-Z0-9-]*/i);
  if (shortMatch?.[0]) {
    return shortMatch[0].trim().toUpperCase();
  }
  return '';
};

export interface MatchingAdmission {
  id: string;
  NOMBRE: string;
  CARRERA: string;
  MODALIDAD: string;
  SEMESTRE: string;
  ANIO: string;
  CODPOSTULANTE: string;
  isCurrent: boolean;
  matchReason: string;
}

export const isRectificationTemplate = (templateName?: string, subject?: string) => {
  const text = `${templateName || ''} ${subject || ''}`.toUpperCase();
  return text.includes('RECTIFICACIÓN') || text.includes('RECTIFICACION') || text.includes('INCLUSIÓN') || text.includes('INCLUSION');
};

export const IncomingFiles: React.FC<IncomingFilesProps> = ({ user, notify }) => {
  const navigate = useNavigate();
  const [files, setFiles] = useState<GroupedIncomingFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [unifiedTimelineExpediente, setUnifiedTimelineExpediente] = useState<{refNumber?: string, outgoingFileId?: string} | null>(null);
  
  // History Modal State
  const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);
  const [selectedHistory, setSelectedHistory] = useState<GroupedIncomingFile | null>(null);

  // States for "Atender" Wizard
  const [isAttendModalOpen, setIsAttendModalOpen] = useState(false);
  const [fileToAttend, setFileToAttend] = useState<IncomingFile | null>(null);
  const [attendStep, setAttendStep] = useState(1);

  // States for Propagated Rectification (Human-in-the-Loop)
  const [matchingAdmissions, setMatchingAdmissions] = useState<MatchingAdmission[]>([]);
  const [selectedAdmissionIds, setSelectedAdmissionIds] = useState<string[]>([]);
  const [isLoadingAdmissions, setIsLoadingAdmissions] = useState(false);
  const [customSearchAdmissionTerm, setCustomSearchAdmissionTerm] = useState('');
  const [showExtraSearch, setShowExtraSearch] = useState(false);
  
  // General Flow States
  const [studentQuery, setStudentQuery] = useState('');
  const [candidates, setCandidates] = useState<Participant[]>([]);
  const [selectedStudent, setSelectedStudent] = useState<Participant | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<Template | null>(null);
  const isConstancia = selectedTemplate ? (selectedTemplate.category === 'Certificados' || selectedTemplate.name.toLowerCase().includes('constancia')) : false;
  const [constanciaMode, setConstanciaMode] = useState<'digital' | 'fisico'>('digital');
  
  // Authority selection states for templates/reports
  interface AuthorityOption {
    id: string;
    nombre: string;
    titulo_academico?: string | null;
    cargo_actual?: string | null;
    formattedName: string;
    formattedCargo: string;
  }
  const [authorities, setAuthorities] = useState<AuthorityOption[]>([]);
  const [selectedAuthorityId, setSelectedAuthorityId] = useState<string>('');

  const fetchAuthorities = async () => {
    try {
      const { data } = await supabase
        .from('personal_directorio')
        .select('id, dni, nombre, titulo_academico, cargo_actual')
        .not('cargo_actual', 'is', null)
        .order('nombre');

      if (data) {
        const formatted: AuthorityOption[] = data.map(p => {
          const clean = (p.nombre || '').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
          const parts = clean.split(' ');
          let formattedName = clean;
          if (parts.length >= 3) {
            const apellidos = parts.slice(0, 2).join(' ');
            const nombres = parts.slice(2).join(' ');
            formattedName = `${nombres} ${apellidos}`;
          }
          const title = p.titulo_academico ? `${p.titulo_academico.trim().toUpperCase()} ` : '';
          return {
            id: p.id,
            nombre: p.nombre,
            titulo_academico: p.titulo_academico,
            cargo_actual: p.cargo_actual,
            formattedName: `${title}${formattedName}`.toUpperCase(),
            formattedCargo: p.cargo_actual || ''
          };
        });
        setAuthorities(formatted);
        return formatted;
      }
    } catch (err) {
      console.error('Error fetching authorities:', err);
    }
    return [];
  };

  // Manual Data & Preview States
  const [manualValues, setManualValues] = useState<Record<string, string>>({});
  const [detectedVariables, setDetectedVariables] = useState<string[]>([]);
  const [studentEmail, setStudentEmail] = useState('');
  const [boucherNumber, setBoucherNumber] = useState('');
  const [signedPdf, setSignedPdf] = useState<File | null>(null);
  const [downloadLocal, setDownloadLocal] = useState(false);
  const [qrInfo, setQrInfo] = useState<{ code: string; dataUrl: string } | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);

  // Payment Flow States
  const [paymentQuery, setPaymentQuery] = useState('');
  const [paymentCandidates, setPaymentCandidates] = useState<PaymentRegistry[]>([]);
  const [selectedPayment, setSelectedPayment] = useState<PaymentRegistry | null>(null);
  const [targetExam, setTargetExam] = useState('');
  const [examSuggestions, setExamSuggestions] = useState<string[]>([]);

  // States for New File
  const [newNumber, setNewNumber] = useState('');
  const [newSubject, setNewSubject] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [currentFilter, setCurrentFilter] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const filterParam = params.get('filter');
    if (filterParam) return filterParam;
    const isRestricted = user?.role === 'Operador' && !user?.permissions?.includes('view_expedientes');
    return isRestricted ? 'Asignados a Mí' : 'Todos';
  });

  const isRestrictedOperator = user?.role === 'Operador' && !user?.permissions?.includes('view_expedientes');

  // Operators & Assignment State
  const [operators, setOperators] = useState<any[]>([]);
  const [copiedFileId, setCopiedFileId] = useState<string | null>(null);

  const fallbackCopyText = (text: string, cb?: () => void) => {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
      if (cb) cb();
    } catch (err) {
      console.error('Error al copiar al portapapeles:', err);
    }
    document.body.removeChild(textarea);
  };

  const handleCopyIncomingSummary = (file: GroupedIncomingFile) => {
    const assignedUser = file.assigned_to ? operators.find(op => op.id === file.assigned_to) : null;
    const outDoc = file.outgoingDoc?.doc_number 
      ? `${file.outgoingDoc.doc_type || 'Documento'} ${file.outgoingDoc.doc_number}` 
      : null;
    const pdfLink = file.outgoingDoc?.pdf_url || null;

    const lines = [
      '📥 *EXPEDIENTE ENTRANTE*',
      `• *Nº Expediente:* ${file.number}`,
      `• *Asunto:* ${file.subject}`,
      `• *Fecha / Ingreso:* ${file.dateTime}`,
      `• *Estado:* ${file.status || 'Pendiente'}`,
      assignedUser ? `• *Asignado a:* ${assignedUser.name}` : null,
      outDoc ? `• *Documento de Salida:* ${outDoc}` : null,
      pdfLink ? `• *Enlace PDF:* ${pdfLink}` : null
    ].filter(Boolean);

    const textToCopy = lines.join('\n');

    const onSuccess = () => {
      setCopiedFileId(file.id);
      setTimeout(() => setCopiedFileId(null), 2000);
      if (notify) notify(`Expediente Nº ${file.number} copiado para WhatsApp`, 'success');
    };

    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(textToCopy).then(onSuccess).catch(() => {
        fallbackCopyText(textToCopy, onSuccess);
      });
    } else {
      fallbackCopyText(textToCopy, onSuccess);
    }
  };
  const [isAssignModalOpen, setIsAssignModalOpen] = useState(false);
  const [fileToAssign, setFileToAssign] = useState<GroupedIncomingFile | null>(null);
  const [selectedOperatorId, setSelectedOperatorId] = useState('');
  const [assignmentNotes, setAssignmentNotes] = useState('');
  const [assignmentType, setAssignmentType] = useState<'action' | 'info'>('action');

  const [csvPreview, setCsvPreview] = useState<any[]>([]);
  const csvInputRef = useRef<HTMLInputElement>(null);

  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingFile, setEditingFile] = useState<GroupedIncomingFile | null>(null);
  const [activeMenuId, setActiveMenuId] = useState<string | null>(null);
  const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>({});

  const toggleFileDetails = (fileId: string) => {
    setExpandedFiles(prev => ({ ...prev, [fileId]: !prev[fileId] }));
  };

  // Close menu when clicking outside
  useEffect(() => {
    const handleClickOutside = () => setActiveMenuId(null);
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, []);

  // Outgoing Modal States
  const [isOutgoingModalOpen, setIsOutgoingModalOpen] = useState(false);
  const [outgoingDocType, setOutgoingDocType] = useState('Oficio');
  const [outgoingDocNumber, setOutgoingDocNumber] = useState('');
  const [outgoingRefNumber, setOutgoingRefNumber] = useState('');
  const [outgoingSubject, setOutgoingSubject] = useState('');
  const [outgoingDestination, setOutgoingDestination] = useState('');
  const [isEditingStudent, setIsEditingStudent] = useState(false);
  const [editedStudentName, setEditedStudentName] = useState('');
  const [isCustomOutgoingDestination, setIsCustomOutgoingDestination] = useState(false);
  const [outgoingDestinationSuggestions, setOutgoingDestinationSuggestions] = useState<string[]>(() =>
    buildOutgoingDestinationsCatalog(DEFAULT_DESTINATIONS)
  );
  const [outgoingDriveUrl, setOutgoingDriveUrl] = useState('');
  const [outgoingFile, setOutgoingFile] = useState<File | null>(null);
  const outgoingFileInputRef = useRef<HTMLInputElement>(null);

  const [matchedOutgoingFile, setMatchedOutgoingFile] = useState<any>(null);
  const [matchedAssignment, setMatchedAssignment] = useState<any>(null);
  const [updateOutgoingStatus, setUpdateOutgoingStatus] = useState(false);
  const [matchedResignation, setMatchedResignation] = useState<Resignation | null>(null);
  const [concludeResignationOnSave, setConcludeResignationOnSave] = useState(true);
  const autoOpenedResignationExpRef = useRef<string>('');
  const [concludeModalState, setConcludeModalState] = useState<{
    isOpen: boolean;
    resignation: Resignation | null;
    mode: 'from-registration' | 'from-table';
    tableFile?: GroupedIncomingFile | null;
    initialResNumber?: string;
    outgoingFileId?: string;
  }>({
    isOpen: false,
    resignation: null,
    mode: 'from-registration',
    tableFile: null,
    initialResNumber: '',
    outgoingFileId: undefined
  });

  const [matchedReservationBatch, setMatchedReservationBatch] = useState<VacancyReservationBatch | null>(null);
  const [matchedReservationCount, setMatchedReservationCount] = useState<number | null>(null);
  const [concludeReservationOnSave, setConcludeReservationOnSave] = useState(true);
  const autoOpenedReservationExpRef = useRef<string>('');
  const [concludeReservationModalState, setConcludeReservationModalState] = useState<{
    isOpen: boolean;
    batch: VacancyReservationBatch | null;
    studentCount: number | null;
    mode: 'from-registration' | 'from-table';
    tableFile?: GroupedIncomingFile | null;
    initialResNumber?: string;
    outgoingFileId?: string;
  }>({
    isOpen: false,
    batch: null,
    studentCount: null,
    mode: 'from-registration',
    tableFile: null,
    initialResNumber: '',
    outgoingFileId: undefined
  });

  useEffect(() => {
    fetchOperators();
  }, []);

  const fetchOperators = async () => {
    try {
      const { data, error } = await supabase
        .from('usuarios')
        .select('id, name, role, dni, archivado');
      if (!error && data && data.length > 0) {
        setOperators(data.filter((u: any) => !u.archivado));
        return;
      }
      if (error && (error.code === '42703' || error.code === 'PGRST204')) {
        const { data: fb } = await supabase.from('usuarios').select('id, name, role, dni');
        if (fb && fb.length > 0) {
          setOperators(fb);
          return;
        }
      }

      // Fallback al endpoint del servidor
      const res = await fetch('/api/auth/operators');
      if (res.ok) {
        const serverData = await res.json();
        if (Array.isArray(serverData) && serverData.length > 0) {
          setOperators(serverData.filter((u: any) => !u.archivado));
        }
      }
    } catch (err) {
      console.error("Error fetching operators:", err);
    }
  };

  useEffect(() => {
    fetchFiles();
    fetchExamSuggestions();
    fetchDestinationSuggestions();
  }, [currentFilter, searchQuery]);

  useEffect(() => {
    let cancelled = false;

    const checkOutgoing = async () => {
      const cleanNum = newNumber.trim();
      if (!cleanNum || !isModalOpen) {
        if (!cleanNum) {
          setMatchedOutgoingFile(null);
          setMatchedAssignment(null);
          setMatchedResignation(null);
          setConcludeResignationOnSave(false);
          autoOpenedResignationExpRef.current = '';
          setMatchedReservationBatch(null);
          setMatchedReservationCount(null);
          setConcludeReservationOnSave(false);
          autoOpenedReservationExpRef.current = '';
        }
        return;
      }

      let foundOutgoing: any = null;
      try {
        const { data: outgoingByRef } = await supabase
          .from('expedientes_salida')
          .select('*')
          .eq('ref_number', cleanNum)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        foundOutgoing = outgoingByRef;

        if (!foundOutgoing) {
          const { data: outgoingByMeta } = await supabase
            .from('expedientes_salida')
            .select('*')
            .ilike('destination', `%"expediente_numero":"${cleanNum}"%`)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          foundOutgoing = outgoingByMeta;
        }

        if (cancelled) return;

        if (foundOutgoing) {
          setMatchedOutgoingFile(foundOutgoing);
          setUpdateOutgoingStatus(true);
        } else {
          setMatchedOutgoingFile(null);
        }
      } catch (err) {
        if (!cancelled) setMatchedOutgoingFile(null);
      }

      // Detectar si corresponde a un trámite de renuncia (en tabla `renuncias` o informe de renuncia de salida)
      try {
        const outMeta = foundOutgoing ? parseOutgoingDestinationMeta(foundOutgoing.destination) : null;
        const outCombinedText = `${foundOutgoing?.doc_type || ''} ${foundOutgoing?.subject || ''} ${outMeta?.tipo_documento || ''}`.toUpperCase();
        const isOutgoingRenuncia = outCombinedText.includes('RENUNCIA');

        let renunciaRows: Resignation[] = [];
        const { data: byExpData } = await supabase
          .from('renuncias')
          .select('*')
          .eq('expediente_number', cleanNum)
          .order('created_at', { ascending: false });

        if (byExpData && byExpData.length > 0) {
          renunciaRows = byExpData as Resignation[];
        } else if (isOutgoingRenuncia) {
          const studentDni = (outMeta?.estudiante_dni || outMeta?.estudiante_codigo || '').trim();
          const outDocNum = String(foundOutgoing?.doc_number || '').trim();

          if (studentDni) {
            const { data: byStudentData } = await supabase
              .from('renuncias')
              .select('*')
              .eq('student_code', studentDni)
              .order('created_at', { ascending: false });

            if (byStudentData && byStudentData.length > 0) {
              const targetSchool = String(outMeta?.carrera || '').trim().toUpperCase();
              renunciaRows = (byStudentData as Resignation[]).filter(r => {
                const rExp = String(r.expediente_number || '').trim();
                const rInf = String(r.informe_number || '').trim().toUpperCase();
                const rSchool = String(r.school || '').trim().toUpperCase();
                if (rExp === cleanNum) return true;
                if (outDocNum && rInf && rInf === outDocNum.toUpperCase()) return true;
                if (!rExp && (!targetSchool || rSchool === targetSchool)) return true;
                return false;
              });
            }
          }
        }

        if (cancelled) return;

        let resolvedResignation: Resignation | null = null;
        if (renunciaRows.length > 0) {
          const finalized = renunciaRows.find(r => r.status === 'Finalizado');
          if (finalized) {
            resolvedResignation = finalized;
          } else {
            const primary = renunciaRows[0];
            const duplicateIds = renunciaRows.slice(1).map(r => r.id);
            resolvedResignation = {
              ...primary,
              expediente_number: primary.expediente_number || cleanNum,
              informe_number: primary.informe_number || foundOutgoing?.doc_number || '',
              informe_pdf: primary.informe_pdf || foundOutgoing?.pdf_url || '',
              duplicateIds
            };
          }
        } else if (isOutgoingRenuncia && outMeta?.estudiante_nombre && (outMeta?.estudiante_dni || outMeta?.estudiante_codigo)) {
          resolvedResignation = {
            id: '',
            student_name: (outMeta.estudiante_nombre || '').toUpperCase(),
            student_code: (outMeta.estudiante_dni || outMeta.estudiante_codigo || '').trim(),
            school: (outMeta.carrera || '').toUpperCase(),
            semester: outMeta.semestre || '',
            expediente_number: cleanNum,
            informe_number: foundOutgoing?.doc_number || '',
            informe_pdf: foundOutgoing?.pdf_url || '',
            status: 'Pendiente Resolución',
            created_at: foundOutgoing?.created_at || new Date().toISOString()
          };
        }

        setMatchedResignation(resolvedResignation);

        if (resolvedResignation && resolvedResignation.status === 'Pendiente Resolución') {
          setConcludeResignationOnSave(true);
          // Abrir automáticamente el modal "Concluir Renuncia" una vez por número de expediente detectado
          if (cleanNum.length >= 4 && autoOpenedResignationExpRef.current !== cleanNum) {
            autoOpenedResignationExpRef.current = cleanNum;
            setConcludeModalState({
              isOpen: true,
              resignation: resolvedResignation,
              mode: 'from-registration',
              tableFile: null,
              initialResNumber: extractResolutionHint(newSubject),
              outgoingFileId: foundOutgoing?.id
            });
          }
        } else {
          setConcludeResignationOnSave(false);
        }
      } catch (err) {
        if (!cancelled) {
          setMatchedResignation(null);
          setConcludeResignationOnSave(false);
        }
      }

      // Detectar si corresponde a un bloque de Reserva de Vacante en `reserva_vacantes_bloques`
      try {
        const normalizedCleanNum = normalizeExpNumber(cleanNum);
        const outCombinedText = `${foundOutgoing?.doc_type || ''} ${foundOutgoing?.subject || ''}`.toUpperCase();
        const isOutgoingReserva = outCombinedText.includes('RESERVA');
        const outCoreSeqYear = extractCoreDocSeqYear(foundOutgoing?.doc_number);

        let candidateBatches: VacancyReservationBatch[] = [];
        const { data: byBatchExp } = await supabase
          .from('reserva_vacantes_bloques')
          .select('*')
          .ilike('expediente_number', `%${cleanNum}%`)
          .order('created_at', { ascending: false });

        if (byBatchExp && byBatchExp.length > 0) {
          candidateBatches = (byBatchExp as VacancyReservationBatch[]).filter(
            b => normalizeExpNumber(b.expediente_number) === normalizedCleanNum
          );
        }

        if (candidateBatches.length === 0 && isOutgoingReserva && outCoreSeqYear) {
          const { data: activeBatches } = await supabase
            .from('reserva_vacantes_bloques')
            .select('*')
            .neq('status', 'Finalizado')
            .order('created_at', { ascending: false });

          if (activeBatches && activeBatches.length > 0) {
            candidateBatches = (activeBatches as VacancyReservationBatch[]).filter(
              b => extractCoreDocSeqYear(b.report_code) === outCoreSeqYear
            );
          }
        }

        if (cancelled) return;

        let resolvedBatch: VacancyReservationBatch | null = null;
        if (candidateBatches.length > 0) {
          const inProgressBatch = candidateBatches.find(b => b.status !== 'Finalizado');
          resolvedBatch = inProgressBatch || candidateBatches[0];
        }

        let batchCount: number | null = null;
        if (resolvedBatch) {
          const { count } = await supabase
            .from('reserva_vacantes_detalles')
            .select('id', { count: 'exact', head: true })
            .eq('batch_id', resolvedBatch.id);
          if (!cancelled) {
            batchCount = typeof count === 'number' ? count : null;
          }
        }

        if (cancelled) return;

        setMatchedReservationBatch(resolvedBatch);
        setMatchedReservationCount(batchCount);

        if (resolvedBatch && resolvedBatch.status !== 'Finalizado') {
          setConcludeReservationOnSave(true);
          if (cleanNum.length >= 4 && autoOpenedReservationExpRef.current !== cleanNum) {
            autoOpenedReservationExpRef.current = cleanNum;
            setConcludeReservationModalState({
              isOpen: true,
              batch: resolvedBatch,
              studentCount: batchCount,
              mode: 'from-registration',
              tableFile: null,
              initialResNumber: extractResolutionHint(newSubject),
              outgoingFileId: foundOutgoing?.id
            });
          }
        } else {
          setConcludeReservationOnSave(false);
        }
      } catch (err) {
        if (!cancelled) {
          setMatchedReservationBatch(null);
          setMatchedReservationCount(null);
          setConcludeReservationOnSave(false);
        }
      }

      try {
        const { data: pendingData } = await supabase
          .from('expedientes')
          .select('*')
          .eq('number', cleanNum)
          .eq('assignment_status', 'pending')
          .not('assigned_to', 'is', null)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (!cancelled) {
          setMatchedAssignment(pendingData || null);
        }
      } catch (err) {
        if (!cancelled) setMatchedAssignment(null);
      }
    };

    const timer = setTimeout(checkOutgoing, 650);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [newNumber, isModalOpen]);

  const fetchDestinationSuggestions = async () => {
      try {
          const { data } = await supabase.from('expedientes_salida').select('destination');
          if (data) {
              const uniqueDestinations = buildOutgoingDestinationsCatalog(
                DEFAULT_DESTINATIONS,
                data.map((item: any) => item.destination)
              );
              setOutgoingDestinationSuggestions(uniqueDestinations);
          }
      } catch (err) {
          console.error(err);
      }
  };

  const fetchExamSuggestions = async () => {
      try {
          const { data, error } = await supabase
              .from('padron_pagos')
              .select('target_exam')
              .not('target_exam', 'is', null)
              .not('target_exam', 'eq', '');
          if (error) throw error;
          if (data) {
              const uniqueExams = Array.from(new Set(data.map(d => d.target_exam))).sort();
              setExamSuggestions(uniqueExams);
          }
      } catch (err) {
          console.error("Error fetching exam suggestions:", err);
      }
  };

  const fetchFiles = async () => {
    try {
      setLoading(true);
      const isRestrictedOperator = user?.role === 'Operador' && !user?.permissions?.includes('view_expedientes');
      let query = supabase.from('expedientes').select('*');
      
      if (isRestrictedOperator) {
        if (user?.id) {
          query = query.eq('assigned_to', user.id);
          if (currentFilter === 'Asignados a Mí') {
            query = query.eq('assignment_status', 'pending');
          } else if (currentFilter !== 'Todos') {
            query = query.eq('status', currentFilter);
          }
        } else {
          setFiles([]);
          return;
        }
      } else {
        if (currentFilter === 'Asignados a Mí') {
          if (user?.id) {
            query = query.eq('assigned_to', user.id).eq('assignment_status', 'pending');
          } else {
            setFiles([]);
            return;
          }
        } else if (currentFilter !== 'Todos') {
          query = query.eq('status', currentFilter);
        }
      }

      if (searchQuery.trim()) {
        query = query.or(`number.ilike.%${searchQuery.trim()}%,subject.ilike.%${searchQuery.trim()}%`);
      }
      const [filesRes, salidasRes, renunciasRes, reservasRes] = await Promise.all([
        query.order('created_at', { ascending: false }).limit(1000),
        supabase.from('expedientes_salida').select('id, doc_type, doc_number, ref_number, destination, pdf_url, created_at').order('created_at', { ascending: false }).limit(1000),
        supabase.from('renuncias').select('*').order('created_at', { ascending: false }).limit(1000),
        supabase.from('reserva_vacantes_bloques').select('*').order('created_at', { ascending: false }).limit(500)
      ]);

      const data = filesRes.data;
      const error = filesRes.error;
      const salidasData = salidasRes.data || [];
      const renunciasData = (renunciasRes.data || []) as Resignation[];
      const reservasData = (reservasRes.data || []) as VacancyReservationBatch[];

      if (error) {
        console.error("Error fetching files:", error);
        notify?.("Error al conectar con expedientes: " + error.message, "error");
      }
      if (data) {
        // Construir mapa de renuncias pendientes por número de expediente
        const renunciasByExp = new Map<string, Resignation[]>();
        renunciasData.forEach(r => {
          const expKey = String(r.expediente_number || '').trim();
          if (!expKey) return;
          const bucket = renunciasByExp.get(expKey);
          if (bucket) bucket.push(r);
          else renunciasByExp.set(expKey, [r]);
        });

        const pendingRenunciasMap = new Map<string, Resignation>();
        renunciasByExp.forEach((rows, expKey) => {
          if (rows.some(r => r.status === 'Finalizado')) return;
          const pendingRows = rows.filter(r => r.status === 'Pendiente Resolución');
          if (pendingRows.length > 0) {
            pendingRenunciasMap.set(expKey, {
              ...pendingRows[0],
              duplicateIds: pendingRows.slice(1).map(r => r.id)
            });
          }
        });

        // Construir mapa de bloques de Reserva de Vacante en trámite por número de expediente
        const pendingReservationsMap = new Map<string, VacancyReservationBatch>();
        reservasData.forEach(b => {
          if (b.status === 'Finalizado') return;
          const rawExp = String(b.expediente_number || '').trim();
          const normExp = normalizeExpNumber(rawExp);
          if (rawExp && !pendingReservationsMap.has(rawExp)) {
            pendingReservationsMap.set(rawExp, b);
          }
          if (normExp && !pendingReservationsMap.has(normExp)) {
            pendingReservationsMap.set(normExp, b);
          }
        });

        // Construir mapa de salidas por ref_number y por destination JSON (expediente_numero)
        const salidasMap = new Map<string, any>();
        salidasData.forEach((s: any) => {
          let expNum = s.ref_number;
          let isGen = false;
          const meta = parseOutgoingDestinationMeta(s.destination);
          if (meta) {
            if (meta.expediente_numero) {
              expNum = meta.expediente_numero;
            }
            isGen = true;
          }
          if (s.doc_number && (s.doc_number.startsWith('UNSAAC-CONST-') || s.doc_number.startsWith('UNSAAC-INF-') || s.doc_type?.toLowerCase().includes('informe') || s.doc_type?.toLowerCase().includes('constancia'))) {
            isGen = true;
          }

          const outObj = {
            id: s.id,
            doc_type: s.doc_type || 'Documento',
            doc_number: s.doc_number || '',
            ref_number: s.ref_number,
            pdf_url: s.pdf_url,
            destination: s.destination,
            isGenerated: isGen,
            created_at: s.created_at
          };

          if (s.ref_number) {
            const cur = salidasMap.get(s.ref_number);
            if (!cur || (!cur.pdf_url && s.pdf_url)) {
              salidasMap.set(s.ref_number, outObj);
            }
          }
          if (expNum && expNum !== s.ref_number) {
            const cur = salidasMap.get(expNum);
            if (!cur || (!cur.pdf_url && s.pdf_url)) {
              salidasMap.set(expNum, outObj);
            }
          }
        });

        const groupedMap = new Map<string, GroupedIncomingFile>();

        data.forEach((item: any) => {
            const cleanItemNum = String(item.number || '').trim();
            const outDoc = salidasMap.get(item.number) || salidasMap.get(cleanItemNum);
            const pendingRenuncia = pendingRenunciasMap.get(cleanItemNum);
            const pendingReserva = pendingReservationsMap.get(cleanItemNum) || pendingReservationsMap.get(normalizeExpNumber(cleanItemNum));
            const currentFile = {
                id: item.id,
                number: item.number,
                subject: item.subject,
                dateTime: new Date(item.created_at).toLocaleString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
                status: item.status as any,
                type: 'General' as const,
                assigned_to: item.assigned_to,
                assigned_at: item.assigned_at,
                assigned_by: item.assigned_by,
                assignment_notes: item.assignment_notes,
                assignment_type: item.assignment_type,
                assignment_status: item.assignment_status,
                outgoingDoc: outDoc,
                pendingResignation: pendingRenuncia,
                pendingReservationBatch: pendingReserva
            };

            if (groupedMap.has(item.number)) {
                const existing = groupedMap.get(item.number)!;
                existing.count += 1;
                existing.history.push({
                    id: item.id,
                    subject: item.subject,
                    dateTime: currentFile.dateTime,
                    status: item.status
                });
                
                // Propagate assignment info from older records if the newest record doesn't have it
                if (!existing.assigned_to && item.assigned_to) {
                    existing.assigned_to = item.assigned_to;
                    existing.assigned_at = item.assigned_at;
                    existing.assigned_by = item.assigned_by;
                    existing.assignment_notes = item.assignment_notes;
                    existing.assignment_type = item.assignment_type;
                    existing.assignment_status = item.assignment_status;
                }
                if (!existing.outgoingDoc && outDoc) {
                    existing.outgoingDoc = outDoc;
                }
                if (!existing.pendingResignation && pendingRenuncia) {
                    existing.pendingResignation = pendingRenuncia;
                }
                if (!existing.pendingReservationBatch && pendingReserva) {
                    existing.pendingReservationBatch = pendingReserva;
                }
            } else {
                groupedMap.set(item.number, {
                    ...currentFile,
                    count: 1,
                    history: [{
                        id: item.id,
                        subject: item.subject,
                        dateTime: currentFile.dateTime,
                        status: item.status
                    }],
                    outgoingDoc: outDoc,
                    pendingResignation: pendingRenuncia,
                    pendingReservationBatch: pendingReserva
                });
            }
        });
        
        setFiles(Array.from(groupedMap.values()));
      }
    } catch (err) { 
      console.error(err); 
    } finally { 
      setLoading(false); 
    }
  };

  const handleStatusChange = async (id: string, newStatus: string) => {
    try {
        const targetFile = files.find(f => f.id === id || f.history.some(h => h.id === id));
        const numberVal = targetFile ? targetFile.number : null;

        let query = supabase.from('expedientes').update({ status: newStatus });
        if (numberVal) {
            query = query.eq('number', numberVal);
        } else {
            query = query.eq('id', id);
        }
        
        const { error } = await query;
        if (error) throw error;
        
        // Update local state deeply
        if (numberVal) {
            setFiles(prev => prev.map(f => {
                if (f.number === numberVal) {
                    const updatedHistory = f.history.map(h => ({ ...h, status: newStatus }));
                    return { ...f, status: newStatus as any, history: updatedHistory };
                }
                return f;
            }));
        } else {
            setFiles(prev => prev.map(f => {
                const updatedHistory = f.history.map(h => h.id === id ? { ...h, status: newStatus } : h);
                if (f.id === id) {
                    return { ...f, status: newStatus as any, history: updatedHistory };
                }
                if (f.history.some(h => h.id === id)) {
                    return { ...f, history: updatedHistory };
                }
                return f;
            }));
        }

        // Update selectedHistory if it's open
        if (selectedHistory) {
             setSelectedHistory(prev => {
                 if (!prev) return null;
                 if (numberVal && prev.number === numberVal) {
                     const updatedHistory = prev.history.map(h => ({ ...h, status: newStatus }));
                     return { ...prev, status: newStatus as any, history: updatedHistory };
                 }
                 const updatedHistory = prev.history.map(h => h.id === id ? { ...h, status: newStatus } : h);
                 const newMainStatus = prev.id === id ? newStatus : prev.status;
                 return { ...prev, status: newMainStatus as any, history: updatedHistory };
             });
        }

        if (notify) notify(`Estado actualizado a ${newStatus}`);
    } catch (err: any) {
        if (notify) notify(`Error al actualizar estado: ${err.message}`, 'error');
    }
  };

  const handleAssignFile = async () => {
    if (!fileToAssign) return;
    try {
      setIsSubmitting(true);
      const assigned_at = new Date().toISOString();
      
      const { error } = await supabase
        .from('expedientes')
        .update({
          assigned_to: selectedOperatorId || null,
          assigned_at: selectedOperatorId ? assigned_at : null,
          assigned_by: user.id,
          assignment_notes: assignmentNotes,
          assignment_type: assignmentType,
          assignment_status: 'pending'
        })
        .eq('number', fileToAssign.number);

      if (error) throw error;

      // Send email notification to the assigned operator!
      if (selectedOperatorId) {
        const op = operators.find(o => o.id === selectedOperatorId);
        if (op) {
          let targetEmail = null;
          if (op.dni) {
            try {
              const { data: dirPerson, error: dirError } = await supabase
                .from('personal_directorio')
                .select('correo')
                .eq('dni', op.dni)
                .maybeSingle();
              
              if (dirError) {
                console.error("Error looking up personal_directorio for email:", dirError);
              }
              if (dirPerson && dirPerson.correo) {
                targetEmail = dirPerson.correo.trim();
              } else {
                targetEmail = `${op.dni}@admin.unsaac.pe`;
              }
            } catch (searchErr) {
              console.error("Failed to query personal_directorio:", searchErr);
              targetEmail = `${op.dni}@admin.unsaac.pe`;
            }
          }

          if (targetEmail) {
            const typeLabel = assignmentType === 'info' ? 'Solo conocimiento/Lectura' : 'Atención Requerida (Trámite)';
            const emailSubject = `NUEVO EXPEDIENTE ASIGNADO: Nº ${fileToAssign.number}`;
            const emailHtml = `
              <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
                <div style="text-align: center; margin-bottom: 24px;">
                  <h1 style="color: #0f172a; font-size: 22px; font-weight: 900; margin: 0; text-transform: uppercase; letter-spacing: -0.5px;">UNSAAC - PANEL DE ADMISIÓN</h1>
                  <span style="color: #64748b; font-size: 11px; font-weight: bold; text-transform: uppercase; tracking-widest: 1px; display: inline-block; margin-top: 4px;">Notificación de Asignación</span>
                </div>
                
                <p style="color: #334155; font-size: 14px; line-height: 1.6; margin-top: 0;">Estimado(a) <strong>${op.name}</strong>,</p>
                <p style="color: #334155; font-size: 14px; line-height: 1.6;">Se le ha asignado el siguiente expediente entrante para su atención o conocimiento:</p>
                
                <div style="background-color: #f8fafc; border-left: 4px solid #f97316; padding: 20px; margin: 24px 0; border-radius: 8px; border-top: 1px solid #f1f5f9; border-right: 1px solid #f1f5f9; border-bottom: 1px solid #f1f5f9;">
                  <p style="margin: 0 0 12px 0; font-size: 11px; color: #64748b; text-transform: uppercase; font-weight: 900; tracking-widest: 1px;">Detalles de la Ficha</p>
                  <table style="width: 100%; border-collapse: collapse; font-size: 14px; color: #0f172a;">
                    <tr>
                      <td style="padding: 6px 0; font-weight: bold; width: 140px; color: #64748b;">Nº Expediente:</td>
                      <td style="padding: 6px 0; font-family: monospace; font-weight: bold; font-size: 15px;">${fileToAssign.number}</td>
                    </tr>
                    <tr>
                      <td style="padding: 6px 0; font-weight: bold; color: #64748b;">Asunto:</td>
                      <td style="padding: 6px 0; font-weight: bold; text-transform: uppercase;">${fileToAssign.subject}</td>
                    </tr>
                    <tr>
                      <td style="padding: 6px 0; font-weight: bold; color: #64748b;">Tipo de Asignación:</td>
                      <td style="padding: 6px 0;">
                        <span style="background-color: ${assignmentType === 'info' ? '#ecfdf5' : '#fff7ed'}; color: ${assignmentType === 'info' ? '#047857' : '#c2410c'}; padding: 4px 10px; border-radius: 9999px; font-size: 11px; font-weight: 900; text-transform: uppercase; border: 1px solid ${assignmentType === 'info' ? '#a7f3d0' : '#ffedd5'};">${typeLabel}</span>
                      </td>
                    </tr>
                  </table>
                  ${assignmentNotes ? `
                  <div style="margin-top: 16px; padding-top: 16px; border-top: 1px dashed #e2e8f0;">
                    <p style="margin: 0 0 8px 0; font-size: 11px; color: #64748b; text-transform: uppercase; font-weight: 900; tracking-widest: 1px;">Notas del Administrador</p>
                    <p style="margin: 0; font-style: italic; background-color: #ffffff; padding: 12px; border-radius: 8px; border: 1px solid #e2e8f0; font-size: 13px; color: #334155; line-height: 1.5;">${assignmentNotes}</p>
                  </div>` : ''}
                </div>
                
                <div style="margin: 24px 0; padding: 16px; background-color: #eff6ff; border: 1px solid #bfdbfe; border-radius: 12px;">
                  <h4 style="margin: 0 0 6px 0; color: #1e40af; font-size: 13px; font-weight: bold; text-transform: uppercase; tracking-widest: 0.5px;">Documentos de Referencia Oficiales</h4>
                  <p style="margin: 0 0 12px 0; font-size: 13px; color: #1e3a8a; line-height: 1.4;">Los documentos y antecedentes de este trámite se encuentran cargados en la plataforma PLADDES (Trámite Documentario UNSAAC):</p>
                  <div style="text-align: center;">
                    <a href="https://tramite.unsaac.edu.pe/login" target="_blank" style="background-color: #2563eb; color: #ffffff; padding: 10px 20px; border-radius: 8px; text-decoration: none; font-size: 12px; font-weight: bold; display: inline-block; border: 1px solid #1d4ed8; box-shadow: 0 2px 4px rgba(37,99,235,0.2);">IR A PLADDES (Trámite Documentario)</a>
                  </div>
                </div>

                <div style="text-align: center; margin: 24px 0 0 0;">
                  <a href="${window.location.origin.includes('localhost') && import.meta.env.VITE_API_URL ? import.meta.env.VITE_API_URL : window.location.origin}/incoming?filter=Asignados%20a%20M%C3%AD" target="_blank" style="background-color: #0f172a; color: #ffffff; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-size: 12px; font-weight: bold; display: inline-block; box-shadow: 0 4px 6px rgba(15,23,42,0.15);">Revisar en Consola de Admisión</a>
                </div>
                
                <hr style="border: 0; border-top: 1px solid #f1f5f9; margin: 28px 0 20px 0;" />
                <p style="color: #94a3b8; font-size: 11px; text-align: center; margin: 0;">Este correo es de carácter informativo. Por favor, no responda directamente a este mensaje.</p>
              </div>
            `;
            
            await fetch('/api/send-email', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                to: targetEmail,
                subject: emailSubject,
                html: emailHtml
              })
            });
          }
        }
      }

      if (notify) notify(`Expediente asignado correctamente y correo enviado.`, 'success');
      setIsAssignModalOpen(false);
      setFileToAssign(null);
      setSelectedOperatorId('');
      setAssignmentNotes('');
      fetchFiles();
    } catch (err: any) {
      console.error("Error assigning file:", err);
      if (notify) notify(`Error al asignar expediente: ${err.message}`, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCompleteAssignment = async (file: GroupedIncomingFile) => {
    try {
      setLoading(true);
      const { error } = await supabase
        .from('expedientes')
        .update({
          assignment_status: 'completed'
        })
        .eq('number', file.number);
        
      if (error) throw error;
      if (notify) notify(`Asignación completada correctamente.`, 'success');
      fetchFiles();
    } catch (err: any) {
      console.error("Error completing assignment:", err);
      if (notify) notify(`Error al completar asignación: ${err.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleCloseRegistrationModal = () => {
    setIsModalOpen(false);
    setNewNumber('');
    setNewSubject('');
    setMatchedOutgoingFile(null);
    setMatchedAssignment(null);
    setMatchedResignation(null);
    setConcludeResignationOnSave(false);
    setMatchedReservationBatch(null);
    setMatchedReservationCount(null);
    setConcludeReservationOnSave(false);
    setUpdateOutgoingStatus(false);
    autoOpenedResignationExpRef.current = '';
    autoOpenedReservationExpRef.current = '';
  };

  const openConcludeFromRegistration = () => {
    if (!matchedResignation || matchedResignation.status !== 'Pendiente Resolución') return;
    setConcludeModalState({
      isOpen: true,
      resignation: matchedResignation,
      mode: 'from-registration',
      tableFile: null,
      initialResNumber: extractResolutionHint(newSubject),
      outgoingFileId: matchedOutgoingFile?.id
    });
  };

  const openConcludeFromTableRow = (file: GroupedIncomingFile) => {
    if (!file.pendingResignation) return;
    setConcludeModalState({
      isOpen: true,
      resignation: file.pendingResignation,
      mode: 'from-table',
      tableFile: file,
      initialResNumber: extractResolutionHint(file.subject),
      outgoingFileId: file.outgoingDoc?.id
    });
  };

  const handleConcludedFromIncoming = async (result: ConcludeResignationResult) => {
    if (concludeModalState.mode === 'from-registration') {
      const cleanNum = newNumber.trim();
      if (cleanNum) {
        const { data: existingPending } = await supabase
          .from('expedientes')
          .select('id')
          .eq('number', cleanNum)
          .eq('assignment_status', 'pending');

        if (existingPending && existingPending.length > 0) {
          await supabase
            .from('expedientes')
            .update({ assignment_status: 'completed' })
            .eq('number', cleanNum)
            .eq('assignment_status', 'pending');

          await supabase.from('tramite_seguimiento').insert([{
            action_type: 'Asignación',
            description: `Asignación de operador finalizada automáticamente al concluir la renuncia del expediente Nº ${cleanNum}.`,
            user_name: user.name
          }]);
        }

        const typedSubject = newSubject.trim().toUpperCase();
        const autoSubject = `RESOLUCIÓN DE RENUNCIA: ${result.resolutionNumber} - ${result.resignation.student_name}`.toUpperCase();

        const { error: insertErr } = await supabase.from('expedientes').insert([{
          number: cleanNum,
          subject: typedSubject || autoSubject,
          status: 'Atendido',
          created_by: user.id
        }]);
        if (insertErr) throw insertErr;

        // Marcar también cualquier ingreso previo del mismo expediente como Atendido
        await supabase
          .from('expedientes')
          .update({ status: 'Atendido' })
          .eq('number', cleanNum)
          .eq('status', 'Pendiente');

        if (matchedOutgoingFile?.id) {
          await supabase
            .from('expedientes_salida')
            .update({ status: 'Finalizado' })
            .eq('id', matchedOutgoingFile.id);

          await supabase.from('tramite_seguimiento').insert([{
            expediente_id: matchedOutgoingFile.id,
            action_type: 'Estado',
            description: `Se recibió ${result.resolutionNumber} y se concluyó directamente el trámite de renuncia de ${result.resignation.student_name}.`,
            user_name: user.name
          }]);
        } else {
          await supabase
            .from('expedientes_salida')
            .update({ status: 'Finalizado' })
            .eq('ref_number', cleanNum)
            .neq('status', 'Finalizado');
        }
      }

      setConcludeModalState({
        isOpen: false,
        resignation: null,
        mode: 'from-registration',
        tableFile: null,
        initialResNumber: '',
        outgoingFileId: undefined
      });
      handleCloseRegistrationModal();
      fetchFiles();
      if (notify) {
        notify(
          `Expediente Nº ${cleanNum} registrado y renuncia de ${result.resignation.student_name} concluida con ${result.resolutionNumber}.`,
          'success'
        );
      }
      return;
    }

    // Modo 'from-table': concluir renuncia desde un expediente entrante ya registrado en la tabla
    const targetFile = concludeModalState.tableFile;
    if (targetFile) {
      await supabase
        .from('expedientes')
        .update({ status: 'Atendido', assignment_status: targetFile.assigned_to ? 'completed' : targetFile.assignment_status })
        .eq('number', targetFile.number);

      if (targetFile.outgoingDoc?.id) {
        await supabase
          .from('expedientes_salida')
          .update({ status: 'Finalizado' })
          .eq('id', targetFile.outgoingDoc.id);

        await supabase.from('tramite_seguimiento').insert([{
          expediente_id: targetFile.outgoingDoc.id,
          action_type: 'Estado',
          description: `Se registró ${result.resolutionNumber} y se concluyó el trámite de renuncia de ${result.resignation.student_name}.`,
          user_name: user.name
        }]);
      } else {
        await supabase
          .from('expedientes_salida')
          .update({ status: 'Finalizado' })
          .eq('ref_number', targetFile.number)
          .neq('status', 'Finalizado');
      }
    }

    setConcludeModalState({
      isOpen: false,
      resignation: null,
      mode: 'from-registration',
      tableFile: null,
      initialResNumber: '',
      outgoingFileId: undefined
    });
    fetchFiles();
    if (notify) {
      notify(
        `Renuncia de ${result.resignation.student_name} concluida con éxito (${result.resolutionNumber}).`,
        'success'
      );
    }
  };

  const openConcludeReservationFromRegistration = () => {
    if (!matchedReservationBatch || matchedReservationBatch.status === 'Finalizado') return;
    setConcludeReservationModalState({
      isOpen: true,
      batch: matchedReservationBatch,
      studentCount: matchedReservationCount,
      mode: 'from-registration',
      tableFile: null,
      initialResNumber: extractResolutionHint(newSubject),
      outgoingFileId: matchedOutgoingFile?.id
    });
  };

  const openConcludeReservationFromTableRow = async (file: GroupedIncomingFile) => {
    if (!file.pendingReservationBatch) return;
    const batch = file.pendingReservationBatch;
    setConcludeReservationModalState({
      isOpen: true,
      batch,
      studentCount: null,
      mode: 'from-table',
      tableFile: file,
      initialResNumber: extractResolutionHint(file.subject),
      outgoingFileId: file.outgoingDoc?.id
    });
    try {
      const { count } = await supabase
        .from('reserva_vacantes_detalles')
        .select('id', { count: 'exact', head: true })
        .eq('batch_id', batch.id);
      if (typeof count === 'number') {
        setConcludeReservationModalState(prev =>
          prev.isOpen && prev.batch?.id === batch.id ? { ...prev, studentCount: count } : prev
        );
      }
    } catch {
      // ignore count lookup error
    }
  };

  const handleReservationConcludedFromIncoming = async (result: ConcludeReservationResult) => {
    if (concludeReservationModalState.mode === 'from-registration') {
      const cleanNum = newNumber.trim();
      if (cleanNum) {
        const { data: existingPending } = await supabase
          .from('expedientes')
          .select('id')
          .eq('number', cleanNum)
          .eq('assignment_status', 'pending');

        if (existingPending && existingPending.length > 0) {
          await supabase
            .from('expedientes')
            .update({ assignment_status: 'completed' })
            .eq('number', cleanNum)
            .eq('assignment_status', 'pending');

          await supabase.from('tramite_seguimiento').insert([{
            action_type: 'Asignación',
            description: `Asignación de operador finalizada automáticamente al concluir el bloque de reserva del expediente Nº ${cleanNum}.`,
            user_name: user.name
          }]);
        }

        const typedSubject = newSubject.trim().toUpperCase();
        const autoSubject = `RESOLUCIÓN DE RESERVA DE VACANTE: ${result.resolutionNumber} (${result.batch.report_code})`.toUpperCase();

        const { error: insertErr } = await supabase.from('expedientes').insert([{
          number: cleanNum,
          subject: typedSubject || autoSubject,
          status: 'Atendido',
          created_by: user.id
        }]);
        if (insertErr) throw insertErr;

        await supabase
          .from('expedientes')
          .update({ status: 'Atendido' })
          .eq('number', cleanNum)
          .eq('status', 'Pendiente');

        if (matchedOutgoingFile?.id) {
          await supabase
            .from('expedientes_salida')
            .update({ status: 'Finalizado' })
            .eq('id', matchedOutgoingFile.id);

          await supabase.from('tramite_seguimiento').insert([{
            expediente_id: matchedOutgoingFile.id,
            action_type: 'Estado',
            description: `Se recibió ${result.resolutionNumber} y se concluyó directamente el bloque de Reserva de Vacante (${result.batch.report_code}).`,
            user_name: user.name
          }]);
        }

        await supabase
          .from('expedientes_salida')
          .update({ status: 'Finalizado' })
          .eq('ref_number', cleanNum)
          .eq('status', 'Pendiente');
      }

      setConcludeReservationModalState({
        isOpen: false,
        batch: null,
        studentCount: null,
        mode: 'from-registration',
        tableFile: null,
        initialResNumber: '',
        outgoingFileId: undefined
      });
      handleCloseRegistrationModal();
      fetchFiles();
      if (notify) {
        notify(
          `Expediente Nº ${cleanNum} registrado y bloque de reserva (${result.batch.report_code}) concluido con ${result.resolutionNumber}.`,
          'success'
        );
      }
      return;
    }

    // Modo 'from-table': concluir bloque de reserva desde un expediente entrante ya registrado en la tabla
    const targetFile = concludeReservationModalState.tableFile;
    if (targetFile) {
      await supabase
        .from('expedientes')
        .update({ status: 'Atendido', assignment_status: targetFile.assigned_to ? 'completed' : targetFile.assignment_status })
        .eq('number', targetFile.number);

      if (targetFile.outgoingDoc?.id) {
        await supabase
          .from('expedientes_salida')
          .update({ status: 'Finalizado' })
          .eq('id', targetFile.outgoingDoc.id);

        await supabase.from('tramite_seguimiento').insert([{
          expediente_id: targetFile.outgoingDoc.id,
          action_type: 'Estado',
          description: `Se registró ${result.resolutionNumber} y se concluyó el bloque de Reserva de Vacante (${result.batch.report_code}).`,
          user_name: user.name
        }]);
      }

      await supabase
        .from('expedientes_salida')
        .update({ status: 'Finalizado' })
        .eq('ref_number', targetFile.number)
        .eq('status', 'Pendiente');
    }

    setConcludeReservationModalState({
      isOpen: false,
      batch: null,
      studentCount: null,
      mode: 'from-registration',
      tableFile: null,
      initialResNumber: '',
      outgoingFileId: undefined
    });
    fetchFiles();
    if (notify) {
      notify(
        `Bloque de Reserva de Vacante (${result.batch.report_code}) concluido con éxito (${result.resolutionNumber}).`,
        'success'
      );
    }
  };

  const handleSaveIndividual = async () => {
    if (!newNumber.trim()) return;

    // Si es un retorno de renuncia pendiente y está marcada la opción de concluir, abrir el modal de Concluir Renuncia
    if (matchedResignation?.status === 'Pendiente Resolución' && concludeResignationOnSave) {
      openConcludeFromRegistration();
      return;
    }

    // Si es un retorno de bloque de Reserva de Vacante en trámite y está marcada la opción de concluir, abrir Adjuntar Resolución
    if (matchedReservationBatch && matchedReservationBatch.status !== 'Finalizado' && concludeReservationOnSave) {
      openConcludeReservationFromRegistration();
      return;
    }

    if (!newSubject.trim()) return;
    setIsSubmitting(true);
    try {
      // Detect and auto-complete pending assignments for this number
      const { data: existingPending } = await supabase
        .from('expedientes')
        .select('id')
        .eq('number', newNumber.trim())
        .eq('assignment_status', 'pending');

      if (existingPending && existingPending.length > 0) {
        await supabase
          .from('expedientes')
          .update({ assignment_status: 'completed' })
          .eq('number', newNumber.trim())
          .eq('assignment_status', 'pending');
          
        await supabase.from('tramite_seguimiento').insert([{
          action_type: 'Asignación',
          description: `Asignación de operador finalizada automáticamente al registrar el reingreso del expediente Nº ${newNumber.trim()}.`,
          user_name: user.name
        }]);
      }

      // SIEMPRE INSERTAR NUEVO REGISTRO para mantener historial
      const { error } = await supabase.from('expedientes').insert([{
        number: newNumber.trim(),
        subject: newSubject.trim().toUpperCase(),
        status: 'Pendiente',
        created_by: user.id
      }]);
      
      if (error) throw error;

      if (matchedOutgoingFile && updateOutgoingStatus) {
          await supabase.from('expedientes_salida').update({ status: 'Finalizado' }).eq('id', matchedOutgoingFile.id);
          await supabase.from('tramite_seguimiento').insert([{
              expediente_id: matchedOutgoingFile.id,
              action_type: 'Estado',
              description: `Se recibió respuesta y se cambió el estado a Finalizado.`,
              user_name: user.name
          }]);
      }

      if (notify) notify("Expediente registrado correctamente");

      handleCloseRegistrationModal();
      fetchFiles();
    } catch (err: any) {
      if (notify) notify(err.message, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdateFile = async () => {
    if (!editingFile || !editingFile.number.trim() || !editingFile.subject.trim()) return;
    setIsSubmitting(true);
    try {
      const idsToUpdate = editingFile.history.map(h => h.id);
      const { error } = await supabase
        .from('expedientes')
        .update({
          number: editingFile.number.trim(),
          subject: editingFile.subject.trim().toUpperCase()
        })
        .in('id', idsToUpdate);
      
      if (error) throw error;
      if (notify) notify("Expediente actualizado correctamente");
      setIsEditModalOpen(false);
      setEditingFile(null);
      fetchFiles();
    } catch (err: any) {
      if (notify) notify(`Error al actualizar: ${err.message}`, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteFile = async (file: GroupedIncomingFile) => {
    if (!window.confirm('¿Está seguro de eliminar este expediente y todo su historial? Esta acción no se puede deshacer.')) return;
    try {
      const idsToDelete = file.history.map(h => h.id);
      const { error } = await supabase.from('expedientes').delete().in('id', idsToDelete);
      if (error) throw error;
      if (notify) notify("Expediente eliminado correctamente");
      fetchFiles();
    } catch (err: any) {
      if (notify) notify(`Error al eliminar: ${err.message}`, 'error');
    }
  };

  const handleRegisterOutgoing = async () => {
      if (!outgoingDocNumber.trim() || !outgoingSubject.trim() || !fileToAttend) return;
      setIsSubmitting(true);
      try {
          let publicUrl = outgoingDriveUrl.trim();
          
          if (outgoingFile) {
              const sanitizedName = outgoingFile.name.replace(/[^a-zA-Z0-9.]/g, '_');
              const cleanDoc = outgoingDocNumber.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
              const driveName = `${outgoingDocType}_${cleanDoc}_${Date.now()}.pdf`;
              const uploadRes = await uploadPdfToStorageWithDrivePriority(supabase, outgoingFile, {
                  driveFileName: driveName,
                  supabasePath: `salidas/${Date.now()}-${sanitizedName}`
              });
              publicUrl = uploadRes.url;
              if (uploadRes.source === 'supabase' && uploadRes.driveError) {
                  notify?.(`Salida guardada en respaldo porque Drive falló (${uploadRes.driveError})`, 'warning');
              }
          }

          const cleanOutgoingDest = outgoingDestination.trim().toUpperCase();
          if (cleanOutgoingDest && !DEFAULT_DESTINATIONS.includes(cleanOutgoingDest)) {
            saveCustomOutgoingDestination(cleanOutgoingDest);
            setOutgoingDestinationSuggestions(prev =>
              buildOutgoingDestinationsCatalog(DEFAULT_DESTINATIONS, [...prev, cleanOutgoingDest])
            );
          }

          // 1. Register Outgoing
          const outgoingInsertPayload: Record<string, any> = {
              doc_type: outgoingDocType,
              doc_number: outgoingDocNumber.trim(),
              ref_number: outgoingRefNumber.trim(),
              subject: outgoingSubject.trim().toUpperCase(),
              destination: cleanOutgoingDest,
              status: 'Pendiente',
              pdf_url: publicUrl
          };
          if (user?.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.id)) {
              outgoingInsertPayload.created_by = user.id;
          }
          const { error } = await supabase.from('expedientes_salida').insert([outgoingInsertPayload]);
          if (error) throw error;

          // Registrar en auditoría la salida manual
          try {
            await logOutgoingAction(
              'Registro',
              outgoingDocType,
              outgoingDocNumber.trim(),
              outgoingDestination.trim().toUpperCase(),
              Boolean(publicUrl),
              outgoingFile?.name
            );
          } catch (e) {}

          // 2. Update Incoming Status
          await handleStatusChange(fileToAttend.id, 'Atendido');
          
          if (notify) notify("Salida registrada y expediente atendido.");
          setIsOutgoingModalOpen(false);
          
      } catch (err: any) {
          if (notify) notify(err.message, 'error');
      } finally {
          setIsSubmitting(false);
      }
  };

  const openAttendWizard = async (file: IncomingFile) => {
      const groupedFile = file as GroupedIncomingFile;
      if (
        groupedFile.pendingResignation &&
        /RESOLUCI[ÓO]N|\bVRAC\b/i.test(file.subject || '')
      ) {
        openConcludeFromTableRow(groupedFile);
        return;
      }
      if (
        groupedFile.pendingReservationBatch &&
        /RESOLUCI[ÓO]N|\bVRAC\b/i.test(file.subject || '')
      ) {
        openConcludeReservationFromTableRow(groupedFile);
        return;
      }

      setFileToAttend(file);
      setAttendStep(1);
      
      // Reset General Flow
      setCandidates([]);
      setStudentQuery('');
      setSelectedStudent(null);
      setSelectedTemplate(null);
      setManualValues({});
      setDetectedVariables([]);
      setConstanciaMode('digital');
      setMatchingAdmissions([]);
      setSelectedAdmissionIds([]);
      setIsLoadingAdmissions(false);
      setCustomSearchAdmissionTerm('');
      setShowExtraSearch(false);
      
      // Reset Payment Flow
      setPaymentCandidates([]);
      setPaymentQuery('');
      setSelectedPayment(null);
      setTargetExam('');

      // Determinar flujo recurrente (por asunto oficial o palabras clave)
      const subjectUpper = file.subject.toUpperCase();
      const isRecurrent = COMMON_SUBJECTS.some(s => subjectUpper.includes(s)) ||
                          RECURRENT_KEYWORDS.some(k => subjectUpper.includes(k));
      const isPayment = subjectUpper.includes('DEVOLUCIÓN') || subjectUpper.includes('TRANSFERENCIA') || subjectUpper.includes('DEVOLUCION');

      if (isRecurrent) {
          if (!isPayment) {
              // Cargar plantillas y auto-seleccionar
              try {
                const { data } = await supabase.from('templates').select('*').order('created_at', { ascending: false });
                const loadedTemplates = (data || []).filter(
                  (t: any) => t.category !== 'system_config' && t.category !== 'campus_map'
                );
                setTemplates(loadedTemplates);
                
                // Auto-selección inteligente por coincidencia o similitud
                let match = loadedTemplates.find(t => 
                    subjectUpper.includes(t.name.toUpperCase()) || 
                    t.name.toUpperCase().includes(subjectUpper)
                );
                if (!match) {
                    if (subjectUpper.includes('RENUNCIA')) {
                        match = loadedTemplates.find(t => t.name.toUpperCase().includes('RENUNCIA'));
                    } else if (subjectUpper.includes('RECTIF') && subjectUpper.includes('JUDICIAL')) {
                        match = loadedTemplates.find(t => t.name.toUpperCase().includes('JUDICIAL'));
                    } else if (subjectUpper.includes('RECTIF')) {
                        match = loadedTemplates.find(t => t.name.toUpperCase().includes('RECTIF'));
                    } else if (subjectUpper.includes('INCLUSI')) {
                        match = loadedTemplates.find(t => t.name.toUpperCase().includes('INCLUSI'));
                    } else if (subjectUpper.includes('CONSTANCIA')) {
                        match = loadedTemplates.find(t => t.name.toUpperCase().includes('CONSTANCIA'));
                    } else if (subjectUpper.includes('ESTUDIANTE') || subjectUpper.includes('INFORME ESTUDIANTE')) {
                        match = loadedTemplates.find(t => t.name.toUpperCase().includes('INFORME ESTUDIANTE') || t.name.toUpperCase().includes('ESTUDIANTE'));
                    }
                }
                if (match) setSelectedTemplate(match);
                
              } catch (err) {
                console.error("Error al cargar plantillas", err);
              }
          }
          setIsAttendModalOpen(true);
      } else {
          // Flujo "Otros" -> Registrar Salida
          setOutgoingDocType('Oficio');
          setOutgoingDocNumber('');
          setOutgoingRefNumber(file.number);
          setOutgoingSubject(`RESPUESTA A: ${file.subject}`);
          setOutgoingDestination('');
          setIsCustomOutgoingDestination(false);
          setOutgoingDriveUrl('');
          setOutgoingFile(null);
          setIsOutgoingModalOpen(true);
      }
  };

  const handleSearchStudent = async () => {
      if (!studentQuery.trim()) return;
      const { data } = await supabase.from('participantes').select('*').or(`CODPOSTULANTE.eq.${studentQuery},NOMBRE.ilike.%${studentQuery}%`).limit(10);
      setCandidates(data || []);
  };

  const handleUpdateStudent = async () => {
    if (!selectedStudent || !editedStudentName.trim()) return;
    setIsSubmitting(true);
    try {
      const { error } = await supabase
        .from('participantes')
        .update({ NOMBRE: editedStudentName.toUpperCase() })
        .eq('id', selectedStudent.id);
      
      if (error) throw error;
      
      const updatedStudent = { ...selectedStudent, NOMBRE: editedStudentName.toUpperCase() };
      setSelectedStudent(updatedStudent);
      setCandidates(prev => prev.map(c => c.id === selectedStudent.id ? updatedStudent : c));
      setIsEditingStudent(false);
      if (notify) notify('Datos del estudiante actualizados correctamente.');
    } catch (err: any) {
      if (notify) notify('Error al actualizar: ' + err.message, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSearchPayment = async () => {
      if (!paymentQuery.trim()) return;
      const { data } = await supabase.from('padron_pagos').select('*')
        .or(`dni.eq.${paymentQuery},student_name.ilike.%${paymentQuery}%`)
        .limit(10);
      setPaymentCandidates(data || []);
  };

  const extractReportSequence = (rawDocNumber?: string | null, rawDocType?: string | null, targetYear?: number): number | null => {
      if (!rawDocNumber) return null;
      const text = String(rawDocNumber).trim().toUpperCase();
      const year = targetYear || new Date().getFullYear();

      // Descartar documentos que pertenecen a otra numeración (REP., OFICIO, CARTA, CIRCULAR, PROVEIDO, CONSTANCIAS)
      if (/^(REP\.?\b|OFICIO\b|CARTA\b|CIRCULAR\b|PROVE[IÍ]DO\b|UNSAAC-)/.test(text)) {
          return null;
      }

      // Caso 1: Formato explícito "INFORME 139-2026", "INFORME N° 139-2026", "INFORME DE ... 139 - 2026(-DA-UNSAAC)"
      const explicitMatch = new RegExp(`INFORME(?:\\s+[A-ZÁÉÍÓÚÑ.°º]+)*?\\s*(\\d{1,5})\\s*-\\s*${year}(?:\\b|-)`).exec(text);
      if (explicitMatch) {
          const seq = parseInt(explicitMatch[1], 10);
          return !isNaN(seq) ? seq : null;
      }

      // Caso 2: Registro manual con doc_type que incluye "INFORME" y número limpio como "064 - 2026"
      if (rawDocType && String(rawDocType).toUpperCase().includes('INFORME')) {
          const numericOnlyMatch = new RegExp(`^(\\d{1,5})\\s*-\\s*${year}(?:\\b|-)`).exec(text);
          if (numericOnlyMatch) {
              const seq = parseInt(numericOnlyMatch[1], 10);
              return !isNaN(seq) ? seq : null;
          }
      }

      return null;
  };

  const getNextReportNumber = async () => {
      const currentYear = new Date().getFullYear();
      let maxSeq = 0;

      try {
          const [salidasRes, renunciasRes] = await Promise.all([
              supabase
                  .from('expedientes_salida')
                  .select('doc_type, doc_number')
                  .or(`doc_number.ilike.%INFORME%${currentYear}%,and(doc_type.ilike.%informe%,doc_number.ilike.%${currentYear}%)`)
                  .order('created_at', { ascending: false })
                  .limit(2000),
              supabase
                  .from('renuncias')
                  .select('informe_number')
                  .ilike('informe_number', `%${currentYear}%`)
                  .order('created_at', { ascending: false })
                  .limit(1000)
          ]);

          let salidasRows = salidasRes.data || [];
          if (salidasRes.error) {
              const fallbackRes = await supabase
                  .from('expedientes_salida')
                  .select('doc_type, doc_number')
                  .ilike('doc_number', `%${currentYear}%`)
                  .order('created_at', { ascending: false })
                  .limit(2000);
              salidasRows = fallbackRes.data || [];
          }

          salidasRows.forEach((item: any) => {
              const seq = extractReportSequence(item.doc_number, item.doc_type, currentYear);
              if (seq !== null && seq > maxSeq) maxSeq = seq;
          });

          (renunciasRes.data || []).forEach((item: any) => {
              const seq = extractReportSequence(item.informe_number, 'INFORME', currentYear);
              if (seq !== null && seq > maxSeq) maxSeq = seq;
          });
      } catch (err) {
          console.error('Error al calcular correlativo de informe:', err);
      }

      return `INFORME ${(maxSeq + 1).toString().padStart(3, '0')}-${currentYear}`;
  };

  const searchPriorAdmissions = async (student: Participant) => {
      if (!student) return;
      setIsLoadingAdmissions(true);
      try {
          const list: MatchingAdmission[] = [];
          const addedIds = new Set<string>();

          // 1. Siempre incluir el registro actual atendido
          list.push({
              id: student.id,
              NOMBRE: student.NOMBRE,
              CARRERA: student.CARRERA,
              MODALIDAD: student.MODALIDAD,
              SEMESTRE: student.SEMESTRE,
              ANIO: student.ANIO,
              CODPOSTULANTE: student.CODPOSTULANTE,
              isCurrent: true,
              matchReason: 'Expediente en atención'
          });
          addedIds.add(student.id);

          // 2. Buscar por coincidencia del nombre original en 'participantes'
          if (student.NOMBRE && student.NOMBRE.trim()) {
              const { data: byName } = await supabase
                  .from('participantes')
                  .select('id, NOMBRE, CARRERA, MODALIDAD, SEMESTRE, ANIO, CODPOSTULANTE')
                  .ilike('NOMBRE', student.NOMBRE.trim())
                  .limit(30);

              (byName || []).forEach((row: any) => {
                  if (!addedIds.has(row.id)) {
                      addedIds.add(row.id);
                      list.push({
                          id: row.id,
                          NOMBRE: row.NOMBRE,
                          CARRERA: row.CARRERA,
                          MODALIDAD: row.MODALIDAD,
                          SEMESTRE: row.SEMESTRE,
                          ANIO: row.ANIO,
                          CODPOSTULANTE: row.CODPOSTULANTE,
                          isCurrent: false,
                          matchReason: 'Mismo nombre registrado'
                      });
                  }
              });
          }

          // 3. Si CODPOSTULANTE es un DNI de 8 dígitos válido, buscar también por DNI
          const isStrictDni = /^\d{8}$/.test(String(student.CODPOSTULANTE || '').trim());
          if (isStrictDni) {
              const { data: byDni } = await supabase
                  .from('participantes')
                  .select('id, NOMBRE, CARRERA, MODALIDAD, SEMESTRE, ANIO, CODPOSTULANTE')
                  .eq('CODPOSTULANTE', String(student.CODPOSTULANTE).trim())
                  .limit(30);

              (byDni || []).forEach((row: any) => {
                  if (!addedIds.has(row.id)) {
                      addedIds.add(row.id);
                      list.push({
                          id: row.id,
                          NOMBRE: row.NOMBRE,
                          CARRERA: row.CARRERA,
                          MODALIDAD: row.MODALIDAD,
                          SEMESTRE: row.SEMESTRE,
                          ANIO: row.ANIO,
                          CODPOSTULANTE: row.CODPOSTULANTE,
                          isCurrent: false,
                          matchReason: 'Mismo DNI (8 dígitos)'
                      });
                  }
              });
          }

          setMatchingAdmissions(list);
          // Por defecto marcar todos para rectificación
          setSelectedAdmissionIds(list.map(item => item.id));
      } catch (err) {
          console.error('Error buscando admisiones para rectificación:', err);
      } finally {
          setIsLoadingAdmissions(false);
      }
  };

  const handleManualSearchAdmissions = async () => {
      if (!customSearchAdmissionTerm.trim()) return;
      const term = customSearchAdmissionTerm.trim();
      setIsLoadingAdmissions(true);
      try {
          const isDni = /^\d{8}$/.test(term);
          let query = supabase.from('participantes').select('id, NOMBRE, CARRERA, MODALIDAD, SEMESTRE, ANIO, CODPOSTULANTE');
          if (isDni) {
              query = query.eq('CODPOSTULANTE', term);
          } else {
              query = query.or(`NOMBRE.ilike.%${term}%,CODPOSTULANTE.eq.${term}`);
          }
          const { data } = await query.limit(20);
          if (data && data.length > 0) {
              setMatchingAdmissions(prev => {
                  const existingIds = new Set(prev.map(p => p.id));
                  const newItems: MatchingAdmission[] = [];
                  data.forEach((row: any) => {
                      if (!existingIds.has(row.id)) {
                          existingIds.add(row.id);
                          newItems.push({
                              id: row.id,
                              NOMBRE: row.NOMBRE,
                              CARRERA: row.CARRERA,
                              MODALIDAD: row.MODALIDAD,
                              SEMESTRE: row.SEMESTRE,
                              ANIO: row.ANIO,
                              CODPOSTULANTE: row.CODPOSTULANTE,
                              isCurrent: row.id === selectedStudent?.id,
                              matchReason: 'Búsqueda manual'
                          });
                      }
                  });
                  const combined = [...prev, ...newItems];
                  setSelectedAdmissionIds(prevSel => [
                      ...prevSel,
                      ...newItems.map(item => item.id)
                  ]);
                  return combined;
              });
              setCustomSearchAdmissionTerm('');
              if (notify) notify(`Se añadieron ${data.length} registro(s) a la lista.`, 'info');
          } else {
              if (notify) notify('No se encontraron ingresos con ese criterio.', 'info');
          }
      } catch (err: any) {
          console.error('Error en búsqueda manual de admisiones:', err);
          if (notify) notify('Error al buscar ingresos: ' + err.message, 'error');
      } finally {
          setIsLoadingAdmissions(false);
      }
  };

  const toggleAdmissionSelection = (id: string) => {
      setSelectedAdmissionIds(prev =>
          prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
      );
  };

  const selectAllAdmissions = () => {
      setSelectedAdmissionIds(matchingAdmissions.map(item => item.id));
  };

  const deselectAllAdmissions = () => {
      setSelectedAdmissionIds([]);
  };

  const prepareManualDataStep = async () => {
      if (!selectedTemplate) return;
      
      // Detect variables in template
      const regex = /{{(.*?)}}/g;
      const matches = selectedTemplate.content.match(regex);
      const uniqueVars = matches ? Array.from(new Set(matches.map(m => m.replace(/{{|}}/g, '').trim()))) : [];
      
      // Filter out known system variables (no deben pedirse en el formulario manual)
      const systemVars = [
          'nombres', 'apellidos', 'dni', 'codigo', 'escuela', 'modalidad', 'nota', 'omerito', 
          'fecha_ingreso', 'anio', 'semestre', 'fecha_actual', 'FECHA_ACTUAL', 'EXP', 
          'NOMBRE', 'CARRERA', 'MODALIDAD', 'CODIGO', 'fecha', 'FECHA',
          'CODPOSTULANTE', 'codpostulante',
          'ASUNTO', 'asunto',
          'usuario_iniciales', 'USUARIO_INICIALES', 'usuario', 'USUARIO',
          'codigo_qr', 'CODIGO_QR', 'qr', 'QR'
      ];
      // Las variables de usuario y QR nunca deben solicitarse al usuario como campos manuales
      const manualVars = uniqueVars.filter((v: string) => !systemVars.includes(v));

      const isRect = isRectificationTemplate(selectedTemplate?.name, fileToAttend?.subject);

      // Si es plantilla o trámite de rectificación e inclusión, asegurar que NOMBRECORRE esté presente
      if (isRect && !manualVars.includes('NOMBRECORRE')) {
          manualVars.push('NOMBRECORRE');
      }
      
      setDetectedVariables(manualVars);

      // Pre-fill logic
      const preFilledValues: Record<string, string> = {};
      
      if (manualVars.includes('INFORME')) {
          preFilledValues['INFORME'] = await getNextReportNumber();
      }
      
      if ((manualVars.includes('NOMBRECORRE') || isRect) && selectedStudent) {
          preFilledValues['NOMBRECORRE'] = selectedStudent.NOMBRE;
      }

      // Pre-fill Authorities from Actas de Sesiones
      let loadedAuths = authorities;
      if (loadedAuths.length === 0) {
        loadedAuths = await fetchAuthorities();
      }

      const hasAuthorityVar = manualVars.some(v => 
        ['AUTORIDAD_NOMBRE', 'AUTORIDAD_CARGO', 'A_NOMBRE', 'A_CARGO', 'AUTORIDAD'].includes(v as string)
      );

      if (hasAuthorityVar && loadedAuths.length > 0) {
        const defaultAuth = loadedAuths.find(a => a.nombre.includes('LAVILLA')) || loadedAuths[0];
        if (defaultAuth) {
          setSelectedAuthorityId(defaultAuth.id);
          if (manualVars.includes('AUTORIDAD_NOMBRE')) preFilledValues['AUTORIDAD_NOMBRE'] = defaultAuth.formattedName;
          if (manualVars.includes('AUTORIDAD_CARGO')) preFilledValues['AUTORIDAD_CARGO'] = defaultAuth.formattedCargo;
          if (manualVars.includes('A_NOMBRE')) preFilledValues['A_NOMBRE'] = defaultAuth.formattedName;
          if (manualVars.includes('A_CARGO')) preFilledValues['A_CARGO'] = defaultAuth.formattedCargo;
        }
      }



      // Generar código y QR de verificación pública oficial si es necesario
      try {
        const vCode = generateVerificationCode('CONST');
        const qrUrl = await generateQrDataUrl(vCode);
        setQrInfo({ code: vCode, dataUrl: qrUrl });
      } catch (err) {
        console.warn('Error generando QR de constancia:', err);
      }

      setManualValues(prev => ({ ...prev, ...preFilledValues }));

      // Si es rectificación o se incluye NOMBRECORRE, buscar ingresos previos del estudiante
      if ((isRect || manualVars.includes('NOMBRECORRE')) && selectedStudent) {
        await searchPriorAdmissions(selectedStudent);
      }

      setAttendStep(4);
  };

  const getProcessedContent = () => {
      if (!selectedTemplate || !selectedStudent || !fileToAttend) return '';
      
      let content = selectedTemplate.content;
      
      const formatLongDate = (date: Date) => {
          const months = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
          return `${date.getDate()} de ${months[date.getMonth()]} de ${date.getFullYear()}`;
      };

      const dateStr = getFormattedCurrentDate(new Date());

      // Helper to format academic dates if they are in YYYY-MM-DD or similar
      const formatAcademicDate = (dateVal: string | null | undefined) => {
          if (!dateVal) return '';
          
          // Check for DD/MM/YYYY format
          const dtRegex = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
          const match = dateVal.match(dtRegex);
          if (match) {
              const [, day, month, year] = match;
              const d = new Date(parseInt(year, 10), parseInt(month, 10) - 1, parseInt(day, 10));
              if (!isNaN(d.getTime())) return formatLongDate(d);
          }

          // Check for YYYY-MM-DD format explicitly to avoid timezone shifts
          const dtRegexISO = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
          const matchISO = dateVal.match(dtRegexISO);
          if (matchISO) {
              const [, year, month, day] = matchISO;
              const d = new Date(parseInt(year, 10), parseInt(month, 10) - 1, parseInt(day, 10));
              if (!isNaN(d.getTime())) return formatLongDate(d);
          }

          const d = new Date(dateVal);
          if (isNaN(d.getTime())) return dateVal; // Return as is if not a valid date
          return formatLongDate(d);
      };

      // Extracción inteligente de iniciales del usuario emisor activo (ej: MAYTA-TTITO-WILL EDSON -> WMA)
      const userInitials = getUserInitials(user);

      // 1. System Replacements
      const systemReplacements: Record<string, string> = {
          '{{nombres}}': selectedStudent.NOMBRE,
          '{{NOMBRE}}': selectedStudent.NOMBRE,
          '{{apellidos}}': '', 
          '{{CODPOSTULANTE}}': selectedStudent.CODPOSTULANTE,
          '{{codpostulante}}': selectedStudent.CODPOSTULANTE,
          '{{dni}}': selectedStudent.CODPOSTULANTE,
          '{{codigo}}': selectedStudent.CODPOSTULANTE,
          '{{CODIGO}}': selectedStudent.CODPOSTULANTE,


          '{{escuela}}': selectedStudent.CARRERA,
          '{{CARRERA}}': selectedStudent.CARRERA,
          '{{modalidad}}': selectedStudent.MODALIDAD,
          '{{MODALIDAD}}': selectedStudent.MODALIDAD,
          '{{nota}}': selectedStudent.NOTA,
          '{{omerito}}': selectedStudent.OMERITO,
          '{{fecha_ingreso}}': formatAcademicDate(selectedStudent.FECHAINGRESO),
          '{{anio}}': selectedStudent.ANIO,
          '{{semestre}}': selectedStudent.SEMESTRE,
          '{{fecha_actual}}': dateStr,
          '{{FECHA_ACTUAL}}': dateStr,
          '{{fecha}}': dateStr,
          '{{FECHA}}': dateStr,
          '{{EXP}}': fileToAttend.number,
          '{{ASUNTO}}': fileToAttend.subject || 'INFORME ESTUDIANTE',
          '{{asunto}}': fileToAttend.subject || 'INFORME ESTUDIANTE',
          '{{usuario_iniciales}}': userInitials,
          '{{USUARIO_INICIALES}}': userInitials,
          '{{usuario}}': userInitials,
          '{{USUARIO}}': userInitials
      };

      Object.entries(systemReplacements).forEach(([key, value]) => {
          // Escape special regex characters in key (especially { and })
          const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          content = content.replace(new RegExp(escapedKey, 'g'), value || '');
      });

      // Normalizar texto legacy de usuario en plantillas antiguas
      content = content.replace(/Usuario:\s*(?:JA|JCH|DA)\b/g, `Usuario: ${userInitials}`);

      // Garantizar que cualquier fecha estática antigua (con Cusco, o variaciones de 'del / de') se actualice dinámicamente a la fecha actual de emisión
      content = content.replace(CUSCO_DATE_REGEX, `Cusco, ${dateStr}`);

      // Reemplazo de código QR de verificación institucional
      if (qrInfo?.dataUrl) {
          const qrHtml = `<div class="unsaac-qr-container" style="display: inline-flex; flex-direction: column; align-items: flex-start; text-align: left; vertical-align: middle; margin: 4px 0;">
            <img class="unsaac-qr-img" src="${qrInfo.dataUrl}" style="width: 96px; height: 96px; display: block; border: 1px solid #cbd5e1; border-radius: 4px; padding: 2px; background: white;" alt="QR Verificación" />
            <span style="font-size: 8px; color: #7b1523; font-family: monospace; font-weight: bold; margin-top: 2px;">${qrInfo.code}</span>
          </div>`;
          content = content
            .replace(/{{codigo_qr}}/gi, qrHtml)
            .replace(/{{CODIGO_QR}}/gi, qrHtml)
            .replace(/{{qr}}/gi, qrHtml);

          // Si la plantilla contenía contenedores de QR anteriores preexistentes, reemplazarlos
          if (!content.includes(qrInfo.code)) {
            content = content.replace(/<div class="unsaac-qr-container"[\s\S]*?<\/div>(?:\s*<div class="unsaac-qr-container"[\s\S]*?<\/div>)?/i, qrHtml);
          }
      }

      // 2. Manual Replacements
      Object.entries(manualValues).forEach(([key, value]) => {
          const escapedKey = `{{${key}}}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          content = content.replace(new RegExp(escapedKey, 'g'), value || '');
      });

      // Manejo específico para código de estudiante universitario (asignado por DIRA / Facultad post-ingreso)
      const studentCodeVal = (manualValues['codigo_estudi'] || manualValues['codigo_estudiante'] || manualValues['CODIGO_ESTUDIANTE'] || '').trim();
      if (studentCodeVal) {
          content = content
              .replace(/{{codigo_estudi}}/gi, studentCodeVal)
              .replace(/{{codigo_estudiante}}/gi, studentCodeVal)
              .replace(/{{CODIGO_ESTUDIANTE}}/gi, studentCodeVal);
      }

      if (manualValues['NOMBRECORRE']) {
          content = content
              .replace(/{{NOMBRE_CORRECTO}}/gi, manualValues['NOMBRECORRE'])
              .replace(/{{NOMBRE_RECTIFICADO}}/gi, manualValues['NOMBRECORRE']);
      }

      // Reemplazos de Autoridad Destinataria (Actas de Sesiones)
      if (manualValues['AUTORIDAD_NOMBRE'] || manualValues['A_NOMBRE']) {
          const authNom = manualValues['AUTORIDAD_NOMBRE'] || manualValues['A_NOMBRE'];
          content = content
              .replace(/{{AUTORIDAD_NOMBRE}}/g, authNom)
              .replace(/{{A_NOMBRE}}/g, authNom);
      }
      if (manualValues['AUTORIDAD_CARGO'] || manualValues['A_CARGO']) {
          const authCargo = manualValues['AUTORIDAD_CARGO'] || manualValues['A_CARGO'];
          content = content
              .replace(/{{AUTORIDAD_CARGO}}/g, authCargo)
              .replace(/{{A_CARGO}}/g, authCargo);
      }
      if (manualValues['ASUNTO']) {
          content = content.replace(/{{ASUNTO}}/g, manualValues['ASUNTO']);
      }

      // 3. Garantizar justificación profesional y elegante del cuerpo del documento
      content = content.replace(/text-align\s*:\s*justify/gi, 'text-align: justify; text-justify: inter-word;');

      // 4. Modalidad FÍSICO para Constancias: remover firmas digitales y ajustar texto de expedición
      if (isConstancia && constanciaMode === 'fisico') {
          // Ajustar texto: remover "virtual"
          content = content.replace(/a\s+petici[oó\u00f3\ufffd]n\s+virtual\s+de\s+la\s+parte\s+interesada/gi, 'a petición de la parte interesada');

          // Remover imágenes y anclas de firmas digitales (dejando líneas y nombres intactos para firma manuscrita y sello)
          content = content.replace(/<span[^>]*class=["'][^"']*unsaac-signature-anchor[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, '');
          content = content.replace(/<img[^>]+src=["'][^"']*(?:firma_|firma)[^"']*["'][^>]*>/gi, '');
          content = content.replace(/<img[^>]+style=["'][^"']*mix-blend-mode:\s*multiply[^"']*["'][^>]*>/gi, (match) => {
              if (match.includes('watermark') || match.includes('unsaac-qr')) return match;
              return '';
          });
      }

      return content;
  };

  const removeWhiteBackgrounds = async (element: HTMLElement) => {
      const images = element.querySelectorAll('img');
      const originalSrcs: { img: HTMLImageElement, src: string, mixBlendMode: string }[] = [];
      
      const promises = Array.from(images).map(img => {
          return new Promise<void>((resolve) => {
              if (img.style.mixBlendMode === 'multiply') {
                  const canvas = document.createElement('canvas');
                  const ctx = canvas.getContext('2d', { willReadFrequently: true });
                  const imageObj = new Image();
                  
                  if (img.src.startsWith('http')) {
                      imageObj.crossOrigin = "Anonymous";
                  }
                  
                  originalSrcs.push({ img, src: img.src, mixBlendMode: img.style.mixBlendMode });

                  imageObj.onload = () => {
                      // Usar el tamaño original de la imagen para que html2canvas no baje la resolución
                      canvas.width = imageObj.width;
                      canvas.height = imageObj.height;
                      
                      if (ctx) {
                          ctx.drawImage(imageObj, 0, 0);
                          const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                          const data = imgData.data;
                          
                          // Recorre pixel por pixel y convierte el blanco/gris claro en transparente
                          for (let i = 0; i < data.length; i += 4) {
                              const r = data[i];
                              const g = data[i + 1];
                              const b = data[i + 2];
                              const a = data[i + 3];
                              
                              if (a === 0) continue;
                              
                              if (r > 200 && g > 200 && b > 200) {
                                  data[i + 3] = 0; // Transparente
                              } else if (r > 120 && g > 120 && b > 120 && Math.abs(r-g) < 25 && Math.abs(g-b) < 25) {
                                  // Bordes suaves
                                  data[i + 3] = 255 - ((r + g + b) / 3);
                                  data[i] = 0;
                                  data[i + 1] = 0;
                                  data[i + 2] = 0;
                              }
                          }
                          ctx.putImageData(imgData, 0, 0);
                          
                          // Usar base64 e inyectarlo en el MISMO elemento img evita problemas con html2canvas y reemplazos de nodos
                          img.src = canvas.toDataURL('image/png', 1.0);
                          img.style.mixBlendMode = 'normal'; // HTML2Canvas soporta normal
                      }
                      resolve();
                  };
                  imageObj.onerror = () => {
                      console.error("No se pudo cargar la imagen para fondo transparente:", img.src);
                      resolve();
                  };
                  // Add a timestamp cache buster purely to force a clean CORS download if it got cached without CORS
                  const sep = img.src.includes('?') ? '&' : '?';
                  imageObj.src = img.src.startsWith('http') ? `${img.src}${sep}cors_bypass=${Date.now()}` : img.src;
              } else {
                  resolve();
              }
          });
      });
      await Promise.all(promises);
      
      return () => {
          // Restaurar a sus urls publicas y mixBlendMode original
          originalSrcs.forEach(({ img, src, mixBlendMode }) => {
              img.src = src;
              img.style.mixBlendMode = mixBlendMode;
          });
      };
  };

  const generatePdfBlobFromElement = async (element: HTMLElement): Promise<Blob> => {
      // 1. Esperar a que las fuentes personalizadas (Poppins, Cinzel) estén cargadas
      if (document.fonts && document.fonts.ready) {
          await document.fonts.ready;
      }

      // 2. Crear un contenedor temporal aislado en document.body para renderizado perfecto a escala 1:1 (A4)
      const tempContainer = document.createElement('div');
      tempContainer.style.position = 'fixed';
      tempContainer.style.left = '-9999px';
      tempContainer.style.top = '0';
      tempContainer.style.width = '210mm';
      tempContainer.style.height = '296.5mm';
      tempContainer.style.background = '#ffffff';
      tempContainer.style.zIndex = '-9999';
      tempContainer.style.transform = 'none';
      tempContainer.style.webkitTransform = 'none';
      tempContainer.style.zoom = '1';
      tempContainer.style.boxSizing = 'border-box';
      tempContainer.style.overflow = 'hidden';

      // 3. Clonar el elemento
      const clone = element.cloneNode(true) as HTMLElement;
      clone.style.transform = 'none';
      clone.style.webkitTransform = 'none';
      clone.style.zoom = '1';
      clone.style.margin = '0';
      clone.style.width = '210mm';
      clone.style.height = '296.5mm';
      clone.style.boxSizing = 'border-box';

      // 4. Preservar y garantizar justificación profesional y elegante en el PDF
      const sanitizeNode = (node: HTMLElement) => {
          const style = node.getAttribute('style') || '';
          if (/text-align\s*:\s*justify/i.test(style) || node.style.textAlign === 'justify') {
              node.style.textAlign = 'justify';
              (node.style as any).textJustify = 'inter-word';
          }
          node.style.letterSpacing = 'normal';
          node.style.wordSpacing = 'normal';

          const tag = node.tagName.toLowerCase();
          if (['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag)) {
              node.style.lineHeight = '1.3';
          }
      };

      sanitizeNode(clone);
      const allChildren = clone.querySelectorAll<HTMLElement>('*');
      allChildren.forEach(sanitizeNode);

      tempContainer.appendChild(clone);
      document.body.appendChild(tempContainer);

      try {
          const canvas = await html2canvas(clone, {
              scale: 2,
              useCORS: true,
              logging: false,
              backgroundColor: '#ffffff',
              width: clone.offsetWidth || 794,
              height: clone.offsetHeight || 1121,
              windowWidth: 794,
              windowHeight: 1121,
          });

          const imgData = canvas.toDataURL('image/jpeg', 0.98);
          const pdf = new jsPDF({
              orientation: 'portrait',
              unit: 'mm',
              format: 'a4'
          });

          const pdfWidth = pdf.internal.pageSize.getWidth();
          const pdfHeight = pdf.internal.pageSize.getHeight();
          pdf.addImage(imgData, 'JPEG', 0, 0, pdfWidth, pdfHeight);

          return pdf.output('blob');
      } finally {
          if (document.body.contains(tempContainer)) {
              document.body.removeChild(tempContainer);
          }
      }
  };

  const downloadDraftOnly = async () => {
      if (!fileToAttend || !previewRef.current || !selectedStudent) return;
      setIsSubmitting(true);
      let restoreDOM: (() => void) | null = null;
      try {
          const sanitizedStudentName = selectedStudent.NOMBRE.replace(/[^a-zA-Z0-9]/g, '_');
          const filename = `BORRADOR_${fileToAttend.number}_${sanitizedStudentName}.pdf`;
          
          const element = previewRef.current;
          restoreDOM = await removeWhiteBackgrounds(element);
          
          const pdfBlob = await generatePdfBlobFromElement(element);
          
          const url = window.URL.createObjectURL(pdfBlob);
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          document.body.appendChild(a);
          a.click();
          a.remove();
          
          if (notify) notify("Borrador descargado con éxito. Puede firmarlo y adjuntarlo.");
      } catch (err: any) {
          console.error(err);
          if (notify) notify("Error al descargar borrador: " + err.message, 'error');
      } finally {
          setIsSubmitting(false);
          if (restoreDOM) restoreDOM();
      }
  };

  const finalizeAndDownload = async () => {
      if (!fileToAttend || !previewRef.current || !selectedStudent) return;
      setIsSubmitting(true);
      let restoreDOM: (() => void) | null = null;
      
      try {
          const sanitizedStudentName = selectedStudent.NOMBRE.replace(/[^a-zA-Z0-9]/g, '_');
          const filename = `${fileToAttend.number}_${sanitizedStudentName}.pdf`;
          
          let finalPdfBlob: Blob;
          
          if (signedPdf) {
              finalPdfBlob = signedPdf;
          } else {
              // 1. Generate PDF Blob
              const element = previewRef.current;
              restoreDOM = await removeWhiteBackgrounds(element);
              
              finalPdfBlob = await generatePdfBlobFromElement(element);
          }

          // 2. Upload to Google Drive (with automatic Supabase Storage fallback)
          const storagePath = `salidas/${Date.now()}_${filename}`;
          const uploadRes = await uploadPdfToStorageWithDrivePriority(supabase, finalPdfBlob, {
              driveFileName: `${Date.now()}_${filename}`,
              supabasePath: storagePath
          });
          const urlData = { publicUrl: uploadRes.url };
          if (uploadRes.source === 'supabase' && uploadRes.driveError && notify) {
              notify(`Documento guardado en respaldo porque Drive falló (${uploadRes.driveError})`, 'warning');
          }

          // 3. Update Status
          await supabase.from('expedientes').update({ status: 'Atendido' }).eq('number', fileToAttend.number);

          // 4. Register in Outgoing Files
          if (isConstancia && qrInfo?.code) {
              // Registro de Emisión Oficial con código QR, iniciales y PDF vinculado
              const initials = getUserInitials(user);
              await registerDocumentEmission({
                  verificationCode: qrInfo.code,
                  documentType: selectedTemplate?.name || 'CONSTANCIA DE INGRESO',
                  studentName: selectedStudent.NOMBRE,
                  studentDni: selectedStudent.CODPOSTULANTE,
                  studentCode: selectedStudent.CODPOSTULANTE,
                  career: selectedStudent.CARRERA,
                  modality: selectedStudent.MODALIDAD,
                  semester: selectedStudent.SEMESTRE,
                  score: selectedStudent.NOTA,
                  meritOrder: selectedStudent.OMERITO,
                  admissionDate: selectedStudent.FECHAINGRESO,
                  expNumber: fileToAttend.number,
                  receiptNumber: boucherNumber || manualValues['BOUCHER'] || '',
                  userName: user?.name,
                  userInitials: initials,
                  userId: user?.id,
                  pdfUrl: urlData.publicUrl,
                  emissionMode: constanciaMode === 'fisico' ? 'FISICO' : 'DIGITAL'
              }).catch(e => console.warn('Error al registrar emisión oficial:', e));
          } else {
              // Registro de INFORME Oficial o trámite recurrente generado (Rectificación, Renuncia, etc.)
              const isReport = Boolean(manualValues['INFORME'] || selectedTemplate?.name?.toLowerCase().includes('informe') || fileToAttend.subject.toLowerCase().includes('informe'));
              const issuedDocType = isReport 
                ? (selectedTemplate?.name || 'INFORME DE RECTIFICACIÓN DE DATOS') 
                : (selectedTemplate?.name || (isConstancia ? 'CONSTANCIA DE INGRESO' : 'INFORME TÉCNICO'));
              const rawInformeVal = (manualValues['INFORME'] || '').trim();
              const normalizedInformeVal = rawInformeVal && /^\d{1,5}\s*-\s*\d{4}$/.test(rawInformeVal)
                ? `INFORME ${rawInformeVal.replace(/\s+/g, '')}`
                : rawInformeVal.toUpperCase();
              const issuedDocNumber = normalizedInformeVal || (manualValues['CONSTANCIA'] || '').trim() || (qrInfo?.code ? qrInfo.code : `INF-${fileToAttend.number}`);
              const initials = getUserInitials(user);

              const hasCorrectedName = Boolean(manualValues['NOMBRECORRE'] && manualValues['NOMBRECORRE'].trim());
              const studentFinalName = hasCorrectedName ? manualValues['NOMBRECORRE'].trim().toUpperCase() : selectedStudent.NOMBRE;

              const destinationMeta = {
                tipo_documento: issuedDocType,
                estudiante_nombre: studentFinalName,
                estudiante_nombre_original: selectedStudent?.NOMBRE || '',
                estudiante_nombre_corregido: hasCorrectedName ? manualValues['NOMBRECORRE'].trim().toUpperCase() : '',
                estudiante_dni: selectedStudent?.CODPOSTULANTE || '',
                estudiante_codigo: selectedStudent?.CODPOSTULANTE || '',
                estudiante_codigo_estudiante: (manualValues['codigo_estudi'] || manualValues['codigo_estudiante'] || '').trim(),
                carrera: selectedStudent?.CARRERA || '',
                modalidad: selectedStudent?.MODALIDAD || '',
                semestre: selectedStudent?.SEMESTRE || '',
                expediente_numero: fileToAttend.number,
                recibo_pago: boucherNumber || manualValues['BOUCHER'] || '',
                usuario_nombre: user?.name || '',
                usuario_iniciales: initials,
                fecha_emision: new Date().toISOString()
              };

              const salidaInsertPayload: Record<string, any> = {
                  doc_type: issuedDocType,
                  doc_number: issuedDocNumber,
                  ref_number: fileToAttend.number,
                  subject: `${issuedDocType} - ${studentFinalName || fileToAttend.subject}`,
                  destination: JSON.stringify(destinationMeta),
                  status: 'Finalizado',
                  pdf_url: urlData.publicUrl
              };
              if (user?.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.id)) {
                  salidaInsertPayload.created_by = user.id;
              }

              const { data: existingSalidas } = await supabase
                  .from('expedientes_salida')
                  .select('id')
                  .eq('ref_number', fileToAttend.number)
                  .eq('doc_type', issuedDocType)
                  .order('created_at', { ascending: false });

              if (existingSalidas && existingSalidas.length > 0) {
                  const { error: salidaUpdateError } = await supabase
                      .from('expedientes_salida')
                      .update(salidaInsertPayload)
                      .eq('id', existingSalidas[0].id);
                  if (salidaUpdateError) throw salidaUpdateError;
              } else {
                  const { error: salidaInsertError } = await supabase
                      .from('expedientes_salida')
                      .insert([salidaInsertPayload]);
                  if (salidaInsertError) throw salidaInsertError;
              }

              // Registrar en auditoría central
              try {
                await logEmissionAction(
                  issuedDocType,
                  studentFinalName || 'ESTUDIANTE',
                  selectedStudent?.CODPOSTULANTE || 'S/DNI',
                  issuedDocNumber,
                  fileToAttend.number,
                  urlData.publicUrl
                );
              } catch (auditErr) {
                console.warn('Error al registrar auditoría de informe:', auditErr);
              }

              // 4.b Propagación de Rectificación a 'participantes' (Human-in-the-Loop)
              const isRect = isRectificationTemplate(selectedTemplate?.name, fileToAttend.subject) || Boolean(manualValues['NOMBRECORRE']);
              const correctedName = (manualValues['NOMBRECORRE'] || '').trim().toUpperCase();

              if (isRect && correctedName && selectedAdmissionIds.length > 0) {
                  const originalName = selectedStudent.NOMBRE;
                  try {
                      const { error: updateError } = await supabase
                          .from('participantes')
                          .update({ NOMBRE: correctedName })
                          .in('id', selectedAdmissionIds);

                      if (updateError) {
                          console.error('Error al actualizar participantes:', updateError);
                          if (notify) notify(`Aviso: Error al propagar nombre a participantes: ${updateError.message}`, 'warning');
                      } else {
                          if (selectedAdmissionIds.includes(selectedStudent.id)) {
                              setSelectedStudent(prev => prev ? ({ ...prev, NOMBRE: correctedName }) : null);
                          }

                          await logAuditEvent({
                              action_type: 'Edición',
                              module: 'Mesa de Partes',
                              description: `Rectificación de nombre en padrón oficial ('participantes'): "${originalName}" ➔ "${correctedName}" en ${selectedAdmissionIds.length} ingreso(s) seleccionado(s).`,
                              user_name: user?.name,
                              user_role: user?.role,
                              expediente_id: fileToAttend.number,
                              reference_id: selectedStudent.id,
                              metadata: {
                                  tipo_tramite: 'Rectificación / Inclusión de Datos',
                                  nombre_original: originalName,
                                  nombre_nuevo: correctedName,
                                  impacted_participantes_ids: selectedAdmissionIds,
                                  total_impactados: selectedAdmissionIds.length,
                                  expediente_numero: fileToAttend.number,
                                  plantilla: selectedTemplate?.name || 'INFORME DE RECTIFICACIÓN DE DATOS'
                              }
                          });

                          if (notify) {
                              notify(`Padrón de ingresantes rectificado con éxito (${selectedAdmissionIds.length} ingreso(s) actualizado(s)).`, 'success');
                          }
                      }
                  } catch (rectErr: any) {
                      console.error('Error en proceso de rectificación:', rectErr);
                  }
              }
          }

              const isRenunciaFlow =
                  fileToAttend.subject.toUpperCase().includes('RENUNCIA') ||
                  Boolean(selectedTemplate?.name?.toUpperCase().includes('RENUNCIA'));

              if (isRenunciaFlow) {
                  const rawRenunciaInf = (manualValues['INFORME'] || '').trim();
                  const normalizedRenunciaInf = rawRenunciaInf && /^\d{1,5}\s*-\s*\d{4}$/.test(rawRenunciaInf)
                    ? `INFORME ${rawRenunciaInf.replace(/\s+/g, '')}`
                    : rawRenunciaInf.toUpperCase();
                  const finalInformeNumber = normalizedRenunciaInf || (manualValues['INFORME'] || '').trim();
                  const renunciaStudentName = (manualValues['NOMBRECORRE'] || '').trim()
                    ? manualValues['NOMBRECORRE'].trim().toUpperCase()
                    : selectedStudent.NOMBRE;
                  const targetExpNum = String(fileToAttend.number || '').trim();
                  const targetSchool = String(selectedStudent.CARRERA || '').trim().toUpperCase();
                  const targetSemester = String(selectedStudent.SEMESTRE || '').trim();

                  // Verificar si ya existe un trámite de renuncia para este mismo expediente o ingreso pendiente
                  const { data: existingRenuncias } = await supabase
                      .from('renuncias')
                      .select('*')
                      .eq('student_code', selectedStudent.CODPOSTULANTE)
                      .order('created_at', { ascending: false });

                  const matchingRenuncias = (existingRenuncias || []).filter(r => {
                      const rowExp = String(r.expediente_number || '').trim();
                      const rowSchool = String(r.school || '').trim().toUpperCase();
                      const rowSem = String(r.semester || '').trim();
                      if (targetExpNum && rowExp && rowExp === targetExpNum) return true;
                      if (r.status === 'Pendiente Resolución' && rowSchool === targetSchool && rowSem === targetSemester) return true;
                      return false;
                  });

                  if (matchingRenuncias.length > 0) {
                      // Priorizar fila ya Finalizada para nunca degradar su estado; si no, usar la más reciente
                      const primaryRow = matchingRenuncias.find(r => r.status === 'Finalizado') || matchingRenuncias[0];
                      const updatePayload: Record<string, any> = {
                          student_name: renunciaStudentName,
                          school: selectedStudent.CARRERA,
                          semester: selectedStudent.SEMESTRE || primaryRow.semester || '',
                          expediente_number: fileToAttend.number || primaryRow.expediente_number,
                          informe_pdf: urlData.publicUrl
                      };
                      if (finalInformeNumber) {
                          updatePayload.informe_number = finalInformeNumber;
                      }

                      await supabase
                          .from('renuncias')
                          .update(updatePayload)
                          .eq('id', primaryRow.id);

                      // Limpiar posibles duplicados pendientes sobrantes del mismo expediente
                      const extraPendingIds = matchingRenuncias
                          .filter(r => r.id !== primaryRow.id && r.status !== 'Finalizado')
                          .map(r => r.id);
                      if (extraPendingIds.length > 0) {
                          await supabase.from('renuncias').delete().in('id', extraPendingIds);
                      }
                  } else {
                      await supabase.from('renuncias').insert([{
                          student_name: renunciaStudentName,
                          student_code: selectedStudent.CODPOSTULANTE,
                          school: selectedStudent.CARRERA,
                          semester: selectedStudent.SEMESTRE || '',
                          expediente_number: fileToAttend.number,
                          informe_number: finalInformeNumber,
                          informe_pdf: urlData.publicUrl,
                          status: 'Pendiente Resolución'
                      }]);
                  }
              }
          
          // 5. Trigger Download (Automatic if physical constancia, or if it's an Informe/general doc)
          if ((!isConstancia || constanciaMode === 'fisico') && !signedPdf) {
              const url = window.URL.createObjectURL(finalPdfBlob);
              const a = document.createElement('a');
              a.href = url;
              a.download = filename;
              document.body.appendChild(a);
              a.click();
              a.remove();
          }
          
          // 6. Send Email if provided and is Virtual Constancia
          if (studentEmail && isConstancia && constanciaMode === 'digital') {
              const reader = new FileReader();
              reader.readAsDataURL(finalPdfBlob);
              reader.onloadend = async () => {
                  const base64data = reader.result;
                  try {
                      const response = await fetch('/.netlify/functions/send-email', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                              to: studentEmail,
                              subject: `Constancia de Ingreso - ${selectedStudent.NOMBRE}`,
                              text: `Estimado(a) ${selectedStudent.NOMBRE},\n\nAdjuntamos su constancia de ingreso solicitada.\n\nNúmero de Expediente: ${fileToAttend.number}\n\nAtentamente,\nDirección de Admisión UNSAAC`,
                              attachmentBase64: base64data,
                              filename: filename
                          })
                      });
                      
                      const contentType = response.headers.get("content-type");
                      let errData: any = {};
                      if (contentType && contentType.indexOf("application/json") !== -1) {
                          errData = await response.json();
                      } else {
                          const text = await response.text();
                          errData = { error: text || 'Error respuesta no JSON del servidor' };
                      }

                      if (!response.ok) {
                          throw new Error(errData.error || 'Error al enviar correo');
                      }
                      
                      if (notify) notify(`Constancia enviada exitosamente a ${studentEmail}`);
                  } catch (e: any) {
                      console.error("Error enviando correo", e);
                      if (notify) notify(`Error al enviar correo: ${e.message}`, 'error');
                  }
              }
          } else {
              if (notify) {
                  notify(
                      isConstancia && constanciaMode === 'fisico'
                          ? "Constancia física generada, guardada y descargada para impresión."
                          : "Documento generado, guardado y trámite finalizado."
                  );
              }
          }

          setIsAttendModalOpen(false);
          setConstanciaMode('digital');
          setMatchingAdmissions([]);
          setSelectedAdmissionIds([]);
          setIsLoadingAdmissions(false);
          setCustomSearchAdmissionTerm('');
          fetchFiles();

      } catch (err: any) {
          console.error(err);
          if (notify) notify("Error al procesar: " + err.message, 'error');
      } finally {
          setIsSubmitting(false);
          if (restoreDOM) restoreDOM();
      }
  };

  const finalizePaymentAttention = async () => {
      if (!fileToAttend || !selectedPayment) return;
      
      const isTransfer = fileToAttend.subject.toUpperCase().includes('TRANS') || selectedPayment.type.toUpperCase().includes('TRANS');

      if (isTransfer && !targetExam.trim()) {
          if (notify) notify('Debe ingresar el examen de destino para la transferencia.', 'error');
          return;
      }
      
      setIsSubmitting(true);
      try {
          // 1. Vincular expediente al pago y actualizar estado a Apto (Recibido Físico)
          const updateData: any = { 
              incoming_file_number: fileToAttend.number,
              status: 'Apto', // This means "Recibido Físico"
              type: isTransfer ? 'TRANSFERENCIA' : 'DEVOLUCION'
          };
          
          if (isTransfer) {
              updateData.target_exam = targetExam.trim().toUpperCase();
          }

          await supabase.from('padron_pagos').update(updateData).eq('id', selectedPayment.id);

          // 2. Marcar expediente como Atendido
          await supabase.from('expedientes').update({ status: 'Atendido' }).eq('number', fileToAttend.number);

          if (notify) notify(`Expediente vinculado al pago de ${selectedPayment.student_name} y marcado como ATENDIDO.`);
          
          setIsAttendModalOpen(false);
          fetchFiles();
      } catch (err: any) {
          if (notify) notify(err.message, 'error');
      } finally {
          setIsSubmitting(false);
      }
  };

  const handleCsvFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
        const content = evt.target?.result as string;
        const lines = content.split(/\r?\n/).filter(l => l.trim());
        if (lines.length < 2) return;

        // Detectar delimitador (Tab, Punto y coma, o Coma)
        let delimiter = ',';
        if (lines[0].includes('\t')) delimiter = '\t';
        else if (lines[0].includes(';')) delimiter = ';';

        const results = lines.slice(1).map(line => {
            // Limpiar caracteres especiales invisibles y comillas
            const cols = line.split(delimiter).map(c => c.trim().replace(/^"|"$/g, '').replace(/[\u200B-\u200D\uFEFF]/g, ''));
            
            // Procesar fecha (Soporta DD/MM/YYYY con o sin hora)
            let formattedDate = new Date().toISOString();
            if (cols[0]) {
                // Separar fecha de la hora si existe
                const dateOnly = cols[0].split(' ')[0];
                const dateParts = dateOnly.split(/[\/\-]/);
                
                if (dateParts.length === 3) {
                    const [d, m, y] = dateParts;
                    // Validar que el año tenga 4 dígitos
                    const fullYear = y.length === 2 ? `20${y}` : y;
                    formattedDate = `${fullYear}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T12:00:00Z`;
                } else {
                    try {
                        const parsed = new Date(cols[0]);
                        if (!isNaN(parsed.getTime())) formattedDate = parsed.toISOString();
                    } catch (e) { /* fallback to now */ }
                }
            }

            // Normalizar estado para que coincida con los filtros y colores (Ej: ATENDIDO -> Atendido)
            const rawStatus = cols[4]?.trim().toUpperCase() || 'PENDIENTE';
            let normalizedStatus: 'Pendiente' | 'En Progreso' | 'Atendido' | 'Archivado' | 'Derivado' | 'Devuelto' = 'Pendiente';
            
            if (rawStatus.includes('ATENDIDO')) normalizedStatus = 'Atendido';
            else if (rawStatus.includes('PROGRESO')) normalizedStatus = 'En Progreso';
            else if (rawStatus.includes('ARCHIVADO')) normalizedStatus = 'Archivado';
            else if (rawStatus.includes('DERIVADO')) normalizedStatus = 'Derivado';
            else if (rawStatus.includes('DEVUELTO')) normalizedStatus = 'Devuelto';

            return { 
              created_at: formattedDate,
              number: cols[1]?.replace(/[º°]/g, '').trim(), // Limpiar símbolo de grado
              subject: cols[2]?.toUpperCase(), 
              type: cols[3] || 'General',
              status: normalizedStatus,
              created_by: user.id
            };
        }).filter(r => r.number && r.subject);
        setCsvPreview(results);
    };
    reader.readAsText(file);
  };

  const processImport = async () => {
    if (csvPreview.length === 0) return;
    setIsSubmitting(true);
    try {
        // Detect and auto-complete pending assignments for imported numbers
        const importedNumbers = Array.from(new Set(csvPreview.map(r => r.number).filter(Boolean)));
        if (importedNumbers.length > 0) {
            const { data: existingPending } = await supabase
                .from('expedientes')
                .select('id, number')
                .in('number', importedNumbers)
                .eq('assignment_status', 'pending');

            if (existingPending && existingPending.length > 0) {
                const pendingNumbers = Array.from(new Set(existingPending.map(p => p.number)));
                await supabase
                    .from('expedientes')
                    .update({ assignment_status: 'completed' })
                    .in('number', pendingNumbers)
                    .eq('assignment_status', 'pending');
                
                // Add tracking logs
                const logs = pendingNumbers.map(num => ({
                    action_type: 'Asignación',
                    description: `Asignación de operador finalizada automáticamente al importar el reingreso del expediente Nº ${num}.`,
                    user_name: user.name
                }));
                await supabase.from('tramite_seguimiento').insert(logs);
            }
        }

        // En importación masiva usamos 'upsert' por el número de expediente si tienes una constraint, 
        // pero aquí simulamos inserción limpia
        const recordsToInsert = csvPreview.map(record => ({ ...record, created_by: user.id }));
        const { error } = await supabase.from('expedientes').insert(recordsToInsert);
        if (error) throw error;
        if (notify) notify(`Importación exitosa: ${csvPreview.length} expedientes.`);
        setIsImportModalOpen(false);
        setCsvPreview([]);
        fetchFiles();
    } catch (err: any) {
        if (notify) notify(err.message, 'error');
    } finally {
        setIsSubmitting(false);
    }
  };

  const getDaysElapsed = (assignedAtStr?: string) => {
    if (!assignedAtStr) return '';
    const assignedAt = new Date(assignedAtStr);
    const now = new Date();
    const diffTime = now.getTime() - assignedAt.getTime();
    const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
    if (diffDays <= 0) {
      const diffHours = Math.floor(diffTime / (1000 * 60 * 60));
      if (diffHours <= 0) return 'hace unos minutos';
      return `hace ${diffHours} ${diffHours === 1 ? 'hora' : 'horas'}`;
    }
    return `hace ${diffDays} ${diffDays === 1 ? 'día' : 'días'}`;
  };

  const isPaymentFlow = fileToAttend?.subject.includes('DEVOLUCIÓN') || fileToAttend?.subject.includes('TRANSFERENCIA');

  return (
    <div className="flex flex-col gap-6 w-full p-6 md:p-8 h-full overflow-hidden max-w-[1400px] mx-auto">
      
      {/* MODAL IMPORTACIÓN MASIVA */}
      {isImportModalOpen && (
          <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in">
              <div className="bg-white rounded-3xl shadow-2xl w-full max-w-xl overflow-hidden flex flex-col animate-in zoom-in-95">
                  <div className="px-8 py-6 border-b bg-slate-50 flex justify-between items-center">
                      <div className="flex items-center gap-3">
                          <div className="size-10 bg-blue-100 text-blue-600 rounded-xl flex items-center justify-center">
                              <span className="material-symbols-outlined">upload_file</span>
                          </div>
                          <h3 className="font-black text-slate-900 uppercase tracking-tight">Importar Expedientes</h3>
                      </div>
                      <button onClick={() => { setIsImportModalOpen(false); setCsvPreview([]); }} className="text-slate-400 hover:text-slate-600"><span className="material-symbols-outlined">close</span></button>
                  </div>
                  
                  <div className="p-8 flex flex-col gap-6">
                      <div className="bg-amber-50 border border-amber-100 p-4 rounded-2xl flex gap-3">
                          <span className="material-symbols-outlined text-amber-600">info</span>
                          <div className="flex flex-col gap-1">
                              <p className="text-[11px] font-black text-amber-800 uppercase tracking-wider">Formato del archivo CSV (5 columnas):</p>
                              <p className="text-[10px] text-amber-700 font-bold leading-relaxed">
                                  El archivo debe seguir este orden exacto:<br/>
                                  <span className="font-mono bg-white/50 px-1 rounded">1. Fecha (AAAA-MM-DD)</span> | 
                                  <span className="font-mono bg-white/50 px-1 rounded ml-1">2. Nº Expediente</span> | 
                                  <span className="font-mono bg-white/50 px-1 rounded ml-1">3. Asunto</span> |
                                  <span className="font-mono bg-white/50 px-1 rounded ml-1">4. Tipo (General/Especial)</span> |
                                  <span className="font-mono bg-white/50 px-1 rounded ml-1">5. Estado</span>
                              </p>
                          </div>
                      </div>

                      <div 
                          onClick={() => csvInputRef.current?.click()}
                          className={`border-3 border-dashed rounded-3xl p-10 text-center cursor-pointer transition-all group ${csvPreview.length > 0 ? 'border-primary bg-primary/5' : 'border-slate-200 hover:border-primary hover:bg-slate-50'}`}
                      >
                          <input type="file" ref={csvInputRef} onChange={handleCsvFile} accept=".csv" className="hidden" />
                          <span className={`material-symbols-outlined text-5xl mb-4 transition-transform group-hover:scale-110 ${csvPreview.length > 0 ? 'text-primary' : 'text-slate-300'}`}>
                              {csvPreview.length > 0 ? 'task' : 'cloud_upload'}
                          </span>
                          <p className="text-sm font-black text-slate-700 uppercase tracking-widest">
                              {csvPreview.length > 0 ? `${csvPreview.length} Expedientes Listos` : 'Seleccionar Archivo CSV'}
                          </p>
                          <p className="text-[10px] text-slate-400 font-bold mt-2 uppercase">O arrastra el archivo aquí</p>
                      </div>

                      {csvPreview.length > 0 && (
                          <div className="max-h-32 overflow-y-auto border rounded-xl bg-slate-50 p-2">
                              <table className="w-full text-[9px] font-bold uppercase text-slate-500">
                                  <tbody className="divide-y">
                                      {csvPreview.slice(0, 5).map((row, i) => (
                                          <tr key={i}>
                                              <td className="py-1 px-2">{row.created_at.split('T')[0]}</td>
                                              <td className="py-1 px-2">{row.number}</td>
                                              <td className="py-1 px-2">{row.subject}</td>
                                              <td className="py-1 px-2">{row.type}</td>
                                          </tr>
                                      ))}
                                      {csvPreview.length > 5 && <tr><td colSpan={2} className="text-center py-1 text-primary">... y {csvPreview.length - 5} más</td></tr>}
                                  </tbody>
                              </table>
                          </div>
                      )}
                  </div>

                  <div className="px-8 py-6 bg-slate-50 border-t flex justify-end gap-3">
                      <button onClick={() => { setIsImportModalOpen(false); setCsvPreview([]); }} className="px-6 py-2 text-xs font-black uppercase text-slate-400 hover:text-slate-600">Cancelar</button>
                      <button 
                          onClick={processImport} 
                          disabled={isSubmitting || csvPreview.length === 0}
                          className="px-10 py-4 bg-primary text-white rounded-2xl text-xs font-black uppercase shadow-xl shadow-primary/30 active:scale-95 transition-all disabled:opacity-50"
                      >
                          {isSubmitting ? 'PROCESANDO...' : 'INICIAR IMPORTACIÓN'}
                      </button>
                  </div>
              </div>
          </div>
      )}

      {/* MODAL ASIGNACIÓN DE OPERADOR */}
      {isAssignModalOpen && fileToAssign && (
          <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in">
              <div className="bg-white rounded-3xl shadow-2xl w-full max-w-lg overflow-hidden flex flex-col animate-in zoom-in-95">
                  <div className="px-8 py-6 border-b bg-slate-50 flex justify-between items-center">
                      <div className="flex items-center gap-3">
                          <div className="size-10 bg-orange-100 text-orange-600 rounded-xl flex items-center justify-center">
                              <span className="material-symbols-outlined">assignment_ind</span>
                          </div>
                          <div>
                              <h3 className="font-black text-slate-900 uppercase tracking-tight">Asignar Expediente</h3>
                              <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Nº {fileToAssign.number}</p>
                          </div>
                      </div>
                      <button onClick={() => { setIsAssignModalOpen(false); setFileToAssign(null); }} className="text-slate-400 hover:text-slate-600"><span className="material-symbols-outlined">close</span></button>
                  </div>
                  
                  <div className="p-8 flex flex-col gap-6">
                      <div className="bg-slate-50 border border-slate-100 p-4 rounded-2xl">
                          <p className="text-[9px] font-black text-slate-400 uppercase tracking-wider">Asunto del Trámite</p>
                          <p className="text-xs font-bold text-slate-800 uppercase mt-0.5 leading-snug">{fileToAssign.subject}</p>
                      </div>

                      <div className="flex flex-col gap-1.5">
                          <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Seleccionar Operador</label>
                          <select 
                              value={selectedOperatorId} 
                              onChange={e => setSelectedOperatorId(e.target.value)}
                              className="w-full h-12 px-4 rounded-xl border border-slate-200 bg-slate-50 text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:bg-white transition-all"
                          >
                              <option value="">-- Sin asignar (Quitar asignación) --</option>
                              {operators.map(op => (
                                  <option key={op.id} value={op.id}>{op.name} ({op.role})</option>
                              ))}
                          </select>
                      </div>

                      <div className="flex flex-col gap-2">
                          <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Propósito de Asignación</span>
                          <div className="grid grid-cols-2 gap-3">
                              <button 
                                  type="button"
                                  onClick={() => setAssignmentType('action')}
                                  className={`h-12 rounded-xl border-2 flex items-center justify-center gap-2 font-black text-xs uppercase transition-all ${assignmentType === 'action' ? 'border-orange-500 bg-orange-50 text-orange-700' : 'border-slate-100 bg-slate-50 text-slate-500 hover:bg-slate-100'}`}
                              >
                                  <span className="material-symbols-outlined text-lg">work_outline</span>
                                  Para Atención
                              </button>
                              <button 
                                  type="button"
                                  onClick={() => setAssignmentType('info')}
                                  className={`h-12 rounded-xl border-2 flex items-center justify-center gap-2 font-black text-xs uppercase transition-all ${assignmentType === 'info' ? 'border-teal-500 bg-teal-50 text-teal-700' : 'border-slate-100 bg-slate-50 text-slate-500 hover:bg-slate-100'}`}
                              >
                                  <span className="material-symbols-outlined text-lg">visibility</span>
                                  Solo Conocimiento
                              </button>
                          </div>
                      </div>

                      <div className="flex flex-col gap-1.5">
                          <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Instrucciones o Notas</label>
                          <textarea 
                              value={assignmentNotes} 
                              onChange={e => setAssignmentNotes(e.target.value)}
                              placeholder="Escriba aquí indicaciones específicas para el operador..."
                              rows={3}
                              className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:bg-white transition-all resize-none"
                          />
                      </div>

                      <div className="bg-blue-50 border border-blue-100 p-4 rounded-2xl flex gap-3">
                          <span className="material-symbols-outlined text-blue-600">info</span>
                          <div className="flex flex-col gap-1">
                              <p className="text-[11px] font-black text-blue-800 uppercase tracking-wider">Notificación de Trámite</p>
                              <p className="text-[10px] text-blue-700 font-medium leading-relaxed">
                                  Al asignar este expediente, se le enviará un correo electrónico automático al operador con los detalles del trámite y el enlace directo de consulta oficial en <strong>PLADDES</strong>.
                              </p>
                          </div>
                      </div>
                  </div>

                  <div className="px-8 py-6 bg-slate-50 border-t flex justify-end gap-3">
                      <button onClick={() => { setIsAssignModalOpen(false); setFileToAssign(null); }} className="px-6 py-2 text-xs font-black uppercase text-slate-400 hover:text-slate-600">Cancelar</button>
                      <button 
                          onClick={handleAssignFile} 
                          disabled={isSubmitting}
                          className="px-10 py-4 bg-orange-600 text-white rounded-2xl text-xs font-black uppercase shadow-xl shadow-orange-600/30 active:scale-95 transition-all"
                      >
                          {isSubmitting ? 'GUARDANDO...' : 'ASIGNAR EXPEDIENTE'}
                      </button>
                  </div>
              </div>
          </div>
      )}

      {/* UNIFIED TIMELINE MODAL */}
      {unifiedTimelineExpediente && (
        <UnifiedTimelineModal
          expedienteNumber={unifiedTimelineExpediente.refNumber}
          outgoingFileId={unifiedTimelineExpediente.outgoingFileId}
          onClose={() => setUnifiedTimelineExpediente(null)}
        />
      )}

      {/* MODAL CONCLUIR RENUNCIA DIRECTA DESDE EXPEDIENTES ENTRANTES */}
      <ConcludeResignationModal
        isOpen={concludeModalState.isOpen}
        resignation={concludeModalState.resignation}
        user={user}
        initialResolutionNumber={concludeModalState.initialResNumber}
        outgoingFileId={concludeModalState.outgoingFileId}
        contextLabel={
          concludeModalState.mode === 'from-registration'
            ? 'Retorno Detectado • Registro y Conclusión Directa'
            : 'Conclusión Directa desde Mesa de Partes'
        }
        notify={notify}
        onClose={() => {
          setConcludeModalState(prev => ({ ...prev, isOpen: false }));
          if (concludeModalState.mode === 'from-registration') {
            setConcludeResignationOnSave(false);
          }
        }}
        onConcluded={handleConcludedFromIncoming}
      />

      {/* MODAL ADJUNTAR RESOLUCIÓN DE RESERVA DE VACANTE DESDE EXPEDIENTES ENTRANTES */}
      <ConcludeReservationModal
        isOpen={concludeReservationModalState.isOpen}
        batch={concludeReservationModalState.batch}
        studentCount={concludeReservationModalState.studentCount}
        user={user}
        initialResolutionNumber={concludeReservationModalState.initialResNumber}
        outgoingFileId={concludeReservationModalState.outgoingFileId}
        contextLabel={
          concludeReservationModalState.mode === 'from-registration'
            ? 'Retorno Detectado • Bloque de Reserva de Vacante'
            : 'Conclusión Directa • Reserva de Vacante'
        }
        notify={notify}
        onClose={() => {
          setConcludeReservationModalState(prev => ({ ...prev, isOpen: false }));
          if (concludeReservationModalState.mode === 'from-registration') {
            setConcludeReservationOnSave(false);
          }
        }}
        onConcluded={handleReservationConcludedFromIncoming}
      />

      {/* MODAL REGISTRO INDIVIDUAL */}
      {isModalOpen && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in zoom-in-95 duration-200">
              <div className="bg-white rounded-3xl shadow-2xl w-full max-w-lg overflow-hidden flex flex-col max-h-[92vh]">
                  <div className="px-8 py-6 border-b flex justify-between items-center bg-slate-50 shrink-0">
                      <h3 className="font-black text-slate-900 uppercase tracking-tight">REGISTRAR EXPEDIENTE</h3>
                      <button onClick={handleCloseRegistrationModal} className="text-slate-400 hover:text-slate-600 font-bold"><span className="material-symbols-outlined">close</span></button>
                  </div>
                  <div className="p-8 flex flex-col gap-5 overflow-y-auto">
                      <label className="flex flex-col gap-1.5">
                          <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Nº Expediente</span>
                          <input 
                            value={newNumber} 
                            onChange={e => setNewNumber(e.target.value)} 
                            onKeyDown={e => {
                              if (e.key === 'Enter') {
                                if (matchedResignation?.status === 'Pendiente Resolución' && concludeResignationOnSave) {
                                  e.preventDefault();
                                  openConcludeFromRegistration();
                                } else if (matchedReservationBatch && matchedReservationBatch.status !== 'Finalizado' && concludeReservationOnSave) {
                                  e.preventDefault();
                                  openConcludeReservationFromRegistration();
                                }
                              }
                            }}
                            className="h-14 px-5 rounded-2xl border-2 border-slate-100 bg-slate-50 text-slate-900 font-bold outline-none focus:border-primary focus:bg-white transition-all text-xl" 
                            placeholder="Ej: 224050" 
                            autoFocus 
                          />
                      </label>
                      
                      {matchedAssignment && (
                          <div className="bg-orange-50 border border-orange-200 rounded-2xl p-4 flex flex-col gap-3 animate-in fade-in slide-in-from-top-2">
                              <div className="flex items-center gap-2 text-orange-800">
                                  <span className="material-symbols-outlined text-xl">assignment_ind</span>
                                  <span className="text-xs font-black uppercase tracking-widest">Reingreso de Expediente Asignado Detectado</span>
                              </div>
                              <div className="bg-white p-3 rounded-xl border border-orange-100 text-sm flex flex-col gap-1.5">
                                  <p className="text-xs text-slate-500 font-bold uppercase">
                                      Asignado a: <span className="text-slate-800 font-extrabold">{operators.find(op => op.id === matchedAssignment.assigned_to)?.name || 'Operador'}</span>
                                  </p>
                                  {matchedAssignment.assigned_at && (
                                      <p className="text-[11px] text-slate-400 font-bold uppercase">
                                          Fecha de Asignación: <span className="text-slate-600">{new Date(matchedAssignment.assigned_at).toLocaleString('es-PE')}</span>
                                      </p>
                                  )}
                                  {matchedAssignment.assignment_type && (
                                      <p className="text-[11px] text-slate-400 font-bold uppercase">
                                          Propósito: <span className={`font-extrabold ${matchedAssignment.assignment_type === 'info' ? 'text-teal-600' : 'text-orange-600'}`}>{matchedAssignment.assignment_type === 'info' ? 'Solo Conocimiento' : 'Para Atención'}</span>
                                      </p>
                                  )}
                                  {matchedAssignment.assignment_notes && (
                                      <div className="bg-slate-50 p-2.5 rounded-lg border border-slate-100 text-xs text-slate-600 mt-1 italic">
                                          <strong>Instrucciones:</strong> "{matchedAssignment.assignment_notes}"
                                      </div>
                                  )}
                              </div>
                              <div className="bg-orange-100/50 p-2.5 rounded-xl text-[10px] text-orange-800 font-black uppercase leading-relaxed text-center">
                                  ⚠️ La asignación se completará automáticamente al registrar este reingreso.
                              </div>
                          </div>
                      )}
                      
                      {(matchedOutgoingFile || matchedResignation || matchedReservationBatch) && (
                          <div className="bg-blue-50 border border-blue-200 rounded-2xl p-4 flex flex-col gap-3 animate-in fade-in slide-in-from-top-2 overflow-hidden">
                              <div className="flex items-center gap-2 text-blue-700">
                                  <span className="material-symbols-outlined text-xl shrink-0">info</span>
                                  <span className="text-xs font-black uppercase tracking-widest">Expediente de Retorno Detectado</span>
                              </div>
                              {matchedOutgoingFile && (
                                <div className="bg-white p-3.5 rounded-xl border border-blue-100 text-sm flex flex-col gap-1.5 min-w-0 overflow-hidden">
                                    <p className="font-black text-slate-800 break-words leading-snug">
                                        {formatOutgoingDocTitle(matchedOutgoingFile.doc_type, matchedOutgoingFile.doc_number)}
                                    </p>
                                    <p className="text-xs font-medium text-slate-600 line-clamp-2 break-words">{matchedOutgoingFile.subject}</p>
                                    <div className="flex flex-wrap justify-between items-center gap-x-3 gap-y-1 mt-1 pt-1.5 border-t border-slate-100 text-xs text-slate-500 min-w-0">
                                        <span className="min-w-0 break-words">
                                            Destino: <strong className="text-slate-700">{formatOutgoingDestination(matchedOutgoingFile.destination)}</strong>
                                        </span>
                                        <span className="shrink-0 font-semibold text-slate-400">
                                            {new Date(matchedOutgoingFile.created_at).toLocaleDateString('es-PE')}
                                        </span>
                                    </div>
                                </div>
                              )}

                              {matchedResignation?.status === 'Pendiente Resolución' && (
                                <div className="bg-emerald-50/90 border border-emerald-200 rounded-xl p-3.5 flex flex-col gap-2.5">
                                  <div className="flex items-start justify-between gap-3">
                                    <div className="flex flex-col gap-0.5 min-w-0">
                                      <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-emerald-800">
                                        <span className="material-symbols-outlined text-[15px] text-emerald-600">gavel</span>
                                        Trámite de Renuncia Pendiente de Resolución
                                      </span>
                                      <p className="text-xs font-black text-slate-900 uppercase break-words">
                                        {matchedResignation.student_name}
                                      </p>
                                      <p className="text-[10px] font-bold text-slate-500 uppercase">
                                        {[matchedResignation.student_code, matchedResignation.school, matchedResignation.informe_number]
                                          .filter(Boolean)
                                          .join(' • ')}
                                      </p>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={openConcludeFromRegistration}
                                      className="shrink-0 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-black uppercase shadow-md shadow-emerald-600/20 active:scale-95 transition-all flex items-center gap-1.5"
                                    >
                                      <span className="material-symbols-outlined text-[15px]">task_alt</span>
                                      Concluir Renuncia
                                    </button>
                                  </div>

                                  <label className="flex items-center gap-2.5 cursor-pointer pt-2 border-t border-emerald-200/70 group">
                                    <div
                                      className={`w-4 h-4 rounded border flex items-center justify-center transition-colors ${
                                        concludeResignationOnSave
                                          ? 'bg-emerald-600 border-emerald-600 text-white'
                                          : 'bg-white border-slate-300 group-hover:border-emerald-400'
                                      }`}
                                    >
                                      {concludeResignationOnSave && (
                                        <span className="material-symbols-outlined text-[12px] font-bold">check</span>
                                      )}
                                    </div>
                                    <input
                                      type="checkbox"
                                      className="hidden"
                                      checked={concludeResignationOnSave}
                                      onChange={e => setConcludeResignationOnSave(e.target.checked)}
                                    />
                                    <span className="text-[11px] font-bold text-emerald-950 select-none">
                                      Concluir renuncia con Resolución VRAC al registrar (desmarque si es solo observación)
                                    </span>
                                  </label>
                                </div>
                              )}

                              {matchedResignation?.status === 'Finalizado' && (
                                <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-3.5 py-2.5 flex items-center gap-2 text-emerald-800 text-xs font-bold">
                                  <span className="material-symbols-outlined text-base text-emerald-600">verified</span>
                                  <span>
                                    Renuncia ya concluida
                                    {matchedResignation.resolution_number ? ` (${matchedResignation.resolution_number})` : ''}.
                                  </span>
                                </div>
                              )}

                              {matchedReservationBatch && matchedReservationBatch.status !== 'Finalizado' && (
                                <div className="bg-emerald-50/90 border border-emerald-200 rounded-xl p-3.5 flex flex-col gap-2.5">
                                  <div className="flex items-start justify-between gap-3">
                                    <div className="flex flex-col gap-0.5 min-w-0">
                                      <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-emerald-800">
                                        <span className="material-symbols-outlined text-[15px] text-emerald-600">bookmarks</span>
                                        Bloque de Reserva de Vacante en Trámite
                                      </span>
                                      <p className="text-xs font-black text-slate-900 uppercase break-words">
                                        {matchedReservationBatch.report_code}
                                      </p>
                                      <p className="text-[10px] font-bold text-slate-500 uppercase">
                                        {[
                                          matchedReservationBatch.expediente_number ? `EXP. ${matchedReservationBatch.expediente_number}` : '',
                                          typeof matchedReservationCount === 'number' && matchedReservationCount > 0
                                            ? `${matchedReservationCount} ${matchedReservationCount === 1 ? 'ESTUDIANTE EN BLOQUE' : 'ESTUDIANTES EN BLOQUE'}`
                                            : ''
                                        ]
                                          .filter(Boolean)
                                          .join(' • ')}
                                      </p>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={openConcludeReservationFromRegistration}
                                      className="shrink-0 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-black uppercase shadow-md shadow-emerald-600/20 active:scale-95 transition-all flex items-center gap-1.5"
                                    >
                                      <span className="material-symbols-outlined text-[15px]">task_alt</span>
                                      Adjuntar Resolución
                                    </button>
                                  </div>

                                  <label className="flex items-center gap-2.5 cursor-pointer pt-2 border-t border-emerald-200/70 group">
                                    <div
                                      className={`w-4 h-4 rounded border flex items-center justify-center transition-colors ${
                                        concludeReservationOnSave
                                          ? 'bg-emerald-600 border-emerald-600 text-white'
                                          : 'bg-white border-slate-300 group-hover:border-emerald-400'
                                      }`}
                                    >
                                      {concludeReservationOnSave && (
                                        <span className="material-symbols-outlined text-[12px] font-bold">check</span>
                                      )}
                                    </div>
                                    <input
                                      type="checkbox"
                                      className="hidden"
                                      checked={concludeReservationOnSave}
                                      onChange={e => setConcludeReservationOnSave(e.target.checked)}
                                    />
                                    <span className="text-[11px] font-bold text-emerald-950 select-none">
                                      Finalizar bloque de reserva con Resolución al registrar (desmarque si es solo observación)
                                    </span>
                                  </label>
                                </div>
                              )}

                              {matchedReservationBatch?.status === 'Finalizado' && (
                                <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-3.5 py-2.5 flex items-center gap-2 text-emerald-800 text-xs font-bold">
                                  <span className="material-symbols-outlined text-base text-emerald-600">verified</span>
                                  <span>
                                    Bloque de Reserva ya finalizado
                                    {matchedReservationBatch.resolution_number ? ` (${matchedReservationBatch.resolution_number})` : ''}.
                                  </span>
                                </div>
                              )}

                              {matchedOutgoingFile && (
                                <label className="flex items-center gap-3 cursor-pointer mt-0.5 group">
                                    <div className={`w-5 h-5 rounded border flex items-center justify-center transition-colors ${updateOutgoingStatus ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white border-slate-300 group-hover:border-blue-400'}`}>
                                        {updateOutgoingStatus && <span className="material-symbols-outlined text-[14px] font-bold">check</span>}
                                    </div>
                                    <input 
                                        type="checkbox" 
                                        className="hidden" 
                                        checked={updateOutgoingStatus} 
                                        onChange={(e) => setUpdateOutgoingStatus(e.target.checked)} 
                                    />
                                    <span className="text-xs font-bold text-slate-700 select-none">Marcar trámite de salida como FINALIZADO</span>
                                </label>
                              )}
                          </div>
                      )}

                      <label className="flex flex-col gap-2">
                          <div className="flex items-center justify-between ml-1">
                              <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Asunto</span>
                              {((matchedResignation?.status === 'Pendiente Resolución' && concludeResignationOnSave) ||
                                (matchedReservationBatch && matchedReservationBatch.status !== 'Finalizado' && concludeReservationOnSave)) && (
                                  <span className="text-[9px] font-black text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full uppercase">
                                      Autocompletable con la Resolución
                                  </span>
                              )}
                          </div>
                          <div className="flex flex-wrap gap-2 mb-2">
                              {COMMON_SUBJECTS.map(s => (
                                  <button key={s} type="button" onClick={() => setNewSubject(s)} className={`px-3 py-1.5 rounded-xl text-[9px] font-black uppercase border transition-all ${newSubject === s ? 'bg-primary text-white border-primary shadow-lg' : 'bg-slate-50 text-slate-500 border-slate-200 hover:bg-white'}`}>
                                      {s}
                                  </button>
                              ))}
                          </div>
                          <textarea 
                            value={newSubject} 
                            onChange={e => setNewSubject(e.target.value.toUpperCase())} 
                            className="h-28 p-5 rounded-2xl border-2 border-slate-100 bg-slate-50 font-bold outline-none focus:border-primary resize-none text-xs leading-relaxed" 
                            placeholder={
                              matchedResignation?.status === 'Pendiente Resolución' && concludeResignationOnSave
                                ? 'Opcional: se completará automáticamente con el Nº de Resolución VRAC al concluir la renuncia...'
                                : matchedReservationBatch && matchedReservationBatch.status !== 'Finalizado' && concludeReservationOnSave
                                ? 'Opcional: se completará automáticamente con el Nº de Resolución al finalizar el bloque de reserva...'
                                : 'Describa el asunto...'
                            } 
                          />
                      </label>
                  </div>
                  <div className="px-8 py-6 bg-slate-50 border-t flex justify-between items-center shrink-0">
                      <button onClick={handleCloseRegistrationModal} className="px-6 py-2 text-xs font-black uppercase text-slate-400 hover:text-slate-600 transition-colors">CANCELAR</button>
                      <button
                          onClick={handleSaveIndividual}
                          disabled={
                            isSubmitting ||
                            !newNumber.trim() ||
                            (
                              !(matchedResignation?.status === 'Pendiente Resolución' && concludeResignationOnSave) &&
                              !(matchedReservationBatch && matchedReservationBatch.status !== 'Finalizado' && concludeReservationOnSave) &&
                              !newSubject.trim()
                            )
                          }
                          className={`px-8 py-4 text-white rounded-2xl text-xs font-black uppercase shadow-xl active:scale-95 transition-all disabled:opacity-50 ${
                            (matchedResignation?.status === 'Pendiente Resolución' && concludeResignationOnSave) ||
                            (matchedReservationBatch && matchedReservationBatch.status !== 'Finalizado' && concludeReservationOnSave)
                              ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-600/30'
                              : 'bg-primary shadow-primary/30'
                          }`}
                      >
                          {isSubmitting
                            ? 'GUARDANDO...'
                            : matchedResignation?.status === 'Pendiente Resolución' && concludeResignationOnSave
                            ? 'CONCLUIR RENUNCIA'
                            : matchedReservationBatch && matchedReservationBatch.status !== 'Finalizado' && concludeReservationOnSave
                            ? 'ADJUNTAR RESOLUCIÓN'
                            : 'REGISTRAR'}
                      </button>
                  </div>
              </div>
          </div>
      )}

      {/* MODAL ATENCIÓN ASISTIDA */}
      {isAttendModalOpen && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in">
              <div className={`bg-white rounded-3xl shadow-2xl w-full ${attendStep === 4 ? 'max-w-6xl h-[90vh]' : 'max-w-2xl max-h-[90vh]'} overflow-hidden flex flex-col animate-in zoom-in-95 transition-all duration-300`}>
                  <div className="px-8 py-6 border-b bg-slate-50 flex justify-between items-center shrink-0">
                      <div className="flex flex-col">
                        <h3 className="font-black text-slate-900 uppercase">Atender Expediente</h3>
                        <p className="text-xs font-bold text-primary">{fileToAttend?.number} • {fileToAttend?.subject}</p>
                      </div>
                      <button onClick={() => setIsAttendModalOpen(false)} className="text-slate-400 hover:text-slate-600"><span className="material-symbols-outlined">close</span></button>
                  </div>
                  
                  <div className="p-8 overflow-y-auto flex-1">
                      
                      {/* FLUJO DE PAGOS (DEVOLUCIÓN / TRANSFERENCIA) */}
                      {isPaymentFlow ? (
                          <>
                             {attendStep === 1 && (
                                <div className="flex flex-col gap-5">
                                    <div className="flex flex-col gap-2">
                                        <p className="text-xs font-black text-slate-400 uppercase tracking-widest">Paso 1: Buscar en Padrón de Pagos</p>
                                        <div className="flex gap-2">
                                            <input 
                                                value={paymentQuery} 
                                                onChange={e => setPaymentQuery(e.target.value)} 
                                                onKeyDown={e => e.key === 'Enter' && handleSearchPayment()} 
                                                className="flex-1 h-14 px-5 rounded-2xl border-2 border-slate-100 bg-slate-50 outline-none font-bold focus:border-primary focus:bg-white" 
                                                placeholder="DNI o Nombre del solicitante..." 
                                                autoFocus
                                            />
                                            <button onClick={handleSearchPayment} className="bg-primary text-white px-5 rounded-2xl shadow-lg shadow-primary/20 active:scale-95 transition-all"><span className="material-symbols-outlined">search</span></button>
                                        </div>
                                    </div>
                                    <div className="max-h-60 overflow-y-auto border border-slate-100 rounded-2xl divide-y bg-slate-50/50">
                                        {paymentCandidates.length === 0 ? (
                                            <div className="p-10 text-center text-slate-300 font-bold uppercase text-[10px] tracking-widest italic">No se encontraron pagos</div>
                                        ) : (
                                            paymentCandidates.map(c => {
                                                const isBlocked = c.status === 'En Bloque' || c.status === 'Finalizado';
                                                const wasRejected = c.status === 'Rechazado';
                                                return (
                                                    <button 
                                                        key={c.id} 
                                                        onClick={() => { 
                                                            if (!isBlocked) {
                                                                setSelectedPayment(c); 
                                                                setAttendStep(2); 
                                                            }
                                                        }} 
                                                        disabled={isBlocked}
                                                        className={`w-full p-4 text-left transition-colors flex justify-between items-center group ${isBlocked ? 'opacity-60 cursor-not-allowed bg-slate-100' : 'hover:bg-white'}`}
                                                    >
                                                        <div>
                                                            <div className="flex items-center gap-2">
                                                                <p className="text-sm font-black uppercase text-slate-800">{c.student_name}</p>
                                                                {wasRejected && (
                                                                    <span className="text-[9px] font-black uppercase bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full border border-amber-200">
                                                                        Devolución Rechazada (Apto para Transferencia)
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <p className="text-[10px] text-slate-400 font-bold uppercase tracking-tighter">{c.dni} • S/ {c.amount} • {c.type}</p>
                                                            {isBlocked && (
                                                                <p className="text-[10px] text-red-600 font-bold mt-1 flex items-center gap-1">
                                                                    <span className="material-symbols-outlined text-[12px]">warning</span>
                                                                    Ya tiene un trámite registrado ({c.status})
                                                                </p>
                                                            )}
                                                        </div>
                                                        {!isBlocked && <span className="material-symbols-outlined text-slate-200 group-hover:text-primary transition-colors">chevron_right</span>}
                                                    </button>
                                                );
                                            })
                                        )}
                                    </div>
                                </div>
                             )}

                             {attendStep === 2 && selectedPayment && (
                                <div className="flex flex-col gap-6 animate-in slide-in-from-right-5 duration-300">
                                    <p className="text-xs font-black text-slate-400 uppercase tracking-widest">Paso 2: Confirmar Vinculación</p>
                                    <div className="bg-blue-50 p-6 rounded-2xl border border-blue-100 flex flex-col gap-4">
                                        <div className="flex items-center gap-4">
                                            <div className="size-12 bg-blue-600 text-white rounded-full flex items-center justify-center font-black text-lg shadow-md">
                                                <span className="material-symbols-outlined">payments</span>
                                            </div>
                                            <div>
                                                <p className="text-sm font-black text-slate-900 uppercase">{selectedPayment.student_name}</p>
                                                <p className="text-xs text-blue-700 font-bold uppercase">Monto: S/ {selectedPayment.amount} • {selectedPayment.type}</p>
                                            </div>
                                        </div>
                                        <p className="text-xs text-slate-600 leading-relaxed">
                                            Se vinculará el expediente <b>{fileToAttend?.number}</b> a este registro de pago. El expediente se marcará como <b>ATENDIDO</b> y el registro aparecerá en el módulo de Transferencias/Devoluciones como <b>Apto (Recibido Físico)</b>.
                                        </p>
                                        
                                        {(fileToAttend?.subject.toUpperCase().includes('TRANS') || selectedPayment.type.toUpperCase().includes('TRANS')) && (
                                            <div className="mt-2 flex flex-col gap-2">
                                                <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1">Examen de Destino (Obligatorio)</label>
                                                <input 
                                                    value={targetExam}
                                                    onChange={e => setTargetExam(e.target.value)}
                                                    className="w-full h-12 px-4 rounded-xl border border-blue-200 bg-white font-bold text-sm focus:border-blue-500 outline-none transition-all"
                                                    placeholder="Ej: DIRIMENCIA 2026-I"
                                                    list="exam-suggestions"
                                                    autoFocus
                                                />
                                                <datalist id="exam-suggestions">
                                                    {examSuggestions.map((exam, idx) => (
                                                        <option key={idx} value={exam} />
                                                    ))}
                                                </datalist>
                                            </div>
                                        )}
                                    </div>
                                    <div className="flex justify-between items-center mt-2">
                                        <button onClick={() => setAttendStep(1)} className="text-xs font-black text-slate-400 uppercase tracking-widest hover:text-slate-600 transition-colors">ATRÁS</button>
                                        <button onClick={finalizePaymentAttention} disabled={isSubmitting || ((fileToAttend?.subject.toUpperCase().includes('TRANS') || selectedPayment.type.toUpperCase().includes('TRANS')) && !targetExam.trim())} className="px-8 py-3 bg-slate-900 text-white rounded-xl text-xs font-black uppercase shadow-lg hover:bg-slate-800 transition-all disabled:opacity-50">
                                            {isSubmitting ? 'PROCESANDO...' : 'CONFIRMAR Y FINALIZAR'}
                                        </button>
                                    </div>
                                </div>
                             )}
                          </>
                      ) : (
                          /* FLUJO GENERAL (CONSTANCIAS / INFORMES) */
                          <>
                            {attendStep === 1 && (
                                <div className="flex flex-col gap-5">
                                    <div className="flex flex-col gap-2">
                                        <p className="text-xs font-black text-slate-400 uppercase tracking-widest">Paso 1: Vincular Alumno del Padrón</p>
                                        <div className="flex gap-2">
                                            <input 
                                                value={studentQuery} 
                                                onChange={e => setStudentQuery(e.target.value)} 
                                                onKeyDown={e => e.key === 'Enter' && handleSearchStudent()} 
                                                className="flex-1 h-14 px-5 rounded-2xl border-2 border-slate-100 bg-slate-50 outline-none font-bold focus:border-primary focus:bg-white" 
                                                placeholder="Ingrese DNI o Nombre del alumno..." 
                                                autoFocus
                                            />
                                            <button onClick={handleSearchStudent} className="bg-primary text-white px-5 rounded-2xl shadow-lg shadow-primary/20 active:scale-95 transition-all"><span className="material-symbols-outlined">search</span></button>
                                        </div>
                                    </div>
                                    <div className="max-h-60 overflow-y-auto border border-slate-100 rounded-2xl divide-y bg-slate-50/50">
                                        {candidates.length === 0 ? (
                                            <div className="p-10 text-center text-slate-300 font-bold uppercase text-[10px] tracking-widest italic">No se han realizado búsquedas</div>
                                        ) : (
                                            candidates.map(c => (
                                                <button key={c.id} onClick={() => { setSelectedStudent(c); setAttendStep(2); }} className="w-full p-4 text-left hover:bg-white transition-colors flex justify-between items-center group">
                                                    <div>
                                                        <p className="text-sm font-black uppercase text-slate-800">{c.NOMBRE}</p>
                                                        <p className="text-[10px] text-slate-400 font-bold uppercase tracking-tighter">{c.CODPOSTULANTE} • {c.CARRERA}</p>
                                                    </div>
                                                    <span className="material-symbols-outlined text-slate-200 group-hover:text-primary transition-colors">chevron_right</span>
                                                </button>
                                            ))
                                        )}
                                    </div>
                                </div>
                            )}

                            {attendStep === 2 && selectedStudent && (
                                <div className="flex flex-col gap-6 animate-in slide-in-from-right-5 duration-300">
                                    <p className="text-xs font-black text-slate-400 uppercase tracking-widest">Paso 2: Verificación de Datos</p>
                                    
                                    <div className="bg-slate-50 p-6 rounded-2xl border border-slate-100 flex flex-col gap-4">
                                        <div className="flex items-center gap-4 border-b border-slate-200 pb-4">
                                            <div className="size-12 bg-primary text-white rounded-full flex items-center justify-center font-black text-lg shadow-md shrink-0">
                                                {selectedStudent.NOMBRE.charAt(0)}
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                {isEditingStudent ? (
                                                    <div className="flex flex-col gap-2">
                                                        <input 
                                                            value={editedStudentName} 
                                                            onChange={e => setEditedStudentName(e.target.value)} 
                                                            className="w-full h-10 px-3 rounded-xl border-2 border-primary bg-white outline-none font-bold text-sm uppercase"
                                                            autoFocus
                                                        />
                                                        <div className="flex gap-2">
                                                            <button onClick={handleUpdateStudent} disabled={isSubmitting} className="px-3 py-1 bg-primary text-white rounded-lg text-[10px] font-black uppercase">
                                                                {isSubmitting ? '...' : 'Guardar'}
                                                            </button>
                                                            <button onClick={() => setIsEditingStudent(false)} className="px-3 py-1 bg-slate-200 text-slate-600 rounded-lg text-[10px] font-black uppercase">Cancelar</button>
                                                        </div>
                                                    </div>
                                                ) : (
                                                    <div className="flex items-center justify-between gap-2">
                                                        <div className="min-w-0">
                                                            <p className="text-sm font-black text-slate-900 uppercase truncate">{selectedStudent.NOMBRE}</p>
                                                            <p className="text-xs text-slate-500 font-medium uppercase truncate">{selectedStudent.CARRERA}</p>
                                                        </div>
                                                        <button 
                                                            onClick={() => { setIsEditingStudent(true); setEditedStudentName(selectedStudent.NOMBRE); }} 
                                                            className="p-2 text-slate-400 hover:text-primary transition-colors shrink-0"
                                                            title="Editar nombre"
                                                        >
                                                            <span className="material-symbols-outlined text-[20px]">edit</span>
                                                        </button>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                        
                                        <div className="grid grid-cols-2 gap-4">
                                            <div className="flex flex-col">
                                                <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Código</span>
                                                <span className="text-sm font-bold text-slate-700">{selectedStudent.CODPOSTULANTE}</span>
                                            </div>
                                            <div className="flex flex-col">
                                                <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Modalidad</span>
                                                <span className="text-sm font-bold text-slate-700">{selectedStudent.MODALIDAD}</span>
                                            </div>
                                            <div className="flex flex-col">
                                                <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Semestre</span>
                                                <span className="text-sm font-bold text-slate-700">{selectedStudent.SEMESTRE} - {selectedStudent.ANIO}</span>
                                            </div>
                                            <div className="flex flex-col">
                                                <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Puntaje</span>
                                                <span className="text-sm font-bold text-slate-700">{selectedStudent.NOTA} pts.</span>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="flex justify-between items-center mt-2">
                                        <button onClick={() => setAttendStep(1)} className="text-xs font-black text-slate-400 uppercase tracking-widest hover:text-slate-600 transition-colors">ATRÁS</button>
                                        <button onClick={() => setAttendStep(3)} className="px-8 py-3 bg-slate-900 text-white rounded-xl text-xs font-black uppercase shadow-lg hover:bg-slate-800 transition-all">
                                            CONFIRMAR DATOS
                                        </button>
                                    </div>
                                </div>
                            )}

                            {attendStep === 3 && (
                                <div className="flex flex-col gap-6 animate-in slide-in-from-right-5 duration-300">
                                    <div>
                                        <p className="text-xs font-black text-slate-400 uppercase tracking-widest">Paso 3: Elegir Plantilla y Generar Documento</p>
                                        <h3 className="text-base font-black text-slate-800 mt-1">Seleccione la Plantilla Oficial</h3>
                                        <p className="text-xs text-slate-500">Elija la versión de plantilla con la que desea emitir el informe o constancia para este expediente.</p>
                                    </div>

                                    {/* Tarjetas de Plantillas Disponibles por similitud para este tipo de trámite */}
                                    {(() => {
                                        const subjectUpper = fileToAttend?.subject?.toUpperCase() || '';
                                        const currentTName = selectedTemplate?.name.toUpperCase() || '';
                                        const isRenuncia = subjectUpper.includes('RENUNCIA') || currentTName.includes('RENUNCIA');
                                        const isRect = subjectUpper.includes('RECTIF') || currentTName.includes('RECTIF');
                                        const isInclusion = subjectUpper.includes('INCLUSI') || currentTName.includes('INCLUSI');
                                        const isConstancia = subjectUpper.includes('CONSTANCIA') || currentTName.includes('CONSTANCIA');
                                        const isJudicial = subjectUpper.includes('JUDICIAL') || currentTName.includes('JUDICIAL');
                                        
                                        const relatedTemplates = templates.filter(t => {
                                            const tUpper = t.name.toUpperCase();
                                            if (isRenuncia && tUpper.includes('RENUNCIA')) return true;
                                            if (isRect && tUpper.includes('RECTIF')) return true;
                                            if (isInclusion && tUpper.includes('INCLUSI')) return true;
                                            if (isConstancia && tUpper.includes('CONSTANCIA')) return true;
                                            if (isJudicial && tUpper.includes('JUDICIAL')) return true;
                                            return false;
                                        });

                                        if (relatedTemplates.length <= 1) return null;

                                        return (
                                            <div className="flex flex-col gap-2 bg-slate-50/80 p-4 rounded-2xl border border-slate-200">
                                                <div className="flex items-center justify-between">
                                                    <span className="text-[10px] font-black text-slate-600 uppercase tracking-wider flex items-center gap-1.5">
                                                        <span className="material-symbols-outlined text-[16px] text-primary">auto_awesome</span>
                                                        <span>Versiones encontradas para este trámite ({relatedTemplates.length}):</span>
                                                    </span>
                                                    <span className="text-[10px] text-slate-400 font-bold">Haz clic para elegir</span>
                                                </div>
                                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-1">
                                                    {relatedTemplates.map(t => {
                                                        const isSelected = selectedTemplate?.id === t.id;
                                                        return (
                                                            <div
                                                                key={t.id}
                                                                onClick={() => setSelectedTemplate(t)}
                                                                className={`p-4 rounded-xl border-2 cursor-pointer transition-all flex items-start gap-3 select-none ${
                                                                    isSelected
                                                                        ? 'border-emerald-600 bg-emerald-50/80 shadow-md shadow-emerald-600/10'
                                                                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                                                                }`}
                                                            >
                                                                <span className={`material-symbols-outlined text-[20px] shrink-0 mt-0.5 ${
                                                                    isSelected ? 'text-emerald-600' : 'text-slate-300'
                                                                }`}>
                                                                    {isSelected ? 'check_circle' : 'radio_button_unchecked'}
                                                                </span>
                                                                <div className="min-w-0 flex-1">
                                                                    <p className={`text-xs font-black uppercase truncate ${
                                                                        isSelected ? 'text-emerald-950' : 'text-slate-800'
                                                                    }`}>
                                                                        {t.name}
                                                                    </p>
                                                                    <p className="text-[10px] text-slate-500 line-clamp-1 mt-0.5">
                                                                        {t.description || 'Plantilla oficial de Dirección de Admisión'}
                                                                    </p>
                                                                    <span className="inline-block mt-2 text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                                                                        {t.category || 'Admisión'}
                                                                    </span>
                                                                </div>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                        );
                                    })()}
                                    
                                    {/* Selector Principal Desplegable - SIEMPRE VISIBLE */}
                                    <div className="flex flex-col gap-2">
                                        <label className="text-[11px] font-black text-slate-700 uppercase tracking-wider flex items-center justify-between ml-1">
                                            <span>Plantilla Seleccionada:</span>
                                            <span className="text-[10px] text-slate-400 font-bold">{templates.length} plantillas en el catálogo</span>
                                        </label>
                                        <select 
                                            value={selectedTemplate?.id || ''}
                                            onChange={e => setSelectedTemplate(templates.find(t => t.id === e.target.value) || null)} 
                                            className="h-14 px-5 rounded-2xl border-2 border-slate-200 bg-white font-bold focus:border-primary text-slate-800 shadow-sm text-sm"
                                        >
                                            <option value="">-- Seleccionar Plantilla --</option>
                                            {templates.map(t => (
                                                <option key={t.id} value={t.id}>
                                                    {t.name} [{t.category || 'Admisión'}]
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    {/* Indicador de Confirmación de Plantilla Activa */}
                                    {selectedTemplate && (
                                        <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200 flex items-center justify-between">
                                            <div className="flex items-center gap-2.5">
                                                <span className="material-symbols-outlined text-emerald-600 text-[20px]">description</span>
                                                <div>
                                                    <span className="text-[10px] font-black uppercase tracking-wider text-emerald-800 block">Plantilla activa:</span>
                                                    <span className="text-xs font-black text-emerald-950 uppercase">{selectedTemplate.name}</span>
                                                </div>
                                            </div>
                                            <span className="text-[10px] font-bold text-emerald-700 bg-white px-2.5 py-1 rounded-full uppercase border border-emerald-200 shadow-xs">
                                                Confirmada
                                            </span>
                                        </div>
                                    )}

                                    <div className="flex justify-between items-center mt-6">
                                        <button onClick={() => setAttendStep(2)} className="text-xs font-black text-slate-400 uppercase tracking-widest hover:text-slate-600 transition-colors">ATRÁS</button>
                                        <button 
                                            onClick={prepareManualDataStep} 
                                            disabled={!selectedTemplate} 
                                            className="px-10 py-4 bg-primary text-white rounded-2xl text-xs font-black uppercase shadow-xl shadow-primary/30 active:scale-95 transition-all"
                                        >
                                            CONTINUAR A VISTA PREVIA
                                        </button>
                                    </div>
                                </div>
                            )}

                            {attendStep === 4 && (
                                <div className="flex h-full gap-8 animate-in slide-in-from-right-5 duration-300">
                                    {/* COLUMNA IZQUIERDA: DATOS MANUALES Y RECTIFICACIÓN ASISTIDA */}
                                    <div className="w-[440px] shrink-0 flex flex-col gap-6 overflow-y-auto pr-2 custom-scrollbar">
                                        <div className="flex flex-col gap-2">
                                            <p className="text-xs font-black text-slate-400 uppercase tracking-widest">Paso 4: Completar Datos</p>
                                            <h3 className="font-bold text-slate-800 text-lg leading-tight">Datos Faltantes y Rectificación</h3>
                                            <p className="text-xs text-slate-500">Complete las variables del documento y verifique los ingresos del estudiante.</p>
                                        </div>

                                        {/* Interruptor de Modalidad de Emisión (Solo Constancias) */}
                                        {isConstancia && (
                                            <div className="flex flex-col gap-2 p-3 rounded-2xl border border-slate-200/90 bg-slate-50/70 shadow-xs">
                                                <div className="flex items-center justify-between">
                                                    <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest flex items-center gap-1.5">
                                                        <span className="material-symbols-outlined text-sm text-primary">tune</span>
                                                        Modalidad de Emisión
                                                    </span>
                                                    <span className={`text-[9px] font-black px-2 py-0.5 rounded-full uppercase tracking-wider ${
                                                        constanciaMode === 'digital' 
                                                            ? 'bg-primary/10 text-primary border border-primary/20' 
                                                            : 'bg-slate-800 text-white'
                                                    }`}>
                                                        {constanciaMode === 'digital' ? 'Con Firmas Digitales' : 'Para Firma Manuscrita'}
                                                    </span>
                                                </div>
                                                <div className="grid grid-cols-2 gap-1.5 bg-slate-200/70 p-1 rounded-xl">
                                                    <button
                                                        type="button"
                                                        onClick={() => setConstanciaMode('digital')}
                                                        className={`h-10 rounded-lg text-xs font-black transition-all flex items-center justify-center gap-1.5 ${
                                                            constanciaMode === 'digital'
                                                                ? 'bg-primary text-white shadow-md active:scale-95'
                                                                : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                                                        }`}
                                                    >
                                                        <span className="material-symbols-outlined text-base">mark_email_read</span>
                                                        <span>VIRTUAL</span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setConstanciaMode('fisico')}
                                                        className={`h-10 rounded-lg text-xs font-black transition-all flex items-center justify-center gap-1.5 ${
                                                            constanciaMode === 'fisico'
                                                                ? 'bg-slate-900 text-white shadow-md active:scale-95'
                                                                : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                                                        }`}
                                                    >
                                                        <span className="material-symbols-outlined text-base">print</span>
                                                        <span>EN FÍSICO</span>
                                                    </button>
                                                </div>
                                                <p className="text-[10px] text-slate-500 leading-tight">
                                                    {constanciaMode === 'digital'
                                                        ? 'Se estamparán firmas digitales oficiales y se enviará al correo del estudiante.'
                                                        : 'Se omitirán las firmas de la plantilla para su suscripción y sellado físico.'}
                                                </p>
                                            </div>
                                        )}

                                        <div className="flex flex-col gap-4">
                                            {/* Selector de Autoridad Destinataria (Actas de Sesiones) */}
                                            {(detectedVariables.includes('AUTORIDAD_NOMBRE') || 
                                              detectedVariables.includes('AUTORIDAD_CARGO') || 
                                              detectedVariables.includes('A_NOMBRE') || 
                                              detectedVariables.includes('A_CARGO') ||
                                              selectedTemplate?.name?.toUpperCase().includes('ESTUDIANTE')) && (
                                                <div className="flex flex-col gap-2 p-3.5 rounded-xl border border-indigo-200/90 bg-indigo-50/50">
                                                    <div className="flex items-center justify-between">
                                                        <div className="flex items-center gap-1.5">
                                                            <span className="material-symbols-outlined text-indigo-700 text-base">badge</span>
                                                            <span className="text-xs font-bold text-indigo-950">Destinatario / Autoridad Universitaria</span>
                                                        </div>
                                                        <span className="text-[9px] font-black text-indigo-700 bg-indigo-100/70 border border-indigo-200 px-2 py-0.5 rounded-full uppercase tracking-wider flex items-center gap-1">
                                                            <span className="material-symbols-outlined text-[12px]">how_to_reg</span>
                                                            Actas de Sesiones
                                                        </span>
                                                    </div>
                                                    <select
                                                        value={selectedAuthorityId}
                                                        onChange={e => {
                                                            const authId = e.target.value;
                                                            setSelectedAuthorityId(authId);
                                                            const chosen = authorities.find(a => a.id === authId);
                                                            if (chosen) {
                                                                setManualValues(prev => ({
                                                                    ...prev,
                                                                    AUTORIDAD_NOMBRE: chosen.formattedName,
                                                                    AUTORIDAD_CARGO: chosen.formattedCargo,
                                                                    A_NOMBRE: chosen.formattedName,
                                                                    A_CARGO: chosen.formattedCargo
                                                                }));
                                                            }
                                                        }}
                                                        className="h-11 px-3 rounded-lg border border-indigo-200 bg-white font-semibold text-slate-800 text-xs outline-none focus:border-indigo-600 cursor-pointer shadow-sm"
                                                    >
                                                        <option value="">-- Seleccione una Autoridad Registrada --</option>
                                                        {authorities.map(a => (
                                                            <option key={a.id} value={a.id}>
                                                                {a.formattedName} — {a.formattedCargo}
                                                            </option>
                                                        ))}
                                                    </select>
                                                    <p className="text-[10px] text-indigo-600/90 font-medium">
                                                        Al seleccionar una autoridad, se rellenarán automáticamente el Nombre y Cargo oficial en el informe.
                                                    </p>
                                                </div>
                                            )}

                                            {detectedVariables.length === 0 ? (
                                                <div className="p-4 bg-green-50 text-green-700 rounded-xl text-xs font-bold flex items-center gap-2">
                                                    <span className="material-symbols-outlined">check_circle</span>
                                                    Todos los datos están completos.
                                                </div>
                                            ) : (
                                                detectedVariables.map(variable => {
                                                    const isStudentCodeVar = ['codigo_estudi', 'codigo_estudiante', 'CODIGO_ESTUDIANTE'].includes(variable);
                                                    return (
                                                    <label key={variable} className="flex flex-col gap-1.5">
                                                        <div className="flex items-center justify-between ml-1">
                                                            <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">
                                                                {variable === 'AUTORIDAD_NOMBRE' ? 'NOMBRE DE LA AUTORIDAD DESTINATARIA (A:)' :
                                                                 variable === 'AUTORIDAD_CARGO' ? 'CARGO DE LA AUTORIDAD DESTINATARIA' :
                                                                 variable === 'ASUNTO' ? 'ASUNTO DEL INFORME' :
                                                                 variable === 'INFORME' ? 'N° DE INFORME OFICIAL' :
                                                                 variable === 'NOMBRECORRE' ? 'NOMBRE RECTIFICADO' :
                                                                 isStudentCodeVar ? 'CÓDIGO DE ESTUDIANTE (DIRA / FACULTAD)' : variable}
                                                            </span>
                                                            {variable === 'NOMBRECORRE' && (
                                                                <span className="text-[9px] font-black text-primary bg-primary/10 px-2 py-0.5 rounded-full uppercase tracking-wider">
                                                                    Nombre Rectificado
                                                                </span>
                                                            )}
                                                            {isStudentCodeVar && (
                                                                <span className="text-[9px] font-black text-blue-700 bg-blue-50 border border-blue-200/80 px-2 py-0.5 rounded-full uppercase tracking-wider flex items-center gap-1">
                                                                    <span className="material-symbols-outlined text-[11px]">badge</span>
                                                                    Matrícula DIRA (Manual)
                                                                </span>
                                                            )}
                                                            {variable === 'INFORME' && (
                                                                <button
                                                                    type="button"
                                                                    onClick={async (e) => {
                                                                        e.preventDefault();
                                                                        const nextNum = await getNextReportNumber();
                                                                        setManualValues(prev => ({ ...prev, INFORME: nextNum }));
                                                                    }}
                                                                    className="text-[9px] font-black text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-2 py-0.5 rounded-full uppercase tracking-wider flex items-center gap-1 transition-colors"
                                                                    title="Sincronizar con el último correlativo registrado"
                                                                >
                                                                    <span className="material-symbols-outlined text-[12px]">sync</span>
                                                                    Correlativo automático
                                                                </button>
                                                            )}
                                                        </div>
                                                        <input 
                                                            value={manualValues[variable] || ''}
                                                            onChange={e => setManualValues(prev => ({...prev, [variable]: e.target.value}))}
                                                            className={`h-12 px-4 rounded-xl border ${
                                                                variable === 'NOMBRECORRE' 
                                                                    ? 'border-primary/50 bg-primary/[0.02] focus:border-primary font-black uppercase text-primary' 
                                                                    : isStudentCodeVar
                                                                    ? 'border-blue-300 bg-blue-50/30 font-bold text-slate-800 focus:bg-white focus:border-blue-600'
                                                                    : 'border-slate-200 bg-slate-50 font-bold text-slate-800 focus:bg-white focus:border-primary'
                                                            } text-sm outline-none transition-all`}
                                                            placeholder={
                                                                isStudentCodeVar
                                                                    ? 'Ejm: 210450 (Código de estudiante asignado por DIRA)...'
                                                                    : `Ingrese ${variable}...`
                                                            }
                                                        />
                                                    </label>
                                                    );
                                                })
                                            )}

                                            {/* Tarjeta Compacta: Actualizar en Padrón de Ingresantes */}
                                            {(isRectificationTemplate(selectedTemplate?.name, fileToAttend?.subject) || detectedVariables.includes('NOMBRECORRE') || manualValues['NOMBRECORRE'] !== undefined) && (
                                                <div className="flex flex-col gap-2 p-3 rounded-xl border border-slate-200/90 bg-slate-50/50">
                                                    {/* Cabecera Compacta */}
                                                    <div className="flex items-center justify-between gap-2">
                                                        <div className="flex items-center gap-1.5">
                                                            <span className="material-symbols-outlined text-emerald-600 text-base">how_to_reg</span>
                                                            <span className="text-xs font-bold text-slate-700">Actualizar en Padrón de Ingresantes</span>
                                                            {matchingAdmissions.length > 0 && (
                                                                <span className="text-[10px] font-medium text-slate-400">
                                                                    ({selectedAdmissionIds.length}/{matchingAdmissions.length})
                                                                </span>
                                                            )}
                                                        </div>
                                                        {matchingAdmissions.length > 1 && (
                                                            <div className="flex items-center gap-1.5 text-[10px]">
                                                                <button
                                                                    type="button"
                                                                    onClick={selectAllAdmissions}
                                                                    disabled={isLoadingAdmissions}
                                                                    className="text-emerald-700 hover:text-emerald-800 font-semibold"
                                                                >
                                                                    Todos
                                                                </button>
                                                                <span className="text-slate-300">•</span>
                                                                <button
                                                                    type="button"
                                                                    onClick={deselectAllAdmissions}
                                                                    disabled={isLoadingAdmissions}
                                                                    className="text-slate-400 hover:text-slate-600"
                                                                >
                                                                    Ninguno
                                                                </button>
                                                            </div>
                                                        )}
                                                    </div>

                                                    {/* Previsualización en una sola línea del cambio de nombre */}
                                                    <div className="flex items-center gap-1.5 text-[11px] px-2 py-1 bg-white rounded border border-slate-200/70">
                                                        <span className="text-slate-400 text-[10px] font-bold uppercase tracking-wider shrink-0">Nombre:</span>
                                                        <span className="text-slate-400 line-through truncate max-w-[150px]" title={selectedStudent?.NOMBRE}>
                                                            {selectedStudent?.NOMBRE}
                                                        </span>
                                                        <span className="text-slate-300">➔</span>
                                                        <span className={`font-semibold uppercase truncate ${manualValues['NOMBRECORRE']?.trim() ? 'text-emerald-700' : 'text-slate-400 italic'}`} title={manualValues['NOMBRECORRE'] || ''}>
                                                            {manualValues['NOMBRECORRE']?.trim() ? manualValues['NOMBRECORRE'].trim().toUpperCase() : '(Escriba en NOMBRECORRE)'}
                                                        </span>
                                                    </div>

                                                    {/* Lista Compacta en Una Sola Línea por Fila */}
                                                    {isLoadingAdmissions ? (
                                                        <div className="flex items-center justify-center py-2.5 bg-white rounded-lg border border-slate-100 text-slate-400 text-xs font-medium gap-1.5">
                                                            <span className="material-symbols-outlined animate-spin text-sm">progress_activity</span>
                                                            Buscando ingresos asociados...
                                                        </div>
                                                    ) : matchingAdmissions.length === 0 ? (
                                                        <div className="py-2 px-2.5 bg-white rounded-lg border border-slate-200/80 text-slate-400 text-[11px] text-center">
                                                            No se encontraron otros ingresos asociados.
                                                        </div>
                                                    ) : (
                                                        <div className="max-h-40 overflow-y-auto divide-y divide-slate-100 bg-white rounded-lg border border-slate-200/80 custom-scrollbar">
                                                            {matchingAdmissions.map(adm => {
                                                                const isSelected = selectedAdmissionIds.includes(adm.id);
                                                                return (
                                                                    <label
                                                                        key={adm.id}
                                                                        className={`flex items-center gap-2 px-2.5 py-1.5 cursor-pointer select-none text-[11px] transition-colors ${
                                                                            isSelected ? 'bg-emerald-50/30' : 'hover:bg-slate-50/70 opacity-60'
                                                                        }`}
                                                                    >
                                                                        <input
                                                                            type="checkbox"
                                                                            checked={isSelected}
                                                                            onChange={() => toggleAdmissionSelection(adm.id)}
                                                                            className="w-3.5 h-3.5 rounded text-emerald-600 border-slate-300 focus:ring-0 cursor-pointer shrink-0"
                                                                        />

                                                                        {/* Carrera Principal */}
                                                                        <span className={`font-bold uppercase truncate flex-1 min-w-0 ${isSelected ? 'text-slate-700' : 'text-slate-500'}`} title={adm.CARRERA}>
                                                                            {adm.CARRERA}
                                                                        </span>

                                                                        {/* Semestre / Año */}
                                                                        <span className="shrink-0 text-[10px] font-semibold text-slate-500">
                                                                            {adm.ANIO}-{adm.SEMESTRE}
                                                                        </span>

                                                                        {/* Modalidad (discreta) */}
                                                                        {adm.MODALIDAD && (
                                                                            <span className="shrink-0 text-[10px] text-slate-400 max-w-[110px] truncate hidden sm:inline" title={adm.MODALIDAD}>
                                                                                • {adm.MODALIDAD}
                                                                            </span>
                                                                        )}

                                                                        {/* Código de postulante */}
                                                                        {adm.CODPOSTULANTE && (
                                                                            <span className="shrink-0 text-[10px] font-mono text-slate-400">
                                                                                Cód: {adm.CODPOSTULANTE}
                                                                            </span>
                                                                        )}

                                                                        {/* Badge 'Actual' */}
                                                                        {adm.isCurrent && (
                                                                            <span className="shrink-0 text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                                                                                Actual
                                                                            </span>
                                                                        )}
                                                                    </label>
                                                                );
                                                            })}
                                                        </div>
                                                    )}

                                                    {/* Búsqueda manual colapsable y discreta */}
                                                    {!showExtraSearch ? (
                                                        <button
                                                            type="button"
                                                            onClick={() => setShowExtraSearch(true)}
                                                            className="text-[10px] text-slate-400 hover:text-slate-600 flex items-center gap-1 transition-colors self-start pl-0.5 pt-0.5"
                                                        >
                                                            <span className="material-symbols-outlined text-[13px]">person_search</span>
                                                            <span>Buscar otro ingreso por DNI o Nombre</span>
                                                        </button>
                                                    ) : (
                                                        <div className="p-2 bg-white rounded-lg border border-slate-200 flex flex-col gap-1.5">
                                                            <div className="flex items-center justify-between text-[10px] text-slate-400 font-medium">
                                                                <span>Buscar registro adicional:</span>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setShowExtraSearch(false)}
                                                                    className="hover:text-slate-600 font-bold"
                                                                >
                                                                    Cerrar
                                                                </button>
                                                            </div>
                                                            <div className="flex gap-1.5">
                                                                <input
                                                                    type="text"
                                                                    value={customSearchAdmissionTerm}
                                                                    onChange={e => setCustomSearchAdmissionTerm(e.target.value)}
                                                                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleManualSearchAdmissions(); } }}
                                                                    placeholder="DNI o Nombre..."
                                                                    className="flex-1 h-7 px-2 rounded border border-slate-200 bg-slate-50 text-[11px] text-slate-700 focus:bg-white focus:border-emerald-500 outline-none"
                                                                />
                                                                <button
                                                                    type="button"
                                                                    onClick={handleManualSearchAdmissions}
                                                                    disabled={isLoadingAdmissions || !customSearchAdmissionTerm.trim()}
                                                                    className="h-7 px-2.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold transition-all disabled:opacity-40 flex items-center gap-1"
                                                                >
                                                                    <span className="material-symbols-outlined text-xs">search</span>
                                                                    Buscar
                                                                </button>
                                                            </div>
                                                        </div>
                                                    )}

                                                    <div className="text-[10px] text-slate-400 flex items-center gap-1">
                                                        <span className="material-symbols-outlined text-xs text-emerald-600">check_circle</span>
                                                        <span>Solo los registros marcados se actualizarán con el nuevo nombre.</span>
                                                    </div>
                                                </div>
                                            )}

                                            {/* Correo del Estudiante (Solo Constancias Virtuales) */}
                                            {isConstancia && constanciaMode === 'digital' && (
                                                <div className="flex flex-col gap-4 mt-4 border-t border-slate-100 pt-4 animate-in fade-in-50 duration-200">
                                                    <label className="flex flex-col gap-1.5">
                                                        <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest ml-1">Correo del Estudiante</span>
                                                        <input 
                                                            type="email"
                                                            required
                                                            value={studentEmail}
                                                            onChange={e => setStudentEmail(e.target.value)}
                                                            className="h-12 px-4 rounded-xl border border-slate-200 bg-slate-50 font-bold text-sm focus:bg-white focus:border-primary outline-none transition-all"
                                                            placeholder="alumno@email.com"
                                                        />
                                                        <span className="text-[10px] text-slate-400 ml-1">La constancia se generará y se enviará automáticamente de forma directa a este correo.</span>
                                                    </label>
                                                </div>
                                            )}
                                        </div>

                                        <div className="mt-auto pt-4 border-t border-slate-100 flex flex-col gap-3">
                                            <button 
                                                onClick={finalizeAndDownload} 
                                                disabled={isSubmitting || (isConstancia && constanciaMode === 'digital' && !studentEmail.trim())}
                                                className={`w-full h-14 ${
                                                    isConstancia && constanciaMode === 'fisico' 
                                                        ? 'bg-slate-900 hover:bg-slate-800 shadow-slate-900/30' 
                                                        : 'bg-primary shadow-primary/30'
                                                } text-white rounded-2xl text-xs font-black uppercase shadow-xl active:scale-95 transition-all flex items-center justify-center gap-2 mt-2 disabled:opacity-50`}
                                            >
                                                {isSubmitting ? (
                                                    <span className="material-symbols-outlined animate-spin">progress_activity</span>
                                                ) : (
                                                    <span className="material-symbols-outlined">
                                                        {isConstancia ? (constanciaMode === 'digital' ? 'mail' : 'print') : 'download'}
                                                    </span>
                                                )}
                                                {isSubmitting 
                                                    ? 'PROCESANDO...' 
                                                    : isConstancia 
                                                        ? (constanciaMode === 'digital' ? 'FINALIZAR Y ENVIAR AL CORREO' : 'FINALIZAR Y DESCARGAR CONSTANCIA FÍSICA')
                                                        : 'FINALIZAR Y DESCARGAR INFORME'
                                                }
                                            </button>
                                            <button onClick={() => setAttendStep(3)} className="w-full py-3 text-xs font-black text-slate-400 uppercase tracking-widest hover:text-slate-600 transition-colors">
                                                ATRÁS
                                            </button>
                                        </div>
                                    </div>

                                    {/* COLUMNA DERECHA: VISTA PREVIA */}
                                    <div className="flex-1 bg-slate-100 rounded-2xl border border-slate-200 overflow-hidden flex flex-col relative">
                                        <div className="absolute top-4 right-4 z-10 bg-white/80 backdrop-blur px-3 py-1 rounded-full text-[10px] font-bold text-slate-500 border border-slate-200 shadow-sm">
                                            VISTA PREVIA
                                        </div>
                                        <div className="flex-1 overflow-auto p-8 flex justify-center">
                                            <div className="origin-top scale-75 md:scale-90 lg:scale-100 transition-transform shadow-2xl">
                                                <div 
                                                    ref={previewRef}
                                                    className="bg-white p-[25mm] relative"
                                                    style={{ width: '210mm', height: '296.5mm', overflow: 'hidden', boxSizing: 'border-box' }}
                                                    dangerouslySetInnerHTML={{ __html: getProcessedContent() }}
                                                />
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            )}
                          </>
                      )}
                  </div>
              </div>
          </div>
      )}

      {/* MODAL REGISTRO SALIDA (PARA OTROS) */}
      {isOutgoingModalOpen && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in zoom-in-95">
              <div className="bg-white rounded-3xl shadow-2xl w-full max-w-lg overflow-hidden flex flex-col">
                  <div className="px-8 py-6 border-b flex justify-between items-center bg-slate-50">
                      <div className="flex flex-col">
                        <h3 className="font-black text-slate-900 uppercase tracking-tight">ATENDER CON DOCUMENTO</h3>
                        <p className="text-xs font-bold text-primary">Exp: {fileToAttend?.number}</p>
                      </div>
                      <button onClick={() => setIsOutgoingModalOpen(false)} className="text-slate-400 hover:text-slate-600"><span className="material-symbols-outlined">close</span></button>
                  </div>
                  <div className="p-8 flex flex-col gap-5 overflow-y-auto max-h-[70vh]">
                      <div className="grid grid-cols-2 gap-4">
                          <label className="flex flex-col gap-1">
                              <span className="text-[10px] font-black text-slate-500 uppercase">Tipo</span>
                              <select
                                value={outgoingDocType}
                                onChange={async e => {
                                  const nextType = e.target.value;
                                  setOutgoingDocType(nextType);
                                  if (nextType === 'Informe' && !outgoingDocNumber.trim()) {
                                    const nextNum = await getNextReportNumber();
                                    setOutgoingDocNumber(nextNum);
                                  }
                                }}
                                className="h-12 px-3 rounded-xl border-2 border-slate-100 bg-slate-50 text-sm font-bold"
                              >
                                <option>Oficio</option><option>Informe</option><option>Circular</option><option>Carta</option><option>Proveido</option>
                              </select>
                          </label>
                          <label className="flex flex-col gap-1">
                              <span className="text-[10px] font-black text-slate-500 uppercase">Nº Documento</span>
                              <input value={outgoingDocNumber} onChange={e => setOutgoingDocNumber(e.target.value)} className="h-12 px-4 rounded-xl border-2 border-slate-100 bg-slate-50 font-bold text-sm" placeholder="Ej: 015-2024" autoFocus />
                          </label>
                      </div>
                      <div className="grid grid-cols-2 gap-4">
                          <label className="flex flex-col gap-1">
                              <span className="text-[10px] font-black text-slate-500 uppercase">Referencia</span>
                              <input value={outgoingRefNumber} onChange={e => setOutgoingRefNumber(e.target.value)} className="h-12 px-4 rounded-xl border-2 border-slate-100 bg-slate-50 text-sm font-bold" placeholder="Expediente de origen" />
                          </label>
                          {!isCustomOutgoingDestination ? (
                              <div className="flex flex-col gap-1">
                                  <span className="text-[10px] font-black text-slate-500 uppercase">Destino</span>
                                  <select 
                                      value={outgoingDestination} 
                                      onChange={e => {
                                          if (e.target.value === '__custom__') {
                                              setIsCustomOutgoingDestination(true);
                                              setOutgoingDestination('');
                                          } else {
                                              setOutgoingDestination(e.target.value);
                                          }
                                      }} 
                                      className="h-12 px-3 rounded-xl border-2 border-slate-100 bg-slate-50 text-sm font-bold uppercase focus:bg-white focus:border-primary outline-none transition-all"
                                  >
                                      <option value="">-- SELECCIONE DESTINO DE LA LISTA --</option>
                                      {outgoingDestinationSuggestions.map(dest => (
                                          <option key={dest} value={dest}>{dest}</option>
                                      ))}
                                      <option value="__custom__">➕ OTRO / ESCRIBIR NUEVO DESTINO...</option>
                                  </select>
                              </div>
                          ) : (
                              <div className="flex flex-col gap-1 animate-in fade-in">
                                  <div className="flex items-center justify-between">
                                      <span className="text-[10px] font-black text-primary uppercase flex items-center gap-1">
                                          <span className="material-symbols-outlined text-[13px]">edit</span>
                                          Nuevo Destino
                                      </span>
                                      <button
                                          type="button"
                                          onClick={() => {
                                              setIsCustomOutgoingDestination(false);
                                              if (!outgoingDestinationSuggestions.includes(outgoingDestination)) {
                                                  setOutgoingDestination('');
                                              }
                                          }}
                                          className="text-[10px] font-bold text-slate-500 hover:text-slate-800 flex items-center gap-1 hover:underline"
                                      >
                                          <span className="material-symbols-outlined text-[13px]">list</span>
                                          Elegir de lista
                                      </button>
                                  </div>
                                  <div className="relative flex items-center">
                                      <input 
                                          type="text" 
                                          list="incoming-destinos-datalist"
                                          value={outgoingDestination} 
                                          onChange={e => setOutgoingDestination(e.target.value.toUpperCase())} 
                                          className="w-full h-12 px-4 rounded-xl border-2 border-primary/40 bg-primary/5 text-sm font-bold uppercase focus:bg-white focus:border-primary outline-none transition-all" 
                                          placeholder="Escriba el nombre del destino..." 
                                          autoFocus
                                      />
                                      <datalist id="incoming-destinos-datalist">
                                          {outgoingDestinationSuggestions.map(d => (
                                              <option key={d} value={d} />
                                          ))}
                                      </datalist>
                                  </div>
                              </div>
                          )}
                      </div>
                      <label className="flex flex-col gap-1">
                          <span className="text-[10px] font-black text-slate-500 uppercase">Asunto</span>
                          <textarea value={outgoingSubject} onChange={e => setOutgoingSubject(e.target.value.toUpperCase())} className="h-24 p-4 rounded-xl border-2 border-slate-100 bg-slate-50 text-xs font-bold resize-none" placeholder="Detalle el asunto..." />
                      </label>
                      
                      <div className="border-t pt-4 flex flex-col gap-4">
                        <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest block">Adjuntar Documentación PDF</span>
                        <input value={outgoingDriveUrl} onChange={e => setOutgoingDriveUrl(e.target.value)} className="h-12 px-4 rounded-xl border-2 border-slate-100 bg-slate-50 text-xs font-mono" placeholder="Pegar enlace de Google Drive..." />
                        <div className="relative">
                            <input type="file" ref={outgoingFileInputRef} onChange={e => setOutgoingFile(e.target.files?.[0] || null)} className="hidden" accept=".pdf" />
                            <button onClick={() => outgoingFileInputRef.current?.click()} className={`w-full h-14 border-2 border-dashed rounded-2xl flex items-center justify-center gap-3 text-xs font-black uppercase transition-all ${outgoingFile ? 'border-primary bg-primary/5 text-primary' : 'border-slate-200 text-slate-400 hover:bg-slate-50'}`}>
                                <span className="material-symbols-outlined">{outgoingFile ? 'verified' : 'upload_file'}</span>
                                {outgoingFile ? outgoingFile.name : 'SUBIR ARCHIVO PDF LOCAL'}
                            </button>
                        </div>
                      </div>
                  </div>
                  <div className="px-8 py-6 bg-slate-50 border-t flex justify-end gap-3">
                      <button onClick={() => setIsOutgoingModalOpen(false)} className="px-6 py-2 text-xs font-black uppercase text-slate-400 hover:text-slate-600">Cancelar</button>
                      <button onClick={handleRegisterOutgoing} disabled={isSubmitting || !outgoingDocNumber || !outgoingSubject} className="px-10 py-4 bg-primary text-white rounded-2xl text-xs font-black uppercase shadow-xl shadow-primary/30 active:scale-95 transition-all">
                          {isSubmitting ? 'GUARDANDO...' : 'REGISTRAR Y ATENDER'}
                      </button>
                  </div>
              </div>
          </div>
      )}

      {/* HEADER & FILTROS */}
      <div className="flex flex-wrap items-end justify-between gap-4 shrink-0">
        <div className="flex flex-col gap-2">
            <h1 className="text-slate-900 text-3xl font-black leading-tight tracking-tight">
                {user.role === 'Operador' && !user.permissions?.includes('view_expedientes') ? 'Mis Expedientes Asignados' : 'Expedientes Entrantes'}
            </h1>
            <p className="text-slate-500 text-sm font-medium">
                {user.role === 'Operador' && !user.permissions?.includes('view_expedientes') 
                    ? 'Lista de expedientes asignados para tu atención y seguimiento.' 
                    : 'Registro único con acumulación de reingresos y atención asistida.'}
            </p>
        </div>
        <div className="flex gap-2">
            {/* Solo se permite Importar o Registrar a Administradores, Directores o a Operadores con el permiso general de ver todos los expedientes */}
            {(user.role === 'Administrador' || (user.role === 'Operador' && user.permissions?.includes('view_expedientes') && user.permissions?.includes('upload_csv'))) && (
              <button onClick={() => setIsImportModalOpen(true)} className="flex items-center gap-2 bg-white border border-slate-200 hover:bg-slate-50 h-12 px-6 rounded-xl font-black text-xs uppercase shadow-sm transition-all"><span className="material-symbols-outlined">upload_file</span>Importar</button>
            )}
            {(user.role === 'Administrador' || user.role === 'Director' || (user.role === 'Operador' && user.permissions?.includes('view_expedientes'))) && (
              <button onClick={() => setIsModalOpen(true)} className="flex items-center gap-2 bg-slate-900 hover:bg-slate-800 text-white h-12 px-6 rounded-xl font-black text-xs uppercase shadow-xl transition-all active:scale-95"><span className="material-symbols-outlined">add</span>Registrar</button>
            )}
        </div>
      </div>
      
      <div className="flex flex-col lg:flex-row gap-4 justify-between items-center bg-white p-4 rounded-xl border border-slate-200 shadow-sm shrink-0">
        <div className="w-full lg:w-96 relative">
          <span className="material-symbols-outlined absolute left-3 top-2.5 text-slate-400">search</span>
          <input 
            value={searchQuery} 
            onChange={e => setSearchQuery(e.target.value)} 
            className="w-full h-10 pl-10 pr-4 rounded-lg border border-slate-200 bg-slate-50 text-sm focus:bg-white outline-none focus:ring-2 focus:ring-primary/20 transition-all" 
            placeholder="Buscar por número o asunto..." 
          />
        </div>
        <div className="flex gap-2">
            {(user.role === 'Operador' && !user.permissions?.includes('view_expedientes') 
                ? ['Asignados a Mí', 'Todos', 'Pendiente', 'Atendido'] 
                : ['Todos', 'Pendiente', 'Atendido', 'Asignados a Mí']
            ).map(f => (
                <button 
                    key={f} 
                    onClick={() => setCurrentFilter(f)} 
                    className={`px-4 py-1.5 rounded-full text-[10px] font-black uppercase border transition-all ${currentFilter === f ? 'bg-slate-800 text-white shadow-md' : 'bg-white text-slate-500 hover:bg-slate-50 border-slate-200'}`}
                >
                    {f === 'Asignados a Mí' && user.role === 'Operador' && !user.permissions?.includes('view_expedientes') ? 'Pendientes de Atención' : f}
                </button>
            ))}
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden flex-1 flex flex-col relative">
        {loading ? (
             <div className="flex-1 flex flex-col items-center justify-center min-h-[300px]">
                 <span className="material-symbols-outlined text-4xl text-primary animate-spin">progress_activity</span>
                 <p className="text-slate-400 font-bold uppercase text-[10px] tracking-widest mt-4">Sincronizando Base de Datos...</p>
             </div>
        ) : (
            <div className="flex-1 overflow-auto">
                <table className="w-full text-left border-collapse min-w-[900px]">
                    <thead className="sticky top-0 z-20 bg-slate-50 border-b shadow-sm">
                        <tr>
                            <th className="px-6 py-4 text-slate-500 text-[10px] font-black uppercase w-32 tracking-widest">Nº Exp</th>
                            <th className="px-6 py-4 text-slate-500 text-[10px] font-black uppercase tracking-widest">Asunto</th>
                            <th className="px-6 py-4 text-slate-500 text-[10px] font-black uppercase w-48 tracking-widest">Último Ingreso</th>
                            <th className="px-6 py-4 text-slate-500 text-[10px] font-black uppercase w-36 tracking-widest">Estado</th>
                            <th className="px-6 py-4 text-slate-500 text-[10px] font-black uppercase text-center w-52 tracking-widest">Referencia / Salida</th>
                            <th className="px-6 py-4 text-slate-500 text-[10px] font-black uppercase text-right w-40 pr-10 tracking-widest">Gestión</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                        {files.length === 0 ? (
                            <tr><td colSpan={6} className="py-20 text-center text-slate-300 font-black uppercase text-xs tracking-widest">No hay expedientes para mostrar</td></tr>
                        ) : (
                            files.map((file) => {
                                const assignedUser = file.assigned_to ? operators.find(op => op.id === file.assigned_to) : null;
                                const isAssignedToCurrentUser = file.assigned_to === user.id;
                                return (
                                <tr 
                                    key={file.id} 
                                    className={`transition-colors group ${
                                        isAssignedToCurrentUser && file.assignment_status === 'pending'
                                            ? 'bg-orange-50/70 hover:bg-orange-100/80 border-l-4 border-l-orange-500' 
                                            : file.assignment_status === 'completed' && file.status === 'Pendiente'
                                                ? 'bg-indigo-50/30 hover:bg-indigo-100/40 border-l-4 border-l-indigo-400'
                                                : file.status === 'Pendiente' 
                                                    ? 'bg-amber-50/40 hover:bg-amber-100/50' 
                                                    : 'hover:bg-slate-50'
                                    }`}
                                >
                                    <td className="px-6 py-5 font-mono font-bold text-slate-700 text-sm group-hover:text-primary transition-colors flex items-center gap-2">
                                        {file.number}
                                        {file.count > 1 && (
                                            <span className="bg-amber-100 text-amber-700 text-[10px] px-2 py-0.5 rounded-full border border-amber-200 shrink-0 font-mono">
                                                x{file.count}
                                            </span>
                                        )}
                                    </td>
                                    <td className="px-6 py-5">
                                        <div className="flex flex-col">
                                            <p className="text-slate-900 text-sm font-black uppercase leading-snug whitespace-normal break-words">{file.subject}</p>
                                            
                                            {assignedUser && (
                                                <div className="mt-2.5 flex flex-col gap-2">
                                                    <div className="flex items-center flex-wrap gap-2">
                                                        {file.assignment_status === 'completed' ? (
                                                            file.status === 'Pendiente' ? (
                                                                <span className="inline-flex items-center gap-1.5 bg-indigo-50 text-indigo-800 text-[10px] font-black uppercase px-2.5 py-1 rounded-md border border-indigo-200 shadow-sm">
                                                                    <span className="material-symbols-outlined text-[13px] text-indigo-500">reply_all</span>
                                                                    Retornado / Listo para Atender (por {assignedUser.name})
                                                                </span>
                                                            ) : (
                                                                <span className="inline-flex items-center gap-1 bg-green-50 text-green-700 text-[10px] font-black uppercase px-2 py-0.5 rounded-md border border-green-100">
                                                                    <span className="material-symbols-outlined text-[12px]">check_circle</span>
                                                                    Atendido por {assignedUser.name}
                                                                </span>
                                                            )
                                                        ) : (
                                                            <span className="inline-flex items-center gap-1 bg-orange-50 text-orange-800 text-[10px] font-black uppercase px-2 py-0.5 rounded-md border border-orange-200 shadow-sm">
                                                                    <span className="material-symbols-outlined text-[12px] animate-pulse text-orange-500">pending</span>
                                                                    Asignado a {assignedUser.name} ({getDaysElapsed(file.assigned_at)})
                                                            </span>
                                                        )}
                                                        
                                                        <button 
                                                            onClick={(e) => { e.stopPropagation(); toggleFileDetails(file.id); }}
                                                            className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800 hover:bg-slate-100 active:scale-95 transition-all text-[9px] font-black uppercase bg-slate-50 px-2 py-0.5 rounded-md border border-slate-200"
                                                        >
                                                            <span className="material-symbols-outlined text-[11px] transition-transform duration-200">
                                                                {expandedFiles[file.id] ? 'unfold_less' : 'info'}
                                                            </span>
                                                            <span>{expandedFiles[file.id] ? 'Menos' : 'Ver Detalles'}</span>
                                                        </button>
                                                    </div>

                                                    {expandedFiles[file.id] && (
                                                        <div className="flex flex-wrap items-center gap-2 bg-slate-50/50 p-2.5 rounded-lg border border-slate-100 mt-0.5 w-full">
                                                            <span className={`text-[9px] font-black uppercase px-2 py-0.5 rounded-md border ${file.assignment_type === 'info' ? 'bg-teal-50 text-teal-700 border-teal-100' : 'bg-rose-50 text-rose-700 border-rose-100'}`}>
                                                                {file.assignment_type === 'info' ? 'Solo Lectura / Conocimiento' : 'Para Atención'}
                                                            </span>
                                                            {file.assignment_status === 'completed' && file.assigned_at && (
                                                                <span className="inline-flex items-center gap-1 bg-indigo-50 text-indigo-700 text-[9px] font-black uppercase px-2 py-0.5 rounded-md border border-indigo-100">
                                                                    <span className="material-symbols-outlined text-[11px]">schedule</span>
                                                                    Tiempo de Atención: {getDaysElapsed(file.assigned_at)}
                                                                </span>
                                                            )}
                                                            {file.assignment_status === 'pending' && (
                                                                <a 
                                                                    href="https://tramite.unsaac.edu.pe/login" 
                                                                    target="_blank" 
                                                                    rel="noopener noreferrer"
                                                                    onClick={() => {
                                                                        navigator.clipboard.writeText(file.number);
                                                                        if (notify) notify(`Expediente Nº ${file.number} copiado al portapapeles. Redirigiendo a PLADDES...`, 'success');
                                                                    }}
                                                                    className="inline-flex items-center gap-1 bg-blue-50 text-blue-700 text-[9px] font-black uppercase px-2.5 py-0.5 rounded-md border border-blue-200 hover:bg-blue-100 transition-colors cursor-pointer"
                                                                >
                                                                    <span className="material-symbols-outlined text-[11px]">content_copy</span>
                                                                    Documentos en PLADDES
                                                                </a>
                                                            )}
                                                            {file.assignment_notes && (
                                                                <p className="text-[11px] text-slate-500 font-medium italic block w-full mt-1 bg-white p-2 rounded-lg border border-slate-150">
                                                                    <strong>Instrucciones:</strong> {file.assignment_notes}
                                                                </p>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    </td>
                                    <td className="px-6 py-5 text-[10px] font-bold text-slate-400 uppercase tracking-tighter">{file.dateTime}</td>
                                    <td className="px-6 py-5">
                                        {isRestrictedOperator ? (
                                            <span className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase border transition-all inline-block ${
                                                file.status === 'Pendiente' ? 'bg-orange-50 text-orange-700 border-orange-200' : 
                                                file.status === 'Atendido' ? 'bg-green-50 text-green-700 border-green-200' :
                                                file.status === 'Derivado' ? 'bg-purple-50 text-purple-700 border-purple-200' :
                                                file.status === 'Devuelto' ? 'bg-rose-50 text-rose-700 border-rose-200' :
                                                file.status === 'En Progreso' ? 'bg-blue-50 text-blue-700 border-blue-200' :
                                                'bg-slate-100 text-slate-500 border-slate-200'
                                            }`}>
                                                {file.status}
                                            </span>
                                        ) : (
                                            <select 
                                                value={file.status} 
                                                onChange={(e) => handleStatusChange(file.id, e.target.value)}
                                                className={`px-2 py-1 rounded-lg text-[10px] font-black uppercase border outline-none cursor-pointer appearance-none pl-3 pr-6 bg-no-repeat bg-[right_0.5rem_center] bg-[length:12px] transition-all ${
                                                    file.status === 'Pendiente' ? 'bg-orange-50 text-orange-700 border-orange-200' : 
                                                    file.status === 'Atendido' ? 'bg-green-50 text-green-700 border-green-200' :
                                                    file.status === 'Derivado' ? 'bg-purple-50 text-purple-700 border-purple-200' :
                                                    file.status === 'Devuelto' ? 'bg-rose-50 text-rose-700 border-rose-200' :
                                                    file.status === 'En Progreso' ? 'bg-blue-50 text-blue-700 border-blue-200' :
                                                    'bg-slate-100 text-slate-500 border-slate-200'
                                                }`}
                                                style={{ backgroundImage: 'url("data:image/svg+xml;charset=US-ASCII,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22292.4%22%20height%3D%22292.4%22%3E%3Cpath%20fill%3D%22%23000000%22%20d%3D%22M287%2069.4a17.6%2017.6%200%200%200-13-5.4H18.4c-5%200-9.3%201.8-12.9%205.4A17.6%2017.6%200%200%200%200%2082.2c0%205%201.8%209.3%205.4%2012.9l128%20127.9c3.6%203.6%207.8%205.4%2012.8%205.4s9.2-1.8%2012.8-5.4L287%2095c3.5-3.5%205.4-7.8%205.4-12.8%200-5-1.9-9.2-5.5-12.8z%22%2F%3E%3C%2Fsvg%3E")' }}
                                            >
                                                {STATUS_OPTIONS.map(opt => (
                                                    <option key={opt} value={opt}>{opt}</option>
                                                ))}
                                            </select>
                                        )}
                                    </td>
                                    <td className="px-6 py-5 text-center">
                                        {file.outgoingDoc?.pdf_url ? (
                                            <a
                                                href={file.outgoingDoc.pdf_url}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                onClick={(e) => e.stopPropagation()}
                                                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-800 hover:bg-emerald-100 border border-emerald-200 text-[10px] font-black uppercase tracking-wider transition-all shadow-sm hover:scale-105 active:scale-95 group/pdf"
                                                title={`Abrir Documento Generado: ${file.outgoingDoc.doc_type} ${file.outgoingDoc.doc_number}`}
                                            >
                                                <span className="material-symbols-outlined text-[16px] text-emerald-600">picture_as_pdf</span>
                                                <div className="flex flex-col text-left">
                                                    <span className="leading-tight text-[10px] font-black text-emerald-950 truncate max-w-[130px]">
                                                        {file.outgoingDoc.doc_type}
                                                    </span>
                                                    <span className="text-[9px] text-emerald-700 font-mono font-bold truncate max-w-[130px]">
                                                        {file.outgoingDoc.doc_number || 'Ver PDF'}
                                                    </span>
                                                </div>
                                                <span className="material-symbols-outlined text-[12px] text-emerald-600 group-hover/pdf:translate-x-0.5 transition-transform">open_in_new</span>
                                            </a>
                                        ) : file.outgoingDoc?.doc_number ? (
                                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-mono font-bold" title={`Salida registrada: ${file.outgoingDoc.doc_type} ${file.outgoingDoc.doc_number}`}>
                                                <span className="material-symbols-outlined text-[14px] text-slate-500">description</span>
                                                <span className="truncate max-w-[120px]">{file.outgoingDoc.doc_number}</span>
                                            </span>
                                        ) : file.status === 'Atendido' ? (
                                            <button
                                                onClick={() => setUnifiedTimelineExpediente({ refNumber: file.number })}
                                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 text-[10px] font-bold transition-colors"
                                                title="Trámite Atendido - Ver Detalle e Historial"
                                            >
                                                <span className="material-symbols-outlined text-[14px]">check_circle</span>
                                                Atendido
                                            </button>
                                        ) : (
                                            <span className="text-slate-300 text-xs">-</span>
                                        )}
                                    </td>
                                    <td className="px-6 py-5 text-right pr-10">
                                        <div className="flex items-center justify-end gap-2">
                                            {/* Botón muy casual de copiar para WhatsApp */}
                                            <button 
                                                type="button"
                                                onClick={(e) => { e.stopPropagation(); handleCopyIncomingSummary(file); }}
                                                className={`size-8 rounded-full flex items-center justify-center transition-all ${
                                                    copiedFileId === file.id
                                                        ? 'bg-emerald-50 text-emerald-600 scale-105'
                                                        : 'hover:bg-slate-200 text-slate-400 hover:text-slate-600 active:scale-95'
                                                }`}
                                                title={copiedFileId === file.id ? "¡Copiado!" : "Copiar datos para WhatsApp"}
                                            >
                                                <span className="material-symbols-outlined text-[17px]">
                                                    {copiedFileId === file.id ? 'check' : 'content_copy'}
                                                </span>
                                            </button>

                                            {(file.count > 1 || file.status === 'Atendido') && (
                                                <button onClick={() => { setUnifiedTimelineExpediente({ refNumber: file.number }); }} className="size-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center transition-colors" title="Ver Historial">
                                                    <span className="material-symbols-outlined text-sm">history</span>
                                                </button>
                                            )}
                                            {(user.role === 'Administrador' || user.role === 'Director' || (user.role === 'Operador' && !isRestrictedOperator)) && (
                                              <>
                                                {file.pendingResignation && (
                                                  <button
                                                    onClick={() => openConcludeFromTableRow(file)}
                                                    title={`Concluir renuncia pendiente de ${file.pendingResignation.student_name}`}
                                                    className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[10px] font-black uppercase shadow-lg shadow-emerald-600/20 hover:scale-105 transition-all active:scale-95 flex items-center gap-1"
                                                  >
                                                    <span className="material-symbols-outlined text-[14px]">gavel</span>
                                                    CONCLUIR
                                                  </button>
                                                )}
                                                {!file.pendingResignation && file.pendingReservationBatch && (
                                                  <button
                                                    onClick={() => openConcludeReservationFromTableRow(file)}
                                                    title={`Adjuntar resolución y finalizar bloque de reserva ${file.pendingReservationBatch.report_code}`}
                                                    className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[10px] font-black uppercase shadow-lg shadow-emerald-600/20 hover:scale-105 transition-all active:scale-95 flex items-center gap-1"
                                                  >
                                                    <span className="material-symbols-outlined text-[14px]">bookmarks</span>
                                                    CONCLUIR
                                                  </button>
                                                )}
                                                <button 
                                                    onClick={() => openAttendWizard(file)} 
                                                    className="px-5 py-2 bg-primary text-white rounded-xl text-[10px] font-black uppercase shadow-lg shadow-primary/20 hover:scale-105 transition-all active:scale-95"
                                                >
                                                    ATENDER
                                                </button>
                                              </>
                                            )}
                                            <div className="relative">
                                                <button 
                                                    onClick={(e) => { e.stopPropagation(); setActiveMenuId(activeMenuId === file.id ? null : file.id); }}
                                                    className="size-8 rounded-full hover:bg-slate-200 text-slate-400 flex items-center justify-center transition-colors"
                                                    title="Opciones"
                                                >
                                                    <span className="material-symbols-outlined text-lg">more_vert</span>
                                                </button>
                                                {activeMenuId === file.id && (
                                                    <div className="absolute right-0 mt-1 w-48 bg-white rounded-xl shadow-xl border border-slate-100 py-1 z-50 text-left">
                                                        <button 
                                                            onClick={(e) => { e.stopPropagation(); handleCopyIncomingSummary(file); setActiveMenuId(null); }}
                                                            className="w-full text-left px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                                                        >
                                                            <span className="material-symbols-outlined text-[16px] text-slate-500">content_copy</span> Copiar Resumen (WhatsApp)
                                                        </button>
                                                        {(user.role === 'Administrador' || user.role === 'Director') && (
                                                            <button 
                                                                onClick={(e) => { e.stopPropagation(); setFileToAssign(file); setSelectedOperatorId(file.assigned_to || ''); setAssignmentNotes(file.assignment_notes || ''); setAssignmentType(file.assignment_type || 'action'); setIsAssignModalOpen(true); setActiveMenuId(null); }}
                                                                className="w-full text-left px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-2"
                                                            >
                                                                <span className="material-symbols-outlined text-[16px]">assignment_ind</span> Asignar Operador
                                                            </button>
                                                        )}

                                                         {file.assigned_to && file.assignment_status === 'pending' && (file.assigned_to === user.id || user.role === 'Administrador' || user.role === 'Director') && (
                                                             <button 
                                                                 onClick={(e) => { e.stopPropagation(); handleCompleteAssignment(file); setActiveMenuId(null); }}
                                                                 className="w-full text-left px-4 py-2 text-xs font-bold text-green-600 hover:bg-green-50 flex items-center gap-2"
                                                                 title={file.assigned_to === user.id ? "Marcar como atendido por mí" : "Marcar como atendido por el operador"}
                                                             >
                                                                 <span className="material-symbols-outlined text-[16px]">task_alt</span> {file.assigned_to === user.id ? 'Finalizar Tarea' : 'Finalizar Tarea del Operador'}
                                                             </button>
                                                         )}

                                                         {(user.role === 'Administrador' || user.role === 'Director' || (user.role === 'Operador' && user.permissions?.includes('view_expedientes'))) && (
                                                            <>
                                                                <button 
                                                                    onClick={(e) => { e.stopPropagation(); setEditingFile(file); setIsEditModalOpen(true); setActiveMenuId(null); }}
                                                                    className="w-full text-left px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-2 border-t border-slate-100 mt-1 pt-2"
                                                                >
                                                                    <span className="material-symbols-outlined text-[16px]">edit</span> Editar
                                                                </button>
                                                                <button 
                                                                    onClick={(e) => { e.stopPropagation(); handleDeleteFile(file); setActiveMenuId(null); }}
                                                                    className="w-full text-left px-4 py-2 text-xs font-bold text-rose-600 hover:bg-rose-50 flex items-center gap-2"
                                                                >
                                                                    <span className="material-symbols-outlined text-[16px]">delete</span> Eliminar
                                                                </button>
                                                            </>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    </td>
                                </tr>
                                 );
                             })
                        )}
                    </tbody>
                </table>
            </div>
        )}
      </div>

      {/* Edit Modal */}
      {isEditModalOpen && editingFile && (
          <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
              <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]">
                  <div className="px-6 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50/50">
                      <h2 className="text-lg font-black text-slate-800 flex items-center gap-2">
                          <span className="material-symbols-outlined text-primary">edit_document</span>
                          Editar Expediente
                      </h2>
                      <button onClick={() => { setIsEditModalOpen(false); setEditingFile(null); }} className="text-slate-400 hover:text-slate-600 transition-colors">
                          <span className="material-symbols-outlined">close</span>
                      </button>
                  </div>
                  <div className="p-6 flex flex-col gap-4 overflow-y-auto">
                      <div className="flex flex-col gap-1.5">
                          <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Número de Expediente</label>
                          <input 
                              type="text" 
                              value={editingFile.number}
                              onChange={e => setEditingFile({...editingFile, number: e.target.value})}
                              placeholder="Ej. 12345-2024"
                              className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
                          />
                      </div>
                      <div className="flex flex-col gap-1.5">
                          <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Asunto</label>
                          <textarea 
                              value={editingFile.subject}
                              onChange={e => setEditingFile({...editingFile, subject: e.target.value})}
                              placeholder="Descripción del trámite..."
                              rows={4}
                              className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all resize-none uppercase"
                          />
                      </div>
                  </div>
                  <div className="px-6 py-4 border-t border-slate-100 bg-slate-50 flex justify-end gap-3">
                      <button 
                          onClick={() => { setIsEditModalOpen(false); setEditingFile(null); }}
                          className="px-5 py-2.5 text-sm font-bold text-slate-600 hover:bg-slate-200 bg-slate-100 rounded-xl transition-colors"
                      >
                          Cancelar
                      </button>
                      <button 
                          onClick={handleUpdateFile}
                          disabled={isSubmitting || !editingFile.number.trim() || !editingFile.subject.trim()}
                          className="px-5 py-2.5 text-sm font-bold text-white bg-primary hover:bg-primary/90 rounded-xl transition-all disabled:opacity-50 flex items-center gap-2"
                      >
                          {isSubmitting ? (
                              <><span className="material-symbols-outlined animate-spin text-[18px]">progress_activity</span> Guardando...</>
                          ) : (
                              <><span className="material-symbols-outlined text-[18px]">save</span> Guardar Cambios</>
                          )}
                      </button>
                  </div>
              </div>
          </div>
      )}

    </div>
  );
};
