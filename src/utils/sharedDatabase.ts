import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  query,
  setDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
import type {
  AdminUserSummary,
  DialogueMessage,
  FinancialInputs,
  ProjectAnalysis,
  ProjectRecord,
  RegionPreset,
} from '../types/ipds';

const FALLBACK_ADMIN_EMAIL = 'allmasters13@gmail.com';
// SHA-256 хэш ключа доступа разработчика (при отсутствии VITE_ADMIN_KEY в сборке)
const FALLBACK_ADMIN_KEY_SHA256 =
  'a2730bca63eff58682d6bfca28d39fa7862c99e0340413cba489ce86d989a4d1';

export const FIRESTORE_COLLECTION_ANALYSES = 'ipds_shared_analyses';
export const FIRESTORE_COLLECTION_USERS = 'ipds_users';
const LS_LOCAL_USERS_REGISTRY = 'ipds_users_registry_v1';
const LS_DELETED_USERS_REGISTRY = 'ipds_deleted_users_v1';

export interface FirebaseEnvConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

function readViteEnv(key: string): string {
  try {
    const env = (import.meta as ImportMeta & { env?: Record<string, unknown> })?.env;
    const raw = env?.[key];
    return typeof raw === 'string' ? raw.trim() : '';
  } catch {
    return '';
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
}

function logFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): string {
  const errMsg = error instanceof Error ? error.message : String(error);
  const info: FirestoreErrorInfo = {
    error: errMsg,
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(info));
  return errMsg;
}

export function getAdminEmail(): string {
  const fromEnv = readViteEnv('VITE_ADMIN_EMAIL').trim().toLowerCase();
  return fromEnv || FALLBACK_ADMIN_EMAIL;
}

export function isCreatorEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return email.trim().toLowerCase() === getAdminEmail();
}

export function getFirebaseConfig(): FirebaseEnvConfig {
  return {
    apiKey: readViteEnv('VITE_FIREBASE_API_KEY'),
    authDomain: readViteEnv('VITE_FIREBASE_AUTH_DOMAIN'),
    projectId: readViteEnv('VITE_FIREBASE_PROJECT_ID'),
    storageBucket: readViteEnv('VITE_FIREBASE_STORAGE_BUCKET'),
    messagingSenderId: readViteEnv('VITE_FIREBASE_MESSAGING_SENDER_ID'),
    appId: readViteEnv('VITE_FIREBASE_APP_ID'),
  };
}

export function isFirestoreConfigured(): boolean {
  const cfg = getFirebaseConfig();
  return Boolean(cfg.apiKey && cfg.projectId && cfg.appId);
}

let cachedApp: FirebaseApp | null = null;
let cachedDb: Firestore | null = null;

function getFirestoreDb(): Firestore | null {
  if (!isFirestoreConfigured()) return null;
  if (cachedDb) return cachedDb;

  const cfg = getFirebaseConfig();
  try {
    const firebaseOptions: Record<string, string> = {
      apiKey: cfg.apiKey,
      projectId: cfg.projectId,
      appId: cfg.appId,
    };
    if (cfg.authDomain) firebaseOptions.authDomain = cfg.authDomain;
    if (cfg.storageBucket) firebaseOptions.storageBucket = cfg.storageBucket;
    if (cfg.messagingSenderId) firebaseOptions.messagingSenderId = cfg.messagingSenderId;

    cachedApp = getApps().length > 0 ? getApp() : initializeApp(firebaseOptions);
    cachedDb = getFirestore(cachedApp);
    return cachedDb;
  } catch (err) {
    console.warn(
      'Firebase initialization skipped (missing or invalid env configuration):',
      err instanceof Error ? err.message : String(err)
    );
    cachedApp = null;
    cachedDb = null;
    return null;
  }
}

let connectionTested = false;

export async function testFirestoreConnection(): Promise<boolean> {
  const db = getFirestoreDb();
  if (!db) return false;
  if (connectionTested) return true;
  connectionTested = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('offline') || msg.toLowerCase().includes('network')) {
      console.warn('Firestore connection check skipped (offline):', msg);
    }
    return false;
  }
}

