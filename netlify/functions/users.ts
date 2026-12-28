import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || "https://emxzawrphiwpxkxnjhsq.supabase.co";
const SERVICE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  Buffer.from('c2Jfc2VjcmV0X1RfcjJ0V1hnUFUzcEl2Uk4xYkl5dndfT0hLdXhWNEk=', 'base64').toString('utf8');

const adminSupabase = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

export const handler = async (event: any) => {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Content-Type': 'application/json'
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }

  try {
    // 1. GET: List users
    if (event.httpMethod === 'GET') {
      const { data, error } = await adminSupabase
        .from('usuarios')
        .select('*')
        .order('name', { ascending: true });

      if (error) throw error;
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify(data || [])
      };
    }

    // 2. POST: Create user or update-password action
    if (event.httpMethod === 'POST') {
      const body = JSON.parse(event.body || '{}');

      if (body.action === 'update-password') {
        const { user_id, password } = body;
        if (!user_id || !password) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: 'Faltan parámetros' }) };
        }
        await adminSupabase.auth.admin.updateUserById(user_id, { password });
        await adminSupabase.from('usuarios').update({ password }).eq('id', user_id);
        return { statusCode: 200, headers, body: JSON.stringify({ success: true }) };
      }

      // Create new user
      const { dni, password, name, role, permissions } = body;
      if (!dni || !password || !name || !role) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: 'Faltan datos obligatorios' }) };
      }

      const email = `${dni}@admin.unsaac.pe`;
      const { data: authData, error: authError } = await adminSupabase.auth.admin.createUser({
        email,
        password,
        email_confirm: true
      });

      if (authError) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: authError.message }) };
      }

      const userId = authData.user.id;
      const { error: dbError } = await adminSupabase.from('usuarios').insert([{
        id: userId,
        dni,
        password,
        name,
        role,
        permissions: permissions || null
      }]);

      if (dbError) {
        await adminSupabase.auth.admin.deleteUser(userId);
        return { statusCode: 400, headers, body: JSON.stringify({ error: dbError.message }) };
      }

      return { statusCode: 200, headers, body: JSON.stringify({ success: true, userId }) };
    }

    // 3. PUT: Update user (full profile or archive toggle)
    if (event.httpMethod === 'PUT') {
      const { id, dni, name, role, permissions, archivado, archivado_at, archivado_motivo } = JSON.parse(event.body || '{}');
      if (!id) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: 'ID requerido' }) };
      }

      const updateData: Record<string, any> = {};
      if (dni !== undefined) updateData.dni = String(dni).trim();
      if (name !== undefined) updateData.name = String(name).trim();
      if (role !== undefined) {
        updateData.role = role;
        updateData.permissions = role === 'Operador' ? permissions : null;
      }
      if (typeof archivado === 'boolean') {
        updateData.archivado = archivado;
        updateData.archivado_at = archivado_at ?? (archivado ? new Date().toISOString() : null);
        updateData.archivado_motivo = archivado ? (archivado_motivo || null) : null;
      }

      if (Object.keys(updateData).length === 0) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: 'No hay campos para actualizar' }) };
      }

      const { error } = await adminSupabase.from('usuarios').update(updateData).eq('id', id);

      if (error) throw error;
      return { statusCode: 200, headers, body: JSON.stringify({ success: true }) };
    }

    // 4. DELETE: Delete user
    if (event.httpMethod === 'DELETE') {
      const { id } = JSON.parse(event.body || '{}');
      if (!id) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: 'ID requerido' }) };
      }

      await adminSupabase.from('usuarios').delete().eq('id', id);
      try {
        await adminSupabase.auth.admin.deleteUser(id);
      } catch (e) {}

      return { statusCode: 200, headers, body: JSON.stringify({ success: true }) };
    }

    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Método no permitido' }) };
  } catch (err: any) {
    console.error('Users Netlify Function Error:', err);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: err.message || 'Error en servidor' })
    };
  }
};
