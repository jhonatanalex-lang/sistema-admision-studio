import JsBarcode from 'jsbarcode';
import { getSavedPrinterName } from './ticketPrinter';
import { RegularizacionDocumentoEntregado, RegularizacionIngresoPrevio } from '../types';

export interface RegularizacionTicketData {
  stationId: string;
  operadorNombre: string;
  dni: string;
  nombresApellidos: string;
  carrera: string;
  area?: string | null;
  modalidad: string;
  semestre: string;
  anio: string;
  procesoDisplay?: string | null;
  tipoDocumento?: string | null;
  nota?: string;
  omerito?: string;
  filial?: string;
  reciboPago?: string | null;
  numeroIngreso: number;
  anulaIngresosPrevios: boolean;
  ingresosPrevios: RegularizacionIngresoPrevio[];
  documentos: RegularizacionDocumentoEntregado[];
  textoConformidad?: string;
  fechaHora?: string;
  codigoControl?: string;
}

export type RegularizacionPrintMode = 'both' | 'constancia' | 'caratula';

const escapeHtml = (val?: string | null) =>
  String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/**
 * Genera un SVG vectorial nítido (Code 128) del DNI para impresión térmica 80mm
 * y lectura instantánea con escáner de código de barras.
 */
export function generateDniBarcodeSvg(dni: string): string {
  const cleanDni = String(dni || '').replace(/[^a-zA-Z0-9]/g, '').trim();
  if (!cleanDni || typeof document === 'undefined') return '';
  try {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    JsBarcode(svg, cleanDni, {
      format: 'CODE128',
      width: 2.1,
      height: 52,
      displayValue: true,
      fontSize: 13,
      fontOptions: 'bold',
      font: 'monospace',
      textMargin: 3,
      margin: 6,
      background: '#ffffff',
      lineColor: '#000000',
    });
    svg.setAttribute('style', 'max-width: 100%; height: auto; display: block; margin: 0 auto; shape-rendering: crispEdges;');
    return svg.outerHTML;
  } catch (err) {
    console.warn('No se pudo generar código de barras SVG:', err);
    return `<div style="font-family:monospace;font-size:14px;font-weight:900;text-align:center;padding:6px;border:1px solid #000;">*${escapeHtml(cleanDni)}*</div>`;
  }
}

