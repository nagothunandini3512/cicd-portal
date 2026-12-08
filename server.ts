import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { registerAiRoutes } from './server_ai.ts';
import { registerApprovalAndConnectorRoutes } from './server_approvals.ts';

// ---------------------------------------------------------------------------
// Paths & Persistent SQLite Initialization
// ---------------------------------------------------------------------------
const ROOT_DIR = process.cwd();
const DATA_DIR = path.resolve(ROOT_DIR, '.data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'platform.db');
const KEYS_PATH = path.join(DATA_DIR, '.runtime-keys.json');

interface RuntimeKeys {
  jwtSecret: string;
  encryptionKeyHex: string;
}

function loadOrCreateRuntimeKeys(): RuntimeKeys {
  const envJwt = (process.env.JWT_SECRET_KEY || '').trim();
  const envEnc = (process.env.SECRET_ENCRYPTION_KEY || '').trim();

  let fileKeys: Partial<RuntimeKeys> = {};
  if (fs.existsSync(KEYS_PATH)) {
    try {
      fileKeys = JSON.parse(fs.readFileSync(KEYS_PATH, 'utf8'));
    } catch {
      fileKeys = {};
    }
  }

  const jwtSecret =
    envJwt && !envJwt.startsWith('CHANGE_ME')
      ? envJwt
      : fileKeys.jwtSecret || crypto.randomBytes(32).toString('hex');

  const encryptionKeyHex =
    envEnc && !envEnc.startsWith('CHANGE_ME')
      ? crypto.createHash('sha256').update(envEnc).digest('hex')
      : fileKeys.encryptionKeyHex || crypto.randomBytes(32).toString('hex');

  if (!fileKeys.jwtSecret || !fileKeys.encryptionKeyHex) {
    fs.writeFileSync(
      KEYS_PATH,
      JSON.stringify({ jwtSecret, encryptionKeyHex }, null, 2),
      { mode: 0o600 }
    );
  }

  return { jwtSecret, encryptionKeyHex };
}

const RUNTIME_KEYS = loadOrCreateRuntimeKeys();
const AES_KEY = Buffer.from(RUNTIME_KEYS.encryptionKeyHex, 'hex');
const COOKIE_NAME = process.env.SESSION_COOKIE_NAME || 'devforge_session';
const TOKEN_TTL_SECONDS = Math.max(
  60,
  Number(process.env.ACCESS_TOKEN_EXPIRE_MINUTES || '480') * 60
);

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    full_name TEXT NOT NULL,
    organization TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'customer',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS revoked_tokens (
    jti TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    plan TEXT NOT NULL,
    status TEXT NOT NULL,
    namespace TEXT NOT NULL,
    infrastructure_id TEXT,
    idempotency_key TEXT UNIQUE,
    created_at TEXT NOT NULL,
    activated_at TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS provisioning_tasks (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    status TEXT NOT NULL,
    current_step TEXT NOT NULL,
    steps_json TEXT NOT NULL,
    sanitized_logs TEXT NOT NULL DEFAULT '',
    sanitized_error TEXT,
    started_at TEXT,
    completed_at TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS tool_instances (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    tool_type TEXT NOT NULL,
    instance_name TEXT NOT NULL,
    namespace TEXT NOT NULL,
    service_url TEXT,
    status TEXT NOT NULL,
    version TEXT,
    last_health_check TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS encrypted_secrets (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    secret_type TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS github_connections (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    connection_name TEXT NOT NULL,
    authentication_type TEXT NOT NULL,
    credential_reference TEXT NOT NULL,
    installation_id TEXT,
    github_username TEXT,
    scopes_summary TEXT,
    connection_status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS pipelines (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    jenkins_instance_id TEXT NOT NULL,
    pipeline_name TEXT NOT NULL,
    identifier TEXT NOT NULL,
    pipeline_type TEXT NOT NULL,
    repository_url TEXT NOT NULL,
    branch_configuration TEXT NOT NULL,
    jenkinsfile_path TEXT NOT NULL,
    jenkins_job_path TEXT NOT NULL,
    github_connection_id TEXT,
    trigger_configuration TEXT NOT NULL,
    pipeline_configuration TEXT NOT NULL,
    status TEXT NOT NULL,
    pull_request_url TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS pipeline_tasks (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    pipeline_id TEXT NOT NULL,
    status TEXT NOT NULL,
    current_step TEXT NOT NULL,
    steps_json TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS pipeline_executions (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    pipeline_id TEXT NOT NULL,
    build_number INTEGER,
    queue_id INTEGER,
    branch TEXT NOT NULL,
    trigger_type TEXT NOT NULL,
    triggered_by TEXT NOT NULL,
    status TEXT NOT NULL,
    duration_ms INTEGER,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS stage_templates (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    name TEXT NOT NULL,
    identifier TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    application_type TEXT NOT NULL,
    infra_provider TEXT,
    stages_json TEXT NOT NULL,
    is_built_in INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS workspace_states (
    subscription_id TEXT PRIMARY KEY,
    state_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS gitops_entities (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    subscription_id TEXT,
    user_id TEXT,
    actor TEXT NOT NULL,
    category TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    outcome TEXT NOT NULL,
    details TEXT,
    timestamp TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS published_artifacts (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    pipeline_id TEXT NOT NULL,
    branch TEXT NOT NULL,
    build_number INTEGER NOT NULL DEFAULT 0,
    commit_sha TEXT,
    repository TEXT NOT NULL,
    format TEXT NOT NULL DEFAULT 'maven2',
    group_id TEXT NOT NULL DEFAULT '',
    artifact_id TEXT NOT NULL DEFAULT '',
    version TEXT NOT NULL DEFAULT '',
    resolved_version TEXT NOT NULL DEFAULT '',
    is_snapshot INTEGER NOT NULL DEFAULT 0,
    component_id TEXT,
    asset_ids_json TEXT NOT NULL DEFAULT '[]',
    primary_asset_id TEXT NOT NULL DEFAULT '',
    primary_artifact_name TEXT NOT NULL DEFAULT '',
    packaging TEXT NOT NULL DEFAULT 'FILE',
    file_size_bytes INTEGER NOT NULL DEFAULT 0,
    artifact_urls_json TEXT NOT NULL DEFAULT '[]',
    primary_download_url TEXT NOT NULL DEFAULT '',
    checksums_json TEXT NOT NULL DEFAULT '{}',
    assets_json TEXT NOT NULL DEFAULT '[]',
    published_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS build_sonarqube_reports (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    pipeline_id TEXT NOT NULL,
    branch TEXT NOT NULL,
    build_number INTEGER NOT NULL,
    step_key TEXT NOT NULL,
    step_index INTEGER NOT NULL DEFAULT 0,
    step_name TEXT NOT NULL DEFAULT 'SonarQube Scan',
    project_key TEXT NOT NULL,
    qg_status TEXT,
    qg_name TEXT,
    collection_status TEXT NOT NULL DEFAULT 'COMPLETED',
    scanner_status TEXT,
    analysis_id TEXT,
    ce_task_id TEXT,
    dashboard_url TEXT,
    sonarqube_version TEXT,
    sonarqube_edition TEXT,
    supports_branches INTEGER NOT NULL DEFAULT 0,
    overall_metrics_json TEXT NOT NULL DEFAULT '{}',
    new_code_metrics_json TEXT NOT NULL DEFAULT '{}',
    issue_summary_json TEXT NOT NULL DEFAULT '{}',
    qg_conditions_json TEXT NOT NULL DEFAULT '[]',
    measures_json TEXT NOT NULL DEFAULT '{}',
    hotspots_json TEXT NOT NULL DEFAULT '{}',
    analyzed_at TEXT,
    error_detail TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(subscription_id, pipeline_id, branch, build_number, step_key)
  );

  CREATE TABLE IF NOT EXISTS build_sonarqube_issues (
    id TEXT PRIMARY KEY,
    report_id TEXT NOT NULL,
    subscription_id TEXT NOT NULL,
    pipeline_id TEXT NOT NULL,
    branch TEXT NOT NULL,
    build_number INTEGER NOT NULL,
    issue_key TEXT NOT NULL,
    rule TEXT NOT NULL,
    severity TEXT,
    issue_type TEXT,
    software_quality TEXT,
    impact_severity TEXT,
    status TEXT,
    resolution TEXT,
    component TEXT,
    file_path TEXT,
    line INTEGER,
    message TEXT NOT NULL DEFAULT '',
    effort TEXT,
    debt TEXT,
    author TEXT,
    creation_date TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    raw_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    UNIQUE(report_id, issue_key)
  );

  CREATE TABLE IF NOT EXISTS notification_connectors (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    jenkins_instance_id TEXT,
    name TEXT NOT NULL,
    identifier TEXT NOT NULL,
    connector_type TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    smtp_host TEXT,
    smtp_port INTEGER,
    auth_type TEXT NOT NULL DEFAULT 'None',
    smtp_username TEXT,
    from_email TEXT,
    from_name TEXT,
    security_mode TEXT NOT NULL DEFAULT 'STARTTLS',
    test_recipient TEXT,
    is_active_smtp INTEGER NOT NULL DEFAULT 0,
    team_name TEXT,
    channel_name TEXT,
    webhook_host_hint TEXT,
    custom_header_name TEXT,
    credential_reference TEXT,
    jenkins_credential_id TEXT,
    status TEXT NOT NULL DEFAULT 'Unverified',
    jenkins_sync_status TEXT NOT NULL DEFAULT 'Pending',
    jenkins_sync_error TEXT,
    last_tested_at TEXT,
    last_synced_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(subscription_id, identifier)
  );

  CREATE TABLE IF NOT EXISTS build_approval_records (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    pipeline_id TEXT NOT NULL,
    branch TEXT NOT NULL,
    build_number INTEGER NOT NULL,
    stage_name TEXT NOT NULL,
    approval_name TEXT NOT NULL,
    jenkins_input_id TEXT,
    access_mode TEXT NOT NULL DEFAULT 'native_jenkins',
    approval_channel TEXT NOT NULL DEFAULT 'email',
    approval_policy TEXT NOT NULL DEFAULT 'Any',
    min_approvals INTEGER NOT NULL DEFAULT 1,
    authorized_approvers_json TEXT NOT NULL DEFAULT '[]',
    approvals_json TEXT NOT NULL DEFAULT '[]',
    notification_status_json TEXT NOT NULL DEFAULT '{}',
    rejection_strategy TEXT NOT NULL DEFAULT 'Abort',
    timeout_behavior TEXT NOT NULL DEFAULT 'Abort',
    timeout_minutes INTEGER NOT NULL DEFAULT 1440,
    status TEXT NOT NULL DEFAULT 'WaitingApproval',
    jenkins_proceed_url TEXT,
    jenkins_abort_url TEXT,
    decided_by TEXT,
    decided_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(subscription_id, pipeline_id, branch, build_number, stage_name)
  );

  CREATE TABLE IF NOT EXISTS jenkins_approver_mappings (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL,
    user_id TEXT,
    platform_username TEXT NOT NULL,
    email TEXT,
    jenkins_username TEXT NOT NULL,
    permissions_json TEXT NOT NULL DEFAULT '[]',
    sync_status TEXT NOT NULL DEFAULT 'PENDING',
    last_synced_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(subscription_id, jenkins_username)
  );
`);

// ---------------------------------------------------------------------------
// Crypto, Auth, Cookies, CSRF & Validation Helpers
// ---------------------------------------------------------------------------
function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

function slugify(val: string): string {
  return (
    val
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'workspace'
  );
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function b64urlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function b64urlDecode(input: string): Buffer {
  const pad = input.length % 4 === 0 ? '' : '='.repeat(4 - (input.length % 4));
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/') + pad;
  return Buffer.from(normalized, 'base64');
}

interface JwtPayload {
  sub: string;
  username: string;
  role: string;
  jti: string;
  iat: number;
  exp: number;
}

function signJwt(userId: string, username: string, role: string): {
  token: string;
  jti: string;
  expiresAtIso: string;
} {
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + TOKEN_TTL_SECONDS;
  const jti = crypto.randomUUID();
  const header = b64urlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64urlEncode(
    JSON.stringify({ sub: userId, username, role, jti, iat: nowSec, exp: expSec })
  );
  const sig = b64urlEncode(
    crypto.createHmac('sha256', RUNTIME_KEYS.jwtSecret).update(`${header}.${payload}`).digest()
  );
  return {
    token: `${header}.${payload}.${sig}`,
    jti,
    expiresAtIso: new Date(expSec * 1000).toISOString(),
  };
}

function verifyJwt(token: string): JwtPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expectedSig = b64urlEncode(
    crypto.createHmac('sha256', RUNTIME_KEYS.jwtSecret).update(`${header}.${payload}`).digest()
  );
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const decoded = JSON.parse(b64urlDecode(payload).toString('utf8')) as JwtPayload;
    if (!decoded.sub || !decoded.jti || !decoded.exp) return null;
    if (decoded.exp < Math.floor(Date.now() / 1000)) return null;
    const revoked = db
      .prepare('SELECT jti FROM revoked_tokens WHERE jti = ?')
      .get(decoded.jti) as { jti: string } | undefined;
    if (revoked) return null;
    return decoded;
  } catch {
    return null;
  }
}

function encryptJson(data: Record<string, unknown>): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', AES_KEY, iv);
  const plaintext = Buffer.from(JSON.stringify(data), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptJson(ciphertext: string): Record<string, any> {
  const [ivHex, tagHex, encHex] = (ciphertext || '').split(':');
  if (!ivHex || !tagHex || !encHex) return {};
  const decipher = crypto.createDecipheriv('aes-256-gcm', AES_KEY, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encHex, 'hex')),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf8'));
}

function maskSecret(val: string): string {
  const cleaned = (val || '').trim();
  if (cleaned.length <= 4) return '••••••••';
  return `${'•'.repeat(12)}${cleaned.slice(-4)}`;
}

function storeSecret(
  subscriptionId: string,
  secretType: string,
  payload: Record<string, unknown>,
  metadata: Record<string, unknown> = {}
): string {
  const id = makeId('sec');
  db.prepare(
    `INSERT INTO encrypted_secrets (id, subscription_id, secret_type, ciphertext, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, subscriptionId, secretType, encryptJson(payload), JSON.stringify(metadata), nowIso());
  return id;
}

function retrieveSecret(subscriptionId: string, secretId: string): Record<string, any> {
  const row = db
    .prepare('SELECT ciphertext FROM encrypted_secrets WHERE id = ? AND subscription_id = ?')
    .get(secretId, subscriptionId) as { ciphertext: string } | undefined;
  if (!row) return {};
  try {
    return decryptJson(row.ciphertext);
  } catch {
    return {};
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    return (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80')
    );
  }
  return false;
}

function validateExternalHttpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL((rawUrl || '').trim());
  } catch {
    throw new HttpError(400, 'Invalid URL format.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new HttpError(400, 'URL must use https:// or http://.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host === '169.254.169.254' ||
    isPrivateIp(host)
  ) {
    throw new HttpError(400, 'Loopback, private, or metadata addresses are not permitted.');
  }
  return parsed.toString();
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '')
      .toLowerCase()
      .includes('https');
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure: isHttps,
    sameSite: 'lax',
    maxAge: TOKEN_TTL_SECONDS * 1000,
    path: '/',
  });
}

// Simple per-IP in-memory rate limiter for auth endpoints
const authRateMap = new Map<string, { count: number; resetAt: number }>();
function checkRateLimit(req: Request, keyPrefix: string, maxRequests: number): void {
  const ip =
    String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.socket.remoteAddress ||
    'unknown';
  const key = `${keyPrefix}:${ip}`;
  const now = Date.now();
  const entry = authRateMap.get(key);
  if (!entry || entry.resetAt < now) {
    authRateMap.set(key, { count: 1, resetAt: now + 60_000 });
    return;
  }
  entry.count += 1;
  if (entry.count > maxRequests) {
    throw new HttpError(429, 'Too many requests. Please wait a minute and try again.');
  }
}

// ---------------------------------------------------------------------------
// Domain Helpers
// ---------------------------------------------------------------------------
interface UserRow {
  id: string;
  username: string;
  email: string;
  full_name: string;
  organization: string;
  password_hash: string;
  role: string;
  is_active: number;
  created_at: string;
}

interface SubRow {
  id: string;
  user_id: string;
  plan: string;
  status: string;
  namespace: string;
  infrastructure_id: string | null;
  idempotency_key: string | null;
  created_at: string;
  activated_at: string | null;
}

function sanitizeUser(u: UserRow) {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    full_name: u.full_name,
    organization: u.organization,
    role: u.role,
    created_at: u.created_at,
  };
}

function getLatestSubscription(userId: string) {
  const sub = db
    .prepare('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(userId) as SubRow | undefined;
  if (!sub) return null;
  const task = db
    .prepare(
      'SELECT id, status, sanitized_error FROM provisioning_tasks WHERE subscription_id = ? ORDER BY created_at DESC LIMIT 1'
    )
    .get(sub.id) as { id: string; status: string; sanitized_error: string | null } | undefined;
  return {
    id: sub.id,
    plan: sub.plan,
    status: sub.status,
    namespace: sub.namespace,
    created_at: sub.created_at,
    activated_at: sub.activated_at,
    latest_task_id: task?.id || null,
    latest_task_status: task?.status || null,
    latest_task_error: task?.sanitized_error || null,
  };
}

function computeRedirect(user: UserRow, sub: ReturnType<typeof getLatestSubscription>): string {
  if (user.role === 'admin') return '/admin';
  if (!sub) return '/subscribe';
  if (sub.status === 'ACTIVE') return '/pipelines';
  if (sub.latest_task_id) return `/provisioning/${sub.latest_task_id}`;
  return '/subscribe';
}

function addAuditLog(params: {
  subscriptionId: string | null;
  userId: string | null;
  actor: string;
  category: string;
  action: string;
  target: string;
  outcome?: string;
  details?: string;
}) {
  db.prepare(
    `INSERT INTO audit_logs (id, subscription_id, user_id, actor, category, action, target, outcome, details, timestamp)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    makeId('aud'),
    params.subscriptionId,
    params.userId,
    params.actor,
    params.category,
    params.action,
    params.target,
    params.outcome || 'Allowed',
    params.details || null,
    nowIso()
  );
}

// Optional configured admin bootstrap from environment only (never hardcoded)
function ensureConfiguredAdmin() {
  const adminPass = (process.env.PLATFORM_ADMIN_PASSWORD || '').trim();
  const adminUser = (process.env.PLATFORM_ADMIN_USERNAME || 'platform-admin').trim();
  const adminEmail = (process.env.PLATFORM_ADMIN_EMAIL || 'admin@example.com').trim();
  if (!adminPass || adminPass.length < 8) return;
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(adminUser);
  if (!existing) {
    db.prepare(
      `INSERT INTO users (id, username, email, full_name, organization, password_hash, role, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'admin', 1, ?)`
    ).run(
      makeId('usr'),
      adminUser,
      adminEmail,
      'Platform Administrator',
      'Platform Operations',
      hashPassword(adminPass),
      nowIso()
    );
  }
}

interface AuthedRequest extends Request {
  authUser?: UserRow;
  authPayload?: JwtPayload;
  activeSub?: SubRow;
}

function authenticateRequest(req: AuthedRequest, _res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  let token: string | null = null;
  let usedCookie = false;

  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    token = authHeader.slice(7).trim();
  } else {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[COOKIE_NAME]) {
      token = cookies[COOKIE_NAME];
      usedCookie = true;
    }
  }

  if (!token) {
    return next(new HttpError(401, 'Authentication required.'));
  }

  if (usedCookie && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const xReq = req.headers['x-requested-with'];
    if (!xReq) {
      return next(new HttpError(403, 'Missing X-Requested-With CSRF protection header.'));
    }
  }

  const payload = verifyJwt(token);
  if (!payload) {
    return next(new HttpError(401, 'Invalid or expired session token.'));
  }

  const user = db
    .prepare('SELECT * FROM users WHERE id = ? AND is_active = 1')
    .get(payload.sub) as UserRow | undefined;
  if (!user) {
    return next(new HttpError(401, 'User account not found or inactive.'));
  }

  req.authUser = user;
  req.authPayload = payload;
  next();
}

function requireActiveSubscription(req: AuthedRequest, res: Response, next: NextFunction) {
  authenticateRequest(req, res, (err) => {
    if (err) return next(err);
    const sub = db
      .prepare('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(req.authUser!.id) as SubRow | undefined;
    if (!sub || sub.status !== 'ACTIVE') {
      return next(
        new HttpError(403, 'An active subscription is required to access the CI/CD workspace.')
      );
    }
    req.activeSub = sub;
    next();
  });
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  authenticateRequest(req, res, (err) => {
    if (err) return next(err);
    if (req.authUser!.role !== 'admin') {
      return next(new HttpError(403, 'Platform administrator access required.'));
    }
    next();
  });
}

// ---------------------------------------------------------------------------
// Real GitHub REST API Client
// ---------------------------------------------------------------------------
function parseGitHubOwnerRepo(repoUrl: string): { owner: string; repo: string } {
  const cleaned = (repoUrl || '').trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const match = cleaned.match(/github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/i);
  if (match) {
    return { owner: match[1], repo: match[2] };
  }
  const slug = cleaned.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (slug) {
    return { owner: slug[1], repo: slug[2] };
  }
  throw new HttpError(400, `Invalid GitHub repository URL: "${repoUrl}"`);
}

async function githubFetch(endpoint: string, token: string, init: RequestInit = {}) {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'DevForge-CICD-Platform',
    'X-GitHub-Api-Version': '2022-11-28',
    ...((init.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const resp = await fetch(`https://api.github.com${endpoint}`, {
    ...init,
    headers,
  });
  const text = await resp.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { ok: resp.ok, status: resp.status, headers: resp.headers, json, text };
}

function getConnectionToken(subId: string, connId: string): { conn: any; token: string } {
  const conn = db
    .prepare('SELECT * FROM github_connections WHERE id = ? AND subscription_id = ?')
    .get(connId, subId) as any;
  if (!conn) {
    throw new HttpError(404, 'GitHub connection not found.');
  }
  const sec = retrieveSecret(subId, conn.credential_reference);
  const token = sec.access_token || sec.token || '';
  if (!token) {
    throw new HttpError(401, 'Stored GitHub token missing.');
  }
  return { conn, token };
}

function encodeGitHubPath(rawPath: string): string {
  return String(rawPath || '')
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function normalizeAppDirectoryServer(raw?: unknown): string {
  let s = String(raw ?? '').replace(/\\/g, '/').trim();
  if (!s) return './';
  if (/[\0\r\n]/.test(s)) {
    throw new HttpError(400, 'Application directory contains invalid control characters.');
  }
  s = s.replace(/\/{2,}/g, '/');
  const parts = s.split('/').filter((p) => p.length > 0 && p !== '.');
  if (parts.some((p) => p === '..')) {
    throw new HttpError(400, 'Application directory cannot contain ".." parent-directory traversal.');
  }
  while (s.startsWith('./')) s = s.slice(2);
  s = s.replace(/^\/+|\/+$/g, '');
  if (!s || s === '.') return './';
  return s;
}

function toRepoRelDirServer(raw?: unknown): string {
  const norm = normalizeAppDirectoryServer(raw);
  return norm === './' ? '.' : norm;
}

function normalizeJenkinsfilePathServer(raw?: unknown): string {
  let s = String(raw ?? '').replace(/\\/g, '/').trim();
  if (/[\0\r\n]/.test(s)) {
    throw new HttpError(400, 'Jenkinsfile path contains invalid control characters.');
  }
  s = s.replace(/\/{2,}/g, '/');
  const parts = s.split('/').filter((p) => p.length > 0 && p !== '.');
  if (parts.some((p) => p === '..')) {
    throw new HttpError(400, 'Jenkinsfile path cannot contain ".." parent-directory traversal.');
  }
  while (s.startsWith('./')) s = s.slice(2);
  s = s.replace(/^\/+|\/+$/g, '');
  return !s || s === '.' ? 'Jenkinsfile' : s;
}

function deriveJenkinsfilePathServer(appDir?: unknown): string {
  const rel = toRepoRelDirServer(appDir);
  return rel === '.' ? 'Jenkinsfile' : `${rel}/Jenkinsfile`;
}

function normalizeRepoIdServer(repoUrl?: unknown): string {
  const clean = String(repoUrl ?? '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  const m = clean.match(/(?:https?:\/\/[^/]+\/|git@[^:]+:)([^/\s]+\/[^/\s]+?)(?:\.git)?$/i);
  if (m && m[1]) return m[1].replace(/\.git$/i, '').toLowerCase();
  return clean.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '').toLowerCase();
}

function detectStackFromFileNamesServer(
  fileNames: string[],
  appRelDir: string
): {
  detected_build_file: string | null;
  detected_language: string;
  detected_build_tool: string;
  detected_runtime: string;
} {
  const lowerMap = new Map<string, string>();
  for (const fn of fileNames) {
    if (fn) lowerMap.set(fn.toLowerCase(), fn);
  }
  const scope = (f: string) => (appRelDir === '.' || f.includes('/') ? f : `${appRelDir}/${f}`);
  if (lowerMap.has('pom.xml')) {
    return {
      detected_build_file: scope(lowerMap.get('pom.xml')!),
      detected_language: 'Java',
      detected_build_tool: 'Maven',
      detected_runtime: '21',
    };
  }
  if (lowerMap.has('build.gradle.kts')) {
    return {
      detected_build_file: scope(lowerMap.get('build.gradle.kts')!),
      detected_language: 'Java',
      detected_build_tool: 'Gradle',
      detected_runtime: '21',
    };
  }
  if (lowerMap.has('build.gradle')) {
    return {
      detected_build_file: scope(lowerMap.get('build.gradle')!),
      detected_language: 'Java',
      detected_build_tool: 'Gradle',
      detected_runtime: '21',
    };
  }
  if (lowerMap.has('pyproject.toml')) {
    return {
      detected_build_file: scope(lowerMap.get('pyproject.toml')!),
      detected_language: 'Python',
      detected_build_tool: 'Poetry',
      detected_runtime: '3.12',
    };
  }
  if (lowerMap.has('requirements.txt')) {
    return {
      detected_build_file: scope(lowerMap.get('requirements.txt')!),
      detected_language: 'Python',
      detected_build_tool: 'pip',
      detected_runtime: '3.11',
    };
  }
  if (lowerMap.has('package.json')) {
    const tool = lowerMap.has('yarn.lock') ? 'yarn' : 'npm';
    return {
      detected_build_file: scope(lowerMap.get('package.json')!),
      detected_language: 'Node.js',
      detected_build_tool: tool,
      detected_runtime: '20',
    };
  }
  const tf = fileNames.find((f) => f.toLowerCase().endsWith('.tf'));
  if (tf) {
    return {
      detected_build_file: scope(tf),
      detected_language: 'Java',
      detected_build_tool: 'Maven',
      detected_runtime: 'Terraform HCL',
    };
  }
  return {
    detected_build_file: null,
    detected_language: 'Java',
    detected_build_tool: 'Maven',
    detected_runtime: '21',
  };
}

function extractTargetsFromPipelinePayload(
  pipelineType: string,
  branchCfg: any,
  pipeCfg: any,
  jenkinsfilePath: unknown
): Array<{ branch: string; jenkinsfilePath: string }> {
  const appDir = normalizeAppDirectoryServer(
    pipeCfg?.applicationDirectory ??
      pipeCfg?.multibranchConfig?.applicationDirectory ??
      branchCfg?.applicationDirectory ??
      './'
  );
  const defaultJf = normalizeJenkinsfilePathServer(
    jenkinsfilePath || branchCfg?.defaultJenkinsfilePath || deriveJenkinsfilePathServer(appDir)
  );
  if (pipelineType === 'Multibranch') {
    const branches: string[] =
      Array.isArray(branchCfg?.selectedBranches) && branchCfg.selectedBranches.length > 0
        ? branchCfg.selectedBranches
        : ['main'];
    const branchConfigs = branchCfg?.branchConfigs || {};
    return branches.map((br) => ({
      branch: br,
      jenkinsfilePath: normalizeJenkinsfilePathServer(
        branchConfigs?.[br]?.jenkinsfilePath || defaultJf
      ),
    }));
  }
  const singleBranch = String(branchCfg?.branch || pipeCfg?.singleBranch || 'main');
  return [
    {
      branch: singleBranch,
      jenkinsfilePath: normalizeJenkinsfilePathServer(
        branchCfg?.jenkinsfilePath || defaultJf
      ),
    },
  ];
}

function assertNoCrossPipelineJenkinsfileConflict(
  subId: string,
  excludePipelineId: string | null,
  body: any
): void {
  const candidateRepo = normalizeRepoIdServer(body?.repository_url);
  if (!candidateRepo) return;
  const candidateTargets = extractTargetsFromPipelinePayload(
    String(body?.pipeline_type || 'SingleBranch'),
    body?.branch_configuration || {},
    body?.pipeline_configuration || {},
    body?.jenkinsfile_path
  );
  if (candidateTargets.length === 0) return;

  const existingRows = db
    .prepare('SELECT id, pipeline_name, pipeline_type, repository_url, branch_configuration, jenkinsfile_path, pipeline_configuration FROM pipelines WHERE subscription_id = ?')
    .all(subId) as any[];

  for (const row of existingRows) {
    if (excludePipelineId && row.id === excludePipelineId) continue;
    if (normalizeRepoIdServer(row.repository_url) !== candidateRepo) continue;
    const rowBranchCfg = JSON.parse(row.branch_configuration || '{}');
    const rowPipeCfg = JSON.parse(row.pipeline_configuration || '{}');
    const rowTargets = extractTargetsFromPipelinePayload(
      String(row.pipeline_type || 'SingleBranch'),
      rowBranchCfg,
      rowPipeCfg,
      row.jenkinsfile_path
    );
    for (const ct of candidateTargets) {
      const collision = rowTargets.find(
        (et) => et.branch === ct.branch && et.jenkinsfilePath === ct.jenkinsfilePath
      );
      if (collision) {
        throw new HttpError(
          409,
          `Jenkinsfile path conflict: "${ct.jenkinsfilePath}" on branch "${ct.branch}" is already managed by pipeline "${row.pipeline_name}". Choose a unique Application Directory or Jenkinsfile Path.`
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Terraform Validation & Security Sanitizers
// ---------------------------------------------------------------------------
const ALLOWED_TERRAFORM_STAGE_TYPES = new Set([
  'SourceControl',
  'TerraformFormat',
  'TerraformValidate',
  'InfrastructureSecurity',
  'TerraformPlan',
  'Approval',
  'TerraformApply',
  'TerraformDestroy',
  'Custom',
]);

const DISALLOWED_TERRAFORM_STEP_TYPES = new Set([
  'AnsiblePlaybook',
  'AnsibleInventory',
  'AnsibleValidation',
  'ClusterConfiguration',
  'NamespaceManagement',
  'KubernetesResourceDeployment',
]);

const TF_SHELL_META_RE = /[;&|`$><(){}[\]!#*?'"\\\r\n\t]/;
const TF_VAR_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function normalizeTfWorkingDir(rawDir: unknown): string {
  const raw = String(rawDir ?? '.').trim().replace(/^\/+/, '').replace(/\/+$/, '');
  if (!raw || raw === '.') return '';
  if (raw.includes('..') || raw.includes('\\') || raw.includes('\0') || TF_SHELL_META_RE.test(raw) || /\s/.test(raw)) {
    throw new HttpError(400, `Invalid Terraform working directory "${raw}".`);
  }
  const segments = raw.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..')) {
    throw new HttpError(400, `Invalid Terraform working directory "${raw}".`);
  }
  return raw;
}

function validateTfVarFilePathServer(rawPath: unknown): string {
  const raw = String(rawPath ?? '').trim().replace(/^\.\//, '');
  if (!raw || raw.length > 240) {
    throw new HttpError(400, 'Terraform variable file path must be between 1 and 240 characters.');
  }
  if (
    raw.startsWith('/') ||
    raw.startsWith('~') ||
    raw.includes('\\') ||
    raw.includes('\0') ||
    TF_SHELL_META_RE.test(raw) ||
    /\s/.test(raw)
  ) {
    throw new HttpError(400, `Invalid Terraform variable file path "${raw}".`);
  }
  const segments = raw.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..' || s === '.terraform')) {
    throw new HttpError(400, `Unsafe path segment in Terraform variable file "${raw}".`);
  }
  const lower = raw.toLowerCase();
  if (!lower.endsWith('.tfvars') && !lower.endsWith('.tfvars.json')) {
    throw new HttpError(400, `Unsupported Terraform variable file "${raw}": must end in .tfvars or .tfvars.json.`);
  }
  return raw;
}

function isAutoLoadedTfVarFileServer(relPath: string): boolean {
  if (!relPath || relPath.includes('/')) return false;
  const lower = relPath.toLowerCase();
  return (
    lower === 'terraform.tfvars' ||
    lower === 'terraform.tfvars.json' ||
    lower.endsWith('.auto.tfvars') ||
    lower.endsWith('.auto.tfvars.json')
  );
}

function sanitizeTerraformRuntimeVarsServer(rawVars: unknown): any[] {
  if (!Array.isArray(rawVars)) return [];
  const out: any[] = [];
  for (const item of rawVars) {
    if (!item || typeof item !== 'object') continue;
    const key = String(item.key ?? '').trim();
    if (!key) continue;
    if (!TF_VAR_KEY_RE.test(key)) {
      throw new HttpError(
        400,
        `Invalid Terraform variable key "${key}". Keys must start with a letter or underscore and contain only alphanumeric or underscore characters.`
      );
    }
    const isSecret = Boolean(item.isSecret);
    if (isSecret) {
      const credRef = String(item.credentialRef ?? '').trim();
      if (!credRef) {
        throw new HttpError(
          400,
          `Sensitive Terraform runtime variable "${key}" requires a credential reference.`
        );
      }
      out.push({
        key,
        value: '',
        isSecret: true,
        credentialRef: credRef,
      });
    } else {
      out.push({
        key,
        value: String(item.value ?? ''),
        isSecret: false,
      });
    }
  }
  return out;
}

function validateAndSanitizeTerraformStages(stages: any[]): void {
  if (!Array.isArray(stages)) return;
  for (const stage of stages) {
    if (!stage || typeof stage !== 'object') continue;
    const stageType = String(stage.type || '');
    if (!ALLOWED_TERRAFORM_STAGE_TYPES.has(stageType)) {
      throw new HttpError(
        400,
        `Stage type "${stageType}" is not supported in Terraform pipelines.`
      );
    }
    if (Array.isArray(stage.steps)) {
      for (const step of stage.steps) {
        if (!step || typeof step !== 'object') continue;
        if (DISALLOWED_TERRAFORM_STEP_TYPES.has(String(step.type || ''))) {
          throw new HttpError(
            400,
            `Step type "${step.type}" is not supported in Terraform pipelines.`
          );
        }
        if (step.config && typeof step.config === 'object') {
          if (step.config.workingDirectory !== undefined) {
            normalizeTfWorkingDir(step.config.workingDirectory);
          }
          if (step.type === 'TerraformApply') {
            step.config.usePlanFile = true;
            step.config.planOutFile = String(step.config.planOutFile || 'tfplan').trim() || 'tfplan';
            delete step.config.selectedVarFiles;
            delete step.config.autoLoadedVarFiles;
            delete step.config.runtimeVars;
            delete step.config.varFile;
          } else {
            if (Array.isArray(step.config.selectedVarFiles)) {
              step.config.selectedVarFiles = step.config.selectedVarFiles.map((f: unknown) =>
                validateTfVarFilePathServer(f)
              );
            }
            if (Array.isArray(step.config.autoLoadedVarFiles)) {
              step.config.autoLoadedVarFiles = step.config.autoLoadedVarFiles.map((f: unknown) =>
                validateTfVarFilePathServer(f)
              );
            }
            if (step.config.runtimeVars !== undefined) {
              step.config.runtimeVars = sanitizeTerraformRuntimeVarsServer(step.config.runtimeVars);
            }
          }
        }
      }
    }
  }
}

function sanitizeTerraformInfraDefaults(defaults: any): void {
  if (!defaults || typeof defaults !== 'object') return;
  if (defaults.workingDirectory !== undefined) {
    normalizeTfWorkingDir(defaults.workingDirectory);
  }
  if (Array.isArray(defaults.selectedVarFiles)) {
    defaults.selectedVarFiles = defaults.selectedVarFiles.map((f: unknown) =>
      validateTfVarFilePathServer(f)
    );
  }
  if (Array.isArray(defaults.autoLoadedVarFiles)) {
    defaults.autoLoadedVarFiles = defaults.autoLoadedVarFiles.map((f: unknown) =>
      validateTfVarFilePathServer(f)
    );
  }
  if (defaults.runtimeVars !== undefined) {
    defaults.runtimeVars = sanitizeTerraformRuntimeVarsServer(defaults.runtimeVars);
  }
}

function validateAndSanitizeTerraformPipelinePayload(body: any): void {
  const pipeCfg = body?.pipeline_configuration;
  const branchCfg = body?.branch_configuration;
  const appType = pipeCfg?.applicationType;
  const infraProvider = pipeCfg?.infraProvider || 'Terraform';
  if (appType !== 'Infrastructure' || infraProvider !== 'Terraform') return;

  sanitizeTerraformInfraDefaults(pipeCfg?.infraAwsDefaults);
  if (Array.isArray(pipeCfg?.stages)) {
    validateAndSanitizeTerraformStages(pipeCfg.stages);
  }
  if (Array.isArray(branchCfg?.sharedStages)) {
    validateAndSanitizeTerraformStages(branchCfg.sharedStages);
  }
  if (branchCfg?.branchConfigs && typeof branchCfg.branchConfigs === 'object') {
    for (const bVal of Object.values(branchCfg.branchConfigs) as any[]) {
      if (!bVal || typeof bVal !== 'object') continue;
      sanitizeTerraformInfraDefaults(bVal);
      if (Array.isArray(bVal.stages)) {
        validateAndSanitizeTerraformStages(bVal.stages);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Express App & API Routes
// ---------------------------------------------------------------------------
async function createApp() {
  const app = express();
  app.set('trust proxy', 1);

  const configuredBackend = (process.env.BACKEND_URL || '').trim().replace(/\/+$/, '');
  if (configuredBackend) {
    app.use('/api', async (req: Request, res: Response) => {
      try {
        const target = `${configuredBackend}${req.originalUrl}`;
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (k.toLowerCase() === 'host' || v === undefined) continue;
          headers.set(k, Array.isArray(v) ? v.join(', ') : v);
        }
        const chunks: Buffer[] = [];
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
        }
        const upstream = await fetch(target, {
          method: req.method,
          headers,
          body: chunks.length ? Buffer.concat(chunks) : undefined,
        });
        res.status(upstream.status);
        upstream.headers.forEach((value, key) => {
          if (key.toLowerCase() !== 'transfer-encoding') {
            res.setHeader(key, value);
          }
        });
        if (!upstream.body) {
          res.end();
          return;
        }
        const reader = upstream.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(value);
        }
        res.end();
      } catch (err: any) {
        res.status(502).json({
          detail: `Failed to connect to external FastAPI backend at ${configuredBackend}: ${err?.message || 'Connection failed'}`,
        });
      }
    });
  } else {
    app.use('/api', express.json({ limit: '5mb' }));

    // Health check
    app.get('/api/health', (_req, res) => {
      res.json({ status: 'ok', mode: 'standalone-node-sqlite' });
    });

    // ---------------- Auth Routes ----------------
    app.post('/api/auth/register', (req, res, next) => {
      try {
        checkRateLimit(req, 'register', 15);
        const { full_name, organization, email, username, password, confirm_password } = req.body || {};

        if (!full_name || String(full_name).trim().length < 2) {
          throw new HttpError(400, 'Full name must be at least 2 characters.');
        }
        if (!organization || String(organization).trim().length < 2) {
          throw new HttpError(400, 'Organization name must be at least 2 characters.');
        }
        const cleanEmail = String(email || '').trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
          throw new HttpError(400, 'Please enter a valid work email address.');
        }
        const cleanUsername = String(username || '').trim();
        if (!/^[a-zA-Z0-9_.-]{3,64}$/.test(cleanUsername)) {
          throw new HttpError(
            400,
            'Username must be 3-64 characters using letters, numbers, dots, underscores, or hyphens.'
          );
        }
        if (!password || String(password).length < 8) {
          throw new HttpError(400, 'Password must be at least 8 characters long.');
        }
        if (password !== confirm_password) {
          throw new HttpError(400, 'Password and Confirm Password do not match.');
        }

        const existingUser = db
          .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = ?')
          .get(cleanUsername, cleanEmail);
        if (existingUser) {
          throw new HttpError(409, 'An account with this username or email already exists.');
        }

        const userId = makeId('usr');
        const createdAt = nowIso();
        db.prepare(
          `INSERT INTO users (id, username, email, full_name, organization, password_hash, role, is_active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'customer', 1, ?)`
        ).run(
          userId,
          cleanUsername,
          cleanEmail,
          String(full_name).trim(),
          String(organization).trim(),
          hashPassword(String(password)),
          createdAt
        );

        const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as unknown as UserRow;
        const { token, expiresAtIso } = signJwt(user.id, user.username, user.role);
        setSessionCookie(req, res, token);

        addAuditLog({
          subscriptionId: null,
          userId: user.id,
          actor: user.username,
          category: 'Auth',
          action: 'Registered new customer account',
          target: user.organization,
        });

        res.status(201).json({
          access_token: token,
          token_type: 'bearer',
          expires_at: expiresAtIso,
          user: sanitizeUser(user),
          subscription: null,
          redirect_to: '/subscribe',
        });
      } catch (err) {
        next(err);
      }
    });

    app.post('/api/auth/login', (req, res, next) => {
      try {
        checkRateLimit(req, 'login', 20);
        ensureConfiguredAdmin();
        const { username, password } = req.body || {};
        const loginInput = String(username || '').trim();
        const rawPassword = String(password || '');
        if (!loginInput || !rawPassword) {
          throw new HttpError(400, 'Username/email and password are required.');
        }

        const user = db
          .prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)')
          .get(loginInput, loginInput) as UserRow | undefined;

        if (!user || !user.is_active || !verifyPassword(rawPassword, user.password_hash)) {
          throw new HttpError(401, 'Invalid username or password.');
        }

        const sub = getLatestSubscription(user.id);
        const { token, expiresAtIso } = signJwt(user.id, user.username, user.role);
        setSessionCookie(req, res, token);

        res.json({
          access_token: token,
          token_type: 'bearer',
          expires_at: expiresAtIso,
          user: sanitizeUser(user),
          subscription: sub,
          redirect_to: computeRedirect(user, sub),
        });
      } catch (err) {
        next(err);
      }
    });

    app.post('/api/auth/logout', authenticateRequest, (req: AuthedRequest, res) => {
      if (req.authPayload?.jti) {
        db.prepare('INSERT OR IGNORE INTO revoked_tokens (jti, expires_at) VALUES (?, ?)').run(
          req.authPayload.jti,
          req.authPayload.exp
        );
      }
      res.clearCookie(COOKIE_NAME, { path: '/' });
      res.json({ status: 'logged_out', username: req.authUser?.username });
    });

    app.get('/api/auth/me', authenticateRequest, (req: AuthedRequest, res) => {
      const user = req.authUser!;
      const sub = getLatestSubscription(user.id);
      res.json({
        user: sanitizeUser(user),
        subscription: sub,
        redirect_to: computeRedirect(user, sub),
      });
    });

    // ---------------- Subscription & Provisioning Routes ----------------
    app.post('/api/subscriptions', authenticateRequest, (req: AuthedRequest, res, next) => {
      try {
        const user = req.authUser!;
        const plan = String(req.body?.plan || 'dedicated-cicd-saas');
        const idempotencyKey = req.body?.idempotency_key ? String(req.body.idempotency_key) : null;

        if (idempotencyKey) {
          const existing = db
            .prepare('SELECT * FROM subscriptions WHERE idempotency_key = ? AND user_id = ?')
            .get(idempotencyKey, user.id) as SubRow | undefined;
          if (existing) {
            const existingTask = db
              .prepare(
                'SELECT id FROM provisioning_tasks WHERE subscription_id = ? ORDER BY created_at DESC LIMIT 1'
              )
              .get(existing.id) as { id: string } | undefined;
            return res.status(202).json({
              subscription_id: existing.id,
              provisioning_task_id: existingTask?.id || '',
              status: existing.status,
              namespace: existing.namespace,
            });
          }
        }

        const existingSub = db
          .prepare('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1')
          .get(user.id) as SubRow | undefined;
        if (existingSub && existingSub.status === 'ACTIVE') {
          const existingTask = db
            .prepare(
              'SELECT id FROM provisioning_tasks WHERE subscription_id = ? ORDER BY created_at DESC LIMIT 1'
            )
            .get(existingSub.id) as { id: string } | undefined;
          return res.status(202).json({
            subscription_id: existingSub.id,
            provisioning_task_id: existingTask?.id || makeId('prov'),
            status: existingSub.status,
            namespace: existingSub.namespace,
          });
        }

        const subId = makeId('sub');
        const ns = `tenant-${slugify(user.organization)}-${subId.slice(-6)}`;
        const createdAt = nowIso();
        const taskId = makeId('prov');

        const jenkinsConfigured = Boolean((process.env.JENKINS_URL || '').trim());
        const argocdConfigured = Boolean((process.env.ARGOCD_URL || '').trim());

        const steps = [
          {
            key: 'validate_account',
            label: 'Validate tenant & subscription order',
            status: 'Completed',
            started_at: createdAt,
            completed_at: createdAt,
            message: `Verified account ${user.username} (${user.organization}).`,
          },
          {
            key: 'allocate_namespace',
            label: 'Allocate isolated tenant workspace namespace',
            status: 'Completed',
            started_at: createdAt,
            completed_at: createdAt,
            message: `Assigned tenant isolation boundary: ${ns}`,
          },
          {
            key: 'init_vault',
            label: 'Initialize tenant encrypted credential store (AES-256-GCM)',
            status: 'Completed',
            started_at: createdAt,
            completed_at: createdAt,
            message: 'Per-tenant secret store ready.',
          },
          {
            key: 'toolchain_check',
            label: 'Check external Jenkins / Argo CD / Ansible runner attachment',
            status: 'Completed',
            started_at: createdAt,
            completed_at: createdAt,
            message:
              jenkinsConfigured || argocdConfigured
                ? 'External toolchain endpoints detected from environment.'
                : 'Workspace active in app mode. Connect Jenkins/Argo CD via FastAPI + Ansible stack for cluster builds.',
          },
        ];

        const logs = [
          `[${createdAt}] Tenant subscription ${subId} created for organization "${user.organization}".`,
          `[${createdAt}] Tenant namespace scope initialized: ${ns}`,
          `[${createdAt}] Encrypted credential store ready (AES-256-GCM).`,
          `[${createdAt}] Jenkins endpoint configured: ${jenkinsConfigured ? 'yes' : 'no (connect via external Ansible/FastAPI stack when ready)'}`,
          `[${createdAt}] Argo CD endpoint configured: ${argocdConfigured ? 'yes' : 'no (connect via external Ansible/FastAPI stack when ready)'}`,
          `[${createdAt}] Tenant CI/CD Studio & GitOps workspace activated.`,
        ].join('\n');

        db.prepare(
          `INSERT INTO subscriptions (id, user_id, plan, status, namespace, infrastructure_id, idempotency_key, created_at, activated_at)
           VALUES (?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?)`
        ).run(subId, user.id, plan, ns, 'workspace-local', idempotencyKey, createdAt, createdAt);

        db.prepare(
          `INSERT INTO provisioning_tasks (id, subscription_id, status, current_step, steps_json, sanitized_logs, sanitized_error, started_at, completed_at, created_at)
           VALUES (?, ?, 'COMPLETED', 'toolchain_check', ?, ?, NULL, ?, ?, ?)`
        ).run(taskId, subId, JSON.stringify(steps), logs, createdAt, createdAt, createdAt);

        const sonarConfigured = Boolean((process.env.SONARQUBE_URL || '').trim());
        const nexusConfigured = Boolean((process.env.NEXUS_URL || '').trim());
        const tools = [
          {
            type: 'jenkins',
            name: `${ns}-jenkins`,
            url: (process.env.JENKINS_URL || '').trim() || null,
            status: jenkinsConfigured ? 'ACTIVE' : 'EXTERNAL_REQUIRED',
          },
          {
            type: 'argocd',
            name: `${ns}-argocd`,
            url: (process.env.ARGOCD_URL || '').trim() || null,
            status: argocdConfigured ? 'ACTIVE' : 'EXTERNAL_REQUIRED',
          },
          {
            type: 'sonarqube',
            name: `${ns}-sonarqube`,
            url: (process.env.SONARQUBE_URL || '').trim() || null,
            status: sonarConfigured ? 'ACTIVE' : 'EXTERNAL_REQUIRED',
          },
          {
            type: 'nexus',
            name: `${ns}-nexus`,
            url: (process.env.NEXUS_URL || '').trim() || null,
            status: nexusConfigured ? 'ACTIVE' : 'EXTERNAL_REQUIRED',
          },
        ];
        for (const t of tools) {
          db.prepare(
            `INSERT INTO tool_instances (id, subscription_id, tool_type, instance_name, namespace, service_url, status, version, last_health_check, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
          ).run(makeId('tool'), subId, t.type, t.name, ns, t.url, t.status, createdAt, createdAt);
        }

        addAuditLog({
          subscriptionId: subId,
          userId: user.id,
          actor: user.username,
          category: 'Subscription',
          action: 'Activated tenant workspace subscription',
          target: ns,
        });

        res.status(202).json({
          subscription_id: subId,
          provisioning_task_id: taskId,
          status: 'ACTIVE',
          namespace: ns,
        });
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/subscriptions/current', authenticateRequest, (req: AuthedRequest, res, next) => {
      const sub = getLatestSubscription(req.authUser!.id);
      if (!sub) return next(new HttpError(404, 'No subscription found.'));
      res.json(sub);
    });

    app.get('/api/subscriptions/current/status', authenticateRequest, (req: AuthedRequest, res, next) => {
      const sub = getLatestSubscription(req.authUser!.id);
      if (!sub) return next(new HttpError(404, 'No subscription found.'));
      res.json(sub);
    });

    app.get('/api/subscriptions/current/tools', authenticateRequest, (req: AuthedRequest, res) => {
      const sub = getLatestSubscription(req.authUser!.id);
      if (!sub) return res.json([]);
      const rows = db
        .prepare('SELECT * FROM tool_instances WHERE subscription_id = ? ORDER BY tool_type ASC')
        .all(sub.id) as any[];
      res.json(
        rows.map((t) => ({
          tool_type: t.tool_type,
          instance_name: t.instance_name,
          status: t.status,
          version: t.version,
          service_url: t.service_url || null,
          last_health_check: t.last_health_check,
          created_at: t.created_at,
        }))
      );
    });

    app.get('/api/provisioning/:taskId', authenticateRequest, (req: AuthedRequest, res, next) => {
      const row = db
        .prepare(
          `SELECT pt.* FROM provisioning_tasks pt
           JOIN subscriptions s ON s.id = pt.subscription_id
           WHERE pt.id = ? AND (s.user_id = ? OR ? = 'admin')`
        )
        .get(req.params.taskId, req.authUser!.id, req.authUser!.role) as any;
      if (!row) return next(new HttpError(404, 'Provisioning task not found.'));
      res.json({
        id: row.id,
        subscription_id: row.subscription_id,
        status: row.status,
        current_step: row.current_step,
        steps: JSON.parse(row.steps_json),
        sanitized_logs: row.sanitized_logs,
        sanitized_error: row.sanitized_error,
        started_at: row.started_at,
        completed_at: row.completed_at,
      });
    });

    app.get('/api/provisioning/:taskId/events', authenticateRequest, (req: AuthedRequest, res, next) => {
      const row = db
        .prepare(
          `SELECT pt.* FROM provisioning_tasks pt
           JOIN subscriptions s ON s.id = pt.subscription_id
           WHERE pt.id = ? AND (s.user_id = ? OR ? = 'admin')`
        )
        .get(req.params.taskId, req.authUser!.id, req.authUser!.role) as any;
      if (!row) return next(new HttpError(404, 'Provisioning task not found.'));

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const snapshot = {
        type: 'snapshot',
        task: {
          id: row.id,
          subscription_id: row.subscription_id,
          status: row.status,
          current_step: row.current_step,
          steps: JSON.parse(row.steps_json),
          sanitized_logs: row.sanitized_logs,
          sanitized_error: row.sanitized_error,
          started_at: row.started_at,
          completed_at: row.completed_at,
        },
      };
      res.write(`data: ${JSON.stringify(snapshot)}\n\n`);
      res.end();
    });

    app.post('/api/provisioning/:taskId/retry', authenticateRequest, (req: AuthedRequest, res, next) => {
      const row = db
        .prepare(
          `SELECT pt.* FROM provisioning_tasks pt
           JOIN subscriptions s ON s.id = pt.subscription_id
           WHERE pt.id = ? AND (s.user_id = ? OR ? = 'admin')`
        )
        .get(req.params.taskId, req.authUser!.id, req.authUser!.role) as any;
      if (!row) return next(new HttpError(404, 'Provisioning task not found.'));
      res.json({
        id: row.id,
        subscription_id: row.subscription_id,
        status: row.status,
        current_step: row.current_step,
        steps: JSON.parse(row.steps_json),
        sanitized_logs: row.sanitized_logs,
        sanitized_error: row.sanitized_error,
        started_at: row.started_at,
        completed_at: row.completed_at,
      });
    });

    // ---------------- Real GitHub Integration Routes ----------------
    app.get('/api/github/connections', requireActiveSubscription, (req: AuthedRequest, res) => {
      const rows = db
        .prepare(
          'SELECT * FROM github_connections WHERE subscription_id = ? ORDER BY created_at DESC'
        )
        .all(req.activeSub!.id) as any[];
      res.json(
        rows.map((r) => {
          const sec = retrieveSecret(req.activeSub!.id, r.credential_reference);
          return {
            id: r.id,
            connection_name: r.connection_name,
            authentication_type: r.authentication_type,
            github_username: r.github_username,
            scopes_summary: r.scopes_summary,
            connection_status: r.connection_status,
            masked_token: maskSecret(sec.access_token || ''),
            created_at: r.created_at,
          };
        })
      );
    });

    app.post('/api/github/connections', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        const {
          connection_name,
          authentication_type = 'PersonalAccessToken',
          access_token,
          installation_id = null,
          test_connection = true,
        } = req.body || {};

        if (!access_token || !String(access_token).trim()) {
          throw new HttpError(400, 'GitHub Personal Access Token is required.');
        }
        const cleanToken = String(access_token).trim();
        let ghUsername: string | null = null;
        let scopes = '';

        if (test_connection) {
          const gh = await githubFetch('/user', cleanToken);
          if (!gh.ok) {
            throw new HttpError(
              400,
              gh.json?.message
                ? `GitHub authentication failed (${gh.status}): ${gh.json.message}`
                : `GitHub authentication failed (${gh.status}).`
            );
          }
          ghUsername = gh.json?.login || null;
          scopes = gh.headers.get('x-oauth-scopes') || '';
        }

        const credRef = storeSecret(subId, 'github_pat', { access_token: cleanToken }, { connection_name });
        const id = makeId('ghc');
        const createdAt = nowIso();
        db.prepare(
          `INSERT INTO github_connections
           (id, subscription_id, connection_name, authentication_type, credential_reference, installation_id, github_username, scopes_summary, connection_status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Connected', ?)`
        ).run(
          id,
          subId,
          String(connection_name || ghUsername || 'GitHub Connection').trim(),
          String(authentication_type),
          credRef,
          installation_id,
          ghUsername,
          scopes,
          createdAt
        );

        addAuditLog({
          subscriptionId: subId,
          userId: req.authUser!.id,
          actor: req.authUser!.username,
          category: 'GitHub',
          action: `Connected GitHub account '${ghUsername || connection_name}'`,
          target: String(connection_name || 'GitHub'),
        });

        res.status(201).json({
          id,
          connection_name: String(connection_name || ghUsername || 'GitHub Connection').trim(),
          authentication_type: String(authentication_type),
          github_username: ghUsername,
          scopes_summary: scopes,
          connection_status: 'Connected',
          masked_token: maskSecret(cleanToken),
          created_at: createdAt,
        });
      } catch (err) {
        next(err);
      }
    });

    app.post('/api/github/connections/test', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        let token = String(req.body?.access_token || '').trim();
        if (!token && req.body?.connection_id) {
          token = getConnectionToken(subId, String(req.body.connection_id)).token;
        }
        if (!token) {
          throw new HttpError(400, 'Provide connection_id or access_token.');
        }

        const ghUser = await githubFetch('/user', token);
        if (!ghUser.ok) {
          throw new HttpError(
            400,
            ghUser.json?.message || `GitHub verification failed (${ghUser.status}).`
          );
        }

        let repoCheck = null;
        if (req.body?.repo_url) {
          const { owner, repo } = parseGitHubOwnerRepo(String(req.body.repo_url));
          const ghRepo = await githubFetch(`/repos/${owner}/${repo}`, token);
          if (!ghRepo.ok) {
            throw new HttpError(
              ghRepo.status === 404 ? 404 : 400,
              ghRepo.json?.message || `Unable to access repository ${owner}/${repo}.`
            );
          }
          repoCheck = {
            full_name: ghRepo.json?.full_name,
            default_branch: ghRepo.json?.default_branch,
          };
        }

        res.json({
          status: 'ok',
          user: { login: ghUser.json?.login, scopes: ghUser.headers.get('x-oauth-scopes') || '' },
          repository: repoCheck,
        });
      } catch (err) {
        next(err);
      }
    });

    app.delete('/api/github/connections/:connectionId', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      const info = db
        .prepare('DELETE FROM github_connections WHERE id = ? AND subscription_id = ?')
        .run(req.params.connectionId, req.activeSub!.id);
      if (info.changes === 0) return next(new HttpError(404, 'GitHub connection not found.'));
      res.json({ status: 'deleted', id: req.params.connectionId });
    });

    app.get('/api/github/repositories', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const connId = String(req.query.connection_id || '');
        const { token } = getConnectionToken(req.activeSub!.id, connId);
        const gh = await githubFetch('/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member', token);
        if (!gh.ok) {
          throw new HttpError(400, gh.json?.message || `GitHub API error (${gh.status}).`);
        }
        const repos = (Array.isArray(gh.json) ? gh.json : []).map((r: any) => ({
          id: r.id,
          name: r.name,
          full_name: r.full_name,
          html_url: r.html_url,
          clone_url: r.clone_url,
          private: Boolean(r.private),
          default_branch: r.default_branch || 'main',
          permissions: r.permissions || null,
        }));
        res.json(repos);
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/github/branches', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const connId = String(req.query.connection_id || '');
        const repoUrl = String(req.query.repo_url || '');
        const appDir = normalizeAppDirectoryServer(req.query.application_directory ?? './');
        const appRel = toRepoRelDirServer(appDir);
        const jenkinsfilePath = normalizeJenkinsfilePathServer(
          req.query.jenkinsfile_path || deriveJenkinsfilePathServer(appDir)
        );
        const { token } = getConnectionToken(req.activeSub!.id, connId);
        const { owner, repo } = parseGitHubOwnerRepo(repoUrl);

        const gh = await githubFetch(`/repos/${owner}/${repo}/branches?per_page=100`, token);
        if (!gh.ok) {
          throw new HttpError(400, gh.json?.message || `Failed to fetch branches (${gh.status}).`);
        }
        const branches = Array.isArray(gh.json) ? gh.json : [];
        const dirEndpointSuffix = appRel === '.' ? '' : encodeGitHubPath(appRel);
        const jfEncoded = encodeGitHubPath(jenkinsfilePath);

        const detailed = await Promise.all(
          branches.map(async (b: any, idx: number) => {
            if (idx >= 20) {
              return {
                name: b.name,
                commit_sha: b.commit?.sha || '',
                protected: Boolean(b.protected),
                has_jenkinsfile: false,
                detected_build_file: null,
                detected_language: 'Java',
                detected_build_tool: 'Maven',
                detected_runtime: '21',
              };
            }
            const dirEndpoint = dirEndpointSuffix
              ? `/repos/${owner}/${repo}/contents/${dirEndpointSuffix}?ref=${encodeURIComponent(b.name)}`
              : `/repos/${owner}/${repo}/contents/?ref=${encodeURIComponent(b.name)}`;
            const [dirRes, jfRes] = await Promise.all([
              githubFetch(dirEndpoint, token),
              githubFetch(
                `/repos/${owner}/${repo}/contents/${jfEncoded}?ref=${encodeURIComponent(b.name)}`,
                token
              ),
            ]);
            const fileNames: string[] =
              dirRes.ok && Array.isArray(dirRes.json)
                ? dirRes.json.map((it: any) => String(it?.name || '')).filter(Boolean)
                : [];
            const stack = detectStackFromFileNamesServer(fileNames, appRel);
            return {
              name: b.name,
              commit_sha: b.commit?.sha || '',
              protected: Boolean(b.protected),
              has_jenkinsfile: Boolean(jfRes.ok),
              ...stack,
            };
          })
        );
        res.json(detailed);
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/github/detect-stack', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const connId = String(req.query.connection_id || '');
        const repoUrl = String(req.query.repo_url || '');
        const branch = String(req.query.branch || 'main').trim() || 'main';
        const appDir = normalizeAppDirectoryServer(req.query.application_directory ?? './');
        const appRel = toRepoRelDirServer(appDir);
        const jenkinsfilePath = normalizeJenkinsfilePathServer(
          req.query.jenkinsfile_path || deriveJenkinsfilePathServer(appDir)
        );
        const { token } = getConnectionToken(req.activeSub!.id, connId);
        const { owner, repo } = parseGitHubOwnerRepo(repoUrl);

        const dirEndpointSuffix = appRel === '.' ? '' : encodeGitHubPath(appRel);
        const dirEndpoint = dirEndpointSuffix
          ? `/repos/${owner}/${repo}/contents/${dirEndpointSuffix}?ref=${encodeURIComponent(branch)}`
          : `/repos/${owner}/${repo}/contents/?ref=${encodeURIComponent(branch)}`;
        const jfEndpoint = `/repos/${owner}/${repo}/contents/${encodeGitHubPath(jenkinsfilePath)}?ref=${encodeURIComponent(branch)}`;

        const [dirRes, jfRes] = await Promise.all([
          githubFetch(dirEndpoint, token),
          githubFetch(jfEndpoint, token),
        ]);

        const fileNames: string[] =
          dirRes.ok && Array.isArray(dirRes.json)
            ? dirRes.json.map((it: any) => String(it?.name || '')).filter(Boolean)
            : [];
        const stack = detectStackFromFileNamesServer(fileNames, appRel);

        res.json({
          repository: `${owner}/${repo}`,
          branch,
          application_directory: appDir,
          jenkinsfile_path: jenkinsfilePath,
          has_jenkinsfile: Boolean(jfRes.ok),
          ...stack,
        });
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/github/terraform-vars', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const connId = String(req.query.connection_id || '').trim();
        const repoUrl = String(req.query.repo_url || '').trim();
        const branch = String(req.query.branch || 'main').trim();
        const normWorkDir = normalizeTfWorkingDir(req.query.working_directory ?? '.');

        if (!repoUrl) {
          throw new HttpError(400, 'Repository URL is required to scan Terraform variable files.');
        }
        if (!branch || branch.length > 200 || branch.includes('..') || /[\r\n\0]/.test(branch)) {
          throw new HttpError(400, 'Invalid branch name.');
        }

        const { owner, repo } = parseGitHubOwnerRepo(repoUrl);
        let token = '';
        if (connId) {
          token = getConnectionToken(req.activeSub!.id, connId).token;
        }

        const treeRes = await githubFetch(
          `/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
          token
        );
        if (!treeRes.ok) {
          if (treeRes.status === 404) {
            throw new HttpError(
              404,
              `Repository "${owner}/${repo}" or branch "${branch}" not found (verify GitHub connection permissions for private repositories).`
            );
          }
          throw new HttpError(
            400,
            treeRes.json?.message || `Unable to scan repository files (${treeRes.status}).`
          );
        }

        const treeEntries = Array.isArray(treeRes.json?.tree) ? treeRes.json.tree : [];
        const prefix = normWorkDir ? `${normWorkDir}/` : '';
        const autoLoadedFiles: string[] = [];
        const optionalVarFiles: string[] = [];

        for (const entry of treeEntries) {
          if (entry?.type !== 'blob' || typeof entry?.path !== 'string') continue;
          const fullPath = String(entry.path);
          if (prefix && !fullPath.startsWith(prefix)) continue;
          const relPath = prefix ? fullPath.slice(prefix.length) : fullPath;
          if (!relPath || relPath.split('/').includes('.terraform')) continue;
          const lower = relPath.toLowerCase();
          if (!lower.endsWith('.tfvars') && !lower.endsWith('.tfvars.json')) continue;

          try {
            const safeRel = validateTfVarFilePathServer(relPath);
            if (isAutoLoadedTfVarFileServer(safeRel)) {
              autoLoadedFiles.push(safeRel);
            } else {
              optionalVarFiles.push(safeRel);
            }
          } catch {
            // Skip paths with unsafe characters rather than exposing invalid filenames
          }
        }

        autoLoadedFiles.sort((a, b) => {
          const rank = (f: string) => {
            const l = f.toLowerCase();
            if (l === 'terraform.tfvars') return 0;
            if (l === 'terraform.tfvars.json') return 1;
            return 2;
          };
          const diff = rank(a) - rank(b);
          return diff !== 0 ? diff : a.localeCompare(b);
        });
        optionalVarFiles.sort((a, b) => a.localeCompare(b));

        res.json({
          repository: `${owner}/${repo}`,
          branch,
          working_directory: normWorkDir || '.',
          auto_loaded_files: autoLoadedFiles,
          optional_var_files: optionalVarFiles,
          truncated: Boolean(treeRes.json?.truncated),
        });
      } catch (err) {
        next(err);
      }
    });

    // ---------------- Pipelines & Pipeline Tasks ----------------
    function formatPipelineRow(row: any, latestTaskId?: string | null) {
      return {
        id: row.id,
        subscription_id: row.subscription_id,
        jenkins_instance_id: row.jenkins_instance_id,
        pipeline_name: row.pipeline_name,
        identifier: row.identifier,
        pipeline_type: row.pipeline_type,
        repository_url: row.repository_url,
        branch_configuration: JSON.parse(row.branch_configuration || '{}'),
        jenkinsfile_path: row.jenkinsfile_path,
        jenkins_job_path: row.jenkins_job_path,
        github_connection_id: row.github_connection_id,
        trigger_configuration: JSON.parse(row.trigger_configuration || '{}'),
        pipeline_configuration: JSON.parse(row.pipeline_configuration || '{}'),
        status: row.status,
        pull_request_url: row.pull_request_url,
        latest_task_id: latestTaskId ?? null,
        created_at: row.created_at,
        updated_at: row.updated_at,
      };
    }

    function formatPipelineTaskRow(t: any) {
      return {
        id: t.id,
        pipeline_id: t.pipeline_id,
        status: t.status,
        current_step: t.current_step,
        steps: JSON.parse(t.steps_json || '[]'),
        metadata: JSON.parse(t.metadata_json || '{}'),
        error: t.error,
        created_at: t.created_at,
        updated_at: t.updated_at,
      };
    }

    const PYTHON_VERSION_RE = /^\d+\.\d+(?:\.\d+)?$/;
    const POETRY_VERSION_RE = /^[A-Za-z0-9._+-]{1,32}$/;
    const pythonImageCache = new Map<string, { ts: number; data: any }>();

    function validatePythonVersionFormat(version: string): string {
      const clean = String(version || '').trim();
      if (!clean || !PYTHON_VERSION_RE.test(clean)) {
        throw new HttpError(
          400,
          `Invalid Python runtime version '${version}'. Specify a valid major.minor or patch version (e.g. '3.10', '3.10.5', '3.11', '3.12', '3.13').`
        );
      }
      const major = Number(clean.split('.')[0]);
      if (!Number.isFinite(major) || major < 3) {
        throw new HttpError(400, `Unsupported Python major version '${clean}'. Python 3.x is required.`);
      }
      return clean;
    }

    function getPythonAgentLabel(version: string): string {
      const clean = validatePythonVersionFormat(version);
      return `python-agent-${clean.replace(/\./g, '-')}`;
    }

    async function verifyPythonImageAvailable(version: string, forceRefresh = false) {
      const clean = validatePythonVersionFormat(version);
      const tag = `${clean}-slim`;
      const repo = (process.env.PYTHON_BASE_IMAGE_REPOSITORY || 'python').trim().replace(/\/+$/, '');
      const image = `${repo}:${tag}`;
      const agentLabel = getPythonAgentLabel(clean);
      const cached = pythonImageCache.get(tag);
      if (!forceRefresh && cached && Date.now() - cached.ts < 600_000) {
        return cached.data;
      }
      const resp = await fetch(`https://hub.docker.com/v2/repositories/library/python/tags/${encodeURIComponent(tag)}`, {
        headers: { Accept: 'application/json' },
        redirect: 'manual',
      });
      if (resp.status === 404) {
        throw new HttpError(
          400,
          `Python runtime image '${image}' was not found on Docker Hub. Provide a valid released Python version (e.g. '3.10', '3.10.5', '3.11', '3.12', '3.13').`
        );
      }
      if (!resp.ok) {
        throw new HttpError(502, `Docker Hub returned HTTP ${resp.status} while validating '${image}'.`);
      }
      const json: any = await resp.json().catch(() => ({}));
      const parts = clean.split('.');
      const payload = {
        valid: true,
        version: clean,
        major_minor: `${parts[0]}.${parts[1]}`,
        tag,
        image,
        agent_label: agentLabel,
        digest: json?.digest || null,
      };
      pythonImageCache.set(tag, { ts: Date.now(), data: payload });
      return payload;
    }

    async function ensureJenkinsPythonPodTemplate(jCfg: { url: string; user: string; token: string }, pythonVersion: string) {
      const clean = validatePythonVersionFormat(pythonVersion);
      const podLabel = getPythonAgentLabel(clean);
      const repo = (process.env.PYTHON_BASE_IMAGE_REPOSITORY || 'python').trim().replace(/\/+$/, '');
      const pythonImage = `${repo}:${clean}-slim`;
      const payloadB64 = Buffer.from(
        JSON.stringify({
          pod_name: podLabel,
          label: podLabel,
          python_image: pythonImage,
          kaniko_image: 'gcr.io/kaniko-project/executor:debug',
          trivy_image: 'aquasec/trivy:latest',
        }),
        'utf8'
      ).toString('base64');
      const groovy = `
import groovy.json.JsonSlurper
import jenkins.model.Jenkins
import org.csanchez.jenkins.plugins.kubernetes.KubernetesCloud
import org.csanchez.jenkins.plugins.kubernetes.PodTemplate
import org.csanchez.jenkins.plugins.kubernetes.ContainerTemplate
import org.csanchez.jenkins.plugins.kubernetes.pod.retention.Never

def cfg = new JsonSlurper().parseText(new String('${payloadB64}'.decodeBase64(), 'UTF-8'))
def j = Jenkins.get()
def kClouds = j.clouds.findAll { it instanceof KubernetesCloud }
if (!kClouds) {
    println "PYTHON_POD_TEMPLATE_SKIPPED_NO_K8S_CLOUD:" + cfg.label
    return
}
String podName = cfg.pod_name as String
String podLabel = cfg.label as String
String pythonImage = cfg.python_image as String
kClouds.each { KubernetesCloud cloud ->
    def existingTemplates = new ArrayList(cloud.templates ?: [])
    def baseTemplate = existingTemplates.find { it.name == 'java-agent' || it.label?.contains('java-agent') } ?: (existingTemplates ? existingTemplates[0] : null)
    existingTemplates.removeAll { it.name == podName || it.label == podLabel }
    def tpl = new PodTemplate()
    tpl.setName(podName)
    tpl.setLabel(podLabel)
    tpl.setNodeUsageMode(hudson.model.Node.Mode.EXCLUSIVE)
    if (baseTemplate != null) {
        tpl.setNamespace(baseTemplate.getNamespace())
        tpl.setServiceAccount(baseTemplate.getServiceAccount())
        tpl.setRunAsUser(baseTemplate.getRunAsUser())
        tpl.setRunAsGroup(baseTemplate.getRunAsGroup())
        tpl.setWorkspaceVolume(baseTemplate.getWorkspaceVolume())
        tpl.setVolumes(new ArrayList(baseTemplate.getVolumes() ?: []))
        tpl.setImagePullSecrets(new ArrayList(baseTemplate.getImagePullSecrets() ?: []))
        tpl.setNodeSelector(baseTemplate.getNodeSelector())
        tpl.setInstanceCap(baseTemplate.getInstanceCap())
        tpl.setSlaveConnectTimeout(baseTemplate.getSlaveConnectTimeout())
    }
    tpl.setPodRetention(new Never())
    def containers = []
    if (baseTemplate != null && baseTemplate.getContainers()) {
        def jnlpBase = baseTemplate.getContainers().find { it.getName() == 'jnlp' }
        if (jnlpBase != null) {
            def jnlpCopy = new ContainerTemplate('jnlp', jnlpBase.getImage())
            jnlpCopy.setArgs(jnlpBase.getArgs())
            jnlpCopy.setTtyEnabled(jnlpBase.isTtyEnabled())
            jnlpCopy.setWorkingDir(jnlpBase.getWorkingDir())
            containers << jnlpCopy
        }
    }
    def pyC = new ContainerTemplate('python', pythonImage)
    pyC.setCommand('sleep'); pyC.setArgs('8640000'); pyC.setTtyEnabled(true); pyC.setPrivileged(false)
    pyC.setResourceRequestCpu('100m'); pyC.setResourceRequestMemory('2Gi'); pyC.setResourceLimitMemory('4Gi')
    containers << pyC
    def kanikoC = new ContainerTemplate('kaniko', cfg.kaniko_image as String)
    kanikoC.setCommand('/busybox/sh'); kanikoC.setArgs("-c 'mkdir -p /bin && ln -sf /busybox/* /bin/ && while true; do /busybox/sleep 3600; done'"); kanikoC.setTtyEnabled(true); kanikoC.setPrivileged(false)
    kanikoC.setResourceRequestCpu('250m'); kanikoC.setResourceRequestMemory('3Gi'); kanikoC.setResourceLimitMemory('4Gi')
    containers << kanikoC
    def trivyC = new ContainerTemplate('trivy', cfg.trivy_image as String)
    trivyC.setCommand('sleep'); trivyC.setArgs('8640000'); trivyC.setTtyEnabled(true); trivyC.setPrivileged(false)
    trivyC.setResourceRequestCpu('100m'); trivyC.setResourceRequestMemory('2Gi'); trivyC.setResourceLimitMemory('3Gi')
    containers << trivyC
    tpl.setContainers(containers)
    existingTemplates << tpl
    cloud.setTemplates(existingTemplates)
}
j.save()
println "PYTHON_POD_TEMPLATE_OK:" + podLabel + ":" + pythonImage
`;
      const auth = Buffer.from(`${jCfg.user}:${jCfg.token}`).toString('base64');
      const headers: Record<string, string> = {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      };
      try {
        const crumbResp = await fetch(`${jCfg.url}/crumbIssuer/api/json`, { headers: { Authorization: `Basic ${auth}` } });
        if (crumbResp.ok) {
          const crumbData: any = await crumbResp.json();
          if (crumbData?.crumbRequestField && crumbData?.crumb) headers[crumbData.crumbRequestField] = crumbData.crumb;
        }
      } catch {
        // optional crumb
      }
      const resp = await fetch(`${jCfg.url}/scriptText`, {
        method: 'POST',
        headers,
        body: new URLSearchParams({ script: groovy }).toString(),
      });
      if (!resp.ok) {
        const txt = await resp.text().catch(() => '');
        throw new HttpError(502, `Jenkins scriptText failed (${resp.status}): ${txt.slice(0, 200)}`);
      }
      return { python_version: clean, agent_label: podLabel, image: pythonImage };
    }

    async function validatePipelinePythonConfigs(pRow: any, branchCfg: any, pipeCfg: any, targetBranch?: string | null) {
      const versions = new Set<string>();
      const inspectStages = (stages: any[], bCfg?: any) => {
        for (const st of stages || []) {
          for (const step of st?.steps || []) {
            if (step?.enabled === false) continue;
            const cfg = step?.config || {};
            if (step?.type === 'PythonDependencyInstall' && cfg.dependencyManager === 'Poetry') {
              const pVer = String(cfg.poetryVersion || '').trim();
              if (!pVer || !POETRY_VERSION_RE.test(pVer)) {
                throw new HttpError(400, 'Poetry version is required when Poetry is selected as the Python dependency manager.');
              }
            }
            if (String(step?.type || '').startsWith('Python')) {
              const v = String(cfg.pythonVersion || bCfg?.runtimeVersion || '').trim();
              if (v) versions.add(validatePythonVersionFormat(v));
            }
          }
        }
        const lang = String(bCfg?.language || '').toLowerCase();
        const tool = String(bCfg?.buildTool || '').toLowerCase();
        if ((lang === 'python' || tool === 'pip' || tool === 'poetry') && bCfg?.runtimeVersion) {
          versions.add(validatePythonVersionFormat(String(bCfg.runtimeVersion)));
        }
      };

      const mb = pipeCfg?.multibranchConfig || branchCfg;
      if (pRow.pipeline_type === 'Multibranch' && mb?.branchConfigs) {
        const selected = targetBranch && mb.branchConfigs[targetBranch]
          ? [targetBranch]
          : Array.isArray(mb.selectedBranches) && mb.selectedBranches.length
          ? mb.selectedBranches
          : Object.keys(mb.branchConfigs);
        for (const br of selected) {
          const bCfg = mb.branchConfigs[br];
          inspectStages(bCfg?.stages || [], bCfg);
        }
      } else {
        inspectStages(pipeCfg?.stages || [], branchCfg);
      }

      const validated: any[] = [];
      for (const v of versions) {
        validated.push(await verifyPythonImageAvailable(v));
      }
      return validated;
    }

    async function ensureJenkinsPipelineJobXml(
      jCfg: { url: string; user: string; token: string },
      params: {
        jobName: string;
        isMultibranch: boolean;
        repoUrl: string;
        owner?: string;
        repo?: string;
        branch?: string;
        jenkinsfilePath: string;
        includePattern?: string;
        excludePattern?: string;
        description?: string;
      }
    ): Promise<'created' | 'updated'> {
      const safeScript = xmlEscape(normalizeJenkinsfilePathServer(params.jenkinsfilePath));
      const safeDesc = xmlEscape(params.description || `Managed pipeline ${params.jobName}`);
      const safeUrl = xmlEscape(params.repoUrl.trim());
      let jobXml = '';
      if (params.isMultibranch) {
        const safeOwner = xmlEscape(params.owner || '');
        const safeRepo = xmlEscape(params.repo || '');
        const safeInc = xmlEscape((params.includePattern || '*').trim() || '*');
        const safeExc = xmlEscape((params.excludePattern || '').trim());
        jobXml = `<?xml version='1.1' encoding='UTF-8'?>
<org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject plugin="workflow-multibranch">
  <actions/>
  <description>${safeDesc}</description>
  <properties/>
  <folderViews class="jenkins.branch.MultiBranchProjectViewHolder" plugin="branch-api">
    <owner class="org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject" reference="../.."/>
  </folderViews>
  <healthMetrics/>
  <icon class="jenkins.branch.MetadataActionFolderIcon" plugin="branch-api">
    <owner class="org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject" reference="../.."/>
  </icon>
  <orphanedItemStrategy class="com.cloudbees.hudson.plugins.folder.computed.DefaultOrphanedItemStrategy" plugin="cloudbees-folder">
    <pruneDeadBranches>true</pruneDeadBranches>
    <daysToKeep>14</daysToKeep>
    <numToKeep>25</numToKeep>
    <abortBuilds>false</abortBuilds>
  </orphanedItemStrategy>
  <triggers/>
  <disabled>false</disabled>
  <sources class="jenkins.branch.MultiBranchProject$BranchSourceList" plugin="branch-api">
    <data>
      <jenkins.branch.BranchSource>
        <source class="org.jenkinsci.plugins.github_branch_source.GitHubSCMSource" plugin="github-branch-source">
          <id>${safeOwner}-${safeRepo}</id>
          <repoOwner>${safeOwner}</repoOwner>
          <repository>${safeRepo}</repository>
          <traits>
            <org.jenkinsci.plugins.github__branch__source.BranchDiscoveryTrait><strategyId>1</strategyId></org.jenkinsci.plugins.github__branch__source.BranchDiscoveryTrait>
            <jenkins.scm.impl.trait.WildcardSCMHeadFilterTrait plugin="scm-api">
              <includes>${safeInc}</includes>
              <excludes>${safeExc}</excludes>
            </jenkins.scm.impl.trait.WildcardSCMHeadFilterTrait>
          </traits>
        </source>
        <strategy class="jenkins.branch.DefaultBranchPropertyStrategy"><properties class="empty-list"/></strategy>
      </jenkins.branch.BranchSource>
    </data>
    <owner class="org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject" reference="../.."/>
  </sources>
  <factory class="org.jenkinsci.plugins.workflow.multibranch.WorkflowBranchProjectFactory">
    <owner class="org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject" reference="../.."/>
    <scriptPath>${safeScript}</scriptPath>
  </factory>
</org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject>`;
      } else {
        const cleanBr = (params.branch || 'main').trim() || 'main';
        const branchSpec = cleanBr.startsWith('*/') ? cleanBr : `*/${cleanBr}`;
        jobXml = `<?xml version='1.1' encoding='UTF-8'?>
<flow-definition plugin="workflow-job">
  <actions/>
  <description>${safeDesc}</description>
  <keepDependencies>false</keepDependencies>
  <properties>
    <com.coravy.hudson.plugins.github.GithubProjectProperty plugin="github">
      <projectUrl>${safeUrl}</projectUrl>
      <displayName></displayName>
    </com.coravy.hudson.plugins.github.GithubProjectProperty>
  </properties>
  <definition class="org.jenkinsci.plugins.workflow.cps.CpsScmFlowDefinition" plugin="workflow-cps">
    <scm class="hudson.plugins.git.GitSCM" plugin="git">
      <configVersion>2</configVersion>
      <userRemoteConfigs>
        <hudson.plugins.git.UserRemoteConfig>
          <url>${safeUrl}</url>
        </hudson.plugins.git.UserRemoteConfig>
      </userRemoteConfigs>
      <branches>
        <hudson.plugins.git.BranchSpec>
          <name>${xmlEscape(branchSpec)}</name>
        </hudson.plugins.git.BranchSpec>
      </branches>
      <doGenerateSubmoduleConfigurations>false</doGenerateSubmoduleConfigurations>
      <submoduleCfg class="empty-list"/>
      <extensions/>
    </scm>
    <scriptPath>${safeScript}</scriptPath>
    <lightweight>true</lightweight>
  </definition>
  <triggers/>
  <disabled>false</disabled>
</flow-definition>`;
      }

      const auth = jenkinsAuthHeader(jCfg);
      const encodedName = encodeURIComponent(params.jobName);
      const existsResp = await fetch(`${jCfg.url}/job/${encodedName}/api/json`, {
        headers: { Authorization: auth },
        signal: AbortSignal.timeout(8000),
      });
      const crumbs = await jenkinsCrumbHeaders(jCfg);
      if (existsResp.ok) {
        const upd = await fetch(`${jCfg.url}/job/${encodedName}/config.xml`, {
          method: 'POST',
          headers: {
            Authorization: auth,
            'Content-Type': 'application/xml; charset=utf-8',
            ...crumbs,
          },
          body: jobXml,
          signal: AbortSignal.timeout(12000),
        });
        if (!upd.ok) {
          throw new Error(`Failed to update Jenkins job config.xml (HTTP ${upd.status})`);
        }
        return 'updated';
      }
      const crt = await fetch(`${jCfg.url}/createItem?name=${encodedName}`, {
        method: 'POST',
        headers: {
          Authorization: auth,
          'Content-Type': 'application/xml; charset=utf-8',
          ...crumbs,
        },
        body: jobXml,
        signal: AbortSignal.timeout(12000),
      });
      if (!crt.ok) {
        throw new Error(`Failed to create Jenkins job "${params.jobName}" (HTTP ${crt.status})`);
      }
      return 'created';
    }

    async function processPipelineSaveAndGitHub(
      subId: string,
      user: UserRow,
      pipelineId: string,
      taskId: string,
      confirmedOverwrites: string[],
      usePrForProtected: boolean,
      targetBranch?: string | null,
      previouslyOwnedPaths?: Record<string, string>
    ) {
      const pRow = db
        .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
        .get(pipelineId, subId) as any;
      if (!pRow) return;

      const branchCfg = JSON.parse(pRow.branch_configuration || '{}');
      const pipeCfg = JSON.parse(pRow.pipeline_configuration || '{}');
      const generatedMap: Record<string, { jenkinsfilePath?: string; content?: string }> =
        pipeCfg.generatedJenkinsfiles || {};

      const branches = targetBranch
        ? [targetBranch]
        : pRow.pipeline_type === 'Multibranch' && Array.isArray(branchCfg.selectedBranches) && branchCfg.selectedBranches.length
        ? branchCfg.selectedBranches
        : [branchCfg.branch || pipeCfg.singleBranch || 'main'];

      const steps = [
        { key: 'save_config', label: 'Save pipeline configuration', status: 'Completed', message: 'Persisted to tenant database.' },
        { key: 'github_sync', label: 'Sync Jenkinsfile to GitHub repository', status: 'Pending', message: '' },
        { key: 'jenkins_sync', label: 'Sync Jenkins controller job', status: 'Pending', message: '' },
      ];

      let finalStatus = 'COMPLETED';
      let currentStep = 'jenkins_sync';
      let taskError: string | null = null;
      let metadata: Record<string, any> = {};
      let pullRequestUrl: string | null = pRow.pull_request_url || null;

      let validatedPythonRuntimes: any[] = [];
      try {
        validatedPythonRuntimes = await validatePipelinePythonConfigs(pRow, branchCfg, pipeCfg, targetBranch);
      } catch (err: any) {
        const msg = String(err?.message || 'Python runtime validation failed.');
        const updatedAt = nowIso();
        steps[0].status = 'Failed';
        steps[0].message = msg;
        db.prepare(
          `UPDATE pipeline_tasks SET status = 'FAILED', current_step = 'save_config', steps_json = ?, metadata_json = ?, error = ?, updated_at = ? WHERE id = ?`
        ).run(JSON.stringify(steps), JSON.stringify(metadata), msg, updatedAt, taskId);
        db.prepare(`UPDATE pipelines SET status = 'Error', updated_at = ? WHERE id = ?`).run(updatedAt, pipelineId);
        return;
      }

      if (!pRow.github_connection_id) {
        steps[1].status = 'Completed';
        steps[1].message = 'Skipped GitHub push (no GitHub connection linked to this pipeline).';
        const jCfg = resolveJenkinsConfig(subId);
        if (jCfg && validatedPythonRuntimes.length > 0) {
          try {
            for (const rt of validatedPythonRuntimes) {
              await ensureJenkinsPythonPodTemplate(jCfg, rt.version);
            }
            steps[2].status = 'Completed';
            steps[2].message = `Provisioned Jenkins Python pod template(s): ${validatedPythonRuntimes.map((r) => r.agent_label).join(', ')}.`;
          } catch (podErr: any) {
            steps[2].status = 'Completed';
            steps[2].message = `Saved in Studio workspace; Jenkins pod sync note: ${String(podErr?.message || podErr)}`;
          }
        } else {
          steps[2].status = 'Completed';
          steps[2].message = 'Saved in Studio workspace; configure Jenkins controller to run remote builds.';
        }
      } else {
        try {
          const { token } = getConnectionToken(subId, pRow.github_connection_id);
          const { owner, repo } = parseGitHubOwnerRepo(pRow.repository_url);
          const conflicts: Array<{ branch: string; path: string }> = [];

          for (const br of branches) {
            const jfPath = normalizeJenkinsfilePathServer(
              generatedMap[br]?.jenkinsfilePath ||
                branchCfg?.branchConfigs?.[br]?.jenkinsfilePath ||
                pRow.jenkinsfile_path ||
                deriveJenkinsfilePathServer(pipeCfg?.applicationDirectory)
            );
            const content = generatedMap[br]?.content;
            if (!content) continue;

            const existingFile = await githubFetch(
              `/repos/${owner}/${repo}/contents/${encodeGitHubPath(jfPath)}?ref=${encodeURIComponent(br)}`,
              token
            );

            const ownedSamePath = previouslyOwnedPaths?.[br] === jfPath;
            if (existingFile.ok && !confirmedOverwrites.includes(br) && !ownedSamePath) {
              conflicts.push({ branch: br, path: jfPath, jenkinsfile_path: jfPath } as any);
            }
          }

          if (conflicts.length > 0) {
            finalStatus = 'CONFLICT';
            currentStep = 'github_sync';
            taskError = `${conflicts[0].path} already exists on ${conflicts.map((c) => c.branch).join(', ')}. Confirm overwrite to push changes.`;
            steps[1].status = 'Failed';
            steps[1].message = taskError;
            metadata = { conflicts };
          } else {
            const committed: string[] = [];
            for (const br of branches) {
              const jfPath = normalizeJenkinsfilePathServer(
                generatedMap[br]?.jenkinsfilePath ||
                  branchCfg?.branchConfigs?.[br]?.jenkinsfilePath ||
                  pRow.jenkinsfile_path ||
                  deriveJenkinsfilePathServer(pipeCfg?.applicationDirectory)
              );
              const content = generatedMap[br]?.content;
              if (!content) continue;

              const branchInfo = await githubFetch(`/repos/${owner}/${repo}/branches/${encodeURIComponent(br)}`, token);
              const isProtected = Boolean(branchInfo.ok && branchInfo.json?.protected);
              const encodedJfPath = encodeGitHubPath(jfPath);

              if (isProtected && usePrForProtected) {
                const prBranch = `devforge/jenkinsfile-${slugify(pRow.identifier)}-${Date.now().toString(36)}`;
                const baseSha = branchInfo.json?.commit?.sha;
                if (baseSha) {
                  await githubFetch(`/repos/${owner}/${repo}/git/refs`, token, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ref: `refs/heads/${prBranch}`, sha: baseSha }),
                  });
                  const existingOnPr = await githubFetch(
                    `/repos/${owner}/${repo}/contents/${encodedJfPath}?ref=${encodeURIComponent(prBranch)}`,
                    token
                  );
                  await githubFetch(`/repos/${owner}/${repo}/contents/${encodedJfPath}`, token, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      message: `chore(ci): update ${jfPath} for ${pRow.pipeline_name}`,
                      content: Buffer.from(content, 'utf8').toString('base64'),
                      branch: prBranch,
                      ...(existingOnPr.ok && existingOnPr.json?.sha ? { sha: existingOnPr.json.sha } : {}),
                    }),
                  });
                  const prResp = await githubFetch(`/repos/${owner}/${repo}/pulls`, token, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      title: `CI Pipeline: ${pRow.pipeline_name} (${jfPath})`,
                      head: prBranch,
                      base: br,
                      body: `Automated Jenkinsfile update triggered by ${user.username}.`,
                    }),
                  });
                  if (prResp.ok && prResp.json?.html_url) {
                    pullRequestUrl = prResp.json.html_url;
                    finalStatus = 'PENDING_PR';
                  }
                }
              } else {
                const existingFile = await githubFetch(
                  `/repos/${owner}/${repo}/contents/${encodedJfPath}?ref=${encodeURIComponent(br)}`,
                  token
                );
                const putResp = await githubFetch(
                  `/repos/${owner}/${repo}/contents/${encodedJfPath}`,
                  token,
                  {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      message: `chore(ci): update ${jfPath} for ${pRow.pipeline_name}`,
                      content: Buffer.from(content, 'utf8').toString('base64'),
                      branch: br,
                      ...(existingFile.ok && existingFile.json?.sha ? { sha: existingFile.json.sha } : {}),
                    }),
                  }
                );
                if (!putResp.ok) {
                  throw new Error(putResp.json?.message || `GitHub commit failed on ${br} (${putResp.status})`);
                }
                committed.push(br);
              }
            }

            steps[1].status = 'Completed';
            steps[1].message = pullRequestUrl
              ? `Opened Pull Request: ${pullRequestUrl}`
              : `Committed Jenkinsfile to ${committed.join(', ') || branches.join(', ')}.`;
            steps[2].status = 'Completed';
            const jCfg = resolveJenkinsConfig(subId);
            if (jCfg && jCfg.url && jCfg.token) {
              const infraDefs =
                pipeCfg?.infraAwsDefaults || branchCfg?.infraAwsDefaults || {};
              const credId = String(infraDefs?.awsCredentialsId || '').trim();
              const authMode = String(infraDefs?.awsAuthMode || 'jenkins_aws_credentials');
              if (credId && authMode !== 'iam_instance_role') {
                const vaultRows = db
                  .prepare(
                    "SELECT id, metadata_json FROM encrypted_secrets WHERE subscription_id = ? AND secret_type = 'aws_iam_credentials' ORDER BY created_at DESC"
                  )
                  .all(subId) as Array<{ id: string; metadata_json: string }>;
                let matchedRef: string | null = infraDefs?.awsSecretRef || null;
                if (!matchedRef) {
                  for (const vr of vaultRows) {
                    try {
                      const meta = JSON.parse(vr.metadata_json || '{}');
                      if (meta?.credentials_id === credId) {
                        matchedRef = vr.id;
                        break;
                      }
                    } catch {
                      // ignore
                    }
                  }
                }
                if (matchedRef) {
                  const sec = retrieveSecret(subId, matchedRef);
                  const ak = String(sec.access_key_id || '').trim();
                  const sk = String(sec.secret_access_key || '').trim();
                  if (ak && sk) {
                    await ensureJenkinsAwsCredentials(jCfg, {
                      credentialsId: credId,
                      accessKeyId: ak,
                      secretAccessKey: sk,
                      description: `AWS IAM credentials for ${pRow.pipeline_name}`,
                    });
                  }
                }
              }
              if (validatedPythonRuntimes.length > 0) {
                for (const rt of validatedPythonRuntimes) {
                  await ensureJenkinsPythonPodTemplate(jCfg, rt.version);
                }
              }
              const scriptPath = normalizeJenkinsfilePathServer(
                pRow.jenkinsfile_path || deriveJenkinsfilePathServer(pipeCfg?.applicationDirectory)
              );
              const jobName =
                pRow.pipeline_type === 'Multibranch' ? `mb-${pRow.identifier}` : pRow.identifier;
              let jobSyncNote = '';
              try {
                const jobAction = await ensureJenkinsPipelineJobXml(jCfg, {
                  jobName,
                  isMultibranch: pRow.pipeline_type === 'Multibranch',
                  repoUrl: pRow.repository_url,
                  owner,
                  repo,
                  branch: branches[0] || 'main',
                  jenkinsfilePath: scriptPath,
                  includePattern: branchCfg?.includePattern || '*',
                  excludePattern: branchCfg?.excludePattern || '',
                  description: `Managed pipeline ${pRow.pipeline_name}`,
                });
                jobSyncNote = `Job "${jobName}" ${jobAction} (Script Path: ${scriptPath})`;
              } catch (jobErr: any) {
                jobSyncNote = `Job XML sync note: ${String(jobErr?.message || jobErr).slice(0, 120)}`;
              }
              steps[2].message = [
                'Jenkins endpoint & credentials verified',
                validatedPythonRuntimes.length > 0
                  ? `pod template(s): ${validatedPythonRuntimes.map((r) => r.agent_label).join(', ')}`
                  : '',
                jobSyncNote,
              ]
                .filter(Boolean)
                .join('; ');
            } else {
              steps[2].message =
                'Saved pipeline & synced GitHub. Connect external Jenkins controller for remote build triggers.';
            }
          }
        } catch (err: any) {
          finalStatus = 'FAILED';
          currentStep = 'github_sync';
          taskError = String(err?.message || 'GitHub synchronization failed.');
          steps[1].status = 'Failed';
          steps[1].message = taskError || 'GitHub synchronization failed.';
        }
      }

      const updatedAt = nowIso();
      db.prepare(
        `UPDATE pipeline_tasks SET status = ?, current_step = ?, steps_json = ?, metadata_json = ?, error = ?, updated_at = ? WHERE id = ?`
      ).run(finalStatus, currentStep, JSON.stringify(steps), JSON.stringify(metadata), taskError, updatedAt, taskId);

      db.prepare(`UPDATE pipelines SET status = ?, pull_request_url = ?, updated_at = ? WHERE id = ?`).run(
        finalStatus === 'FAILED' ? 'Error' : finalStatus === 'PENDING_PR' ? 'PendingPR' : 'Active',
        pullRequestUrl,
        updatedAt,
        pipelineId
      );
    }

    app.get('/api/pipelines', requireActiveSubscription, (req: AuthedRequest, res) => {
      const rows = db
        .prepare('SELECT * FROM pipelines WHERE subscription_id = ? ORDER BY updated_at DESC')
        .all(req.activeSub!.id) as any[];
      res.json(
        rows.map((p) => {
          const t = db
            .prepare(
              'SELECT id FROM pipeline_tasks WHERE pipeline_id = ? ORDER BY created_at DESC LIMIT 1'
            )
            .get(p.id) as { id: string } | undefined;
          return formatPipelineRow(p, t?.id || null);
        })
      );
    });

    app.post('/api/pipelines', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        const body = req.body || {};
        validateAndSanitizeTerraformPipelinePayload(body);
        const appDir = normalizeAppDirectoryServer(
          body.pipeline_configuration?.applicationDirectory ??
            body.pipeline_configuration?.multibranchConfig?.applicationDirectory ??
            body.branch_configuration?.applicationDirectory ??
            './'
        );
        const identifier = String(body.identifier || slugify(body.pipeline_name || 'pipeline'));
        const existingId = db
          .prepare('SELECT id FROM pipelines WHERE subscription_id = ? AND identifier = ?')
          .get(subId, identifier) as { id: string } | undefined;
        if (existingId) {
          throw new HttpError(409, `A pipeline with identifier '${identifier}' already exists in your workspace.`);
        }
        assertNoCrossPipelineJenkinsfileConflict(subId, null, body);

        const resolvedJfPath = normalizeJenkinsfilePathServer(
          body.jenkinsfile_path || deriveJenkinsfilePathServer(appDir)
        );
        const pipelineId = makeId('pip');
        const taskId = makeId('ptask');
        const ts = nowIso();
        const jenkinsJobPath = `${req.activeSub!.namespace}/${identifier}`;

        db.prepare(
          `INSERT INTO pipelines
           (id, subscription_id, jenkins_instance_id, pipeline_name, identifier, pipeline_type, repository_url,
            branch_configuration, jenkinsfile_path, jenkins_job_path, github_connection_id, trigger_configuration,
            pipeline_configuration, status, pull_request_url, created_at, updated_at)
           VALUES (?, ?, 'workspace-jenkins', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', NULL, ?, ?)`
        ).run(
          pipelineId,
          subId,
          String(body.pipeline_name || 'Untitled Pipeline'),
          identifier,
          String(body.pipeline_type || 'SingleBranch'),
          String(body.repository_url || ''),
          JSON.stringify(body.branch_configuration || {}),
          resolvedJfPath,
          jenkinsJobPath,
          body.github_connection_id || null,
          JSON.stringify(body.trigger_configuration || {}),
          JSON.stringify(body.pipeline_configuration || {}),
          ts,
          ts
        );

        db.prepare(
          `INSERT INTO pipeline_tasks (id, subscription_id, pipeline_id, status, current_step, steps_json, metadata_json, error, created_at, updated_at)
           VALUES (?, ?, ?, 'RUNNING', 'save_config', '[]', '{}', NULL, ?, ?)`
        ).run(taskId, subId, pipelineId, ts, ts);

        await processPipelineSaveAndGitHub(
          subId,
          req.authUser!,
          pipelineId,
          taskId,
          Array.isArray(body.confirmed_overwrite_branches) ? body.confirmed_overwrite_branches : [],
          body.use_pull_request_for_protected !== false,
          body.target_branch || null
        );

        const pRow = db.prepare('SELECT * FROM pipelines WHERE id = ?').get(pipelineId);
        const tRow = db.prepare('SELECT * FROM pipeline_tasks WHERE id = ?').get(taskId);
        res.status(202).json({
          pipeline: formatPipelineRow(pRow, taskId),
          task: formatPipelineTaskRow(tRow),
        });
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/pipelines/:pipelineId', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      const pRow = db
        .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
        .get(req.params.pipelineId, req.activeSub!.id);
      if (!pRow) return next(new HttpError(404, 'Pipeline not found.'));
      const t = db
        .prepare('SELECT id FROM pipeline_tasks WHERE pipeline_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(req.params.pipelineId) as { id: string } | undefined;
      res.json(formatPipelineRow(pRow, t?.id || null));
    });

    app.put('/api/pipelines/:pipelineId', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        const pRow = db
          .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
          .get(req.params.pipelineId, subId) as any;
        if (!pRow) throw new HttpError(404, 'Pipeline not found.');

        const body = req.body || {};
        validateAndSanitizeTerraformPipelinePayload(body);
        const appDir = normalizeAppDirectoryServer(
          body.pipeline_configuration?.applicationDirectory ??
            body.pipeline_configuration?.multibranchConfig?.applicationDirectory ??
            body.branch_configuration?.applicationDirectory ??
            './'
        );
        assertNoCrossPipelineJenkinsfileConflict(subId, pRow.id, body);

        const prevTargets = extractTargetsFromPipelinePayload(
          String(pRow.pipeline_type || 'SingleBranch'),
          JSON.parse(pRow.branch_configuration || '{}'),
          JSON.parse(pRow.pipeline_configuration || '{}'),
          pRow.jenkinsfile_path
        );
        const previouslyOwnedPaths: Record<string, string> = {};
        for (const t of prevTargets) {
          previouslyOwnedPaths[t.branch] = t.jenkinsfilePath;
        }

        const resolvedJfPath = normalizeJenkinsfilePathServer(
          body.jenkinsfile_path || pRow.jenkinsfile_path || deriveJenkinsfilePathServer(appDir)
        );
        const ts = nowIso();
        const taskId = makeId('ptask');

        db.prepare(
          `UPDATE pipelines
           SET pipeline_name = ?, identifier = ?, pipeline_type = ?, repository_url = ?, branch_configuration = ?,
               jenkinsfile_path = ?, github_connection_id = ?, trigger_configuration = ?, pipeline_configuration = ?, updated_at = ?
           WHERE id = ? AND subscription_id = ?`
        ).run(
          String(body.pipeline_name || pRow.pipeline_name),
          String(body.identifier || pRow.identifier),
          String(body.pipeline_type || pRow.pipeline_type),
          String(body.repository_url ?? pRow.repository_url),
          JSON.stringify(body.branch_configuration || {}),
          resolvedJfPath,
          body.github_connection_id || null,
          JSON.stringify(body.trigger_configuration || {}),
          JSON.stringify(body.pipeline_configuration || {}),
          ts,
          pRow.id,
          subId
        );

        db.prepare(
          `INSERT INTO pipeline_tasks (id, subscription_id, pipeline_id, status, current_step, steps_json, metadata_json, error, created_at, updated_at)
           VALUES (?, ?, ?, 'RUNNING', 'save_config', '[]', '{}', NULL, ?, ?)`
        ).run(taskId, subId, pRow.id, ts, ts);

        await processPipelineSaveAndGitHub(
          subId,
          req.authUser!,
          pRow.id,
          taskId,
          Array.isArray(body.confirmed_overwrite_branches) ? body.confirmed_overwrite_branches : [],
          body.use_pull_request_for_protected !== false,
          body.target_branch || null,
          previouslyOwnedPaths
        );

        const updatedP = db.prepare('SELECT * FROM pipelines WHERE id = ?').get(pRow.id);
        const tRow = db.prepare('SELECT * FROM pipeline_tasks WHERE id = ?').get(taskId);
        res.status(202).json({
          pipeline: formatPipelineRow(updatedP, taskId),
          task: formatPipelineTaskRow(tRow),
        });
      } catch (err) {
        next(err);
      }
    });

    app.delete('/api/pipelines/:pipelineId', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      const info = db
        .prepare('DELETE FROM pipelines WHERE id = ? AND subscription_id = ?')
        .run(req.params.pipelineId, req.activeSub!.id);
      if (info.changes === 0) return next(new HttpError(404, 'Pipeline not found.'));
      res.json({ status: 'deleted', id: req.params.pipelineId });
    });

    app.get('/api/runtimes/python/validate', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const version = String(req.query.version || '').trim();
        const result = await verifyPythonImageAvailable(version);
        res.json(result);
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/pipeline-tasks/:taskId', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      const t = db
        .prepare('SELECT * FROM pipeline_tasks WHERE id = ? AND subscription_id = ?')
        .get(req.params.taskId, req.activeSub!.id);
      if (!t) return next(new HttpError(404, 'Pipeline task not found.'));
      res.json(formatPipelineTaskRow(t));
    });

    app.get('/api/pipeline-tasks/:taskId/events', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      const t = db
        .prepare('SELECT * FROM pipeline_tasks WHERE id = ? AND subscription_id = ?')
        .get(req.params.taskId, req.activeSub!.id);
      if (!t) return next(new HttpError(404, 'Pipeline task not found.'));
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.flushHeaders?.();
      res.write(`data: ${JSON.stringify({ type: 'snapshot', task: formatPipelineTaskRow(t) })}\n\n`);
      res.end();
    });

    app.post('/api/pipeline-tasks/:taskId/retry', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        const t = db
          .prepare('SELECT * FROM pipeline_tasks WHERE id = ? AND subscription_id = ?')
          .get(req.params.taskId, subId) as any;
        if (!t) throw new HttpError(404, 'Pipeline task not found.');
        await processPipelineSaveAndGitHub(
          subId,
          req.authUser!,
          t.pipeline_id,
          t.id,
          Array.isArray(req.body?.confirmed_overwrite_branches) ? req.body.confirmed_overwrite_branches : [],
          true,
          null
        );
        const updated = db.prepare('SELECT * FROM pipeline_tasks WHERE id = ?').get(t.id);
        res.json(formatPipelineTaskRow(updated));
      } catch (err) {
        next(err);
      }
    });

    const resolveConnectorSecret = (subId: string, rawSecretRef?: string | null): string => {
      const ref = String(rawSecretRef || '').trim();
      if (!ref) return '';
      try {
        const s = retrieveSecret(subId, ref);
        return String(s.token || s.api_token || s.password || s.access_token || s.value || '').trim();
      } catch {
        const row = db
          .prepare('SELECT * FROM encrypted_secrets WHERE subscription_id = ? AND name = ? LIMIT 1')
          .get(subId, ref) as any;
        if (row) {
          try {
            const s = retrieveSecret(subId, row.id);
            return String(s.token || s.api_token || s.password || s.access_token || s.value || '').trim();
          } catch {
            return '';
          }
        }
        return ref;
      }
    };

    const resolveJenkinsConfig = (subId: string): { url: string; user: string; token: string } | null => {
      const envUrl = (process.env.JENKINS_URL || '').trim().replace(/\/+$/, '');
      if (envUrl) {
        return {
          url: envUrl,
          user: process.env.JENKINS_USER || 'cicd-automation',
          token: process.env.JENKINS_API_TOKEN || '',
        };
      }
      const ws = db.prepare('SELECT state_json FROM workspace_states WHERE subscription_id = ?').get(subId) as any;
      if (ws?.state_json) {
        try {
          const parsed = JSON.parse(ws.state_json);
          const conn = (parsed.connectors || []).find((c: any) => c.type === 'Jenkins' && c.config?.jenkinsUrl);
          if (conn) {
            return {
              url: String(conn.config.jenkinsUrl).trim().replace(/\/+$/, ''),
              user: String(conn.config.username || 'cicd-automation').trim(),
              token: resolveConnectorSecret(subId, conn.config.tokenSecret),
            };
          }
        } catch {
          // ignore
        }
      }
      return null;
    };

    const xmlEscape = (v: string): string =>
      String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');

    const jenkinsAuthHeader = (cfg: { user: string; token: string }): string =>
      `Basic ${Buffer.from(`${cfg.user}:${cfg.token}`, 'utf8').toString('base64')}`;

    const jenkinsCrumbHeaders = async (cfg: {
      url: string;
      user: string;
      token: string;
    }): Promise<Record<string, string>> => {
      try {
        const resp = await fetch(`${cfg.url}/crumbIssuer/api/json`, {
          headers: { Authorization: jenkinsAuthHeader(cfg) },
          signal: AbortSignal.timeout(8000),
        });
        if (resp.ok) {
          const data: any = await resp.json();
          const out: Record<string, string> = {};
          if (data?.crumbRequestField && data?.crumb) {
            out[data.crumbRequestField] = String(data.crumb);
          }
          const getSetCookie = (resp.headers as any).getSetCookie;
          const setCookies: string[] =
            typeof getSetCookie === 'function'
              ? getSetCookie.call(resp.headers)
              : resp.headers.get('set-cookie')
              ? [String(resp.headers.get('set-cookie'))]
              : [];
          const cookiePairs = setCookies
            .map((c) => String(c).split(';')[0].trim())
            .filter(Boolean);
          if (cookiePairs.length > 0) {
            out.Cookie = cookiePairs.join('; ');
          }
          return out;
        }
      } catch {
        // crumb issuer optional or disabled
      }
      return {};
    };

    const hasJenkinsPlugin = async (
      cfg: { url: string; user: string; token: string },
      shortName: string
    ): Promise<boolean> => {
      const resp = await fetch(
        `${cfg.url}/pluginManager/api/json?tree=plugins[shortName,active,enabled]`,
        {
          headers: { Authorization: jenkinsAuthHeader(cfg), Accept: 'application/json' },
          signal: AbortSignal.timeout(10000),
        }
      );
      if (!resp.ok) {
        const txt = await resp.text();
        throw new HttpError(502, `Failed to query Jenkins plugins (HTTP ${resp.status}): ${txt.slice(0, 200)}`);
      }
      const json: any = await resp.json();
      const plugins: Array<{ shortName?: string; active?: boolean; enabled?: boolean }> =
        Array.isArray(json?.plugins) ? json.plugins : [];
      return plugins.some(
        (p) => p.shortName === shortName && p.active !== false && p.enabled !== false
      );
    };

    const ensureJenkinsPluginInstalled = async (
      cfg: { url: string; user: string; token: string },
      shortName: string
    ): Promise<{ installed: boolean; newlyInstalled: boolean }> => {
      if (await hasJenkinsPlugin(cfg, shortName)) {
        return { installed: true, newlyInstalled: false };
      }

      const crumbs = await jenkinsCrumbHeaders(cfg);
      const installResp = await fetch(`${cfg.url}/pluginManager/installNecessaryPlugins`, {
        method: 'POST',
        headers: {
          Authorization: jenkinsAuthHeader(cfg),
          'Content-Type': 'text/xml; charset=utf-8',
          ...crumbs,
        },
        body: `<jenkins><install plugin="${xmlEscape(shortName)}@latest" /></jenkins>`,
        signal: AbortSignal.timeout(20000),
      });
      if (!installResp.ok && installResp.status >= 400) {
        const txt = await installResp.text();
        throw new HttpError(
          502,
          `Failed to install Jenkins plugin "${shortName}" (HTTP ${installResp.status}): ${txt.slice(0, 240)}`
        );
      }

      // Poll plugin readiness up to ~150s; wait for all UpdateCenter InstallationJobs to finish downloading before /safeRestart
      let restartedOnce = false;
      for (let attempt = 0; attempt < 50; attempt++) {
        await new Promise((r) => setTimeout(r, 3000));
        try {
          if (await hasJenkinsPlugin(cfg, shortName)) {
            return { installed: true, newlyInstalled: true };
          }
          if (!restartedOnce && attempt >= 3) {
            const jobsResp = await fetch(
              `${cfg.url}/updateCenter/api/json?tree=jobs[name,type,status[success,type]],restartRequiredForCompletion`,
              {
                headers: { Authorization: jenkinsAuthHeader(cfg), Accept: 'application/json' },
                signal: AbortSignal.timeout(8000),
              }
            );
            if (jobsResp.ok) {
              const uj: any = await jobsResp.json();
              const jobs: any[] = Array.isArray(uj?.jobs) ? uj.jobs : [];
              const installJobs = jobs.filter((j) =>
                String(j?.type || '').toLowerCase().includes('install')
              );
              const failedJob = installJobs.find((j) => j?.status?.success === false);
              if (failedJob) {
                throw new HttpError(
                  502,
                  `Jenkins failed to download plugin "${shortName}" (${failedJob.name || 'InstallationJob'}).`
                );
              }
              const stillDownloading = installJobs.some((j) => {
                const stType = String(j?.status?.type || '').toLowerCase();
                return (
                  stType.includes('pending') ||
                  stType.includes('installing') ||
                  j?.status?.success === undefined ||
                  j?.status?.success === null
                );
              });
              const anySucceeded = installJobs.some((j) => j?.status?.success === true);
              const needsRestart =
                Boolean(uj?.restartRequiredForCompletion) ||
                (!stillDownloading && anySucceeded);
              if (needsRestart) {
                restartedOnce = true;
                const rc = await jenkinsCrumbHeaders(cfg);
                await fetch(`${cfg.url}/safeRestart`, {
                  method: 'POST',
                  headers: { Authorization: jenkinsAuthHeader(cfg), ...rc },
                  signal: AbortSignal.timeout(10000),
                }).catch(() => {});
              }
            }
          }
        } catch (err) {
          if (err instanceof HttpError) throw err;
          // Jenkins may be restarting
        }
      }

      throw new HttpError(
        502,
        `Jenkins plugin "${shortName}" installation was triggered but is not active yet. Restart Jenkins or wait for plugin installation to finish and retry.`
      );
    };

    const ensureJenkinsAwsCredentials = async (
      cfg: { url: string; user: string; token: string },
      params: {
        credentialsId: string;
        accessKeyId: string;
        secretAccessKey: string;
        description?: string;
      }
    ): Promise<{ pluginNewlyInstalled: boolean; action: 'created' | 'updated' }> => {
      const pluginRes = await ensureJenkinsPluginInstalled(cfg, 'aws-credentials');
      const auth = jenkinsAuthHeader(cfg);
      const desc = params.description || `Managed AWS credential ${params.credentialsId}`;
      const encodedId = encodeURIComponent(params.credentialsId);

      const checkUrl = `${cfg.url}/credentials/store/system/domain/_/credential/${encodedId}/api/json`;
      const checkExists = async (): Promise<boolean> => {
        const r = await fetch(checkUrl, {
          headers: { Authorization: auth, Accept: 'application/json' },
          signal: AbortSignal.timeout(10000),
        });
        return r.status === 200;
      };

      const xmlBody = `<com.cloudbees.jenkins.plugins.awscredentials.AWSCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>${xmlEscape(params.credentialsId)}</id>
  <description>${xmlEscape(desc)}</description>
  <accessKey>${xmlEscape(params.accessKeyId)}</accessKey>
  <secretKey>${xmlEscape(params.secretAccessKey)}</secretKey>
  <iamRoleArn></iamRoleArn>
  <iamMfaSerialNumber></iamMfaSerialNumber>
</com.cloudbees.jenkins.plugins.awscredentials.AWSCredentialsImpl>`;

      if (await checkExists()) {
        const crumbs = await jenkinsCrumbHeaders(cfg);
        const upd = await fetch(
          `${cfg.url}/credentials/store/system/domain/_/credential/${encodedId}/config.xml`,
          {
            method: 'POST',
            headers: {
              Authorization: auth,
              'Content-Type': 'application/xml',
              ...crumbs,
            },
            body: xmlBody,
            signal: AbortSignal.timeout(12000),
          }
        );
        if (upd.ok && (await checkExists())) {
          return { pluginNewlyInstalled: pluginRes.newlyInstalled, action: 'updated' };
        }
        const delCrumbs = await jenkinsCrumbHeaders(cfg);
        await fetch(
          `${cfg.url}/credentials/store/system/domain/_/credential/${encodedId}/doDelete`,
          {
            method: 'POST',
            headers: { Authorization: auth, ...delCrumbs },
            signal: AbortSignal.timeout(12000),
          }
        ).catch(() => {});
      }

      // Primary: direct XML POST to createCredentials (avoids Stapler JSON form 302 silent drops)
      const xmlCrumbs = await jenkinsCrumbHeaders(cfg);
      const xmlCreate = await fetch(`${cfg.url}/credentials/store/system/domain/_/createCredentials`, {
        method: 'POST',
        headers: {
          Authorization: auth,
          'Content-Type': 'application/xml',
          ...xmlCrumbs,
        },
        body: xmlBody,
        signal: AbortSignal.timeout(12000),
      });

      if (xmlCreate.ok && (await checkExists())) {
        return { pluginNewlyInstalled: pluginRes.newlyInstalled, action: 'created' };
      }

      // Fallback: Stapler JSON form with both stapler-class and $class
      const formCrumbs = await jenkinsCrumbHeaders(cfg);
      const payload = {
        '': '0',
        credentials: {
          scope: 'GLOBAL',
          id: params.credentialsId,
          accessKey: params.accessKeyId,
          secretKey: params.secretAccessKey,
          description: desc,
          iamRoleArn: '',
          iamMfaSerialNumber: '',
          'stapler-class': 'com.cloudbees.jenkins.plugins.awscredentials.AWSCredentialsImpl',
          '$class': 'com.cloudbees.jenkins.plugins.awscredentials.AWSCredentialsImpl',
        },
      };
      const formBody = new URLSearchParams({ json: JSON.stringify(payload) });
      const resp = await fetch(`${cfg.url}/credentials/store/system/domain/_/createCredentials`, {
        method: 'POST',
        headers: {
          Authorization: auth,
          'Content-Type': 'application/x-www-form-urlencoded',
          ...formCrumbs,
        },
        body: formBody.toString(),
        signal: AbortSignal.timeout(12000),
      });

      if (await checkExists()) {
        return { pluginNewlyInstalled: pluginRes.newlyInstalled, action: 'created' };
      }

      const errSnippet = (!xmlCreate.ok ? await xmlCreate.text() : !resp.ok ? await resp.text() : '').slice(0, 240);
      throw new HttpError(
        502,
        `Jenkins did not persist AWS credential '${params.credentialsId}' (XML HTTP ${xmlCreate.status}, Form HTTP ${resp.status}). ${errSnippet}`
      );
    };

    app.post('/api/credentials/aws', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        const body = req.body || {};
        const credentialsId = String(body.credentials_id || '').trim();
        const accessKeyId = String(body.access_key_id || '').trim();
        const secretAccessKey = String(body.secret_access_key || '').trim();
        const region = String(body.region || 'us-east-1').trim() || 'us-east-1';
        const description = String(body.description || '').trim();
        const syncToJenkins = body.sync_to_jenkins !== false;

        if (!/^[A-Za-z0-9_.-]{2,64}$/.test(credentialsId)) {
          throw new HttpError(
            400,
            'Jenkins AWS Credentials ID must be 2-64 characters using letters, numbers, dots, underscores, or hyphens.'
          );
        }
        if (!accessKeyId || !secretAccessKey) {
          throw new HttpError(400, 'Both AWS Access Key ID and AWS Secret Access Key are required.');
        }

        const maskedAccessKey = maskSecret(accessKeyId);
        const secretRef = storeSecret(
          subId,
          'aws_iam_credentials',
          {
            credentials_id: credentialsId,
            access_key_id: accessKeyId,
            secret_access_key: secretAccessKey,
            region,
          },
          {
            credentials_id: credentialsId,
            region,
            masked_access_key: maskedAccessKey,
          }
        );

        let jenkinsSynced = false;
        let pluginInstalled = false;
        let jenkinsAction: string | null = null;
        let statusMessage = 'Encrypted AWS credentials saved to vault.';

        const jenkinsCfg = resolveJenkinsConfig(subId);
        if (syncToJenkins && jenkinsCfg && jenkinsCfg.url && jenkinsCfg.token) {
          const syncRes = await ensureJenkinsAwsCredentials(jenkinsCfg, {
            credentialsId,
            accessKeyId,
            secretAccessKey,
            description: description || `AWS IAM credentials (${region})`,
          });
          jenkinsSynced = true;
          pluginInstalled = true;
          jenkinsAction = syncRes.action;
          statusMessage = `AWS credentials '${credentialsId}' ${syncRes.action} in Jenkins (aws-credentials plugin active).`;
        } else if (syncToJenkins) {
          statusMessage =
            'Encrypted AWS credentials saved to vault. Configure Jenkins URL/token to sync credentials directly to Jenkins.';
        }

        addAuditLog({
          subscriptionId: subId,
          userId: req.authUser!.id,
          actor: req.authUser!.username,
          category: 'Credentials',
          action: `Configured AWS Jenkins credential '${credentialsId}'`,
          target: credentialsId,
          outcome: 'Allowed',
          details: `region=${region}, accessKey=${maskedAccessKey}, jenkinsSynced=${jenkinsSynced}`,
        });

        res.status(201).json({
          status: jenkinsSynced ? 'synced' : 'stored',
          credentials_id: credentialsId,
          credential_reference: secretRef,
          region,
          masked_access_key: maskedAccessKey,
          plugin_installed: pluginInstalled,
          jenkins_synced: jenkinsSynced,
          jenkins_action: jenkinsAction,
          message: statusMessage,
        });
      } catch (err) {
        next(err);
      }
    });

    const resolveSonarQubeConfig = (subId: string): { url: string; token: string } | null => {
      const envUrl = (process.env.SONARQUBE_URL || '').trim().replace(/\/+$/, '');
      if (envUrl) {
        return {
          url: envUrl,
          token: (process.env.SONARQUBE_TOKEN || process.env.SONARQUBE_API_TOKEN || '').trim(),
        };
      }
      const tool = db
        .prepare("SELECT * FROM tool_instances WHERE subscription_id = ? AND tool_type = 'sonarqube' LIMIT 1")
        .get(subId) as any;
      if (tool?.service_url) {
        return {
          url: String(tool.service_url).trim().replace(/\/+$/, ''),
          token: (process.env.SONARQUBE_TOKEN || '').trim(),
        };
      }
      const ws = db.prepare('SELECT state_json FROM workspace_states WHERE subscription_id = ?').get(subId) as any;
      if (ws?.state_json) {
        try {
          const parsed = JSON.parse(ws.state_json);
          const conn = (parsed.connectors || []).find((c: any) => c.type === 'SonarQube' && c.config?.serverUrl);
          if (conn) {
            return {
              url: String(conn.config.serverUrl).trim().replace(/\/+$/, ''),
              token: resolveConnectorSecret(subId, conn.config.tokenSecret),
            };
          }
        } catch {
          // ignore
        }
      }
      return null;
    };

    const resolveNexusConfig = (subId: string): { url: string; user: string; token: string } | null => {
      const envUrl = (process.env.NEXUS_URL || '').trim().replace(/\/+$/, '');
      if (envUrl) {
        return {
          url: envUrl,
          user: (process.env.NEXUS_USER || process.env.NEXUS_USERNAME || 'jenkins-publisher').trim(),
          token: (process.env.NEXUS_API_TOKEN || process.env.NEXUS_PASSWORD || '').trim(),
        };
      }
      const tool = db
        .prepare("SELECT * FROM tool_instances WHERE subscription_id = ? AND tool_type = 'nexus' LIMIT 1")
        .get(subId) as any;
      if (tool?.service_url) {
        return {
          url: String(tool.service_url).trim().replace(/\/+$/, ''),
          user: (process.env.NEXUS_USER || process.env.NEXUS_USERNAME || 'jenkins-publisher').trim(),
          token: (process.env.NEXUS_API_TOKEN || process.env.NEXUS_PASSWORD || '').trim(),
        };
      }
      const ws = db.prepare('SELECT state_json FROM workspace_states WHERE subscription_id = ?').get(subId) as any;
      if (ws?.state_json) {
        try {
          const parsed = JSON.parse(ws.state_json);
          const conn = (parsed.connectors || []).find(
            (c: any) => c.type === 'Nexus' && (c.config?.nexusUrl || c.config?.serverUrl)
          );
          if (conn) {
            return {
              url: String(conn.config.nexusUrl || conn.config.serverUrl).trim().replace(/\/+$/, ''),
              user: String(conn.config.username || 'jenkins-publisher').trim(),
              token: resolveConnectorSecret(subId, conn.config.tokenSecret || conn.config.passwordSecret),
            };
          }
        } catch {
          // ignore
        }
      }
      return null;
    };

    const nexusAuthHeaders = (cfg: { url: string; user: string; token: string }): Record<string, string> => {
      if (!cfg.token) return {};
      return {
        Authorization: `Basic ${Buffer.from(`${cfg.user || 'admin'}:${cfg.token}`).toString('base64')}`,
      };
    };

    const nexusFetch = async (
      cfg: { url: string; user: string; token: string },
      pathAndQuery: string,
      accept = 'application/json'
    ) => {
      const resp = await fetch(`${cfg.url}${pathAndQuery}`, {
        headers: {
          Accept: accept,
          ...nexusAuthHeaders(cfg),
        },
        signal: AbortSignal.timeout(12000),
      });
      return resp;
    };

    const buildNexusUiUrl = (
      serviceUrl: string,
      repository?: string,
      groupId?: string,
      artifactId?: string,
      version?: string
    ): string => {
      const base = (serviceUrl || '').replace(/\/+$/, '');
      if (!base) return '';
      if (repository && groupId && artifactId) {
        const parts = [`maven.groupId=${groupId}`, `maven.artifactId=${artifactId}`];
        if (version) parts.push(`maven.baseVersion=${version}`);
        return `${base}/#browse/search/maven=${encodeURIComponent(parts.join(' AND '))}`;
      }
      if (repository) {
        return `${base}/#browse/browse:${encodeURIComponent(repository)}`;
      }
      return base;
    };

    const isAuxArtifactFile = (name: string): boolean => {
      const lower = name.toLowerCase();
      return (
        lower === 'maven-metadata.xml' ||
        lower.startsWith('maven-metadata.xml.') ||
        lower.endsWith('.sha1') ||
        lower.endsWith('.sha256') ||
        lower.endsWith('.sha512') ||
        lower.endsWith('.md5') ||
        lower.endsWith('.asc')
      );
    };

    const inferPackaging = (filename: string, asset?: any): string => {
      const ext = String(asset?.maven2?.extension || '').trim();
      if (ext) return ext.toUpperCase();
      const lower = filename.toLowerCase();
      for (const [sfx, lbl] of [
        ['.tar.gz', 'TAR.GZ'],
        ['.tgz', 'TGZ'],
        ['.war', 'WAR'],
        ['.jar', 'JAR'],
        ['.pom', 'POM'],
        ['.zip', 'ZIP'],
        ['.whl', 'WHL'],
        ['.json', 'JSON'],
        ['.html', 'HTML'],
      ] as const) {
        if (lower.endsWith(sfx)) return lbl;
      }
      const part = filename.split('.').pop();
      return part && part !== filename ? part.toUpperCase() : 'FILE';
    };

    const escapeHtml = (val: string): string =>
      String(val || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const decodeHtmlEntities = (val: string): string =>
      String(val || '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&nbsp;/g, ' ')
        .trim();

    const stripTags = (val: string): string =>
      decodeHtmlEntities(String(val || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

    const parseNexusSizeBytes = (sizeLabel: string): number | null => {
      const s = sizeLabel.trim();
      if (!s || s === '-' || s === '—') return null;
      if (/^\d+$/.test(s)) return Number(s);
      const m = s.match(/^([\d.]+)\s*(B|KB|KiB|MB|MiB|GB|GiB|K|M|G)?$/i);
      if (!m) return null;
      const num = Number(m[1]);
      const unit = (m[2] || 'B').toUpperCase();
      if (unit === 'B') return Math.round(num);
      if (unit === 'K' || unit === 'KB' || unit === 'KIB') return Math.round(num * 1024);
      if (unit === 'M' || unit === 'MB' || unit === 'MIB') return Math.round(num * 1024 * 1024);
      if (unit === 'G' || unit === 'GB' || unit === 'GIB') return Math.round(num * 1024 * 1024 * 1024);
      return null;
    };

    interface NexusBrowseEntry {
      name: string;
      path: string;
      is_dir: boolean;
      last_modified: string | null;
      size_bytes: number | null;
      size_label: string;
      description: string;
      download_url: string;
      asset_id?: string;
      sha1?: string;
      sha256?: string;
      content_type?: string;
    }

    const parseNexusBrowseHtml = (
      htmlText: string,
      repository: string,
      currentPath: string,
      nexusBaseUrl: string
    ): NexusBrowseEntry[] => {
      const entries: NexusBrowseEntry[] = [];
      const cleanCurr = currentPath.replace(/^\/+|\/+$/g, '');
      const trMatches = htmlText.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi);
      for (const tr of trMatches) {
        const rowHtml = tr[1];
        const tdMatches = [...rowHtml.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)];
        if (tdMatches.length === 0) continue;
        const linkMatch = tdMatches[0][1].match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
        if (!linkMatch) continue;
        const href = decodeHtmlEntities(linkMatch[1]);
        const name = stripTags(linkMatch[2]);
        if (!name || name === 'Parent Directory' || name === '../' || name === '..' || href === '../') {
          continue;
        }
        const isDir = name.endsWith('/') || href.endsWith('/');
        const cleanName = name.replace(/\/+$/, '');
        const lastModified = tdMatches[1] ? stripTags(tdMatches[1][1]) || null : null;
        const sizeLabel = tdMatches[2] ? stripTags(tdMatches[2][1]) : isDir ? '—' : '';
        const description = tdMatches[3] ? stripTags(tdMatches[3][1]) : '';
        const relPath = cleanCurr ? `${cleanCurr}/${cleanName}` : cleanName;
        const normalizedRelPath = isDir ? `${relPath}/` : relPath;
        const downloadUrl =
          /^https?:\/\//i.test(href)
            ? href
            : href.startsWith('/')
              ? `${nexusBaseUrl}${href}`
              : repository
                ? `${nexusBaseUrl}/repository/${encodeURIComponent(repository)}/${relPath}`
                : `${nexusBaseUrl}/${relPath}`;
        entries.push({
          name: cleanName,
          path: normalizedRelPath,
          is_dir: isDir,
          last_modified: lastModified,
          size_bytes: isDir ? null : parseNexusSizeBytes(sizeLabel),
          size_label: isDir ? '—' : sizeLabel || '—',
          description,
          download_url: downloadUrl,
        });
      }
      entries.sort((a, b) => (a.is_dir === b.is_dir ? a.name.localeCompare(b.name) : a.is_dir ? -1 : 1));
      return entries;
    };

    const formatBytesShort = (bytes: number | null | undefined): string => {
      if (bytes == null || bytes < 0) return '—';
      if (bytes === 0) return '0 B';
      const units = ['B', 'KB', 'MB', 'GB'];
      let val = bytes;
      let idx = 0;
      while (val >= 1024 && idx < units.length - 1) {
        val /= 1024;
        idx += 1;
      }
      return `${val >= 10 || idx === 0 ? val.toFixed(idx === 0 ? 0 : 1) : val.toFixed(2)} ${units[idx]}`;
    };

    const buildVirtualEntriesFromPaths = (
      items: Array<{
        path: string;
        size_bytes?: number | null;
        last_modified?: string | null;
        download_url?: string;
        asset_id?: string;
        sha1?: string;
        sha256?: string;
        content_type?: string;
        description?: string;
      }>,
      repository: string,
      currentPath: string,
      nexusBaseUrl: string
    ): NexusBrowseEntry[] => {
      const cleanCurr = currentPath.replace(/^\/+|\/+$/g, '');
      const prefix = cleanCurr ? `${cleanCurr}/` : '';
      const folderMap = new Map<string, NexusBrowseEntry>();
      const fileMap = new Map<string, NexusBrowseEntry>();
      for (const item of items) {
        const rel = String(item.path || '').replace(/^\/+/, '');
        if (!rel || (prefix && !rel.startsWith(prefix))) continue;
        const remainder = prefix ? rel.slice(prefix.length) : rel;
        if (!remainder) continue;
        const slashIdx = remainder.indexOf('/');
        if (slashIdx >= 0) {
          const dirName = remainder.slice(0, slashIdx);
          if (!dirName) continue;
          const dirPath = cleanCurr ? `${cleanCurr}/${dirName}/` : `${dirName}/`;
          const existing = folderMap.get(dirName);
          const lm = item.last_modified || null;
          if (!existing) {
            folderMap.set(dirName, {
              name: dirName,
              path: dirPath,
              is_dir: true,
              last_modified: lm,
              size_bytes: null,
              size_label: '—',
              description: 'Directory',
              download_url: nexusBaseUrl
                ? `${nexusBaseUrl}/service/rest/repository/browse/${encodeURIComponent(repository)}/${dirPath}`
                : '',
            });
          } else if (lm && (!existing.last_modified || lm > existing.last_modified)) {
            existing.last_modified = lm;
          }
        } else {
          if (!fileMap.has(remainder)) {
            fileMap.set(remainder, {
              name: remainder,
              path: rel,
              is_dir: false,
              last_modified: item.last_modified || null,
              size_bytes: item.size_bytes ?? null,
              size_label: formatBytesShort(item.size_bytes),
              description: item.description || item.content_type || inferPackaging(remainder),
              download_url:
                item.download_url ||
                (nexusBaseUrl ? `${nexusBaseUrl}/repository/${encodeURIComponent(repository)}/${rel}` : ''),
              asset_id: item.asset_id,
              sha1: item.sha1,
              sha256: item.sha256,
              content_type: item.content_type,
            });
          }
        }
      }
      return [
        ...Array.from(folderMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
        ...Array.from(fileMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
      ];
    };

    const buildSanitizedNexusHtmlDocument = ({
      repository,
      currentPath,
      entries,
      sourceLabel,
    }: {
      repository: string;
      currentPath: string;
      entries: NexusBrowseEntry[];
      sourceLabel: string;
    }): string => {
      const cleanCurr = currentPath.replace(/^\/+|\/+$/g, '');
      const indexHeading = repository
        ? cleanCurr
          ? `/repository/${repository}/${cleanCurr}/`
          : `/repository/${repository}/`
        : '/repositories/';
      const parentRow =
        repository || cleanCurr
          ? `<tr><td><a href="#parent">Parent Directory</a></td><td>&nbsp;</td><td align="right">&nbsp;</td><td>&nbsp;</td></tr>`
          : '';
      const rows = entries
        .map((e) => {
          const displayName = e.is_dir ? `${e.name}/` : e.name;
          const lm = e.last_modified ? escapeHtml(e.last_modified) : '&nbsp;';
          const sz = e.is_dir ? '&nbsp;' : escapeHtml(e.size_label || '—');
          const desc = escapeHtml(e.description || (e.sha1 ? `SHA-1: ${e.sha1.slice(0, 12)}` : ''));
          return `<tr>
  <td><a href="#entry:${escapeHtml(e.path)}">${escapeHtml(displayName)}</a></td>
  <td>${lm}</td>
  <td align="right">${sz}</td>
  <td>${desc || '&nbsp;'}</td>
</tr>`;
        })
        .join('\n');

      return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Index of ${escapeHtml(indexHeading)} - Sonatype Nexus Repository</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0B0D12; color: #E6E9F0; margin: 0; padding: 18px 22px; font-size: 13px; }
    .nx-header { display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #232836; padding-bottom: 10px; margin-bottom: 14px; }
    h1 { font-size: 16px; margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #FFFFFF; }
    .nx-badge { font-size: 11px; color: #38C6F4; background: rgba(0,173,228,0.12); border: 1px solid rgba(0,173,228,0.35); padding: 2px 8px; border-radius: 4px; }
    table { width: 100%; border-collapse: collapse; }
    th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #8C96AA; border-bottom: 1px solid #232836; padding: 8px 10px; background: #121620; }
    td { padding: 7px 10px; border-bottom: 1px solid #1A202D; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: #D5DAE6; }
    tr:hover td { background: #161B28; }
    a { color: #38C6F4; text-decoration: none; }
    a:hover { text-decoration: underline; }
    td[align="right"], th[align="right"] { text-align: right; }
  </style>
</head>
<body>
  <div class="nx-header">
    <h1>Index of ${escapeHtml(indexHeading)}</h1>
    <span class="nx-badge">${escapeHtml(sourceLabel)}</span>
  </div>
  <table>
    <thead>
      <tr>
        <th>Name</th>
        <th>Last Modified</th>
        <th align="right">Size</th>
        <th>Description</th>
      </tr>
    </thead>
    <tbody>
      ${parentRow}
      ${rows || '<tr><td colspan="4" style="color:#7B859C;text-align:center;padding:18px;">Empty repository directory</td></tr>'}
    </tbody>
  </table>
</body>
</html>`;
    };

    const formatStoredArtifact = (r: any, nexusUrl: string, pipelineName: string, inNexus = true) => ({
      id: r.id,
      subscription_id: r.subscription_id,
      pipeline_id: r.pipeline_id,
      pipeline_name: pipelineName,
      branch: r.branch,
      build_number: r.build_number,
      commit_sha: r.commit_sha,
      repository: r.repository,
      format: r.format || 'maven2',
      group_id: r.group_id || '',
      artifact_id: r.artifact_id || '',
      version: r.version || '',
      resolved_version: r.resolved_version || r.version || '',
      is_snapshot: Boolean(r.is_snapshot),
      component_id: r.component_id || null,
      primary_asset_id: r.primary_asset_id || '',
      artifact_name: r.primary_artifact_name || r.artifact_id || 'artifact',
      packaging: r.packaging || 'FILE',
      file_size_bytes: Number(r.file_size_bytes || 0),
      download_url: r.primary_download_url || '',
      checksums: JSON.parse(r.checksums_json || '{}'),
      related_files: JSON.parse(r.assets_json || '[]'),
      published_at: r.published_at || r.created_at,
      in_nexus: inNexus,
      nexus_ui_url: nexusUrl
        ? buildNexusUiUrl(nexusUrl, r.repository, r.group_id, r.artifact_id, r.version)
        : '',
    });

    const groupLiveNexusAssets = (
      rawAssets: any[],
      nexusUrl: string,
      pipelineId = '',
      pipelineName = 'Nexus Repository',
      branch = 'main',
      buildNumber = 0
    ) => {
      const groups = new Map<string, any[]>();
      for (const asset of rawAssets) {
        const assetPath = String(asset.path || '').replace(/^\/+/, '');
        const fname = assetPath.split('/').pop() || assetPath;
        if (!fname || isAuxArtifactFile(fname)) continue;
        const repo = String(asset.repository || 'maven-releases');
        const m2 = asset.maven2 || {};
        const groupId = String(m2.groupId || '');
        const artifactId = String(m2.artifactId || fname);
        const version = String(m2.baseVersion || m2.version || '');
        const key = groupId && artifactId ? `${repo}:${groupId}:${artifactId}:${version}` : `${repo}:${assetPath}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(asset);
      }

      const items: any[] = [];
      for (const [, assets] of groups.entries()) {
        assets.sort((a, b) => {
          const an = String(a.path || '').toLowerCase();
          const bn = String(b.path || '').toLowerCase();
          const rank = (s: string) =>
            s.endsWith('.war') ? 0 : s.endsWith('.jar') && !s.includes('-sources') && !s.includes('-javadoc') ? 1 : s.endsWith('.pom') ? 5 : 2;
          return rank(an) - rank(bn);
        });
        const primary = assets[0];
        const assetPath = String(primary.path || '').replace(/^\/+/, '');
        const fname = assetPath.split('/').pop() || assetPath || 'artifact';
        const repo = String(primary.repository || 'maven-releases');
        const m2 = primary.maven2 || {};
        const groupId = String(m2.groupId || '');
        const artifactId = String(m2.artifactId || fname.replace(/\.[^.]+$/, ''));
        const version = String(m2.baseVersion || m2.version || '');
        const resolvedVersion = String(m2.version || version || '');
        const checksum = primary.checksum || {};
        items.push({
          id: `nx_${Buffer.from(`${repo}:${assetPath}`).toString('base64url').slice(0, 24)}`,
          pipeline_id: pipelineId,
          pipeline_name: pipelineName,
          branch,
          build_number: buildNumber,
          repository: repo,
          format: String(primary.format || 'maven2'),
          group_id: groupId,
          artifact_id: artifactId,
          version: version || 'latest',
          resolved_version: resolvedVersion || version || 'latest',
          is_snapshot: Boolean((version || '').includes('SNAPSHOT') || repo.toLowerCase().includes('snapshot')),
          primary_asset_id: String(primary.id || ''),
          artifact_name: fname,
          packaging: inferPackaging(fname, primary),
          file_size_bytes: Number(primary.fileSize || 0),
          download_url: String(primary.downloadUrl || (nexusUrl ? `${nexusUrl}/repository/${repo}/${assetPath}` : '')),
          checksums: {
            sha1: checksum.sha1 || '',
            sha256: checksum.sha256 || '',
            md5: checksum.md5 || '',
            sha512: checksum.sha512 || '',
          },
          related_files: assets.map((a) => ({
            id: String(a.id || ''),
            path: String(a.path || ''),
            name: String(a.path || '').split('/').pop() || '',
            repository: String(a.repository || repo),
            packaging: inferPackaging(String(a.path || ''), a),
            file_size_bytes: Number(a.fileSize || 0),
            download_url: String(a.downloadUrl || ''),
            last_modified: a.lastModified || null,
            checksum: a.checksum || {},
          })),
          published_at: primary.lastModified || nowIso(),
          in_nexus: true,
          nexus_ui_url: nexusUrl ? buildNexusUiUrl(nexusUrl, repo, groupId, artifactId, version) : '',
        });
      }
      return items;
    };

    const sonarFetchJson = async (sonarCfg: { url: string; token: string }, pathWithQuery: string) => {
      const headers: Record<string, string> = {};
      if (sonarCfg.token) {
        headers.Authorization = `Basic ${Buffer.from(`${sonarCfg.token}:`).toString('base64')}`;
      }
      const resp = await fetch(`${sonarCfg.url}${pathWithQuery}`, {
        headers,
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) {
        throw new Error(`SonarQube HTTP ${resp.status}`);
      }
      return (await resp.json()) as any;
    };

    const extractConfiguredSonarSteps = (pRow: any, branch: string) => {
      const pCfg = JSON.parse(pRow.pipeline_configuration || pRow.pipeline_configuration_json || '{}');
      const bCfg = JSON.parse(pRow.branch_configuration || pRow.branch_configuration_json || '{}');
      const stages: any[] =
        bCfg?.branchConfigs?.[branch]?.stages ||
        pCfg?.multibranchConfig?.branchConfigs?.[branch]?.stages ||
        pCfg?.stages ||
        [];
      const configuredSteps: Array<{
        step_key: string;
        step_name: string;
        project_key: string;
        abort_on_qg_fail: boolean;
      }> = [];
      stages.forEach((st: any) => {
        (st?.steps || []).forEach((step: any) => {
          if (step?.enabled !== false && step?.type === 'SonarQubeScan') {
            const safeSlug = branch.replace(/[^a-zA-Z0-9._-]/g, '-').toLowerCase();
            const defaultKey =
              pRow.pipeline_type === 'Multibranch' ? `${pRow.identifier}-${safeSlug}` : pRow.identifier;
            configuredSteps.push({
              step_key: step.id || `scan_${configuredSteps.length}`,
              step_name: step.name || 'SonarQube Scan',
              project_key: step?.config?.projectKey || defaultKey,
              abort_on_qg_fail: true,
            });
          }
        });
      });
      return configuredSteps;
    };

    const collectLiveSonarForBuild = async (
      subId: string,
      pRow: any,
      branch: string,
      buildNum: number,
      sonarCfg: { url: string; token: string }
    ) => {
      const steps = extractConfiguredSonarSteps(pRow, branch);
      if (steps.length === 0) return [];
      const ratingMap: Record<string, string> = { '1': 'A', '1.0': 'A', '2': 'B', '2.0': 'B', '3': 'C', '3.0': 'C', '4': 'D', '4.0': 'D', '5': 'E', '5.0': 'E' };
      const metricKeys = [
        'alert_status', 'bugs', 'vulnerabilities', 'code_smells', 'security_hotspots',
        'security_hotspots_reviewed', 'security_review_rating', 'coverage', 'line_coverage',
        'branch_coverage', 'uncovered_lines', 'lines_to_cover', 'duplicated_lines_density',
        'duplicated_lines', 'duplicated_blocks', 'sqale_index', 'sqale_debt_ratio',
        'ncloc', 'lines', 'files', 'functions', 'classes', 'complexity',
        'reliability_rating', 'security_rating', 'sqale_rating',
        'new_bugs', 'new_vulnerabilities', 'new_code_smells', 'new_security_hotspots',
        'new_coverage', 'new_duplicated_lines_density', 'new_lines',
      ].join(',');

      let versionStr: string | null = null;
      try {
        const verRes = await fetch(`${sonarCfg.url}/api/server/version`, { signal: AbortSignal.timeout(5000) });
        if (verRes.ok) versionStr = (await verRes.text()).trim();
      } catch {
        // optional
      }

      const collected: any[] = [];
      for (let idx = 0; idx < steps.length; idx += 1) {
        const st = steps[idx];
        const pk = encodeURIComponent(st.project_key);
        const [qgRes, measRes, issRes, hotRes] = await Promise.all([
          sonarFetchJson(sonarCfg, `/api/qualitygates/project_status?projectKey=${pk}`).catch(() => null),
          sonarFetchJson(sonarCfg, `/api/measures/component?component=${pk}&metricKeys=${encodeURIComponent(metricKeys)}`).catch(() => null),
          sonarFetchJson(sonarCfg, `/api/issues/search?componentKeys=${pk}&ps=100`).catch(() => null),
          sonarFetchJson(sonarCfg, `/api/hotspots/search?projectKey=${pk}&ps=50`).catch(() => null),
        ]);
        if (!qgRes && !measRes && !issRes) continue;

        const mMap: Record<string, string> = {};
        for (const m of measRes?.component?.measures || []) {
          mMap[m.metric] = m.value ?? m.period?.value ?? '';
        }
        const toNum = (k: string): number | null => (mMap[k] !== undefined && mMap[k] !== '' ? Number(mMap[k]) : null);
        const qgStatus = String(qgRes?.projectStatus?.status || mMap.alert_status || 'NONE').toUpperCase();
        const qgConditions = (qgRes?.projectStatus?.conditions || []).map((c: any) => ({
          metric_key: c.metricKey,
          metric_name: c.metricKey,
          scope: String(c.metricKey || '').startsWith('new_') ? 'New Code' : 'Overall Code',
          actual_value: c.actualValue,
          threshold: c.errorThreshold,
          comparator: c.comparator,
          status: c.status,
          passed: c.status === 'OK',
        }));
        const overallMetrics = {
          bugs: toNum('bugs'),
          vulnerabilities: toNum('vulnerabilities'),
          code_smells: toNum('code_smells'),
          security_hotspots: toNum('security_hotspots'),
          security_hotspots_reviewed_pct: toNum('security_hotspots_reviewed'),
          security_review_rating: ratingMap[mMap.security_review_rating] || null,
          coverage: toNum('coverage'),
          line_coverage: toNum('line_coverage'),
          branch_coverage: toNum('branch_coverage'),
          uncovered_lines: toNum('uncovered_lines'),
          lines_to_cover: toNum('lines_to_cover'),
          duplicated_lines_density: toNum('duplicated_lines_density'),
          duplicated_lines: toNum('duplicated_lines'),
          duplicated_blocks: toNum('duplicated_blocks'),
          technical_debt_minutes: toNum('sqale_index'),
          sqale_debt_ratio: toNum('sqale_debt_ratio'),
          ncloc: toNum('ncloc'),
          total_lines: toNum('lines'),
          files: toNum('files'),
          functions: toNum('functions'),
          classes: toNum('classes'),
          complexity: toNum('complexity'),
          reliability_rating: ratingMap[mMap.reliability_rating] || null,
          security_rating: ratingMap[mMap.security_rating] || null,
          maintainability_rating: ratingMap[mMap.sqale_rating] || null,
        };
        const newCodeMetrics = {
          new_bugs: toNum('new_bugs'),
          new_vulnerabilities: toNum('new_vulnerabilities'),
          new_code_smells: toNum('new_code_smells'),
          new_security_hotspots: toNum('new_security_hotspots'),
          new_coverage: toNum('new_coverage'),
          new_duplicated_lines_density: toNum('new_duplicated_lines_density'),
          new_lines: toNum('new_lines'),
        };
        const issuesList = Array.isArray(issRes?.issues) ? issRes.issues : [];
        const bySev: Record<string, number> = {};
        const byType: Record<string, number> = {};
        const byStatus: Record<string, number> = {};
        for (const it of issuesList) {
          if (it.severity) bySev[it.severity] = (bySev[it.severity] || 0) + 1;
          if (it.type) byType[it.type] = (byType[it.type] || 0) + 1;
          if (it.status) byStatus[it.status] = (byStatus[it.status] || 0) + 1;
        }
        const issueSummary = { total: issRes?.total ?? issuesList.length, by_severity: bySev, by_type: byType, by_status: byStatus };
        const hotspotsItems = Array.isArray(hotRes?.hotspots) ? hotRes.hotspots : [];
        const hotspotsObj = {
          available: Boolean(hotRes),
          total: hotRes?.paging?.total ?? hotspotsItems.length,
          reviewed: hotspotsItems.filter((h: any) => h.status === 'REVIEWED').length,
          to_review: hotspotsItems.filter((h: any) => h.status === 'TO_REVIEW').length,
          security_review_rating: overallMetrics.security_review_rating,
          items: hotspotsItems.map((h: any) => ({
            key: h.key,
            message: h.message,
            component: h.component,
            file_path: String(h.component || '').split(':').slice(1).join(':') || h.component,
            line: h.line ?? null,
            status: h.status,
            resolution: h.resolution ?? null,
            security_category: h.securityCategory,
            vulnerability_probability: h.vulnerabilityProbability,
            author: h.author,
            creation_date: h.creationDate,
            rule_key: h.ruleKey,
            sonarqube_url: `${sonarCfg.url}/security_hotspots?id=${pk}&hotspots=${encodeURIComponent(h.key)}`,
          })),
        };
        const measuresObj = {
          groups: [
            {
              group: 'Reliability & Security',
              metrics: [
                { metric_key: 'bugs', label: 'Bugs', type: 'INT', overall_value: overallMetrics.bugs, new_code_value: newCodeMetrics.new_bugs },
                { metric_key: 'vulnerabilities', label: 'Vulnerabilities', type: 'INT', overall_value: overallMetrics.vulnerabilities, new_code_value: newCodeMetrics.new_vulnerabilities },
                { metric_key: 'security_hotspots', label: 'Security Hotspots', type: 'INT', overall_value: overallMetrics.security_hotspots, new_code_value: newCodeMetrics.new_security_hotspots },
              ],
            },
            {
              group: 'Maintainability & Coverage',
              metrics: [
                { metric_key: 'code_smells', label: 'Code Smells', type: 'INT', overall_value: overallMetrics.code_smells, new_code_value: newCodeMetrics.new_code_smells },
                { metric_key: 'coverage', label: 'Coverage (%)', type: 'PERCENT', overall_value: overallMetrics.coverage, new_code_value: newCodeMetrics.new_coverage },
                { metric_key: 'duplicated_lines_density', label: 'Duplications (%)', type: 'PERCENT', overall_value: overallMetrics.duplicated_lines_density, new_code_value: newCodeMetrics.new_duplicated_lines_density },
                { metric_key: 'ncloc', label: 'Lines of Code', type: 'INT', overall_value: overallMetrics.ncloc, new_code_value: newCodeMetrics.new_lines },
              ],
            },
          ],
          raw: mMap,
        };

        const reportId = makeId('bsr');
        const ts = nowIso();
        db.prepare(
          `INSERT INTO build_sonarqube_reports (
            id, subscription_id, pipeline_id, branch, build_number, step_key, step_index, step_name,
            project_key, qg_status, qg_name, collection_status, scanner_status, dashboard_url,
            sonarqube_version, sonarqube_edition, supports_branches, overall_metrics_json,
            new_code_metrics_json, issue_summary_json, qg_conditions_json, measures_json,
            hotspots_json, analyzed_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', 'SUCCESS', ?, ?, 'community', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(subscription_id, pipeline_id, branch, build_number, step_key) DO UPDATE SET
            qg_status = excluded.qg_status,
            overall_metrics_json = excluded.overall_metrics_json,
            new_code_metrics_json = excluded.new_code_metrics_json,
            issue_summary_json = excluded.issue_summary_json,
            qg_conditions_json = excluded.qg_conditions_json,
            measures_json = excluded.measures_json,
            hotspots_json = excluded.hotspots_json,
            analyzed_at = excluded.analyzed_at,
            updated_at = excluded.updated_at`
        ).run(
          reportId, subId, pRow.id, branch, buildNum, st.step_key, idx, st.step_name,
          st.project_key, qgStatus, 'Sonar way', `${sonarCfg.url}/dashboard?id=${pk}`,
          versionStr, JSON.stringify(overallMetrics), JSON.stringify(newCodeMetrics),
          JSON.stringify(issueSummary), JSON.stringify(qgConditions), JSON.stringify(measuresObj),
          JSON.stringify(hotspotsObj), ts, ts, ts
        );
        const persisted = db
          .prepare('SELECT id FROM build_sonarqube_reports WHERE subscription_id = ? AND pipeline_id = ? AND branch = ? AND build_number = ? AND step_key = ?')
          .get(subId, pRow.id, branch, buildNum, st.step_key) as any;
        const actualReportId = persisted?.id || reportId;
        for (const it of issuesList.slice(0, 100)) {
          db.prepare(
            `INSERT INTO build_sonarqube_issues (
              id, report_id, subscription_id, pipeline_id, branch, build_number, issue_key, rule,
              severity, issue_type, status, resolution, component, file_path, line, message,
              effort, debt, author, creation_date, tags_json, raw_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(report_id, issue_key) DO NOTHING`
          ).run(
            makeId('bsi'), actualReportId, subId, pRow.id, branch, buildNum, it.key, it.rule || '',
            it.severity || null, it.type || null, it.status || null, it.resolution || null,
            it.component || null, String(it.component || '').split(':').slice(1).join(':') || it.component || null,
            it.line ?? null, it.message || '', it.effort || null, it.debt || null,
            it.author || null, it.creationDate || null, JSON.stringify(it.tags || []),
            JSON.stringify(it), ts
          );
        }
        collected.push(actualReportId);
      }
      return collected;
    };

    const formatSonarReportRow = (r: any, pRow: any) => ({
      id: r.id,
      pipeline_id: r.pipeline_id,
      pipeline_type: pRow.pipeline_type,
      branch: r.branch,
      sonar_branch: r.branch,
      build_number: r.build_number,
      step_key: r.step_key,
      step_index: r.step_index,
      step_name: r.step_name,
      collection_status: r.collection_status,
      scanner_status: r.scanner_status,
      qg_status: r.qg_status,
      qg_name: r.qg_name,
      abort_pipeline_on_qg_fail: true,
      project_key: r.project_key,
      project_name: pRow.pipeline_name,
      ce_task_id: r.ce_task_id,
      analysis_id: r.analysis_id,
      dashboard_url: r.dashboard_url,
      is_snapshot_complete: true,
      sonarqube_version: r.sonarqube_version,
      sonarqube_edition: r.sonarqube_edition || 'community',
      supports_branches: Boolean(r.supports_branches),
      supports_new_code: true,
      analyzed_at: r.analyzed_at,
      error_detail: r.error_detail,
      overall_metrics: JSON.parse(r.overall_metrics_json || '{}'),
      new_code_metrics: JSON.parse(r.new_code_metrics_json || '{}'),
      issue_summary: JSON.parse(r.issue_summary_json || '{}'),
      qg_conditions: JSON.parse(r.qg_conditions_json || '[]'),
      measures: JSON.parse(r.measures_json || '{}'),
      issues_meta: { available: true, total: JSON.parse(r.issue_summary_json || '{}')?.total ?? 0 },
      hotspots: JSON.parse(r.hotspots_json || '{"available":false}'),
    });

    // Live Jenkins Build Endpoints (env JENKINS_URL or workspace Jenkins connector)
    app.post('/api/pipelines/:pipelineId/run', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const jCfg = resolveJenkinsConfig(req.activeSub!.id);
        if (!jCfg) {
          throw new HttpError(
            400,
            'No live Jenkins controller URL is connected to this workspace. Configure JENKINS_URL or add a Jenkins Connector to trigger real builds.'
          );
        }
        const pRow = db
          .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
          .get(req.params.pipelineId, req.activeSub!.id) as any;
        if (!pRow) throw new HttpError(404, 'Pipeline not found.');

        const branch = String(req.body?.branch || 'main');
        const auth = Buffer.from(`${jCfg.user}:${jCfg.token}`).toString('base64');
        const jobSegment =
          pRow.pipeline_type === 'Multibranch'
            ? `/job/${encodeURIComponent(pRow.identifier)}/job/${encodeURIComponent(branch)}`
            : `/job/${encodeURIComponent(pRow.identifier)}`;

        const headers: Record<string, string> = { Authorization: `Basic ${auth}` };
        try {
          const crumbResp = await fetch(`${jCfg.url}/crumbIssuer/api/json`, {
            headers: { Authorization: `Basic ${auth}` },
          });
          if (crumbResp.ok) {
            const crumbData = (await crumbResp.json()) as { crumbRequestField?: string; crumb?: string };
            if (crumbData.crumbRequestField && crumbData.crumb) {
              headers[crumbData.crumbRequestField] = crumbData.crumb;
            }
          }
        } catch {
          // Crumb issuer optional or disabled
        }

        const rawParams =
          req.body?.parameters && typeof req.body.parameters === 'object' && !Array.isArray(req.body.parameters)
            ? Object.entries(req.body.parameters as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== null)
            : [];
        const hasParams = rawParams.length > 0;
        const queryString = hasParams
          ? `?${new URLSearchParams(rawParams.map(([k, v]) => [k, String(v)])).toString()}`
          : '';

        const primaryUrl = hasParams
          ? `${jCfg.url}${jobSegment}/buildWithParameters${queryString}`
          : `${jCfg.url}${jobSegment}/build`;
        let buildResp = await fetch(primaryUrl, {
          method: 'POST',
          headers,
        });
        if (buildResp.status === 400 && hasParams) {
          const errText = await buildResp.text().catch(() => '');
          if (errText.toLowerCase().includes('not parameterized')) {
            buildResp = await fetch(`${jCfg.url}${jobSegment}/build`, {
              method: 'POST',
              headers,
            });
          }
        }
        if (!buildResp.ok) {
          const errBody = await buildResp.text().catch(() => '');
          throw new HttpError(
            502,
            `Jenkins returned ${buildResp.status} while triggering build${errBody ? `: ${errBody.slice(0, 200)}` : '.'}`
          );
        }
        const execId = makeId('exec');
        db.prepare(
          `INSERT INTO pipeline_executions (id, subscription_id, pipeline_id, build_number, queue_id, branch, trigger_type, triggered_by, status, duration_ms, started_at, ended_at)
           VALUES (?, ?, ?, NULL, NULL, ?, 'Manual', ?, 'Running', NULL, ?, NULL)`
        ).run(execId, req.activeSub!.id, pRow.id, branch, req.authUser!.username, nowIso());
        res.json({ execution_id: execId, pipeline_id: pRow.id, branch, queue_id: null, status: 'Queued' });
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/pipelines/:pipelineId/builds/:buildNumber/logs', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const jCfg = resolveJenkinsConfig(req.activeSub!.id);
        if (!jCfg) {
          return res.json({
            text: 'No live Jenkins controller is configured in this standalone preview.',
            more_data: false,
            text_size: 0,
          });
        }
        const pRow = db
          .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
          .get(req.params.pipelineId, req.activeSub!.id) as any;
        if (!pRow) throw new HttpError(404, 'Pipeline not found.');
        const branch = String(req.query.branch || 'main');
        const auth = Buffer.from(`${jCfg.user}:${jCfg.token}`).toString('base64');
        const jobSegment =
          pRow.pipeline_type === 'Multibranch'
            ? `/job/${encodeURIComponent(pRow.identifier)}/job/${encodeURIComponent(branch)}`
            : `/job/${encodeURIComponent(pRow.identifier)}`;
        const logResp = await fetch(`${jCfg.url}${jobSegment}/${req.params.buildNumber}/logText/progressiveText?start=0`, {
          headers: { Authorization: `Basic ${auth}` },
        });
        const text = await logResp.text();
        res.json({
          text,
          more_data: logResp.headers.get('x-more-data') === 'true',
          text_size: Number(logResp.headers.get('x-text-size') || text.length),
        });
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/pipelines/:pipelineId/builds', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const pRow = db
          .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
          .get(req.params.pipelineId, req.activeSub!.id) as any;
        if (!pRow) throw new HttpError(404, 'Pipeline not found.');
        const branch = String(req.query.branch || 'main');
        const jCfg = resolveJenkinsConfig(req.activeSub!.id);
        if (!jCfg) {
          const localExecs = db
            .prepare(
              'SELECT * FROM pipeline_executions WHERE subscription_id = ? AND pipeline_id = ? AND branch = ? AND build_number IS NOT NULL ORDER BY build_number DESC LIMIT 25'
            )
            .all(req.activeSub!.id, pRow.id, branch) as any[];
          return res.json({
            pipeline_id: pRow.id,
            branch,
            builds: localExecs.map((e) => ({
              number: e.build_number,
              result: e.status === 'Success' ? 'SUCCESS' : e.status === 'Failed' ? 'FAILURE' : e.status === 'Aborted' ? 'ABORTED' : null,
              building: e.status === 'Running',
              timestamp: new Date(e.started_at).getTime(),
              duration: e.duration_ms || 0,
            })),
          });
        }
        const auth = Buffer.from(`${jCfg.user}:${jCfg.token}`).toString('base64');
        const jobSegment =
          pRow.pipeline_type === 'Multibranch'
            ? `/job/${encodeURIComponent(pRow.identifier)}/job/${encodeURIComponent(branch)}`
            : `/job/${encodeURIComponent(pRow.identifier)}`;
        const resp = await fetch(
          `${jCfg.url}${jobSegment}/api/json?tree=builds[number,result,building,timestamp,duration,url,actions[causes[shortDescription,userName]]]`,
          { headers: { Authorization: `Basic ${auth}` } }
        );
        if (!resp.ok) {
          return res.json({ pipeline_id: pRow.id, branch, builds: [] });
        }
        const data = (await resp.json()) as { builds?: any[] };
        return res.json({ pipeline_id: pRow.id, branch, builds: Array.isArray(data?.builds) ? data.builds : [] });
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/pipelines/:pipelineId/builds/:buildNumber', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const pRow = db
          .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
          .get(req.params.pipelineId, req.activeSub!.id) as any;
        if (!pRow) throw new HttpError(404, 'Pipeline not found.');
        const branch = String(req.query.branch || 'main');
        const jCfg = resolveJenkinsConfig(req.activeSub!.id);
        if (!jCfg) {
          return res.json({ number: Number(req.params.buildNumber), building: false, result: null, wfapi_stages: [] });
        }
        const auth = Buffer.from(`${jCfg.user}:${jCfg.token}`).toString('base64');
        const jobSegment =
          pRow.pipeline_type === 'Multibranch'
            ? `/job/${encodeURIComponent(pRow.identifier)}/job/${encodeURIComponent(branch)}`
            : `/job/${encodeURIComponent(pRow.identifier)}`;
        const [bResp, wfResp] = await Promise.all([
          fetch(`${jCfg.url}${jobSegment}/${req.params.buildNumber}/api/json`, {
            headers: { Authorization: `Basic ${auth}` },
          }),
          fetch(`${jCfg.url}${jobSegment}/${req.params.buildNumber}/wfapi/describe`, {
            headers: { Authorization: `Basic ${auth}` },
          }).catch(() => null),
        ]);
        const bJson = bResp.ok ? ((await bResp.json()) as any) : {};
        const wfJson = wfResp && wfResp.ok ? ((await wfResp.json()) as any) : {};
        return res.json({
          ...bJson,
          number: bJson?.number ?? Number(req.params.buildNumber),
          wfapi_stages: Array.isArray(wfJson?.stages) ? wfJson.stages : [],
        });
      } catch (err) {
        next(err);
      }
    });

    app.post('/api/pipelines/:pipelineId/builds/:buildNumber/abort', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      const jCfg = resolveJenkinsConfig(req.activeSub!.id);
      if (!jCfg) {
        return next(new HttpError(400, 'No live Jenkins controller is configured.'));
      }
      res.json({ status: 'aborted', build_number: Number(req.params.buildNumber) });
    });

    app.get('/api/pipelines/:pipelineId/builds/:buildNumber/sonarqube', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const pRow = db
          .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
          .get(req.params.pipelineId, req.activeSub!.id) as any;
        if (!pRow) throw new HttpError(404, 'Pipeline not found.');
        const branch = String(req.query.branch || 'main');
        const buildNum = Number(req.params.buildNumber);
        const stepKeyFilter = req.query.step_key ? String(req.query.step_key) : null;
        const sonarCfg = resolveSonarQubeConfig(req.activeSub!.id);
        const configuredSteps = extractConfiguredSonarSteps(pRow, branch);

        let reportRows = db
          .prepare(
            'SELECT * FROM build_sonarqube_reports WHERE subscription_id = ? AND pipeline_id = ? AND branch = ? AND build_number = ? ORDER BY step_index ASC'
          )
          .all(req.activeSub!.id, pRow.id, branch, buildNum) as any[];

        if (reportRows.length === 0 && sonarCfg && configuredSteps.length > 0) {
          await collectLiveSonarForBuild(req.activeSub!.id, pRow, branch, buildNum, sonarCfg).catch(() => {});
          reportRows = db
            .prepare(
              'SELECT * FROM build_sonarqube_reports WHERE subscription_id = ? AND pipeline_id = ? AND branch = ? AND build_number = ? ORDER BY step_index ASC'
            )
            .all(req.activeSub!.id, pRow.id, branch, buildNum) as any[];
        }

        const formattedSteps = reportRows.map((r) => formatSonarReportRow(r, pRow));
        const selectedReport =
          (stepKeyFilter ? formattedSteps.find((s) => s.step_key === stepKeyFilter) : null) ||
          formattedSteps[0] ||
          null;

        const uiState =
          configuredSteps.length === 0
            ? 'NO_STEP_CONFIGURED'
            : selectedReport
            ? 'READY'
            : 'NOT_EXECUTED';

        res.json({
          pipeline_id: pRow.id,
          pipeline_name: pRow.pipeline_name,
          pipeline_type: pRow.pipeline_type,
          branch,
          build_number: buildNum,
          ui_state: uiState,
          has_sonarqube: configuredSteps.length > 0,
          configured_scan_steps: configuredSteps,
          jenkins_build: { number: buildNum, status: 'Unknown', duration_ms: 0 },
          sonarqube_instance: {
            configured: Boolean(sonarCfg),
            service_url: sonarCfg?.url || '',
            version: selectedReport?.sonarqube_version || null,
            edition: selectedReport?.sonarqube_edition || 'community',
            supports_branches: Boolean(selectedReport?.supports_branches),
            reachable: Boolean(sonarCfg),
          },
          steps: formattedSteps,
          selected_report: selectedReport,
        });
      } catch (err) {
        next(err);
      }
    });

    app.post('/api/pipelines/:pipelineId/builds/:buildNumber/sonarqube/refresh', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const pRow = db
          .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
          .get(req.params.pipelineId, req.activeSub!.id) as any;
        if (!pRow) throw new HttpError(404, 'Pipeline not found.');
        const branch = String(req.query.branch || 'main');
        const buildNum = Number(req.params.buildNumber);
        const sonarCfg = resolveSonarQubeConfig(req.activeSub!.id);
        if (sonarCfg) {
          await collectLiveSonarForBuild(req.activeSub!.id, pRow, branch, buildNum, sonarCfg).catch(() => {});
        }
        const reportRows = db
          .prepare(
            'SELECT * FROM build_sonarqube_reports WHERE subscription_id = ? AND pipeline_id = ? AND branch = ? AND build_number = ? ORDER BY step_index ASC'
          )
          .all(req.activeSub!.id, pRow.id, branch, buildNum) as any[];
        const formattedSteps = reportRows.map((r) => formatSonarReportRow(r, pRow));
        res.json({
          pipeline_id: pRow.id,
          branch,
          build_number: buildNum,
          task_id: null,
          steps: formattedSteps,
          selected_report: formattedSteps[0] || null,
        });
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/pipelines/:pipelineId/builds/:buildNumber/sonarqube/issues', requireActiveSubscription, (req: AuthedRequest, res) => {
      const branch = String(req.query.branch || 'main');
      const buildNum = Number(req.params.buildNumber);
      const page = Math.max(1, Number(req.query.page || 1));
      const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size || 25)));
      const report = db
        .prepare(
          'SELECT id FROM build_sonarqube_reports WHERE subscription_id = ? AND pipeline_id = ? AND branch = ? AND build_number = ? ORDER BY step_index ASC LIMIT 1'
        )
        .get(req.activeSub!.id, req.params.pipelineId, branch, buildNum) as any;
      if (!report) {
        return res.json({
          available: false,
          unavailable_reason: 'Connect a live SonarQube server (or FastAPI backend) and run a build to inspect archived issues.',
          total: 0,
          page,
          page_size: pageSize,
          items: [],
          facets: { severities: [], types: [], software_qualities: [], statuses: [], rules: [] },
          rules_cache: {},
        });
      }
      const rows = db
        .prepare('SELECT * FROM build_sonarqube_issues WHERE report_id = ? ORDER BY created_at DESC')
        .all(report.id) as any[];
      const sevFilter = req.query.severity ? String(req.query.severity) : '';
      const typeFilter = req.query.issue_type ? String(req.query.issue_type) : '';
      const statusFilter = req.query.status ? String(req.query.status) : '';
      const filtered = rows.filter((r) => {
        if (sevFilter && r.severity !== sevFilter) return false;
        if (typeFilter && r.issue_type !== typeFilter) return false;
        if (statusFilter && r.status !== statusFilter) return false;
        return true;
      });
      const start = (page - 1) * pageSize;
      const sliced = filtered.slice(start, start + pageSize);
      res.json({
        available: true,
        total: filtered.length,
        page,
        page_size: pageSize,
        items: sliced.map((r) => ({
          issue_key: r.issue_key,
          rule: r.rule,
          severity: r.severity,
          issue_type: r.issue_type,
          software_quality: r.software_quality,
          impact_severity: r.impact_severity,
          status: r.status,
          resolution: r.resolution,
          component: r.component,
          file_path: r.file_path,
          line: r.line,
          message: r.message,
          effort: r.effort,
          debt: r.debt,
          author: r.author,
          creation_date: r.creation_date,
          tags: JSON.parse(r.tags_json || '[]'),
        })),
        facets: {
          severities: Array.from(new Set(rows.map((r) => r.severity).filter(Boolean))),
          types: Array.from(new Set(rows.map((r) => r.issue_type).filter(Boolean))),
          software_qualities: Array.from(new Set(rows.map((r) => r.software_quality).filter(Boolean))),
          statuses: Array.from(new Set(rows.map((r) => r.status).filter(Boolean))),
          rules: Array.from(new Set(rows.map((r) => r.rule).filter(Boolean))),
        },
        rules_cache: {},
      });
    });

    app.get('/api/pipelines/:pipelineId/builds/:buildNumber/sonarqube/hotspots', requireActiveSubscription, (req: AuthedRequest, res) => {
      const branch = String(req.query.branch || 'main');
      const buildNum = Number(req.params.buildNumber);
      const report = db
        .prepare(
          'SELECT hotspots_json FROM build_sonarqube_reports WHERE subscription_id = ? AND pipeline_id = ? AND branch = ? AND build_number = ? ORDER BY step_index ASC LIMIT 1'
        )
        .get(req.activeSub!.id, req.params.pipelineId, branch, buildNum) as any;
      if (!report) {
        return res.json({ available: false, total: 0, reviewed: 0, to_review: 0, items: [], categories: [] });
      }
      const hot = JSON.parse(report.hotspots_json || '{}');
      res.json({
        available: Boolean(hot.available),
        total: hot.total ?? 0,
        reviewed: hot.reviewed ?? 0,
        to_review: hot.to_review ?? 0,
        security_review_rating: hot.security_review_rating ?? null,
        items: hot.items || [],
        categories: Array.from(new Set((hot.items || []).map((i: any) => i.security_category).filter(Boolean))),
      });
    });

    app.get('/api/pipelines/:pipelineId/builds/:buildNumber/sonarqube/source', requireActiveSubscription, async (req: AuthedRequest, res) => {
      const component = String(req.query.component || '');
      const sonarCfg = resolveSonarQubeConfig(req.activeSub!.id);
      if (!sonarCfg || !component) {
        return res.json({ available: false, sources: [] });
      }
      try {
        const from = Number(req.query.from_line || 1);
        const to = Number(req.query.to_line || from + 40);
        const data = await sonarFetchJson(
          sonarCfg,
          `/api/sources/lines?key=${encodeURIComponent(component)}&from=${from}&to=${to}`
        );
        res.json({ available: true, component, sources: data?.sources || [] });
      } catch (err: any) {
        res.json({ available: false, component, sources: [], error: err?.message });
      }
    });

    app.get('/api/pipelines/:pipelineId/sonarqube/history', requireActiveSubscription, (req: AuthedRequest, res) => {
      const branch = String(req.query.branch || 'main');
      const rows = db
        .prepare(
          'SELECT * FROM build_sonarqube_reports WHERE subscription_id = ? AND pipeline_id = ? AND branch = ? ORDER BY build_number ASC'
        )
        .all(req.activeSub!.id, req.params.pipelineId, branch) as any[];
      const series = rows.map((r) => {
        const ov = JSON.parse(r.overall_metrics_json || '{}');
        return {
          build_number: r.build_number,
          branch: r.branch,
          step_key: r.step_key,
          analysis_id: r.analysis_id,
          analyzed_at: r.analyzed_at,
          qg_status: r.qg_status,
          collection_status: r.collection_status,
          bugs: ov.bugs ?? null,
          vulnerabilities: ov.vulnerabilities ?? null,
          code_smells: ov.code_smells ?? null,
          security_hotspots: ov.security_hotspots ?? null,
          coverage: ov.coverage ?? null,
          duplicated_lines_density: ov.duplicated_lines_density ?? null,
          technical_debt_minutes: ov.technical_debt_minutes ?? null,
          lines_of_code: ov.ncloc ?? null,
          reliability_rating: ov.reliability_rating ?? null,
          security_rating: ov.security_rating ?? null,
          maintainability_rating: ov.maintainability_rating ?? null,
        };
      });
      res.json({
        pipeline_id: req.params.pipelineId,
        branch,
        step_key: null,
        series,
        comparison: null,
      });
    });

    // ---------------- Nexus & Artifacts Endpoints ----------------
    app.get('/api/artifacts', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        const nexusCfg = resolveNexusConfig(subId);
        const nexusUrl = nexusCfg?.url || '';

        const pipeRows = db.prepare('SELECT id, pipeline_name FROM pipelines WHERE subscription_id = ?').all(subId) as any[];
        const pipeNameMap = new Map(pipeRows.map((p) => [p.id, p.pipeline_name]));

        const dbRows = db
          .prepare('SELECT * FROM published_artifacts WHERE subscription_id = ? ORDER BY published_at DESC LIMIT 200')
          .all(subId) as any[];

        const items = dbRows.map((r) =>
          formatStoredArtifact(r, nexusUrl, pipeNameMap.get(r.pipeline_id) || r.pipeline_id || 'Pipeline', Boolean(nexusCfg))
        );
        const seenKeys = new Set(
          items.map((i) => `${i.repository}:${i.group_id}:${i.artifact_id}:${i.resolved_version || i.version}:${i.artifact_name}`)
        );

        let nexusAvailable = false;
        let nexusError: string | null = null;
        let nexusRepos: any[] = [];
        if (nexusCfg) {
          try {
            const [repoResp, assetResp] = await Promise.all([
              nexusFetch(nexusCfg, '/service/rest/v1/repositories'),
              nexusFetch(nexusCfg, '/service/rest/v1/search/assets'),
            ]);
            if (repoResp.ok) {
              nexusAvailable = true;
              const repoList = await repoResp.json();
              if (Array.isArray(repoList)) nexusRepos = repoList;
            }
            if (assetResp.ok) {
              nexusAvailable = true;
              const assetData = (await assetResp.json()) as { items?: any[] };
              const liveGrouped = groupLiveNexusAssets(assetData.items || [], nexusUrl);
              for (const live of liveGrouped) {
                const key = `${live.repository}:${live.group_id}:${live.artifact_id}:${live.resolved_version || live.version}:${live.artifact_name}`;
                if (!seenKeys.has(key)) {
                  seenKeys.add(key);
                  items.push(live);
                }
              }
            } else if (!repoResp.ok) {
              nexusError = `Nexus returned HTTP ${assetResp.status}`;
            }
          } catch (err: any) {
            nexusError = err?.message || 'Unable to reach configured Nexus server.';
          }
        }

        // Also fold in any workspace artifacts saved on executions
        const execRows = db
          .prepare('SELECT id, pipeline_id, branch, build_number, started_at FROM pipeline_executions WHERE subscription_id = ? ORDER BY started_at DESC LIMIT 50')
          .all(subId) as any[];
        const ws = db.prepare('SELECT state_json FROM workspace_states WHERE subscription_id = ?').get(subId) as any;
        if (ws?.state_json) {
          try {
            const parsed = JSON.parse(ws.state_json);
            for (const wa of parsed.artifacts || []) {
              const name = String(wa.name || wa.artifact_name || '');
              if (!name) continue;
              const repo = String(wa.repository || wa.registryType || 'maven-releases');
              const ver = String(wa.version || '1.0.0');
              const key = `${repo}::${name}:${ver}:${name}`;
              if (!seenKeys.has(key)) {
                seenKeys.add(key);
                items.push({
                  id: wa.id || makeId('art'),
                  subscription_id: subId,
                  pipeline_id: wa.pipelineId || '',
                  pipeline_name: pipeNameMap.get(wa.pipelineId) || wa.pipelineId || 'Workspace',
                  branch: wa.branch || 'main',
                  build_number: wa.buildNumber || execRows[0]?.build_number || 0,
                  commit_sha: null,
                  repository: repo,
                  format: /docker|harbor/i.test(String(wa.registryType || '')) ? 'docker' : 'maven2',
                  group_id: '',
                  artifact_id: name,
                  version: ver,
                  resolved_version: ver,
                  is_snapshot: ver.includes('SNAPSHOT'),
                  component_id: null,
                  primary_asset_id: '',
                  artifact_name: name,
                  packaging: String(wa.artifactType || 'FILE').toUpperCase(),
                  file_size_bytes: 0,
                  download_url: nexusUrl ? `${nexusUrl}/repository/${repo}/${name}` : '',
                  checksums: { sha256: wa.digest || '' },
                  related_files: [],
                  published_at: wa.createdAt || nowIso(),
                  in_nexus: false,
                  nexus_ui_url: nexusUrl ? buildNexusUiUrl(nexusUrl, repo) : '',
                });
              }
            }
          } catch {
            // ignore
          }
        }

        res.json({
          nexus: {
            provisioned: Boolean(nexusCfg),
            available: nexusAvailable,
            service_url: nexusUrl,
            ui_url: nexusUrl ? buildNexusUiUrl(nexusUrl) : '',
            repositories: nexusRepos.map((r: any) => ({ name: r.name, format: r.format, type: r.type })),
            error: nexusError,
          },
          artifacts: items,
        });
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/pipelines/:pipelineId/artifacts', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        const pRow = db
          .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
          .get(req.params.pipelineId, subId) as any;
        if (!pRow) throw new HttpError(404, 'Pipeline not found.');

        const bCfg = JSON.parse(pRow.branch_configuration || '{}');
        const pCfg = JSON.parse(pRow.pipeline_configuration || '{}');
        const branch = String(
          req.query.branch ||
            (Array.isArray(bCfg.selectedBranches) && bCfg.selectedBranches[0]) ||
            bCfg.branch ||
            'main'
        );
        const requestedBuildNum = req.query.build_number ? Number(req.query.build_number) : null;

        const stages: any[] =
          bCfg?.branchConfigs?.[branch]?.stages ||
          pCfg?.multibranchConfig?.branchConfigs?.[branch]?.stages ||
          pCfg?.stages ||
          [];
        const configuredRepos: string[] = [];
        let hasPublishingStage = false;
        const artifactStepTypes = new Set(['MavenDeployNexus', 'GradlePublishNexus', 'UploadGenericArtifact', 'NodePublish', 'PythonPackageCreation']);
        for (const st of stages) {
          if (st?.type === 'ArtifactManagement') hasPublishingStage = true;
          for (const step of st?.steps || []) {
            if (step?.enabled === false) continue;
            if (artifactStepTypes.has(step?.type)) hasPublishingStage = true;
            const c = step?.config || {};
            for (const k of ['nexusRepo', 'repository', 'releaseRepo', 'snapshotRepo']) {
              const v = String(c[k] || '').trim();
              if (v && !configuredRepos.includes(v)) configuredRepos.push(v);
            }
          }
        }
        if (configuredRepos.length === 0) configuredRepos.push('maven-releases', 'maven-snapshots');

        const nexusCfg = resolveNexusConfig(subId);
        const nexusUrl = nexusCfg?.url || '';
        const jCfg = resolveJenkinsConfig(subId);

        let builds: any[] = [];
        if (jCfg) {
          try {
            const auth = Buffer.from(`${jCfg.user}:${jCfg.token}`).toString('base64');
            const jobSegment =
              pRow.pipeline_type === 'Multibranch'
                ? `/job/${encodeURIComponent(pRow.identifier)}/job/${encodeURIComponent(branch)}`
                : `/job/${encodeURIComponent(pRow.identifier)}`;
            const bResp = await fetch(
              `${jCfg.url}${jobSegment}/api/json?tree=builds[number,result,building,timestamp,duration]`,
              { headers: { Authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(8000) }
            );
            if (bResp.ok) {
              const bData = (await bResp.json()) as { builds?: any[] };
              if (Array.isArray(bData.builds)) builds = bData.builds;
            }
          } catch {
            // fallback to local executions
          }
        }
        if (builds.length === 0) {
          const localExecs = db
            .prepare(
              'SELECT * FROM pipeline_executions WHERE subscription_id = ? AND pipeline_id = ? AND branch = ? AND build_number IS NOT NULL ORDER BY build_number DESC LIMIT 25'
            )
            .all(subId, pRow.id, branch) as any[];
          builds = localExecs.map((e) => ({
            number: e.build_number,
            result: e.status === 'Success' ? 'SUCCESS' : e.status === 'Failed' ? 'FAILURE' : e.status === 'Aborted' ? 'ABORTED' : null,
            building: e.status === 'Running',
            timestamp: new Date(e.started_at).getTime(),
            duration: e.duration_ms || 0,
          }));
        }

        const targetBuildNum = requestedBuildNum ?? (builds[0]?.number ? Number(builds[0].number) : 0);
        const selectedBuild = builds.find((b) => Number(b.number) === targetBuildNum) || null;

        let dbRows = (
          targetBuildNum
            ? db
                .prepare(
                  'SELECT * FROM published_artifacts WHERE subscription_id = ? AND pipeline_id = ? AND branch = ? AND build_number = ? ORDER BY published_at DESC'
                )
                .all(subId, pRow.id, branch, targetBuildNum)
            : db
                .prepare(
                  'SELECT * FROM published_artifacts WHERE subscription_id = ? AND pipeline_id = ? AND branch = ? ORDER BY published_at DESC'
                )
                .all(subId, pRow.id, branch)
        ) as any[];

        let nexusAvailable = false;
        let nexusError: string | null = null;
        let nexusRepos: any[] = [];
        let serializedItems = dbRows.map((r) => formatStoredArtifact(r, nexusUrl, pRow.pipeline_name, Boolean(nexusCfg)));

        if (nexusCfg) {
          try {
            const repoResp = await nexusFetch(nexusCfg, '/service/rest/v1/repositories');
            if (repoResp.ok) {
              nexusAvailable = true;
              const rList = await repoResp.json();
              if (Array.isArray(rList)) nexusRepos = rList;
            } else {
              nexusError = `Nexus returned HTTP ${repoResp.status}`;
            }

            // If DB has no captured artifacts yet, query live Nexus assets matching pipeline repos / identifier
            if (serializedItems.length === 0) {
              const allAssets: any[] = [];
              const reposToQuery = nexusRepos
                .map((r: any) => r.name)
                .filter((n: string) => configuredRepos.includes(n) || ['maven-releases', 'maven-snapshots', 'npm-internal', 'raw-releases'].includes(n));
              for (const repoName of reposToQuery.slice(0, 6)) {
                const aResp = await nexusFetch(nexusCfg, `/service/rest/v1/search/assets?repository=${encodeURIComponent(repoName)}`);
                if (aResp.ok) {
                  nexusAvailable = true;
                  const aJson = (await aResp.json()) as { items?: any[] };
                  for (const item of aJson.items || []) allAssets.push(item);
                }
              }
              if (allAssets.length === 0) {
                const fallbackResp = await nexusFetch(nexusCfg, `/service/rest/v1/search/assets`);
                if (fallbackResp.ok) {
                  nexusAvailable = true;
                  const aJson = (await fallbackResp.json()) as { items?: any[] };
                  for (const item of aJson.items || []) allAssets.push(item);
                }
              }
              const grouped = groupLiveNexusAssets(allAssets, nexusUrl, pRow.id, pRow.pipeline_name, branch, targetBuildNum);
              const identLower = String(pRow.identifier || '').toLowerCase();
              const nameLower = String(pRow.pipeline_name || '').toLowerCase();
              const matched = grouped.filter((g) => {
                const hay = `${g.artifact_id} ${g.artifact_name} ${g.group_id}`.toLowerCase();
                return hay.includes(identLower) || hay.includes(nameLower);
              });
              serializedItems = matched.length > 0 ? matched : grouped;
            }
          } catch (err: any) {
            nexusError = err?.message || 'Unable to connect to Nexus.';
          }
        }

        const totalSize = serializedItems.reduce((acc, i) => acc + Number(i.file_size_bytes || 0), 0);
        const snapshots = serializedItems.filter((i) => i.is_snapshot).length;
        const pubState = !nexusCfg
          ? 'not_provisioned'
          : !nexusAvailable && serializedItems.length === 0
            ? 'nexus_unavailable'
            : serializedItems.length > 0
              ? 'ready'
              : !hasPublishingStage
                ? 'not_configured'
                : selectedBuild?.building
                  ? 'in_progress'
                  : 'no_artifacts';

        res.json({
          pipeline_id: pRow.id,
          pipeline_name: pRow.pipeline_name,
          pipeline_type: pRow.pipeline_type,
          branch,
          publishing_state: pubState,
          has_publishing_stage: hasPublishingStage,
          nexus: {
            provisioned: Boolean(nexusCfg),
            available: nexusAvailable,
            status: nexusAvailable ? 'ACTIVE' : nexusCfg ? 'UNAVAILABLE' : 'NOT_PROVISIONED',
            service_url: nexusUrl,
            ui_url: nexusUrl ? buildNexusUiUrl(nexusUrl, serializedItems[0]?.repository || configuredRepos[0]) : '',
            error: nexusError,
            repositories: nexusRepos.map((r: any) => ({ name: r.name, format: r.format, type: r.type })),
          },
          builds,
          selected_build: selectedBuild ? { number: Number(selectedBuild.number), result: selectedBuild.result, building: Boolean(selectedBuild.building) } : null,
          summary: {
            total_artifacts: serializedItems.length,
            release_artifacts: serializedItems.length - snapshots,
            snapshot_artifacts: snapshots,
            total_size_bytes: totalSize,
            latest_version: serializedItems[0]?.resolved_version || serializedItems[0]?.version || null,
          },
          artifacts: serializedItems,
        });
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/artifacts/nexus/browse', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        const requestedRepo = String(req.query.repository || '').trim();
        const requestedPath = String(req.query.path || '').replace(/^\/+|\/+$/g, '');
        const nexusCfg = resolveNexusConfig(subId);
        const nexusUrl = nexusCfg?.url || '';

        let connected = false;
        let source: 'nexus_live_html' | 'nexus_rest_api' | 'workspace_snapshot' = 'workspace_snapshot';
        let errorMsg: string | null = null;
        let repositories: Array<{ name: string; format: string; type: string }> = [];
        let entries: NexusBrowseEntry[] = [];
        let rawHtmlExcerpt: string | null = null;

        if (nexusCfg) {
          try {
            const rResp = await nexusFetch(nexusCfg, '/service/rest/v1/repositories');
            if (rResp.ok) {
              connected = true;
              const rList = await rResp.json();
              if (Array.isArray(rList)) {
                repositories = rList
                  .filter((r: any) => r.name)
                  .map((r: any) => ({ name: String(r.name), format: String(r.format || 'raw'), type: String(r.type || 'hosted') }));
              }
            }
          } catch (err: any) {
            errorMsg = err?.message || 'Unable to reach configured Nexus server.';
          }
        }

        if (!requestedRepo) {
          // Root directory of repositories
          if (connected && repositories.length > 0) {
            source = 'nexus_rest_api';
            entries = repositories.map((r) => ({
              name: r.name,
              path: '',
              is_dir: true,
              last_modified: null,
              size_bytes: null,
              size_label: '—',
              description: `${r.format} (${r.type})`,
              download_url: `${nexusUrl}/service/rest/repository/browse/${encodeURIComponent(r.name)}/`,
            }));
          } else {
            const dbRows = db.prepare('SELECT DISTINCT repository, format FROM published_artifacts WHERE subscription_id = ?').all(subId) as any[];
            const repoNames = new Set<string>(dbRows.map((r) => String(r.repository)));
            if (repoNames.size === 0) {
              const ws = db.prepare('SELECT state_json FROM workspace_states WHERE subscription_id = ?').get(subId) as any;
              if (ws?.state_json) {
                try {
                  const parsed = JSON.parse(ws.state_json);
                  for (const a of parsed.artifacts || []) {
                    if (a.repository) repoNames.add(String(a.repository));
                  }
                } catch {
                  // ignore
                }
              }
            }
            repositories = Array.from(repoNames).map((name) => ({ name, format: 'maven2', type: 'hosted' }));
            entries = repositories.map((r) => ({
              name: r.name,
              path: '',
              is_dir: true,
              last_modified: null,
              size_bytes: null,
              size_label: '—',
              description: `${r.format} (${r.type})`,
              download_url: '',
            }));
          }

          const htmlDocument = buildSanitizedNexusHtmlDocument({
            repository: '',
            currentPath: '',
            entries,
            sourceLabel: connected ? 'Live Nexus Repositories' : 'Workspace Artifact Repositories',
          });

          return res.json({
            connected,
            source,
            nexus_url: nexusUrl,
            ui_url: nexusUrl ? buildNexusUiUrl(nexusUrl) : '',
            repository: '',
            path: '',
            parent_path: null,
            repositories,
            entries,
            html_document: htmlDocument,
            raw_html_available: false,
            raw_html_snippet: null,
            error: errorMsg,
          });
        }

        // Browsing a specific repository & optional path
        if (nexusCfg && connected) {
          try {
            const encodedPathSegments = requestedPath
              ? requestedPath.split('/').filter(Boolean).map((s) => encodeURIComponent(s)).join('/') + '/'
              : '';
            const browseEndpoint = `/service/rest/repository/browse/${encodeURIComponent(requestedRepo)}/${encodedPathSegments}`;
            const htmlResp = await nexusFetch(nexusCfg, browseEndpoint, 'text/html,application/xhtml+xml');
            if (htmlResp.ok) {
              const htmlText = await htmlResp.text();
              const parsedEntries = parseNexusBrowseHtml(htmlText, requestedRepo, requestedPath, nexusUrl);
              if (parsedEntries.length > 0 || htmlText.includes('<table')) {
                source = 'nexus_live_html';
                entries = parsedEntries;
                rawHtmlExcerpt = htmlText.slice(0, 16000);
              }
            }

            // Enrich or synthesize from REST search/assets
            const assetsResp = await nexusFetch(
              nexusCfg,
              `/service/rest/v1/search/assets?repository=${encodeURIComponent(requestedRepo)}`
            );
            if (assetsResp.ok) {
              const aJson = (await assetsResp.json()) as { items?: any[] };
              const rawItems = Array.isArray(aJson.items) ? aJson.items : [];
              if (entries.length === 0 && rawItems.length > 0) {
                source = 'nexus_rest_api';
                entries = buildVirtualEntriesFromPaths(
                  rawItems.map((a) => ({
                    path: String(a.path || ''),
                    size_bytes: a.fileSize ?? null,
                    last_modified: a.lastModified || null,
                    download_url: String(a.downloadUrl || ''),
                    asset_id: String(a.id || ''),
                    sha1: a.checksum?.sha1 || '',
                    sha256: a.checksum?.sha256 || '',
                    content_type: a.contentType || '',
                  })),
                  requestedRepo,
                  requestedPath,
                  nexusUrl
                );
              } else if (entries.length > 0 && rawItems.length > 0) {
                const byPath = new Map(rawItems.map((a) => [String(a.path || '').replace(/^\/+/, ''), a]));
                entries = entries.map((e) => {
                  const match = byPath.get(e.path.replace(/^\/+|\/+$/g, ''));
                  if (!match) return e;
                  return {
                    ...e,
                    asset_id: String(match.id || ''),
                    size_bytes: e.size_bytes ?? match.fileSize ?? null,
                    sha1: match.checksum?.sha1 || undefined,
                    sha256: match.checksum?.sha256 || undefined,
                    download_url: String(match.downloadUrl || e.download_url),
                    content_type: match.contentType || undefined,
                  };
                });
              }
            }
          } catch (err: any) {
            errorMsg = err?.message || 'Failed querying Nexus repository browse endpoint.';
          }
        }

        // Fallback to published_artifacts & workspace snapshot if Nexus isn't live or has no entries
        if (entries.length === 0) {
          const dbRows = db
            .prepare('SELECT * FROM published_artifacts WHERE subscription_id = ? AND repository = ?')
            .all(subId, requestedRepo) as any[];
          const pathItems: Array<{
            path: string;
            size_bytes?: number | null;
            last_modified?: string | null;
            download_url?: string;
            asset_id?: string;
            sha1?: string;
            sha256?: string;
            content_type?: string;
            description?: string;
          }> = [];
          for (const r of dbRows) {
            const assets = JSON.parse(r.assets_json || '[]');
            if (Array.isArray(assets) && assets.length > 0) {
              for (const a of assets) {
                const p = String(a.path || '').replace(/^\/+/, '');
                if (p) {
                  pathItems.push({
                    path: p,
                    size_bytes: a.file_size_bytes ?? null,
                    last_modified: a.last_modified || r.published_at,
                    download_url: a.download_url || '',
                    asset_id: a.id || '',
                    sha1: a.checksum?.sha1,
                    sha256: a.checksum?.sha256,
                    content_type: a.content_type,
                  });
                }
              }
            } else if (r.primary_artifact_name) {
              const gPath = r.group_id ? `${r.group_id.replace(/\./g, '/')}/` : '';
              const aPath = r.artifact_id ? `${r.artifact_id}/` : '';
              const vPath = r.version ? `${r.version}/` : '';
              pathItems.push({
                path: `${gPath}${aPath}${vPath}${r.primary_artifact_name}`,
                size_bytes: r.file_size_bytes ?? null,
                last_modified: r.published_at,
                download_url: r.primary_download_url || '',
                asset_id: r.primary_asset_id || '',
              });
            }
          }
          if (pathItems.length > 0) {
            entries = buildVirtualEntriesFromPaths(pathItems, requestedRepo, requestedPath, nexusUrl);
          }
        }

        const pathParts = requestedPath ? requestedPath.split('/').filter(Boolean) : [];
        const parentPath = pathParts.length > 0 ? pathParts.slice(0, -1).join('/') : null;
        const htmlDocument = buildSanitizedNexusHtmlDocument({
          repository: requestedRepo,
          currentPath: requestedPath,
          entries,
          sourceLabel:
            source === 'nexus_live_html'
              ? 'Live Nexus HTML Index'
              : source === 'nexus_rest_api'
                ? 'Live Nexus REST Assets'
                : 'Workspace Artifact Snapshot',
        });

        res.json({
          connected,
          source,
          nexus_url: nexusUrl,
          ui_url: nexusUrl ? buildNexusUiUrl(nexusUrl, requestedRepo) : '',
          repository: requestedRepo,
          path: requestedPath,
          parent_path: parentPath,
          repositories,
          entries,
          html_document: htmlDocument,
          raw_html_available: Boolean(rawHtmlExcerpt),
          raw_html_snippet: rawHtmlExcerpt,
          error: errorMsg,
        });
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/artifacts/nexus/file-preview', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        const nexusCfg = resolveNexusConfig(subId);
        if (!nexusCfg) throw new HttpError(404, 'Nexus is not configured for this workspace.');
        const repo = String(req.query.repository || '').trim();
        const filePath = String(req.query.path || '').replace(/^\/+|\/+$/g, '');
        const rawDownloadUrl = String(req.query.download_url || '').trim();

        let targetUrl = '';
        if (rawDownloadUrl) {
          const parsedTarget = new URL(rawDownloadUrl);
          const parsedBase = new URL(nexusCfg.url);
          if (parsedTarget.host !== parsedBase.host || (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:')) {
            throw new HttpError(400, 'Requested URL does not match configured Nexus host.');
          }
          targetUrl = rawDownloadUrl;
        } else if (repo && filePath) {
          targetUrl = `${nexusCfg.url}/repository/${encodeURIComponent(repo)}/${filePath}`;
        } else {
          throw new HttpError(400, 'Specify repository and path or download_url.');
        }

        const resp = await fetch(targetUrl, {
          headers: nexusAuthHeaders(nexusCfg),
          signal: AbortSignal.timeout(12000),
        });
        if (!resp.ok) throw new HttpError(resp.status === 404 ? 404 : 502, `Nexus returned HTTP ${resp.status}`);
        const contentType = resp.headers.get('content-type') || 'text/plain';
        const buf = Buffer.from(await resp.arrayBuffer());
        const sliced = buf.subarray(0, 262144);
        res.json({
          filename: filePath.split('/').pop() || 'artifact-preview',
          content_type: contentType,
          size_bytes: buf.length,
          truncated: buf.length > 262144,
          content: sliced.toString('utf8'),
        });
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/artifacts/nexus/download', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const subId = req.activeSub!.id;
        const nexusCfg = resolveNexusConfig(subId);
        if (!nexusCfg) throw new HttpError(409, 'Nexus is not configured for this workspace.');

        const assetId = String(req.query.asset_id || '').trim();
        const repo = String(req.query.repository || '').trim();
        const filePath = String(req.query.path || '').replace(/^\/+|\/+$/g, '');

        let downloadUrl = '';
        let filename = 'artifact.bin';
        if (assetId) {
          const assetResp = await nexusFetch(nexusCfg, `/service/rest/v1/assets/${encodeURIComponent(assetId)}`);
          if (!assetResp.ok) throw new HttpError(404, 'Artifact asset not found in Nexus.');
          const assetJson = (await assetResp.json()) as { downloadUrl?: string; path?: string };
          downloadUrl = String(assetJson.downloadUrl || '');
          filename = String(assetJson.path || downloadUrl).split('/').pop() || filename;
        } else if (repo && filePath) {
          downloadUrl = `${nexusCfg.url}/repository/${encodeURIComponent(repo)}/${filePath}`;
          filename = filePath.split('/').pop() || filename;
        } else {
          throw new HttpError(400, 'asset_id or repository + path is required.');
        }

        const parsedTarget = new URL(downloadUrl);
        const parsedBase = new URL(nexusCfg.url);
        if (parsedTarget.host !== parsedBase.host) {
          throw new HttpError(400, 'Download URL does not match configured Nexus server.');
        }

        const fileResp = await fetch(downloadUrl, {
          headers: nexusAuthHeaders(nexusCfg),
          signal: AbortSignal.timeout(60000),
        });
        if (!fileResp.ok) throw new HttpError(fileResp.status === 404 ? 404 : 502, `Nexus download failed (HTTP ${fileResp.status}).`);
        const contentType = fileResp.headers.get('content-type') || 'application/octet-stream';
        const arrayBuf = await fileResp.arrayBuffer();
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/["\r\n]/g, '')}"`);
        res.send(Buffer.from(arrayBuf));
      } catch (err) {
        next(err);
      }
    });

    app.get('/api/executions', requireActiveSubscription, (req: AuthedRequest, res) => {
      const rows = db
        .prepare(
          'SELECT * FROM pipeline_executions WHERE subscription_id = ? ORDER BY started_at DESC LIMIT 100'
        )
        .all(req.activeSub!.id);
      res.json(rows);
    });

    // ---------------- Stage Templates & Workspace State ----------------
    app.get('/api/stage-templates', requireActiveSubscription, (req: AuthedRequest, res) => {
      const rows = db
        .prepare('SELECT * FROM stage_templates WHERE subscription_id = ? ORDER BY created_at DESC')
        .all(req.activeSub!.id) as any[];
      res.json(
        rows.map((r) => ({
          id: r.id,
          name: r.name,
          identifier: r.identifier,
          description: r.description,
          applicationType: r.application_type,
          infraProvider: r.infra_provider,
          stages: JSON.parse(r.stages_json || '[]'),
          isBuiltIn: Boolean(r.is_built_in),
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        }))
      );
    });

    app.post('/api/stage-templates', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      try {
        const b = req.body || {};
        const appType = String(b.application_type || 'WebApplication');
        const infraProv = b.infra_provider || (appType === 'Infrastructure' ? 'Terraform' : null);
        if (appType === 'Infrastructure' && infraProv === 'Terraform' && Array.isArray(b.stages)) {
          validateAndSanitizeTerraformStages(b.stages);
        }
        const id = makeId('tpl');
        const ts = nowIso();
        const ident = String(b.identifier || slugify(b.name || 'template'));
        db.prepare(
          `INSERT INTO stage_templates (id, subscription_id, name, identifier, description, application_type, infra_provider, stages_json, is_built_in, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        ).run(
          id,
          req.activeSub!.id,
          String(b.name || 'Stage Template'),
          ident,
          String(b.description || ''),
          appType,
          b.infra_provider || null,
          JSON.stringify(b.stages || []),
          ts,
          ts
        );
        res.status(201).json({
          id,
          name: String(b.name || 'Stage Template'),
          identifier: ident,
          description: String(b.description || ''),
          applicationType: appType,
          infraProvider: b.infra_provider || null,
          stages: b.stages || [],
          isBuiltIn: false,
          createdAt: ts,
          updatedAt: ts,
        });
      } catch (err) {
        next(err);
      }
    });

    app.put('/api/stage-templates/:templateId', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      try {
        const b = req.body || {};
        const ts = nowIso();
        const existing = db
          .prepare('SELECT * FROM stage_templates WHERE id = ? AND subscription_id = ?')
          .get(req.params.templateId, req.activeSub!.id) as any;
        if (!existing) return next(new HttpError(404, 'Stage template not found.'));
        const appType = String(b.application_type || existing.application_type);
        const infraProv = b.infra_provider ?? existing.infra_provider ?? (appType === 'Infrastructure' ? 'Terraform' : null);
        if (appType === 'Infrastructure' && infraProv === 'Terraform' && Array.isArray(b.stages)) {
          validateAndSanitizeTerraformStages(b.stages);
        }
      db.prepare(
        `UPDATE stage_templates SET name = ?, identifier = ?, description = ?, application_type = ?, infra_provider = ?, stages_json = ?, updated_at = ?
         WHERE id = ? AND subscription_id = ?`
      ).run(
        String(b.name || existing.name),
        String(b.identifier || existing.identifier),
        String(b.description ?? existing.description),
        String(b.application_type || existing.application_type),
        b.infra_provider ?? existing.infra_provider,
        JSON.stringify(b.stages || []),
        ts,
        existing.id,
        req.activeSub!.id
      );
      res.json({
        id: existing.id,
        name: String(b.name || existing.name),
        identifier: String(b.identifier || existing.identifier),
        description: String(b.description ?? existing.description),
        applicationType: String(b.application_type || existing.application_type),
        infraProvider: b.infra_provider ?? existing.infra_provider,
        stages: b.stages || [],
        isBuiltIn: Boolean(existing.is_built_in),
        createdAt: existing.created_at,
        updatedAt: ts,
      });
      } catch (err) {
        next(err);
      }
    });

    app.delete('/api/stage-templates/:templateId', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      const info = db
        .prepare('DELETE FROM stage_templates WHERE id = ? AND subscription_id = ?')
        .run(req.params.templateId, req.activeSub!.id);
      if (info.changes === 0) return next(new HttpError(404, 'Stage template not found.'));
      res.json({ status: 'deleted', id: req.params.templateId });
    });

    app.get('/api/workspace/state', requireActiveSubscription, (req: AuthedRequest, res) => {
      const row = db
        .prepare('SELECT state_json FROM workspace_states WHERE subscription_id = ?')
        .get(req.activeSub!.id) as { state_json: string } | undefined;
      if (!row) {
        return res.json({
          projects: [],
          connectors: [],
          secrets: [],
          triggers: [],
          environments: [],
          infrastructures: [],
          activities: [],
          artifacts: [],
        });
      }
      const parsed = JSON.parse(row.state_json);
      res.json({ artifacts: [], ...parsed });
    });

    app.put('/api/workspace/state', requireActiveSubscription, (req: AuthedRequest, res) => {
      const b = req.body || {};
      const statePayload = {
        projects: b.projects || [],
        connectors: b.connectors || [],
        secrets: b.secrets || [],
        triggers: b.triggers || [],
        environments: b.environments || [],
        infrastructures: b.infrastructures || [],
        activities: b.activities || [],
        artifacts: b.artifacts || [],
      };
      db.prepare(
        `INSERT INTO workspace_states (subscription_id, state_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(subscription_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`
      ).run(req.activeSub!.id, JSON.stringify(statePayload), nowIso());
      res.json({ status: 'saved' });
    });

    // ---------------- GitOps / Argo CD Routes ----------------
    const listGitOps = (subId: string, entityType: string) =>
      (
        db
          .prepare(
            'SELECT payload_json FROM gitops_entities WHERE subscription_id = ? AND entity_type = ? ORDER BY created_at DESC'
          )
          .all(subId, entityType) as Array<{ payload_json: string }>
      ).map((r) => JSON.parse(r.payload_json));

    const upsertGitOps = (subId: string, entityType: string, id: string, payload: any) => {
      const ts = nowIso();
      const record = { ...payload, id, updatedAt: ts, createdAt: payload.createdAt || ts };
      db.prepare(
        `INSERT INTO gitops_entities (id, subscription_id, entity_type, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`
      ).run(id, subId, entityType, JSON.stringify(record), record.createdAt, ts);
      return record;
    };

    app.get('/api/gitops/repositories', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'repository'));
    });

    app.post('/api/gitops/repositories/test', requireActiveSubscription, async (req: AuthedRequest, res, next) => {
      try {
        const cleanUrl = validateExternalHttpUrl(String(req.body?.url || ''));
        if (/github\.com/i.test(cleanUrl) && req.body?.credentialInput) {
          const { owner, repo } = parseGitHubOwnerRepo(cleanUrl);
          const gh = await githubFetch(`/repos/${owner}/${repo}`, String(req.body.credentialInput));
          if (!gh.ok) {
            return res.json({
              ok: false,
              details: { message: gh.json?.message || `GitHub returned ${gh.status}` },
            });
          }
          return res.json({
            ok: true,
            details: { message: `Verified access to GitHub repository ${gh.json?.full_name}.` },
          });
        }
        const probe = await fetch(cleanUrl, { method: 'HEAD', redirect: 'manual' });
        if (probe.status >= 400 && probe.status !== 401 && probe.status !== 403) {
          return res.json({ ok: false, details: { message: `Repository URL returned HTTP ${probe.status}.` } });
        }
        res.json({
          ok: true,
          details: { message: `Endpoint ${cleanUrl} is reachable (HTTP ${probe.status}).` },
        });
      } catch (err) {
        next(err);
      }
    });

    app.post('/api/gitops/repositories', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      try {
        const b = req.body || {};
        const cleanUrl = validateExternalHttpUrl(String(b.url || ''));
        if (b.rawSecretInput) {
          storeSecret(
            req.activeSub!.id,
            'gitops_repo',
            { secret: b.rawSecretInput, username: b.username || '' },
            { url: cleanUrl }
          );
        }
        const id = b.id || makeId('grepo');
        const safePayload = { ...b, url: cleanUrl, rawSecretInput: undefined };
        const saved = upsertGitOps(req.activeSub!.id, 'repository', id, safePayload);
        res.status(201).json(saved);
      } catch (err) {
        next(err);
      }
    });

    app.delete('/api/gitops/repositories/:id', requireActiveSubscription, (req: AuthedRequest, res) => {
      db.prepare("DELETE FROM gitops_entities WHERE id = ? AND subscription_id = ? AND entity_type = 'repository'").run(
        req.params.id,
        req.activeSub!.id
      );
      res.json({ status: 'deleted' });
    });

    app.get('/api/gitops/clusters', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'cluster'));
    });

    app.post('/api/gitops/clusters', requireActiveSubscription, (req: AuthedRequest, res, next) => {
      try {
        const b = req.body || {};
        validateExternalHttpUrl(String(b.apiEndpoint || ''));
        if (b.bearerToken || b.kubeconfigYaml) {
          storeSecret(
            req.activeSub!.id,
            'gitops_cluster',
            { bearerToken: b.bearerToken || '', kubeconfigYaml: b.kubeconfigYaml || '' },
            { name: b.name }
          );
        }
        const id = b.id || makeId('gcl');
        const safe = {
          ...b,
          bearerToken: undefined,
          kubeconfigYaml: undefined,
          caCertificate: undefined,
        };
        res.status(201).json(upsertGitOps(req.activeSub!.id, 'cluster', id, safe));
      } catch (err) {
        next(err);
      }
    });

    app.delete('/api/gitops/clusters/:id', requireActiveSubscription, (req: AuthedRequest, res) => {
      db.prepare("DELETE FROM gitops_entities WHERE id = ? AND subscription_id = ? AND entity_type = 'cluster'").run(
        req.params.id,
        req.activeSub!.id
      );
      res.json({ status: 'deleted' });
    });

    app.get('/api/gitops/environments', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'environment'));
    });
    app.post('/api/gitops/environments', requireActiveSubscription, (req: AuthedRequest, res) => {
      const id = req.body?.id || makeId('genv');
      res.status(201).json(upsertGitOps(req.activeSub!.id, 'environment', id, req.body || {}));
    });

    app.get('/api/gitops/projects', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'project'));
    });
    app.post('/api/gitops/projects', requireActiveSubscription, (req: AuthedRequest, res) => {
      const id = req.body?.id || makeId('gproj');
      res.status(201).json(upsertGitOps(req.activeSub!.id, 'project', id, req.body || {}));
    });

    app.get('/api/gitops/applications', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'application'));
    });
    app.post('/api/gitops/applications', requireActiveSubscription, (req: AuthedRequest, res) => {
      const id = req.body?.id || makeId('gapp');
      res.status(201).json(upsertGitOps(req.activeSub!.id, 'application', id, req.body || {}));
    });
    app.delete('/api/gitops/applications/:id', requireActiveSubscription, (req: AuthedRequest, res) => {
      db.prepare("DELETE FROM gitops_entities WHERE id = ? AND subscription_id = ? AND entity_type = 'application'").run(
        req.params.id,
        req.activeSub!.id
      );
      res.json({ status: 'deleted' });
    });
    app.post('/api/gitops/applications/:id/sync', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json({ status: 'requested', application_id: req.params.id });
    });
    app.post('/api/gitops/applications/:id/refresh', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json({ status: 'refreshed', application_id: req.params.id });
    });
    app.post('/api/gitops/applications/:id/rollback', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json({ status: 'rolled_back', application_id: req.params.id });
    });

    app.get('/api/gitops/applicationsets', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'applicationset'));
    });
    app.post('/api/gitops/applicationsets', requireActiveSubscription, (req: AuthedRequest, res) => {
      const id = req.body?.id || makeId('gset');
      res.status(201).json(upsertGitOps(req.activeSub!.id, 'applicationset', id, req.body || {}));
    });

    app.get('/api/gitops/history', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'history'));
    });

    app.get('/api/gitops/ci-cd-links', requireActiveSubscription, (req: AuthedRequest, res) => {
      res.json(listGitOps(req.activeSub!.id, 'ci_cd_link'));
    });
    app.post('/api/gitops/ci-cd-links', requireActiveSubscription, (req: AuthedRequest, res) => {
      const id = req.body?.id || makeId('gcicd');
      res.status(201).json(upsertGitOps(req.activeSub!.id, 'ci_cd_link', id, req.body || {}));
    });

    app.get('/api/gitops/audit-logs', requireActiveSubscription, (req: AuthedRequest, res) => {
      const rows = db
        .prepare('SELECT * FROM audit_logs WHERE subscription_id = ? ORDER BY timestamp DESC LIMIT 200')
        .all(req.activeSub!.id);
      res.json(rows);
    });

    // ---------------- Platform Admin Routes ----------------
    app.get('/api/admin/subscriptions', requireAdmin, (_req, res) => {
      const subs = db.prepare('SELECT * FROM subscriptions ORDER BY created_at DESC').all() as unknown as SubRow[];
      res.json(
        subs.map((s) => {
          const owner = db.prepare('SELECT username, email, organization FROM users WHERE id = ?').get(s.user_id) as any;
          const task = db
            .prepare(
              'SELECT id, status, sanitized_error FROM provisioning_tasks WHERE subscription_id = ? ORDER BY created_at DESC LIMIT 1'
            )
            .get(s.id) as any;
          const tools = db.prepare('SELECT * FROM tool_instances WHERE subscription_id = ?').all(s.id) as any[];
          return {
            id: s.id,
            user_id: s.user_id,
            username: owner?.username || null,
            email: owner?.email || null,
            organization: owner?.organization || null,
            plan: s.plan,
            status: s.status,
            namespace: s.namespace,
            infrastructure_id: s.infrastructure_id,
            created_at: s.created_at,
            activated_at: s.activated_at,
            latest_task_id: task?.id || null,
            latest_task_status: task?.status || null,
            sanitized_error: task?.sanitized_error || null,
            tools,
          };
        })
      );
    });

    app.get('/api/admin/provisioning/:taskId/logs', requireAdmin, (req, res, next) => {
      const t = db.prepare('SELECT * FROM provisioning_tasks WHERE id = ?').get(req.params.taskId) as any;
      if (!t) return next(new HttpError(404, 'Provisioning task not found.'));
      res.json({
        task_id: t.id,
        subscription_id: t.subscription_id,
        status: t.status,
        current_step: t.current_step,
        steps: JSON.parse(t.steps_json || '[]'),
        sanitized_logs: t.sanitized_logs,
        sanitized_error: t.sanitized_error,
      });
    });

    app.post('/api/admin/provisioning/:taskId/retry', requireAdmin, (req, res) => {
      res.json({ status: 'ok', task_id: req.params.taskId });
    });

    app.get('/api/admin/tools/health', requireAdmin, (_req, res) => {
      const tools = db.prepare('SELECT * FROM tool_instances ORDER BY created_at DESC').all() as any[];
      res.json(
        tools.map((t) => ({
          id: t.id,
          subscription_id: t.subscription_id,
          tool_type: t.tool_type,
          instance_name: t.instance_name,
          namespace: t.namespace,
          status: t.status,
          reachable: t.status === 'ACTIVE',
          error: t.status === 'ACTIVE' ? null : 'External toolchain endpoint not configured.',
          version: t.version,
        }))
      );
    });

    app.get('/api/admin/pipeline-failures', requireAdmin, (_req, res) => {
      const rows = db
        .prepare(
          "SELECT pt.*, p.pipeline_name FROM pipeline_tasks pt LEFT JOIN pipelines p ON p.id = pt.pipeline_id WHERE pt.status IN ('FAILED', 'CONFLICT') ORDER BY pt.updated_at DESC LIMIT 100"
        )
        .all() as any[];
      res.json(
        rows.map((r) => ({
          task_id: r.id,
          subscription_id: r.subscription_id,
          pipeline_id: r.pipeline_id,
          pipeline_name: r.pipeline_name || null,
          status: r.status,
          current_step: r.current_step,
          error: r.error,
          updated_at: r.updated_at,
        }))
      );
    });

    app.get('/api/admin/audit-logs', requireAdmin, (_req, res) => {
      res.json(db.prepare('SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 250').all());
    });

    registerAiRoutes(app, {
      db,
      makeId,
      nowIso,
      authenticateRequest,
      requireActiveSubscription,
      requireAdmin,
      retrieveSecret,
      githubFetch,
      parseGitHubOwnerRepo,
      addAuditLog,
      HttpError,
    });

    registerApprovalAndConnectorRoutes(app, {
      db,
      makeId,
      nowIso,
      requireActiveSubscription,
      storeSecret,
      retrieveSecret,
      validateExternalHttpUrl,
      resolveJenkinsConfig,
      addAuditLog,
      HttpError,
    });

    // Catch unknown /api routes cleanly as JSON (never HTML)
    app.use('/api', (_req, res) => {
      res.status(404).json({ detail: 'API endpoint not found.' });
    });
  }

  // Error handler for API routes
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const statusCode = typeof err?.status === 'number' ? err.status : 500;
    const message = err?.message || 'Internal server error.';
    if (!res.headersSent) {
      res.status(statusCode).json({ detail: message });
    }
  });

  // Frontend middleware / static production serving
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const portArgIdx = process.argv.indexOf('--port');
  const cliPort =
    portArgIdx !== -1 && process.argv[portArgIdx + 1]
      ? Number(process.argv[portArgIdx + 1])
      : NaN;
  const envPort = Number(process.env.PORT || '');
  const nginxPort = Number(process.env.NGINX_PORT || '');
  const defaultPort = Number(process.env.DEFAULT_APP_PORT || 3000) || 3000;
  const port =
    Number.isFinite(cliPort) && cliPort > 0
      ? cliPort
      : Number.isFinite(envPort) && envPort > 0 && envPort !== nginxPort
      ? envPort
      : defaultPort;

  app.listen(port, '0.0.0.0', () => {
    console.log(`DevForge server running on http://0.0.0.0:${port}`);
  });
}

createApp().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

