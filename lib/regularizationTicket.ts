import JsBarcode from 'jsbarcode';
import { getSavedPrinterName } from './ticketPrinter';
import { getUnsaacCrestDataUrl, UNSAAC_ESCUDO_FALLBACK_URL } from './regularizationSync';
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
  codigoMatricula?: string | null;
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

export type RegularizacionPrintMode = 'both' | 'all' | 'constancia' | 'anulacion' | 'caratula';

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
      width: 1.7,
      height: 46,
      displayValue: true,
      fontSize: 12,
      fontOptions: 'bold',
      font: 'monospace',
      textMargin: 3,
      margin: 4,
      background: '#ffffff',
      lineColor: '#000000',
    });
    svg.setAttribute(
      'style',
      'width: 100%; max-width: 60mm; height: auto; display: block; margin: 0 auto; shape-rendering: crispEdges;'
    );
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
    width: 66mm !important;
    max-width: 66mm !important;
    height: auto !important;
    min-height: 0 !important;
    margin: 0 !important;
    padding: 0mm 1.5mm 1mm 1.5mm !important;
    font-family: 'Arial', 'Helvetica', sans-serif;
    color: #000000 !important;
    background: #ffffff !important;
    font-size: 9.6px;
    line-height: 1.3;
    overflow-wrap: break-word;
    word-wrap: break-word;
  }
  @media print {
    html, body {
      width: 66mm !important;
      max-width: 66mm !important;
      height: auto !important;
      min-height: 0 !important;
      margin: 0 !important;
      padding: 0mm 1.5mm 1mm 1.5mm !important;
      color: #000000 !important;
      background: #ffffff !important;
    }
  }
  .center { text-align: center; }
  .bold { font-weight: 800; }
  .upper { text-transform: uppercase; }
  .crest-wrap {
    text-align: center;
    margin-top: 0;
    margin-bottom: 2px;
  }
  .crest-img {
    width: 42px;
    height: 48px;
    object-fit: contain;
    display: inline-block;
  }
  .header-uni {
    font-size: 9.8px;
    font-weight: 900;
    line-height: 1.2;
    letter-spacing: 0.1px;
  }
  .header-dir {
    font-size: 9.2px;
    font-weight: 800;
    margin-top: 2px;
    letter-spacing: 0.2px;
  }
  .title-banner {
    background: #000000;
    color: #ffffff;
    font-size: 10.5px;
    font-weight: 900;
    padding: 4px 4px;
    margin: 5px 0 5px 0;
    letter-spacing: 0.3px;
    text-align: center;
  }
  .art74-body {
    font-size: 9.2px;
    line-height: 1.35;
    text-align: justify;
    margin-bottom: 6px;
  }
  .detail-box {
    border-top: 1.5px solid #000;
    border-bottom: 1.5px solid #000;
    padding: 4px 0;
    margin-bottom: 5px;
  }
  .info-table {
    width: 100%;
    table-layout: fixed;
    border-collapse: collapse;
  }
  .info-table td {
    padding: 2px 0;
    vertical-align: top;
    font-size: 9px;
    line-height: 1.28;
    word-break: break-word;
    overflow-wrap: break-word;
  }
  .info-table td.lbl {
    width: 39%;
    font-weight: 800;
    padding-right: 4px;
  }
  .info-table td.val {
    width: 61%;
    font-weight: 700;
  }
  .matricula-row td {
    border-top: 1px dashed #000;
    padding-top: 4px !important;
    padding-bottom: 2px !important;
  }
  .matricula-code {
    font-size: 11.8px !important;
    font-weight: 900 !important;
    letter-spacing: 0.6px;
  }
  .footer-note {
    text-align: center;
    font-size: 8.5px;
    line-height: 1.35;
    margin-top: 4px;
  }
  .dni-card {
    border: 1.5px solid #000;
    padding: 5px 6px;
    margin-bottom: 6px;
  }
  .prev-list {
    border-top: 1px dashed #000;
    border-bottom: 1px dashed #000;
    padding: 5px 0;
    margin-bottom: 6px;
    font-size: 9.3px;
    line-height: 1.35;
  }
  .prev-item {
    margin-top: 3px;
    padding-left: 3px;
  }
  .slip-box {
    border: 2px solid #000;
    padding: 6px 5px;
    text-align: center;
    margin-bottom: 6px;
  }
  .slip-proceso {
    display: inline-block;
    background: #000;
    color: #fff;
    font-size: 11.5px;
    font-weight: 900;
    padding: 2px 8px;
    margin-bottom: 4px;
    letter-spacing: 0.4px;
  }
  .slip-modalidad {
    font-size: 10.8px;
    font-weight: 900;
    text-transform: uppercase;
    line-height: 1.25;
  }
  .slip-carrera {
    font-size: 11.5px;
    font-weight: 900;
    text-transform: uppercase;
    line-height: 1.2;
    margin-top: 4px;
    padding-top: 4px;
    border-top: 1px dashed #000;
  }
  .slip-area {
    font-size: 10px;
    font-weight: 900;
    margin-top: 3px;
    text-transform: uppercase;
  }
  .barcode-wrap {
    border-top: 1px dashed #000;
    border-bottom: 1px dashed #000;
    padding: 6px 2px;
    margin: 6px 0;
    text-align: center;
  }
  .cut-line {
    border-top: 1.5px dashed #000;
    margin: 10px 0 8px 0;
    padding-top: 3px;
    text-align: center;
    font-size: 8.5px;
    font-weight: 800;
    letter-spacing: 0.5px;
    page-break-before: always;
  }
  .feed-bottom {
    height: 1mm;
  }
