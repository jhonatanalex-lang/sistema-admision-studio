import ExcelJS from 'exceljs';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { PersonalSorteo } from '../types';
import type { RubroAttendanceRecord } from '../components/RubroAttendanceModal';

export type CellStatus = 'ASISTIO' | 'SIN_SALIDA' | 'INASISTENTE' | 'PENDIENTE' | 'FERIADO';

export interface MatrixCellData {
  status: CellStatus;
  label: string;
  minutes: number;
  normalMinutes?: number;
  recoveryMinutes?: number;
}

export interface MatrixPersonRow {
  dni: string;
  nombres: string;
  orden: number;
  cells: MatrixCellData[];
  totalMinutes: number;
  totalRecoveryMinutes?: number;
  totalFormatted: string;
}

export interface MatrixGroup {
  name: string;
  rows: MatrixPersonRow[];
}

export interface ScheduleAttendanceMatrix {
  dates: string[];
  groups: MatrixGroup[];
  cutoffLabel: string;
}

const DAYS_ES = ['DOMINGO', 'LUNES', 'MARTES', 'MIÉRCOLES', 'JUEVES', 'VIERNES', 'SÁBADO'];

function getDayNameES(dateStr: string): string {
  const parts = dateStr.split('-');
  if (parts.length !== 3) return '';
  const d = new Date(`${parts[0]}-${parts[1]}-${parts[2]}T12:00:00Z`);
  return DAYS_ES[d.getUTCDay()] || '';
}

