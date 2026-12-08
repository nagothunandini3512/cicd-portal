import net from 'node:net';
import tls from 'node:tls';
import type { Express, NextFunction, RequestHandler, Response } from 'express';

export interface ApprovalRoutesDeps {
  db: any;
  makeId: (prefix: string) => string;
  nowIso: () => string;
  requireActiveSubscription: RequestHandler;
  storeSecret: (
    subscriptionId: string,
    secretType: string,
    payload: Record<string, unknown>,
    metadata?: Record<string, unknown>
  ) => string;
  retrieveSecret: (subscriptionId: string, secretId: string) => Record<string, any>;
  validateExternalHttpUrl: (rawUrl: string) => string;
  resolveJenkinsConfig: (subId: string) => { url: string; user: string; token: string } | null;
  addAuditLog: (entry: {
    subscriptionId: string | null;
    userId: string | null;
    actor: string;
    category: string;
    action: string;
    target: string;
    outcome?: string;
    details?: string;
  }) => void;
  HttpError: new (status: number, message: string) => Error & { status: number };
}

function slugify(value: string): string {
  return (
    String(value || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'connector'
  );
}

function resolveJenkinsUsername(raw: string, detailMap?: Map<string, any>): string {
  const token = String(raw || '').trim();
  if (detailMap && detailMap.has(token)) {
    const entry = detailMap.get(token);
    if (entry?.jenkinsUsername) return String(entry.jenkinsUsername);
  }
  if (detailMap && detailMap.has(token.toLowerCase())) {
    const entry = detailMap.get(token.toLowerCase());
    if (entry?.jenkinsUsername) return String(entry.jenkinsUsername);
  }
  return token.toLowerCase().replace(/[^a-z0-9._-]/g, '.').replace(/^\.+|\.+$/g, '') || 'approver';
}

function normalizeConnectorType(raw: string): 'email_smtp' | 'microsoft_teams' | null {
  const v = String(raw || '').trim();
  if (v === 'email_smtp' || v === 'EmailSMTP') return 'email_smtp';
  if (v === 'microsoft_teams' || v === 'MicrosoftTeams') return 'microsoft_teams';
  return null;
}

function extractWebhookHint(url: string): string {
  try {
    const u = new URL(url.trim());
    return `${u.protocol}//${u.hostname}/...`;
  } catch {
    return '';
  }
}

function formatConnectorRow(row: any) {
  return {
    id: row.id,
    subscription_id: row.subscription_id,
    jenkins_instance_id: row.jenkins_instance_id || null,
    name: row.name,
    identifier: row.identifier,
    connector_type: row.connector_type,
    ui_type: row.connector_type === 'email_smtp' ? 'EmailSMTP' : 'MicrosoftTeams',
    description: row.description || '',
    smtp_host: row.smtp_host || null,
    smtp_port: row.smtp_port ?? null,
    auth_type: row.auth_type || null,
    smtp_username: row.smtp_username || null,
    from_email: row.from_email || null,
    from_name: row.from_name || null,
    security_mode: row.security_mode || null,
    test_recipient: row.test_recipient || null,
    is_active_smtp: Boolean(row.is_active_smtp),
    team_name: row.team_name || null,
    channel_name: row.channel_name || null,
    webhook_host_hint: row.webhook_host_hint || null,
    custom_header_name: row.custom_header_name || null,
    has_secret: Boolean(row.credential_reference),
    masked_secret: row.credential_reference ? '••••••••••••' : '',
    jenkins_credential_id: row.jenkins_credential_id || null,
    status: row.status || 'Unverified',
    jenkins_sync_status: row.jenkins_sync_status || 'Pending',
    jenkins_sync_error: row.jenkins_sync_error || null,
    last_tested_at: row.last_tested_at || null,
    last_synced_at: row.last_synced_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function sanitizeXmlText(val: string): string {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeGroovySingle(val: string): string {
  return String(val || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function verifyAndOptionallySendSmtp(opts: {
  host: string;
  port: number;
  securityMode: string;
  authType: string;
  username?: string;
  password?: string;
  fromEmail: string;
  fromName?: string;
  recipientEmail?: string;
  sendTestMessage: boolean;
}): Promise<{ ok: boolean; message: string }> {
  const { host, port, securityMode, authType, username, password, fromEmail, fromName, recipientEmail, sendTestMessage } = opts;

  return new Promise((resolve, reject) => {
    const useSsl = securityMode.toUpperCase() === 'SSL' || port === 465;
    const useStartTls = !useSsl && securityMode.toUpperCase() === 'STARTTLS';
    let socket: net.Socket | tls.TLSSocket = useSsl
      ? tls.connect({ host, port, servername: host, rejectUnauthorized: true })
      : net.connect({ host, port });

    socket.setTimeout(10000);
    let buffer = '';
    let settled = false;

    const finish = (err?: Error, msg?: string) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve({ ok: true, message: msg || 'SMTP connection verified.' });
    };

    const readResponse = (): Promise<{ code: number; text: string }> =>
      new Promise((res, rej) => {
        const onData = (chunk: Buffer) => {
          buffer += chunk.toString('utf8');
          const lines = buffer.split(/\r?\n/);
          for (let i = 0; i < lines.length - 1; i++) {
            const line = lines[i];
            if (/^\d{3} /.test(line)) {
              const code = Number(line.slice(0, 3));
              const full = lines.slice(0, i + 1).join('\n');
              buffer = lines.slice(i + 1).join('\n');
              cleanup();
              res({ code, text: full });
              return;
            }
          }
        };
        const onErr = (e: Error) => {
          cleanup();
          rej(e);
        };
        const onTimeout = () => {
          cleanup();
          rej(new Error(`SMTP connection timed out talking to ${host}:${port}`));
        };
        const cleanup = () => {
          socket.off('data', onData);
          socket.off('error', onErr);
          socket.off('timeout', onTimeout);
        };
        socket.on('data', onData);
        socket.on('error', onErr);
        socket.on('timeout', onTimeout);
      });

    const sendCmd = async (cmd: string, expectedCodes: number[]): Promise<string> => {
      socket.write(`${cmd}\r\n`);
      const resp = await readResponse();
      if (!expectedCodes.includes(resp.code)) {
        throw new Error(`SMTP error (${resp.code}): ${resp.text}`);
      }
      return resp.text;
    };

    (async () => {
      const greeting = await readResponse();
      if (greeting.code !== 220) {
        throw new Error(`Unexpected SMTP greeting (${greeting.code}): ${greeting.text}`);
      }
      await sendCmd('EHLO devforge-cicd.local', [250]);
      if (useStartTls) {
        await sendCmd('STARTTLS', [220]);
        socket = await new Promise<tls.TLSSocket>((resTls, rejTls) => {
          const tlsSock = tls.connect(
            { socket, servername: host, rejectUnauthorized: true },
            () => resTls(tlsSock)
          );
          tlsSock.on('error', rejTls);
        });
        socket.setTimeout(10000);
        buffer = '';
        await sendCmd('EHLO devforge-cicd.local', [250]);
      }

      if (authType !== 'None' && username && password) {
        const plainToken = Buffer.from(`\u0000${username}\u0000${password}`, 'utf8').toString('base64');
        try {
          await sendCmd(`AUTH PLAIN ${plainToken}`, [235]);
        } catch {
          await sendCmd('AUTH LOGIN', [334]);
          await sendCmd(Buffer.from(username, 'utf8').toString('base64'), [334]);
          await sendCmd(Buffer.from(password, 'utf8').toString('base64'), [235]);
        }
      }

      if (sendTestMessage && recipientEmail) {
        await sendCmd(`MAIL FROM:<${fromEmail}>`, [250]);
        await sendCmd(`RCPT TO:<${recipientEmail}>`, [250, 251]);
        await sendCmd('DATA', [354]);
        const safeSubject = 'DevForge CI/CD - SMTP Test Email';
        const body = [
          `From: ${fromName ? `${fromName} <${fromEmail}>` : fromEmail}`,
          `To: ${recipientEmail}`,
          `Subject: ${safeSubject}`,
          'Content-Type: text/plain; charset=utf-8',
          '',
          `SMTP connector test succeeded from host ${host}:${port}.`,
          '.',
        ].join('\r\n');
        await sendCmd(body, [250]);
      }

      try {
        socket.write('QUIT\r\n');
      } catch {
        // ignore
      }
      finish(
        undefined,
        sendTestMessage && recipientEmail
          ? `Test email delivered via ${host}:${port} to ${recipientEmail}.`
          : `SMTP connection & authentication verified against ${host}:${port}.`
      );
    })().catch((err) => finish(err instanceof Error ? err : new Error(String(err))));
  });
}

async function jenkinsFetchWithCrumb(
  jCfg: { url: string; user: string; token: string },
  path: string,
  init: RequestInit = {}
) {
  const auth = Buffer.from(`${jCfg.user}:${jCfg.token}`).toString('base64');
  const headers: Record<string, string> = {
    Authorization: `Basic ${auth}`,
    ...(init.headers as Record<string, string> | undefined),
  };
  if (init.method && init.method.toUpperCase() !== 'GET') {
    try {
      const crumbResp = await fetch(`${jCfg.url}/crumbIssuer/api/json`, {
        headers: { Authorization: `Basic ${auth}` },
      });
      if (crumbResp.ok) {
        const c = (await crumbResp.json()) as { crumbRequestField?: string; crumb?: string };
        if (c.crumbRequestField && c.crumb) {
          headers[c.crumbRequestField] = c.crumb;
        }
      }
    } catch {
      // Crumb issuer optional
    }
  }
  return fetch(`${jCfg.url}${path}`, { ...init, headers });
}

async function syncConnectorToJenkinsController(
  jCfg: { url: string; user: string; token: string },
  row: any,
  secret: Record<string, any>
): Promise<{ ok: boolean; status: string; error: string | null }> {
  if (row.connector_type === 'email_smtp') {
    if (!row.is_active_smtp) {
      return { ok: true, status: 'Synced', error: null };
    }
    const useSsl = String(row.security_mode || '').toUpperCase() === 'SSL';
    const useTls = String(row.security_mode || '').toUpperCase() === 'STARTTLS';
    const smtpPass = row.auth_type === 'None' ? '' : String(secret.smtp_password || '');
    const smtpUser = row.auth_type === 'None' ? '' : String(row.smtp_username || '');
    const smtpCredId =
      row.auth_type !== 'None' ? String(row.jenkins_credential_id || `smtp-${row.identifier}`).slice(0, 64) : '';
    const extUseTls = useTls || (Boolean(smtpCredId) && !useSsl);
    const adminAddr = row.from_name
      ? `${row.from_name} <${row.from_email || 'cicd@example.com'}>`
      : String(row.from_email || 'cicd@example.com');

    if (smtpCredId && smtpPass) {
      const smtpCredXml = `<com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>${sanitizeXmlText(smtpCredId)}</id>
  <description>${sanitizeXmlText(`Platform managed SMTP credential for ${row.name}`)}</description>
  <username>${sanitizeXmlText(smtpUser)}</username>
  <password>${sanitizeXmlText(smtpPass)}</password>
</com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>`;
      const existingCred = await jenkinsFetchWithCrumb(
        jCfg,
        `/credentials/store/system/domain/_/credential/${encodeURIComponent(smtpCredId)}/api/json`
      );
      if (existingCred.ok) {
        const updCred = await jenkinsFetchWithCrumb(
          jCfg,
          `/credentials/store/system/domain/_/credential/${encodeURIComponent(smtpCredId)}/config.xml`,
          { method: 'POST', headers: { 'Content-Type': 'application/xml' }, body: smtpCredXml }
        );
        if (!updCred.ok) {
          return { ok: false, status: 'Failed', error: `Failed updating Jenkins SMTP credential (${updCred.status}).` };
        }
      } else {
        const crtCred = await jenkinsFetchWithCrumb(
          jCfg,
          '/credentials/store/system/domain/_/createCredentials',
          { method: 'POST', headers: { 'Content-Type': 'application/xml' }, body: smtpCredXml }
        );
        if (!crtCred.ok) {
          return { ok: false, status: 'Failed', error: `Failed creating Jenkins SMTP credential (${crtCred.status}).` };
        }
      }
    }

    const payloadB64 = Buffer.from(
      JSON.stringify({
        smtp_host: String(row.smtp_host || '').trim(),
        smtp_port: String(Number(row.smtp_port || 587)),
        use_ssl: useSsl,
        use_tls: extUseTls,
        ext_use_tls: extUseTls,
        debug_mode: true,
        smtp_username: smtpUser,
        smtp_password: smtpPass,
        smtp_credential_id: smtpCredId,
        admin_addr: adminAddr,
        from_email: String(row.from_email || '').trim(),
      }),
      'utf8'
    ).toString('base64');

    const groovy = `
import groovy.json.JsonSlurper
import jenkins.model.*
import hudson.tasks.Mailer
import hudson.util.Secret

def cfg = new JsonSlurper().parseText(new String('${payloadB64}'.decodeBase64(), 'UTF-8'))
def j = Jenkins.get()

def jlc = JenkinsLocationConfiguration.get()
if (jlc != null) {
  jlc.setAdminAddress(cfg.admin_addr as String)
  jlc.save()
}

def mailer = j.getDescriptorByType(Mailer.DescriptorImpl)
if (mailer != null) {
  mailer.setSmtpHost(cfg.smtp_host as String)
  mailer.setSmtpPort(cfg.smtp_port as String)
  mailer.setUseSsl((boolean) cfg.use_ssl)
  if (mailer.metaClass.respondsTo(mailer, 'setUseTls', boolean)) {
    mailer.setUseTls((boolean) cfg.use_tls)
  }
  mailer.setReplyToAddress(cfg.from_email as String)
  if (cfg.smtp_username) {
    mailer.setSmtpAuth(cfg.smtp_username as String, cfg.smtp_password as String)
  } else {
    mailer.setSmtpAuth(null, null)
  }
  mailer.save()
}

def ext = j.getDescriptor('hudson.plugins.emailext.ExtendedEmailPublisher')
if (ext != null) {
  if (ext.metaClass.respondsTo(ext, 'setDebugMode', boolean)) {
    ext.setDebugMode((boolean) cfg.debug_mode)
  }
  if (ext.metaClass.respondsTo(ext, 'getMailAccount')) {
    def ma = ext.getMailAccount()
    if (ma != null) {
      if (ma.metaClass.respondsTo(ma, 'setSmtpHost', String)) {
        ma.setSmtpHost(cfg.smtp_host as String)
      }
      if (ma.metaClass.respondsTo(ma, 'setSmtpPort', String)) {
        ma.setSmtpPort(cfg.smtp_port as String)
      }
      if (ma.metaClass.respondsTo(ma, 'setUseSsl', boolean)) {
        ma.setUseSsl((boolean) cfg.use_ssl)
      }
      if (ma.metaClass.respondsTo(ma, 'setUseTls', boolean)) {
        ma.setUseTls((boolean) cfg.ext_use_tls)
      }
      if (ma.metaClass.respondsTo(ma, 'setCredentialsId', String)) {
        ma.setCredentialsId(cfg.smtp_credential_id ? (cfg.smtp_credential_id as String) : null)
      }
      if (cfg.from_email && ma.metaClass.respondsTo(ma, 'setAddress', String)) {
        ma.setAddress(cfg.from_email as String)
      }
    }
  }
  if (ext.metaClass.respondsTo(ext, 'setSmtpServer', String)) {
    ext.setSmtpServer(cfg.smtp_host as String)
  }
  if (ext.metaClass.respondsTo(ext, 'setSmtpHost', String)) {
    ext.setSmtpHost(cfg.smtp_host as String)
  }
  if (ext.metaClass.respondsTo(ext, 'setSmtpPort', String)) {
    ext.setSmtpPort(cfg.smtp_port as String)
  }
  if (ext.metaClass.respondsTo(ext, 'setUseSsl', boolean)) {
    ext.setUseSsl((boolean) cfg.use_ssl)
  }
  if (ext.metaClass.respondsTo(ext, 'setUseTls', boolean)) {
    ext.setUseTls((boolean) cfg.ext_use_tls)
  }
  if (ext.metaClass.respondsTo(ext, 'setDefaultContentType', String)) {
    ext.setDefaultContentType('text/html')
  }
  if (ext.metaClass.respondsTo(ext, 'setDefaultReplyTo', String)) {
    ext.setDefaultReplyTo(cfg.from_email as String)
  }
  if (ext.metaClass.respondsTo(ext, 'setCharset', String)) {
    ext.setCharset('UTF-8')
  }
  if (ext.metaClass.respondsTo(ext, 'setSmtpUsername', String)) {
    ext.setSmtpUsername((cfg.smtp_username ?: '') as String)
  }
  if (ext.metaClass.respondsTo(ext, 'setSmtpPassword', Secret)) {
    ext.setSmtpPassword(cfg.smtp_password ? Secret.fromString(cfg.smtp_password as String) : null)
  } else if (ext.metaClass.respondsTo(ext, 'setSmtpPassword', String)) {
    ext.setSmtpPassword((cfg.smtp_password ?: '') as String)
  }
  if (cfg.smtp_credential_id && ext.metaClass.respondsTo(ext, 'setSmtpAuthCredentialsId', String)) {
    ext.setSmtpAuthCredentialsId(cfg.smtp_credential_id as String)
  }
  ext.save()
}
j.save()
println('DEVFORGE_SMTP_SYNC_OK')
`.trim();

    const resp = await jenkinsFetchWithCrumb(jCfg, '/scriptText', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ script: groovy }).toString(),
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      return {
        ok: false,
        status: 'Failed',
        error: `Jenkins returned HTTP ${resp.status} configuring SMTP: ${txt.slice(0, 200)}`,
      };
    }
    return { ok: true, status: 'Synced', error: null };
  }

  // Microsoft Teams: ensure Jenkins Secret Text credential (StringCredentialsImpl)
  const credId = row.jenkins_credential_id || `teams-${row.identifier}`;
  const webhookUrl = String(secret.webhook_url || '').trim();
  if (!webhookUrl) {
    return { ok: false, status: 'Failed', error: 'Teams webhook secret missing.' };
  }
  const xml = `<org.jenkinsci.plugins.plaincredentials.impl.StringCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>${sanitizeXmlText(credId)}</id>
  <description>${sanitizeXmlText(`Microsoft Teams Webhook - ${row.name}`)}</description>
  <secret>${sanitizeXmlText(webhookUrl)}</secret>
</org.jenkinsci.plugins.plaincredentials.impl.StringCredentialsImpl>`;

  const getExisting = await jenkinsFetchWithCrumb(
    jCfg,
    `/credentials/store/system/domain/_/credential/${encodeURIComponent(credId)}/api/json`
  );
  if (getExisting.ok) {
    const upd = await jenkinsFetchWithCrumb(
      jCfg,
      `/credentials/store/system/domain/_/credential/${encodeURIComponent(credId)}/config.xml`,
      { method: 'POST', headers: { 'Content-Type': 'application/xml' }, body: xml }
    );
    if (!upd.ok) {
      return { ok: false, status: 'Failed', error: `Failed updating Jenkins credential (${upd.status}).` };
    }
  } else {
    const crt = await jenkinsFetchWithCrumb(
      jCfg,
      '/credentials/store/system/domain/_/createCredentials',
      { method: 'POST', headers: { 'Content-Type': 'application/xml' }, body: xml }
    );
    if (!crt.ok) {
      return { ok: false, status: 'Failed', error: `Failed creating Jenkins credential (${crt.status}).` };
    }
  }
  return { ok: true, status: 'Synced', error: null };
}

function extractApprovalGatesFromPipeline(pRow: any, branch: string) {
  const pipeCfg = JSON.parse(pRow.pipeline_configuration || '{}');
  const branchCfgAll = JSON.parse(pRow.branch_configuration || '{}');
  const branchCfg = (branchCfgAll.branchConfigs || {})[branch] || {};
  const stages = branchCfg.stages || pipeCfg.stages || [];
  const gates: any[] = [];
  for (const st of stages) {
    for (const s of st.steps || []) {
      if (
        s.enabled !== false &&
        (s.type === 'ManualApproval' || s.type === 'EnvironmentApproval' || s.type === 'DeploymentApproval')
      ) {
        const c = s.config || {};
        const detailMap = new Map<string, any>();
        for (const item of c.approverDetails || []) {
          if (item && typeof item === 'object') {
            for (const k of [item.jenkinsUsername, item.username, item.fullName, item.email, item.userId]) {
              if (k) {
                detailMap.set(String(k), item);
                detailMap.set(String(k).toLowerCase(), item);
              }
            }
          }
        }
        const approvers = (c.approvers || [])
          .map((raw: string) => String(raw || '').trim())
          .filter(Boolean)
          .map((raw: string) => {
            const detail = detailMap.get(raw) || detailMap.get(raw.toLowerCase());
            return {
              user_id: detail?.userId || null,
              username: detail?.username || raw,
              full_name: detail?.fullName || null,
              email: detail?.email || null,
              jenkins_username: resolveJenkinsUsername(raw, detailMap),
            };
          });
        const unit = String(c.timeoutUnit || 'HOURS').toUpperCase();
        const val = Math.max(1, Number(c.timeoutValue) || 24);
        const mins = unit.startsWith('DAY') ? val * 1440 : unit.startsWith('MIN') ? val : val * 60;
        gates.push({
          stage_name: st.name || s.name || 'Approval',
          approval_name: c.approvalName || s.name || st.name || 'Manual Approval',
          access_mode: c.accessMode || 'native_jenkins',
          approval_channel: String(c.approvalChannel || 'email').toLowerCase(),
          approval_policy: c.approvalPolicy || (Number(c.minApprovals) > 1 ? 'MinimumN' : 'Any'),
          min_approvals: Math.max(1, Number(c.minApprovals) || 1),
          authorized_approvers: approvers,
          rejection_strategy: c.rejectionStrategy || 'Abort',
          timeout_behavior: c.timeoutBehavior || 'Abort',
          timeout_minutes: mins,
        });
      }
    }
  }
  return gates;
}

function formatApprovalRow(rec: any) {
  const approvals = JSON.parse(rec.approvals_json || '[]');
  const authorized = JSON.parse(rec.authorized_approvers_json || '[]');
  const approvedCount = approvals.filter((a: any) => a.decision === 'approved').length;
  const required =
    rec.approval_policy === 'All' && authorized.length > 0
      ? authorized.length
      : Math.max(1, Number(rec.min_approvals) || 1);
  return {
    id: rec.id,
    subscription_id: rec.subscription_id,
    pipeline_id: rec.pipeline_id,
    branch: rec.branch,
    build_number: rec.build_number,
    stage_name: rec.stage_name,
    approval_name: rec.approval_name,
    jenkins_input_id: rec.jenkins_input_id || null,
    access_mode: rec.access_mode || 'native_jenkins',
    approval_channel: rec.approval_channel || 'email',
    approval_policy: rec.approval_policy || 'Any',
    min_approvals: rec.min_approvals || 1,
    required_approvals: required,
    approved_count: approvedCount,
    authorized_approvers: authorized,
    approvals,
    notification_status: JSON.parse(rec.notification_status_json || '{}'),
    rejection_strategy: rec.rejection_strategy || 'Abort',
    timeout_behavior: rec.timeout_behavior || 'Abort',
    timeout_minutes: rec.timeout_minutes || 1440,
    status: rec.status || 'WaitingApproval',
    jenkins_proceed_url: rec.jenkins_proceed_url || null,
    jenkins_abort_url: rec.jenkins_abort_url || null,
    decided_by: rec.decided_by || null,
    decided_at: rec.decided_at || null,
    created_at: rec.created_at,
    updated_at: rec.updated_at,
  };
}

export function registerApprovalAndConnectorRoutes(app: Express, deps: ApprovalRoutesDeps) {
  const {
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
  } = deps;

  // ---------------------------------------------------------------------------
  // Workspace Users for Authorized Approvers Picker
  // ---------------------------------------------------------------------------
  app.get('/api/workspace/users', requireActiveSubscription, (req: any, res: Response) => {
    const current = req.authUser;
    const rows = db
      .prepare('SELECT id, username, full_name, email, role, organization FROM users WHERE is_active = 1 ORDER BY username ASC')
      .all() as any[];
    const scoped = rows.filter(
      (u) =>
        u.id === current.id ||
        (current.organization && u.organization === current.organization) ||
        u.role === 'admin'
    );
    res.json({
      users: scoped.map((u) => ({
        id: u.id,
        username: u.username,
        full_name: u.full_name,
        email: u.email,
        role: u.role,
        jenkins_username: resolveJenkinsUsername(u.username),
      })),
    });
  });

  // ---------------------------------------------------------------------------
  // Notification Connectors (Email SMTP & Microsoft Teams)
  // ---------------------------------------------------------------------------
  app.get('/api/connectors/notifications', requireActiveSubscription, (req: any, res: Response, next: NextFunction) => {
    try {
      const filterType = req.query.connector_type ? normalizeConnectorType(String(req.query.connector_type)) : null;
      const rows = filterType
        ? db
            .prepare(
              'SELECT * FROM notification_connectors WHERE subscription_id = ? AND connector_type = ? ORDER BY updated_at DESC'
            )
            .all(req.activeSub.id, filterType)
        : db
            .prepare('SELECT * FROM notification_connectors WHERE subscription_id = ? ORDER BY updated_at DESC')
            .all(req.activeSub.id);
      res.json((rows as any[]).map(formatConnectorRow));
    } catch (err) {
      next(err);
    }
  });

  const upsertNotificationHandler = async (req: any, res: Response, next: NextFunction, connectorId?: string) => {
    try {
      const body = req.body || {};
      const cType = normalizeConnectorType(body.connector_type);
      if (!cType) {
        throw new HttpError(400, 'connector_type must be email_smtp or microsoft_teams.');
      }
      const name = String(body.name || '').trim();
      if (!name) {
        throw new HttpError(400, 'Connector name is required.');
      }

      const existing = connectorId
        ? (db
            .prepare('SELECT * FROM notification_connectors WHERE id = ? AND subscription_id = ?')
            .get(connectorId, req.activeSub.id) as any)
        : null;
      if (connectorId && !existing) {
        throw new HttpError(404, 'Notification connector not found.');
      }

      const existingSecret = existing?.credential_reference
        ? retrieveSecret(req.activeSub.id, existing.credential_reference)
        : {};
      const identifier = existing?.identifier || slugify(body.identifier || name);
      const now = nowIso();

      let credRef = existing?.credential_reference || null;
      let smtpHost: string | null = null;
      let smtpPort: number | null = null;
      let authType = 'None';
      let smtpUsername: string | null = null;
      let fromEmail: string | null = null;
      let fromName: string | null = null;
      let securityMode = 'STARTTLS';
      let testRecipient: string | null = null;
      let isActiveSmtp = 0;

      let teamName: string | null = null;
      let channelName: string | null = null;
      let webhookHostHint: string | null = null;
      let customHeaderName: string | null = null;
      let jenkinsCredId: string | null = existing?.jenkins_credential_id || null;

      if (cType === 'email_smtp') {
        smtpHost = String(body.smtp_host || '').trim();
        smtpPort = Number(body.smtp_port || 587);
        authType = String(body.auth_type || 'UsernamePassword');
        smtpUsername = body.smtp_username ? String(body.smtp_username).trim() : null;
        fromEmail = body.from_email ? String(body.from_email).trim() : null;
        fromName = body.from_name ? String(body.from_name).trim() : null;
        securityMode = String(body.security_mode || 'STARTTLS');
        testRecipient = body.test_recipient ? String(body.test_recipient).trim() : null;

        if (!smtpHost) throw new HttpError(400, 'SMTP Host is required.');
        if (!fromEmail) throw new HttpError(400, 'From Email address is required.');

        const otherActive = db
          .prepare(
            "SELECT * FROM notification_connectors WHERE subscription_id = ? AND connector_type = 'email_smtp' AND is_active_smtp = 1 AND id != ?"
          )
          .get(req.activeSub.id, existing?.id || '') as any;

        const requestedActive =
          body.is_active_smtp !== undefined && body.is_active_smtp !== null
            ? Boolean(body.is_active_smtp)
            : !otherActive || Boolean(existing?.is_active_smtp);

        if (requestedActive && otherActive && !body.confirm_overwrite_active_smtp) {
          throw new HttpError(
            409,
            `Active Jenkins SMTP server '${otherActive.name}' is already configured. Confirm overwrite to replace the active Jenkins SMTP settings.`
          );
        }
        isActiveSmtp = requestedActive ? 1 : 0;
        if (isActiveSmtp && otherActive) {
          db.prepare('UPDATE notification_connectors SET is_active_smtp = 0, updated_at = ? WHERE id = ?').run(
            now,
            otherActive.id
          );
        }

        const rawPwd = String(body.smtp_password || '').trim() || String(existingSecret.smtp_password || '');
        if (authType !== 'None' && !rawPwd) {
          throw new HttpError(400, 'SMTP password or App password is required when authentication is enabled.');
        }
        if (authType !== 'None' && rawPwd) {
          credRef = storeSecret(req.activeSub.id, 'notification_email_smtp', { smtp_password: rawPwd });
        }
      } else {
        teamName = body.team_name ? String(body.team_name).trim() : null;
        channelName = body.channel_name ? String(body.channel_name).trim() : null;
        customHeaderName = body.custom_header_name ? String(body.custom_header_name).trim() : null;
        const rawWebhook = String(body.webhook_url || '').trim() || String(existingSecret.webhook_url || '');
        if (!rawWebhook) {
          throw new HttpError(400, 'Microsoft Teams Webhook URL is required.');
        }
        const safeWebhook = validateExternalHttpUrl(rawWebhook);
        if (!safeWebhook.startsWith('https://')) {
          throw new HttpError(400, 'Microsoft Teams Webhook URL must use HTTPS.');
        }
        webhookHostHint = extractWebhookHint(safeWebhook);
        const authSecret = String(body.auth_secret || '').trim() || String(existingSecret.auth_secret || '');
        credRef = storeSecret(req.activeSub.id, 'notification_teams', {
          webhook_url: safeWebhook,
          ...(authSecret ? { auth_secret: authSecret } : {}),
        });
        jenkinsCredId = jenkinsCredId || `teams-${identifier}`;
      }

      const id = existing?.id || makeId('nc');
      if (existing) {
        db.prepare(
          `UPDATE notification_connectors SET
            name = ?, description = ?, smtp_host = ?, smtp_port = ?, auth_type = ?, smtp_username = ?,
            from_email = ?, from_name = ?, security_mode = ?, test_recipient = ?, is_active_smtp = ?,
            team_name = ?, channel_name = ?, webhook_host_hint = ?, custom_header_name = ?,
            credential_reference = ?, jenkins_credential_id = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          name,
          String(body.description || ''),
          smtpHost,
          smtpPort,
          authType,
          smtpUsername,
          fromEmail,
          fromName,
          securityMode,
          testRecipient,
          isActiveSmtp,
          teamName,
          channelName,
          webhookHostHint,
          customHeaderName,
          credRef,
          jenkinsCredId,
          now,
          id
        );
      } else {
        db.prepare(
          `INSERT INTO notification_connectors (
            id, subscription_id, jenkins_instance_id, name, identifier, connector_type, description,
            smtp_host, smtp_port, auth_type, smtp_username, from_email, from_name, security_mode, test_recipient, is_active_smtp,
            team_name, channel_name, webhook_host_hint, custom_header_name, credential_reference, jenkins_credential_id,
            status, jenkins_sync_status, created_at, updated_at
          ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Unverified', 'Pending', ?, ?)`
        ).run(
          id,
          req.activeSub.id,
          name,
          identifier,
          cType,
          String(body.description || ''),
          smtpHost,
          smtpPort,
          authType,
          smtpUsername,
          fromEmail,
          fromName,
          securityMode,
          testRecipient,
          isActiveSmtp,
          teamName,
          channelName,
          webhookHostHint,
          customHeaderName,
          credRef,
          jenkinsCredId,
          now,
          now
        );
      }

      let row = db.prepare('SELECT * FROM notification_connectors WHERE id = ?').get(id) as any;
      if (body.sync_to_jenkins !== false) {
        const jCfg = resolveJenkinsConfig(req.activeSub.id);
        if (jCfg) {
          const sec = credRef ? retrieveSecret(req.activeSub.id, credRef) : {};
          const syncRes = await syncConnectorToJenkinsController(jCfg, row, sec).catch((e) => ({
            ok: false,
            status: 'Failed',
            error: String(e?.message || e),
          }));
          db.prepare(
            'UPDATE notification_connectors SET jenkins_sync_status = ?, jenkins_sync_error = ?, last_synced_at = ?, updated_at = ? WHERE id = ?'
          ).run(syncRes.status, syncRes.error, syncRes.ok ? nowIso() : null, nowIso(), id);
          row = db.prepare('SELECT * FROM notification_connectors WHERE id = ?').get(id);
        }
      }

      addAuditLog({
        subscriptionId: req.activeSub.id,
        userId: req.authUser.id,
        actor: req.authUser.username,
        category: 'Connector',
        action: `${existing ? 'Updated' : 'Created'} ${cType} notification connector '${name}'`,
        target: id,
      });

      res.status(existing ? 200 : 201).json(formatConnectorRow(row));
    } catch (err) {
      next(err);
    }
  };

  app.post('/api/connectors/notifications', requireActiveSubscription, (req, res, next) => {
    void upsertNotificationHandler(req, res, next);
  });

  app.put('/api/connectors/notifications/:connectorId', requireActiveSubscription, (req, res, next) => {
    void upsertNotificationHandler(req, res, next, req.params.connectorId);
  });

  app.delete('/api/connectors/notifications/:connectorId', requireActiveSubscription, (req: any, res: Response, next: NextFunction) => {
    try {
      const existing = db
        .prepare('SELECT * FROM notification_connectors WHERE id = ? AND subscription_id = ?')
        .get(req.params.connectorId, req.activeSub.id) as any;
      if (!existing) throw new HttpError(404, 'Notification connector not found.');
      db.prepare('DELETE FROM notification_connectors WHERE id = ?').run(existing.id);
      addAuditLog({
        subscriptionId: req.activeSub.id,
        userId: req.authUser.id,
        actor: req.authUser.username,
        category: 'Connector',
        action: `Deleted ${existing.connector_type} connector '${existing.name}'`,
        target: existing.id,
      });
      res.json({ status: 'deleted', id: existing.id });
    } catch (err) {
      next(err);
    }
  });

  const testConnectorHandler = async (req: any, res: Response, next: NextFunction, connectorId?: string) => {
    try {
      const body = req.body || {};
      const existing = connectorId
        ? (db
            .prepare('SELECT * FROM notification_connectors WHERE id = ? AND subscription_id = ?')
            .get(connectorId, req.activeSub.id) as any)
        : null;
      if (connectorId && !existing) throw new HttpError(404, 'Notification connector not found.');

      const cType = existing?.connector_type || normalizeConnectorType(body.connector_type);
      if (!cType) throw new HttpError(400, 'connector_type is required.');
      const sec = existing?.credential_reference
        ? retrieveSecret(req.activeSub.id, existing.credential_reference)
        : {};
      const sendTest = Boolean(body.send_test_message);

      if (cType === 'email_smtp') {
        const host = String(body.smtp_host || existing?.smtp_host || '').trim();
        const port = Number(body.smtp_port || existing?.smtp_port || 587);
        const securityMode = String(body.security_mode || existing?.security_mode || 'STARTTLS');
        const authType = String(body.auth_type || existing?.auth_type || 'UsernamePassword');
        const username = String(body.smtp_username || existing?.smtp_username || '').trim();
        const password = String(body.smtp_password || sec.smtp_password || '').trim();
        const fromEmail = String(body.from_email || existing?.from_email || 'cicd@example.com').trim();
        const fromName = String(body.from_name || existing?.from_name || 'DevForge CI/CD').trim();
        const recipient = String(
          body.recipient_email || body.test_recipient || existing?.test_recipient || fromEmail
        ).trim();
        if (!host) throw new HttpError(400, 'SMTP Host is required.');

        const result = await verifyAndOptionallySendSmtp({
          host,
          port,
          securityMode,
          authType,
          username,
          password,
          fromEmail,
          fromName,
          recipientEmail: recipient,
          sendTestMessage: sendTest,
        });

        if (existing) {
          db.prepare('UPDATE notification_connectors SET status = ?, last_tested_at = ?, updated_at = ? WHERE id = ?').run(
            result.ok ? 'Connected' : 'Failed',
            nowIso(),
            nowIso(),
            existing.id
          );
        }
        return res.json(result);
      }

      // Microsoft Teams test
      const rawWebhook = String(body.webhook_url || sec.webhook_url || '').trim();
      if (!rawWebhook) throw new HttpError(400, 'Microsoft Teams Webhook URL is required.');
      const safeUrl = validateExternalHttpUrl(rawWebhook);
      if (!safeUrl.startsWith('https://')) {
        throw new HttpError(400, 'Microsoft Teams Webhook URL must use HTTPS.');
      }

      if (sendTest) {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        const hdrName = body.custom_header_name || existing?.custom_header_name;
        const hdrVal = body.auth_secret || sec.auth_secret;
        if (hdrName && hdrVal) {
          headers[String(hdrName)] = String(hdrVal);
        }
        const cardPayload = {
          type: 'message',
          attachments: [
            {
              contentType: 'application/vnd.microsoft.card.adaptive',
              contentUrl: null,
              content: {
                $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
                type: 'AdaptiveCard',
                version: '1.4',
                body: [
                  { type: 'TextBlock', text: 'DevForge CI/CD - Teams Connector Test', weight: 'Bolder', size: 'Medium' },
                  {
                    type: 'TextBlock',
                    text: `Channel ${body.channel_name || existing?.channel_name || 'Workflows'} connected successfully.`,
                    wrap: true,
                  },
                ],
              },
            },
          ],
        };
        const resp = await fetch(safeUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(cardPayload),
        });
        if (!resp.ok) {
          const text = await resp.text().catch(() => '');
          throw new HttpError(502, `Teams webhook returned HTTP ${resp.status}: ${text.slice(0, 200)}`);
        }
      }

      if (existing) {
        db.prepare('UPDATE notification_connectors SET status = ?, last_tested_at = ?, updated_at = ? WHERE id = ?').run(
          'Connected',
          nowIso(),
          nowIso(),
          existing.id
        );
      }
      res.json({
        ok: true,
        message: sendTest
          ? 'Adaptive Card test notification delivered to Microsoft Teams.'
          : 'Microsoft Teams Workflow Webhook URL validated (HTTPS & SSRF check passed).',
      });
    } catch (err) {
      if (connectorId) {
        try {
          db.prepare('UPDATE notification_connectors SET status = ?, last_tested_at = ?, updated_at = ? WHERE id = ?').run(
            'Failed',
            nowIso(),
            nowIso(),
            connectorId
          );
        } catch {
          // ignore
        }
      }
      next(err);
    }
  };

  app.post('/api/connectors/notifications/test', requireActiveSubscription, (req, res, next) => {
    void testConnectorHandler(req, res, next);
  });

  app.post('/api/connectors/notifications/:connectorId/test', requireActiveSubscription, (req, res, next) => {
    void testConnectorHandler(req, res, next, req.params.connectorId);
  });

  app.post('/api/connectors/notifications/:connectorId/sync-jenkins', requireActiveSubscription, async (req: any, res: Response, next: NextFunction) => {
    try {
      const existing = db
        .prepare('SELECT * FROM notification_connectors WHERE id = ? AND subscription_id = ?')
        .get(req.params.connectorId, req.activeSub.id) as any;
      if (!existing) throw new HttpError(404, 'Notification connector not found.');

      const jCfg = resolveJenkinsConfig(req.activeSub.id);
      if (!jCfg) {
        throw new HttpError(400, 'No Jenkins controller configured to sync.');
      }
      const sec = existing.credential_reference
        ? retrieveSecret(req.activeSub.id, existing.credential_reference)
        : {};
      const syncRes = await syncConnectorToJenkinsController(jCfg, existing, sec);
      db.prepare(
        'UPDATE notification_connectors SET jenkins_sync_status = ?, jenkins_sync_error = ?, last_synced_at = ?, updated_at = ? WHERE id = ?'
      ).run(syncRes.status, syncRes.error, syncRes.ok ? nowIso() : null, nowIso(), existing.id);
      const updated = db.prepare('SELECT * FROM notification_connectors WHERE id = ?').get(existing.id);
      res.json(formatConnectorRow(updated));
    } catch (err) {
      next(err);
    }
  });

  // ---------------------------------------------------------------------------
  // Build-Specific Approval State & Decisions (Observing Jenkins Input API)
  // ---------------------------------------------------------------------------
  async function syncAndListBuildApprovals(
    subId: string,
    pipelineId: string,
    buildNumber: number,
    branch?: string
  ) {
    const pRow = db
      .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
      .get(pipelineId, subId) as any;
    if (!pRow) throw new HttpError(404, 'Pipeline not found.');

    const isMb = pRow.pipeline_type === 'Multibranch';
    const bCfgAll = JSON.parse(pRow.branch_configuration || '{}');
    const targetBranch = branch || (bCfgAll.selectedBranches || [])[0] || bCfgAll.branch || 'main';
    const configuredGates = extractApprovalGatesFromPipeline(pRow, targetBranch);

    let pendingInputs: any[] = [];
    const jCfg = resolveJenkinsConfig(subId);
    if (jCfg) {
      try {
        const jobSegment = isMb
          ? `/job/${encodeURIComponent(pRow.identifier)}/job/${encodeURIComponent(targetBranch)}`
          : `/job/${encodeURIComponent(pRow.identifier)}`;
        const resp = await jenkinsFetchWithCrumb(
          jCfg,
          `${jobSegment}/${buildNumber}/wfapi/pendingInputActions`
        );
        if (resp.ok) {
          const parsed = await resp.json();
          if (Array.isArray(parsed)) pendingInputs = parsed;
        }
      } catch {
        // Jenkins controller unreachable or build finished
      }
    }

    const now = nowIso();
    for (let idx = 0; idx < configuredGates.length; idx++) {
      const gate = configuredGates[idx];
      let rec = db
        .prepare(
          'SELECT * FROM build_approval_records WHERE subscription_id = ? AND pipeline_id = ? AND branch = ? AND build_number = ? AND stage_name = ?'
        )
        .get(subId, pipelineId, targetBranch, buildNumber, gate.stage_name) as any;

      const matchedInput =
        pendingInputs.find((pi) => pi.stage === gate.stage_name || pi.message === gate.approval_name) ||
        (idx === 0 && pendingInputs.length > 0 ? pendingInputs[0] : null);

      if (!rec) {
        const recId = makeId('apr');
        db.prepare(
          `INSERT INTO build_approval_records (
            id, subscription_id, pipeline_id, branch, build_number, stage_name, approval_name,
            jenkins_input_id, access_mode, approval_channel, approval_policy, min_approvals,
            authorized_approvers_json, approvals_json, notification_status_json,
            rejection_strategy, timeout_behavior, timeout_minutes, status,
            jenkins_proceed_url, jenkins_abort_url, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          recId,
          subId,
          pipelineId,
          targetBranch,
          buildNumber,
          gate.stage_name,
          gate.approval_name,
          matchedInput?.id || null,
          gate.access_mode,
          gate.approval_channel,
          gate.approval_policy,
          gate.min_approvals,
          JSON.stringify(gate.authorized_approvers),
          JSON.stringify({
            email: gate.approval_channel === 'email' || gate.approval_channel === 'both' ? 'Configured' : 'Disabled',
            teams: gate.approval_channel === 'teams' || gate.approval_channel === 'both' ? 'Configured' : 'Disabled',
          }),
          gate.rejection_strategy,
          gate.timeout_behavior,
          gate.timeout_minutes,
          matchedInput ? 'WaitingApproval' : 'Pending',
          matchedInput?.proceedUrl || null,
          matchedInput?.abortUrl || null,
          now,
          now
        );
      } else if (matchedInput) {
        db.prepare(
          `UPDATE build_approval_records SET jenkins_input_id = ?, jenkins_proceed_url = ?, jenkins_abort_url = ?, status = 'WaitingApproval', updated_at = ? WHERE id = ?`
        ).run(
          matchedInput.id || rec.jenkins_input_id,
          matchedInput.proceedUrl || rec.jenkins_proceed_url,
          matchedInput.abortUrl || rec.jenkins_abort_url,
          now,
          rec.id
        );
      }
    }

    const rows = db
      .prepare(
        'SELECT * FROM build_approval_records WHERE subscription_id = ? AND pipeline_id = ? AND branch = ? AND build_number = ? ORDER BY created_at ASC'
      )
      .all(subId, pipelineId, targetBranch, buildNumber) as any[];
    return rows.map(formatApprovalRow);
  }

  app.get('/api/approvals/pending', requireActiveSubscription, (req: any, res: Response) => {
    const rows = db
      .prepare(
        "SELECT * FROM build_approval_records WHERE subscription_id = ? AND status = 'WaitingApproval' ORDER BY created_at DESC LIMIT 50"
      )
      .all(req.activeSub.id) as any[];
    res.json({ approvals: rows.map(formatApprovalRow) });
  });

  app.get(
    '/api/pipelines/:pipelineId/builds/:buildNumber/approvals',
    requireActiveSubscription,
    async (req: any, res: Response, next: NextFunction) => {
      try {
        const buildNumber = Number(req.params.buildNumber);
        const branch = req.query.branch ? String(req.query.branch) : undefined;
        const approvals = await syncAndListBuildApprovals(
          req.activeSub.id,
          req.params.pipelineId,
          buildNumber,
          branch
        );
        res.json({ pipeline_id: req.params.pipelineId, build_number: buildNumber, approvals });
      } catch (err) {
        next(err);
      }
    }
  );

  const handleDecision = async (req: any, res: Response, next: NextFunction, approved: boolean) => {
    try {
      const buildNumber = Number(req.params.buildNumber);
      const branch = req.query.branch ? String(req.query.branch) : undefined;
      const { stage_name, comment } = req.body || {};

      const approvalsList = await syncAndListBuildApprovals(
        req.activeSub.id,
        req.params.pipelineId,
        buildNumber,
        branch
      );
      const target = stage_name
        ? approvalsList.find((a) => a.stage_name === stage_name)
        : approvalsList[0];
      if (!target) {
        throw new HttpError(404, 'Approval gate not found for this build.');
      }
      if (target.status !== 'WaitingApproval' && target.status !== 'Pending') {
        throw new HttpError(409, `Approval gate is already in '${target.status}' state.`);
      }

      const authList: any[] = target.authorized_approvers || [];
      const u = req.authUser;
      const isAuthorized =
        authList.length === 0 ||
        u.role === 'admin' ||
        authList.some((entry) => {
          const keys = [entry.user_id, entry.username, entry.email, entry.jenkins_username]
            .filter(Boolean)
            .map((v) => String(v).toLowerCase());
          return [u.id, u.username, u.email]
            .filter(Boolean)
            .some((uk) => keys.includes(String(uk).toLowerCase()));
        });
      if (!isAuthorized) {
        throw new HttpError(403, 'You are not an authorized approver for this gate.');
      }

      const decisions: any[] = target.approvals || [];
      if (decisions.some((d) => d.user_id === u.id || d.username === u.username)) {
        throw new HttpError(409, 'You have already submitted a decision for this approval gate.');
      }

      const now = nowIso();
      decisions.push({
        user_id: u.id,
        username: u.username,
        full_name: u.full_name,
        decision: approved ? 'approved' : 'rejected',
        comment: String(comment || '').trim(),
        decided_at: now,
      });

      let nextStatus = target.status;
      let decidedBy: string | null = null;
      let decidedAt: string | null = null;
      let quorumMet = false;

      if (!approved) {
        nextStatus = 'Rejected';
        decidedBy = u.username;
        decidedAt = now;
      } else {
        const approvedCount = decisions.filter((d) => d.decision === 'approved').length;
        const required =
          target.approval_policy === 'All' && authList.length > 0
            ? authList.length
            : target.approval_policy === 'MinimumN'
            ? Math.max(1, Number(target.min_approvals) || 1)
            : 1;
        if (approvedCount >= required) {
          quorumMet = true;
          nextStatus = 'Approved';
          decidedBy = u.username;
          decidedAt = now;
        } else {
          nextStatus = 'WaitingApproval';
        }
      }

      if ((!approved || quorumMet) && target.jenkins_input_id) {
        const jCfg = resolveJenkinsConfig(req.activeSub.id);
        if (jCfg) {
          const pRow = db
            .prepare('SELECT * FROM pipelines WHERE id = ? AND subscription_id = ?')
            .get(req.params.pipelineId, req.activeSub.id) as any;
          const isMb = pRow.pipeline_type === 'Multibranch';
          const jobSegment = isMb
            ? `/job/${encodeURIComponent(pRow.identifier)}/job/${encodeURIComponent(target.branch)}`
            : `/job/${encodeURIComponent(pRow.identifier)}`;
          const actionPath = approved
            ? `${jobSegment}/${buildNumber}/input/${encodeURIComponent(target.jenkins_input_id)}/proceedEmpty`
            : `${jobSegment}/${buildNumber}/input/${encodeURIComponent(target.jenkins_input_id)}/abort`;
          const jResp = await jenkinsFetchWithCrumb(jCfg, actionPath, { method: 'POST' });
          if (!jResp.ok && jResp.status !== 302) {
            throw new HttpError(502, `Jenkins returned HTTP ${jResp.status} submitting input action.`);
          }
        }
      }

      db.prepare(
        `UPDATE build_approval_records SET approvals_json = ?, status = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ?`
      ).run(JSON.stringify(decisions), nextStatus, decidedBy, decidedAt, now, target.id);

      addAuditLog({
        subscriptionId: req.activeSub.id,
        userId: u.id,
        actor: u.username,
        category: 'PipelineApproval',
        action: `${approved ? 'Approved' : 'Rejected'} stage '${target.stage_name}' on build #${buildNumber}`,
        target: `${req.params.pipelineId}@${target.branch}#${buildNumber}`,
      });

      const updated = db.prepare('SELECT * FROM build_approval_records WHERE id = ?').get(target.id);
      res.json({ approval: formatApprovalRow(updated) });
    } catch (err) {
      next(err);
    }
  };

  app.post(
    '/api/pipelines/:pipelineId/builds/:buildNumber/approvals/approve',
    requireActiveSubscription,
    (req, res, next) => {
      void handleDecision(req, res, next, true);
    }
  );

  app.post(
    '/api/pipelines/:pipelineId/builds/:buildNumber/approvals/reject',
    requireActiveSubscription,
    (req, res, next) => {
      void handleDecision(req, res, next, false);
    }
  );
}