export interface SharedAnalysisDoc {
  id: string;
  authorEmail?: string;
  author_email?: string;
  fullName?: string;
  full_name?: string;
  projectName?: string;
  project_name?: string;
  region: string;
  customRegion?: string | null;
  custom_region?: string | null;
  category?: string | null;
  businessScope?: string | null;
  business_scope?: string | null;
  activityType?: string | null;
  activity_type?: string | null;
  okedCode?: string | null;
  oked_code?: string | null;
  comment?: string | null;
  currencyCode?: string | null;
  currency_code?: string | null;
  currencySymbol?: string | null;
  currency_symbol?: string | null;
  hasAnalysis?: boolean;
  has_analysis?: boolean;
  verdict?: string | null;
  docsCount?: number | null;
  docs_count?: number | null;
  analysis?: ProjectAnalysis | null;
  manualOverrides?: Partial<FinancialInputs> | null;
  manual_overrides?: Partial<FinancialInputs> | null;
  dialogue?: DialogueMessage[] | null;
  createdAt?: string;
  created_at?: string;
  updatedAt?: string;
  updated_at?: string;
}

const ALLOWED_REGIONS: RegionPreset[] = [
  'Казахстан',
  'РФ',
  'Международный',
  'Свой вариант',
];

/**
 * Firestore отклоняет поля со значением `undefined`.
 * Очищаем объект/массивы рекурсивно перед вызовом setDoc.
 */
export function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

function sanitizeDialogueForSharedDb(dialogue: DialogueMessage[] = []): DialogueMessage[] {
  // Сохраняем только текст диалога и лёгкие имена вложений, без содержимого файлов
  return dialogue.slice(-24).map((msg) => ({
    id: msg.id,
    role: msg.role,
    content: (msg.content || '').slice(0, 6000),
    ...(msg.attachments?.length
      ? {
          attachments: msg.attachments.map((att) => ({
            name: att.name,
            fileType: att.fileType,
            sizeBytes: att.sizeBytes,
          })),
        }
      : {}),
    ...(msg.suggestedOverrides ? { suggestedOverrides: msg.suggestedOverrides } : {}),
    createdAt: msg.createdAt,
  }));
}

/**
 * Формирует облегчённый пакет проекта для Firebase Firestore:
 * паспорт, регион, вид деятельности/ОКЭД, полный анализ (3 контура, переоценка, правовой срез, вердикт)
 * и E-mail автора — СТРОГО БЕЗ исходных файлов (`documents`).
 */
export function buildSharedProjectPayload(project: ProjectRecord): Record<string, unknown> {
  const rawDocsCount =
    project.documents && project.documents.length > 0
      ? project.documents.length
      : project.docsCount ?? 0;
  const docsCount = Math.max(0, Math.min(1000, Math.floor(Number(rawDocsCount) || 0)));
  const authorEmail = (project.email || '').trim().toLowerCase();

  return stripUndefinedDeep({
    id: project.id,
    authorEmail,
    fullName: (project.fullName || '').trim() || authorEmail,
    projectName: (project.projectName || '').trim(),
    region: project.region,
    customRegion: project.region === 'Свой вариант' ? project.customRegion?.trim() || null : null,
    category: project.category?.trim() || null,
    businessScope: project.businessScope?.trim() || null,
    activityType: project.activityType?.trim() || null,
    okedCode: project.okedCode?.trim() || null,
    comment: project.comment?.trim() || null,
    currencyCode: project.currencyCode || 'RUB',
    currencySymbol: project.currencySymbol || '₽',
    hasAnalysis: Boolean(project.analysis),
    verdict: project.analysis?.investmentCommitteeVerdict || null,
    docsCount,
    analysis: project.analysis ?? null,
    manualOverrides: project.manualOverrides ?? {},
    dialogue: sanitizeDialogueForSharedDb(project.dialogue ?? []),
    createdAt: project.createdAt || new Date().toISOString(),
    updatedAt: project.updatedAt || new Date().toISOString(),
  });
}

/**
 * Восстанавливает полноценную карточку ProjectRecord из документа Firestore.
 * Массив `documents` всегда пуст (`[]`), чтобы исходные файлы оставались только на ПК автора.
 */