const SHARED_80MM_STYLES = `
  @page {
    size: 80mm auto;
    margin: 0mm;
  }
  * {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  html, body {
    width: 72mm;
    margin: 0 auto;
    padding: 2mm 1.5mm 5mm 1.5mm;
    font-family: 'Arial', 'Helvetica', sans-serif;
    color: #000000;
    background: #ffffff;
    font-size: 10.5px;
    line-height: 1.3;
  }
  .center { text-align: center; }
  .bold { font-weight: 800; }
  .upper { text-transform: uppercase; }
  .header-uni { font-size: 11px; font-weight: 900; letter-spacing: 0.2px; }
  .header-dir { font-size: 10px; font-weight: 800; margin-top: 1px; }
  .title-banner {
    background: #000;
    color: #fff;
    font-size: 11px;
    font-weight: 900;
    padding: 4px 6px;
    margin: 6px 0 4px 0;
    letter-spacing: 0.4px;
  }
  .meta-row {
    display: flex;
    justify-content: space-between;
    font-size: 9px;
    font-weight: 700;
    border-bottom: 1px dashed #000;
    padding-bottom: 4px;
    margin-bottom: 5px;
  }
  .dni-box {
    border: 1.5px solid #000;
    padding: 5px 6px;
    margin-bottom: 5px;
  }
  .dni-big {
    font-size: 15px;
    font-weight: 900;
    letter-spacing: 1px;
  }
  .name-big {
    font-size: 11.5px;
    font-weight: 900;
    margin-top: 2px;
  }
  .info-table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 5px;
  }
  .info-table td {
    padding: 2px 0;
    vertical-align: top;
    font-size: 9.8px;
  }
  .info-table td.lbl {
    width: 34%;
    font-weight: 800;
  }
  .info-table td.val {
    font-weight: 600;
  }
  .divider {
    border-top: 1px dashed #000;
    margin: 5px 0;
  }
  .section-title {
    font-size: 9.5px;
    font-weight: 900;
    text-transform: uppercase;
    margin-bottom: 3px;
  }
  .doc-item {
    font-size: 9px;
    margin-bottom: 1.5px;
  }
  .alert-box {
    border: 1.5px solid #000;
    margin: 6px 0;
  }
  .alert-title {
    background: #000;
    color: #fff;
    font-size: 9.5px;
    font-weight: 900;
    padding: 2.5px 4px;
    text-align: center;
  }
  .alert-body {
    padding: 4px;
    font-size: 8.8px;
    font-weight: 700;
  }
  .prev-item {
    margin-top: 2px;
    font-weight: 800;
  }
  .conformity {
    font-size: 8.5px;
    text-align: justify;
    margin-top: 5px;
  }
  .footer {
    font-size: 8.5px;
    margin-top: 7px;
    text-align: center;
    font-weight: 700;
  }
  /* Estilos específicos Ticket 2: Carátula para engrapar a documentos */
  .slip-top-grid {
    display: flex;
    border: 2px solid #000;
    margin: 5px 0;
  }
  .slip-proc {
    flex: 1;
    padding: 5px 6px;
    text-align: center;
    border-right: 2px solid #000;
  }
  .slip-proc-lbl {
    font-size: 8.5px;
    font-weight: 800;
    letter-spacing: 0.4px;
  }
  .slip-proc-val {
    font-size: 14px;
    font-weight: 900;
    margin-top: 1px;
  }
  .slip-area {
    width: 24mm;
    background: #000;
    color: #fff;
    padding: 5px 4px;
    text-align: center;
    display: flex;
    flex-direction: column;
    justify-content: center;
  }
  .slip-area-lbl {
    font-size: 8px;
    font-weight: 800;
    letter-spacing: 0.5px;
  }
  .slip-area-val {
    font-size: 16px;
    font-weight: 900;
    line-height: 1.05;
  }
  .slip-highlight-box {
    border: 2px solid #000;
    padding: 5px 6px;
    margin-bottom: 5px;
    text-align: center;
  }
  .slip-highlight-lbl {
    font-size: 8px;
    font-weight: 800;
    letter-spacing: 0.5px;
    border-bottom: 1px solid #000;
    padding-bottom: 2px;
    margin-bottom: 3px;
  }
  .slip-mod-val {
    font-size: 12px;
    font-weight: 900;
    line-height: 1.2;
  }
  .slip-career-val {
    font-size: 12.5px;
    font-weight: 900;
    line-height: 1.2;
  }
  .slip-normal-block {
    padding: 4px 2px;
    font-size: 10.2px;
    line-height: 1.38;
  }
  .slip-normal-row {
    margin-bottom: 2px;
  }
  .slip-barcode-wrap {
    margin-top: 5px;
    padding-top: 4px;
    border-top: 1px dashed #000;
    text-align: center;
  }
  .cut-line {
    border-top: 1.5px dashed #000;
    margin: 10px 0;
    padding-top: 3px;
    text-align: center;
    font-size: 8.5px;
    font-weight: 800;
    page-break-before: always;
  }
`;

