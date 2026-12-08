import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { AdminUserSummary, ProjectRecord, PublicProjectPreview } from '../src/types/ipds';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_FILE = path.join(DATA_DIR, 'ipds-store.json');
const FALLBACK_ADMIN_EMAIL = 'allmasters13@gmail.com';
// SHA-256 хэш ключа доступа разработчика (4195) при отсутствии ADMIN_KEY / VITE_ADMIN_KEY
const FALLBACK_ADMIN_KEY_SHA256 =
  'a2730bca63eff58682d6bfca28d39fa7862c99e0340413cba489ce86d989a4d1';

export const ADMIN_EMAIL = (
  (process.env.ADMIN_EMAIL || process.env.VITE_ADMIN_EMAIL || FALLBACK_ADMIN_EMAIL)
    .trim()
    .toLowerCase() || FALLBACK_ADMIN_EMAIL
);

export interface UserAccountRecord {
  email: string;
  accessKeyHash: string;
  accessKeyHint: string;
  createdAt: string;
  lastLoginAt: string;
}

export interface OtpChallengeRecord {
  email: string;
  code: string;
  expiresAt: number;
}

export interface SessionRecord {
  token: string;
  email: string;
  isAdmin: boolean;
  createdAt: string;
}

interface StoreShape {
  users: Record<string, UserAccountRecord>;
  deletedUsers?: Record<string, string>;
  sessions: Record<string, SessionRecord>;
  otps: Record<string, OtpChallengeRecord>;
  projects: Record<string, ProjectRecord>;
}

const DEFAULT_STORE: StoreShape = {
  users: {},
  deletedUsers: {},
  sessions: {},
  otps: {},
  projects: {},
};

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isAdminEmail(email: string): boolean {
  return normalizeEmail(email) === ADMIN_EMAIL;
}

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function verifyDeveloperKey(credential: string): boolean {
  const trimmed = credential.trim();
  if (!trimmed) return false;
  const envKey = (process.env.ADMIN_KEY || process.env.VITE_ADMIN_KEY || '').trim();
  const inputDigest = sha256Buffer(trimmed);
  const expectedDigest = envKey
    ? sha256Buffer(envKey)
    : Buffer.from(FALLBACK_ADMIN_KEY_SHA256, 'hex');
  if (inputDigest.length !== expectedDigest.length) return false;
  return crypto.timingSafeEqual(inputDigest, expectedDigest);
}

function readStore(): StoreShape {
  try {
    ensureDataDir();
    if (!fs.existsSync(STORE_FILE)) {
      return structuredClone(DEFAULT_STORE);
    }
    const raw = fs.readFileSync(STORE_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StoreShape>;
    return {
      users: parsed.users ?? {},
      deletedUsers: parsed.deletedUsers ?? {},
      sessions: parsed.sessions ?? {},
      otps: parsed.otps ?? {},
      projects: parsed.projects ?? {},
    };
  } catch {
    return structuredClone(DEFAULT_STORE);
  }
}

function writeStore(store: StoreShape): void {
  ensureDataDir();
  fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), 'utf-8');
}

/**
 * Создаёт стандартную изолированную пользовательскую сессию для любого валидного E-mail,
 * КРОМЕ E-mail разработчика (для разработчика обязательна проверка ключа через verifyAccessForEmail).
 */
export function ensureUserSession(email: string): {
  user: UserAccountRecord;
  sessionToken: string;
} {
  const normalized = normalizeEmail(email);
  if (!normalized || !normalized.includes('@')) {
    throw new Error('Укажите корректный адрес электронной почты.');
  }
  if (isAdminEmail(normalized)) {
    throw new Error('Для входа разработчика требуется проверка ключа доступа.');
  }

  const store = readStore();
  let user = store.users[normalized];
  const now = new Date().toISOString();

  if (!user) {
    user = {
      email: normalized,
      accessKeyHash: '',
      accessKeyHint: '',
      createdAt: now,
      lastLoginAt: now,
    };
    store.users[normalized] = user;
  } else {
    user.lastLoginAt = now;
  }

  if (store.deletedUsers && store.deletedUsers[normalized]) {
    delete store.deletedUsers[normalized];
  }

  const token = `sess_${crypto.randomBytes(24).toString('hex')}`;
  store.sessions[token] = {
    token,
    email: normalized,
    isAdmin: false,
    createdAt: now,
  };

  writeStore(store);
  return { user, sessionToken: token };
}