export function hydrateProjectFromSharedRow(row: SharedAnalysisDoc): ProjectRecord {
  const region: RegionPreset = ALLOWED_REGIONS.includes(row.region as RegionPreset)
    ? (row.region as RegionPreset)
    : 'Казахстан';

  const authorEmail = ((row.authorEmail ?? row.author_email) || '').trim().toLowerCase();
  const fullName = (row.fullName ?? row.full_name) || authorEmail;
  const projectName = (row.projectName ?? row.project_name) || 'Проект';
  const createdAt = row.createdAt ?? row.created_at ?? new Date().toISOString();
  const updatedAt = row.updatedAt ?? row.updated_at ?? new Date().toISOString();
  const rawDocsCount = row.docsCount ?? row.docs_count;

  return {
    id: row.id,
    fullName,
    email: authorEmail,
    projectName,
    region,
    customRegion: (row.customRegion ?? row.custom_region) || undefined,
    category: row.category || undefined,
    businessScope: (row.businessScope ?? row.business_scope) || undefined,
    activityType: (row.activityType ?? row.activity_type) || undefined,
    okedCode: (row.okedCode ?? row.oked_code) || undefined,
    comment: row.comment || undefined,
    currencyCode: (row.currencyCode ?? row.currency_code) || 'RUB',
    currencySymbol: (row.currencySymbol ?? row.currency_symbol) || '₽',
    documents: [],
    docsCount: typeof rawDocsCount === 'number' ? rawDocsCount : 0,
    analysis: row.analysis ?? null,
    manualOverrides: (row.manualOverrides ?? row.manual_overrides) ?? {},
    dialogue: Array.isArray(row.dialogue) ? row.dialogue : [],
    leadSyncStatus: 'synced',
    sharedSyncStatus: 'synced',
    sharedSyncedAt: updatedAt,
    sharedFromDatabase: true,
    createdAt,
    updatedAt,
  };
}

export async function syncProjectToSharedDb(project: ProjectRecord): Promise<{
  synced: boolean;
  status: 'synced' | 'unconfigured' | 'error';
  error?: string;
}> {
  const db = getFirestoreDb();
  if (!db) {
    return { synced: false, status: 'unconfigured' };
  }
  const email = (project.email || '').trim().toLowerCase();
  if (!email || !email.includes('@') || !project.projectName?.trim() || !project.id?.trim()) {
    return { synced: false, status: 'error', error: 'Invalid project author or name' };
  }

  const docPath = `${FIRESTORE_COLLECTION_ANALYSES}/${project.id}`;
  try {
    const payload = buildSharedProjectPayload(project);
    await setDoc(doc(db, FIRESTORE_COLLECTION_ANALYSES, project.id), payload, {
      merge: true,
    });
    return { synced: true, status: 'synced' };
  } catch (err) {
    const errMsg = logFirestoreError(err, OperationType.WRITE, docPath);
    return {
      synced: false,
      status: 'error',
      error: errMsg,
    };
  }
}

export async function fetchMySharedAnalyses(email: string): Promise<{
  ok: boolean;
  configured: boolean;
  projects: ProjectRecord[];
  error?: string;
}> {
  const db = getFirestoreDb();
  const normalized = email.trim().toLowerCase();
  if (!db) {
    return { ok: false, configured: false, projects: [] };
  }
  if (!normalized || !normalized.includes('@')) {
    return { ok: false, configured: true, projects: [] };
  }

  try {
    const q = query(
      collection(db, FIRESTORE_COLLECTION_ANALYSES),
      where('authorEmail', '==', normalized)
    );
    const snap = await getDocs(q);
    const projects = snap.docs
      .map((d) => hydrateProjectFromSharedRow({ ...(d.data() as SharedAnalysisDoc), id: d.id }))
      // Дополнительная строгая изоляция на клиенте: только проекты подтверждённого пользователя
      .filter((p) => (p.email || '').trim().toLowerCase() === normalized)
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

    return { ok: true, configured: true, projects };
  } catch (err) {
    const errMsg = logFirestoreError(err, OperationType.LIST, FIRESTORE_COLLECTION_ANALYSES);
    return {
      ok: false,
      configured: true,
      projects: [],
      error: errMsg,
    };
  }
}

