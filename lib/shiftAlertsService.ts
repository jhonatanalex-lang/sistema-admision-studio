import { supabase } from '../lib/supabaseClient';

export const SHIFT_ALERTS_CONFIG_ID = 'a0000000-0000-0000-0000-000000000002';

export interface RubroAlertSetting {
  proceso_id: string;
  cargo: string;
  proceso_nombre?: string;
  enabled: boolean;
  updated_at: string;
}

export interface ShiftAlertsConfig {
  enabled_rubros: Record<string, RubroAlertSetting>;
  minutes_before: number;
}

export function makeRubroAlertKey(procesoId: string, cargo: string): string {
  return `${procesoId}::${cargo.trim()}`;
}

export async function fetchShiftAlertsConfig(): Promise<ShiftAlertsConfig> {
  try {
    const { data, error } = await supabase
      .from('templates')
      .select('content')
      .eq('id', SHIFT_ALERTS_CONFIG_ID)
      .maybeSingle();

    if (error || !data?.content) {
      return { enabled_rubros: {}, minutes_before: 20 };
    }
    const parsed = typeof data.content === 'string' ? JSON.parse(data.content) : data.content;
    return {
      enabled_rubros: parsed?.enabled_rubros || {},
      minutes_before: typeof parsed?.minutes_before === 'number' ? parsed.minutes_before : 20,
    };
  } catch (err) {
    console.warn('Error loading shift alerts config:', err);
    return { enabled_rubros: {}, minutes_before: 20 };
  }
}

export async function setRubroShiftAlertEnabled(
  procesoId: string,
  cargo: string,
  enabled: boolean,
  procesoNombre?: string
): Promise<ShiftAlertsConfig> {
  const current = await fetchShiftAlertsConfig();
  const key = makeRubroAlertKey(procesoId, cargo);

  const nextEnabledRubros = { ...current.enabled_rubros };
  if (enabled) {
    nextEnabledRubros[key] = {
      proceso_id: procesoId,
      cargo: cargo.trim(),
      proceso_nombre: procesoNombre,
      enabled: true,
      updated_at: new Date().toISOString(),
    };
  } else {
    delete nextEnabledRubros[key];
  }

  const nextConfig: ShiftAlertsConfig = {
    enabled_rubros: nextEnabledRubros,
    minutes_before: current.minutes_before || 20,
  };

  const { error } = await supabase.from('templates').upsert({
    id: SHIFT_ALERTS_CONFIG_ID,
    name: 'shift_alerts_config',
    description: 'Configuración de alertas cron 20 min antes de turno',
    category: 'system_config',
    content: JSON.stringify(nextConfig),
    last_modified: new Date().toISOString(),
  });

  if (error) throw error;
  return nextConfig;
}
