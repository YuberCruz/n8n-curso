/**
 * Servicio de almacenamiento y gestión de progreso en LocalStorage + Google Sheets.
 * Centraliza usuarios, módulos (evaluaciones) y videos vistos.
 */

// PEGA AQUÍ LA URL DE TU APLICACIÓN WEB DE GOOGLE APPS SCRIPT (terminada en /exec)
const GOOGLE_SCRIPT_URL = 'https://script.google.com/macros/s/TU_URL_COPIADA/exec';

export interface ModuleVideoProgress {
  [videoId: string]: boolean;
}

export interface CourseProgress {
  [key: string]: boolean | ModuleVideoProgress | undefined;
}

export interface UserProfile {
  firstName: string;
  lastName: string;
  email: string;
}

interface StoredAccount extends UserProfile {
  passwordHash: string;
}

export interface AuthResult {
  ok: boolean;
  error?: string;
  user?: UserProfile;
}

const STORAGE_KEYS = {
  EMAIL: 'n8n_user_email',
  PROFILE: 'n8n_user_profile',
  USERS: 'n8n_registered_users',
  PROGRESS: 'n8n_progress',
} as const;

export const PROGRESS_EVENT = 'n8n:progress-updated';

export const MODULE_VIDEO_COUNTS: Record<string, number> = {
  'modulo-1': 5,
  'modulo-2': 1,
  'modulo-3': 1,
  'modulo-4': 1,
  'modulo-5': 1,
  'modulo-6': 1,
  'modulo-7': 1,
  'modulo-8': 1,
};

export function getExpectedVideoCount(moduleId: string): number {
  return MODULE_VIDEO_COUNTS[moduleId] ?? 1;
}

function getRegisteredUsers(): Record<string, StoredAccount> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.USERS);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, StoredAccount>;
  } catch {
    return {};
  }
}

