import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Mail,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import { apiRequest } from '../services/apiClient';
import { NotificationConnectorRecord } from '../types/cicd';

interface NotificationConnectorModalProps {
  isOpen: boolean;
  initialType: 'EmailSMTP' | 'MicrosoftTeams';
  initialRecord?: NotificationConnectorRecord | null;
  onClose: () => void;
  onSaved: (record: NotificationConnectorRecord) => void;
}

export const NotificationConnectorModal: React.FC<NotificationConnectorModalProps> = ({
  isOpen,
  initialType,
  initialRecord,
  onClose,
  onSaved,
}) => {
  const isEdit = Boolean(initialRecord);
  const resolvedType: 'EmailSMTP' | 'MicrosoftTeams' = initialRecord
    ? initialRecord.ui_type
    : initialType;
  const isEmail = resolvedType === 'EmailSMTP';

  // Common fields
  const [name, setName] = useState(initialRecord?.name || '');
  const [description, setDescription] = useState(initialRecord?.description || '');
  const [syncToJenkins, setSyncToJenkins] = useState(true);

  // Email SMTP fields
  const [smtpHost, setSmtpHost] = useState(initialRecord?.smtp_host || 'smtp.office365.com');
  const [smtpPort, setSmtpPort] = useState<number>(initialRecord?.smtp_port || 587);
  const [authType, setAuthType] = useState<'None' | 'UsernamePassword' | 'AppPassword'>(
    (initialRecord?.auth_type as any) || 'UsernamePassword'
  );
  const [smtpUsername, setSmtpUsername] = useState(initialRecord?.smtp_username || '');
  const [smtpPassword, setSmtpPassword] = useState('');
  const [fromEmail, setFromEmail] = useState(initialRecord?.from_email || 'cicd@example.com');
  const [fromName, setFromName] = useState(initialRecord?.from_name || 'DevForge CI/CD');
  const [securityMode, setSecurityMode] = useState<'None' | 'STARTTLS' | 'SSL'>(
    (initialRecord?.security_mode as any) || 'STARTTLS'
  );
  const [testRecipient, setTestRecipient] = useState(initialRecord?.test_recipient || '');
  const [isActiveSmtp, setIsActiveSmtp] = useState<boolean>(
    initialRecord ? initialRecord.is_active_smtp : true
  );

  // Microsoft Teams fields
  const [teamName, setTeamName] = useState(initialRecord?.team_name || '');
  const [channelName, setChannelName] = useState(initialRecord?.channel_name || '');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [teamsAuthMode, setTeamsAuthMode] = useState<'None' | 'BearerToken' | 'CustomHeader'>(
    initialRecord?.custom_header_name ? 'CustomHeader' : 'None'
  );
  const [customHeaderName, setCustomHeaderName] = useState(
    initialRecord?.custom_header_name || 'X-Teams-Token'
  );
  const [authSecret, setAuthSecret] = useState('');

  // Action states
  const [testing, setTesting] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testStatus, setTestStatus] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [error, setError] = useState('');
  const [overwriteConflictMsg, setOverwriteConflictMsg] = useState('');

  if (!isOpen) return null;

  const buildTestPayload = (sendTestMessage: boolean) => {
    if (isEmail) {
      return {
        connector_type: 'email_smtp',
        name: name.trim() || 'SMTP Test',
        smtp_host: smtpHost.trim(),
        smtp_port: Number(smtpPort) || 587,
        auth_type: authType,
        smtp_username: smtpUsername.trim() || null,
        smtp_password: smtpPassword || null,
        from_email: fromEmail.trim() || null,
        from_name: fromName.trim() || null,
        security_mode: securityMode,
        test_recipient: testRecipient.trim() || null,
        recipient_email: testRecipient.trim() || null,
        send_test_message: sendTestMessage,
      };
    }
    return {
      connector_type: 'microsoft_teams',
      name: name.trim() || 'Teams Test',
      channel_name: channelName.trim() || null,
      webhook_url: webhookUrl.trim() || null,
      custom_header_name:
        teamsAuthMode === 'CustomHeader'
          ? customHeaderName.trim() || 'X-Teams-Token'
          : teamsAuthMode === 'BearerToken'
          ? 'Authorization'
          : null,
      auth_secret:
        teamsAuthMode === 'None'
          ? null
          : teamsAuthMode === 'BearerToken' && authSecret && !authSecret.toLowerCase().startsWith('bearer ')
          ? `Bearer ${authSecret}`
          : authSecret || null,
      send_test_message: sendTestMessage,
    };
  };

  const handleTest = async (sendTestMessage: boolean) => {
    setError('');
    setTestStatus(null);
    if (sendTestMessage) setSendingTest(true);
    else setTesting(true);
    try {
      const endpoint = initialRecord
        ? `/api/connectors/notifications/${initialRecord.id}/test`
        : '/api/connectors/notifications/test';
      const res = await apiRequest<{ ok: boolean; message: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(buildTestPayload(sendTestMessage)),
      });
      setTestStatus({
        ok: Boolean(res?.ok !== false),
        message: res?.message || (sendTestMessage ? 'Test message delivered.' : 'Connection verified.'),
      });
    } catch (err: any) {
      setTestStatus({
        ok: false,
        message: err?.detail || err?.message || 'Verification failed.',
      });
    } finally {
      setTesting(false);
      setSendingTest(false);
    }
  };

  const handleSave = async (confirmOverwriteActiveSmtp = false) => {
    setError('');
    setOverwriteConflictMsg('');
    if (!name.trim()) {
      setError('Connector name is required.');
      return;
    }
    if (isEmail) {
      if (!smtpHost.trim()) {
        setError('SMTP host is required.');
        return;
      }
      if (!fromEmail.trim()) {
        setError('From email address is required.');
        return;
      }
      if (authType !== 'None' && !smtpUsername.trim()) {
        setError('SMTP username is required when authentication is enabled.');
        return;
      }
      if (authType !== 'None' && !smtpPassword && !initialRecord?.has_secret) {
        setError('SMTP password / App password is required.');
        return;
      }
    } else {
      if (!webhookUrl.trim() && !initialRecord?.has_secret) {
        setError('Microsoft Teams Workflow Webhook URL is required.');
        return;
      }
    }

    setSaving(true);
    try {
      const body = isEmail
        ? {
            name: name.trim(),
            connector_type: 'email_smtp',
            description: description.trim() || `SMTP notification server (${smtpHost.trim()})`,
            smtp_host: smtpHost.trim(),
            smtp_port: Number(smtpPort) || 587,
            auth_type: authType,
            smtp_username: smtpUsername.trim() || null,
            smtp_password: smtpPassword || null,
            from_email: fromEmail.trim(),
            from_name: fromName.trim() || 'DevForge CI/CD',
            security_mode: securityMode,
            test_recipient: testRecipient.trim() || null,
            is_active_smtp: isActiveSmtp,
            confirm_overwrite_active_smtp: confirmOverwriteActiveSmtp,
            sync_to_jenkins: syncToJenkins,
          }
        : {
            name: name.trim(),
            connector_type: 'microsoft_teams',
            description: description.trim() || `Microsoft Teams channel (${channelName.trim() || 'Workflows'})`,
            team_name: teamName.trim() || null,
            channel_name: channelName.trim() || null,
            webhook_url: webhookUrl.trim() || null,
            custom_header_name:
              teamsAuthMode === 'CustomHeader'
                ? customHeaderName.trim() || 'X-Teams-Token'
                : teamsAuthMode === 'BearerToken'
                ? 'Authorization'
                : null,
            auth_secret:
              teamsAuthMode === 'None'
                ? null
                : teamsAuthMode === 'BearerToken' &&
                  authSecret &&
                  !authSecret.toLowerCase().startsWith('bearer ')
                ? `Bearer ${authSecret}`
                : authSecret || null,
            sync_to_jenkins: syncToJenkins,
          };

      const saved = await apiRequest<NotificationConnectorRecord>(
        isEdit && initialRecord
          ? `/api/connectors/notifications/${initialRecord.id}`
          : '/api/connectors/notifications',
        {
          method: isEdit ? 'PUT' : 'POST',
          body: JSON.stringify(body),
        }
      );
      onSaved(saved);
    } catch (err: any) {
      const msg = err?.detail || err?.message || 'Unable to save notification connector.';
      if (err?.status === 409 || String(msg).toLowerCase().includes('active jenkins smtp')) {
        setOverwriteConflictMsg(msg);
      } else {
        setError(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-[2px] p-4">
      <div className="w-full max-w-2xl rounded-xl border border-[#CBD5E1] bg-white shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            {isEmail ? (
              <Mail className="w-4 h-4 text-[#0C3346]" />
            ) : (
              <MessageSquare className="w-4 h-4 text-[#0C3346]" />
            )}
            <div>
              <h2 className="text-base font-semibold text-[#0C3346]">
                {isEdit ? 'Edit ' : 'Create '}
                {isEmail ? 'Email / SMTP Notification Connector' : 'Microsoft Teams Notification Connector'}
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                {isEmail
                  ? 'Encrypted SMTP credentials automatically synced to your tenant Jenkins controller (Mailer & emailext).'
                  : 'HTTPS Teams Workflow webhook stored as Jenkins Secret Text credentials — never exposed in Jenkinsfiles or logs.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-4">
          {error && (
            <div className="px-3 py-2 rounded-md bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {error}
            </div>
          )}

          {overwriteConflictMsg && (
            <div className="p-3.5 rounded-lg border border-amber-200 bg-amber-50 space-y-2">
              <div className="flex items-start gap-2 text-xs text-amber-700">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">Active Jenkins SMTP Server Already Configured</div>
                  <p className="mt-0.5 text-amber-700">{overwriteConflictMsg}</p>
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setOverwriteConflictMsg('');
                    setIsActiveSmtp(false);
                  }}
                  className="px-2.5 py-1 rounded border border-[#CBD5E1] bg-[#F8FAFC] text-xs text-[#0F2433] cursor-pointer"
                >
                  Save Without Replacing Active SMTP
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave(true)}
                  className="px-3 py-1 rounded bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white cursor-pointer"
                >
                  Confirm & Replace Active Jenkins SMTP
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#0F2433] mb-1">
                Connector Name <span className="text-rose-700">*</span>
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={isEmail ? 'Corporate SMTP Relay' : 'Release Engineering Teams'}
                className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#0F2433] mb-1">Description</label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional scope or notes"
                className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
              />
            </div>
          </div>

          {isEmail ? (
            <div className="space-y-3 p-4 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    SMTP Host <span className="text-rose-700">*</span>
                  </label>
                  <input
                    type="text"
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                    placeholder="smtp.office365.com"
                    className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">Port</label>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(Number(e.target.value) || 587)}
                    className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">Security Mode</label>
                  <select
                    value={securityMode}
                    onChange={(e) => setSecurityMode(e.target.value as any)}
                    className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  >
                    <option value="STARTTLS">STARTTLS (Recommended · Port 587)</option>
                    <option value="SSL">SSL / TLS (Port 465)</option>
                    <option value="None">Plain / Internal Relay (Port 25)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">Authentication Type</label>
                  <select
                    value={authType}
                    onChange={(e) => setAuthType(e.target.value as any)}
                    className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  >
                    <option value="UsernamePassword">Username & Password</option>
                    <option value="AppPassword">App Password (Google / Microsoft 365)</option>
                    <option value="None">None (Unauthenticated Relay)</option>
                  </select>
                </div>
              </div>

              {authType !== 'None' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">
                      SMTP Username <span className="text-rose-700">*</span>
                    </label>
                    <input
                      type="text"
                      value={smtpUsername}
                      onChange={(e) => setSmtpUsername(e.target.value)}
                      placeholder="cicd-mailer@example.com"
                      className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">
                      {authType === 'AppPassword' ? 'App Password (Encrypted)' : 'SMTP Password (Encrypted)'}{' '}
                      {!initialRecord?.has_secret && <span className="text-rose-700">*</span>}
                    </label>
                    <input
                      type="password"
                      value={smtpPassword}
                      onChange={(e) => setSmtpPassword(e.target.value)}
                      placeholder={
                        initialRecord?.has_secret ? 'Configured (enter new value to rotate)' : '••••••••••••'
                      }
                      className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    From Email Address <span className="text-rose-700">*</span>
                  </label>
                  <input
                    type="email"
                    value={fromEmail}
                    onChange={(e) => setFromEmail(e.target.value)}
                    placeholder="cicd@example.com"
                    className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">From Display Name</label>
                  <input
                    type="text"
                    value={fromName}
                    onChange={(e) => setFromName(e.target.value)}
                    placeholder="DevForge CI/CD"
                    className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#0F2433] mb-1">
                  Test Recipient Email (optional — used for Send Test Email)
                </label>
                <input
                  type="email"
                  value={testRecipient}
                  onChange={(e) => setTestRecipient(e.target.value)}
                  placeholder="devops-team@example.com"
                  className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-[#0F2433] cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={isActiveSmtp}
                  onChange={(e) => setIsActiveSmtp(e.target.checked)}
                  className="rounded border-[#CBD5E1]"
                />
                <span>Use as Active Jenkins SMTP Server (configures Mailer & Extended Email / emailext)</span>
              </label>
            </div>
          ) : (
            <div className="space-y-3 p-4 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">Team Name</label>
                  <input
                    type="text"
                    value={teamName}
                    onChange={(e) => setTeamName(e.target.value)}
                    placeholder="Platform Engineering"
                    className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">Channel Name</label>
                  <input
                    type="text"
                    value={channelName}
                    onChange={(e) => setChannelName(e.target.value)}
                    placeholder="#prod-approvals"
                    className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#0F2433] mb-1">
                  Teams Workflow Webhook URL (HTTPS Only){' '}
                  {!initialRecord?.has_secret && <span className="text-rose-700">*</span>}
                </label>
                <input
                  type="password"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder={
                    initialRecord?.has_secret
                      ? `${initialRecord.webhook_host_hint || 'Configured'} (enter new URL to update)`
                      : 'https://prod-xx.westus.logic.azure.com:443/workflows/...'
                  }
                  className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    Optional Webhook Authentication
                  </label>
                  <select
                    value={teamsAuthMode}
                    onChange={(e) => setTeamsAuthMode(e.target.value as any)}
                    className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  >
                    <option value="None">None (Workflow SAS Signature in URL)</option>
                    <option value="BearerToken">Bearer Token Header</option>
                    <option value="CustomHeader">Custom Header Secret</option>
                  </select>
                </div>
                {teamsAuthMode === 'CustomHeader' && (
                  <div>
                    <label className="block text-xs font-medium text-[#0F2433] mb-1">Header Name</label>
                    <input
                      type="text"
                      value={customHeaderName}
                      onChange={(e) => setCustomHeaderName(e.target.value)}
                      placeholder="X-Teams-Token"
                      className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                    />
                  </div>
                )}
              </div>

              {teamsAuthMode !== 'None' && (
                <div>
                  <label className="block text-xs font-medium text-[#0F2433] mb-1">
                    {teamsAuthMode === 'BearerToken' ? 'Bearer Token (Encrypted)' : 'Header Secret Value (Encrypted)'}
                  </label>
                  <input
                    type="password"
                    value={authSecret}
                    onChange={(e) => setAuthSecret(e.target.value)}
                    placeholder="••••••••••••"
                    className="w-full px-3 py-2 rounded-md bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                  />
                </div>
              )}
            </div>
          )}

          <label className="flex items-center gap-2 text-xs text-[#0F2433] cursor-pointer">
            <input
              type="checkbox"
              checked={syncToJenkins}
              onChange={(e) => setSyncToJenkins(e.target.checked)}
              className="rounded border-[#CBD5E1]"
            />
            <span>
              {isEmail
                ? 'Automatically install/configure email-ext & Mailer SMTP on tenant Jenkins upon Save'
                : 'Automatically create/update Jenkins Secret Text credential (StringCredentialsImpl) upon Save'}
            </span>
          </label>

          {/* Test Connection & Send Test Message Bar */}
          <div className="p-3.5 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs min-w-0">
                {testStatus ? (
                  testStatus.ok ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                      <span className="text-emerald-700 font-medium truncate">{testStatus.message}</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" />
                      <span className="text-rose-700 font-medium">{testStatus.message}</span>
                    </>
                  )
                ) : (
                  <>
                    <ShieldCheck className="w-4 h-4 text-[#64748B] shrink-0" />
                    <span className="text-[#64748B]">
                      Secrets are encrypted at rest and never exposed in generated Jenkinsfiles.
                    </span>
                  </>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={testing || sendingTest}
                  onClick={() => void handleTest(false)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer disabled:opacity-50"
                >
                  {testing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0C3346]" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5 text-[#0C3346]" />
                  )}
                  <span>{testing ? 'Testing...' : 'Test Connection'}</span>
                </button>
                <button
                  type="button"
                  disabled={testing || sendingTest}
                  onClick={() => void handleTest(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#0C3346]/40 bg-[#EBF2F7] hover:bg-[#EBF2F7] text-xs font-medium text-[#0C3346] cursor-pointer disabled:opacity-50"
                >
                  {sendingTest ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>{isEmail ? 'Send Test Email' : 'Send Test Notification'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="px-6 py-3.5 border-t border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] hover:bg-[#EDF2F7] text-xs font-medium text-[#0F2433] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave(false)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{saving ? 'Saving...' : isEdit ? 'Update Connector' : 'Save Connector'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
