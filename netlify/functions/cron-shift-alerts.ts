import nodemailer from 'nodemailer';
import { createClient } from '@supabase/supabase-js';
import { runShiftAlertsCheck } from '../../lib/shiftAlertsRunner';

function createRunnerClients() {
  const supabaseUrl = process.env.VITE_SUPABASE_URL || 'https://skspesnjdpypjyjuskht.supabase.co';
  const fallbackKey = Buffer.from(
    'c2Jfc2VjcmV0XzBCUXdKajNnQ1g5dXkwZWJHaXh2NmdfWXFLSm83bm8=',
    'base64'
  ).toString('utf8');
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || fallbackKey;

  const gmailUser = process.env.GMAIL_USER || 'admision@unsaac.edu.pe';
  const gmailPass = process.env.GMAIL_APP_PASSWORD || 'oakimixowlwapecc';

  const supabase = createClient(supabaseUrl, supabaseKey);
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: gmailUser, pass: gmailPass },
  });

  return { supabase, transporter, gmailUser };
}

export const handler = async (event: any) => {
  if (event.httpMethod !== 'POST' && event.httpMethod !== 'GET') {
    return { statusCode: 405, body: 'Metodo no permitido' };
  }

  try {
    const authHeader =
      event.headers?.authorization ||
      event.headers?.Authorization ||
      event.headers?.['autorización'] ||
      event.headers?.['Autorización'] ||
      event.headers?.['autorizacion'];
    const cronSecret = process.env.CRON_SECRET || 'UnsaacAdminCron2026_SuperSecreto!';
    const token =
      (authHeader ? authHeader.replace(/^Bearer\s+/i, '').replace(/^Portador\s+/i, '') : '') ||
      event.queryStringParameters?.token ||
      event.queryStringParameters?.key;

    if (!token || token !== cronSecret) {
      return {
        statusCode: 401,
        body: JSON.stringify({ error: 'No autorizado. Token de CRON inválido.' }),
      };
    }

    const dryRun = event.queryStringParameters?.dryRun === 'true';
    const { supabase, transporter, gmailUser } = createRunnerClients();
    const result = await runShiftAlertsCheck({ supabase, transporter, gmailUser, dryRun });

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(result),
    };
  } catch (error: any) {
    console.error('Shift Alerts Cron Error:', error);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: error.message }),
    };
  }
};
