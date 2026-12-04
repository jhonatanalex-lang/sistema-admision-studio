export interface DniLookupResult {
  success: boolean;
  dni: string;
  nombres: string;
  apellidoPaterno: string;
  apellidoMaterno: string;
  nombreCompleto: string;
  codVerifica?: string | number;
  error?: string;
}

/**
 * Queries APIsPERU by 8-digit DNI and formats full name as "PATERNO-MATERNO-NOMBRES".
 */
export async function queryDniFromApisPeru(rawDni: string, tokenOverride?: string): Promise<{ status: number; body: DniLookupResult }> {
  const cleanDni = String(rawDni || '').trim();
  if (!/^\d{8}$/.test(cleanDni)) {
    return {
      status: 400,
      body: {
        success: false,
        dni: cleanDni,
        nombres: '',
        apellidoPaterno: '',
        apellidoMaterno: '',
        nombreCompleto: '',
        error: 'El DNI debe contener exactamente 8 dígitos numéricos.'
      }
    };
  }

  const token = (tokenOverride || process.env.APISPERU_TOKEN || '').trim();
  if (!token) {
    return {
      status: 500,
      body: {
        success: false,
        dni: cleanDni,
        nombres: '',
        apellidoPaterno: '',
        apellidoMaterno: '',
        nombreCompleto: '',
        error: 'APISPERU_TOKEN no está configurado en el servidor.'
      }
    };
  }

  const url = `https://dniruc.apisperu.com/api/v1/dni/${cleanDni}?token=${encodeURIComponent(token)}`;
  const response = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(8000)
  });

  const data: any = await response.json().catch(() => null);
  if (!response.ok || !data || data.success === false || (!data.nombres && !data.apellidoPaterno)) {
    const errMsg = data?.message || (response.status === 404 ? `No se encontraron datos para el DNI ${cleanDni}.` : `No se encontró información para el DNI ${cleanDni} (HTTP ${response.status}).`);
    return {
      status: response.status === 200 ? 404 : response.status,
      body: {
        success: false,
        dni: cleanDni,
        nombres: '',
        apellidoPaterno: '',
        apellidoMaterno: '',
        nombreCompleto: '',
        error: errMsg
      }
    };
  }

  const apellidoPaterno = String(data.apellidoPaterno || '').trim().toUpperCase();
  const apellidoMaterno = String(data.apellidoMaterno || '').trim().toUpperCase();
  const nombres = String(data.nombres || '').trim().toUpperCase();
  const nombreCompleto = [apellidoPaterno, apellidoMaterno, nombres].filter(Boolean).join('-');

  return {
    status: 200,
    body: {
      success: true,
      dni: cleanDni,
      nombres,
      apellidoPaterno,
      apellidoMaterno,
      nombreCompleto,
      codVerifica: data.codVerifica
    }
  };
}