`;

function formatProcesoLabel(data: RegularizacionTicketData): string {
  return (data.procesoDisplay || data.semestre || data.anio || '-').trim().toUpperCase();
}

function formatNow(data: RegularizacionTicketData): string {
  return (
    data.fechaHora ||
    new Date().toLocaleString('es-PE', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  );
}

/**
 * TICKET 1: CONSTANCIA DE INGRESO (ART. 74°) — Para el Ingresante
 */
function buildConstanciaBodyHtml(data: RegularizacionTicketData, crestSrc: string | null): string {
  const ahora = formatNow(data);
  const proceso = formatProcesoLabel(data);
  const tipoDoc = (data.tipoDocumento || 'DNI').toUpperCase();
  const carreraConArea = data.area
    ? `${data.carrera} (ÁREA ${data.area})`
    : data.carrera;
  const notaMerito = [
    data.nota ? `NOTA: ${data.nota}` : null,
    data.omerito ? `MÉRITO N° ${data.omerito}` : null,
  ]
    .filter(Boolean)
    .join('  |  ') || '—';
  const codMatricula = (data.codigoMatricula || '').trim() || 'POR ASIGNAR';

  const crestHtml = crestSrc
    ? `<div class="crest-wrap"><img src="${crestSrc}" alt="Escudo UNSAAC" class="crest-img" /></div>`
    : '';

  return `
    ${crestHtml}
    <div class="center header-uni">UNIVERSIDAD NACIONAL DE SAN ANTONIO ABAD DEL CUSCO</div>
    <div class="center header-dir">DIRECCIÓN DE ADMISIÓN</div>

    <div class="title-banner">CONSTANCIA DE INGRESO</div>

    <p class="art74-body">
      Que mediante el <strong>Art. 74° del Reglamento de Admisión vigente</strong>, se otorga la presente Constancia de Ingreso al(a) Sr.(ta) <strong class="upper">${escapeHtml(data.nombresApellidos)}</strong>, identificado(a) con <strong>${escapeHtml(tipoDoc)} N° ${escapeHtml(data.dni)}</strong>, por haber concluido satisfactoriamente con el proceso establecido en el mencionado artículo, con el siguiente detalle:
    </p>

    <div class="detail-box">
      <table class="info-table">
        <tr>
          <td class="lbl">ESCUELA PROF.:</td>
          <td class="val upper" style="font-weight:900;">${escapeHtml(carreraConArea)}</td>
        </tr>
        <tr>
          <td class="lbl">MODALIDAD:</td>
          <td class="val upper">${escapeHtml(data.modalidad)}</td>
        </tr>
        <tr>
          <td class="lbl">PROCESO:</td>
          <td class="val upper" style="font-weight:900;">${escapeHtml(proceso)}</td>
        </tr>
        <tr>
          <td class="lbl">SEDE / FILIAL:</td>
          <td class="val upper">${escapeHtml(data.filial || 'CUSCO')}</td>
        </tr>
        <tr>
          <td class="lbl">NOTA / MÉRITO:</td>
          <td class="val upper">${escapeHtml(notaMerito)}</td>
        </tr>
        <tr class="matricula-row">
          <td class="lbl">CÓD. MATRÍCULA:</td>
          <td class="val upper matricula-code">${escapeHtml(codMatricula)}</td>
        </tr>
      </table>
    </div>

    <div class="footer-note">
      <div><strong>Emitido:</strong> ${escapeHtml(ahora)} &nbsp;|&nbsp; <strong>Ventanilla:</strong> ${escapeHtml(data.stationId || 'MESA-01')}</div>
      ${data.codigoControl ? `<div><strong>Cód. Control:</strong> ${escapeHtml(data.codigoControl)}</div>` : ''}
      <div style="margin-top:2px; font-weight:800;">Conserve esta constancia para su matrícula.</div>
    </div>
    <div class="feed-bottom"></div>
  `;
}

/**
 * TICKET 2 (CONDICIONAL): AVISO DE ANULACIÓN DE INGRESOS PREVIOS
 * Solo se imprime cuando anulaIngresosPrevios === true y existen ingresos previos.
 */
function buildAnulacionBodyHtml(data: RegularizacionTicketData): string {
  const ahora = formatNow(data);
  const proceso = formatProcesoLabel(data);
  const tipoDoc = (data.tipoDocumento || 'DNI').toUpperCase();
  const prevListHtml =
    Array.isArray(data.ingresosPrevios) && data.ingresosPrevios.length > 0
      ? data.ingresosPrevios
          .map(
            (p) => `
      <div class="prev-item">
        • <strong>${escapeHtml(p.semestre || p.anio || '')}</strong> — ${escapeHtml(p.modalidad || '')}<br/>
        &nbsp;&nbsp;<span class="upper">${escapeHtml(p.carrera || '')}</span>${p.filial ? ` (${escapeHtml(p.filial)})` : ''}
      </div>`
          )
          .join('')
      : `<div class="prev-item">• Ingreso(s) anterior(es) registrado(s) en la UNSAAC (anulado por nuevo ingreso).</div>`;

  return `
    <div class="center header-uni">UNSAAC — DIRECCIÓN DE ADMISIÓN</div>
    <div class="title-banner" style="font-size:10px;">
      AVISO DE ANULACIÓN DE INGRESOS PREVIOS (${data.numeroIngreso}° INGRESO)
    </div>

    <div class="dni-card">
      <div class="upper" style="font-size:10.8px; font-weight:900;">${escapeHtml(data.nombresApellidos)}</div>
      <div style="font-size:10px; font-weight:800; margin-top:2px;">${escapeHtml(tipoDoc)}: ${escapeHtml(data.dni)}</div>
    </div>

    <p class="art74-body">
      Se deja constancia de que al concluir la regularización de su nuevo ingreso a <strong class="upper">${escapeHtml(data.carrera)} (${escapeHtml(proceso)})</strong>, quedan <strong>ANULADOS</strong> sus ingresos anteriores registrados en la institución:
    </p>

    <div class="prev-list">
      <div style="font-weight:900; margin-bottom:2px;">INGRESO(S) ANTERIOR(ES) ANULADO(S):</div>
      ${prevListHtml}
    </div>

    <div class="footer-note">
      <div><strong>Fecha:</strong> ${escapeHtml(ahora)} &nbsp;|&nbsp; <strong>Mesa:</strong> ${escapeHtml(data.stationId || 'MESA-01')}</div>
      <div><strong>Atendido por:</strong> <span class="upper">${escapeHtml(data.operadorNombre)}</span></div>
    </div>
    <div class="feed-bottom"></div>
  `;
}

/**
 * TICKET 3: RESUMEN / CARÁTULA PARA ENGRAPAR A DOCUMENTOS + CÓDIGO DE BARRAS DEL DNI
 */
function buildCaratulaBodyHtml(data: RegularizacionTicketData): string {
  const ahora = formatNow(data);
  const proceso = formatProcesoLabel(data);
  const tipoDoc = (data.tipoDocumento || 'DNI').toUpperCase();
  const barcodeSvg = generateDniBarcodeSvg(data.dni);
  const areaFilial = [
    data.area ? `ÁREA: ${data.area}` : null,
    data.filial ? `SEDE: ${data.filial}` : null,
  ]
    .filter(Boolean)
    .join('  •  ');

  return `
    <div class="center header-uni" style="font-size:9.5px;">UNSAAC • DIRECCIÓN DE ADMISIÓN</div>
    <div class="title-banner" style="font-size:10.5px;">RESUMEN PARA DOCUMENTOS</div>

    <div class="slip-box">
      <div class="slip-proceso">PROCESO ${escapeHtml(proceso)}</div>
      <div class="slip-modalidad">${escapeHtml(data.modalidad)}</div>
      <div class="slip-carrera">${escapeHtml(data.carrera)}</div>
      ${areaFilial ? `<div class="slip-area">${escapeHtml(areaFilial)}</div>` : ''}
    </div>

    <div style="font-size:9.8px; line-height:1.38; margin-bottom:4px;">
      <div><strong>INGRESANTE:</strong> <span class="upper">${escapeHtml(data.nombresApellidos)}</span></div>
      <div><strong>${escapeHtml(tipoDoc)}:</strong> <span style="font-weight:900; font-size:11px;">${escapeHtml(data.dni)}</span></div>
      ${
        data.anulaIngresosPrevios
          ? `<div style="margin-top:2px; font-weight:900;">OBS.: ${data.numeroIngreso}° INGRESO (ANULA ANTERIOR)</div>`
          : ''
      }
    </div>

    <div class="barcode-wrap">
      ${barcodeSvg}
    </div>

    <div style="font-size:8.8px; line-height:1.4;">
      <div><strong>ATENDIDO POR:</strong> <span class="upper">${escapeHtml(data.operadorNombre)}</span></div>
      <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:4px; margin-top:2px;">
        <span><strong>MESA:</strong> ${escapeHtml(data.stationId || 'MESA-01')}</span>
        <span>${escapeHtml(ahora)}</span>
      </div>
    </div>
    <div class="feed-bottom"></div>
  `;
}

function wrapSingleTicketHtml(title: string, bodyHtml: string): string {
  return `<!DOCTYPE html>
