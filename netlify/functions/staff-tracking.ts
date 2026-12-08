import { createClient } from '@supabase/supabase-js';

export const handler = async (event: any) => {
  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  try {
    const token = String(event.queryStringParameters?.token || '').trim();
    if (!token) {
      return { statusCode: 400, body: JSON.stringify({ error: 'Token requerido.' }) };
    }

    const supabaseUrl = process.env.VITE_SUPABASE_URL || 'https://skspesnjdpypjyjuskht.supabase.co';
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY || '';
    if (!serviceKey) {
      return { statusCode: 500, body: JSON.stringify({ error: 'Configuración de servidor incompleta.' }) };
    }

    const supabase = createClient(supabaseUrl, serviceKey);

    const { data: link, error: linkErr } = await supabase
      .from('personal_tracking_links')
      .select('id, token, proceso_id, cargos, titulo, activo, expires_at, created_at')
      .eq('token', token)
      .maybeSingle();

    if (linkErr) {
      return { statusCode: 500, body: JSON.stringify({ error: linkErr.message }) };
    }

    if (!link) {
      return { statusCode: 404, body: JSON.stringify({ error: 'Enlace de seguimiento no encontrado.' }) };
    }

    if (!link.activo) {
      return { statusCode: 410, body: JSON.stringify({ error: 'Este enlace fue desactivado por el administrador.' }) };
    }

    if (link.expires_at && new Date(link.expires_at).getTime() < Date.now()) {
      return { statusCode: 410, body: JSON.stringify({ error: 'Este enlace ha expirado.' }) };
    }

    const allowedCargos: string[] = Array.isArray(link.cargos) ? link.cargos : [];

    const [{ data: proceso }, { data: necesidades }, { data: sorteos, error: sortErr }] = await Promise.all([
      supabase.from('personal_procesos').select('id, nombre').eq('id', link.proceso_id).maybeSingle(),
      supabase.from('personal_necesidades').select('cargo, cantidad_requerida').eq('proceso_id', link.proceso_id),
      supabase
        .from('personal_sorteos')
        .select('id, dni, nombres, cargo, condicion_sorteo, email_personal, telefono, estado_confirmacion, notificado, fecha_limite_confirmacion, motivo_rechazo')
        .eq('proceso_id', link.proceso_id)
        .in('cargo', allowedCargos.length > 0 ? allowedCargos : ['__NONE__'])
        .order('nombres', { ascending: true })
    ]);

    if (sortErr) {
      return { statusCode: 500, body: JSON.stringify({ error: sortErr.message }) };
    }

    const filteredNec = (necesidades || []).filter((n: any) => allowedCargos.includes(n.cargo));

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        titulo: link.titulo || null,
        proceso: proceso || { id: link.proceso_id, nombre: 'Proceso de Admisión' },
        cargos: allowedCargos,
        expires_at: link.expires_at,
        necesidades: filteredNec,
        personal: sorteos || []
      })
    };
  } catch (err: any) {
    console.error('staff-tracking error:', err);
    return { statusCode: 500, body: JSON.stringify({ error: err?.message || 'Error interno del servidor' }) };
  }
};
