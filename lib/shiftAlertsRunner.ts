import { SupabaseClient } from '@supabase/supabase-js';

export const SHIFT_ALERTS_CONFIG_ID = 'a0000000-0000-0000-0000-000000000002';
export const SHIFT_ALERTS_SENT_LOG_ID = 'a0000000-0000-0000-0000-000000000003';

export interface ShiftAlertsRunResult {
  success: boolean;
  nowLima: string;
  activeRubros: number;
  evaluatedPeople: number;
  emailsSent: number;
  skippedAlreadyEntered: number;
  skippedAlreadyNotified: number;
  skippedWrongDateOrTime: number;
  details: Array<{
    dni: string;
    nombre: string;
    email: string;
    cargo: string;
    grupo?: string;
    horaInicio: string;
    minutesLeft: number;
  }>;
  message: string;
}

function getLimaDateTimeParts(referenceDate = new Date()): {
  todayStr: string;
  todayFmt: string;
  nowMins: number;
  hhmm: string;
} {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Lima',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(referenceDate);

  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }

  const hh = parseInt(map.hour === '24' ? '0' : map.hour, 10);
  const mm = parseInt(map.minute, 10);
  const todayStr = `${map.year}-${map.month}-${map.day}`;
  const todayFmt = `${map.day}/${map.month}/${map.year}`;
  const hhStr = hh.toString().padStart(2, '0');
  const mmStr = mm.toString().padStart(2, '0');

  return {
    todayStr,
    todayFmt,
    nowMins: hh * 60 + mm,
    hhmm: `${hhStr}:${mmStr}`,
  };
}

