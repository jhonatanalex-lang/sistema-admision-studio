import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { RegularizacionIngresante } from '../types';
import { getUnsaacCrestDataUrl } from './regularizationSync';

export interface PlanillaExportMeta {
  titulo?: string;
  subtitulo?: string;
  fechaFiltro?: string;
  stationFiltro?: string;
  operadorNombre?: string;
}

export interface OfficialPlanillaRow {
  dni: string;
  nombres: string;
  omerito: string;
  nota: string;
  regularizado: boolean;
  firmaUrl?: string | null;
  huellaUrl?: string | null;
  esReserva?: boolean;
  semestreIngresoOriginal?: string | null;
  anulaPrevios?: boolean;
  numeroIngreso?: number;
}

export interface OfficialPlanillaSection {
  proceso: string;
  modalidad: string;
  escuela: string;
  area?: string | null;
  filial?: string | null;
  fechaIngreso?: string | null;
  rows: OfficialPlanillaRow[];
}

async function loadImageAsDataUrl(url?: string | null): Promise<string | null> {
  if (!url) return null;
  if (url.startsWith('data:image/')) return url;

  try {
    const resp = await fetch(url, { mode: 'cors' });
    if (resp.ok) {
      const blob = await resp.blob();
      return await new Promise<string | null>((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    }
  } catch {
    // Fallback to Image element
  }

  return await new Promise<string | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(null);
        ctx.drawImage(img, 0, 0);
        resolve(canvas.toDataURL('image/png'));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    const sep = url.includes('?') ? '&' : '?';
    img.src = `${url}${sep}t=${Date.now()}`;
  });
}

/**
 * Descarga imágenes en lotes controlados (máx. 12 en paralelo) para evitar saturar
 * conexiones en Electron/Chrome (`ERR_INSUFFICIENT_RESOURCES`) al generar planillas masivas (1,000+ filas).
 */
async function loadImagesInBatches(
  urls: string[],
  concurrency = 12,
  onProgress?: (loaded: number, total: number) => void
): Promise<Map<string, string | null>> {
  const cache = new Map<string, string | null>();
  const total = urls.length;
  if (total === 0) return cache;

  let loaded = 0;
  for (let i = 0; i < total; i += concurrency) {
    const chunk = urls.slice(i, i + concurrency);
    const results = await Promise.all(chunk.map((u) => loadImageAsDataUrl(u)));
    chunk.forEach((u, idx) => cache.set(u, results[idx]));
    loaded = Math.min(total, i + chunk.length);
    if (onProgress) onProgress(loaded, total);
  }
  return cache;
}

/**
 * PLANILLA OFICIAL FINAL DE REGULARIZACIÓN (ART. 74 DEL REGLAMENTO DE ADMISIÓN)
 * - Formato A4 Vertical oficial (1 sección/página nueva por cada Modalidad + Escuela Profesional).
 * - Incluye TODOS los ingresantes de esa modalidad/escuela ordenados por Orden de Mérito.
 * - Muestra firma impresa y huella impresa en la fila exacta del ingresante regularizado.
 * - Los ingresantes que no regularizaron figuran marcados explícitamente como "NO REGULARIZÓ".
 * - Pie de página con Fecha de Ingreso (única del examen) y Fecha de Emisión de Planilla.
 */