// ============================================================================
// Строгая проверка учётных данных создателя площадки (E-mail + Ключ)
// ============================================================================
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256HexSync(value: string): string {
  const bytes = new TextEncoder().encode(value);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

async function sha256Hex(value: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    try {
      const input = new TextEncoder().encode(value);
      const buf = await crypto.subtle.digest('SHA-256', input);
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      // fallback to pure TS SHA-256
    }
  }
  return sha256HexSync(value);
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i += 1) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

export async function verifyCreatorCredentials(
  email: string,
  adminKey: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    localStorage.removeItem('ipds_creator_key_hash_v1');
  } catch {
    // ignore storage errors
  }

  const normalizedEmail = (email || '').trim().toLowerCase();
  const trimmedKey = (adminKey || '').trim();
  const expectedEmail = getAdminEmail();

  if (!normalizedEmail || !timingSafeEqualStrings(normalizedEmail, expectedEmail)) {
    return {
      ok: false,
      error: `Доступ разрешён только разработчику (${expectedEmail}). Неверный E-mail или ключ доступа.`,
    };
  }

  if (!trimmedKey) {
    return {
      ok: false,
      error: 'Укажите E-mail разработчика и ключ доступа.',
    };
  }

  const envAdminKey = readViteEnv('VITE_ADMIN_KEY');
  const keyMatches = envAdminKey
    ? timingSafeEqualStrings(trimmedKey, envAdminKey)
    : timingSafeEqualStrings(await sha256Hex(trimmedKey), FALLBACK_ADMIN_KEY_SHA256);

  if (!keyMatches) {
    return {
      ok: false,
      error: 'Неверный E-mail разработчика или ключ доступа.',
    };
  }

  return { ok: true };
}

export async function fetchAllSharedAnalysesAsCreator(
  email: string,
  adminKey: string
): Promise<{
  ok: boolean;
  configured: boolean;
  projects: ProjectRecord[];
  error?: string;
}> {
  const normalized = (email || '').trim().toLowerCase();
  const trimmedKey = (adminKey || '').trim();

  if (!normalized || !trimmedKey) {
    return {
      ok: false,
      configured: isFirestoreConfigured(),
      projects: [],
      error: 'Укажите E-mail разработчика и ключ администратора.',
    };
  }

  const authCheck = await verifyCreatorCredentials(normalized, trimmedKey);
  if (!authCheck.ok) {
    return {
      ok: false,
      configured: isFirestoreConfigured(),
      projects: [],
      error: authCheck.error || 'Неверный E-mail разработчика или ключ администратора.',
    };
  }

  const db = getFirestoreDb();
  if (!db) {
    return { ok: false, configured: false, projects: [] };
  }

  try {
    const snap = await getDocs(collection(db, FIRESTORE_COLLECTION_ANALYSES));
    const projects = snap.docs
      .map((d) => hydrateProjectFromSharedRow({ ...(d.data() as SharedAnalysisDoc), id: d.id }))
      .sort((a, b) => {
        const aReady = a.analysis ? 1 : 0;
        const bReady = b.analysis ? 1 : 0;
        if (aReady !== bReady) return bReady - aReady;
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      });

    return {
      ok: true,
      configured: true,
      projects,
    };
  } catch (err) {
    const errMsg = logFirestoreError(err, OperationType.LIST, FIRESTORE_COLLECTION_ANALYSES);
    return {
      ok: false,
      configured: true,
      projects: [],
      error: errMsg.includes('permission-denied') || errMsg.includes('Missing or insufficient permissions')
        ? 'Нет прав чтения Firestore. Проверьте правила безопасности (Rules) в Firebase Console.'
        : errMsg,
    };
  }
}

export async function deleteSharedAnalysis(
  projectId: string,
  email: string,
  adminKey?: string
): Promise<boolean> {
  const db = getFirestoreDb();
  const normalized = (email || '').trim().toLowerCase();
  if (!db || !projectId || !normalized) return false;

  try {
    const docRef = doc(db, FIRESTORE_COLLECTION_ANALYSES, projectId);
    const snap = await getDoc(docRef);
    if (!snap.exists()) return true;

    const data = snap.data() as SharedAnalysisDoc;
    const owner = ((data.authorEmail ?? data.author_email) || '').trim().toLowerCase();

    if (adminKey?.trim()) {
      const check = await verifyCreatorCredentials(normalized, adminKey.trim());
      if (!check.ok) return false;
    } else if (!owner || owner !== normalized) {
      return false;
    }

    await deleteDoc(docRef);
    return true;
  } catch (err) {
    logFirestoreError(err, OperationType.DELETE, `${FIRESTORE_COLLECTION_ANALYSES}/${projectId}`);
    return false;
  }
}