async function hashPassword(password: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const bytes = new TextEncoder().encode(password);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  let h = 2166136261;
  for (let i = 0; i < password.length; i++) {
    h ^= password.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fnv_${(h >>> 0).toString(16)}`;
}

function hasRemoteSheetConfigured(): boolean {
  return Boolean(GOOGLE_SCRIPT_URL && GOOGLE_SCRIPT_URL.startsWith('https://script.google.com/'));
}

async function postToGoogleSheet(payload: Record<string, unknown>): Promise<AuthResult> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(payload)) {
    if (value !== undefined && value !== null) {
      params.set(key, String(value));
    }
  }

  const response = await fetch(`${GOOGLE_SCRIPT_URL}?${params.toString()}`, {
    method: 'GET',
    redirect: 'follow',
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return (await response.json()) as AuthResult;
}

export function isLoggedIn(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(getUserProfile() && getUserEmail());
}

/**
 * Registra un nuevo usuario en Google Sheets ('base de datos n8n') y en localStorage.
 */
export async function registerUser(input: {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
}): Promise<AuthResult> {
  if (typeof window === 'undefined') {
    return { ok: false, error: 'Operación solo disponible en el navegador.' };
  }

  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  const email = input.email.trim();
  const normalizedEmail = email.toLowerCase();
  const password = input.password;

  if (!firstName || !lastName) {
    return { ok: false, error: 'Por favor ingresa tu nombre y apellido.' };
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: 'Por favor ingresa un correo electrónico válido.' };
  }
  if (password.length < 6) {
    return { ok: false, error: 'La contraseña debe tener al menos 6 caracteres.' };
  }

  const passwordHash = await hashPassword(password);
  const profile: UserProfile = { firstName, lastName, email };

  // 1. Enviar a Google Sheets si la URL está configurada
  if (hasRemoteSheetConfigured()) {
    try {
      const remoteResult = await postToGoogleSheet({
        action: 'register',
        nombre: firstName,
        apellido: lastName,
        correo: email,
        passwordHash,
      });

      if (!remoteResult.ok) {
        return {
          ok: false,
          error: remoteResult.error || 'No se pudo completar el registro en la base de datos.',
        };
      }
    } catch {
      return {
        ok: false,
        error: 'Error de conexión con Google Sheets. Verifica tu internet e inténtalo de nuevo.',
      };
    }
  } else {
    // Respaldo solo local si aún no se ha pegado la URL
    const users = getRegisteredUsers();
    if (users[normalizedEmail]) {
      return {
        ok: false,
        error: 'Ya existe una cuenta registrada con este correo electrónico. Inicia sesión.',
      };
    }
  }

  // 2. Guardar caché local e iniciar sesión
  const users = getRegisteredUsers();
  users[normalizedEmail] = { ...profile, passwordHash };
  localStorage.setItem(STORAGE_KEYS.USERS, JSON.stringify(users));
  setUserProfile(profile);

  return { ok: true, user: profile };
}

/**
 * Verifica correo y contraseña contra Google Sheets (y respaldo local) e inicia sesión.
 */
export async function loginUser(emailInput: string, password: string): Promise<AuthResult> {
  if (typeof window === 'undefined') {
    return { ok: false, error: 'Operación solo disponible en el navegador.' };
  }

  const email = emailInput.trim();
  const normalizedEmail = email.toLowerCase();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: 'Ingresa un correo electrónico válido.' };
  }
  if (!password) {
    return { ok: false, error: 'Ingresa tu contraseña.' };
  }

  const passwordHash = await hashPassword(password);

  // 1. Validar contra Google Sheets primero (funciona en cualquier PC o celular)
  if (hasRemoteSheetConfigured()) {
    try {
      const remoteResult = await postToGoogleSheet({
        action: 'login',
        correo: email,
        passwordHash,
        passwordPlain: password,
      });

      if (remoteResult.ok && remoteResult.user) {
        const users = getRegisteredUsers();
        users[normalizedEmail] = { ...remoteResult.user, passwordHash };
        localStorage.setItem(STORAGE_KEYS.USERS, JSON.stringify(users));
        setUserProfile(remoteResult.user);
        return { ok: true, user: remoteResult.user };
      }

      if (!remoteResult.ok) {
        return {
          ok: false,
          error: remoteResult.error || 'Credenciales inválidas.',
        };
      }
    } catch {
      // Si falla la red, intenta validar contra caché local abajo
    }
  }

  // 2. Respaldo en localStorage
  const users = getRegisteredUsers();
  const account = users[normalizedEmail];
  if (!account) {
    return {
      ok: false,
      error: 'No encontramos una cuenta con ese correo. Regístrate primero.',
    };
  }

  if (account.passwordHash !== passwordHash) {
    return { ok: false, error: 'Contraseña incorrecta. Inténtalo nuevamente.' };
  }

  const profile: UserProfile = {
    firstName: account.firstName,
    lastName: account.lastName,
    email: account.email,
  };
  setUserProfile(profile);

  return { ok: true, user: profile };
}

export function logoutUser(): void {
  clearUserEmail();
}

export function getUserProfile(): UserProfile | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.PROFILE);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserProfile>;
    if (parsed.firstName && parsed.lastName && parsed.email) {
      return {
        firstName: parsed.firstName,
        lastName: parsed.lastName,
        email: parsed.email,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function setUserProfile(profile: UserProfile): void {
  if (typeof window === 'undefined') return;
  const cleanProfile: UserProfile = {
    firstName: profile.firstName.trim(),
    lastName: profile.lastName.trim(),
    email: profile.email.trim(),
  };
  if (cleanProfile.firstName && cleanProfile.lastName && cleanProfile.email) {
    localStorage.setItem(STORAGE_KEYS.PROFILE, JSON.stringify(cleanProfile));
    localStorage.setItem(STORAGE_KEYS.EMAIL, cleanProfile.email);
    notifyChange();
  }
}

export function getUserEmail(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(STORAGE_KEYS.EMAIL);
}

export function setUserEmail(email: string): void {
  if (typeof window === 'undefined') return;
  const trimmed = email.trim();
  if (trimmed) {
    const currentProfile = getUserProfile();
    if (currentProfile && currentProfile.email !== trimmed) {
      localStorage.removeItem(STORAGE_KEYS.PROFILE);
    }
    localStorage.setItem(STORAGE_KEYS.EMAIL, trimmed);
    notifyChange();
  }
}

export function clearUserEmail(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(STORAGE_KEYS.EMAIL);
  localStorage.removeItem(STORAGE_KEYS.PROFILE);
  notifyChange();
}

export function getProgress(): CourseProgress {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.PROGRESS);
    if (!raw) return { 'modulo-1': false, 'modulo-2': false, 'modulo-3': false };
    const parsed = JSON.parse(raw) as Record<string, unknown>;

    const normalized: CourseProgress = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (key.endsWith('_videos') && value && typeof value === 'object') {
        normalized[key] = value as ModuleVideoProgress;
      } else if (key === 'm1') {
        normalized['modulo-1'] = Boolean(value);
      } else if (key === 'm2') {
        normalized['modulo-2'] = Boolean(value);
      } else if (key === 'm3') {
        normalized['modulo-3'] = Boolean(value);
      } else {
        normalized[key] = Boolean(value);
      }
    }
    return normalized;
  } catch {
    return { 'modulo-1': false, 'modulo-2': false, 'modulo-3': false };
  }
}

export function isModuleCompleted(moduleId: string): boolean {
  const progress = getProgress();
  return Boolean(progress[moduleId]);
}

export function setModuleCompleted(moduleId: string, completed = true): void {
  if (typeof window === 'undefined') return;
  const current = getProgress();
  current[moduleId] = completed;

  if (moduleId === 'modulo-1') current['m1'] = completed;
  if (moduleId === 'modulo-2') current['m2'] = completed;
  if (moduleId === 'modulo-3') current['m3'] = completed;

  localStorage.setItem(STORAGE_KEYS.PROGRESS, JSON.stringify(current));
  notifyChange();
}

export function markVideoWatched(moduleId: string, videoId: string): void {
  if (typeof window === 'undefined' || !moduleId || !videoId) return;
  const current = getProgress();
  const key = `${moduleId}_videos`;
  const existing =
    current[key] && typeof current[key] === 'object'
      ? { ...(current[key] as ModuleVideoProgress) }
      : {};

  if (!existing[videoId]) {
    existing[videoId] = true;
    current[key] = existing;
    localStorage.setItem(STORAGE_KEYS.PROGRESS, JSON.stringify(current));
    notifyChange();
  }
}

export function isVideoWatched(moduleId: string, videoId: string): boolean {
  if (!moduleId || !videoId) return false;
  const current = getProgress();
  const key = `${moduleId}_videos`;
  const map = current[key];
  if (map && typeof map === 'object') {
    return Boolean((map as ModuleVideoProgress)[videoId]);
  }
  return false;
}

export function getModuleDetailedStats(moduleId: string): {
  watchedVideos: number;
  totalVideos: number;
  exerciseDone: boolean;
  percentage: number;
  isFullyCompleted: boolean;
} {
  const progress = getProgress();
  const exerciseDone = Boolean(progress[moduleId]);
  const videoMap = progress[`${moduleId}_videos`];
  const watchedVideos =
    videoMap && typeof videoMap === 'object'
      ? Object.values(videoMap as ModuleVideoProgress).filter(Boolean).length
      : 0;

  const totalVideos = Math.max(getExpectedVideoCount(moduleId), watchedVideos);
  const videoRatio = totalVideos > 0 ? Math.min(1, watchedVideos / totalVideos) : 0;
  const exerciseRatio = exerciseDone ? 1 : 0;
  const percentage = Math.round(videoRatio * 60 + exerciseRatio * 40);

  return {
    watchedVideos,
    totalVideos,
    exerciseDone,
    percentage,
    isFullyCompleted: exerciseDone && watchedVideos >= totalVideos,
  };
}

export function calculateProgressStats(moduleIds: string[]): {
  completedCount: number;
  total: number;
  percentage: number;
  watchedVideos: number;
  totalVideos: number;
  completedExercises: number;
} {
  let completedCount = 0;
  let watchedVideos = 0;
  let totalVideos = 0;
  let completedExercises = 0;
  let sumPercentage = 0;

  for (const id of moduleIds) {
    const mod = getModuleDetailedStats(id);
    if (mod.isFullyCompleted || mod.exerciseDone) completedCount++;
    if (mod.exerciseDone) completedExercises++;
    watchedVideos += mod.watchedVideos;
    totalVideos += mod.totalVideos;
    sumPercentage += mod.percentage;
  }

  const total = moduleIds.length || 1;
  const percentage = moduleIds.length > 0 ? Math.round(sumPercentage / moduleIds.length) : 0;

  return {
    completedCount,
    total,
    percentage,
    watchedVideos,
    totalVideos,
    completedExercises,
  };
}

function notifyChange(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(PROGRESS_EVENT, {
      detail: {
        email: getUserEmail(),
        progress: getProgress(),
      },
    })
  );
}