function buildConstanciaBodyHtml(data: RegularizacionTicketData): string {
  const nowStr =
    data.fechaHora ||
    new Date().toLocaleString('es-PE', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });

  const deliveredDocs = (data.documentos || []).filter((d) => d.entregado);
  const missingDocs = (data.documentos || []).filter((d) => !d.entregado);

  const prevWarningHtml =
    data.anulaIngresosPrevios && data.ingresosPrevios?.length > 0
      ? `
      <div class="alert-box">
        <div class="alert-title">AVISO DE REINGRESO (${data.numeroIngreso}° INGRESO)</div>
        <div class="alert-body">
          Por el presente nuevo ingreso, quedan ANULADOS los ingresos anteriores registrados:
          ${data.ingresosPrevios
            .map(
              (p) =>
                `<div class="prev-item">• ${escapeHtml(p.carrera)} (${escapeHtml(p.semestre || p.anio)} - ${escapeHtml(p.modalidad)})</div>`
            )
            .join('')}
        </div>
      </div>`
      : '';

  return `
    <div class="center">
      <div class="header-uni">UNSAAC — CUSCO</div>
      <div class="header-dir">DIRECCIÓN DE ADMISIÓN</div>
      <div class="title-banner">CONSTANCIA DE INGRESO / REGULARIZACIÓN</div>
    </div>

    <div class="meta-row">
      <span>VENTANILLA: ${escapeHtml(data.stationId)}</span>
      <span>${escapeHtml(nowStr)}</span>
    </div>

    <div class="dni-box center">
      <div class="dni-big">${escapeHtml(data.tipoDocumento || 'DNI')}: ${escapeHtml(data.dni)}</div>
      <div class="name-big upper">${escapeHtml(data.nombresApellidos)}</div>
    </div>

    <table class="info-table">
      <tr>
        <td class="lbl">CARRERA:</td>
        <td class="val upper bold">${escapeHtml(data.carrera)}</td>
      </tr>
      ${
        data.area
          ? `<tr>
              <td class="lbl">ÁREA:</td>
              <td class="val upper bold">ÁREA ${escapeHtml(data.area)}</td>
            </tr>`
          : ''
      }
      <tr>
        <td class="lbl">MODALIDAD:</td>
        <td class="val upper">${escapeHtml(data.modalidad)}</td>
      </tr>
      <tr>
        <td class="lbl">PROCESO:</td>
        <td class="val bold">${escapeHtml(data.procesoDisplay || data.semestre || data.anio)} ${data.filial ? `• ${escapeHtml(data.filial)}` : ''}</td>
      </tr>
      ${
        data.omerito || data.nota
          ? `<tr>
              <td class="lbl">MÉRITO / NOTA:</td>
              <td class="val">Puesto ${escapeHtml(data.omerito || '-')} • Nota ${escapeHtml(data.nota || '-')}</td>
            </tr>`
          : ''
      }
      ${
        data.reciboPago
          ? `<tr>
              <td class="lbl">RECIBO PAGO:</td>
              <td class="val">${escapeHtml(data.reciboPago)}</td>
            </tr>`
          : ''
      }
      <tr>
        <td class="lbl">INGRESO N°:</td>
        <td class="val bold">${data.numeroIngreso}° INGRESO REGISTRADO</td>
      </tr>
    </table>

    ${prevWarningHtml}

    <div class="divider"></div>
    <div class="section-title">DOCUMENTOS VERIFICADOS (${deliveredDocs.length}/${(data.documentos || []).length})</div>
    ${deliveredDocs.map((d) => `<div class="doc-item">[✓] ${escapeHtml(d.nombre)}</div>`).join('')}
    ${
      missingDocs.length > 0
        ? `<div class="doc-item" style="margin-top:3px;font-weight:800;">Pendientes: ${missingDocs
            .map((d) => escapeHtml(d.nombre))
            .join(', ')}</div>`
        : ''
    }

    <div class="divider"></div>
    <div class="conformity">
      ${escapeHtml(
        data.textoConformidad ||
          'El ingresante declara conformidad con sus datos personales verificados y documentos entregados en la Dirección de Admisión UNSAAC.'
      )}
    </div>

    <div class="footer">
      Atendido por: ${escapeHtml(data.operadorNombre)}<br/>
      ${data.codigoControl ? `Control: ${escapeHtml(data.codigoControl)}<br/>` : ''}
      CONSERVE ESTA CONSTANCIA DE INGRESO
    </div>
  `;
}

/**
 * Ticket 2: Carátula / Talón para engrapar a los documentos entregados por el ingresante.
 * Resalta: Proceso, Área, Modalidad y Carrera; luego Nombre y DNI en letra normal + Código de Barras del DNI.
 */