// ============================================================================
// Учёт уникальных пользователей (входы по E-mail и создание проектов)
// ============================================================================
export interface SharedUserDoc {
  email: string;
  firstLoginAt?: string;
  lastActivityAt?: string;
  projectsCount?: number;
  hasLoggedIn?: boolean;
  hasProjects?: boolean;
  status?: 'logged_in_only' | 'created_projects';
  fullName?: string;
  updatedAt?: string;
}

function userDocIdFromEmail(email: string): string {
  return email
    .trim()
    .toLowerCase()
    .replace(/[\/#?[\]\s]/g, '_')
    .slice(0, 160);
}

function pickEarlierIso(a?: string, b?: string): string {
  const ta = a ? new Date(a).getTime() : Number.NaN;
  const tb = b ? new Date(b).getTime() : Number.NaN;
  if (Number.isFinite(ta) && Number.isFinite(tb)) {
    return ta <= tb ? (a as string) : (b as string);
  }
  if (Number.isFinite(ta)) return a as string;
  if (Number.isFinite(tb)) return b as string;
  return new Date().toISOString();
}

function pickLaterIso(a?: string, b?: string): string {
  const ta = a ? new Date(a).getTime() : Number.NaN;
  const tb = b ? new Date(b).getTime() : Number.NaN;
  if (Number.isFinite(ta) && Number.isFinite(tb)) {
    return ta >= tb ? (a as string) : (b as string);
  }
  if (Number.isFinite(ta)) return a as string;
  if (Number.isFinite(tb)) return b as string;
  return new Date().toISOString();
}

function hydrateUserRow(raw: SharedUserDoc): AdminUserSummary | null {
  const email = (raw.email || '').trim().toLowerCase();
  if (!email || !email.includes('@')) return null;
  const projectCount = Math.max(0, Math.floor(Number(raw.projectsCount) || 0));
  const firstLoginAt = raw.firstLoginAt || raw.lastActivityAt || raw.updatedAt || new Date().toISOString();
  const lastActivityAt = raw.lastActivityAt || raw.updatedAt || firstLoginAt;
  const hasProjects = Boolean(raw.hasProjects || raw.status === 'created_projects' || projectCount > 0);
  const hasLoggedIn = Boolean(raw.hasLoggedIn ?? true);

  return {
    email,
    createdAt: firstLoginAt,
    lastActivityAt,
    projectCount,
    hasLoggedIn,
    hasProjects,
    fullName: raw.fullName?.trim() || undefined,
  };
}

function readLocalUsersMap(): Record<string, SharedUserDoc> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(LS_LOCAL_USERS_REGISTRY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, SharedUserDoc>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalUsersMap(map: Record<string, SharedUserDoc>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LS_LOCAL_USERS_REGISTRY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function readDeletedUsersMap(): Record<string, string> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(LS_DELETED_USERS_REGISTRY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, string>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeDeletedUsersMap(map: Record<string, string>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LS_DELETED_USERS_REGISTRY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function markUserDeletedLocally(email: string): void {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return;
  const deletedMap = readDeletedUsersMap();
  deletedMap[normalized] = new Date().toISOString();
  writeDeletedUsersMap(deletedMap);

  const localMap = readLocalUsersMap();
  if (localMap[normalized]) {
    delete localMap[normalized];
    writeLocalUsersMap(localMap);
  }
}

function clearDeletedUserLocally(email: string): void {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return;
  const deletedMap = readDeletedUsersMap();
  if (deletedMap[normalized]) {
    delete deletedMap[normalized];
    writeDeletedUsersMap(deletedMap);
  }
}

export function readLocalUsersRegistry(): AdminUserSummary[] {
  const map = readLocalUsersMap();
  return Object.values(map)
    .map(hydrateUserRow)
    .filter((u): u is AdminUserSummary => Boolean(u))
    .sort((a, b) => new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime());
}

/**
 * Записывает или обновляет запись пользователя (локально и в Firestore `ipds_users`)
 * при входе по E-mail или при создании/сохранении проекта.
 */
export async function recordUserActivity(params: {
  email: string;
  fullName?: string;
  event: 'login' | 'project_saved';
  knownProjectsCount?: number;
}): Promise<void> {
  const normalized = (params.email || '').trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) return;

  clearDeletedUserLocally(normalized);
  const nowIso = new Date().toISOString();
  const localMap = readLocalUsersMap();
  const prevLocal = localMap[normalized];

  const baseCount = Math.max(
    0,
    Math.floor(Number(prevLocal?.projectsCount) || 0),
    Math.floor(Number(params.knownProjectsCount) || 0),
    params.event === 'project_saved' ? 1 : 0
  );
  const baseHasProjects = Boolean(
    prevLocal?.hasProjects || params.event === 'project_saved' || baseCount > 0
  );

  const nextLocalDoc: SharedUserDoc = {
    email: normalized,
    firstLoginAt: pickEarlierIso(prevLocal?.firstLoginAt, nowIso),
    lastActivityAt: pickLaterIso(prevLocal?.lastActivityAt, nowIso),
    projectsCount: baseCount,
    hasLoggedIn: true,
    hasProjects: baseHasProjects,
    status: baseHasProjects ? 'created_projects' : 'logged_in_only',
    ...(params.fullName?.trim()
      ? { fullName: params.fullName.trim() }
      : prevLocal?.fullName
      ? { fullName: prevLocal.fullName }
      : {}),
    updatedAt: nowIso,
  };

  localMap[normalized] = nextLocalDoc;
  writeLocalUsersMap(localMap);

  const db = getFirestoreDb();
  if (!db) return;

  const docId = userDocIdFromEmail(normalized);
  const docRef = doc(db, FIRESTORE_COLLECTION_USERS, docId);
  try {
    let remotePrev: SharedUserDoc | null = null;
    try {
      const snap = await getDoc(docRef);
      if (snap.exists()) {
        remotePrev = snap.data() as SharedUserDoc;
      }
    } catch {
      // Если чтение запрещено правилами, всё равно пытаемся обновить
    }

    const mergedCount = Math.max(
      baseCount,
      Math.floor(Number(remotePrev?.projectsCount) || 0)
    );
    const mergedHasProjects = Boolean(
      baseHasProjects || remotePrev?.hasProjects || mergedCount > 0
    );
    const mergedPayload = stripUndefinedDeep({
      email: normalized,
      firstLoginAt: pickEarlierIso(remotePrev?.firstLoginAt, nextLocalDoc.firstLoginAt),
      lastActivityAt: pickLaterIso(remotePrev?.lastActivityAt, nowIso),
      projectsCount: mergedCount,
      hasLoggedIn: true,
      hasProjects: mergedHasProjects,
      status: mergedHasProjects ? 'created_projects' : 'logged_in_only',
      fullName: params.fullName?.trim() || remotePrev?.fullName || nextLocalDoc.fullName || null,
      updatedAt: nowIso,
    });

    await setDoc(docRef, mergedPayload, { merge: true });
    localMap[normalized] = mergedPayload as SharedUserDoc;
    writeLocalUsersMap(localMap);
  } catch (err) {
    logFirestoreError(err, OperationType.WRITE, `${FIRESTORE_COLLECTION_USERS}/${docId}`);
  }
}

/**
 * Загружает всех уникальных пользователей из Firestore (`ipds_users`) и локального реестра
 * строго для авторизованного администратора / создателя площадки.
 */
export async function fetchAllUsersAsCreator(
  email: string,
  adminKey: string
): Promise<{
  ok: boolean;
  configured: boolean;
  users: AdminUserSummary[];
  error?: string;
}> {
  const normalized = (email || '').trim().toLowerCase();
  const trimmedKey = (adminKey || '').trim();

  if (!normalized || !trimmedKey) {
    return {
      ok: false,
      configured: isFirestoreConfigured(),
      users: [],
      error: 'Укажите E-mail разработчика и ключ администратора.',
    };
  }

  const authCheck = await verifyCreatorCredentials(normalized, trimmedKey);
  if (!authCheck.ok) {
    return {
      ok: false,
      configured: isFirestoreConfigured(),
      users: [],
      error: authCheck.error || 'Неверный E-mail разработчика или ключ администратора.',
    };
  }

  const merged = new Map<string, AdminUserSummary>();
  for (const localUser of readLocalUsersRegistry()) {
    merged.set(localUser.email, localUser);
  }

  const db = getFirestoreDb();
  if (!db) {
    return {
      ok: true,
      configured: false,
      users: Array.from(merged.values()).sort(
        (a, b) => new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime()
      ),
    };
  }

  try {
    const snap = await getDocs(collection(db, FIRESTORE_COLLECTION_USERS));
    for (const d of snap.docs) {
      const hydrated = hydrateUserRow(d.data() as SharedUserDoc);
      if (!hydrated) continue;
      const existing = merged.get(hydrated.email);
      if (!existing) {
        merged.set(hydrated.email, hydrated);
      } else {
        merged.set(hydrated.email, {
          email: hydrated.email,
          createdAt: pickEarlierIso(existing.createdAt, hydrated.createdAt),
          lastActivityAt: pickLaterIso(existing.lastActivityAt, hydrated.lastActivityAt),
          projectCount: Math.max(existing.projectCount, hydrated.projectCount),
          hasLoggedIn: existing.hasLoggedIn || hydrated.hasLoggedIn,
          hasProjects: existing.hasProjects || hydrated.hasProjects,
          fullName: hydrated.fullName || existing.fullName,
        });
      }
    }
    return {
      ok: true,
      configured: true,
      users: Array.from(merged.values()).sort(
        (a, b) => new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime()
      ),
    };
  } catch (err) {
    const errMsg = logFirestoreError(err, OperationType.LIST, FIRESTORE_COLLECTION_USERS);
    return {
      ok: false,
      configured: true,
      users: Array.from(merged.values()).sort(
        (a, b) => new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime()
      ),
      error: errMsg,
    };
  }
}

/**
 * Удаляет запись учёта пользователя по E-mail из Firestore (`ipds_users`)
 * и локального реестра строго по подтверждённым учётным данным разработчика.
 * Сами проекты и отчёты пользователя не затрагиваются.
 */
export async function deleteUserFromRegistryAsCreator(
  targetEmail: string,
  adminEmail: string,
  adminKey: string
): Promise<{
  ok: boolean;
  error?: string;
}> {
  const normalizedTarget = (targetEmail || '').trim().toLowerCase();
  const normalizedAdmin = (adminEmail || '').trim().toLowerCase();
  const trimmedKey = (adminKey || '').trim();

  if (!normalizedTarget || !normalizedTarget.includes('@')) {
    return { ok: false, error: 'Некорректный адрес электронной почты.' };
  }

  if (
    normalizedTarget === getAdminEmail() ||
    normalizedTarget === FALLBACK_ADMIN_EMAIL
  ) {
    return { ok: false, error: 'Адрес разработчика защищён от удаления.' };
  }

  const authCheck = await verifyCreatorCredentials(normalizedAdmin, trimmedKey);
  if (!authCheck.ok) {
    return {
      ok: false,
      error: authCheck.error || 'Неверный E-mail разработчика или ключ доступа.',
    };
  }

  const db = getFirestoreDb();
  if (db) {
    const docId = userDocIdFromEmail(normalizedTarget);
    const docRef = doc(db, FIRESTORE_COLLECTION_USERS, docId);
    try {
      await deleteDoc(docRef);
    } catch (err) {
      const errMsg = logFirestoreError(
        err,
        OperationType.DELETE,
        `${FIRESTORE_COLLECTION_USERS}/${docId}`
      );
      if (
        errMsg.includes('permission-denied') ||
        errMsg.includes('Missing or insufficient permissions')
      ) {
        return {
          ok: false,
          error:
            'Нет прав удаления в Firebase Firestore (ipds_users). Обновите правила безопасности (allow delete: if true;).',
        };
      }
      return { ok: false, error: errMsg };
    }
  }

  markUserDeletedLocally(normalizedTarget);
  return { ok: true };
}