<html lang="es">
  <head>
    <meta charset="UTF-8" />
    <title>${escapeHtml(title)}</title>
    <style>${SHARED_80MM_STYLES}</style>
  </head>
  <body>
    ${bodyHtml}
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
 * Imprime en ticketera térmica 80mm con corte automático entre cada ticket:
 * - mode === 'all' | 'both' (por defecto):
 *     1) Ticket 1: Constancia de Ingreso (Art. 74°) con Escudo UNSAAC → ✂ corte automático
 *     2) Ticket 2: Aviso de Anulación de Ingresos Previos (SOLO si anulaIngresosPrevios) → ✂ corte automático
 *     3) Ticket 3: Resumen/Carátula para Documentos con Código de Barras y Operador → ✂ corte automático
 * - En Electron cada ticket se envía como trabajo independiente para activar la guillotina automáticamente.
 */
export async function printRegularizacionTicket80mm(
  data: RegularizacionTicketData,
  printerName?: string,
  mode: RegularizacionPrintMode = 'all'
): Promise<{ success: boolean; mode: 'electron' | 'web'; ticketsPrinted?: number; error?: string }> {
  try {
    const chosenPrinter = printerName || getSavedPrinterName() || undefined;
    const electronAPI = typeof window !== 'undefined' ? (window as any).electronAPI : undefined;

    // Cargar escudo oficial UNSAAC una sola vez en caché local (0 egress Supabase)
    const crestDataUrl = (await getUnsaacCrestDataUrl(true)) || UNSAAC_ESCUDO_FALLBACK_URL;

    const hasPrevCancellation =
      Boolean(data.anulaIngresosPrevios) ||
      (Array.isArray(data.ingresosPrevios) && data.ingresosPrevios.length > 0) ||
      Number(data.numeroIngreso || 1) > 1;

    // Armar la secuencia exacta de tickets según el modo
    const jobs: Array<{ title: string; bodyHtml: string }> = [];
    if (mode === 'all' || mode === 'both') {
      jobs.push({
        title: `Constancia de Ingreso - ${data.dni}`,
        bodyHtml: buildConstanciaBodyHtml(data, crestDataUrl),
      });
      if (hasPrevCancellation) {
        jobs.push({
          title: `Aviso Anulacion Ingresos Previos - ${data.dni}`,
          bodyHtml: buildAnulacionBodyHtml(data),
        });
      }
      jobs.push({
        title: `Resumen para Documentos - ${data.dni}`,
        bodyHtml: buildCaratulaBodyHtml(data),
      });
    } else if (mode === 'constancia') {
      jobs.push({
        title: `Constancia de Ingreso - ${data.dni}`,
        bodyHtml: buildConstanciaBodyHtml(data, crestDataUrl),
      });
    } else if (mode === 'anulacion') {
      if (hasPrevCancellation) {
        jobs.push({
          title: `Aviso Anulacion Ingresos Previos - ${data.dni}`,
          bodyHtml: buildAnulacionBodyHtml(data),
        });
      }
    } else if (mode === 'caratula') {
      jobs.push({
        title: `Resumen para Documentos - ${data.dni}`,
        bodyHtml: buildCaratulaBodyHtml(data),
      });
    }

    if (jobs.length === 0) {
      return { success: false, mode: 'web', error: 'No hay tickets aplicables para imprimir.' };
    }

    // 1. Modo Electron: trabajos 100% secuenciales (main.js cierra cada ventana antes de resolver
    //    y aquí pausamos 1000ms extra) para que la guillotina corte cada ticket sin perder el Ticket 2
    if (electronAPI?.printTicket80mm) {
      let printedCount = 0;
      for (let i = 0; i < jobs.length; i++) {
        const html = wrapSingleTicketHtml(jobs[i].title, jobs[i].bodyHtml);
        let res = await electronAPI.printTicket80mm({
          htmlContent: html,
          printerName: chosenPrinter,
        });
        // Reintento automático único si el spooler térmico estaba ocupado cortando el ticket anterior
        if (!res?.success && i > 0) {
          await new Promise((r) => setTimeout(r, 1200));
          res = await electronAPI.printTicket80mm({
            htmlContent: html,
            printerName: chosenPrinter,
          });
        }
        if (!res?.success) {
          console.warn(`[Regularización Print] Falló Ticket ${i + 1}/${jobs.length} en Electron:`, res?.error);
          if (i === 0) break; // Caer a impresión Web solo si el primer trabajo falla
        } else {
          printedCount++;
          if (i < jobs.length - 1) {
            // Pausa adicional de 1.0s (sumada al cierre de ventana de 850ms en main.js = ~1.85s por corte)
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
      }
      if (printedCount > 0) {
        return { success: true, mode: 'electron', ticketsPrinted: printedCount };
      }
    }

    // 2. Fallback Web (Chrome/Edge): separa cada ticket con salto de página y línea de corte
    const combinedBody = jobs
      .map((j, idx) =>
        idx === 0
          ? j.bodyHtml
          : `<div class="cut-line">✂ - - - CORTE DE TICKET ${idx + 1} - - - ✂</div>${j.bodyHtml}`
      )
      .join('');
    const webHtml = wrapSingleTicketHtml(`Tickets Regularización - ${data.dni}`, combinedBody);
    const webRes = await printHtmlViaWebIframe(webHtml);
    return { success: webRes.success, mode: 'web', ticketsPrinted: jobs.length, error: webRes.error };
  } catch (err: any) {
    return { success: false, mode: 'web', error: err?.message || 'Error al imprimir ticket.' };
  }
}