function buildDocumentSlipBodyHtml(data: RegularizacionTicketData): string {
  const nowStr =
    data.fechaHora ||
    new Date().toLocaleString('es-PE', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

  const deliveredCount = (data.documentos || []).filter((d) => d.entregado).length;
  const totalDocs = (data.documentos || []).length;
  const barcodeSvg = generateDniBarcodeSvg(data.dni);
  const procesoText = (data.procesoDisplay || data.semestre || data.anio || '—').toUpperCase();
  const areaText = data.area ? String(data.area).trim().toUpperCase() : '—';

  return `
    <div class="center">
      <div class="header-uni">UNSAAC • DIRECCIÓN DE ADMISIÓN</div>
      <div class="title-banner">EXPEDIENTE FÍSICO — ENGRAPAR A DOCUMENTOS</div>
    </div>

    <!-- RESALTADO 1: PROCESO + ÁREA -->
    <div class="slip-top-grid">
      <div class="slip-proc">
        <div class="slip-proc-lbl">PROCESO / SEMESTRE</div>
        <div class="slip-proc-val upper">${escapeHtml(procesoText)}</div>
      </div>
      <div class="slip-area">
        <div class="slip-area-lbl">ÁREA</div>
        <div class="slip-area-val">${escapeHtml(areaText)}</div>
      </div>
    </div>

    <!-- RESALTADO 2: MODALIDAD -->
    <div class="slip-highlight-box">
      <div class="slip-highlight-lbl">MODALIDAD DE INGRESO</div>
      <div class="slip-mod-val upper">${escapeHtml(data.modalidad || '—')}</div>
    </div>

    <!-- RESALTADO 3: CARRERA / ESCUELA PROFESIONAL -->
    <div class="slip-highlight-box">
      <div class="slip-highlight-lbl">ESCUELA PROFESIONAL / CARRERA</div>
      <div class="slip-career-val upper">${escapeHtml(data.carrera || '—')}</div>
      ${data.filial ? `<div style="font-size:9px;font-weight:800;margin-top:2px;">SEDE / FILIAL: ${escapeHtml(data.filial)}</div>` : ''}
    </div>

    <!-- DATOS EN LETRA NORMAL: NOMBRE Y DNI -->
    <div class="slip-normal-block">
      <div class="slip-normal-row"><strong>Nombre:</strong> ${escapeHtml(data.nombresApellidos)}</div>
      <div class="slip-normal-row"><strong>${escapeHtml(data.tipoDocumento || 'DNI')}:</strong> ${escapeHtml(data.dni)}</div>
      <div class="slip-normal-row" style="font-size:9px;">
        Mesa: ${escapeHtml(data.stationId)} • Docs: ${deliveredCount}/${totalDocs} • ${escapeHtml(nowStr)}
      </div>
      ${
        data.anulaIngresosPrevios
          ? `<div style="font-size:9px;font-weight:900;border:1px solid #000;padding:2px 4px;margin-top:3px;text-align:center;">${data.numeroIngreso}° INGRESO — ANULA INGRESOS ANTERIORES</div>`
          : ''
      }
    </div>

    <!-- CÓDIGO DE BARRAS DEL DNI PARA LECTOR ÓPTICO -->
    <div class="slip-barcode-wrap">
      ${barcodeSvg}
    </div>
  `;
}

export function generateRegularizacionTicketHtml(data: RegularizacionTicketData): string {
  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Constancia de Regularización - ${escapeHtml(data.dni)}</title>
    <style>${SHARED_80MM_STYLES}</style>
  </head>
  <body>
    ${buildConstanciaBodyHtml(data)}
    <br/>
  </body>
</html>`;
}

export function generateDocumentSlipTicketHtml(data: RegularizacionTicketData): string {
  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Carátula Documentos - ${escapeHtml(data.dni)}</title>
    <style>${SHARED_80MM_STYLES}</style>
  </head>
  <body>
    ${buildDocumentSlipBodyHtml(data)}
    <br/>
  </body>
</html>`;
}

export function generateCombinedDualTicketsHtml(data: RegularizacionTicketData): string {
  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Constancia + Carátula Documentos - ${escapeHtml(data.dni)}</title>
    <style>${SHARED_80MM_STYLES}</style>
  </head>
  <body>
    ${buildConstanciaBodyHtml(data)}
    <div class="cut-line">✂ - - - CORTAR AQUÍ / ENGRAPAR A DOCUMENTOS - - - ✂</div>
    ${buildDocumentSlipBodyHtml(data)}
    <br/>
  </body>
</html>`;
}

async function printHtmlViaWebIframe(htmlContent: string): Promise<{ success: boolean; error?: string }> {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.left = '-9999px';
  iframe.style.top = '-9999px';
  iframe.style.width = '350px';
  iframe.style.height = '700px';
  iframe.style.border = '0';
  iframe.style.zIndex = '-9999';
  iframe.setAttribute('title', 'regularizacion-ticket-print');
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow?.document;
  if (!doc) {
    document.body.removeChild(iframe);
    return { success: false, error: 'No se pudo inicializar el visor de impresión.' };
  }

  doc.open();
  doc.write(htmlContent);
  doc.close();

  setTimeout(() => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } catch (e) {
      console.error('Error al invocar iframe.print():', e);
    }
    setTimeout(() => {
      if (iframe.parentNode) {
        document.body.removeChild(iframe);
      }
    }, 4500);
  }, 450);

  return { success: true };
}

/**
 * Imprime en ticketera térmica 80mm:
 * - mode === 'both' (por defecto): imprime 2 tickets separados (en Electron dispara 2 trabajos consecutivos
 *   para que la ticketera corte automáticamente entre la Constancia de Ingreso y el Ticket para Engrapar;
 *   en Web los envía en una sola ventana con salto de página/línea de corte).
 * - mode === 'constancia': solo Ticket 1 (Constancia de Ingreso).
 * - mode === 'caratula': solo Ticket 2 (Carátula para engrapar a documentos con código de barras).
 */
export async function printRegularizacionTicket80mm(
  data: RegularizacionTicketData,
  printerName?: string,
  mode: RegularizacionPrintMode = 'both'
): Promise<{ success: boolean; mode: 'electron' | 'web'; error?: string }> {
  try {
    const chosenPrinter = printerName || getSavedPrinterName() || undefined;
    const electronAPI = typeof window !== 'undefined' ? (window as any).electronAPI : undefined;

    if (electronAPI?.printTicket80mm) {
      if (mode === 'both') {
        const htmlConstancia = generateRegularizacionTicketHtml(data);
        const res1 = await electronAPI.printTicket80mm({
          htmlContent: htmlConstancia,
          printerName: chosenPrinter,
        });
        if (!res1?.success) {
          console.warn('[Regularización Print] Falló Ticket 1 en Electron:', res1?.error);
        } else {
          // Pequeña pausa para que la guillotina de la ticketera complete el corte antes del Ticket 2
          await new Promise((r) => setTimeout(r, 450));
          const htmlCaratula = generateDocumentSlipTicketHtml(data);
          const res2 = await electronAPI.printTicket80mm({
            htmlContent: htmlCaratula,
            printerName: chosenPrinter,
          });
          if (res2?.success) {
            return { success: true, mode: 'electron' };
          }
          console.warn('[Regularización Print] Falló Ticket 2 en Electron:', res2?.error);
        }
      } else {
        const htmlSingle =
          mode === 'caratula'
            ? generateDocumentSlipTicketHtml(data)
            : generateRegularizacionTicketHtml(data);
        const res = await electronAPI.printTicket80mm({
          htmlContent: htmlSingle,
          printerName: chosenPrinter,
        });
        if (res?.success) {
          return { success: true, mode: 'electron' };
        }
        console.warn('[Regularización Print] Falló Electron, usando modo web:', res?.error);
      }
    }

    const webHtml =
      mode === 'both'
        ? generateCombinedDualTicketsHtml(data)
        : mode === 'caratula'
          ? generateDocumentSlipTicketHtml(data)
          : generateRegularizacionTicketHtml(data);
    const webRes = await printHtmlViaWebIframe(webHtml);
    return { success: webRes.success, mode: 'web', error: webRes.error };
  } catch (err: any) {
    return { success: false, mode: 'web', error: err?.message || 'Error al imprimir ticket.' };
  }
}