export function ensureDeveloperSession(email: string): {
  user: UserAccountRecord;
  sessionToken: string;
} {
  const normalized = normalizeEmail(email);
  if (!isAdminEmail(normalized)) {
    throw new Error('Доступ разработчика разрешён только для подтверждённого E-mail.');
  }

  const store = readStore();
  let user = store.users[normalized];
  const now = new Date().toISOString();

  if (!user) {
    user = {
      email: normalized,
      accessKeyHash: FALLBACK_ADMIN_KEY_SHA256,
      accessKeyHint: 'Ключ разработчика',
      createdAt: now,
      lastLoginAt: now,
    };
    store.users[normalized] = user;
  } else {
    user.lastLoginAt = now;
  }

  const token = `sess_${crypto.randomBytes(24).toString('hex')}`;
  store.sessions[token] = {
    token,
    email: normalized,
    isAdmin: true,
    createdAt: now,
  };

  writeStore(store);
  return { user, sessionToken: token };
}

export function verifyAccessForEmail(
  email: string,
  credential?: string
): {
  valid: boolean;
  reason?: string;
  sessionToken?: string;
  accessKeyHint?: string;
  isAdmin?: boolean;
  projects?: ProjectRecord[];
} {
  const normalized = normalizeEmail(email);
  if (!normalized || !normalized.includes('@')) {
    return {
      valid: false,
      reason: 'Укажите корректный адрес электронной почты.',
    };
  }

  if (isAdminEmail(normalized)) {
    const cleanCred = (credential || '').trim();
    if (!cleanCred || !verifyDeveloperKey(cleanCred)) {
      return {
        valid: false,
        reason: 'Неверный ключ доступа разработчика.',
      };
    }
    const { user, sessionToken } = ensureDeveloperSession(normalized);
    const store = readStore();
    const projects = Object.values(store.projects).sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
    return {
      valid: true,
      sessionToken,
      accessKeyHint: user.accessKeyHint,
      isAdmin: true,
      projects,
    };
  }

  const { user, sessionToken } = ensureUserSession(normalized);
  const store = readStore();
  const userProjects = Object.values(store.projects)
    .filter((p) => normalizeEmail(p.email) === normalized)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

  return {
    valid: true,
    sessionToken,
    accessKeyHint: user.accessKeyHint,
    isAdmin: false,
    projects: userProjects,
  };
}

export function getUserBySessionToken(token: string | undefined): {
  email: string;
  accessKeyHint?: string;
  isAdmin: boolean;
  projects: ProjectRecord[];
} | null {
  if (!token || !token.startsWith('sess_')) return null;
  const store = readStore();
  const sess = store.sessions[token];
  if (!sess) return null;

  const normalized = normalizeEmail(sess.email);
  const isVerifiedAdmin = Boolean(sess.isAdmin && isAdminEmail(normalized));

  // Запрещаем неавторизованную admin-почту без флага isAdmin
  if (isAdminEmail(normalized) && !isVerifiedAdmin) {
    return null;
  }

  const user = store.users[normalized];
  const allProjects = Object.values(store.projects).sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
  const projects = isVerifiedAdmin
    ? allProjects
    : allProjects.filter((p) => normalizeEmail(p.email) === normalized);

  return {
    email: normalized,
    accessKeyHint: user?.accessKeyHint,
    isAdmin: isVerifiedAdmin,
    projects,
  };
}

export function revokeSessionToken(token: string | undefined): void {
  if (!token) return;
  const store = readStore();
  if (store.sessions[token]) {
    delete store.sessions[token];
    writeStore(store);
  }
}

