import React, { useState, useEffect, useMemo } from 'react';
import { supabase } from '../lib/supabaseClient';
import { User } from '../types';
import { DataImport } from '../components/DataImport';
import { DEFAULT_OFFICIAL_TEMPLATES } from '../lib/defaultTemplates';
import {
  getAllUsers,
  createAdminUser,
  updateAdminUser,
  setAdminUserArchived,
  deleteAdminUser,
  updateAdminUserPassword,
  AdminUserItem,
} from '../lib/usersApi';
import { logSecurityAction } from '../lib/auditLogger';

interface PermissionItem {
  id: string;
  label: string;
  group: 'admision' | 'tramite' | 'control' | 'gestion';
}

const AVAILABLE_PERMISSIONS: PermissionItem[] = [
  // Admisión y Regularización
  { id: 'view_regularizacion', label: 'Regularización de Información y Documentos', group: 'admision' },
  { id: 'view_busqueda', label: 'Búsqueda de Estudiante', group: 'admision' },
  { id: 'view_adjudicaciones', label: 'Adjudicaciones', group: 'admision' },
  { id: 'view_pre_review', label: 'Pre-revisión de Postulantes', group: 'admision' },
  { id: 'view_cuadro_vacantes', label: 'Cuadro de Vacantes', group: 'admision' },
  { id: 'view_vacancy_evolution', label: 'Evolución de Vacantes', group: 'admision' },
  { id: 'view_control_ingreso', label: 'Control de Ingreso (Simulacro / Kiosko)', group: 'admision' },
  { id: 'view_reporte_ingresantes', label: 'Reporte Oficial de Ingresantes', group: 'admision' },
  // Trámite Documentario
  { id: 'view_expedientes', label: 'Expedientes (Entrantes/Salida)', group: 'tramite' },
  { id: 'view_transferencias', label: 'Transferencias y Devoluciones', group: 'tramite' },
  { id: 'view_renuncias', label: 'Trámite de Renuncias', group: 'tramite' },
  { id: 'view_reserva', label: 'Reserva de Vacantes', group: 'tramite' },
  { id: 'view_plantillas', label: 'Gestión de Plantillas', group: 'tramite' },
  { id: 'view_resoluciones', label: 'Resoluciones', group: 'tramite' },
  { id: 'view_actas', label: 'Actas de Sesión', group: 'tramite' },
  // Control, Asistencia y Logística
  { id: 'view_asistencia', label: 'Control de Asistencia', group: 'control' },
  { id: 'view_personal', label: 'Gestión de Personal', group: 'control' },
  { id: 'manage_sorteo_asistencia', label: 'Personal Sorteado: Reportes y Regularización', group: 'control' },
  { id: 'view_prestamos', label: 'Préstamo de Bienes', group: 'control' },
  { id: 'view_agenda', label: 'Agenda de Eventos', group: 'control' },
  { id: 'view_charlas_colegios', label: 'Charlas y Citas de Colegios', group: 'control' },
  // Gestión y Administración
  { id: 'view_orientacion', label: 'Marketing y Prospectos', group: 'gestion' },
  { id: 'view_presupuesto', label: 'Presupuesto de Examen', group: 'gestion' },
  { id: 'upload_csv', label: 'Cargar Archivos CSV / Padrones', group: 'gestion' },
  { id: 'view_auditoria', label: 'Auditoría y Logs', group: 'gestion' },
];

const PERMISSION_GROUPS: Array<{ id: PermissionItem['group']; title: string; icon: string }> = [
  { id: 'admision', title: 'Admisión y Regularización', icon: 'how_to_reg' },
  { id: 'tramite', title: 'Trámite Documentario', icon: 'folder_open' },
  { id: 'control', title: 'Control, Asistencia y Logística', icon: 'badge' },
  { id: 'gestion', title: 'Gestión, Padrones y Auditoría', icon: 'analytics' },
];

const PERMISSION_PRESETS: Array<{ label: string; icon: string; perms: string[] }> = [
  {
    label: 'Regularización',
    icon: 'how_to_reg',
    perms: ['view_regularizacion', 'view_busqueda'],
  },
  {
    label: 'Mesa de Partes',
    icon: 'inbox',
    perms: ['view_expedientes', 'view_busqueda', 'view_plantillas', 'view_resoluciones'],
  },
  {
    label: 'Adjudicación / Kiosko',
    icon: 'gavel',
    perms: ['view_adjudicaciones', 'view_control_ingreso', 'view_pre_review', 'view_cuadro_vacantes'],
  },
];

const ARCHIVE_REASON_PRESETS = [
  'Fin de turno Regularización 2027-I',
  'Fin de contrato / apoyo temporal',
  'Cambio de área u oficina',
  'Inactivo temporalmente',
];

const PERM_LABEL_MAP = new Map(AVAILABLE_PERMISSIONS.map((p) => [p.id, p.label]));

const SQL_ARCHIVE_MIGRATION = `-- Habilitar archivo seguro de usuarios (conserva historial de asistencia y regularizaciones)
ALTER TABLE public.usuarios ADD COLUMN IF NOT EXISTS archivado boolean DEFAULT false;
ALTER TABLE public.usuarios ADD COLUMN IF NOT EXISTS archivado_at timestamptz;
ALTER TABLE public.usuarios ADD COLUMN IF NOT EXISTS archivado_motivo text;
CREATE INDEX IF NOT EXISTS idx_usuarios_archivado ON public.usuarios(archivado);
NOTIFY pgrst, 'reload schema';`;

