import { queryDniFromApisPeru } from '../../lib/dniLookup';

export const handler = async (event: any) => {
  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, body: JSON.stringify({ success: false, error: 'Method Not Allowed' }) };
  }

  try {
    const rawPath = String(event.path || '');
    const match = rawPath.match(/\/(\d{8})(?:\/)?$/);
    const dni = match ? match[1] : String(event.queryStringParameters?.dni || '').trim();
    const result = await queryDniFromApisPeru(dni);

    return {
      statusCode: result.status,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(result.body)
    };
  } catch (err: any) {
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ success: false, error: err?.message || 'Error consultando servicio DNI.' })
    };
  }
};
