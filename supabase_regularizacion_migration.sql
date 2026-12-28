-- ============================================================================
-- MIGRACIÓN: Regularización de Información y Documentos (UNSAAC Admisión)
-- Compatible 100% con AdmisionApp (Android) — Contrato Regularización Firma
-- ============================================================================

-- 1. Tabla principal de atenciones (fuente para Planilla Consolidada Final)
CREATE TABLE IF NOT EXISTS public.regularizacion_ingresantes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz DEFAULT now(),
    participante_id text,
    dni text NOT NULL,
    nombres_apellidos text NOT NULL,
    carrera text,
    modalidad text,
    semestre text,
    anio text,
    -- Datos personales actualizados y documentos
    datos_actualizados jsonb DEFAULT '{}'::jsonb,
    documentos_entregados jsonb DEFAULT '[]'::jsonb,
    -- Detección de ingresos previos (2.°, 3.°, etc.)
    ingresos_previos jsonb DEFAULT '[]'::jsonb,
    numero_ingreso int DEFAULT 1,
    anula_ingresos_previos boolean DEFAULT false,
    observacion_anulacion text,
    -- Biometría y constancia
    firma_url text,
    huella_url text,
    ticket_impreso boolean DEFAULT false,
    -- Auditoría de ventanilla
    station_id text,
    operador_dni text,
    operador_nombre text,
    estado text DEFAULT 'En Proceso' -- 'En Proceso', 'Completado', 'Anulado'
);

CREATE INDEX IF NOT EXISTS idx_reg_ing_dni ON public.regularizacion_ingresantes(dni);
CREATE INDEX IF NOT EXISTS idx_reg_ing_fecha ON public.regularizacion_ingresantes(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reg_ing_station ON public.regularizacion_ingresantes(station_id, created_at DESC);

-- 2. Tabla de cola en tiempo real PC <-> Celular Android (AdmisionApp)
CREATE TABLE IF NOT EXISTS public.regularizacion_firma_cola (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),
    station_id text NOT NULL,               -- Ej: "MESA-01"
    regularizacion_id uuid REFERENCES public.regularizacion_ingresantes(id) ON DELETE CASCADE,
    dni text NOT NULL,
    nombres_apellidos text NOT NULL,
    carrera text,
    modalidad text,
    semestre text,
    documentos_resumen text,                -- Texto breve o lista separada por " • "
    aviso_ingresos_previos text,            -- Null si es 1er ingreso
    status text NOT NULL DEFAULT 'pendiente', -- 'pendiente' | 'firmado' | 'cancelado'
    firma_url text,
    firmado_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_firma_cola_station_status
    ON public.regularizacion_firma_cola(station_id, status, created_at DESC);

-- Trigger automático para updated_at en regularizacion_firma_cola
CREATE OR REPLACE FUNCTION public.set_regularizacion_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_firma_cola_updated_at ON public.regularizacion_firma_cola;
CREATE TRIGGER trg_firma_cola_updated_at
    BEFORE UPDATE ON public.regularizacion_firma_cola
    FOR EACH ROW
    EXECUTE FUNCTION public.set_regularizacion_updated_at();

-- 3. Tabla de estaciones / ventanillas (Bloqueo anti-colisión PC y Celular)
CREATE TABLE IF NOT EXISTS public.regularizacion_estaciones (
    station_id text PRIMARY KEY,            -- Ej: "MESA-01" .. "MESA-15"
    pc_instance_id text,
    pc_label text,
    operador_dni text,
    operador_nombre text,
    pc_heartbeat_at timestamptz,
    mobile_device_id text,
    mobile_label text,
    mobile_heartbeat_at timestamptz,
    qr_bloqueado boolean DEFAULT false,
    updated_at timestamptz DEFAULT now()
);

-- 4. Tabla de configuración centralizada (Requisitos por modalidad y parámetros — Solo Admin)
CREATE TABLE IF NOT EXISTS public.regularizacion_config (
    id text PRIMARY KEY DEFAULT 'default',
    updated_at timestamptz DEFAULT now(),
    updated_by text,
    requisitos_generales jsonb DEFAULT '[
      {"id":"dni_copia","nombre":"Copia de DNI vigente (ambas caras)","obligatorio":true},
      {"id":"certificado_estudios","nombre":"Certificado de Estudios Secundarios original / CLA","obligatorio":true},
      {"id":"partida_nacimiento","nombre":"Partida de Nacimiento original","obligatorio":true},
      {"id":"recibo_pago","nombre":"Voucher / Recibo de pago por derecho de regularización","obligatorio":true},
      {"id":"fotografia","nombre":"Fotografía tamaño carné (fondo blanco)","obligatorio":false},
      {"id":"declaracion_jurada","nombre":"Declaración Jurada / Documentos específicos de modalidad","obligatorio":false}
    ]'::jsonb,
    requisitos_por_modalidad jsonb DEFAULT '{}'::jsonb,
    parametros jsonb DEFAULT '{
      "exigir_padron_pagos": false,
      "exigir_todos_requisitos": true,
      "proceso_activo": "",
      "cantidad_mesas": 12,
      "texto_conformidad_ticket": "El ingresante declara conformidad con sus datos personales verificados y documentos entregados en la Dirección de Admisión UNSAAC."
    }'::jsonb
);

