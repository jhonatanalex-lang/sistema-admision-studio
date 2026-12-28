import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { RegularizacionIngresante } from '../types';

export interface PlanillaExportMeta {
  titulo?: string;
  subtitulo?: string;
  fechaFiltro?: string;
  stationFiltro?: string;
  operadorNombre?: string;
}

const UNSAAC_ESCUDO_URL =
  'https://emxzawrphiwpxkxnjhsq.supabase.co/storage/v1/object/public/logos/escudo%20oficial-02%20(2).png';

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

export async function exportRegularizacionPlanillaPdf(
  records: RegularizacionIngresante[],
  meta: PlanillaExportMeta = {}
): Promise<void> {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  // Precargar escudo + firmas + huellas en paralelo
  const [escudoData, ...imagePairs] = await Promise.all([
    loadImageAsDataUrl(UNSAAC_ESCUDO_URL),
    ...records.map(async (r) => ({
      id: r.id,
      firma: await loadImageAsDataUrl(r.firma_url),
      huella: await loadImageAsDataUrl(r.huella_url),
    })),
  ]);

  const imgMap = new Map<string, { firma: string | null; huella: string | null }>();
  imagePairs.forEach((p) => imgMap.set(p.id, { firma: p.firma, huella: p.huella }));

  // Encabezado Institucional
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
  doc.text('DIRECCIÓN DE ADMISIÓN — OFICINA DE REGULARIZACIÓN', pageWidth / 2, 18, { align: 'center' });

  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text(
    (meta.titulo || 'PLANILLA CONSOLIDADA DE REGULARIZACIÓN DE INFORMACIÓN Y DOCUMENTOS').toUpperCase(),
    pageWidth / 2,
    24,
    { align: 'center' }
  );

  // Subtítulo / filtros y resumen
  const totalCount = records.length;
  const reingresosCount = records.filter((r) => r.anula_ingresos_previos || (r.numero_ingreso || 1) > 1).length;
  const conBiometriaCount = records.filter((r) => r.firma_url && r.huella_url).length;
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
  const filterLine = [
    meta.subtitulo || null,
    meta.fechaFiltro ? `Fecha: ${meta.fechaFiltro}` : null,
    meta.stationFiltro && meta.stationFiltro !== 'Todas' ? `Ventanilla: ${meta.stationFiltro}` : 'Ventanillas: Todas',
    `Total: ${totalCount}`,
    `Con Firma + Huella: ${conBiometriaCount}`,
    reingresosCount > 0 ? `Reingresos (2°+): ${reingresosCount}` : null,
    `Emitido: ${fechaGen}`,
  ]
    .filter(Boolean)
    .join('   |   ');
  doc.text(filterLine, pageWidth / 2, 29, { align: 'center' });

  const tableBody = records.map((rec, idx) => {
    const docsList = Array.isArray(rec.documentos_entregados) ? rec.documentos_entregados : [];
    const delivered = docsList.filter((d) => d.entregado).length;
    const ingTag =
      rec.anula_ingresos_previos || (rec.numero_ingreso || 1) > 1
        ? `${rec.numero_ingreso}° (Anula ant.)`
        : '1° Ing.';
    const horaStr = rec.created_at
      ? new Date(rec.created_at).toLocaleString('es-PE', {
          day: '2-digit',
          month: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '-';

    return [
      String(idx + 1),
      rec.dni || '-',
      (rec.nombres_apellidos || '-').toUpperCase(),
      `${(rec.carrera || '-').toUpperCase()}\n${rec.modalidad || ''} ${rec.semestre ? `(${rec.semestre})` : ''}`.trim(),
      `${ingTag}\n${rec.station_id || '-'} • ${horaStr}`,
      docsList.length > 0 ? `${delivered}/${docsList.length} docs` : 'OK',
      '', // Firma impresa (se dibuja en didDrawCell)
      '', // Huella impresa (se dibuja en didDrawCell)
    ];
  });

  autoTable(doc, {
    startY: 32,
    margin: { left: 10, right: 10, bottom: 20 },
    head: [
      [
        'N°',
        'DNI',
        'APELLIDOS Y NOMBRES',
        'ESCUELA PROFESIONAL / MODALIDAD',
        'INGRESO / MESA',
        'DOCS',
        'FIRMA DEL INGRESANTE',
        'HUELLA DIGITAL',
      ],
    ],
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
      cellPadding: 2,
      textColor: [15, 23, 42],
      lineColor: [180, 190, 205],
      lineWidth: 0.2,
    },
    columnStyles: {
      0: { halign: 'center', cellWidth: 9 },
      1: { halign: 'center', cellWidth: 20, fontStyle: 'bold' },
      2: { cellWidth: 56, fontStyle: 'bold' },
      3: { cellWidth: 64 },
      4: { halign: 'center', cellWidth: 32, fontSize: 6.8 },
      5: { halign: 'center', cellWidth: 16, fontSize: 7 },
      6: { halign: 'center', cellWidth: 52 },
      7: { halign: 'center', cellWidth: 28 },
    },
    didDrawCell: (hookData) => {
      if (hookData.section !== 'body') return;
      const rec = records[hookData.row.index];
      if (!rec) return;
      const imgs = imgMap.get(rec.id);

      // Columna 6: Firma Impresa (horizontal)
      if (hookData.column.index === 6) {
        if (imgs?.firma) {
          try {
            const padX = 2;
            const padY = 1.5;
            const boxW = hookData.cell.width - padX * 2;
            const boxH = hookData.cell.height - padY * 2;
            doc.addImage(
              imgs.firma,
              'PNG',
              hookData.cell.x + padX,
              hookData.cell.y + padY,
              boxW,
              boxH,
              undefined,
              'FAST'
            );
          } catch {}
        } else {
          doc.setFontSize(6.5);
          doc.setTextColor(150, 150, 150);
          doc.text(
            'Sin firma',
            hookData.cell.x + hookData.cell.width / 2,
            hookData.cell.y + hookData.cell.height / 2 + 1,
            { align: 'center' }
          );
        }
      }

      // Columna 7: Huella Impresa (vertical / centrada)
      if (hookData.column.index === 7) {
        if (imgs?.huella) {
          try {
            const padY = 1.5;
            const drawH = hookData.cell.height - padY * 2;
            const drawW = Math.min(hookData.cell.width - 4, drawH * 0.78);
            const drawX = hookData.cell.x + (hookData.cell.width - drawW) / 2;
            doc.addImage(
              imgs.huella,
              'PNG',
              drawX,
              hookData.cell.y + padY,
              drawW,
              drawH,
              undefined,
              'FAST'
            );
          } catch {}
        } else {
          doc.setFontSize(6.5);
          doc.setTextColor(150, 150, 150);
          doc.text(
            'Sin huella',
            hookData.cell.x + hookData.cell.width / 2,
            hookData.cell.y + hookData.cell.height / 2 + 1,
            { align: 'center' }
          );
        }
      }
    },
    didDrawPage: (pageData) => {
      doc.setFontSize(7);
      doc.setTextColor(120, 130, 145);
      doc.text(
        `Dirección de Admisión UNSAAC • Planilla de Regularización • Página ${pageData.pageNumber}`,
        10,
        pageHeight - 6
      );
      if (meta.operadorNombre) {
        doc.text(`Generado por: ${meta.operadorNombre}`, pageWidth - 10, pageHeight - 6, {
          align: 'right',
        });
      }
    },
  });

  // Bloque de firmas de cierre en la última página
  const finalY = (doc as any).lastAutoTable?.finalY || 140;
  let sigY = finalY + 20;
  if (sigY > pageHeight - 20) {
    doc.addPage();
    sigY = 38;
  }

  doc.setDrawColor(100, 116, 139);
  doc.setLineWidth(0.35);

  doc.line(45, sigY, 115, sigY);
  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(51, 65, 85);
  doc.text('RESPONSABLE DE VENTANILLA / OPERADOR', 80, sigY + 4.5, { align: 'center' });

  doc.line(pageWidth - 115, sigY, pageWidth - 45, sigY);
  doc.text('DIRECCIÓN DE ADMISIÓN — V° B°', pageWidth - 80, sigY + 4.5, { align: 'center' });

  const stamp = new Date().toISOString().slice(0, 10);
  doc.save(`Planilla_Regularizacion_UNSAAC_${stamp}.pdf`);
}
