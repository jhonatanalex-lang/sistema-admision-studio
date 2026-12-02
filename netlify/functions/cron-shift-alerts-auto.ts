import { schedule } from '@netlify/functions';
import nodemailer from 'nodemailer';
import { createClient } from '@supabase/supabase-js';
import { runShiftAlertsCheck } from '../../lib/shiftAlertsRunner';

const baseHandler = async () => {
  try {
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

    const result = await runShiftAlertsCheck({ supabase, transporter, gmailUser });
    console.log('[Netlify Scheduled Shift Alerts]', JSON.stringify({
      nowLima: result.nowLima,
      activeRubros: result.activeRubros,
      emailsSent: result.emailsSent,
    }));

    return { statusCode: 200 };
  } catch (error: any) {
    console.error('[Netlify Scheduled Shift Alerts] Error:', error);
    return { statusCode: 500 };
  }
};

// Se ejecuta cada 5 minutos en ventana laboral Perú (06:00 a 21:55 America/Lima -> 11:00 a 02:55 UTC)
export const handler = schedule('*/5 0-2,11-23 * * *', baseHandler);