INSERT INTO public.regularizacion_config (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;

-- 5. Tabla de padrón de ingresantes habilitados (que realizaron su pago — Solo Admin)
CREATE TABLE IF NOT EXISTS public.regularizacion_habilitados (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz DEFAULT now(),
    dni text NOT NULL,
    nombre text,
    recibo_pago text,
    monto text,
    fecha_pago text,
    proceso text,
    modalidad text,
    observacion text,
    habilitado boolean DEFAULT true,
    cargado_por text
);

CREATE INDEX IF NOT EXISTS idx_reg_hab_dni ON public.regularizacion_habilitados(dni);
CREATE INDEX IF NOT EXISTS idx_reg_hab_proceso_dni ON public.regularizacion_habilitados(proceso, dni);

-- 6. Habilitar RLS con políticas para la consola (anon / authenticated)
ALTER TABLE public.regularizacion_ingresantes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.regularizacion_firma_cola ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.regularizacion_estaciones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.regularizacion_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.regularizacion_habilitados ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    tbl text;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'regularizacion_ingresantes',
        'regularizacion_firma_cola',
        'regularizacion_estaciones',
        'regularizacion_config',
        'regularizacion_habilitados'
    ]
    LOOP
        EXECUTE format('GRANT ALL ON TABLE public.%I TO anon, authenticated, service_role', tbl);
        EXECUTE format('DROP POLICY IF EXISTS "allow_all_%s" ON public.%I', tbl, tbl);
        EXECUTE format('CREATE POLICY "allow_all_%s" ON public.%I FOR ALL TO anon, authenticated USING (true) WITH CHECK (true)', tbl, tbl);
    END LOOP;
END $$;

-- 7. Bucket público documentos y políticas (protegido contra rollback si el rol no es dueño de storage.objects)
DO $$
BEGIN
    INSERT INTO storage.buckets (id, name, public)
    VALUES ('documentos', 'documentos', true)
    ON CONFLICT (id) DO NOTHING;

    DROP POLICY IF EXISTS "allow_public_read_regularizacion_docs" ON storage.objects;
    CREATE POLICY "allow_public_read_regularizacion_docs"
    ON storage.objects FOR SELECT TO anon, authenticated
    USING (bucket_id = 'documentos');

    DROP POLICY IF EXISTS "allow_upload_regularizacion_docs" ON storage.objects;
    CREATE POLICY "allow_upload_regularizacion_docs"
    ON storage.objects FOR INSERT TO anon, authenticated
    WITH CHECK (bucket_id = 'documentos');

    DROP POLICY IF EXISTS "allow_update_regularizacion_docs" ON storage.objects;
    CREATE POLICY "allow_update_regularizacion_docs"
    ON storage.objects FOR UPDATE TO anon, authenticated
    USING (bucket_id = 'documentos') WITH CHECK (bucket_id = 'documentos');
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Políticas de storage.objects omitidas (bucket documentos ya existe): %', SQLERRM;
END $$;

-- 8. Activar Realtime en regularizacion_firma_cola y regularizacion_estaciones
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'regularizacion_firma_cola'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.regularizacion_firma_cola;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'regularizacion_estaciones'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.regularizacion_estaciones;
    END IF;
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Realtime publication notice: %', SQLERRM;
END $$;

-- 9. Columnas opcionales en participantes para tipo de documento (DNI/CE/Pasaporte), ubigeo de domicilio y código de matrícula
ALTER TABLE public.participantes ADD COLUMN IF NOT EXISTS tipo_documento text;
ALTER TABLE public.participantes ADD COLUMN IF NOT EXISTS ubigeo_domicilio text;
ALTER TABLE public.participantes ADD COLUMN IF NOT EXISTS codigo_matricula text;

-- 10. Columnas de Supervisión Física de Documentos y Posta de Turnos en regularizacion_ingresantes
ALTER TABLE public.regularizacion_ingresantes ADD COLUMN IF NOT EXISTS supervision_estado text DEFAULT 'PENDIENTE';
ALTER TABLE public.regularizacion_ingresantes ADD COLUMN IF NOT EXISTS supervision_observacion text;
ALTER TABLE public.regularizacion_ingresantes ADD COLUMN IF NOT EXISTS supervision_docs_observados jsonb DEFAULT '[]'::jsonb;
ALTER TABLE public.regularizacion_ingresantes ADD COLUMN IF NOT EXISTS supervision_por text;
ALTER TABLE public.regularizacion_ingresantes ADD COLUMN IF NOT EXISTS supervision_at timestamptz;
ALTER TABLE public.regularizacion_ingresantes ADD COLUMN IF NOT EXISTS ubicacion_fisica text;
ALTER TABLE public.regularizacion_ingresantes ADD COLUMN IF NOT EXISTS seguimiento_llamadas jsonb DEFAULT '[]'::jsonb;
CREATE INDEX IF NOT EXISTS idx_reg_ing_sup_estado ON public.regularizacion_ingresantes(supervision_estado, created_at DESC);

-- 11. Recargar caché de esquema de PostgREST inmediatamente
NOTIFY pgrst, 'reload schema';

-- 11. Verificación visual: debe mostrar las 5 tablas creadas
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public' AND table_name LIKE 'regularizacion_%'
ORDER BY table_name;

