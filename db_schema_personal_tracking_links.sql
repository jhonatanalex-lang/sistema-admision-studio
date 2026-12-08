-- Tabla para enlaces públicos de solo lectura (seguimiento por rubro/cargo)
CREATE TABLE IF NOT EXISTS public.personal_tracking_links (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    token text NOT NULL UNIQUE,
    proceso_id uuid NOT NULL REFERENCES public.personal_procesos(id) ON DELETE CASCADE,
    cargos text[] NOT NULL DEFAULT '{}',
    titulo text,
    activo boolean NOT NULL DEFAULT true,
    expires_at timestamp with time zone,
    created_by text,
    created_at timestamp with time zone DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_personal_tracking_links_token ON public.personal_tracking_links(token);
CREATE INDEX IF NOT EXISTS idx_personal_tracking_links_proceso ON public.personal_tracking_links(proceso_id);

ALTER TABLE public.personal_tracking_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Tracking links view access" ON public.personal_tracking_links;
CREATE POLICY "Tracking links view access" ON public.personal_tracking_links
    FOR SELECT TO authenticated, anon USING (true);

DROP POLICY IF EXISTS "Tracking links write access" ON public.personal_tracking_links;
CREATE POLICY "Tracking links write access" ON public.personal_tracking_links
    FOR ALL TO authenticated, anon USING (true) WITH CHECK (true);