function parseTimeToMinutes(timeStr: string): number | null {
  const m = String(timeStr || '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function buildShiftReminderHtml(params: {
  nombres: string;
  cargo: string;
  procesoNombre: string;
  grupo: string;
  fechaFmt: string;
  horaInicio: string;
  horaFin: string;
  minutesLeft: number;
}): string {
  return `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f1f5f9;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background-color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
          <tr>
            <td style="background:linear-gradient(135deg,#8b0000 0%,#5c0000 100%);padding:22px 28px;text-align:center;">
              <p style="margin:0;color:#fecaca;font-size:11px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;">Dirección de Admisión • UNSAAC</p>
              <h1 style="margin:6px 0 0 0;color:#ffffff;font-size:20px;font-weight:800;">Recordatorio de Turno Próximo</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:26px 28px;color:#1e293b;">
              <p style="margin:0 0 14px 0;font-size:15px;">Estimado(a) <strong>${params.nombres}</strong>,</p>
              <p style="margin:0 0 18px 0;font-size:14px;line-height:1.6;color:#334155;">
                Le recordamos que en aproximadamente <strong style="color:#b91c1c;">${params.minutesLeft} minutos</strong> inicia su turno programado para la jornada de hoy:
              </p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-left:4px solid #8b0000;border-radius:10px;margin-bottom:18px;">
                <tr>
                  <td style="padding:14px 18px;font-size:13px;line-height:1.7;color:#0f172a;">
                    <div><strong>Proceso:</strong> ${params.procesoNombre}</div>
                    <div><strong>Rubro / Cargo:</strong> ${params.cargo}</div>
                    <div><strong>Fecha:</strong> ${params.fechaFmt}</div>
                    <div><strong>Horario:</strong> ${params.horaInicio} - ${params.horaFin}${params.grupo ? ` (${params.grupo})` : ''}</div>
                  </td>
                </tr>
              </table>
              <p style="margin:0;font-size:13px;line-height:1.6;color:#475569;">
                Por favor, acérquese con puntualidad y recuerde registrar su asistencia (huella y firma) al momento de ingresar y al concluir su turno.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#f8fafc;padding:14px 28px;text-align:center;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;">
              Sistema Automático de Control de Personal • Dirección de Admisión UNSAAC
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function runShiftAlertsCheck(opts: {
  supabase: SupabaseClient;
  transporter: { sendMail: (mail: any) => Promise<any> };
  gmailUser: string;
  dryRun?: boolean;
  referenceDate?: Date;
  forceActiveRubros?: Array<{ proceso_id: string; cargo: string; proceso_nombre?: string }>;
}): Promise<ShiftAlertsRunResult> {
  const { supabase, transporter, gmailUser, dryRun = false, referenceDate, forceActiveRubros } = opts;
  const { todayStr, todayFmt, nowMins, hhmm } = getLimaDateTimeParts(referenceDate);
  const nowLabel = `${todayStr} ${hhmm} (America/Lima)`;

  // 1. Read active rubro toggles first (zero extra DB/SMTP traffic if none are enabled!)
  const { data: cfgRow, error: cfgErr } = await supabase
    .from('templates')
    .select('content')
    .eq('id', SHIFT_ALERTS_CONFIG_ID)
    .maybeSingle();

  if (cfgErr) throw cfgErr;

  const cfg = cfgRow?.content
    ? (typeof cfgRow.content === 'string' ? JSON.parse(cfgRow.content) : cfgRow.content)
    : { enabled_rubros: {}, minutes_before: 20 };

  const activeRubros =
    forceActiveRubros ||
    (Object.values(cfg.enabled_rubros || {}).filter(
      (entry: any) => entry && entry.enabled === true && entry.proceso_id && entry.cargo
    ) as Array<{ proceso_id: string; cargo: string; proceso_nombre?: string }>);

  if (activeRubros.length === 0) {
    return {
      success: true,
      nowLima: nowLabel,
      activeRubros: 0,
      evaluatedPeople: 0,
      emailsSent: 0,
      skippedAlreadyEntered: 0,
      skippedAlreadyNotified: 0,
      skippedWrongDateOrTime: 0,
      details: [],
      message: 'Sin rubros activados para alertas automáticas.',
    };
  }

  // 2. Read sent-log (for strict idempotency) & prune entries older than 14 days
  const { data: logRow } = await supabase
    .from('templates')
    .select('content')
    .eq('id', SHIFT_ALERTS_SENT_LOG_ID)
    .maybeSingle();

  const rawSent: Record<string, string> = logRow?.content
    ? ((typeof logRow.content === 'string' ? JSON.parse(logRow.content) : logRow.content)?.sent || {})
    : {};

  const cutoffMs = Date.now() - 14 * 24 * 60 * 60 * 1000;
  const sentLog: Record<string, string> = {};
  for (const [k, iso] of Object.entries(rawSent)) {
    const t = Date.parse(iso);
    if (!Number.isNaN(t) && t >= cutoffMs) {
      sentLog[k] = iso;
    }
  }

  // Max window: notify when 1..25 minutes remain before shift start (so a 5-min cron reliably catches 20 min before)
  const windowMax = Math.max(25, (cfg.minutes_before || 20) + 5);

  let evaluatedPeople = 0;
  let emailsSent = 0;
  let skippedAlreadyEntered = 0;
  let skippedAlreadyNotified = 0;
  let skippedWrongDateOrTime = 0;
  const details: ShiftAlertsRunResult['details'] = [];
  let sentLogDirty = false;

  // Lookup process names once for only the active proceso_ids
  const procesoIds = Array.from(new Set(activeRubros.map((r) => r.proceso_id)));
  const { data: procRows } = await supabase
    .from('personal_procesos')
    .select('id, nombre')
    .in('id', procesoIds);
  const procNameMap = new Map<string, string>(
    (procRows || []).map((p: any) => [p.id, p.nombre])
  );

  for (const rubro of activeRubros) {
    const procesoNombre = procNameMap.get(rubro.proceso_id) || rubro.proceso_nombre || 'Proceso de Admisión';

    const { data: staff, error: staffErr } = await supabase
      .from('personal_sorteos')
      .select('id, dni, nombres, email_personal, horario_data')
      .eq('proceso_id', rubro.proceso_id)
      .eq('cargo', rubro.cargo)
      .eq('estado_confirmacion', 'Confirmado')
      .not('horario_data', 'is', null);

    if (staffErr) throw staffErr;
    if (!staff || staff.length === 0) continue;

    // Fetch today's INGRESO marks for this proceso + cargo so we skip people who already arrived
    const { data: todayIngresos } = await supabase
      .from('asistencia')
      .select('dni')
      .eq('proceso_id', rubro.proceso_id)
      .eq('cargo', rubro.cargo)
      .eq('fecha', todayStr)
      .eq('tipo', 'INGRESO');

    const alreadyEnteredDnis = new Set((todayIngresos || []).map((m: any) => String(m.dni).trim()));

    // Pre-fetch directory fallback emails only if anyone is missing email_personal
    const missingEmailDnis = staff
      .filter((s: any) => !s.email_personal || !String(s.email_personal).includes('@'))
      .map((s: any) => s.dni);
    const dirEmailMap = new Map<string, string>();
    if (missingEmailDnis.length > 0) {
      const { data: dirRows } = await supabase
        .from('personal_directorio')
        .select('dni, correo')
        .in('dni', missingEmailDnis);
      (dirRows || []).forEach((d: any) => {
        if (d.correo && String(d.correo).includes('@')) {
          dirEmailMap.set(String(d.dni).trim(), String(d.correo).trim());
        }
      });
    }

    for (const person of staff as any[]) {
      evaluatedPeople++;
      const hd = Array.isArray(person.horario_data) ? person.horario_data : [];

      // STRICT: Find shift(s) strictly matching TODAY (todayStr) and NOT a holiday
      const todayShifts = hd.filter(
        (h: any) => h && h.fecha === todayStr && !h.is_feriado && h.hora_inicio
      );

      if (todayShifts.length === 0) {
        skippedWrongDateOrTime++;
        continue;
      }

      for (const shift of todayShifts) {
        const startMins = parseTimeToMinutes(shift.hora_inicio);
        if (startMins === null) {
          skippedWrongDateOrTime++;
          continue;
        }

        const minutesLeft = startMins - nowMins;
        if (minutesLeft < 1 || minutesLeft > windowMax) {
          skippedWrongDateOrTime++;
          continue;
        }

        const cleanDni = String(person.dni).trim();
        if (alreadyEnteredDnis.has(cleanDni)) {
          skippedAlreadyEntered++;
          continue;
        }

        const sentKey = `${person.id}::${todayStr}::${shift.hora_inicio}`;
        if (sentLog[sentKey]) {
          skippedAlreadyNotified++;
          continue;
        }

        const recipient =
          person.email_personal && String(person.email_personal).includes('@')
            ? String(person.email_personal).trim()
            : dirEmailMap.get(cleanDni) || '';

        if (!recipient) continue;

        if (!dryRun) {
          await transporter.sendMail({
            from: `"Admisión UNSAAC" <${gmailUser}>`,
            to: recipient,
            subject: `Recordatorio (${minutesLeft} min): Inicio de turno - ${rubro.cargo} (${procesoNombre})`,
            text:
              `Estimado(a) ${person.nombres},\n\n` +
              `Le recordamos que en aproximadamente ${minutesLeft} minutos inicia su turno programado de hoy (${todayFmt}).\n\n` +
              `Proceso: ${procesoNombre}\n` +
              `Cargo: ${rubro.cargo}\n` +
              `Horario: ${shift.hora_inicio} - ${shift.hora_fin || ''}${shift.grupo ? ` (${shift.grupo})` : ''}\n\n` +
              `Por favor, acérquese con puntualidad para registrar su ingreso.\n\nAtentamente,\nDirección de Admisión UNSAAC`,
            html: buildShiftReminderHtml({
              nombres: person.nombres,
              cargo: rubro.cargo,
              procesoNombre,
              grupo: shift.grupo || '',
              fechaFmt: todayFmt,
              horaInicio: shift.hora_inicio,
              horaFin: shift.hora_fin || '',
              minutesLeft,
            }),
          });

          sentLog[sentKey] = new Date().toISOString();
          sentLogDirty = true;
        }

        emailsSent++;
        details.push({
          dni: cleanDni,
          nombre: person.nombres,
          email: recipient,
          cargo: rubro.cargo,
          grupo: shift.grupo,
          horaInicio: shift.hora_inicio,
          minutesLeft,
        });
      }
    }
  }

  if (sentLogDirty && !dryRun) {
    await supabase.from('templates').upsert({
      id: SHIFT_ALERTS_SENT_LOG_ID,
      name: 'shift_alerts_sent_log',
      description: 'Registro antiduplicado de alertas de turno enviadas',
      category: 'system_config',
      content: JSON.stringify({ sent: sentLog }),
      last_modified: new Date().toISOString(),
    });
  }

  return {
    success: true,
    nowLima: nowLabel,
    activeRubros: activeRubros.length,
    evaluatedPeople,
    emailsSent,
    skippedAlreadyEntered,
    skippedAlreadyNotified,
    skippedWrongDateOrTime,
    details,
    message: `Revisión completada (${activeRubros.length} rubro(s) activo(s), ${emailsSent} alerta(s) enviada(s)).`,
  };
}