export async function exportOfficialRegularizacionPlanillaPdf(
  sections: OfficialPlanillaSection[],
  meta: {
    operadorNombre?: string;
    filenameSuffix?: string;
    onProgress?: (loaded: number, total: number) => void;
  } = {}
): Promise<void> {
  if (!sections || sections.length === 0) return;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth(); // 210mm
  const pageHeight = doc.internal.pageSize.getHeight(); // 297mm

  // Precargar escudo y todas las imágenes únicas de firmas y huellas en lotes controlados de 12
  const uniqueUrls = new Set<string>();
  sections.forEach((sec) => {
    sec.rows.forEach((r) => {
      if (r.firmaUrl) uniqueUrls.add(r.firmaUrl);
      if (r.huellaUrl) uniqueUrls.add(r.huellaUrl);
    });
  });

  const urlList = Array.from(uniqueUrls);
  const [escudoData, imgCache] = await Promise.all([
    getUnsaacCrestDataUrl(false),
    loadImagesInBatches(urlList, 12, meta.onProgress),
  ]);

  const fechaEmisionStr = new Date().toLocaleString('es-PE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  // Guardar la fecha de ingreso que corresponde a cada número de página para el pie de página
  const pageFooterInfo = new Map<number, { fechaIngreso: string; escuela: string; modalidad: string }>();

  const drawOfficialHeader = (sec: OfficialPlanillaSection) => {
    // Franja institucional rojo UNSAAC
    doc.setFillColor(123, 21, 35);
    doc.rect(0, 0, pageWidth, 5.5, 'F');

    if (escudoData) {
      try {
        doc.addImage(escudoData, 'PNG', 11, 8, 16, 18.5);
      } catch {}
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(123, 21, 35);
    doc.text('UNIVERSIDAD NACIONAL DE SAN ANTONIO ABAD DEL CUSCO', pageWidth / 2 + 4, 13.5, {
      align: 'center',
    });

    doc.setFontSize(10);
    doc.setTextColor(51, 65, 85);
    doc.text('DIRECCIÓN DE ADMISIÓN', pageWidth / 2 + 4, 18.5, { align: 'center' });

    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text(
      'PLANILLA DE REGULARIZACIÓN DE INFORMACIÓN Y DOCUMENTOS (ART. 74)',
      pageWidth / 2 + 4,
      23.8,
      { align: 'center' }
    );

    // Línea divisoria dorada/institucional
    doc.setDrawColor(123, 21, 35);
    doc.setLineWidth(0.5);
    doc.line(10, 28, pageWidth - 10, 28);

    // Subtítulos oficiales: Modalidad, Escuela Profesional y Área
    const totalIng = sec.rows.length;
    const totalReg = sec.rows.filter((r) => r.regularizado).length;
    const totalNoReg = totalIng - totalReg;

    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.roundedRect(10, 30, pageWidth - 20, 17, 1.5, 1.5, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(123, 21, 35);
    doc.text(
      `MODALIDAD: ${(sec.modalidad || '—').toUpperCase()}   (${(sec.proceso || '').toUpperCase()})`,
      13,
      35
    );

    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    const areaTxt = sec.area ? `   •   ÁREA: ${String(sec.area).toUpperCase()}` : '';
    const filialTxt = sec.filial && sec.filial.toUpperCase() !== 'CUSCO' ? ` (${sec.filial.toUpperCase()})` : '';
    doc.text(`ESCUELA PROFESIONAL: ${(sec.escuela || '—').toUpperCase()}${filialTxt}${areaTxt}`, 13, 40.2);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `Total Ingresantes: ${totalIng}   |   Regularizaron: ${totalReg}   |   No Regularizaron: ${totalNoReg}`,
      13,
      44.8
    );
  };

  sections.forEach((sec, secIndex) => {
    if (secIndex > 0) {
      doc.addPage('a4', 'portrait');
    }

    const startPage = doc.getNumberOfPages();
    drawOfficialHeader(sec);
    pageFooterInfo.set(startPage, {
      fechaIngreso: sec.fechaIngreso || '—',
      escuela: sec.escuela,
      modalidad: sec.modalidad,
    });

    const tableBody = sec.rows.map((r, idx) => {
      const notes: string[] = [];
      if (r.esReserva && r.semestreIngresoOriginal) {
        notes.push(`Reserva (${r.semestreIngresoOriginal})`);
      }
      if (r.anulaPrevios && (r.numeroIngreso || 1) > 1) {
        notes.push(`${r.numeroIngreso}° Ing. (Anula ant.)`);
      }
      const nameText = notes.length > 0
        ? `${(r.nombres || '-').toUpperCase()}\n[${notes.join(' • ')}]`
        : (r.nombres || '-').toUpperCase();

      return [
        String(idx + 1),
        r.dni || '-',
        nameText,
        r.omerito || '-',
        r.nota || '-',
        r.regularizado ? '' : 'NO REGULARIZÓ',
        r.regularizado ? '' : 'NO REGULARIZÓ',
      ];
    });

    autoTable(doc, {
      startY: 50,
      margin: { top: 50, left: 10, right: 10, bottom: 24 },
      head: [['N°', 'DNI', 'APELLIDOS Y NOMBRES', 'ORD.', 'NOTA', 'FIRMA', 'HUELLA']],
      body: tableBody,
      theme: 'grid',
      headStyles: {
        fillColor: [123, 21, 35],
        textColor: 255,
        fontSize: 7.5,
        fontStyle: 'bold',
        halign: 'center',
        valign: 'middle',
      },
      styles: {
        fontSize: 7.5,
        valign: 'middle',
        minCellHeight: 22,
        cellPadding: 1.8,
        textColor: [15, 23, 42],
        lineColor: [180, 190, 205],
        lineWidth: 0.2,
      },
      columnStyles: {
        0: { halign: 'center', cellWidth: 9, fontStyle: 'bold' },
        1: { halign: 'center', cellWidth: 19, fontStyle: 'bold' },
        2: { cellWidth: 60, fontStyle: 'bold' },
        3: { halign: 'center', cellWidth: 12, fontStyle: 'bold' },
        4: { halign: 'center', cellWidth: 14, fontStyle: 'bold' },
        5: { halign: 'center', cellWidth: 48 },
        6: { halign: 'center', cellWidth: 28 },
      },
      didParseCell: (data) => {
        if (data.section === 'body') {
          const rowItem = sec.rows[data.row.index];
          if (rowItem && !rowItem.regularizado) {
            data.cell.styles.fillColor = [254, 242, 242]; // Rojo pastel muy suave
            if (data.column.index === 5 || data.column.index === 6) {
              data.cell.styles.textColor = [185, 28, 28];
              data.cell.styles.fontStyle = 'bold';
              data.cell.styles.fontSize = 7;
            }
          }
        }
      },
      didDrawCell: (data) => {
        if (data.section !== 'body') return;
        const rowItem = sec.rows[data.row.index];
        if (!rowItem || !rowItem.regularizado) return;

        // Columna 5: Firma del ingresante
        if (data.column.index === 5) {
          const firmaData = rowItem.firmaUrl ? imgCache.get(rowItem.firmaUrl) : null;
          if (firmaData) {
            try {
              const padX = 2;
              const padY = 1.5;
              const boxW = data.cell.width - padX * 2;
              const boxH = data.cell.height - padY * 2;
              doc.addImage(
                firmaData,
                'PNG',
                data.cell.x + padX,
                data.cell.y + padY,
                boxW,
                boxH,
                undefined,
                'FAST'
              );
            } catch {}
          } else {
            doc.setFontSize(6.5);
            doc.setTextColor(130, 140, 155);
            doc.text(
              'Regularizó (sin img)',
              data.cell.x + data.cell.width / 2,
              data.cell.y + data.cell.height / 2 + 1,
              { align: 'center' }
            );
          }
        }

        // Columna 6: Huella digital del ingresante
        if (data.column.index === 6) {
          const huellaData = rowItem.huellaUrl ? imgCache.get(rowItem.huellaUrl) : null;
          if (huellaData) {
            try {
              const padY = 1.5;
              const drawH = data.cell.height - padY * 2;
              const drawW = Math.min(data.cell.width - 4, drawH * 0.78);
              const drawX = data.cell.x + (data.cell.width - drawW) / 2;
              doc.addImage(
                huellaData,
                'PNG',
                drawX,
                data.cell.y + padY,
                drawW,
                drawH,
                undefined,
                'FAST'
              );
            } catch {}
          } else {
            doc.setFontSize(6.5);
            doc.setTextColor(130, 140, 155);
            doc.text(
              'Sin huella',
              data.cell.x + data.cell.width / 2,
              data.cell.y + data.cell.height / 2 + 1,
              { align: 'center' }
            );
          }
        }
      },
      didDrawPage: () => {
        const currentPg = doc.getNumberOfPages();
        if (!pageFooterInfo.has(currentPg)) {
          drawOfficialHeader(sec);
          pageFooterInfo.set(currentPg, {
            fechaIngreso: sec.fechaIngreso || '—',
            escuela: sec.escuela,
            modalidad: sec.modalidad,
          });
        }
      },
    });

    // Firmas institucionales al final de cada escuela/planilla
    const finalY = (doc as any).lastAutoTable?.finalY || 140;
    let sigY = finalY + 18;
    if (sigY > pageHeight - 30) {
      doc.addPage('a4', 'portrait');
      drawOfficialHeader(sec);
      pageFooterInfo.set(doc.getNumberOfPages(), {
        fechaIngreso: sec.fechaIngreso || '—',
        escuela: sec.escuela,
        modalidad: sec.modalidad,
      });
      sigY = 72;
    }

    doc.setDrawColor(100, 116, 139);
    doc.setLineWidth(0.35);
    doc.line(25, sigY, 85, sigY);
    doc.line(pageWidth - 85, sigY, pageWidth - 25, sigY);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(51, 65, 85);
    doc.text('COMISIÓN DE REGULARIZACIÓN', 55, sigY + 4.2, { align: 'center' });
    doc.text('DIRECCIÓN DE ADMISIÓN — V° B°', pageWidth - 55, sigY + 4.2, { align: 'center' });
  });

  // Dibujar pie de página uniforme en TODAS las páginas (Fecha de Ingreso + Fecha de Emisión + Página X de Y)
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    const info = pageFooterInfo.get(p);

    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.3);
    doc.line(10, pageHeight - 16, pageWidth - 10, pageHeight - 16);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(51, 65, 85);
    doc.text(`Fecha de Ingreso: ${info?.fechaIngreso || '—'}`, 10, pageHeight - 11.2);
    doc.text(`Fecha de Emisión de Planilla: ${fechaEmisionStr}`, pageWidth / 2, pageHeight - 11.2, {
      align: 'center',
    });
    doc.text(`Página ${p} de ${totalPages}`, pageWidth - 10, pageHeight - 11.2, { align: 'right' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(120, 130, 145);
    doc.text(
      `Art. 74 Reglamento de Admisión UNSAAC — El ingresante que no regularice pierde su vacante.${meta.operadorNombre ? `   •   Emitido por: ${meta.operadorNombre}` : ''}`,
      10,
      pageHeight - 6.8
    );
  }

  const stamp = new Date().toISOString().slice(0, 10);
  const safeSuffix = (meta.filenameSuffix || 'Oficial')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .slice(0, 40);
  doc.save(`Planilla_Regularizacion_${safeSuffix}_${stamp}.pdf`);
}

/**
 * Reporte operativo consolidado (solo atendidos, con firmas y huellas) — útil para control diario de ventanillas.
 */
export async function exportRegularizacionPlanillaPdf(
  records: RegularizacionIngresante[],
  meta: PlanillaExportMeta = {}
): Promise<void> {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  const uniqueUrls = new Set<string>();
  records.forEach((r) => {
    if (r.firma_url) uniqueUrls.add(r.firma_url);
    if (r.huella_url) uniqueUrls.add(r.huella_url);
  });

  const [escudoData, urlCache] = await Promise.all([
    getUnsaacCrestDataUrl(false),
    loadImagesInBatches(Array.from(uniqueUrls), 12),
  ]);

  const imgMap = new Map<string, { firma: string | null; huella: string | null }>();
  records.forEach((r) =>
    imgMap.set(r.id, {
      firma: r.firma_url ? urlCache.get(r.firma_url) || null : null,
      huella: r.huella_url ? urlCache.get(r.huella_url) || null : null,
    })
  );

  doc.setFillColor(123, 21, 35);
  doc.rect(0, 0, pageWidth, 5, 'F');

  if (escudoData) {
    try {
      doc.addImage(escudoData, 'PNG', 12, 8, 15, 17);
    } catch {}
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12.5);
  doc.setTextColor(123, 21, 35);
  doc.text('UNIVERSIDAD NACIONAL DE SAN ANTONIO ABAD DEL CUSCO', pageWidth / 2, 13, { align: 'center' });

  doc.setFontSize(9.5);
  doc.setTextColor(51, 65, 85);
  doc.text('DIRECCIÓN DE ADMISIÓN — REPORTE OPERATIVO DE REGULARIZACIÓN', pageWidth / 2, 18, { align: 'center' });

  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text(
    (meta.titulo || 'RELACIÓN DE INGRESANTES REGULARIZADOS POR VENTANILLA').toUpperCase(),
    pageWidth / 2,
    24,
    { align: 'center' }
  );

  const fechaGen = new Date().toLocaleString('es-PE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Total atendidos: ${records.length}   |   Emitido: ${fechaGen}${meta.operadorNombre ? `   |   Admin: ${meta.operadorNombre}` : ''}`,
    pageWidth / 2,
    29,
    { align: 'center' }
  );

  const tableBody = records.map((rec, idx) => [
    String(idx + 1),
    rec.dni || '-',
    (rec.nombres_apellidos || '-').toUpperCase(),
    `${(rec.carrera || '-').toUpperCase()}\n${rec.modalidad || ''} (${rec.semestre || rec.anio || ''})`,
    `${rec.operador_nombre || '-'}\n${rec.station_id || '-'}`,
    '',
    '',
  ]);

  autoTable(doc, {
    startY: 32,
    margin: { left: 10, right: 10, bottom: 16 },
    head: [['N°', 'DNI', 'APELLIDOS Y NOMBRES', 'CARRERA / MODALIDAD', 'OPERADOR / MESA', 'FIRMA', 'HUELLA']],
    body: tableBody,
    theme: 'grid',
    headStyles: { fillColor: [123, 21, 35], textColor: 255, fontSize: 7.5, fontStyle: 'bold', halign: 'center' },
    styles: { fontSize: 7.5, valign: 'middle', minCellHeight: 22, cellPadding: 2, textColor: [15, 23, 42] },
    columnStyles: {
      0: { halign: 'center', cellWidth: 9 },
      1: { halign: 'center', cellWidth: 20, fontStyle: 'bold' },
      2: { cellWidth: 56, fontStyle: 'bold' },
      3: { cellWidth: 66 },
      4: { halign: 'center', cellWidth: 42, fontSize: 6.8 },
      5: { halign: 'center', cellWidth: 54 },
      6: { halign: 'center', cellWidth: 30 },
    },
    didDrawCell: (hookData) => {
      if (hookData.section !== 'body') return;
      const rec = records[hookData.row.index];
      if (!rec) return;
      const imgs = imgMap.get(rec.id);
      if (hookData.column.index === 5 && imgs?.firma) {
        try {
          doc.addImage(imgs.firma, 'PNG', hookData.cell.x + 2, hookData.cell.y + 1.5, hookData.cell.width - 4, hookData.cell.height - 3, undefined, 'FAST');
        } catch {}
      }
      if (hookData.column.index === 6 && imgs?.huella) {
        try {
          const drawH = hookData.cell.height - 3;
          const drawW = Math.min(hookData.cell.width - 4, drawH * 0.78);
          doc.addImage(imgs.huella, 'PNG', hookData.cell.x + (hookData.cell.width - drawW) / 2, hookData.cell.y + 1.5, drawW, drawH, undefined, 'FAST');
        } catch {}
      }
    },
    didDrawPage: (pageData) => {
      doc.setFontSize(7);
      doc.setTextColor(120, 130, 145);
      doc.text(`Dirección de Admisión UNSAAC • Página ${pageData.pageNumber}`, 10, pageHeight - 6);
    },
  });

  doc.save(`Reporte_Operativo_Regularizacion_${new Date().toISOString().slice(0, 10)}.pdf`);
}
