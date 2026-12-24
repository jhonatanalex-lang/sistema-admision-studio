import React, { useState, useRef, useEffect } from 'react';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import { supabase } from '../lib/supabaseClient';
import { Participant } from '../types';
import { DEFAULT_OFFICIAL_TEMPLATES } from '../lib/defaultTemplates';
import { 
  getUserInitials, 
  generateVerificationCode, 
  generateQrDataUrl, 
  registerDocumentEmission,
  getFormattedCurrentDate,
  CUSCO_DATE_REGEX
} from '../lib/templateVerification';
import { logTemplateAction } from '../lib/auditLogger';

// PLANTILLA HTML PREDEFINIDA (Optimizada para espacio)
const DEFAULT_CONSTANCIA_HTML = `
<div style="width: 100%; height: 100%; border: 1px solid #ccc; display: flex; font-family: 'Poppins', sans-serif; background: white; position: relative; box-sizing: border-box; overflow: hidden;">
    
    <!-- Barra Lateral Izquierda -->
    <div style="width: 45px; background: #7b1523; display: flex; align-items: center; justify-content: center; flex-shrink: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact;">
        <div style="transform: rotate(-90deg); white-space: nowrap; font-weight: 900; font-size: 16px; letter-spacing: 4px; text-transform: uppercase; color: #ffffff; font-family: 'Poppins', sans-serif;">
            CONSTANCIA OFICIAL
        </div>
    </div>
    
    <!-- Contenido Principal -->
    <div style="flex: 1; padding: 30px 35px; position: relative; display: flex; flex-direction: column;">
        
        <!-- Marca de Agua -->
        <div id="watermark-container" style="position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; z-index: 0; opacity: 0.08;">
             <img src="https://emxzawrphiwpxkxnjhsq.supabase.co/storage/v1/object/public/logos/escudo%20oficial-02%20(2).png" style="width: 65%; height: auto; filter: grayscale(100%);" />
        </div>

        <!-- Encabezado con Logos Oficiales -->
        <div style="position: relative; z-index: 1; display: flex; align-items: center; justify-content: space-between; margin-bottom: 18px; padding-bottom: 12px; border-bottom: 1.5px solid #e2e8f0;">
            <img src="https://emxzawrphiwpxkxnjhsq.supabase.co/storage/v1/object/public/logos/escudo%20oficial-02%20(2).png" alt="Escudo UNSAAC" style="height: 62px; width: auto; object-fit: contain;" />
            <div style="text-align: center; flex: 1; padding: 0 10px;">
                <h2 style="font-family: 'Cinzel', serif; font-size: 19px; font-weight: 700; margin: 0; line-height: 1.15; color: #7b1523; letter-spacing: 0px; text-transform: uppercase;">
                    UNIVERSIDAD NACIONAL DE SAN ANTONIO<br>ABAD DEL CUSCO
                </h2>
                <div style="width: 50px; height: 3px; background: #e8a134; margin: 6px auto;"></div>
                <h3 style="font-family: 'Poppins', sans-serif; font-size: 13px; font-weight: 600; margin: 2px 0 0 0; color: #333; letter-spacing: 2px; text-transform: uppercase;">
                    DIRECCIÓN DE ADMISIÓN
                </h3>
            </div>
            <img src="https://emxzawrphiwpxkxnjhsq.supabase.co/storage/v1/object/public/logos/logo%20admision%20color%20negro.png" alt="Logo Admisión" style="height: 52px; width: auto; object-fit: contain;" />
        </div>

        <!-- Cuerpo -->
        <div style="position: relative; z-index: 1; flex: 1; display: flex; flex-direction: column; font-size: 12px; line-height: 1.5; padding-top: 5px; color: #333; font-family: 'Poppins', sans-serif;">
             <p style="margin-bottom: 15px; font-size: 13px; font-weight: 500;">El Director de la Dirección de Admisión, que suscribe hace constar:</p>
             
             <div style="border-top: 2px solid #7b1523; border-bottom: 2px solid #7b1523; padding: 15px 0; margin-bottom: 20px; background: rgba(245, 247, 250, 0.3);">
                <p style="text-align: justify; margin-bottom: 15px;">
                    Que, Don(ña): <b style="font-size: 14px; color: #000; font-weight: 700;">{{nombres}}</b>, INGRESÓ a la UNIVERSIDAD NACIONAL DE SAN ANTONIO ABAD DEL CUSCO, a la Escuela Profesional de: <b style="color: #7b1523; font-weight: 700;">{{escuela}}</b> el <b>{{fecha_ingreso}}</b>, bajo la modalidad de <b>{{modalidad}}</b> cumpliendo con las exigencias del Reglamento de Admisión del año <b>{{anio}}</b>, con el siguiente detalle:
                </p>

                <div style="padding-left: 15px;">
                    <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
                        <tr>
                            <td style="padding: 4px 0; color: #555; width: 190px;">● Código de Postulante</td>
                            <td style="font-weight: 700; color: #000;">: {{codigo}}</td>
                        </tr>
                        <tr>
                            <td style="padding: 4px 0; color: #555;">● Puntaje en Conocimientos</td>
                            <td style="font-weight: 700; color: #000;">: {{nota}}</td>
                        </tr>
                        <tr>
                            <td style="padding: 4px 0; color: #555;">● Orden de Mérito</td>
                            <td style="font-weight: 700; color: #000;">: {{omerito}} <span style="font-weight: 400; color: #666; font-style: italic; margin-left: 10px;">en {{escuela}}</span></td>
                        </tr>
                    </table>
                </div>
             </div>

             <p style="text-align: justify; margin-top: 5px;">
                Así consta y aparece en las Actas del Semestre Académico <b>{{semestre}}</b>, que obran en los archivos de la Dirección de Admisión, a los cuales me remito en caso de ser necesario.
             </p>

             <p style="text-align: justify; margin-top: 10px;">
                Se expide la presente a petición virtual de la parte interesada y para los fines que viere conveniente.
             </p>

             <!-- Fila Institucional: Código QR a la Izquierda (donde hay más espacio) y Fecha a la Derecha -->
             <div style="display: flex; justify-content: space-between; align-items: flex-end; margin-top: 15px; margin-bottom: 5px;">
                 <div class="qr-block-wrapper" style="text-align: left;">
                     {{codigo_qr}}
                 </div>
                 <div style="text-align: right;">
                     <p style="margin: 0; font-size: 13px; font-weight: 700; color: #7b1523;">
                        Cusco, {{fecha_actual}}
                     </p>
                 </div>
             </div>
             <div style="flex: 1;"></div>
        </div>

        <!-- Pie de Página -->
        <div style="position: relative; z-index: 1; margin-top: 5px; font-family: 'Poppins', sans-serif;">
             <div style="display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 8px;">
                 <div style="text-align: center; width: 45%; position: relative;">
                     <div style="margin-bottom: 25px; color: #7b1523; font-size: 7px; font-weight: 700; line-height: 1.2;">
                         <p style="margin: 0;">Universidad Nacional de San Antonio Abad del Cusco</p>
                         <p style="margin: 0; font-size: 8px; font-weight: 900;">DIRECCIÓN DE ADMISIÓN</p>
                     </div>
                     <div style="height: 30px;"></div>
                     <div style="border-top: 1px dotted #7b1523; width: 90%; margin: 0 auto 4px auto;"></div>
                     <p style="font-size: 9px; font-weight: 800; margin: 0; color: #7b1523;">Dr. DOMINGO GONZALES GALLEGOS</p>
                     <p style="font-size: 8px; margin: 0; color: #555;">Director de la Dirección de Admisión</p>
                 </div>

                 <div style="text-align: center; width: 45%; position: relative;">
                     <div style="margin-bottom: 25px; color: #7b1523; font-size: 7px; font-weight: 700; line-height: 1.2;">
                         <p style="margin: 0;">Universidad Nacional de San Antonio Abad del Cusco</p>
                         <p style="margin: 0; font-size: 8px; font-weight: 900;">DIRECCIÓN DE ADMISIÓN</p>
                     </div>
                     <div style="height: 30px;"></div>
                     <div style="border-top: 1px solid #7b1523; width: 90%; margin: 0 auto 4px auto;"></div>
                     <p style="font-size: 9px; font-weight: 800; margin: 0; color: #7b1523;">Lic. LAURA AMUDIO GONZALES</p>
                     <p style="font-size: 8px; margin: 0; color: #555;">Jefa Administrativa de la Dirección de Admisión</p>
                 </div>
             </div>

             <div style="display: flex; justify-content: space-between; font-size: 8px; font-weight: 700; border-top: 2px solid #7b1523; padding-top: 6px; color: #555;">
                 <span>Recibo de Pago N°. {{BOUCHER}}</span>
                 <span>Expediente N° {{EXP}}</span>
                 <span>Usuario: {{usuario_iniciales}}</span>
             </div>
        </div>
    </div>
</div>
`;

interface Props {
  user?: any;
}