function formatDateDMY(dateStr: string): string {
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

export function formatMinutesHHMM(totalMinutes: number): string {
  const hrs = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${hrs.toString().padStart(2, '0')}h ${mins.toString().padStart(2, '0')}m`;
}

export function isRecoveryMethod(metodo?: string | null): boolean {
  return Boolean(metodo && String(metodo).toUpperCase().startsWith('RECUPERACION'));
}

export interface AttendanceMarkLike {
  tipo: 'INGRESO' | 'SALIDA';
  fecha: string;
  hora: string;
  timestamp?: string;
  metodo_validacion?: string;
}

export interface PairedAttendanceSession<T extends AttendanceMarkLike = AttendanceMarkLike> {
  ingreso?: T;
  salida?: T;
  minutes: number;
  isRecovery: boolean;
}

export interface DayPairedSummary<T extends AttendanceMarkLike = AttendanceMarkLike> {
  sessions: PairedAttendanceSession<T>[];
  totalMinutes: number;
  normalMinutes: number;
  recoveryMinutes: number;
  completeSessions: number;
  hasOpenSession: boolean;
}

/**
 * Pairs chronological INGRESO -> SALIDA blocks for a single person/day so multiple shifts (normal + recovery) sum cleanly.
 */
export function pairDaySessions<T extends AttendanceMarkLike>(dayMarks: T[]): DayPairedSummary<T> {
  const sorted = [...dayMarks].sort((a, b) => {
    const hCmp = (a.hora || '').localeCompare(b.hora || '');
    if (hCmp !== 0) return hCmp;
    const tCmp = (a.timestamp || '').localeCompare(b.timestamp || '');
    if (tCmp !== 0) return tCmp;
    if (a.tipo === b.tipo) return 0;
    return a.tipo === 'INGRESO' ? -1 : 1;
  });

  const sessions: PairedAttendanceSession<T>[] = [];
  let openIn: T | null = null;

  for (const mark of sorted) {
    if (mark.tipo === 'INGRESO') {
      if (openIn) {
        sessions.push({
          ingreso: openIn,
          minutes: 0,
          isRecovery: isRecoveryMethod(openIn.metodo_validacion),
        });
      }
      openIn = mark;
    } else if (mark.tipo === 'SALIDA') {
      if (openIn) {
        let mins = 0;
        try {
          const t1 = new Date(`${openIn.fecha}T${openIn.hora}`);
          const t2 = new Date(`${mark.fecha}T${mark.hora}`);
          const diffMs = t2.getTime() - t1.getTime();
          if (diffMs > 0) mins = Math.floor(diffMs / 60000);
        } catch {}
        sessions.push({
          ingreso: openIn,
          salida: mark,
          minutes: mins,
          isRecovery: isRecoveryMethod(openIn.metodo_validacion) || isRecoveryMethod(mark.metodo_validacion),
        });
        openIn = null;
      } else {
        sessions.push({
          salida: mark,
          minutes: 0,
          isRecovery: isRecoveryMethod(mark.metodo_validacion),
        });
      }
    }
  }

  if (openIn) {
    sessions.push({
      ingreso: openIn,
      minutes: 0,
      isRecovery: isRecoveryMethod(openIn.metodo_validacion),
    });
  }

  let totalMinutes = 0;
  let normalMinutes = 0;
  let recoveryMinutes = 0;
  let completeSessions = 0;
  let hasOpenSession = false;

  for (const s of sessions) {
    if (s.ingreso && s.salida) {
      completeSessions++;
      totalMinutes += s.minutes;
      if (s.isRecovery) recoveryMinutes += s.minutes;
      else normalMinutes += s.minutes;
    } else if (s.ingreso && !s.salida) {
      hasOpenSession = true;
    }
  }

  return {
    sessions,
    totalMinutes,
    normalMinutes,
    recoveryMinutes,
    completeSessions,
    hasOpenSession,
  };
}

function getLocalNowParts(): { todayStr: string; hhmm: string; cutoffLabel: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = (now.getMonth() + 1).toString().padStart(2, '0');
  const d = now.getDate().toString().padStart(2, '0');
  const hh = now.getHours().toString().padStart(2, '0');
  const mm = now.getMinutes().toString().padStart(2, '0');
  return {
    todayStr: `${y}-${m}-${d}`,
    hhmm: `${hh}:${mm}`,
    cutoffLabel: `${d}/${m}/${y} ${hh}:${mm}`,
  };
}

/**
 * Builds the official schedule-grouped attendance matrix used identically by Excel and PDF exports.
 */
export function buildScheduleAttendanceMatrix(
  eligibleSorteos: PersonalSorteo[],
  records: RubroAttendanceRecord[],
  options?: {
    selectedGroupFilter?: string;
    selectedPersonFilter?: string;
    searchQuery?: string;
  }
): ScheduleAttendanceMatrix {
  const { todayStr, hhmm, cutoffLabel } = getLocalNowParts();

  // Filter personnel (preserving schedule-aligned Confirmado / eligibleSorteos)
  let personnel = [...eligibleSorteos];

  if (options?.selectedGroupFilter && options.selectedGroupFilter !== 'ALL') {
    personnel = personnel.filter((s) => {
      const hd = Array.isArray(s.horario_data) ? s.horario_data : [];
      const firstGrp = hd.find((h: any) => h && h.grupo)?.grupo?.trim() || 'Sin Grupo';
      return firstGrp === options.selectedGroupFilter;
    });
  }

  if (options?.selectedPersonFilter && options.selectedPersonFilter !== 'ALL') {
    personnel = personnel.filter((s) => s.dni === options.selectedPersonFilter);
  }

  if (options?.searchQuery && options.searchQuery.trim()) {
    const q = options.searchQuery.toLowerCase().trim();
    personnel = personnel.filter(
      (s) => s.nombres.toLowerCase().includes(q) || s.dni.includes(q)
    );
  }

  // Collect all scheduled dates from horario_data; fallback to recorded dates if no schedule exists
  const scheduledDatesSet = new Set<string>();
  personnel.forEach((s) => {
    if (Array.isArray(s.horario_data)) {
      s.horario_data.forEach((h: any) => {
        if (h?.fecha) scheduledDatesSet.add(h.fecha);
      });
    }
  });
  if (scheduledDatesSet.size === 0) {
    records.forEach((r) => {
      if (r.fecha) scheduledDatesSet.add(r.fecha);
    });
  }
  const dates = Array.from(scheduledDatesSet).sort((a, b) => a.localeCompare(b));

  // Index records by (dni|fecha), keeping chronological order so first INGRESO & last SALIDA pair cleanly
  const attMap = new Map<string, RubroAttendanceRecord[]>();
  [...records]
    .sort((a, b) => `${a.fecha} ${a.hora}`.localeCompare(`${b.fecha} ${b.hora}`))
    .forEach((r) => {
      const key = `${r.dni}|${r.fecha}`;
      const list = attMap.get(key) || [];
      list.push(r);
      attMap.set(key, list);
    });

  // Group people strictly by schedule group and orden_persona
  const groupMap = new Map<string, MatrixPersonRow[]>();

  personnel.forEach((s, idx) => {
    const hd = Array.isArray(s.horario_data) ? s.horario_data : [];
    const firstWithGroup = hd.find((h: any) => h && h.grupo) || hd[0];
    const groupName = firstWithGroup?.grupo?.trim() || 'Sin Grupo';
    const ordenPersona =
      typeof firstWithGroup?.orden_persona === 'number' ? firstWithGroup.orden_persona : idx;

    const shiftByDate = new Map<string, any>();
    hd.forEach((h: any) => {
      if (h?.fecha) shiftByDate.set(h.fecha, h);
    });

    let personTotalMinutes = 0;
    let personRecoveryMinutes = 0;
    const cells: MatrixCellData[] = dates.map((dateStr) => {
      const dayMarks = attMap.get(`${s.dni}|${dateStr}`) || [];
      const summary = pairDaySessions(dayMarks);
      const shift = shiftByDate.get(dateStr);

      if (summary.completeSessions > 0) {
        personTotalMinutes += summary.totalMinutes;
        personRecoveryMinutes += summary.recoveryMinutes;
        const recTag =
          summary.recoveryMinutes > 0
            ? summary.normalMinutes > 0
              ? `\n(+${formatMinutesHHMM(summary.recoveryMinutes)} rec.)`
              : '\n(solo recup.)'
            : '';
        return {
          status: 'ASISTIO',
          label: `Asistió\n${formatMinutesHHMM(summary.totalMinutes)}${recTag}`,
          minutes: summary.totalMinutes,
          normalMinutes: summary.normalMinutes,
          recoveryMinutes: summary.recoveryMinutes,
        };
      }

      if (summary.hasOpenSession) {
        return {
          status: 'SIN_SALIDA',
          label: 'Asistió\n(Sin salida)',
          minutes: 0,
        };
      }

      if (shift?.is_feriado) {
        return {
          status: 'FERIADO',
          label: 'FERIADO NO\nLABORABLE',
          minutes: 0,
        };
      }

      const horaInicio = shift?.hora_inicio || '00:00';
      const isFutureShift =
        dateStr > todayStr || (dateStr === todayStr && horaInicio >= hhmm);

      if (isFutureShift) {
        return {
          status: 'PENDIENTE',
          label: 'Pendiente',
          minutes: 0,
        };
      }

      return {
        status: 'INASISTENTE',
        label: 'Inasistente',
        minutes: 0,
      };
    });

    const list = groupMap.get(groupName) || [];
    list.push({
      dni: s.dni,
      nombres: s.nombres,
      orden: ordenPersona,
      cells,
      totalMinutes: personTotalMinutes,
      totalRecoveryMinutes: personRecoveryMinutes,
      totalFormatted: formatMinutesHHMM(personTotalMinutes),
    });
    groupMap.set(groupName, list);
  });

  const sortedGroupNames = Array.from(groupMap.keys()).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true })
  );

  const groups: MatrixGroup[] = sortedGroupNames.map((name) => {
    const rows = groupMap.get(name) || [];
    rows.sort((a, b) => (a.orden !== b.orden ? a.orden - b.orden : a.nombres.localeCompare(b.nombres)));
    return { name, rows };
  });

  return { dates, groups, cutoffLabel };
}

function getColumnLetter(colNum: number): string {
  let letter = '';
  let n = colNum;
  while (n > 0) {
    const rem = (n - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    n = Math.floor((n - 1) / 26);
  }
  return letter;
}

/**
 * Exports the schedule-grouped attendance matrix as a richly styled .xlsx workbook matching the official schedule layout.
 */
export async function exportScheduleAttendanceExcel(
  matrix: ScheduleAttendanceMatrix,
  cargo: string,
  procesoName: string
): Promise<void> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Asistencia_Horario', {
    views: [{ showGridLines: true, state: 'frozen', xSplit: 3, ySplit: 5 }],
  });

  const totalCols = 3 + matrix.dates.length + 1;
  const lastCol = getColumnLetter(totalCols);

  const thinSide: Partial<ExcelJS.Border> = { style: 'thin', color: { argb: 'FFCBD5E1' } };
  const medBottom: Partial<ExcelJS.Border> = { style: 'medium', color: { argb: 'FF94A3B8' } };
  const headerBorderSide: Partial<ExcelJS.Border> = { style: 'thin', color: { argb: 'FF6B0000' } };

  // Title rows
  ws.mergeCells(`A1:${lastCol}1`);
  const r1 = ws.getCell('A1');
  r1.value = 'UNIVERSIDAD NACIONAL DE SAN ANTONIO ABAD DEL CUSCO';
  r1.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FF1E293B' } };
  r1.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 24;

  ws.mergeCells(`A2:${lastCol}2`);
  const r2 = ws.getCell('A2');
  r2.value = `REPORTE DE ASISTENCIA - ${cargo.toUpperCase()} (${procesoName.toUpperCase()})`;
  r2.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF8B0000' } };
  r2.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(2).height = 20;

  ws.mergeCells(`A3:${lastCol}3`);
  const r3 = ws.getCell('A3');
  r3.value = `DIRECCIÓN DE ADMISIÓN  |  Formato agrupado según horario oficial  |  Corte al ${matrix.cutoffLabel}`;
  r3.font = { name: 'Calibri', size: 9.5, italic: true, color: { argb: 'FF475569' } };
  r3.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(3).height = 17;
  ws.getRow(4).height = 8;

  // Header row (Row 5)
  const HEADER_ROW = 5;
  ws.getRow(HEADER_ROW).height = 34;

  const headerTexts = [
    'GRUPO',
    'N°',
    'NOMBRE Y APELLIDO',
    ...matrix.dates.map((d) => `${getDayNameES(d)}\n${formatDateDMY(d)}`),
    'TOTAL\nHORAS',
  ];

  headerTexts.forEach((text, idx) => {
    const cell = ws.getCell(HEADER_ROW, idx + 1);
    cell.value = text;
    cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8B0000' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = {
      left: headerBorderSide,
      right: headerBorderSide,
      top: headerBorderSide,
      bottom: headerBorderSide,
    };
  });

  // Body rows grouped vertically
  let currRow = HEADER_ROW + 1;

  matrix.groups.forEach((group) => {
    if (group.rows.length === 0) return;
    const startRow = currRow;
    const endRow = currRow + group.rows.length - 1;

    group.rows.forEach((person, uIdx) => {
      const isLast = uIdx === group.rows.length - 1;
      const rowBorder: Partial<ExcelJS.Borders> = {
        left: thinSide,
        right: thinSide,
        top: thinSide,
        bottom: isLast ? medBottom : thinSide,
      };
      const stripeFill: ExcelJS.Fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: uIdx % 2 === 0 ? 'FFFFFFFF' : 'FFF8FAFC' },
      };

      const hasRecInRow = person.cells.some((c) => (c.recoveryMinutes || 0) > 0);
      ws.getRow(currRow).height = hasRecInRow ? 36 : 30;

      const cNum = ws.getCell(currRow, 2);
      cNum.value = uIdx + 1;
      cNum.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF475569' } };
      cNum.fill = stripeFill;
      cNum.alignment = { horizontal: 'center', vertical: 'middle' };
      cNum.border = rowBorder;

      const cName = ws.getCell(currRow, 3);
      cName.value = person.nombres;
      cName.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF0F172A' } };
      cName.fill = stripeFill;
      cName.alignment = { horizontal: 'left', vertical: 'middle' };
      cName.border = rowBorder;

      person.cells.forEach((cellData, dIdx) => {
        const cell = ws.getCell(currRow, 4 + dIdx);
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = rowBorder;

        if (cellData.status === 'ASISTIO' && (cellData.recoveryMinutes || 0) > 0) {
          const recSub =
            (cellData.normalMinutes || 0) > 0
              ? `\n(+${formatMinutesHHMM(cellData.recoveryMinutes || 0)} rec.)`
              : '\n(solo recup.)';
          cell.value = {
            richText: [
              {
                text: `Asistió\n${formatMinutesHHMM(cellData.minutes)}`,
                font: { name: 'Calibri', size: 9, bold: true, color: { argb: 'FF166534' } },
              },
              {
                text: recSub,
                font: { name: 'Calibri', size: 7.5, italic: true, bold: true, color: { argb: 'FF6D28D9' } },
              },
            ],
          };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F5E9' } };
        } else {
          cell.value = cellData.label;
          if (cellData.status === 'ASISTIO') {
            cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FF166534' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F5E9' } };
          } else if (cellData.status === 'SIN_SALIDA') {
            cell.font = { name: 'Calibri', size: 8.5, bold: true, color: { argb: 'FF92400E' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF8E1' } };
          } else if (cellData.status === 'INASISTENTE') {
            cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FFB91C1C' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFEBEE' } };
          } else if (cellData.status === 'FERIADO') {
            cell.font = { name: 'Calibri', size: 8, bold: true, color: { argb: 'FF92400E' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
          } else {
            cell.font = { name: 'Calibri', size: 8.5, italic: true, color: { argb: 'FF64748B' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
          }
        }
      });

      const cTot = ws.getCell(currRow, totalCols);
      cTot.value = person.totalFormatted;
      cTot.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF0F172A' } };
      cTot.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      cTot.alignment = { horizontal: 'center', vertical: 'middle' };
      cTot.border = rowBorder;

      currRow++;
    });

    // Vertical merged group column
    if (endRow > startRow) {
      ws.mergeCells(startRow, 1, endRow, 1);
    }
    for (let r = startRow; r <= endRow; r++) {
      const gCell = ws.getCell(r, 1);
      gCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
      gCell.border = {
        left: thinSide,
        right: thinSide,
        top: thinSide,
        bottom: r === endRow ? medBottom : thinSide,
      };
    }
    const topGroupCell = ws.getCell(startRow, 1);
    topGroupCell.value = group.name.toUpperCase();
    topGroupCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1D4ED8' } };
    topGroupCell.alignment = { horizontal: 'center', vertical: 'middle', textRotation: 90 };
  });

  // Legend row
  const legendRow = currRow + 1;
  ws.mergeCells(`A${legendRow}:${lastCol}${legendRow}`);
  const lCell = ws.getCell(`A${legendRow}`);
  lCell.value =
    "Leyenda:  'Asistió + hh:mm' = Ingreso y Salida completos  |  '(+hh:mm rec.) / (solo recup.)' = Horas de recuperación incluidas en el total  |  'Asistió (Sin salida)' = Solo Ingreso  |  'Inasistente' = Sin marcación  |  'Pendiente' = Turno futuro.";
  lCell.font = { name: 'Calibri', size: 8.5, italic: true, color: { argb: 'FF475569' } };
  lCell.alignment = { horizontal: 'left', vertical: 'middle' };
  ws.getRow(legendRow).height = 20;

  // Column widths & print setup
  ws.getColumn(1).width = 6.5;
  ws.getColumn(2).width = 5;
  ws.getColumn(3).width = 36;
  for (let i = 0; i < matrix.dates.length; i++) {
    ws.getColumn(4 + i).width = 14.5;
  }
  ws.getColumn(totalCols).width = 13;

  ws.pageSetup.orientation = 'landscape';
  ws.pageSetup.paperSize = 9; // A4
  ws.pageSetup.fitToPage = true;
  ws.pageSetup.fitToWidth = 1;
  ws.pageSetup.fitToHeight = 1;

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Reporte_Asistencia_Grupos_${cargo.replace(/\s+/g, '_')}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Exports the schedule-grouped attendance matrix as a landscape A4 PDF matching ScheduleBuilderModal's PDF layout.
 */
export function exportScheduleAttendancePDF(
  matrix: ScheduleAttendanceMatrix,
  cargo: string,
  procesoName: string
): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(30, 41, 59);
  doc.text('UNIVERSIDAD NACIONAL DE SAN ANTONIO ABAD DEL CUSCO', 148.5, 13, { align: 'center' });

  doc.setFontSize(10.5);
  doc.setTextColor(139, 0, 0);
  doc.text(
    `REPORTE DE ASISTENCIA - ${cargo.toUpperCase()} (${procesoName.toUpperCase()})`,
    148.5,
    19,
    { align: 'center' }
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `DIRECCIÓN DE ADMISIÓN  |  Formato agrupado según horario oficial  |  Corte al ${matrix.cutoffLabel}`,
    148.5,
    24.5,
    { align: 'center' }
  );

  const headRow: any[] = [
    { content: 'GRUPO', styles: { halign: 'center', valign: 'middle' } },
    { content: 'N°', styles: { halign: 'center', valign: 'middle' } },
    { content: 'NOMBRE Y APELLIDO', styles: { halign: 'center', valign: 'middle' } },
    ...matrix.dates.map((d) => ({
      content: `${getDayNameES(d)}\n${formatDateDMY(d)}`,
      styles: { halign: 'center', valign: 'middle' },
    })),
    { content: 'TOTAL\nHORAS', styles: { halign: 'center', valign: 'middle' } },
  ];

  const bodyRows: any[] = [];
  const rowCellStatuses: CellStatus[][] = [];

  matrix.groups.forEach((group, gIdx) => {
    group.rows.forEach((person, uIdx) => {
      const row: any[] = [];
      if (uIdx === 0) {
        const grpLabel = group.name.toUpperCase().startsWith('GRUPO ')
          ? `G\nR\nU\nP\nO\n\n${group.name.replace(/grupo\s*/i, '')}`
          : group.name.toUpperCase();
        row.push({
          content: grpLabel,
          rowSpan: group.rows.length,
          styles: {
            valign: 'middle',
            halign: 'center',
            fontStyle: 'bold',
            fillColor: [239, 246, 255],
            textColor: [29, 78, 216],
          },
        });
      }

      row.push({ content: (uIdx + 1).toString(), styles: { halign: 'center', valign: 'middle' } });
      row.push({ content: person.nombres, styles: { halign: 'left', valign: 'middle', fontStyle: 'bold' } });

      person.cells.forEach((c) => {
        row.push({
          content: c.label,
          styles: { halign: 'center', valign: 'middle' },
        });
      });

      row.push({
        content: person.totalFormatted,
        styles: {
          halign: 'center',
          valign: 'middle',
          fontStyle: 'bold',
          fillColor: [241, 245, 249],
          textColor: [15, 23, 42],
        },
      });

      bodyRows.push(row);
      rowCellStatuses.push(person.cells.map((c) => c.status));
    });
  });

  // Dynamically size date columns so up to ~16+ dates fit cleanly on A4 landscape (283mm printable width)
  const numDates = Math.max(1, matrix.dates.length);
  const fixedWidth = 7 + 6.5 + 44 + 14; // GRUPO + N° + NOMBRE + TOTAL = 71.5mm
  const availableForDates = 283 - fixedWidth;
  const dateColWidth = Math.min(20, Math.max(11.5, availableForDates / numDates));
  const dateFontSize = numDates > 12 ? 5.6 : 6.4;

  const columnStyles: Record<number, any> = {
    0: { cellWidth: 7 },
    1: { cellWidth: 6.5 },
    2: { cellWidth: 44 },
  };
  for (let i = 0; i < matrix.dates.length; i++) {
    columnStyles[3 + i] = { cellWidth: dateColWidth };
  }
  columnStyles[3 + matrix.dates.length] = { cellWidth: 14 };

  autoTable(doc, {
    startY: 28,
    head: [headRow],
    body: bodyRows,
    theme: 'grid',
    headStyles: {
      fillColor: [139, 0, 0],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: numDates > 12 ? 5.4 : 6.4,
      halign: 'center',
      valign: 'middle',
      cellPadding: 1.2,
    },
    styles: {
      fontSize: dateFontSize,
      cellPadding: 1.1,
      lineColor: [180, 180, 180],
      lineWidth: 0.15,
      textColor: [15, 23, 42],
      overflow: 'linebreak',
    },
    columnStyles,
    margin: { left: 7, right: 7, bottom: 12 },
    didParseCell: (data) => {
      if (data.section === 'body') {
        const colIdx = data.column.index;
        const dateIdx = colIdx - 3;
        if (dateIdx >= 0 && dateIdx < matrix.dates.length) {
          const status = rowCellStatuses[data.row.index]?.[dateIdx];
          if (status === 'ASISTIO') {
            data.cell.styles.fillColor = [232, 245, 233];
            data.cell.styles.textColor = [22, 101, 52];
            data.cell.styles.fontStyle = 'bold';
          } else if (status === 'SIN_SALIDA') {
            data.cell.styles.fillColor = [255, 248, 225];
            data.cell.styles.textColor = [146, 64, 14];
            data.cell.styles.fontStyle = 'bold';
          } else if (status === 'INASISTENTE') {
            data.cell.styles.fillColor = [255, 235, 238];
            data.cell.styles.textColor = [185, 28, 28];
            data.cell.styles.fontStyle = 'bold';
          } else if (status === 'FERIADO') {
            data.cell.styles.fillColor = [254, 243, 199];
            data.cell.styles.textColor = [146, 64, 14];
            data.cell.styles.fontStyle = 'bold';
          } else if (status === 'PENDIENTE') {
            data.cell.styles.fillColor = [241, 245, 249];
            data.cell.styles.textColor = [100, 116, 139];
            data.cell.styles.fontStyle = 'italic';
          }
        }
      }
    },
  });

  const finalY = (doc as any).lastAutoTable?.finalY || 195;
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(6.8);
  doc.setTextColor(71, 85, 105);
  doc.text(
    "Leyenda: 'Asistió + hh:mm' = Ingreso y Salida completos | '(+hh:mm rec.) / (solo recup.)' = Horas recuperadas incluidas | 'Asistió (Sin salida)' = Solo Ingreso | 'Inasistente' = Sin marca | 'Pendiente' = Futuro.",
    7,
    Math.min(finalY + 5, 203)
  );

  doc.save(`Reporte_Asistencia_Grupos_${cargo.replace(/\s+/g, '_')}.pdf`);
}