export const Settings: React.FC<{
  user: User;
  notify?: (msg: string, type?: 'success' | 'error' | 'warning') => void;
}> = ({ user, notify }) => {
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [loading, setLoading] = useState(true);

  // Filtros y pestaña Activos / Archivados
  const [statusTab, setStatusTab] = useState<'activos' | 'archivados'>('activos');
  const [roleFilter, setRoleFilter] = useState<'Todos' | 'Administrador' | 'Director' | 'Operador'>('Todos');
  const [userSearch, setUserSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Modal Crear / Editar Usuario
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [dbError, setDbError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [dni, setDni] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [lookingUpDni, setLookingUpDni] = useState(false);
  const [role, setRole] = useState<'Administrador' | 'Director' | 'Operador'>('Operador');
  const [permissions, setPermissions] = useState<string[]>([]);

  // Modal Archivar (individual o lote)
  const [archiveTargets, setArchiveTargets] = useState<AdminUserItem[]>([]);
  const [archiveReason, setArchiveReason] = useState('');
  const [isArchiving, setIsArchiving] = useState(false);
  const [missingArchiveColWarn, setMissingArchiveColWarn] = useState(false);

  // Modal Mi Contraseña (Admin y no-Admin)
  const [isOwnPwModalOpen, setIsOwnPwModalOpen] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  // Acordeón Herramientas Técnicas / SQL
  const [showTechTools, setShowTechTools] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);

  useEffect(() => {
    if (user.role === 'Administrador') {
      fetchUsers();
    }
  }, [user.role]);

  const isCurrentUser = (u: AdminUserItem) =>
    u.id === user.id || (Boolean(user.dni) && u.dni?.trim() === user.dni?.trim());

  const fetchUsers = async () => {
    try {
      setLoading(true);
      const data = await getAllUsers();
      setUsers(data || []);
      setSelectedIds([]);
    } catch (err: any) {
      console.error('Error fetching users:', err);
      notify?.(`Error al cargar usuarios: ${err.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  // Contadores y listas filtradas
  const activeUsersCount = useMemo(() => users.filter((u) => !u.archivado).length, [users]);
  const archivedUsersCount = useMemo(() => users.filter((u) => Boolean(u.archivado)).length, [users]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return users.filter((u) => {
      const isArch = Boolean(u.archivado);
      if (statusTab === 'activos' && isArch) return false;
      if (statusTab === 'archivados' && !isArch) return false;
      if (roleFilter !== 'Todos' && u.role !== roleFilter) return false;
      if (!q) return true;
      const permMatch = (u.permissions || []).some((p) =>
        (PERM_LABEL_MAP.get(p) || p).toLowerCase().includes(q)
      );
      return (
        (u.name || '').toLowerCase().includes(q) ||
        (u.dni || '').toLowerCase().includes(q) ||
        (u.role || '').toLowerCase().includes(q) ||
        (u.archivado_motivo || '').toLowerCase().includes(q) ||
        permMatch
      );
    });
  }, [users, statusTab, roleFilter, userSearch]);

  // Detectar si el DNI tipeado al crear ya existe (activo o archivado)
  const existingByTypedDni = useMemo(() => {
    if (editingId) return null;
    const clean = dni.trim();
    if (clean.length < 7) return null;
    return users.find((u) => (u.dni || '').trim() === clean) || null;
  }, [editingId, dni, users]);

  const handleLookupNameByDni = async () => {
    const clean = dni.trim();
    if (clean.length < 8) {
      notify?.('Ingrese un DNI de 8 dígitos para buscar.', 'warning');
      return;
    }
    setLookingUpDni(true);
    try {
      // 1. Buscar primero en personal_directorio
      const { data: staff } = await supabase
        .from('personal_directorio')
        .select('nombres, apellidos, nombre_completo')
        .eq('dni', clean)
        .limit(1);

      if (staff && staff[0]) {
        const s: any = staff[0];
        const full =
          s.nombre_completo ||
          [s.apellidos, s.nombres].filter(Boolean).join(' ').trim();
        if (full) {
          setName(full.toUpperCase());
          notify?.('Nombre autocompletado desde el directorio de personal.', 'success');
          return;
        }
      }

      // 2. Fallback en participantes
      const { data: part } = await supabase
        .from('participantes')
        .select('NOMBRE')
        .eq('CODPOSTULANTE', clean)
        .limit(1);
      if (part && part[0]?.NOMBRE) {
        setName(String(part[0].NOMBRE).replace(/-/g, ' ').trim().toUpperCase());
        notify?.('Nombre encontrado en el padrón histórico.', 'success');
        return;
      }

      notify?.('No se encontró ese DNI en los registros locales. Puede escribir el nombre manualmente.', 'warning');
    } catch {
      notify?.('No se pudo consultar el DNI. Escriba el nombre manualmente.', 'warning');
    } finally {
      setLookingUpDni(false);
    }
  };

  const generateQuickPassword = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    let out = 'Adm';
    for (let i = 0; i < 5; i++) {
      out += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    setPassword(out);
    setShowPassword(true);
  };

  const handleChangeOwnPassword = async () => {
    if (!newPassword || !confirmPassword) {
      notify?.('Por favor complete ambos campos.', 'warning');
      return;
    }
    if (newPassword.trim().length < 4) {
      notify?.('La contraseña debe tener al menos 4 caracteres.', 'warning');
      return;
    }
    if (newPassword !== confirmPassword) {
      notify?.('Las contraseñas no coinciden.', 'error');
      return;
    }
    setIsChangingPassword(true);
    try {
      const res = await updateAdminUserPassword(user.id, newPassword.trim());
      if (!res.success) {
        throw new Error(res.error || 'Error al actualizar contraseña.');
      }
      notify?.('Contraseña actualizada exitosamente.', 'success');
      setNewPassword('');
      setConfirmPassword('');
      setIsOwnPwModalOpen(false);
    } catch (err: any) {
      notify?.(`Error al cambiar contraseña: ${err.message}`, 'error');
    } finally {
      setIsChangingPassword(false);
    }
  };

  const handleSaveUser = async () => {
    if (!dni.trim() || !name.trim() || (!editingId && !password.trim())) {
      notify?.('Por favor complete todos los campos obligatorios.', 'warning');
      return;
    }
    if (!editingId && existingByTypedDni) {
      notify?.(
        existingByTypedDni.archivado
          ? 'Ese DNI ya existe en Archivados. Use el botón "Reactivar cuenta existente" para conservar su historial.'
          : 'Ya existe un usuario activo con ese DNI.',
        'warning'
      );
      return;
    }

    setIsSubmitting(true);
    setDbError(null);
    try {
      if (editingId) {
        const editingSelf = editingId === user.id;
        const safeRole = editingSelf ? 'Administrador' : role;
        const updateRes = await updateAdminUser(editingId, {
          dni: dni.trim(),
          name: name.trim(),
          role: safeRole,
          permissions: safeRole === 'Operador' ? permissions : null,
        });

        if (!updateRes.success) {
          throw new Error(updateRes.error || 'Error al actualizar usuario.');
        }

        if (password.trim()) {
          const pwRes = await updateAdminUserPassword(editingId, password.trim());
          if (!pwRes.success) {
            throw new Error(pwRes.error || 'Error al actualizar contraseña.');
          }
        }

        try {
          await logSecurityAction(
            'Actualizó perfil y permisos',
            name.trim(),
            `Rol: ${safeRole}, DNI: ${dni.trim()}${password.trim() ? ' (con cambio de clave)' : ''}`
          );
        } catch {}
      } else {
        const createRes = await createAdminUser({
          dni: dni.trim(),
          password: password.trim(),
          name: name.trim(),
          role,
          permissions: role === 'Operador' ? permissions : null,
        });

        if (!createRes.success) {
          throw new Error(createRes.error || 'Error al crear usuario.');
        }

        try {
          await logSecurityAction('Creó nuevo operador/usuario', name.trim(), `Rol: ${role}, DNI: ${dni.trim()}`);
        } catch {}
      }

      setIsModalOpen(false);
      resetForm();
      fetchUsers();
      notify?.('Usuario guardado exitosamente.', 'success');
    } catch (err: any) {
      if (err.message?.includes('permissions') || err.code === 'PGRST204') {
        setDbError('Falta alguna columna en la tabla "usuarios". Revise el script SQL en Herramientas Técnicas.');
        notify?.('Error de base de datos. Revisa el mensaje en el formulario.', 'error');
      } else {
        notify?.(`Error al guardar usuario: ${err.message}`, 'error');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmArchive = async () => {
    if (archiveTargets.length === 0) return;
    setIsArchiving(true);
    try {
      let okCount = 0;
      for (const target of archiveTargets) {
        if (isCurrentUser(target)) continue;
        const res = await setAdminUserArchived(target.id, true, archiveReason);
        if (!res.success) {
          if (/archivado|column|schema|42703|PGRST204/i.test(res.error || '')) {
            setMissingArchiveColWarn(true);
            throw new Error(
              'Faltan las columnas de archivo en la tabla usuarios. Ejecute las 5 líneas SQL en Supabase (ver alerta arriba).'
            );
          }
          throw new Error(res.error || `Error archivando a ${target.name}`);
        }
        okCount++;
        try {
          await logSecurityAction(
            'Archivó usuario del sistema',
            target.name,
            `DNI: ${target.dni}${archiveReason.trim() ? ` • Motivo: ${archiveReason.trim()}` : ''}`
          );
        } catch {}
      }

      setArchiveTargets([]);
      setArchiveReason('');
      setSelectedIds([]);
      await fetchUsers();
      notify?.(
        okCount === 1
          ? 'Usuario archivado. Su historial y asistencias se conservan intactos.'
          : `${okCount} usuarios archivados correctamente (conservando todo su historial).`,
        'success'
      );
    } catch (err: any) {
      notify?.(err.message || 'Error al archivar usuario.', 'error');
    } finally {
      setIsArchiving(false);
    }
  };

  const handleReactivateUsers = async (targets: AdminUserItem[]) => {
    if (targets.length === 0) return;
    setIsArchiving(true);
    try {
      let okCount = 0;
      for (const t of targets) {
        const res = await setAdminUserArchived(t.id, false, null);
        if (!res.success) throw new Error(res.error || `Error reactivando a ${t.name}`);
        okCount++;
        try {
          await logSecurityAction('Reactivó usuario archivado', t.name, `DNI: ${t.dni}`);
        } catch {}
      }
      setSelectedIds([]);
      await fetchUsers();
      notify?.(
        okCount === 1
          ? `${targets[0].name} reactivado. Ya puede volver a ingresar con su DNI.`
          : `${okCount} usuarios reactivados correctamente.`,
        'success'
      );
    } catch (err: any) {
      notify?.(err.message || 'Error al reactivar usuario.', 'error');
    } finally {
      setIsArchiving(false);
    }
  };

  const handleDeleteUserPermanently = async (target: AdminUserItem) => {
    if (isCurrentUser(target)) {
      notify?.('No puede eliminar su propia cuenta de Administrador.', 'error');
      return;
    }
    const ok1 = window.confirm(
      `⚠️ ELIMINACIÓN DEFINITIVA\n\n¿Desea eliminar permanentemente a "${target.name}" (DNI ${target.dni})?\n\nADVERTENCIA: Esta acción eliminará también sus registros en la tabla de asistencia (ON DELETE CASCADE). Si desea conservar su historial, déjelo en Archivados.`
    );
    if (!ok1) return;

    try {
      const res = await deleteAdminUser(target.id);
      if (!res.success) {
        throw new Error(res.error || 'Error al eliminar usuario');
      }
      fetchUsers();
      try {
        await logSecurityAction('Eliminó definitivamente usuario', target.name, `DNI: ${target.dni}`);
      } catch {}
      notify?.('Usuario eliminado definitivamente.', 'success');
    } catch (err: any) {
      notify?.(`Error al eliminar: ${err.message}`, 'error');
    }
  };

  const openEdit = (u: AdminUserItem) => {
    setEditingId(u.id);
    setDni(u.dni || '');
    setName(u.name || '');
    setRole(u.role);
    setPermissions(Array.isArray(u.permissions) ? u.permissions : []);
    setPassword('');
    setShowPassword(false);
    setDbError(null);
    setIsModalOpen(true);
  };

  const resetForm = () => {
    setEditingId(null);
    setDni('');
    setName('');
    setPassword('');
    setShowPassword(false);
    setRole('Operador');
    setPermissions([]);
    setDbError(null);
  };

  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const selectableFiltered = useMemo(
    () => filteredUsers.filter((u) => !isCurrentUser(u)),
    [filteredUsers, user.id, user.dni]
  );

  const toggleSelectAll = () => {
    if (selectableFiltered.length === 0) return;
    const allSelected = selectableFiltered.every((u) => selectedIds.includes(u.id));
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(selectableFiltered.map((u) => u.id));
    }
  };

  const handleRestoreTemplates = async () => {
    if (!window.confirm('Esto intentará restaurar las plantillas base en la base de datos. ¿Desea continuar?')) return;
    setIsRestoring(true);
    try {
      const { error: checkError } = await supabase.from('templates').select('id').limit(1);
      if (checkError && checkError.code === 'PGRST204') {
        throw new Error("La tabla 'templates' no existe en Supabase.");
      }
      const baseTemplates = DEFAULT_OFFICIAL_TEMPLATES.map((t) => ({
        name: t.name,
        description: t.description,
        category: t.category,
        thumbnail: t.thumbnail,
        content: t.content,
        last_modified: new Date().toLocaleDateString(),
      }));
      const { error } = await supabase.from('templates').insert(baseTemplates);
      if (error) throw error;
      notify?.('Plantillas restauradas exitosamente.', 'success');
    } catch (err: any) {
      notify?.(`Error: ${err.message}`, 'error');
    } finally {
      setIsRestoring(false);
    }
  };

  // Vista para usuarios NO Administradores (Cambio de contraseña propia)
  if (user.role !== 'Administrador') {
    return (
      <div className="flex flex-col gap-6 max-w-[800px] mx-auto w-full p-6 md:p-8 overflow-y-auto pb-20">
        <div className="flex flex-col gap-2 border-b border-slate-200 pb-6">
          <h1 className="text-slate-900 text-3xl font-black leading-tight">Configuración de Cuenta</h1>
          <p className="text-slate-500 text-base font-normal">Actualice su información de acceso.</p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-8">
          <h3 className="font-bold text-slate-900 mb-6 text-lg">Cambiar Contraseña</h3>
          <div className="flex flex-col gap-4 max-w-md">
            <div className="flex flex-col gap-1.5">
              <label className="text-[10px] font-black text-slate-500 uppercase ml-2">Nueva Contraseña</label>
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="h-12 px-4 rounded-xl border-2 border-slate-100 bg-slate-50 focus:border-primary focus:bg-white outline-none font-bold text-slate-700 transition-all"
                placeholder="••••••••"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-[10px] font-black text-slate-500 uppercase ml-2">Confirmar Contraseña</label>
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="h-12 px-4 rounded-xl border-2 border-slate-100 bg-slate-50 focus:border-primary focus:bg-white outline-none font-bold text-slate-700 transition-all"
                placeholder="••••••••"
              />
            </div>
            <button
              onClick={handleChangeOwnPassword}
              disabled={isChangingPassword}
              className="mt-4 h-12 bg-primary text-white rounded-xl text-xs font-black uppercase shadow-xl shadow-primary/20 hover:bg-merlot active:scale-95 transition-all flex items-center justify-center gap-2"
            >
              {isChangingPassword ? (
                <span className="material-symbols-outlined animate-spin text-sm">progress_activity</span>
              ) : (
                <span className="material-symbols-outlined text-sm">lock_reset</span>
              )}
              {isChangingPassword ? 'ACTUALIZANDO...' : 'ACTUALIZAR CONTRASEÑA'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 max-w-[1320px] mx-auto w-full p-4 sm:p-6 md:p-8 overflow-y-auto pb-20">
      {/* Encabezado Principal */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-5">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-slate-900 text-2xl sm:text-3xl font-black leading-tight">
            Control de Usuarios y Seguridad
          </h1>
          <p className="text-slate-500 text-sm font-medium">
            Cree operadores, asigne perfiles de permisos y archive cuentas temporales sin perder su historial de asistencias ni atenciones.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setNewPassword('');
              setConfirmPassword('');
              setIsOwnPwModalOpen(true);
            }}
            className="flex items-center gap-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 h-11 px-4 rounded-xl text-xs font-black uppercase transition-all"
          >
            <span className="material-symbols-outlined text-[18px]">key</span>
            Mi Contraseña
          </button>
          <button
            type="button"
            onClick={() => {
              resetForm();
              setIsModalOpen(true);
            }}
            className="flex items-center gap-2 bg-primary hover:bg-merlot text-white h-11 px-5 rounded-xl text-xs font-black uppercase tracking-wider shadow-lg shadow-primary/20 active:scale-95 transition-all"
          >
            <span className="material-symbols-outlined text-[19px]">person_add</span>
            Nuevo Usuario
          </button>
        </div>
      </div>

      {/* Aviso si aún faltan columnas de archivo en Supabase */}
      {missingArchiveColWarn && (
        <div className="p-4 rounded-2xl bg-amber-50 border-2 border-amber-300 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="material-symbols-outlined text-amber-600 text-2xl">database</span>
            <div className="text-xs text-amber-950">
              <p className="font-black uppercase">Ejecute las 5 líneas SQL para habilitar Archivo de Usuarios</p>
              <p className="mt-0.5 font-medium">
                Copie el script y ejecútelo una sola vez en su SQL Editor de Supabase para agregar <code>archivado</code>, <code>archivado_at</code> y <code>archivado_motivo</code> en <code>usuarios</code>.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(SQL_ARCHIVE_MIGRATION);
              notify?.('SQL de Archivo copiado al portapapeles.', 'success');
            }}
            className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black uppercase"
          >
            Copiar SQL
          </button>
        </div>
      )}

      {/* Pestañas Activos / Archivados + Filtros */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Tabs Activos / Archivados */}
          <div className="flex bg-slate-100 p-1 rounded-xl border border-slate-200">
            <button
              type="button"
              onClick={() => {
                setStatusTab('activos');
                setSelectedIds([]);
              }}
              className={`px-4 py-2 rounded-lg text-xs font-black uppercase flex items-center gap-1.5 transition-all ${
                statusTab === 'activos'
                  ? 'bg-primary text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span className="material-symbols-outlined text-[16px]">group</span>
              Activos ({activeUsersCount})
            </button>
            <button
              type="button"
              onClick={() => {
                setStatusTab('archivados');
                setSelectedIds([]);
              }}
              className={`px-4 py-2 rounded-lg text-xs font-black uppercase flex items-center gap-1.5 transition-all ${
                statusTab === 'archivados'
                  ? 'bg-slate-900 text-amber-300 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span className="material-symbols-outlined text-[16px]">archive</span>
              Archivados ({archivedUsersCount})
            </button>
          </div>

          {/* Buscador + Filtro Rol + Refrescar */}
          <div className="flex flex-wrap items-center gap-2 flex-1 justify-end">
            <div className="flex items-center gap-1 bg-slate-50 p-1 rounded-xl border border-slate-200">
              {(['Todos', 'Administrador', 'Director', 'Operador'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRoleFilter(r)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-black uppercase transition-colors ${
                    roleFilter === r
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 bg-slate-50 px-3 py-2 rounded-xl border border-slate-200 min-w-[220px]">
              <span className="material-symbols-outlined text-slate-400 text-lg">search</span>
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Buscar DNI, nombre o permiso..."
                className="bg-transparent text-xs text-slate-700 placeholder-slate-400 outline-none w-full font-bold"
              />
              {userSearch && (
                <button type="button" onClick={() => setUserSearch('')} className="text-slate-400 hover:text-slate-600">
                  <span className="material-symbols-outlined text-sm">close</span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={fetchUsers}
              disabled={loading}
              title="Recargar lista"
              className="p-2 text-slate-500 hover:text-primary hover:bg-slate-50 rounded-xl transition-all border border-slate-200"
            >
              <span className={`material-symbols-outlined text-base ${loading ? 'animate-spin' : ''}`}>refresh</span>
            </button>
          </div>
        </div>

        {/* Barra de acciones masivas cuando hay usuarios marcados */}
        {selectedIds.length > 0 && (
          <div className="p-2.5 px-3.5 rounded-xl bg-slate-900 text-white flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-black uppercase">
              {selectedIds.length} usuario(s) seleccionados
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-black uppercase"
              >
                Limpiar selección
              </button>
              {statusTab === 'activos' ? (
                <button
                  type="button"
                  onClick={() => {
                    const targets = users.filter((u) => selectedIds.includes(u.id) && !isCurrentUser(u));
                    setArchiveReason('');
                    setArchiveTargets(targets);
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-[11px] font-black uppercase flex items-center gap-1"
                >
                  <span className="material-symbols-outlined text-[15px]">archive</span>
                  Archivar Seleccionados ({selectedIds.length})
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isArchiving}
                  onClick={() => {
                    const targets = users.filter((u) => selectedIds.includes(u.id));
                    handleReactivateUsers(targets);
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white text-[11px] font-black uppercase flex items-center gap-1"
                >
                  <span className="material-symbols-outlined text-[15px]">unarchive</span>
                  Reactivar Seleccionados ({selectedIds.length})
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Tabla principal a ancho completo */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3.5 w-10 text-center">
                  <input
                    type="checkbox"
                    checked={
                      selectableFiltered.length > 0 &&
                      selectableFiltered.every((u) => selectedIds.includes(u.id))
                    }
                    onChange={toggleSelectAll}
                    title="Seleccionar todos"
                    className="size-4 accent-[#7B1523]"
                  />
                </th>
                <th className="px-4 py-3.5 text-[10px] font-black uppercase text-slate-500">Usuario / DNI</th>
                <th className="px-4 py-3.5 text-[10px] font-black uppercase text-slate-500">Rol y Permisos</th>
                {statusTab === 'archivados' && (
                  <th className="px-4 py-3.5 text-[10px] font-black uppercase text-slate-500">Archivo / Motivo</th>
                )}
                <th className="px-4 py-3.5 text-[10px] font-black uppercase text-slate-500 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={statusTab === 'archivados' ? 5 : 4} className="px-6 py-12 text-center">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <span className="material-symbols-outlined animate-spin text-primary text-3xl">
                        progress_activity
                      </span>
                      <span className="text-xs text-slate-400 font-bold">Cargando usuarios...</span>
                    </div>
                  </td>
                </tr>
              ) : filteredUsers.length === 0 ? (
                <tr>
                  <td
                    colSpan={statusTab === 'archivados' ? 5 : 4}
                    className="px-6 py-12 text-center text-slate-400 text-xs font-bold"
                  >
                    {statusTab === 'archivados'
                      ? 'No hay usuarios archivados para los filtros actuales.'
                      : userSearch
                        ? `No se encontraron usuarios activos que coincidan con "${userSearch}".`
                        : 'No hay usuarios activos registrados.'}
                  </td>
                </tr>
              ) : (
                filteredUsers.map((u) => {
                  const isMe = isCurrentUser(u);
                  const perms = Array.isArray(u.permissions) ? u.permissions : [];
                  return (
                    <tr key={u.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="px-4 py-3.5 text-center">
                        <input
                          type="checkbox"
                          disabled={isMe}
                          checked={selectedIds.includes(u.id)}
                          onChange={() => toggleSelectRow(u.id)}
                          className="size-4 accent-[#7B1523] disabled:opacity-30"
                        />
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-2">
                          <span className="font-black text-slate-900 text-sm uppercase">{u.name}</span>
                          {isMe && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[9px] font-black uppercase">
                              Tú
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono font-bold text-slate-500 mt-0.5">
                          DNI: {u.dni}
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-widest ${
                              u.role === 'Administrador'
                                ? 'bg-red-100 text-red-700 border border-red-200'
                                : u.role === 'Director'
                                  ? 'bg-blue-100 text-blue-700 border border-blue-200'
                                  : 'bg-slate-100 text-slate-700 border border-slate-200'
                            }`}
                          >
                            {u.role}
                          </span>
                          {u.role === 'Operador' ? (
                            perms.length === 0 ? (
                              <span className="text-[10px] font-bold text-amber-600">Sin permisos asignados</span>
                            ) : (
                              <>
                                {perms.slice(0, 3).map((pid) => (
                                  <span
                                    key={pid}
                                    className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[10px] font-bold"
                                  >
                                    {PERM_LABEL_MAP.get(pid) || pid}
                                  </span>
                                ))}
                                {perms.length > 3 && (
                                  <span className="px-2 py-0.5 rounded-md bg-rose-50 text-[#7B1523] text-[10px] font-black">
                                    +{perms.length - 3} más
                                  </span>
                                )}
                              </>
                            )
                          ) : (
                            <span className="text-[10px] font-bold text-slate-400">Acceso institucional completo</span>
                          )}
                        </div>
                      </td>

                      {statusTab === 'archivados' && (
                        <td className="px-4 py-3.5 text-xs">
                          <div className="font-bold text-slate-700">
                            {u.archivado_motivo || 'Sin motivo registrado'}
                          </div>
                          {u.archivado_at && (
                            <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                              {new Date(u.archivado_at).toLocaleString('es-PE', {
                                day: '2-digit',
                                month: '2-digit',
                                year: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </div>
                          )}
                        </td>
                      )}

                      <td className="px-4 py-3.5 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEdit(u)}
                            title="Editar perfil, permisos o contraseña"
                            className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-black uppercase inline-flex items-center gap-1"
                          >
                            <span className="material-symbols-outlined text-[15px]">edit</span>
                            Editar
                          </button>

                          {statusTab === 'activos' ? (
                            <button
                              type="button"
                              disabled={isMe}
                              onClick={() => {
                                setArchiveReason('');
                                setArchiveTargets([u]);
                              }}
                              title={
                                isMe
                                  ? 'No puede archivar su propia cuenta'
                                  : 'Archivar usuario (conserva historial y asistencias)'
                              }
                              className="px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-black uppercase inline-flex items-center gap-1 disabled:opacity-35 disabled:cursor-not-allowed"
                            >
                              <span className="material-symbols-outlined text-[15px]">archive</span>
                              Archivar
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={isArchiving}
                                onClick={() => handleReactivateUsers([u])}
                                title="Reactivar acceso con el mismo DNI e historial"
                                className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-black uppercase inline-flex items-center gap-1"
                              >
                                <span className="material-symbols-outlined text-[15px]">unarchive</span>
                                Reactivar
                              </button>
                              <button
                                type="button"
                                disabled={isMe}
                                onClick={() => handleDeleteUserPermanently(u)}
                                title="Eliminar definitivamente (solo si fue creado por error)"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors disabled:opacity-30"
                              >
                                <span className="material-symbols-outlined text-[17px]">delete_forever</span>
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Importar Datos Maestros */}
      <DataImport notify={notify} />

      {/* Acordeón Colapsable: Herramientas Técnicas y Scripts SQL */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <button
          type="button"
          onClick={() => setShowTechTools((prev) => !prev)}
          className="w-full px-5 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition-colors"
        >
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-outlined text-slate-500">terminal</span>
            <div>
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-800">
                Herramientas Técnicas y Scripts SQL (Avanzado)
              </h3>
              <p className="text-[11px] font-medium text-slate-500">
                Script de archivo de usuarios en Supabase y restauración de plantillas base.
              </p>
            </div>
          </div>
          <span className="material-symbols-outlined text-slate-400">
            {showTechTools ? 'expand_less' : 'expand_more'}
          </span>
        </button>

        {showTechTools && (
          <div className="p-5 border-t border-slate-200 bg-slate-50 grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-slate-900 rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-white font-black text-xs uppercase flex items-center gap-2">
                  <span className="material-symbols-outlined text-amber-400 text-[18px]">archive</span>
                  SQL: Archivo Seguro de Usuarios
                </h4>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(SQL_ARCHIVE_MIGRATION);
                    notify?.('SQL de archivo copiado al portapapeles.', 'success');
                  }}
                  className="px-3 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[10px] font-black uppercase"
                >
                  Copiar SQL
                </button>
              </div>
              <pre className="bg-black/50 rounded-xl p-3 text-[10px] font-mono text-emerald-400 overflow-x-auto">
                {SQL_ARCHIVE_MIGRATION}
              </pre>
            </div>

            <div className="bg-slate-900 rounded-2xl p-5 space-y-3 flex flex-col justify-between">
              <div>
                <h4 className="text-white font-black text-xs uppercase flex items-center gap-2">
                  <span className="material-symbols-outlined text-sky-400 text-[18px]">article</span>
                  Restaurar Plantillas Oficiales Base
                </h4>
                <p className="text-xs text-slate-400 mt-1.5">
                  Reinserta las plantillas predeterminadas (Constancias e Informes) en la tabla <code>templates</code> si fueron eliminadas accidentalmente.
                </p>
              </div>
              <button
                type="button"
                onClick={handleRestoreTemplates}
                disabled={isRestoring}
                className="w-full h-10 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-black uppercase tracking-wider flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-[16px]">
                  {isRestoring ? 'progress_activity' : 'auto_fix_high'}
                </span>
                {isRestoring ? 'Restaurando...' : 'Restaurar Plantillas Base'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ==================================================================== */}
      {/* MODAL CREAR / EDITAR USUARIO (AMPLIO, SCROLLEABLE + PRESETS)         */}
      {/* ==================================================================== */}
      {isModalOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/65 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col animate-in zoom-in-95 duration-150">
            {/* Header fijo */}
            <div className="px-6 py-4 border-b flex justify-between items-center bg-slate-50 shrink-0">
              <div>
                <h3 className="font-black text-slate-900 uppercase tracking-tight text-base">
                  {editingId ? 'Editar Usuario y Permisos' : 'Nuevo Usuario / Operador'}
                </h3>
                <p className="text-[11px] font-bold text-slate-500">
                  Asigne rol, contraseña y permisos exactos de acceso.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="size-9 rounded-full hover:bg-slate-200 text-slate-500 flex items-center justify-center"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            {/* Cuerpo scrolleable */}
            <div className="p-6 overflow-y-auto space-y-5 flex-1">
              {dbError && (
                <div className="bg-red-50 text-red-700 p-3.5 rounded-xl border border-red-200 text-xs font-bold flex items-start gap-2.5">
                  <span className="material-symbols-outlined text-[18px]">error</span>
                  <p>{dbError}</p>
                </div>
              )}

              {/* Aviso inteligente si el DNI ya existe en Activos o Archivados */}
              {existingByTypedDni && (
                <div
                  className={`p-3.5 rounded-2xl border-2 flex flex-wrap items-center justify-between gap-2 text-xs ${
                    existingByTypedDni.archivado
                      ? 'bg-sky-50 border-sky-300 text-sky-950'
                      : 'bg-amber-50 border-amber-300 text-amber-950'
                  }`}
                >
                  <div>
                    <p className="font-black uppercase">
                      {existingByTypedDni.archivado
                        ? `Este DNI existe en Archivados: ${existingByTypedDni.name}`
                        : `Este DNI ya está registrado como Activo: ${existingByTypedDni.name}`}
                    </p>
                    <p className="font-medium opacity-85">
                      {existingByTypedDni.archivado
                        ? 'En lugar de duplicar la cuenta, puede reactivarla en 1 clic conservando su historial.'
                        : 'Edite ese usuario desde la lista principal si desea cambiar sus permisos o clave.'}
                    </p>
                  </div>
                  {existingByTypedDni.archivado && (
                    <button
                      type="button"
                      onClick={async () => {
                        await handleReactivateUsers([existingByTypedDni]);
                        setIsModalOpen(false);
                        resetForm();
                      }}
                      className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black uppercase"
                    >
                      Reactivar Cuenta
                    </button>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* DNI + Lupa */}
                <div className="flex flex-col gap-1">
                  <label className="text-[10px] font-black text-slate-500 uppercase ml-1">
                    DNI (Usuario de acceso) *
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      value={dni}
                      onChange={(e) => setDni(e.target.value.replace(/\D/g, ''))}
                      maxLength={8}
                      className="flex-1 h-11 px-3.5 rounded-xl border-2 border-slate-200 bg-slate-50 focus:border-primary focus:bg-white outline-none font-mono font-black text-slate-800"
                      placeholder="Ej: 47773611"
                    />
                    <button
                      type="button"
                      disabled={lookingUpDni || dni.trim().length < 8}
                      onClick={handleLookupNameByDni}
                      title="Autocompletar nombre desde el directorio local"
                      className="h-11 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white disabled:opacity-40 flex items-center justify-center"
                    >
                      <span className={`material-symbols-outlined text-[18px] ${lookingUpDni ? 'animate-spin' : ''}`}>
                        {lookingUpDni ? 'progress_activity' : 'search'}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Rol */}
                <div className="flex flex-col gap-1">
                  <label className="text-[10px] font-black text-slate-500 uppercase ml-1">Rol del Sistema *</label>
                  <select
                    value={role}
                    disabled={editingId === user.id}
                    onChange={(e) => setRole(e.target.value as any)}
                    className="h-11 px-3.5 rounded-xl border-2 border-slate-200 bg-slate-50 focus:border-primary focus:bg-white outline-none font-bold text-slate-800 disabled:opacity-60"
                  >
                    <option value="Operador">Operador (Permisos personalizados)</option>
                    <option value="Director">Director (Supervisión completa)</option>
                    <option value="Administrador">Administrador (Control total)</option>
                  </select>
                </div>

                {/* Nombre completo */}
                <div className="flex flex-col gap-1 sm:col-span-2">
                  <label className="text-[10px] font-black text-slate-500 uppercase ml-1">Nombre Completo *</label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="h-11 px-3.5 rounded-xl border-2 border-slate-200 bg-slate-50 focus:border-primary focus:bg-white outline-none font-bold text-slate-800 uppercase"
                    placeholder="Ej: QUISPE HUAMAN JUAN CARLOS"
                  />
                </div>

                {/* Contraseña + Ver + Generar */}
                <div className="flex flex-col gap-1 sm:col-span-2">
                  <label className="text-[10px] font-black text-slate-500 uppercase ml-1">
                    {editingId ? 'Nueva Contraseña (dejar vacío para mantener la actual)' : 'Contraseña *'}
                  </label>
                  <div className="flex gap-1.5">
                    <div className="relative flex-1">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="w-full h-11 pl-3.5 pr-10 rounded-xl border-2 border-slate-200 bg-slate-50 focus:border-primary focus:bg-white outline-none font-bold text-slate-800"
                        placeholder={editingId ? 'Opcional...' : 'Ingrese o genere contraseña'}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((s) => !s)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                        title={showPassword ? 'Ocultar' : 'Mostrar contraseña'}
                      >
                        <span className="material-symbols-outlined text-[19px]">
                          {showPassword ? 'visibility_off' : 'visibility'}
                        </span>
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={generateQuickPassword}
                      className="h-11 px-3.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-black uppercase whitespace-nowrap flex items-center gap-1"
                    >
                      <span className="material-symbols-outlined text-[16px]">auto_awesome</span>
                      Generar
                    </button>
                  </div>
                </div>
              </div>

              {/* Permisos agrupados + Perfiles Rápidos (solo Operador) */}
              {role === 'Operador' && (
                <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                    <div>
                      <span className="text-xs font-black uppercase text-slate-800">
                        Permisos del Operador ({permissions.length}/{AVAILABLE_PERMISSIONS.length})
                      </span>
                      <p className="text-[10px] font-bold text-slate-500">
                        Use un perfil rápido de 1 clic o marque permisos individuales abajo.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {PERMISSION_PRESETS.map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => setPermissions(preset.perms)}
                          className="px-2.5 py-1 rounded-lg bg-white hover:bg-rose-50 hover:border-[#7B1523] border border-slate-300 text-[10px] font-black uppercase text-slate-700 flex items-center gap-1"
                        >
                          <span className="material-symbols-outlined text-[13px] text-[#7B1523]">{preset.icon}</span>
                          {preset.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setPermissions(AVAILABLE_PERMISSIONS.map((p) => p.id))}
                        className="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-[10px] font-black uppercase"
                      >
                        Todos
                      </button>
                      <button
                        type="button"
                        onClick={() => setPermissions([])}
                        className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-slate-500 text-[10px] font-black uppercase"
                      >
                        Limpiar
                      </button>
                    </div>
                  </div>

                  <div className="space-y-4">
                    {PERMISSION_GROUPS.map((grp) => {
                      const items = AVAILABLE_PERMISSIONS.filter((p) => p.group === grp.id);
                      return (
                        <div key={grp.id} className="space-y-2">
                          <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-slate-500">
                            <span className="material-symbols-outlined text-[14px] text-[#7B1523]">{grp.icon}</span>
                            {grp.title}
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {items.map((perm) => {
                              const checked = permissions.includes(perm.id);
                              return (
                                <label
                                  key={perm.id}
                                  className={`p-2.5 rounded-xl border flex items-center gap-2.5 cursor-pointer transition-all ${
                                    checked
                                      ? 'bg-rose-50/70 border-[#7B1523]/50 text-slate-900'
                                      : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => {
                                      if (e.target.checked) {
                                        setPermissions((prev) => [...prev, perm.id]);
                                      } else {
                                        setPermissions((prev) => prev.filter((p) => p !== perm.id));
                                      }
                                    }}
                                    className="size-4 accent-[#7B1523] shrink-0"
                                  />
                                  <span className="text-xs font-bold leading-tight select-none">{perm.label}</span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Footer fijo */}
            <div className="px-6 py-4 bg-slate-50 border-t flex justify-end gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="px-4 py-2.5 rounded-xl text-xs font-black text-slate-500 uppercase hover:bg-slate-200"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleSaveUser}
                disabled={isSubmitting || Boolean(!editingId && existingByTypedDni)}
                className="px-7 py-2.5 bg-primary hover:bg-merlot text-white rounded-xl text-xs font-black uppercase shadow-md flex items-center gap-2 disabled:opacity-50"
              >
                <span className={`material-symbols-outlined text-[16px] ${isSubmitting ? 'animate-spin' : ''}`}>
                  {isSubmitting ? 'progress_activity' : 'save'}
                </span>
                {isSubmitting ? 'Guardando...' : 'Guardar Usuario'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL CONFIRMAR ARCHIVO (INDIVIDUAL O EN LOTE)                       */}
      {/* ==================================================================== */}
      {archiveTargets.length > 0 && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-slate-900/65 backdrop-blur-sm">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-amber-400">archive</span>
                <h3 className="text-sm font-black uppercase">
                  {archiveTargets.length === 1
                    ? 'Archivar Usuario'
                    : `Archivar ${archiveTargets.length} Usuarios`}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setArchiveTargets([])}
                className="size-8 rounded-full hover:bg-white/10 flex items-center justify-center"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 font-medium">
                <strong>Historial protegido:</strong> al archivar se bloquea el inicio de sesión y nuevas marcaciones de asistencia, pero se conservan intactas todas sus <strong>asistencias pasadas, regularizaciones y expedientes</strong>. Puede reactivarlo cuando desee.
              </div>

              <div className="max-h-28 overflow-y-auto bg-slate-50 rounded-xl p-2.5 border border-slate-200 space-y-1">
                {archiveTargets.map((t) => (
                  <div key={t.id} className="text-xs font-bold text-slate-800 flex justify-between">
                    <span className="uppercase truncate pr-2">{t.name}</span>
                    <span className="font-mono text-slate-500 shrink-0">{t.dni}</span>
                  </div>
                ))}
              </div>

              <div className="space-y-2">
                <label className="text-[10px] font-black uppercase text-slate-500 block">
                  Motivo de archivo (opcional)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {ARCHIVE_REASON_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setArchiveReason(preset)}
                      className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-amber-100 text-[10px] font-bold text-slate-700"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={archiveReason}
                  onChange={(e) => setArchiveReason(e.target.value)}
                  placeholder="Ej: Fin de campaña Regularización 2027-I"
                  className="w-full h-10 px-3 rounded-xl border border-slate-300 text-xs font-bold outline-none focus:border-slate-900"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setArchiveTargets([])}
                  className="px-4 py-2 rounded-xl text-xs font-black uppercase text-slate-500 hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={isArchiving}
                  onClick={handleConfirmArchive}
                  className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-black uppercase flex items-center gap-1.5 disabled:opacity-50"
                >
                  <span className="material-symbols-outlined text-[16px]">archive</span>
                  {isArchiving ? 'Archivando...' : 'Confirmar Archivo'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL CAMBIAR MI CONTRASEÑA (ADMIN)                                  */}
      {/* ==================================================================== */}
      {isOwnPwModalOpen && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-slate-900/65 backdrop-blur-sm">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-sm overflow-hidden">
            <div className="px-6 py-4 bg-slate-50 border-b flex items-center justify-between">
              <h3 className="text-sm font-black uppercase text-slate-900">Cambiar Mi Contraseña</h3>
              <button
                type="button"
                onClick={() => setIsOwnPwModalOpen(false)}
                className="size-8 rounded-full hover:bg-slate-200 flex items-center justify-center text-slate-500"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase text-slate-500">Nueva Contraseña</label>
                <input
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-xl border-2 border-slate-200 bg-slate-50 focus:bg-white focus:border-primary outline-none font-bold"
                  placeholder="••••••••"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase text-slate-500">Confirmar Contraseña</label>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-xl border-2 border-slate-200 bg-slate-50 focus:bg-white focus:border-primary outline-none font-bold"
                  placeholder="••••••••"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setIsOwnPwModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-black uppercase text-slate-500 hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={isChangingPassword}
                  onClick={handleChangeOwnPassword}
                  className="px-5 py-2.5 rounded-xl bg-primary hover:bg-merlot text-white text-xs font-black uppercase disabled:opacity-50"
                >
                  {isChangingPassword ? 'Guardando...' : 'Actualizar'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