export function upsertProjectRecord(project: ProjectRecord): ProjectRecord {
  const store = readStore();
  const now = new Date().toISOString();
  const existing = store.projects[project.id];
  const normalizedAuthor = normalizeEmail(project.email);
  const saved: ProjectRecord = {
    ...existing,
    ...project,
    email: normalizedAuthor,
    createdAt: existing?.createdAt ?? project.createdAt ?? now,
    updatedAt: now,
  };
  store.projects[saved.id] = saved;
  if (store.deletedUsers && store.deletedUsers[normalizedAuthor]) {
    delete store.deletedUsers[normalizedAuthor];
  }
  writeStore(store);
  return saved;
}

export function getProjectById(id: string): ProjectRecord | null {
  const store = readStore();
  return store.projects[id] ?? null;
}

export function deleteProjectById(id: string, requesterEmail: string, isAdmin = false): boolean {
  const store = readStore();
  const existing = store.projects[id];
  if (!existing) return false;
  if (!isAdmin && normalizeEmail(existing.email) !== normalizeEmail(requesterEmail)) {
    return false;
  }
  delete store.projects[id];
  writeStore(store);
  return true;
}

export function getAllProjectsForAdmin(): ProjectRecord[] {
  const store = readStore();
  return Object.values(store.projects).sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
}

export function deleteUserByEmailForAdmin(targetEmail: string): {
  ok: boolean;
  reason?: string;
} {
  const normalized = normalizeEmail(targetEmail);
  if (!normalized || !normalized.includes('@')) {
    return { ok: false, reason: 'Некорректный адрес электронной почты.' };
  }
  if (isAdminEmail(normalized) || normalized === FALLBACK_ADMIN_EMAIL) {
    return { ok: false, reason: 'Адрес разработчика защищён от удаления.' };
  }

  const store = readStore();
  if (store.users[normalized]) {
    delete store.users[normalized];
  }
  if (!store.deletedUsers) {
    store.deletedUsers = {};
  }
  store.deletedUsers[normalized] = new Date().toISOString();
  writeStore(store);
  return { ok: true };
}

export function getAllUsersForAdmin(): AdminUserSummary[] {
  const store = readStore();
  const map = new Map<string, AdminUserSummary>();
  const deletedUsers = store.deletedUsers ?? {};

  for (const user of Object.values(store.users)) {
    const email = normalizeEmail(user.email);
    if (!email) continue;
    map.set(email, {
      email,
      createdAt: user.createdAt,
      lastActivityAt: user.lastLoginAt || user.createdAt,
      projectCount: 0,
      hasLoggedIn: true,
      hasProjects: false,
    });
  }

  for (const project of Object.values(store.projects)) {
    const email = normalizeEmail(project.email);
    if (!email) continue;
    const existing = map.get(email);
    const createdAt = project.createdAt || project.updatedAt;
    const lastActivityAt = project.updatedAt || project.createdAt;
    const deletedAt = deletedUsers[email];
    const deletedAfterLastProject =
      Boolean(deletedAt) &&
      new Date(deletedAt).getTime() >= new Date(lastActivityAt).getTime();

    if (!existing) {
      if (deletedAfterLastProject) continue;
      map.set(email, {
        email,
        createdAt,
        lastActivityAt,
        projectCount: 1,
        hasLoggedIn: true,
        hasProjects: true,
        fullName: project.fullName?.trim() || undefined,
      });
    } else {
      existing.projectCount += 1;
      existing.hasProjects = true;
      if (new Date(createdAt).getTime() < new Date(existing.createdAt).getTime()) {
        existing.createdAt = createdAt;
      }
      if (new Date(lastActivityAt).getTime() > new Date(existing.lastActivityAt).getTime()) {
        existing.lastActivityAt = lastActivityAt;
      }
      if (!existing.fullName && project.fullName?.trim()) {
        existing.fullName = project.fullName.trim();
      }
    }
  }

  return Array.from(map.values()).sort(
    (a, b) => new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime()
  );
}

export function getPublicProjectPreviews(limit = 5): PublicProjectPreview[] {
  const store = readStore();
  return Object.values(store.projects)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, limit)
    .map((p) => ({
      id: p.id,
      projectName: p.projectName,
      region: p.region,
      customRegion: p.customRegion,
      category: p.category,
      updatedAt: p.updatedAt,
      hasAnalysis: Boolean(p.analysis),
    }));
}

export function maskSecret(value: string): string {
  return sha256(value).slice(0, 8);
}