export const TemplateEditor: React.FC<Props> = ({ user }) => {
  const navigate = useNavigate();
  const { id } = useParams();
  const location = useLocation();
  const isNew = !id || id === 'new';
  const editorRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const signatureUploadInputRef = useRef<HTMLInputElement>(null);
  const savedRangeRef = useRef<Range | null>(null);

  const [documentTitle, setDocumentTitle] = useState('CONSTANCIA DE INGRESO');
  const [category, setCategory] = useState('Certificados');
  const [activeTab, setActiveTab] = useState<'variables' | 'signatures' | 'images' | 'settings'>('variables');
  const [isSaving, setIsSaving] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [notification, setNotification] = useState<string | null>(null);
  const [selectedImage, setSelectedImage] = useState<HTMLElement | null>(null);
  const [selectedSigControls, setSelectedSigControls] = useState<{
    isAnchored: boolean;
    width: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);
  const [signatureNameInput, setSignatureNameInput] = useState('');
  const [isUploading, setIsUploading] = useState(false);
  const [resources, setResources] = useState<{name: string, url: string}[]>([]);
  
  // Signature Drawing State
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [hasSignature, setHasSignature] = useState(false);
  const [showSignaturePad, setShowSignaturePad] = useState(false);
  
  // ESTADO PARA CONTENIDO OBTENIDO (Evita condiciones de carrera con el ref)
  const [fetchedContent, setFetchedContent] = useState<string | null>(null);

  // Datos del estudiante pasados por navegación
  const studentData = location.state?.student as Participant | undefined;
  const fileNumber = location.state?.fileNumber as string | undefined;

  // ARRASTRE: Referencias mutables para evitar re-renderizados
  const isDragging = useRef(false);
  const dragMode = useRef<'absolute' | 'anchored'>('absolute');
  const dragTarget = useRef<HTMLElement | null>(null);
  const dragOffset = useRef({ x: 0, y: 0 });
  const anchoredDragStart = useRef({ mouseX: 0, mouseY: 0, offsetX: 0, offsetY: 0, width: 170 });

  // Código de verificación institucional y URL del QR
  const [verificationCode, setVerificationCode] = useState(() => generateVerificationCode());
  const [qrDataUrl, setQrDataUrl] = useState<string>('');

  useEffect(() => {
    let active = true;
    generateQrDataUrl(verificationCode).then((url) => {
      if (active) setQrDataUrl(url);
    });
    return () => { active = false; };
  }, [verificationCode]);

  const userInitials = getUserInitials(user?.name);
  const todayDateStr = getFormattedCurrentDate();

  const variables = [
    { code: '{{usuario_iniciales}}', desc: `Iniciales del usuario emisor (Activo: ${userInitials})` },
    { code: '{{codigo_qr}}', desc: 'Código QR de Verificación Pública Oficial' },
    { code: '{{nombres}}', desc: 'Nombres del estudiante' },
    { code: '{{apellidos}}', desc: 'Apellidos del estudiante' },
    { code: '{{dni}}', desc: 'DNI' },
    { code: '{{codigo}}', desc: 'Código Postulante/Matrícula' },
    { code: '{{escuela}}', desc: 'Escuela Profesional' },
    { code: '{{modalidad}}', desc: 'Modalidad de Ingreso' },
    { code: '{{nota}}', desc: 'Puntaje de Conocimientos' },
    { code: '{{omerito}}', desc: 'Orden de Mérito' },
    { code: '{{fecha_ingreso}}', desc: 'Fecha de Ingreso' },
    { code: '{{anio}}', desc: 'Año del Proceso' },
    { code: '{{semestre}}', desc: 'Semestre (Ej: 2024-I)' },
    { code: '{{fecha_actual}}', desc: `Fecha actual dinámica (Hoy: ${todayDateStr})` },
    { code: '{{FECHA}}', desc: `Alias de Fecha Actual (Hoy: ${todayDateStr})` },
    // Variables Específicas de Informes
    { code: '{{INFORME}}', desc: 'N° de Informe (Ej: 054-2024)' },
    { code: '{{EXP}}', desc: 'N° de Expediente' },
    { code: '{{AUTORIDAD_NOMBRE}}', desc: 'Nombre y Título de Autoridad Destinataria (Actas de Sesiones)' },
    { code: '{{AUTORIDAD_CARGO}}', desc: 'Cargo Institucional de la Autoridad Destinataria' },
    { code: '{{ASUNTO}}', desc: 'Asunto Oficial del Documento / Informe' },
    { code: '{{MOTIVO}}', desc: 'Motivo de Rectificación' },
    { code: '{{NOMBRECORRE}}', desc: 'Nombre Correcto (Para Tabla)' },
    { code: '{{BOUCHER}}', desc: 'N° Recibo de Pago' },
  ];

  const getPaperDimensions = () => {
      return { width: '210mm', height: '297mm' }; 
  };

  const handlePrint = () => {
    if (!editorRef.current) return;

    // Registrar emisión oficial para trazabilidad y auditoría pública
    registerDocumentEmission({
      verificationCode,
      documentType: documentTitle || 'CONSTANCIA DE INGRESO',
      studentName: studentData?.NOMBRE,
      studentDni: studentData?.CODPOSTULANTE,
      studentCode: studentData?.CODPOSTULANTE,
      career: studentData?.CARRERA,
      modality: studentData?.MODALIDAD,
      semester: studentData?.SEMESTRE,
      score: studentData?.NOTA,
      meritOrder: studentData?.OMERITO,
      admissionDate: studentData?.FECHAINGRESO,
      expNumber: fileNumber,
      userName: user?.name,
      userInitials,
      userId: user?.id
    }).catch(e => console.warn('Emission registration warning:', e));
    
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
        alert("Permita las ventanas emergentes para imprimir.");
        return;
    }

    const cleanCloneForOutput = (root: HTMLElement) => {
      const clone = root.cloneNode(true) as HTMLElement;
      clone.querySelectorAll<HTMLElement>('.unsaac-signature-anchor').forEach((anchor) => {
        anchor.style.outline = '';
        anchor.style.boxShadow = '';
        anchor.style.background = '';
        anchor.removeAttribute('data-editor-selected');
      });
      clone.querySelectorAll<HTMLElement>('.unsaac-signature-img').forEach((img) => {
        img.style.outline = '';
        img.style.outlineOffset = '';
        img.style.cursor = '';
        img.style.maxWidth = 'none';
      });
      clone.querySelectorAll<HTMLElement>('.unsaac-qr-container').forEach((qr) => {
        qr.style.outline = '';
        qr.style.outlineOffset = '';
      });
      clone.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
        if (img.style.position === 'absolute' && !img.classList.contains('unsaac-signature-img')) {
          img.style.outline = '';
          img.style.outlineOffset = '';
          img.style.cursor = '';
        }
      });
      return clone.innerHTML;
    };

    let content = cleanCloneForOutput(editorRef.current);
    const today = todayDateStr;
    content = content
      .replace(/{{\s*(?:fecha_actual|FECHA_ACTUAL|fecha|FECHA)\s*}}/gi, today)
      .replace(CUSCO_DATE_REGEX, `Cusco, ${today}`)
      .replace(/{{usuario_iniciales}}/gi, userInitials)
      .replace(/{{usuario}}/gi, userInitials)
      .replace(/Usuario:\s*(?:JA|JCH|DA)\b/g, `Usuario: ${userInitials}`);

    if (qrDataUrl) {
      const qrSealHtml = `<div class="unsaac-qr-container" style="display: inline-flex; flex-direction: column; align-items: flex-start; text-align: left; vertical-align: middle; margin: 4px 0;">
        <img class="unsaac-qr-img" src="${qrDataUrl}" style="width: 96px; height: 96px; display: block; border: 1px solid #cbd5e1; border-radius: 4px; padding: 2px; background: white;" alt="QR Verificación" />
        <span style="font-size: 8px; color: #7b1523; font-family: monospace; font-weight: bold; margin-top: 2px;">${verificationCode}</span>
      </div>`;
      content = content
        .replace(/{{codigo_qr}}/gi, qrSealHtml)
        .replace(/{{CODIGO_QR}}/gi, qrSealHtml)
        .replace(/{{qr}}/gi, qrSealHtml);
    }

    const { width, height } = getPaperDimensions();
    // Replicate the editor padding to ensure WYSIWYG
    const padding = '25mm';

    printWindow.document.write(`
      <html>
        <head>
          <title>${documentTitle}</title>
          <link href="https://fonts.googleapis.com/css2?family=Cinzel:wght@400;700&family=Poppins:wght@300;400;500;600;700&display=swap" rel="stylesheet">
          <style>
            @page {
              size: A4;
              margin: 0;
            }
            body {
              margin: 0;
              padding: 0;
              background-color: white;
              display: flex;
              justify-content: center;
              font-family: 'Poppins', sans-serif;
            }
            .page-container {
              width: ${width};
              height: ${height};
              padding: ${padding};
              box-sizing: border-box;
              overflow: hidden;
              position: relative;
            }
            /* Reset typical browser print adjustments */
            * {
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            img {
               max-width: 100%;
            }
            .unsaac-signature-anchor {
              display: inline-block !important;
              position: relative !important;
              width: 1px !important;
              height: 1px !important;
              line-height: 0 !important;
              font-size: 0 !important;
              margin-right: -1px !important;
              vertical-align: baseline !important;
              overflow: visible !important;
            }
            .unsaac-signature-img {
              max-width: none !important;
              mix-blend-mode: multiply !important;
              outline: none !important;
            }
          </style>
        </head>
        <body>
          <div class="page-container">
            ${content}
          </div>
          <script>
            window.onload = function() {
              setTimeout(() => {
                window.print();
              }, 500);
            };
          </script>
        </body>
      </html>
    `);
    printWindow.document.close();
  };

  const restoreEditorAttributes = () => {
      if (!editorRef.current) return;
      
      // Restaurar atributos interactivos en firmas ancladas al renglón
      const anchors = editorRef.current.querySelectorAll<HTMLElement>('.unsaac-signature-anchor');
      anchors.forEach((anchor) => {
          anchor.contentEditable = 'false';
          anchor.style.display = 'inline-block';
          anchor.style.position = 'relative';
          anchor.style.width = '1px';
          anchor.style.height = '1px';
          anchor.style.lineHeight = '0';
          anchor.style.fontSize = '0';
          anchor.style.marginRight = '-1px';
          anchor.style.verticalAlign = 'baseline';
          anchor.style.overflow = 'visible';
          anchor.style.userSelect = 'none';

          const sigImg = anchor.querySelector<HTMLImageElement>('.unsaac-signature-img, img');
          if (sigImg) {
              sigImg.classList.add('unsaac-signature-img');
              sigImg.contentEditable = 'false';
              sigImg.draggable = false;
              sigImg.style.position = 'absolute';
              sigImg.style.maxWidth = 'none';
              sigImg.style.mixBlendMode = 'multiply';
              sigImg.style.cursor = 'grab';
              sigImg.title = 'Firma anclada al renglón. Arrastra para ajustar posición relativa, rueda del mouse para tamaño, Supr para borrar.';

              // Asegurar dataset coherente
              const parsedWidth = parseFloat(anchor.dataset.sigWidth || sigImg.style.width || '170') || 170;
              const parsedLeft = parseFloat(sigImg.style.left || String(-parsedWidth / 2));
              const parsedTop = parseFloat(sigImg.style.top || '-36');
              if (!anchor.dataset.sigWidth) anchor.dataset.sigWidth = String(Math.round(parsedWidth));
              if (!anchor.dataset.sigOffsetX) anchor.dataset.sigOffsetX = String(Math.round(parsedLeft + parsedWidth / 2));
              if (!anchor.dataset.sigOffsetY) anchor.dataset.sigOffsetY = String(Math.round(parsedTop));
          }
      });

      const images = editorRef.current.getElementsByTagName('img');
      for (let i = 0; i < images.length; i++) {
          const img = images[i];
          if (img.classList.contains('unsaac-signature-img')) continue;
          if (img.style.position === 'absolute' && img.id !== 'watermark-img') {
              img.contentEditable = "false";
              img.draggable = false;
              img.style.cursor = 'grab';
              img.title = 'Arrastra para mover. Clic para seleccionar. Rueda del ratón para cambiar tamaño. Suprimir para borrar.';
          }
      }
  };

  const loadDefaultTemplate = () => {
      if (editorRef.current) {
          editorRef.current.innerHTML = DEFAULT_CONSTANCIA_HTML;
          restoreEditorAttributes();
      }
  };

  // Resize canvas when signature pad opens
  useEffect(() => {
    if (showSignaturePad && canvasRef.current) {
        // Wait a tick for the DOM to render the full screen layout
        setTimeout(() => {
            if (!canvasRef.current) return;
            const canvas = canvasRef.current;
            const container = canvas.parentElement;
            if (container) {
                const rect = container.getBoundingClientRect();
                const dpr = window.devicePixelRatio || 1;
                canvas.width = rect.width * dpr;
                canvas.height = rect.height * dpr;
                canvas.style.width = `${rect.width}px`;
                canvas.style.height = `${rect.height}px`;
                const ctx = canvas.getContext('2d');
                if (ctx) {
                    ctx.clearRect(0, 0, canvas.width, canvas.height); // don't fill white
                }
            }
        }, 50);
    }
  }, [showSignaturePad]);

  // 1. CARGA DE DATOS (Solo actualiza el estado, no el DOM directamente)
  useEffect(() => {
    const fetchTemplate = async () => {
        if (!isNew && id) {
            setIsLoading(true);
            try {
              const { data } = await supabase
                  .from('templates')
                  .select('*')
                  .eq('id', id)
                  .single();
              
              if (data) {
                  setDocumentTitle(data.name || data.nombre || 'Plantilla');
                  setCategory(data.category || data.categoria || 'Admisión');
                  setFetchedContent(data.content || data.contenido || data.html || '');
              } else {
                  // Check if id matches any official base template
                  const defaultFound = DEFAULT_OFFICIAL_TEMPLATES.find(
                    t => t.id === id || t.name.toLowerCase() === id.toLowerCase()
                  );
                  if (defaultFound) {
                    setDocumentTitle(defaultFound.name);
                    setCategory(defaultFound.category);
                    setFetchedContent(defaultFound.content);
                  } else {
                    setFetchedContent(DEFAULT_CONSTANCIA_HTML);
                  }
              }
            } catch (err) {
              console.warn("Fallback to default template:", err);
              const defaultFound = DEFAULT_OFFICIAL_TEMPLATES.find(
                t => t.id === id || t.name.toLowerCase() === id?.toLowerCase()
              );
              if (defaultFound) {
                setDocumentTitle(defaultFound.name);
                setCategory(defaultFound.category);
                setFetchedContent(defaultFound.content);
              } else {
                setFetchedContent(DEFAULT_CONSTANCIA_HTML);
              }
            } finally {
              setIsLoading(false);
            }
        } else {
            // Nueva plantilla
            setFetchedContent(DEFAULT_CONSTANCIA_HTML);
        }
    };

    fetchTemplate();
    fetchResources();
  }, [id, isNew]);

  // 2. SINCRONIZACIÓN CON EL EDITOR (Se ejecuta cuando ya no está cargando y el ref existe)
  useEffect(() => {
      if (!isLoading && editorRef.current && fetchedContent) {
          let contentToSet = fetchedContent;
          
          if (studentData) {
              // Replace placeholders
              const formatLongDate = (date: Date) => {
                  const months = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
                  return `${date.getDate()} de ${months[date.getMonth()]} de ${date.getFullYear()}`;
              };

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
                  if (isNaN(d.getTime())) return dateVal;
                  return formatLongDate(d);
              };

              contentToSet = contentToSet
                  .replace(/{{nombres}}/g, studentData.NOMBRE || '')
                  .replace(/{{apellidos}}/g, '') // NOMBRE usually contains full name
                  .replace(/{{CODPOSTULANTE}}/g, studentData.CODPOSTULANTE || '')
                  .replace(/{{codpostulante}}/g, studentData.CODPOSTULANTE || '')
                  .replace(/{{dni}}/g, studentData.CODPOSTULANTE || '')
                  .replace(/{{codigo}}/g, studentData.CODPOSTULANTE || '')
                  .replace(/{{escuela}}/g, studentData.CARRERA || '')
                  .replace(/{{modalidad}}/g, studentData.MODALIDAD || '')
                  .replace(/{{nota}}/g, studentData.NOTA || '')
                  .replace(/{{omerito}}/g, studentData.OMERITO || '')
                  .replace(/{{fecha_ingreso}}/g, formatAcademicDate(studentData.FECHAINGRESO))
                  .replace(/{{anio}}/g, studentData.ANIO || '')
                  .replace(/{{semestre}}/g, studentData.SEMESTRE || '');
          }
          
          if (fileNumber) {
               contentToSet = contentToSet.replace(/{{EXP}}/g, fileNumber);
          }

          // Reemplazo dinámico de Iniciales y Fecha al emitir o atender expediente
          if (studentData || fileNumber) {
            const today = todayDateStr;
            contentToSet = contentToSet
              .replace(/{{\s*(?:fecha_actual|FECHA_ACTUAL|fecha|FECHA)\s*}}/gi, today)
              .replace(CUSCO_DATE_REGEX, `Cusco, ${today}`)
              .replace(/{{usuario_iniciales}}/gi, userInitials)
              .replace(/{{usuario}}/gi, userInitials)
              .replace(/Usuario:\s*(?:JA|JCH|DA)\b/g, `Usuario: ${userInitials}`);
          } else {
            // En modo edición de plantilla: asegurar que las variables se mantengan dinámicas en la plantilla
            contentToSet = contentToSet
              .replace(CUSCO_DATE_REGEX, 'Cusco, {{fecha_actual}}')
              .replace(/Usuario:\s*(?:JA|JCH|DA)\b/g, 'Usuario: {{usuario_iniciales}}');
          }

          // Reemplazo de Código QR de Verificación Institucional
          const qrSealHtml = qrDataUrl
            ? `<div class="unsaac-qr-container" style="display: inline-flex; flex-direction: column; align-items: flex-start; text-align: left; vertical-align: middle; margin: 4px 0; cursor: pointer;" title="Código QR Oficial. Clic para seleccionar y alinear">
                 <img class="unsaac-qr-img" src="${qrDataUrl}" style="width: 96px; height: 96px; display: block; border: 1px solid #cbd5e1; border-radius: 4px; padding: 2px; background: white;" alt="QR Verificación" />
                 <span style="font-size: 8px; color: #7b1523; font-family: monospace; font-weight: bold; margin-top: 2px;">${verificationCode}</span>
               </div>`
            : `<div class="unsaac-qr-placeholder" style="display: inline-block; padding: 6px 12px; border: 1px dashed #7b1523; font-size: 9px; color: #7b1523; font-weight: bold; font-family: monospace;">[QR: ${verificationCode}]</div>`;

          contentToSet = contentToSet
            .replace(/{{codigo_qr}}/gi, qrSealHtml)
            .replace(/{{CODIGO_QR}}/gi, qrSealHtml)
            .replace(/{{qr}}/gi, qrSealHtml);

          editorRef.current.innerHTML = contentToSet;
          restoreEditorAttributes();
      }
  }, [isLoading, fetchedContent, studentData, fileNumber, userInitials, qrDataUrl, verificationCode]);

  // Guardar última posición del cursor dentro del editor para insertar firmas justo en el renglón activo
  const saveCurrentSelection = () => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editorRef.current) return;
    const range = sel.getRangeAt(0);
    if (editorRef.current.contains(range.commonAncestorContainer)) {
      savedRangeRef.current = range.cloneRange();
    }
  };

  // Helpers para leer y actualizar una firma anclada al renglón
  const readAnchoredSignatureMetrics = (anchor: HTMLElement) => {
    const img = anchor.querySelector<HTMLImageElement>('.unsaac-signature-img, img');
    const width = Math.round(parseFloat(anchor.dataset.sigWidth || img?.style.width || '170') || 170);
    const leftVal = parseFloat(img?.style.left || String(-width / 2));
    const offsetX = Math.round(
      anchor.dataset.sigOffsetX !== undefined && anchor.dataset.sigOffsetX !== ''
        ? parseFloat(anchor.dataset.sigOffsetX)
        : (isNaN(leftVal) ? 0 : leftVal + width / 2)
    );
    const topVal = parseFloat(img?.style.top || '-36');
    const offsetY = Math.round(
      anchor.dataset.sigOffsetY !== undefined && anchor.dataset.sigOffsetY !== ''
        ? parseFloat(anchor.dataset.sigOffsetY)
        : (isNaN(topVal) ? -36 : topVal)
    );
    return { width, offsetX, offsetY, img };
  };

  const applyAnchoredSignatureMetrics = (
    anchor: HTMLElement,
    next: { width?: number; offsetX?: number; offsetY?: number }
  ) => {
    const current = readAnchoredSignatureMetrics(anchor);
    const width = Math.max(50, Math.min(420, Math.round(next.width ?? current.width)));
    const offsetX = Math.max(-900, Math.min(900, Math.round(next.offsetX ?? current.offsetX)));
    const offsetY = Math.max(-1400, Math.min(1400, Math.round(next.offsetY ?? current.offsetY)));

    anchor.dataset.sigWidth = String(width);
    anchor.dataset.sigOffsetX = String(offsetX);
    anchor.dataset.sigOffsetY = String(offsetY);

    if (current.img) {
      current.img.style.width = `${width}px`;
      current.img.style.maxWidth = 'none';
      current.img.style.height = 'auto';
      current.img.style.left = `${Math.round(offsetX - width / 2)}px`;
      current.img.style.top = `${offsetY}px`;
    }

    setSelectedSigControls({ isAnchored: true, width, offsetX, offsetY });
  };

  // Encuentra el elemento con texto más cercano para alojar el ancla SIN crear renglones vacíos ni separar la post-firma
  const findBestTextLeafHost = (startEl: HTMLElement | null, clientY: number, root: HTMLElement): HTMLElement | null => {
    const isForbidden = (el: HTMLElement) =>
      el.id === 'watermark-container' ||
      el.id === 'watermark-img' ||
      el.classList.contains('unsaac-signature-anchor') ||
      el.classList.contains('unsaac-signature-img') ||
      el.classList.contains('unsaac-qr-container') ||
      Boolean(el.closest('.unsaac-signature-anchor, .unsaac-qr-container, #watermark-container'));

    const hasDirectText = (el: HTMLElement) =>
      Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent || '').trim().length > 0);

    const hasBlockChildren = (el: HTMLElement) =>
      Array.from(el.children).some((c) => {
        const tag = c.tagName.toLowerCase();
        return ['div', 'p', 'table', 'tr', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag);
      });

    // Si el elemento ya tiene texto directo (ej: <p>Dr. Dennis...</p> o <div>DIRECCIÓN DE ADMISIÓN</div>), usarlo directamente
    if (startEl && root.contains(startEl) && !isForbidden(startEl)) {
      let cur: HTMLElement | null = startEl;
      while (cur && cur !== root) {
        const tag = cur.tagName.toLowerCase();
        if (['p', 'div', 'td', 'th', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag)) {
          if (hasDirectText(cur) || !hasBlockChildren(cur)) {
            return cur;
          }
          break;
        }
        cur = cur.parentElement;
      }
    }

    // Buscar entre todos los bloques con texto dentro del editor el más cercano verticalmente a clientY
    const candidates = Array.from(root.querySelectorAll<HTMLElement>('p, div, td, th, li, h1, h2, h3, h4, h5, h6'))
      .filter((el) => !isForbidden(el) && hasDirectText(el));

    let best: HTMLElement | null = null;
    let bestDist = Infinity;
    for (const el of candidates) {
      const rect = el.getBoundingClientRect();
      if (rect.height === 0 && rect.width === 0) continue;
      const centerY = rect.top + rect.height / 2;
      const dist = Math.abs(centerY - clientY);
      if (dist < bestDist) {
        bestDist = dist;
        best = el;
      }
    }
    return best;
  };

  // Al soltar una firma anclada tras arrastrarla, re-anclarla al bloque más cercano sin moverla ni 1px visualmente
  const reanchorSignatureAtPoint = (anchor: HTMLElement, clientX: number, clientY: number) => {
    if (!editorRef.current) return;
    const { width, img } = readAnchoredSignatureMetrics(anchor);
    if (!img) return;

    const beforeRect = img.getBoundingClientRect();
    const prevParent = anchor.parentElement;

    // Ocultar momentáneamente la firma para detectar exactamente el texto/bloque debajo del puntero
    const prevPointer = img.style.pointerEvents;
    const prevVisibility = img.style.visibility;
    img.style.pointerEvents = 'none';
    img.style.visibility = 'hidden';

    let hitEl: HTMLElement | null = null;
    try {
      const hit = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
      if (hit && editorRef.current.contains(hit)) {
        hitEl = hit;
      }
    } finally {
      img.style.pointerEvents = prevPointer;
      img.style.visibility = prevVisibility;
    }

    const targetHost = findBestTextLeafHost(hitEl, clientY, editorRef.current);
    if (!targetHost || targetHost === prevParent) return;

    // Mover el ancla al inicio del bloque destino (comparte la misma línea de texto: 0px de espacio extra)
    if (targetHost.firstChild) {
      targetHost.insertBefore(anchor, targetHost.firstChild);
    } else {
      targetHost.appendChild(anchor);
    }

    // Recalcular offsetX / offsetY respecto al nuevo ancla para que la firma permanezca en el píxel exacto donde se soltó
    const newAnchorRect = anchor.getBoundingClientRect();
    const exactOffsetX = Math.round((beforeRect.left + beforeRect.width / 2) - newAnchorRect.left);
    const exactOffsetY = Math.round(beforeRect.top - newAnchorRect.top);

    applyAnchoredSignatureMetrics(anchor, {
      width,
      offsetX: exactOffsetX,
      offsetY: exactOffsetY,
    });
    selectAnchoredSignature(anchor);
    showToast('Firma re-anclada a esta sección del texto');
  };

  const clearSelectionHighlight = (el: HTMLElement | null) => {
    if (!el) return;
    if (el.classList.contains('unsaac-signature-anchor')) {
      el.style.outline = '';
      el.style.boxShadow = '';
      el.style.background = '';
      const img = el.querySelector<HTMLElement>('.unsaac-signature-img, img');
      if (img) {
        img.style.outline = 'none';
        img.style.outlineOffset = '';
      }
    } else {
      el.style.outline = 'none';
      el.style.outlineOffset = '';
    }
  };

  const selectAnchoredSignature = (anchor: HTMLElement) => {
    if (selectedImage && selectedImage !== anchor) {
      clearSelectionHighlight(selectedImage);
    }
    const { width, offsetX, offsetY, img } = readAnchoredSignatureMetrics(anchor);
    anchor.style.background = '#7b1523';
    anchor.style.boxShadow = '0 0 0 3px rgba(123, 21, 35, 0.35)';
    if (img) {
      img.style.outline = '2px dashed #7b1523';
      img.style.outlineOffset = '3px';
    }
    setSelectedImage(anchor);
    setSelectedSigControls({ isAnchored: true, width, offsetX, offsetY });
  };

  // MANEJADORES DE ARRASTRE Y EVENTOS (GLOBALES)
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
        if (!isDragging.current || !dragTarget.current || !editorRef.current) return;
        e.preventDefault();

        if (dragMode.current === 'anchored') {
            const dx = e.clientX - anchoredDragStart.current.mouseX;
            const dy = e.clientY - anchoredDragStart.current.mouseY;
            applyAnchoredSignatureMetrics(dragTarget.current, {
                width: anchoredDragStart.current.width,
                offsetX: anchoredDragStart.current.offsetX + dx,
                offsetY: anchoredDragStart.current.offsetY + dy,
            });
            return;
        }

        const editorRect = editorRef.current.getBoundingClientRect();
        const x = e.clientX - editorRect.left - dragOffset.current.x;
        const y = e.clientY - editorRect.top - dragOffset.current.y;

        const xPercent = (x / editorRect.width) * 100;
        const yPercent = (y / editorRect.height) * 100;

        dragTarget.current.style.left = `${xPercent}%`;
        dragTarget.current.style.top = `${yPercent}%`;
    };

    const handleMouseUp = (e: MouseEvent) => {
        if (isDragging.current) {
            const finishedMode = dragMode.current;
            const finishedTarget = dragTarget.current;
            isDragging.current = false;
            dragTarget.current = null;
            document.body.style.cursor = 'default';

            if (finishedMode === 'anchored' && finishedTarget && finishedTarget.classList.contains('unsaac-signature-anchor')) {
                reanchorSignatureAtPoint(finishedTarget, e.clientX, e.clientY);
            }
        }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
        if (selectedImage && (e.key === 'Delete' || e.key === 'Backspace')) {
            if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
                return;
            }
            e.preventDefault();
            selectedImage.remove();
            setSelectedImage(null);
            setSelectedSigControls(null);
            showToast('Elemento eliminado');
        }
    };

    const handleWheel = (e: WheelEvent) => {
        if (selectedImage && editorRef.current && (selectedImage === e.target || selectedImage.contains(e.target as Node))) {
            e.preventDefault();

            // Si es una firma anclada al renglón
            if (selectedImage.classList?.contains('unsaac-signature-anchor')) {
                const { width } = readAnchoredSignatureMetrics(selectedImage);
                const step = e.deltaY > 0 ? -8 : 8;
                applyAnchoredSignatureMetrics(selectedImage, { width: width + step });
                return;
            }

            // Si es el contenedor del QR o imagen del QR
            const qrImg = selectedImage.classList?.contains('unsaac-qr-container')
                ? (selectedImage.querySelector('img') as HTMLElement | null)
                : (selectedImage.classList?.contains('unsaac-qr-img') ? selectedImage : null);

            if (qrImg) {
                const currentWidthPx = qrImg.offsetWidth || 96;
                const scaleFactor = e.deltaY > 0 ? 0.95 : 1.05;
                const newWidth = Math.max(50, Math.min(220, Math.round(currentWidthPx * scaleFactor)));
                qrImg.style.width = `${newWidth}px`;
                qrImg.style.height = `${newWidth}px`;
                return;
            }

            const editorRect = editorRef.current.getBoundingClientRect();
            
            let currentWidthPercent;
            if (selectedImage.style.width.endsWith('%')) {
                currentWidthPercent = parseFloat(selectedImage.style.width);
            } else {
                const currentWidthPx = parseFloat(selectedImage.style.width) || selectedImage.offsetWidth;
                currentWidthPercent = (currentWidthPx / editorRect.width) * 100;
            }

            const scaleFactor = e.deltaY > 0 ? 0.95 : 1.05; // scroll down = shrink, scroll up = grow
            selectedImage.style.width = `${currentWidthPercent * scaleFactor}%`;
            selectedImage.style.height = 'auto'; // maintain aspect ratio
        }
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('selectionchange', saveCurrentSelection);
    editorRef.current?.addEventListener('wheel', handleWheel, { passive: false });

    return () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
        document.removeEventListener('keydown', handleKeyDown);
        document.removeEventListener('selectionchange', saveCurrentSelection);
        editorRef.current?.removeEventListener('wheel', handleWheel);
    };
  }, [selectedImage]);

  const handleContainerMouseDown = (e: React.MouseEvent) => {
      const target = e.target as HTMLElement;

      // 1. Selección y arrastre relativo de Firma Anclada al Renglón
      const sigAnchor = (target.classList?.contains('unsaac-signature-anchor')
        ? target
        : (target.closest('.unsaac-signature-anchor') as HTMLElement | null));

      if (sigAnchor) {
          e.preventDefault();
          e.stopPropagation();

          selectAnchoredSignature(sigAnchor);
          const { width, offsetX, offsetY } = readAnchoredSignatureMetrics(sigAnchor);

          isDragging.current = true;
          dragMode.current = 'anchored';
          dragTarget.current = sigAnchor;
          anchoredDragStart.current = {
              mouseX: e.clientX,
              mouseY: e.clientY,
              offsetX,
              offsetY,
              width,
          };
          document.body.style.cursor = 'grabbing';
          return;
      }

      // 2. Selección del Código QR para alineación y cambio de tamaño
      const qrTarget = (target.classList?.contains('unsaac-qr-container') 
        ? target 
        : (target.closest('.unsaac-qr-container') as HTMLElement)) 
        || (target.classList?.contains('unsaac-qr-img') ? (target.closest('.unsaac-qr-container') as HTMLElement) || target : null);

      if (qrTarget) {
          e.stopPropagation();
          if (selectedImage && selectedImage !== qrTarget) {
              clearSelectionHighlight(selectedImage);
          }
          qrTarget.style.outline = '2px dashed #7b1523';
          qrTarget.style.outlineOffset = '3px';
          setSelectedImage(qrTarget);
          setSelectedSigControls(null);
          showToast('QR seleccionado. Usa las herramientas de alineación (izquierda, centro, derecha) para moverlo.');
          return;
      }

      // 3. Selección y arrastre de imagen flotante clásica (%)
      if (target.tagName === 'IMG' && target.style.position === 'absolute' && target.id !== 'watermark-img') {
          e.preventDefault();
          e.stopPropagation();

          if (selectedImage && selectedImage !== target) {
              clearSelectionHighlight(selectedImage);
          }
          target.style.outline = '2px dashed #3b82f6';
          target.style.outlineOffset = '2px';
          setSelectedImage(target);
          setSelectedSigControls({
              isAnchored: false,
              width: Math.round(target.offsetWidth || 160),
              offsetX: 0,
              offsetY: 0,
          });

          isDragging.current = true;
          dragMode.current = 'absolute';
          dragTarget.current = target;
          document.body.style.cursor = 'grabbing';

          const rect = target.getBoundingClientRect();
          dragOffset.current = {
              x: e.clientX - rect.left,
              y: e.clientY - rect.top
          };
      } else {
          if (selectedImage) {
              clearSelectionHighlight(selectedImage);
              setSelectedImage(null);
              setSelectedSigControls(null);
          }
      }
  };

  const startDrawing = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    
    let clientX, clientY;
    if ('touches' in e) {
      clientX = e.touches[0].clientX;
      clientY = e.touches[0].clientY;
    } else {
      clientX = (e as React.MouseEvent).clientX;
      clientY = (e as React.MouseEvent).clientY;
    }
    
    const x = (clientX - rect.left) * scaleX;
    const y = (clientY - rect.top) * scaleY;

    ctx.lineWidth = 3 * scaleX;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#000000';
    ctx.beginPath();
    ctx.moveTo(x, y);
    setIsDrawing(true);
  };

  const drawSignature = (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    if (!isDrawing) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    
    let clientX, clientY;
    if ('touches' in e) {
      clientX = e.touches[0].clientX;
      clientY = e.touches[0].clientY;
    } else {
      clientX = (e as React.MouseEvent).clientX;
      clientY = (e as React.MouseEvent).clientY;
    }
    
    const x = (clientX - rect.left) * scaleX;
    const y = (clientY - rect.top) * scaleY;

    ctx.lineTo(x, y);
    ctx.stroke();
    setHasSignature(true);
  };

  const stopDrawing = () => {
    setIsDrawing(false);
  };

  const clearSignature = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasSignature(false);
  };

  const saveSignature = async () => {
    if (!hasSignature || !canvasRef.current) return;
    setIsUploading(true);
    try {
      const canvas = canvasRef.current;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not get canvas context');

      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const data = imgData.data;

      let minX = canvas.width, minY = canvas.height, maxX = 0, maxY = 0;
      
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          const idx = (y * canvas.width + x) * 4;
          const a = data[idx + 3];
          if (a > 0) { // Not transparent
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }

      const padding = 20;
      minX = Math.max(0, minX - padding);
      minY = Math.max(0, minY - padding);
      maxX = Math.min(canvas.width, maxX + padding);
      maxY = Math.min(canvas.height, maxY + padding);

      const width = maxX - minX;
      const height = maxY - minY;

      const cropCanvas = document.createElement('canvas');
      cropCanvas.width = width;
      cropCanvas.height = height;
      const cropCtx = cropCanvas.getContext('2d');
      if (!cropCtx) throw new Error('Could not create crop context');
      
      cropCtx.putImageData(ctx.getImageData(minX, minY, width, height), 0, 0);

      const blob = await new Promise<Blob | null>(resolve => cropCanvas.toBlob(resolve, 'image/png'));
      if (blob) {
        const cleanLabel = signatureNameInput
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 30);
        const fileName = cleanLabel ? `firma_${cleanLabel}_${Date.now()}.png` : `firma_${Date.now()}.png`;
        const { error: uploadError } = await supabase.storage
          .from('plantillas_recursos')
          .upload(fileName, blob);
          
        if (uploadError) throw uploadError;
        showToast('Firma guardada en "Firmas" con fondo transparente');
        setSignatureNameInput('');
        setShowSignaturePad(false);
        clearSignature();
        setActiveTab('signatures');
        fetchResources();
      }
    } catch (error: any) {
      console.error(error);
      showToast('Error al guardar firma');
    } finally {
      setIsUploading(false);
    }
  };

  const handleContainerDoubleClick = (e: React.MouseEvent) => {
      const target = e.target as HTMLElement;
      const sigAnchor = target.closest('.unsaac-signature-anchor') as HTMLElement | null;
      if (sigAnchor) {
          e.preventDefault();
          e.stopPropagation();
          if (confirm('¿Eliminar esta firma anclada del documento?')) {
              sigAnchor.remove();
              setSelectedImage(null);
              setSelectedSigControls(null);
          }
          return;
      }
      if (target.tagName === 'IMG' && target.style.position === 'absolute' && target.id !== 'watermark-img') {
          e.preventDefault();
          e.stopPropagation();
          if(confirm("¿Eliminar esta imagen?")) {
              target.remove();
              setSelectedImage(null);
              setSelectedSigControls(null);
          }
      }
  };

  const fetchResources = async () => {
      try {
          const { data, error } = await supabase.storage.from('plantillas_recursos').list();
          if (data) {
              const sortedData = data.sort((a, b) => 
                new Date(b.created_at || '').getTime() - new Date(a.created_at || '').getTime()
              );
              const mappedResources = sortedData.map(file => {
                  const { data: urlData } = supabase.storage
                      .from('plantillas_recursos')
                      .getPublicUrl(file.name);
                  return { name: file.name, url: urlData.publicUrl };
              });
              setResources(mappedResources);
          }
      } catch (err) {
          console.error("Error fetching resources:", err);
      }
  };

  const handleDeleteResource = async (fileName: string) => {
      if (!window.confirm('¿Está seguro de eliminar este recurso?')) return;
      try {
          const { error } = await supabase.storage.from('plantillas_recursos').remove([fileName]);
          if (error) throw error;
          showToast('Recurso eliminado');
          await fetchResources();
      } catch (error) {
          console.error('Error al eliminar recurso:', error);
          showToast('Error al eliminar recurso');
      }
  };

  const showToast = (message: string) => {
    setNotification(message);
    setTimeout(() => setNotification(null), 3000);
  };

  const handleFormat = (command: string, value: string | undefined = undefined) => {
    // Si hay un elemento seleccionado (como el QR o imagen)
    if (selectedImage) {
      const targetEl = (selectedImage.classList?.contains('unsaac-qr-container') 
        ? selectedImage 
        : (selectedImage.closest('.unsaac-qr-container') as HTMLElement)) || selectedImage;
      const parent = targetEl.parentElement;

      if (command === 'justifyLeft') {
        targetEl.style.marginLeft = '0';
        targetEl.style.marginRight = 'auto';
        targetEl.style.alignSelf = 'flex-start';
        targetEl.style.textAlign = 'left';
        if (parent) {
          parent.style.textAlign = 'left';
          if (parent.style.display === 'flex') parent.style.justifyContent = 'flex-start';
        }
        showToast('QR alineado a la izquierda');
        return;
      }
      if (command === 'justifyCenter') {
        targetEl.style.marginLeft = 'auto';
        targetEl.style.marginRight = 'auto';
        targetEl.style.alignSelf = 'center';
        targetEl.style.textAlign = 'center';
        if (parent) {
          parent.style.textAlign = 'center';
          if (parent.style.display === 'flex') parent.style.justifyContent = 'center';
        }
        showToast('QR centrado');
        return;
      }
      if (command === 'justifyRight') {
        targetEl.style.marginLeft = 'auto';
        targetEl.style.marginRight = '0';
        targetEl.style.alignSelf = 'flex-end';
        targetEl.style.textAlign = 'right';
        if (parent) {
          parent.style.textAlign = 'right';
          if (parent.style.display === 'flex') parent.style.justifyContent = 'flex-end';
        }
        showToast('QR alineado a la derecha');
        return;
      }
    }

    // Si el cursor está en el contenedor del QR o bloque adyacente
    const sel = window.getSelection();
    if (sel && sel.anchorNode) {
      const node = sel.anchorNode.nodeType === Node.ELEMENT_NODE 
        ? (sel.anchorNode as HTMLElement) 
        : sel.anchorNode.parentElement;
      const qrEl = node?.closest('.unsaac-qr-container, .qr-block-wrapper') as HTMLElement | null;
      if (qrEl) {
        const parent = qrEl.parentElement;
        if (command === 'justifyLeft') {
          qrEl.style.marginLeft = '0';
          qrEl.style.marginRight = 'auto';
          qrEl.style.alignSelf = 'flex-start';
          qrEl.style.textAlign = 'left';
          if (parent) {
            parent.style.textAlign = 'left';
            if (parent.style.display === 'flex') parent.style.justifyContent = 'flex-start';
          }
          showToast('Alineado a la izquierda');
          return;
        }
        if (command === 'justifyCenter') {
          qrEl.style.marginLeft = 'auto';
          qrEl.style.marginRight = 'auto';
          qrEl.style.alignSelf = 'center';
          qrEl.style.textAlign = 'center';
          if (parent) {
            parent.style.textAlign = 'center';
            if (parent.style.display === 'flex') parent.style.justifyContent = 'center';
          }
          showToast('Centrado');
          return;
        }
        if (command === 'justifyRight') {
          qrEl.style.marginLeft = 'auto';
          qrEl.style.marginRight = '0';
          qrEl.style.alignSelf = 'flex-end';
          qrEl.style.textAlign = 'right';
          if (parent) {
            parent.style.textAlign = 'right';
            if (parent.style.display === 'flex') parent.style.justifyContent = 'flex-end';
          }
          showToast('Alineado a la derecha');
          return;
        }
      }
    }

    document.execCommand(command, false, value);
    editorRef.current?.focus();
  };

  const handleInsertVariable = (code: string) => {
    if (editorRef.current) {
        editorRef.current.focus();

        if (code === '{{codigo_qr}}' && qrDataUrl) {
          const qrHtml = `<div class="unsaac-qr-container" style="display: inline-flex; flex-direction: column; align-items: flex-start; text-align: left; vertical-align: middle; margin: 4px 0; cursor: pointer;" title="Código QR Oficial. Clic para seleccionar y alinear a izquierda/centro/derecha">
            <img class="unsaac-qr-img" src="${qrDataUrl}" style="width: 96px; height: 96px; display: block; border: 1px solid #cbd5e1; border-radius: 4px; padding: 2px; background: white;" alt="QR Verificación" />
            <span style="font-size: 8px; color: #7b1523; font-family: monospace; font-weight: bold; margin-top: 2px;">${verificationCode}</span>
          </div>`;
          document.execCommand('insertHTML', false, qrHtml);
          showToast('Código QR insertado. Usa los botones de alineación para ubicarlo.');
          return;
        }

        const success = document.execCommand('insertText', false, code);
        if(!success) {
             editorRef.current.innerText += ` ${code}`;
        }
    }
  };

  const createAnchoredSignatureElement = (
    url: string,
    widthPx = 170,
    offsetX = 0,
    offsetY = -36
  ): HTMLSpanElement => {
    const span = document.createElement('span');
    span.className = 'unsaac-signature-anchor';
    span.contentEditable = 'false';
    span.dataset.sigWidth = String(widthPx);
    span.dataset.sigOffsetX = String(offsetX);
    span.dataset.sigOffsetY = String(offsetY);
    span.style.display = 'inline-block';
    span.style.position = 'relative';
    span.style.width = '1px';
    span.style.height = '1px';
    span.style.lineHeight = '0';
    span.style.fontSize = '0';
    span.style.marginRight = '-1px';
    span.style.verticalAlign = 'baseline';
    span.style.overflow = 'visible';
    span.style.userSelect = 'none';

    const img = document.createElement('img');
    img.className = 'unsaac-signature-img';
    img.src = url;
    img.alt = 'Firma Oficial';
    img.contentEditable = 'false';
    img.draggable = false;
    img.style.position = 'absolute';
    img.style.left = `${Math.round(offsetX - widthPx / 2)}px`;
    img.style.top = `${Math.round(offsetY)}px`;
    img.style.width = `${widthPx}px`;
    img.style.maxWidth = 'none';
    img.style.height = 'auto';
    img.style.mixBlendMode = 'multiply';
    img.style.zIndex = '20';
    img.style.cursor = 'grab';
    img.title = 'Firma anclada al renglón. Arrastra para ajustar posición relativa, rueda del mouse para tamaño, Supr para borrar.';

    span.appendChild(img);
    return span;
  };

  const insertNodeAtSavedCursor = (node: Node): boolean => {
    if (!editorRef.current) return false;
    editorRef.current.focus();
    const sel = window.getSelection();
    let range: Range | null = null;

    if (savedRangeRef.current && editorRef.current.contains(savedRangeRef.current.commonAncestorContainer)) {
      range = savedRangeRef.current.cloneRange();
    } else if (sel && sel.rangeCount > 0) {
      const currentRange = sel.getRangeAt(0);
      if (editorRef.current.contains(currentRange.commonAncestorContainer)) {
        range = currentRange;
      }
    }

    if (range) {
      range.deleteContents();
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
      savedRangeRef.current = range.cloneRange();
      return true;
    }

    editorRef.current.appendChild(node);
    return false;
  };

  const handleInsertAnchoredSignature = (url: string, widthPx = 170) => {
    if (!editorRef.current) return;
    const anchor = createAnchoredSignatureElement(url, widthPx, 0, -46);
    const insertedAtCursor = insertNodeAtSavedCursor(anchor);
    selectAnchoredSignature(anchor);
    showToast(
      insertedAtCursor
        ? 'Firma anclada sin alterar el espacio. Arrástrala libremente sobre la línea para re-anclarla donde desees.'
        : 'Firma insertada. Arrástrala directamente sobre el nombre o línea de firma para anclarla allí.'
    );
  };

  const handleInsertSignatureBlock = (url: string) => {
    if (!editorRef.current) return;
    const wrapper = document.createElement('div');
    wrapper.style.textAlign = 'center';
    wrapper.style.margin = '14px auto 8px auto';
    wrapper.style.maxWidth = '300px';
    wrapper.style.pageBreakInside = 'avoid';

    const headerP = document.createElement('p');
    headerP.style.margin = '0 0 14px 0';
    headerP.style.fontSize = '10px';
    headerP.style.fontWeight = '700';
    headerP.style.color = '#7b1523';
    headerP.style.lineHeight = '1.2';
    headerP.innerHTML = 'UNIVERSIDAD NACIONAL DE SAN ANTONIO ABAD DEL CUSCO<br/>DIRECCIÓN DE ADMISIÓN';

    const lineDiv = document.createElement('div');
    lineDiv.style.borderTop = '1px solid #1e293b';
    lineDiv.style.width = '240px';
    lineDiv.style.margin = '0 auto';
    lineDiv.style.paddingTop = '3px';
    lineDiv.style.textAlign = 'center';

    const nameP = document.createElement('p');
    nameP.style.margin = '0';
    nameP.style.fontSize = '11px';
    nameP.style.fontWeight = '800';
    nameP.style.color = '#7b1523';
    const anchor = createAnchoredSignatureElement(url, 165, 0, -48);
    nameP.appendChild(anchor);
    nameP.appendChild(document.createTextNode('Dr. NOMBRE DE LA AUTORIDAD'));

    const roleP = document.createElement('p');
    roleP.style.margin = '0';
    roleP.style.fontSize = '10px';
    roleP.style.color = '#334155';
    roleP.textContent = 'DIRECTOR';

    lineDiv.appendChild(nameP);
    lineDiv.appendChild(roleP);

    wrapper.appendChild(headerP);
    wrapper.appendChild(lineDiv);

    insertNodeAtSavedCursor(wrapper);
    selectAnchoredSignature(anchor);
    showToast('Bloque de firma compacto insertado. Puedes editar el nombre y arrastrar la firma libremente.');
  };

  const handleConvertLegacyToAnchored = () => {
    if (!selectedImage || selectedImage.tagName !== 'IMG' || !editorRef.current) return;
    const imgEl = selectedImage as HTMLImageElement;
    const url = imgEl.src;
    const widthPx = Math.max(80, Math.min(340, Math.round(imgEl.offsetWidth || 170)));
    imgEl.remove();
    setSelectedImage(null);
    setSelectedSigControls(null);
    handleInsertAnchoredSignature(url, widthPx);
  };

  const handleSignatureImageUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;

      setIsUploading(true);
      try {
          const fileExt = file.name.split('.').pop() || 'png';
          const baseName = file.name
            .replace(/\.[^.]+$/, '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 28);
          const fileName = `firma_${baseName || 'oficial'}_${Date.now()}.${fileExt}`;
          const { error: uploadError } = await supabase.storage
              .from('plantillas_recursos')
              .upload(fileName, file);

          if (uploadError) throw uploadError;

          const { data: urlData } = supabase.storage
              .from('plantillas_recursos')
              .getPublicUrl(fileName);

          handleInsertAnchoredSignature(urlData.publicUrl);
          await fetchResources();
      } catch (error) {
          console.error('Error uploading signature image:', error);
          showToast('Error al subir imagen de firma');
      } finally {
          setIsUploading(false);
          if (signatureUploadInputRef.current) signatureUploadInputRef.current.value = '';
      }
  };

  const handleInsertImageHTML = (url: string) => {
      if (editorRef.current) {
        const editorRect = editorRef.current.getBoundingClientRect();
        const scrollTop = editorRef.current.parentElement?.scrollTop || 0;
        
        // Calculate initial position in percentages
        const initialTopPx = scrollTop + 150;
        const topPercent = (initialTopPx / editorRect.height) * 100;
        const leftPercent = (100 / editorRect.width) * 100;
        const widthPercent = (150 / editorRect.width) * 100;
        
        const img = document.createElement('img');
        img.src = url;
        img.style.position = 'absolute';
        img.style.top = `${topPercent}%`; 
        img.style.left = `${leftPercent}%`;
        img.style.width = `${widthPercent}%`; 
        img.style.zIndex = '9999'; 
        img.style.mixBlendMode = 'multiply';
        
        img.style.cursor = 'grab';
        img.contentEditable = "false";
        img.draggable = false;
        img.title = 'Arrastra para mover. Clic para seleccionar. Rueda del ratón para cambiar tamaño. Suprimir para borrar.';
        
        // Ensure the image is appended directly to the editor root so it doesn't get wrapped in paragraphs
        editorRef.current.appendChild(img);
        showToast('Imagen insertada. Arrástrala para ubicarla.');
      }
  };

  const handleSetBackground = (url: string) => {
      if (editorRef.current) {
          const watermarkContainer = editorRef.current.querySelector('#watermark-container');
          if (watermarkContainer) {
              watermarkContainer.innerHTML = `<img id="watermark-img" src="${url}" style="width: 70%; height: auto; filter: grayscale(100%);" />`;
              showToast('Fondo actualizado');
          } else {
              const container = document.createElement('div');
              container.id = 'watermark-container';
              container.style.cssText = "position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; z-index: 0; opacity: 0.08;";
              container.innerHTML = `<img id="watermark-img" src="${url}" style="width: 70%; height: auto; filter: grayscale(100%);" />`;
              
              if(editorRef.current.firstChild) {
                  editorRef.current.insertBefore(container, editorRef.current.firstChild);
              } else {
                  editorRef.current.appendChild(container);
              }
              showToast('Fondo añadido');
          }
      }
  };

  const handleImageUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;

      setIsUploading(true);
      try {
          const fileExt = file.name.split('.').pop();
          const fileName = `recurso_${Date.now()}.${fileExt}`;
          const { error: uploadError } = await supabase.storage
              .from('plantillas_recursos')
              .upload(fileName, file);

          if (uploadError) throw uploadError;

          const { data: urlData } = supabase.storage
              .from('plantillas_recursos')
              .getPublicUrl(fileName);

          handleInsertImageHTML(urlData.publicUrl);
          await fetchResources();
          
      } catch (error) {
          console.error("Error uploading image:", error);
          showToast('Error al subir imagen');
      } finally {
          setIsUploading(false);
          if (imageInputRef.current) imageInputRef.current.value = '';
      }
  };

  const handleSave = async () => {
    if (!editorRef.current) return;
    setIsSaving(true);
    
    try {
        // 1. CLONAR Y LIMPIAR HTML ANTES DE GUARDAR
        const clone = editorRef.current.cloneNode(true) as HTMLElement;

        // Limpiar únicamente marcas visuales de selección en firmas ancladas (conservando posicionamiento relativo y transparencia)
        clone.querySelectorAll<HTMLElement>('.unsaac-signature-anchor').forEach((anchor) => {
            anchor.style.outline = '';
            anchor.style.boxShadow = '';
            anchor.style.background = '';
            anchor.removeAttribute('data-editor-selected');
        });
        clone.querySelectorAll<HTMLImageElement>('.unsaac-signature-img').forEach((img) => {
            img.style.cursor = '';
            img.style.outline = '';
            img.style.outlineOffset = '';
            img.style.maxWidth = 'none';
            img.removeAttribute('draggable');
            img.removeAttribute('title');
        });
        clone.querySelectorAll<HTMLElement>('.unsaac-qr-container').forEach((qr) => {
            qr.style.outline = '';
            qr.style.outlineOffset = '';
        });

        const images = clone.getElementsByTagName('img');
        for (let i = 0; i < images.length; i++) {
            const img = images[i];
            if (img.classList.contains('unsaac-signature-img')) continue;
            if (img.style.position === 'absolute') {
                img.style.cursor = ''; 
                img.style.outline = '';
                img.style.outlineOffset = '';
                img.removeAttribute('contenteditable');
                img.removeAttribute('draggable');
                img.removeAttribute('title');
            }
        }
        
        let cleanContent = clone.innerHTML;
        
        // Garantizar que las variables {{fecha_actual}} y {{usuario_iniciales}} se guarden como variables dinámicas
        cleanContent = cleanContent
          .replace(CUSCO_DATE_REGEX, 'Cusco, {{fecha_actual}}')
          .replace(/Usuario:\s*(?:JA|JCH|DA)\b/g, 'Usuario: {{usuario_iniciales}}');
        
        if (!cleanContent.trim()) {
            showToast('Error: El contenido parece estar vacío.');
            setIsSaving(false);
            return;
        }

        const payload = {
            name: documentTitle,
            category: category,
            content: cleanContent,
            description: '',
            last_modified: new Date().toLocaleDateString(),
            thumbnail: 'https://placehold.co/400x500/f1f5f9/94a3b8?text=' + encodeURIComponent(documentTitle.substring(0, 15))
        };

        if (isNew) {
            const { data: insertedData, error } = await supabase.from('templates').insert([payload]).select();
            if (error) throw error;
            showToast('Plantilla creada exitosamente');
            try { 
              await logTemplateAction('Creación', documentTitle, `Categoría: ${category}`);
            } catch(e) {}
            setTimeout(() => navigate('/templates'), 1000);
        } else {
            // Check if id is a UUID (standard 36 chars) or a default template slug
            const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id || '');
            if (isUuid) {
              const { error } = await supabase.from('templates').update(payload).eq('id', id);
              if (error) throw error;
            } else {
              // It's a default model being saved as a custom record in DB
              const { data: insertedData, error } = await supabase.from('templates').insert([payload]).select();
              if (error) throw error;
              if (insertedData && insertedData[0]?.id) {
                navigate(`/templates/${insertedData[0].id}`, { replace: true });
              }
            }
            setFetchedContent(cleanContent);
            showToast('Cambios guardados');
            try { 
              await logTemplateAction('Edición', documentTitle, `Categoría: ${category}`);
            } catch(e) {}
        }
    } catch (error: any) {
        console.error("Error saving:", error);
        
        let msg = `Error al guardar: ${error.message || 'Error desconocido'}`;
        
        if (error.code === '42703') { 
             msg = "Error de Base de Datos: La tabla 'templates' no tiene las columnas correctas (falta 'description' o 'thumbnail'). Ve a Configuración y ejecuta el script de 'Plantillas Recurrentes + Fix Estructura'.";
        } else if (error.code === '42P01') { 
             msg = "Error de Base de Datos: La tabla 'templates' no existe. Ve a Configuración y ejecuta el script.";
        } else if (error.code === '42501') { 
             msg = "Permiso denegado (RLS): La base de datos no permite guardar. Ve a Configuración y ejecuta el script para reparar los permisos.";
        }
        
        alert(msg);
        showToast('Error al guardar en base de datos');
    } finally {
        setIsSaving(false);
    }
  };

  const handleFinalize = async () => {
      if (!fileNumber) return;
      if (!confirm("¿Está seguro de finalizar este trámite? El expediente se marcará como ATENDIDO.")) return;
      
      setIsSaving(true);
      try {
          // 1. Update status
          const { error } = await supabase.from('expedientes')
            .update({ status: 'Atendido' })
            .eq('number', fileNumber);
            
          if (error) throw error;

          // 2. Registrar emisión oficial con código QR y usuario para verificación
          await registerDocumentEmission({
            verificationCode,
            documentType: documentTitle || 'CONSTANCIA DE INGRESO',
            studentName: studentData?.NOMBRE,
            studentDni: studentData?.CODPOSTULANTE,
            studentCode: studentData?.CODPOSTULANTE,
            career: studentData?.CARRERA,
            modality: studentData?.MODALIDAD,
            semester: studentData?.SEMESTRE,
            score: studentData?.NOTA,
            meritOrder: studentData?.OMERITO,
            admissionDate: studentData?.FECHAINGRESO,
            expNumber: fileNumber,
            userName: user?.name,
            userInitials,
            userId: user?.id
          }).catch(e => console.warn('Emission registration error:', e));
          
          showToast('Trámite finalizado correctamente');
          setTimeout(() => navigate('/incoming'), 1500);
      } catch (err: any) {
          console.error(err);
          showToast('Error al finalizar trámite');
      } finally {
          setIsSaving(false);
      }
  };

  if (isLoading) {
      return (
          <div className="flex items-center justify-center h-full w-full bg-slate-100">
               <div className="flex flex-col items-center gap-2">
                  <span className="material-symbols-outlined text-4xl animate-spin text-primary">progress_activity</span>
                  <p className="text-slate-500 text-sm">Cargando editor...</p>
              </div>
          </div>
      )
  }

  const getProcessedPreviewHtml = () => {
    let html = '';
    if (editorRef.current) {
      const clone = editorRef.current.cloneNode(true) as HTMLElement;
      clone.querySelectorAll<HTMLElement>('.unsaac-signature-anchor').forEach((anchor) => {
        anchor.style.outline = '';
        anchor.style.boxShadow = '';
        anchor.style.background = '';
      });
      clone.querySelectorAll<HTMLElement>('.unsaac-signature-img, .unsaac-qr-container, img').forEach((el) => {
        el.style.outline = '';
        el.style.outlineOffset = '';
      });
      html = clone.innerHTML;
    }
    const today = todayDateStr;
    html = html
      .replace(/{{\s*(?:fecha_actual|FECHA_ACTUAL|fecha|FECHA)\s*}}/gi, today)
      .replace(CUSCO_DATE_REGEX, `Cusco, ${today}`)
      .replace(/{{usuario_iniciales}}/gi, userInitials)
      .replace(/{{usuario}}/gi, userInitials)
      .replace(/Usuario:\s*(?:JA|JCH|DA)\b/g, `Usuario: ${userInitials}`);

    if (qrDataUrl) {
      const qrSealHtml = `<div class="unsaac-qr-container" style="display: inline-flex; flex-direction: column; align-items: flex-start; text-align: left; vertical-align: middle; margin: 4px 0;">
        <img class="unsaac-qr-img" src="${qrDataUrl}" style="width: 96px; height: 96px; display: block; border: 1px solid #cbd5e1; border-radius: 4px; padding: 2px; background: white;" alt="QR Verificación" />
        <span style="font-size: 8px; color: #7b1523; font-family: monospace; font-weight: bold; margin-top: 2px;">${verificationCode}</span>
      </div>`;
      html = html
        .replace(/{{codigo_qr}}/gi, qrSealHtml)
        .replace(/{{CODIGO_QR}}/gi, qrSealHtml)
        .replace(/{{qr}}/gi, qrSealHtml);
    }
    return html;
  };

  return (
    <div className="flex flex-col h-full bg-slate-100 overflow-hidden relative">
      
      {notification && (
        <div className="absolute top-20 right-8 z-50 bg-slate-800 text-white px-4 py-3 rounded-lg shadow-xl flex items-center gap-2 animate-in fade-in slide-in-from-top-5">
            <span className="material-symbols-outlined text-green-400">check_circle</span>
            {notification}
        </div>
      )}

      {showPreview && (
          <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
              <div className="bg-slate-200 rounded-xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col">
                  <div className="flex items-center justify-between p-4 border-b border-slate-300 bg-white rounded-t-xl">
                      <h3 className="font-bold text-slate-800">Vista Previa de Impresión</h3>
                      <button onClick={() => setShowPreview(false)} className="text-slate-500 hover:text-slate-800">
                          <span className="material-symbols-outlined">close</span>
                      </button>
                  </div>
                  <div className="flex-1 overflow-auto p-8 flex justify-center bg-slate-200">
                       <div 
                            className="bg-white shadow-lg p-[25mm] relative pointer-events-none origin-top"
                            style={{ 
                                ...getPaperDimensions(),
                                transform: 'scale(0.8)'
                            }} 
                            dangerouslySetInnerHTML={{ __html: getProcessedPreviewHtml() }}
                        />
                  </div>
                  <div className="p-4 bg-white border-t border-slate-300 rounded-b-xl flex justify-end gap-2">
                      <button onClick={() => setShowPreview(false)} className="px-4 py-2 text-slate-600 font-medium">Cerrar</button>
                      <button 
                        onClick={handlePrint}
                        className="px-4 py-2 bg-primary text-white rounded-lg font-medium flex items-center gap-2 hover:bg-red-800 transition-colors"
                      >
                          <span className="material-symbols-outlined text-[18px]">print</span>
                          Imprimir
                      </button>
                  </div>
              </div>
          </div>
      )}

      <header className="bg-white border-b border-slate-200 h-16 px-4 flex items-center justify-between shrink-0 z-10">
        <div className="flex items-center gap-4">
          <button 
            onClick={() => navigate('/templates')}
            className="size-8 flex items-center justify-center rounded-full hover:bg-slate-100 text-slate-500"
          >
            <span className="material-symbols-outlined">arrow_back</span>
          </button>
          <div className="flex flex-col">
            <input 
              value={documentTitle}
              onChange={(e) => setDocumentTitle(e.target.value)}
              className="font-bold text-slate-900 text-sm focus:outline-none focus:border-b focus:border-primary bg-transparent"
              placeholder="Nombre de la plantilla"
            />
            <span className="text-xs text-slate-400">
                {fileNumber ? `Atendiendo Exp: ${fileNumber}` : (isNew ? 'Borrador no guardado' : 'Modo edición')}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3">
             <button 
                onClick={loadDefaultTemplate}
                className="flex items-center gap-2 px-3 py-2 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-lg text-xs font-bold transition-colors mr-2 border border-transparent hover:border-red-100"
                title="Reiniciar plantilla al diseño original"
             >
                 <span className="material-symbols-outlined text-[18px]">restart_alt</span>
                 Restaurar Formato
             </button>

             <button 
                onClick={() => setShowPreview(true)}
                className="flex items-center gap-2 px-4 py-2 text-slate-600 hover:bg-slate-50 rounded-lg text-sm font-medium transition-colors"
             >
                 <span className="material-symbols-outlined text-[20px]">visibility</span>
                 Previsualizar
             </button>
             
             {fileNumber && (
                 <button 
                    onClick={handleFinalize}
                    disabled={isSaving}
                    className="flex items-center gap-2 px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg text-sm font-bold shadow-md shadow-green-900/20 transition-colors disabled:opacity-70"
                 >
                     <span className="material-symbols-outlined text-[20px]">check_circle</span>
                     Finalizar Trámite
                 </button>
             )}

             <button 
                onClick={handleSave}
                disabled={isSaving}
                className="flex items-center gap-2 px-4 py-2 bg-primary hover:bg-red-800 text-white rounded-lg text-sm font-bold shadow-md shadow-red-900/20 transition-colors disabled:opacity-70 disabled:cursor-not-allowed"
             >
                 {isSaving ? (
                     <span className="material-symbols-outlined text-[20px] animate-spin">progress_activity</span>
                 ) : (
                    <span className="material-symbols-outlined text-[20px]">save</span>
                 )}
                 {isSaving ? 'Guardando...' : 'Guardar Plantilla'}
             </button>
        </div>
      </header>

      <div className="flex flex-1 overflow-hidden">
        
        <aside className="w-80 bg-white border-r border-slate-200 flex flex-col shrink-0 z-10">
            <div className="grid grid-cols-4 border-b border-slate-200">
                <button 
                    onClick={() => setActiveTab('variables')}
                    className={`py-3 text-[11px] font-bold uppercase tracking-wider ${activeTab === 'variables' ? 'text-primary border-b-2 border-primary bg-primary/5' : 'text-slate-500 hover:bg-slate-50'}`}
                >
                    Variables
                </button>
                <button 
                    onClick={() => setActiveTab('signatures')}
                    className={`py-3 text-[11px] font-bold uppercase tracking-wider flex items-center justify-center gap-1 ${activeTab === 'signatures' ? 'text-primary border-b-2 border-primary bg-primary/5' : 'text-slate-500 hover:bg-slate-50'}`}
                >
                    Firmas
                </button>
                <button 
                    onClick={() => setActiveTab('images')}
                    className={`py-3 text-[11px] font-bold uppercase tracking-wider ${activeTab === 'images' ? 'text-primary border-b-2 border-primary bg-primary/5' : 'text-slate-500 hover:bg-slate-50'}`}
                >
                    Recursos
                </button>
                <button 
                    onClick={() => setActiveTab('settings')}
                    className={`py-3 text-[11px] font-bold uppercase tracking-wider ${activeTab === 'settings' ? 'text-primary border-b-2 border-primary bg-primary/5' : 'text-slate-500 hover:bg-slate-50'}`}
                >
                    Ajustes
                </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4">
                {activeTab === 'variables' && (
                    <div className="flex flex-col gap-3">
                        <p className="text-xs text-slate-500 mb-2">Haga clic para insertar en el documento.</p>
                        {variables.map((v) => (
                            <div 
                                key={v.code} 
                                onClick={() => handleInsertVariable(v.code)}
                                className="group p-3 rounded-lg border border-slate-200 bg-slate-50 hover:border-primary hover:shadow-sm cursor-pointer transition-all select-none active:scale-95"
                            >
                                <div className="flex justify-between items-center mb-1">
                                    <span className="font-mono text-xs font-bold text-primary bg-primary/10 px-1.5 py-0.5 rounded border border-primary/20">{v.code}</span>
                                    <span className="material-symbols-outlined text-slate-300 text-[16px] group-hover:text-primary">add_circle</span>
                                </div>
                                <p className="text-xs text-slate-600">{v.desc}</p>
                            </div>
                        ))}
                    </div>
                )}

                {activeTab === 'signatures' && (
                    <div className="flex flex-col gap-4">
                        <input
                            type="file"
                            accept="image/*"
                            ref={signatureUploadInputRef}
                            className="hidden"
                            onChange={handleSignatureImageUpload}
                        />

                        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-[11px] leading-relaxed">
                            <p className="font-black uppercase tracking-wider flex items-center gap-1.5 mb-1">
                                <span className="material-symbols-outlined text-[16px] text-primary">ink_pen</span>
                                Firmas Inteligentes en Renglón
                            </p>
                            <p className="text-rose-800/90 font-medium">
                                Coloca el cursor en el renglón deseado (ej. sobre la línea de firma) y haz clic en <b>Anclar en Renglón</b>. La firma se superpone con fondo transparente sin empujar el texto y <b>se mueve automáticamente</b> si el documento crece.
                            </p>
                        </div>

                        <div className="flex gap-2">
                            <button
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => setShowSignaturePad(true)}
                                className="flex-1 border-2 border-dashed border-primary/40 bg-primary/5 rounded-xl p-3.5 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-primary/10 hover:border-primary transition-colors active:scale-95"
                            >
                                <span className="material-symbols-outlined text-primary text-2xl mb-1">draw</span>
                                <p className="text-[10px] font-black text-primary uppercase">Dibujar Firma</p>
                            </button>

                            <button
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => signatureUploadInputRef.current?.click()}
                                className={`flex-1 border-2 border-dashed border-slate-300 rounded-xl p-3.5 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-slate-50 hover:border-primary transition-colors active:scale-95 ${isUploading ? 'opacity-50 pointer-events-none' : ''}`}
                            >
                                {isUploading ? (
                                    <span className="material-symbols-outlined text-primary text-2xl mb-1 animate-spin">progress_activity</span>
                                ) : (
                                    <span className="material-symbols-outlined text-slate-500 text-2xl mb-1">upload_file</span>
                                )}
                                <p className="text-[10px] font-black text-slate-700 uppercase">Subir Firma</p>
                            </button>
                        </div>

                        <div>
                            <div className="flex justify-between items-center mb-3">
                                <h4 className="text-xs font-black text-slate-600 uppercase">
                                    Catálogo de Firmas ({resources.filter((r) => !/^recurso_/i.test(r.name)).length})
                                </h4>
                                <button
                                    type="button"
                                    onClick={() => fetchResources()}
                                    className="text-[10px] text-primary hover:underline flex items-center gap-0.5 font-bold"
                                >
                                    <span className="material-symbols-outlined text-[12px]">refresh</span>
                                    Actualizar
                                </button>
                            </div>

                            {(() => {
                                const sigList = resources.filter((r) => !/^recurso_/i.test(r.name));

                                if (sigList.length === 0) {
                                    return (
                                        <div className="text-center p-4 bg-slate-50 rounded-xl border border-slate-200 border-dashed space-y-2">
                                            <span className="material-symbols-outlined text-slate-300 text-3xl">signature</span>
                                            <p className="text-xs text-slate-500 font-medium">
                                                No hay firmas guardadas todavía.
                                            </p>
                                        </div>
                                    );
                                }

                                return (
                                    <div className="space-y-2.5">
                                        {sigList.map((res, index) => {
                                            const prettyName = res.name
                                                .replace(/^firma_/i, '')
                                                .replace(/_\d{10,}\.[a-z0-9]+$/i, '')
                                                .replace(/\.[a-z0-9]+$/i, '')
                                                .replace(/_/g, ' ')
                                                .trim() || `Firma ${index + 1}`;
                                            return (
                                                <div
                                                    key={res.name}
                                                    className="rounded-xl border border-slate-200 bg-slate-50 overflow-hidden shadow-xs hover:border-primary/50 transition-colors"
                                                >
                                                    <div className="h-20 bg-white flex items-center justify-center p-2 border-b border-slate-100 relative">
                                                        <img src={res.url} alt={res.name} className="max-h-full max-w-full object-contain" />
                                                        <button
                                                            type="button"
                                                            onClick={() => handleDeleteResource(res.name)}
                                                            className="absolute top-1.5 right-1.5 size-6 rounded-md bg-white/90 hover:bg-red-50 text-slate-400 hover:text-red-600 border border-slate-200 flex items-center justify-center transition-colors"
                                                            title="Eliminar firma del servidor"
                                                        >
                                                            <span className="material-symbols-outlined text-[14px]">delete</span>
                                                        </button>
                                                    </div>
                                                    <div className="p-2 space-y-1.5">
                                                        <p className="text-[10px] font-black text-slate-600 uppercase truncate" title={res.name}>
                                                            {prettyName}
                                                        </p>
                                                        <div className="flex gap-1.5">
                                                            <button
                                                                type="button"
                                                                onMouseDown={(e) => e.preventDefault()}
                                                                onClick={() => handleInsertAnchoredSignature(res.url)}
                                                                className="flex-1 bg-primary hover:bg-red-800 text-white text-[10px] font-black uppercase py-1.5 px-2 rounded-lg transition-colors flex items-center justify-center gap-1"
                                                                title="Inserta la firma anclada al renglón actual (sin empujar el texto)"
                                                            >
                                                                <span className="material-symbols-outlined text-[13px]">link</span>
                                                                Anclar en Renglón
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onMouseDown={(e) => e.preventDefault()}
                                                                onClick={() => handleInsertSignatureBlock(res.url)}
                                                                className="bg-slate-800 hover:bg-slate-900 text-white text-[10px] font-black uppercase py-1.5 px-2 rounded-lg transition-colors flex items-center justify-center gap-0.5"
                                                                title="Inserta un bloque completo (línea + firma superpuesta + nombre + cargo)"
                                                            >
                                                                <span className="material-symbols-outlined text-[13px]">badge</span>
                                                                Bloque
                                                            </button>
                                                        </div>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                );
                            })()}
                        </div>
                    </div>
                )}

                {activeTab === 'images' && (
                    <div className="flex flex-col gap-4">
                        <input 
                            type="file" 
                            accept="image/*" 
                            ref={imageInputRef} 
                            className="hidden" 
                            onChange={handleImageUpload}
                        />
                        
                        <div className="flex gap-2">
                            <button 
                                className={`flex-1 border-2 border-dashed border-slate-300 rounded-lg p-4 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-slate-50 hover:border-primary transition-colors active:scale-95 ${isUploading ? 'opacity-50 pointer-events-none' : ''}`}
                                onClick={() => imageInputRef.current?.click()}
                            >
                                {isUploading ? (
                                    <span className="material-symbols-outlined text-primary text-2xl mb-1 animate-spin">progress_activity</span>
                                ) : (
                                    <span className="material-symbols-outlined text-slate-400 text-2xl mb-1">cloud_upload</span>
                                )}
                                <p className="text-[10px] font-bold text-slate-700 uppercase">Subir Archivo</p>
                            </button>

                            <button 
                                className="flex-1 border-2 border-dashed border-slate-300 rounded-lg p-4 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-slate-50 hover:border-primary transition-colors active:scale-95"
                                onClick={() => setShowSignaturePad(true)}
                            >
                                <span className="material-symbols-outlined text-slate-400 text-2xl mb-1">draw</span>
                                <p className="text-[10px] font-bold text-slate-700 uppercase">Dibujar Firma</p>
                            </button>
                        </div>
                        
                        <div>
                            <div className="flex justify-between items-center mb-3">
                                <h4 className="text-xs font-bold text-slate-500 uppercase">
                                    Mis Recursos ({resources.filter((r) => /^recurso_/i.test(r.name)).length})
                                </h4>
                                <button 
                                    onClick={() => fetchResources()} 
                                    className="text-[10px] text-primary hover:underline flex items-center gap-1"
                                >
                                    <span className="material-symbols-outlined text-[12px]">refresh</span>
                                    Actualizar
                                </button>
                            </div>

                            {(() => {
                                const onlyResources = resources.filter((r) => /^recurso_/i.test(r.name));
                                if (onlyResources.length === 0) {
                                    return (
                                        <div className="text-center p-4 bg-slate-50 rounded-lg border border-slate-200 border-dashed space-y-2">
                                            <span className="material-symbols-outlined text-slate-300 text-2xl">folder_open</span>
                                            <p className="text-xs text-slate-500 font-medium">
                                                Todos los archivos anteriores fueron movidos a la pestaña <b>Firmas</b> para usarlos con anclaje adaptable.
                                            </p>
                                            <button
                                                type="button"
                                                onClick={() => setActiveTab('signatures')}
                                                className="text-[11px] font-black text-primary hover:underline uppercase"
                                            >
                                                Ir a Firmas ({resources.filter((r) => !/^recurso_/i.test(r.name)).length})
                                            </button>
                                        </div>
                                    );
                                }
                                return (
                                    <div className="grid grid-cols-2 gap-2">
                                        {onlyResources.map((res, index) => (
                                            <div 
                                                key={res.name || index}
                                                className="aspect-square bg-slate-100 rounded border border-slate-200 flex items-center justify-center relative group overflow-hidden"
                                            >
                                                <img src={res.url} alt={res.name} className="w-full h-full object-contain p-1" />
                                                <div className="absolute inset-0 bg-slate-900/80 flex flex-col items-center justify-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity p-2">
                                                    <button 
                                                        onMouseDown={(e) => e.preventDefault()}
                                                        onClick={() => handleInsertAnchoredSignature(res.url)}
                                                        className="w-full bg-primary text-white text-[10px] font-bold py-1 rounded hover:bg-red-800 transition-colors"
                                                        title="Insertar anclada al renglón (adaptable al texto)"
                                                    >
                                                        Anclar al Texto
                                                    </button>
                                                    <button 
                                                        onClick={() => handleInsertImageHTML(res.url)}
                                                        className="w-full bg-white text-slate-900 text-[10px] font-bold py-1 rounded hover:bg-slate-200 transition-colors"
                                                    >
                                                        Flotante (%)
                                                    </button>
                                                    <button 
                                                        onClick={() => handleSetBackground(res.url)}
                                                        className="w-full bg-slate-700 text-white text-[10px] font-bold py-1 rounded hover:bg-primary transition-colors border border-slate-600"
                                                    >
                                                        Fondo
                                                    </button>
                                                    <button 
                                                        onClick={() => handleDeleteResource(res.name)}
                                                        className="w-full bg-red-600 text-white text-[10px] font-bold py-1 rounded hover:bg-red-700 transition-colors border border-red-800 flex items-center justify-center gap-1"
                                                    >
                                                        <span className="material-symbols-outlined text-[12px]">delete</span> Borrar
                                                    </button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                );
                            })()}
                        </div>
                    </div>
                )}
                 {activeTab === 'settings' && (
                    <div className="flex flex-col gap-4">
                       <label className="flex flex-col gap-1">
                           <span className="text-xs font-bold text-slate-700">Categoría</span>
                           <select 
                                value={category}
                                onChange={(e) => setCategory(e.target.value)}
                                className="w-full rounded border border-slate-300 bg-white p-2 text-sm"
                            >
                               <option value="Admisión">Admisión</option>
                               <option value="Certificados">Certificados</option>
                               <option value="Resoluciones">Resoluciones</option>
                               <option value="Varios">Varios</option>
                           </select>
                       </label>
                    </div>
                )}
            </div>
        </aside>

        <div className="flex-1 bg-slate-100 overflow-auto flex justify-center p-8 relative">
            
            <div className="absolute top-4 left-1/2 -translate-x-1/2 bg-white rounded-lg shadow-lg border border-slate-200 p-1 flex items-center gap-1 z-20">
                <button 
                    onMouseDown={(e) => { e.preventDefault(); handleFormat('bold'); }}
                    className="size-8 rounded hover:bg-slate-100 flex items-center justify-center text-slate-600" 
                    title="Negrita"
                >
                    <span className="material-symbols-outlined text-[20px]">format_bold</span>
                </button>
                <button 
                    onMouseDown={(e) => { e.preventDefault(); handleFormat('italic'); }}
                    className="size-8 rounded hover:bg-slate-100 flex items-center justify-center text-slate-600" 
                    title="Cursiva"
                >
                    <span className="material-symbols-outlined text-[20px]">format_italic</span>
                </button>
                <button 
                    onMouseDown={(e) => { e.preventDefault(); handleFormat('underline'); }}
                    className="size-8 rounded hover:bg-slate-100 flex items-center justify-center text-slate-600" 
                    title="Subrayado"
                >
                    <span className="material-symbols-outlined text-[20px]">format_underlined</span>
                </button>
                <div className="w-px h-5 bg-slate-200 mx-1"></div>
                <button 
                    onMouseDown={(e) => { e.preventDefault(); handleFormat('justifyLeft'); }}
                    className="size-8 rounded hover:bg-slate-100 flex items-center justify-center text-slate-600" 
                    title="Izquierda"
                >
                    <span className="material-symbols-outlined text-[20px]">format_align_left</span>
                </button>
                <button 
                    onMouseDown={(e) => { e.preventDefault(); handleFormat('justifyCenter'); }}
                    className="size-8 rounded hover:bg-slate-100 flex items-center justify-center text-slate-600" 
                    title="Centro"
                >
                    <span className="material-symbols-outlined text-[20px]">format_align_center</span>
                </button>
                <button 
                    onMouseDown={(e) => { e.preventDefault(); handleFormat('justifyRight'); }}
                    className="size-8 rounded hover:bg-slate-100 flex items-center justify-center text-slate-600" 
                    title="Derecha"
                >
                    <span className="material-symbols-outlined text-[20px]">format_align_right</span>
                </button>
                <button 
                    onMouseDown={(e) => { e.preventDefault(); handleFormat('justifyFull'); }}
                    className="size-8 rounded hover:bg-slate-100 flex items-center justify-center text-slate-600" 
                    title="Justificado"
                >
                    <span className="material-symbols-outlined text-[20px]">format_align_justify</span>
                </button>
            </div>

            {/* Barra flotante inteligente de ajuste de Firma seleccionada */}
            {selectedImage && selectedSigControls && (
              <div
                onMouseDown={(e) => e.stopPropagation()}
                className="fixed bottom-5 left-1/2 -translate-x-1/2 z-40 bg-slate-900 text-white rounded-2xl shadow-2xl border border-slate-700 px-3.5 py-2 flex flex-wrap items-center gap-2.5 animate-in fade-in slide-in-from-bottom-3"
              >
                {selectedSigControls.isAnchored ? (
                  <>
                    <span className="text-[10px] font-black uppercase tracking-wider text-emerald-400 flex items-center gap-1">
                      <span className="material-symbols-outlined text-[15px]">link</span>
                      Firma Anclada
                    </span>
                    <div className="h-4 w-px bg-slate-700" />
                    {/* Tamaño */}
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] text-slate-400 font-bold uppercase">Tamaño:</span>
                      <button
                        type="button"
                        onClick={() => applyAnchoredSignatureMetrics(selectedImage, { width: selectedSigControls.width - 10 })}
                        className="size-6 rounded bg-slate-800 hover:bg-slate-700 flex items-center justify-center text-xs font-black"
                      >
                        -
                      </button>
                      <span className="text-[11px] font-mono font-bold w-11 text-center">{selectedSigControls.width}px</span>
                      <button
                        type="button"
                        onClick={() => applyAnchoredSignatureMetrics(selectedImage, { width: selectedSigControls.width + 10 })}
                        className="size-6 rounded bg-slate-800 hover:bg-slate-700 flex items-center justify-center text-xs font-black"
                      >
                        +
                      </button>
                    </div>
                    <div className="h-4 w-px bg-slate-700" />
                    {/* Ajuste fino relativo al renglón */}
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] text-slate-400 font-bold uppercase">Posición:</span>
                      <button
                        type="button"
                        onClick={() => applyAnchoredSignatureMetrics(selectedImage, { offsetY: selectedSigControls.offsetY - 4 })}
                        className="size-6 rounded bg-slate-800 hover:bg-slate-700 flex items-center justify-center"
                        title="Subir 4px respecto al renglón"
                      >
                        <span className="material-symbols-outlined text-[15px]">arrow_upward</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => applyAnchoredSignatureMetrics(selectedImage, { offsetY: selectedSigControls.offsetY + 4 })}
                        className="size-6 rounded bg-slate-800 hover:bg-slate-700 flex items-center justify-center"
                        title="Bajar 4px respecto al renglón"
                      >
                        <span className="material-symbols-outlined text-[15px]">arrow_downward</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => applyAnchoredSignatureMetrics(selectedImage, { offsetX: selectedSigControls.offsetX - 6 })}
                        className="size-6 rounded bg-slate-800 hover:bg-slate-700 flex items-center justify-center"
                        title="Mover izquierda 6px"
                      >
                        <span className="material-symbols-outlined text-[15px]">arrow_back</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => applyAnchoredSignatureMetrics(selectedImage, { offsetX: selectedSigControls.offsetX + 6 })}
                        className="size-6 rounded bg-slate-800 hover:bg-slate-700 flex items-center justify-center"
                        title="Mover derecha 6px"
                      >
                        <span className="material-symbols-outlined text-[15px]">arrow_forward</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => applyAnchoredSignatureMetrics(selectedImage, { offsetX: 0, offsetY: -36 })}
                        className="px-2 h-6 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-bold uppercase"
                        title="Centrar sobre el renglón"
                      >
                        Centrar
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <span className="text-[10px] font-black uppercase tracking-wider text-amber-400 flex items-center gap-1">
                      <span className="material-symbols-outlined text-[15px]">push_pin</span>
                      Imagen Flotante Fija (%)
                    </span>
                    <button
                      type="button"
                      onClick={handleConvertLegacyToAnchored}
                      className="px-2.5 h-7 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-black uppercase tracking-wider flex items-center gap-1 transition-colors"
                      title="Convierte esta imagen fija (%) en una firma inteligente anclada al renglón del cursor"
                    >
                      <span className="material-symbols-outlined text-[14px]">link</span>
                      Convertir a Firma Anclada
                    </button>
                  </>
                )}

                <div className="h-4 w-px bg-slate-700" />
                <button
                  type="button"
                  onClick={() => {
                    selectedImage.remove();
                    setSelectedImage(null);
                    setSelectedSigControls(null);
                    showToast('Firma eliminada');
                  }}
                  className="px-2 h-6 rounded bg-red-600/90 hover:bg-red-600 text-white text-[10px] font-black uppercase flex items-center gap-1"
                >
                  <span className="material-symbols-outlined text-[14px]">delete</span>
                  Borrar
                </button>
              </div>
            )}

            <div 
                ref={editorRef}
                className="bg-white shadow-2xl p-[25mm] relative focus:outline-none transition-all duration-300 mx-auto"
                style={getPaperDimensions()} 
                contentEditable 
                suppressContentEditableWarning={true}
                onMouseDown={handleContainerMouseDown} 
                onDoubleClick={handleContainerDoubleClick}
                onMouseUp={saveCurrentSelection}
                onKeyUp={saveCurrentSelection}
            />
        </div>

      </div>

        {showSignaturePad && (
            <div className="fixed inset-0 bg-slate-900/90 z-[9999] flex flex-col animate-in fade-in duration-200">
                <div className="p-4 flex flex-wrap justify-between items-center gap-3 bg-white shadow-md z-10">
                    <h3 className="font-black text-slate-900 uppercase">Firma Digital (Lienzo Completo)</h3>
                    <div className="flex items-center gap-2 flex-1 max-w-sm">
                        <input
                            type="text"
                            value={signatureNameInput}
                            onChange={(e) => setSignatureNameInput(e.target.value)}
                            placeholder="Nombre de firma (ej. Dr. Dennis Candia)..."
                            className="w-full h-9 px-3 rounded-lg border border-slate-300 text-xs font-bold text-slate-800 outline-none focus:border-primary"
                        />
                    </div>
                    <button className="text-red-500 font-bold px-4 hover:underline" onClick={() => setShowSignaturePad(false)}>Cerrar</button>
                </div>
                <div className="flex-1 relative m-4 md:m-8 rounded-xl shadow-2xl border-2 border-dashed border-slate-300 overflow-hidden" 
                     style={{ 
                         touchAction: 'none',
                         backgroundImage: "url(\"data:image/svg+xml,%3Csvg width='20' height='20' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M0 0h10v10H0zm10 10h10v10H10z' fill='%23d1d5db' fill-opacity='0.4' fill-rule='evenodd'/%3E%3C/svg%3E\")",
                         backgroundColor: '#f3f4f6'
                     }}>
                    <div className="absolute top-2 left-2 pointer-events-none opacity-50 text-slate-500 font-bold text-xs">
                         (FONDO TRANSPARENTE)
                    </div>
                    <canvas 
                        ref={canvasRef}
                        onMouseDown={startDrawing}
                        onMouseMove={drawSignature}
                        onMouseUp={stopDrawing}
                        onMouseLeave={stopDrawing}
                        onTouchStart={startDrawing}
                        onTouchMove={drawSignature}
                        onTouchEnd={stopDrawing}
                        className="w-full h-full cursor-crosshair touch-none absolute inset-0"
                    />
                </div>
                <div className="p-4 md:p-8 bg-slate-100 flex gap-4 md:gap-8 border-t border-slate-200">
                    <button onClick={clearSignature} className="flex-1 py-4 md:py-6 bg-white border border-slate-300 text-slate-600 rounded-xl font-bold text-sm md:text-xl hover:bg-slate-50 transition-colors shadow-sm uppercase tracking-widest">Limpiar Lienzo</button>
                    <button onClick={saveSignature} disabled={!hasSignature || isUploading} className="flex-[2] py-4 md:py-6 bg-primary text-white rounded-xl font-bold text-sm md:text-xl hover:bg-red-700 disabled:opacity-50 transition-colors shadow-lg shadow-red-200 flex justify-center items-center gap-2 uppercase tracking-widest">
                       {isUploading ? (
                           <>
                             <span className="material-symbols-outlined animate-spin hidden sm:inline-block">refresh</span>
                             Guardando...
                           </>
                       ) : (
                           <>
                             <span className="material-symbols-outlined hidden sm:inline-block">save</span>
                             Guardar Firma
                           </>
                       )}
                    </button>
                </div>
            </div>
        )}

    </div>
  );
};