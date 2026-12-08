import json
import secrets
import time
from xml.sax.saxutils import escape as xml_escape
from typing import Any, Dict, List, Optional
from urllib.parse import quote

import httpx
from fastapi import HTTPException, status

from app.config import get_settings
from app.security import sanitize_log_line
from app.services.instance_resolver import ResolvedJenkinsClientConfig

settings = get_settings()


class JenkinsClient:
    def __init__(self, cfg: ResolvedJenkinsClientConfig):
        self.cfg = cfg
        self.base_url = cfg.service_url.rstrip("/")
        self.auth = (cfg.username, cfg.api_token)

    def _get_crumb_headers(self, client: httpx.Client) -> Dict[str, str]:
        try:
            resp = client.get(f"{self.base_url}/crumbIssuer/api/json", auth=self.auth)
            if resp.status_code == 200:
                data = resp.json()
                field = data.get("crumbRequestField")
                crumb = data.get("crumb")
                if field and crumb:
                    return {field: crumb}
        except Exception:
            pass
        return {}

    def _raise_error(self, resp: httpx.Response, action: str) -> None:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Jenkins API failure during {action} (HTTP {resp.status_code}): {resp.text[:300]}",
        )

    def ping(self) -> str:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(f"{self.base_url}/api/json", auth=self.auth)
            if resp.status_code >= 400:
                self._raise_error(resp, "ping")
            return resp.headers.get("x-jenkins") or "reachable"

    def ensure_username_password_credential(
        self,
        credential_id: str,
        username: str,
        secret: str,
        description: str = "",
    ) -> None:
        payload = {
            "": "0",
            "credentials": {
                "scope": "GLOBAL",
                "id": credential_id,
                "username": username,
                "password": secret,
                "description": description or f"Managed credential {credential_id}",
                "$class": "com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl",
            },
        }
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            crumbs = self._get_crumb_headers(client)
            check = client.get(
                f"{self.base_url}/credentials/store/system/domain/_/credential/{quote(credential_id, safe='')}/api/json",
                auth=self.auth,
            )
            if check.status_code == 200:
                upd = client.post(
                    f"{self.base_url}/credentials/store/system/domain/_/credential/{quote(credential_id, safe='')}/config.xml",
                    auth=self.auth,
                    headers={**crumbs, "Content-Type": "application/xml"},
                    content=f"""<com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>{xml_escape(credential_id)}</id>
  <description>{xml_escape(description)}</description>
  <username>{xml_escape(username)}</username>
  <password>{xml_escape(secret)}</password>
</com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>""",
                )
                if upd.status_code >= 400:
                    self._raise_error(upd, "update_credential")
                return

            resp = client.post(
                f"{self.base_url}/credentials/store/system/domain/_/createCredentials",
                auth=self.auth,
                headers=crumbs,
                data={"json": json.dumps(payload)},
            )
            if resp.status_code >= 400:
                self._raise_error(resp, "create_credential")

    def ensure_secret_text_credential(
        self,
        credential_id: str,
        secret_text: str,
        description: str = "",
    ) -> None:
        safe_id = xml_escape(credential_id)
        safe_desc = xml_escape(description or f"Managed secret text {credential_id}")
        safe_secret = xml_escape(secret_text)
        payload = {
            "": "0",
            "credentials": {
                "scope": "GLOBAL",
                "id": credential_id,
                "secret": secret_text,
                "description": description or f"Managed secret text {credential_id}",
                "$class": "org.jenkinsci.plugins.plaincredentials.impl.StringCredentialsImpl",
            },
        }
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            crumbs = self._get_crumb_headers(client)
            check = client.get(
                f"{self.base_url}/credentials/store/system/domain/_/credential/{quote(credential_id, safe='')}/api/json",
                auth=self.auth,
            )
            if check.status_code == 200:
                upd = client.post(
                    f"{self.base_url}/credentials/store/system/domain/_/credential/{quote(credential_id, safe='')}/config.xml",
                    auth=self.auth,
                    headers={**crumbs, "Content-Type": "application/xml"},
                    content=f"""<org.jenkinsci.plugins.plaincredentials.impl.StringCredentialsImpl plugin="plain-credentials">
  <scope>GLOBAL</scope>
  <id>{safe_id}</id>
  <description>{safe_desc}</description>
  <secret>{safe_secret}</secret>
</org.jenkinsci.plugins.plaincredentials.impl.StringCredentialsImpl>""",
                )
                if upd.status_code >= 400:
                    self._raise_error(upd, "update_secret_text_credential")
                return
            resp = client.post(
                f"{self.base_url}/credentials/store/system/domain/_/createCredentials",
                auth=self.auth,
                headers=crumbs,
                data={"json": json.dumps(payload)},
            )
            if resp.status_code >= 400:
                self._raise_error(resp, "create_secret_text_credential")

    def delete_credential(self, credential_id: str) -> None:
        if not credential_id:
            return
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            crumbs = self._get_crumb_headers(client)
            client.post(
                f"{self.base_url}/credentials/store/system/domain/_/credential/{quote(credential_id, safe='')}/doDelete",
                auth=self.auth,
                headers=crumbs,
            )

    def is_plugin_installed(self, short_name: str) -> bool:
        try:
            return self.has_plugin(short_name)
        except Exception:
            return False

    def has_plugin(self, short_name: str) -> bool:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}/pluginManager/api/json",
                params={"tree": "plugins[shortName,active,enabled]"},
                auth=self.auth,
            )
            if resp.status_code >= 400:
                self._raise_error(resp, f"has_plugin({short_name})")
            plugins = (resp.json() or {}).get("plugins") or []
            return any(
                p.get("shortName") == short_name
                and p.get("active", True) is not False
                and p.get("enabled", True) is not False
                for p in plugins
            )

    def ensure_plugin_installed(self, short_name: str, wait_seconds: int = 150) -> bool:
        if self.has_plugin(short_name):
            return False
        timeout = max(30.0, float(settings.EXTERNAL_API_TIMEOUT_SECONDS))
        with httpx.Client(timeout=timeout) as client:
            crumbs = self._get_crumb_headers(client)
            resp = client.post(
                f"{self.base_url}/pluginManager/installNecessaryPlugins",
                auth=self.auth,
                headers={**crumbs, "Content-Type": "text/xml; charset=utf-8"},
                content=f'<jenkins><install plugin="{xml_escape(short_name)}@latest" /></jenkins>',
            )
            if resp.status_code >= 400:
                self._raise_error(resp, f"install_plugin({short_name})")

        restarted = False
        attempts = max(1, wait_seconds // 3)
        for attempt in range(attempts):
            time.sleep(3)
            try:
                if self.has_plugin(short_name):
                    return True
                if not restarted and attempt >= 3:
                    with httpx.Client(timeout=timeout) as client:
                        uj = client.get(
                            f"{self.base_url}/updateCenter/api/json",
                            params={"tree": "jobs[name,type,status[success,type]],restartRequiredForCompletion"},
                            auth=self.auth,
                        )
                        if uj.status_code == 200:
                            uj_data = uj.json() or {}
                            jobs = uj_data.get("jobs") or []
                            install_jobs = [
                                j for j in jobs
                                if "install" in str(j.get("type") or "").lower()
                            ]
                            failed_job = next(
                                (
                                    j for j in install_jobs
                                    if isinstance(j.get("status"), dict) and j["status"].get("success") is False
                                ),
                                None,
                            )
                            if failed_job:
                                raise HTTPException(
                                    status_code=status.HTTP_502_BAD_GATEWAY,
                                    detail=f"Jenkins failed to download plugin '{short_name}' ({failed_job.get('name') or 'InstallationJob'}).",
                                )
                            still_downloading = any(
                                (
                                    not isinstance(j.get("status"), dict)
                                    or j["status"].get("success") is None
                                    or any(
                                        k in str(j["status"].get("type") or "").lower()
                                        for k in ("pending", "installing")
                                    )
                                )
                                for j in install_jobs
                            )
                            any_succeeded = any(
                                isinstance(j.get("status"), dict) and j["status"].get("success") is True
                                for j in install_jobs
                            )
                            needs_restart = bool(uj_data.get("restartRequiredForCompletion")) or (
                                not still_downloading and any_succeeded
                            )
                            if needs_restart:
                                restarted = True
                                rc = self._get_crumb_headers(client)
                                client.post(
                                    f"{self.base_url}/safeRestart",
                                    auth=self.auth,
                                    headers=rc,
                                )
            except HTTPException:
                raise
            except Exception:
                pass

        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=(
                f"Jenkins plugin '{short_name}' installation was triggered but is not active yet. "
                "Restart Jenkins or wait for plugin installation to finish and retry."
            ),
        )

    def credential_exists(self, credential_id: str) -> bool:
        encoded_id = quote(credential_id, safe="")
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}/credentials/store/system/domain/_/credential/{encoded_id}/api/json",
                auth=self.auth,
            )
            return resp.status_code == 200

    def ensure_aws_credentials(
        self,
        credential_id: str,
        access_key: str,
        secret_key: str,
        description: str = "",
    ) -> Dict[str, Any]:
        plugin_newly_installed = self.ensure_plugin_installed("aws-credentials")
        desc = description or f"Managed AWS credential {credential_id}"
        encoded_id = quote(credential_id, safe="")
        check_url = f"{self.base_url}/credentials/store/system/domain/_/credential/{encoded_id}/api/json"
        xml_body = (
            "<com.cloudbees.jenkins.plugins.awscredentials.AWSCredentialsImpl>\n"
            "  <scope>GLOBAL</scope>\n"
            f"  <id>{xml_escape(credential_id)}</id>\n"
            f"  <description>{xml_escape(desc)}</description>\n"
            f"  <accessKey>{xml_escape(access_key)}</accessKey>\n"
            f"  <secretKey>{xml_escape(secret_key)}</secretKey>\n"
            "  <iamRoleArn></iamRoleArn>\n"
            "  <iamMfaSerialNumber></iamMfaSerialNumber>\n"
            "</com.cloudbees.jenkins.plugins.awscredentials.AWSCredentialsImpl>"
        )

        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS, follow_redirects=True) as client:
            if client.get(check_url, auth=self.auth).status_code == 200:
                crumbs = self._get_crumb_headers(client)
                upd = client.post(
                    f"{self.base_url}/credentials/store/system/domain/_/credential/{encoded_id}/config.xml",
                    auth=self.auth,
                    headers={**crumbs, "Content-Type": "application/xml"},
                    content=xml_body,
                )
                if upd.status_code < 400 and client.get(check_url, auth=self.auth).status_code == 200:
                    return {"action": "updated", "plugin_newly_installed": plugin_newly_installed}
                del_crumbs = self._get_crumb_headers(client)
                client.post(
                    f"{self.base_url}/credentials/store/system/domain/_/credential/{encoded_id}/doDelete",
                    auth=self.auth,
                    headers=del_crumbs,
                )

            # Primary: XML REST API avoids Stapler 302 form-binding silent failures
            xml_crumbs = self._get_crumb_headers(client)
            xml_resp = client.post(
                f"{self.base_url}/credentials/store/system/domain/_/createCredentials",
                auth=self.auth,
                headers={**xml_crumbs, "Content-Type": "application/xml"},
                content=xml_body,
            )
            if xml_resp.status_code < 400 and client.get(check_url, auth=self.auth).status_code == 200:
                return {"action": "created", "plugin_newly_installed": plugin_newly_installed}

            # Fallback: Stapler JSON form with both stapler-class and $class
            form_crumbs = self._get_crumb_headers(client)
            payload = {
                "": "0",
                "credentials": {
                    "scope": "GLOBAL",
                    "id": credential_id,
                    "accessKey": access_key,
                    "secretKey": secret_key,
                    "description": desc,
                    "iamRoleArn": "",
                    "iamMfaSerialNumber": "",
                    "stapler-class": "com.cloudbees.jenkins.plugins.awscredentials.AWSCredentialsImpl",
                    "$class": "com.cloudbees.jenkins.plugins.awscredentials.AWSCredentialsImpl",
                },
            }
            form_resp = client.post(
                f"{self.base_url}/credentials/store/system/domain/_/createCredentials",
                auth=self.auth,
                headers=form_crumbs,
                data={"json": json.dumps(payload)},
            )
            if client.get(check_url, auth=self.auth).status_code == 200:
                return {"action": "created", "plugin_newly_installed": plugin_newly_installed}

            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=(
                    f"Jenkins did not persist AWS credential '{credential_id}' "
                    f"(XML HTTP {xml_resp.status_code}, Form HTTP {form_resp.status_code}). "
                    "Ensure the aws-credentials plugin is active and retry."
                ),
            )

    def run_groovy_script(self, script_text: str) -> str:
        with httpx.Client(timeout=max(settings.EXTERNAL_API_TIMEOUT_SECONDS, 30.0)) as client:
            crumbs = self._get_crumb_headers(client)
            resp = client.post(
                f"{self.base_url}/scriptText",
                auth=self.auth,
                headers=crumbs,
                data={"script": script_text},
            )
            if resp.status_code >= 400:
                self._raise_error(resp, "run_groovy_script")
            out = (resp.text or "").strip()
            if "Exception:" in out or "ERROR:" in out:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=sanitize_log_line(f"Jenkins script execution returned error: {out[:400]}"),
                )
            return out

    def configure_smtp_and_emailext(
        self,
        smtp_host: str,
        smtp_port: int,
        security_mode: str,
        auth_type: str,
        smtp_username: str,
        smtp_password: str,
        from_email: str,
        from_name: str = "",
        smtp_credential_id: str = "",
    ) -> Dict[str, Any]:
        self.ensure_plugin_installed("email-ext")
        self.ensure_plugin_installed("mailer")
        installed_email_ext = self.is_plugin_installed("email-ext")
        if smtp_credential_id and auth_type != "None" and smtp_password:
            self.ensure_username_password_credential(
                credential_id=smtp_credential_id,
                username=smtp_username,
                secret=smtp_password,
                description="Platform managed SMTP credential for Email-ext",
            )
        admin_addr = f"{from_name.strip()} <{from_email.strip()}>" if from_name.strip() else from_email.strip()
        use_ssl = security_mode.upper() == "SSL"
        use_tls = security_mode.upper() == "STARTTLS"
        effective_cred_id = smtp_credential_id if auth_type != "None" else ""
        ext_use_tls = use_tls or (bool(effective_cred_id) and not use_ssl)
        payload_json = json.dumps(
            {
                "smtp_host": smtp_host.strip(),
                "smtp_port": str(smtp_port),
                "use_ssl": use_ssl,
                "use_tls": ext_use_tls,
                "ext_use_tls": ext_use_tls,
                "debug_mode": True,
                "smtp_username": smtp_username.strip() if auth_type != "None" else "",
                "smtp_password": smtp_password if auth_type != "None" else "",
                "smtp_credential_id": effective_cred_id,
                "admin_addr": admin_addr,
                "from_email": from_email.strip(),
            }
        )
        b64_payload = __import__("base64").b64encode(payload_json.encode("utf-8")).decode("ascii")
        groovy = f"""import groovy.json.JsonSlurper
import jenkins.model.Jenkins
import jenkins.model.JenkinsLocationConfiguration
import hudson.util.Secret

def cfg = new JsonSlurper().parseText(new String('{b64_payload}'.decodeBase64(), 'UTF-8'))
def j = Jenkins.get()
def loc = JenkinsLocationConfiguration.get()
if (loc != null) {{
    loc.setAdminAddress(cfg.admin_addr as String)
    loc.save()
}}

def mailer = j.getDescriptorByType(hudson.tasks.Mailer.DescriptorImpl)
if (mailer != null) {{
    mailer.setSmtpHost(cfg.smtp_host as String)
    mailer.setSmtpPort(cfg.smtp_port as String)
    mailer.setUseSsl((boolean) cfg.use_ssl)
    if (mailer.metaClass.respondsTo(mailer, 'setUseTls', boolean)) {{
        mailer.setUseTls((boolean) cfg.use_tls)
    }}
    mailer.setReplyToAddress(cfg.from_email as String)
    if (cfg.smtp_username) {{
        mailer.setSmtpAuth(cfg.smtp_username as String, cfg.smtp_password as String)
    }} else {{
        mailer.setSmtpAuth(null, null)
    }}
    mailer.save()
}}

def ext = j.getDescriptorByType(hudson.plugins.emailext.ExtendedEmailPublisherDescriptor)
if (ext != null) {{
    if (ext.metaClass.respondsTo(ext, 'setDebugMode', boolean)) {{
        ext.setDebugMode((boolean) cfg.debug_mode)
    }}
    if (ext.metaClass.respondsTo(ext, 'getMailAccount')) {{
        def ma = ext.getMailAccount()
        if (ma != null) {{
            if (ma.metaClass.respondsTo(ma, 'setSmtpHost', String)) {{
                ma.setSmtpHost(cfg.smtp_host as String)
            }}
            if (ma.metaClass.respondsTo(ma, 'setSmtpPort', String)) {{
                ma.setSmtpPort(cfg.smtp_port as String)
            }}
            if (ma.metaClass.respondsTo(ma, 'setUseSsl', boolean)) {{
                ma.setUseSsl((boolean) cfg.use_ssl)
            }}
            if (ma.metaClass.respondsTo(ma, 'setUseTls', boolean)) {{
                ma.setUseTls((boolean) cfg.ext_use_tls)
            }}
            if (ma.metaClass.respondsTo(ma, 'setCredentialsId', String)) {{
                ma.setCredentialsId(cfg.smtp_credential_id ? (cfg.smtp_credential_id as String) : null)
            }}
            if (cfg.from_email && ma.metaClass.respondsTo(ma, 'setAddress', String)) {{
                ma.setAddress(cfg.from_email as String)
            }}
        }}
    }}
    if (ext.metaClass.respondsTo(ext, 'setSmtpServer', String)) {{
        ext.setSmtpServer(cfg.smtp_host as String)
    }}
    if (ext.metaClass.respondsTo(ext, 'setSmtpHost', String)) {{
        ext.setSmtpHost(cfg.smtp_host as String)
    }}
    if (ext.metaClass.respondsTo(ext, 'setSmtpPort', String)) {{
        ext.setSmtpPort(cfg.smtp_port as String)
    }}
    if (ext.metaClass.respondsTo(ext, 'setUseSsl', boolean)) {{
        ext.setUseSsl((boolean) cfg.use_ssl)
    }}
    if (ext.metaClass.respondsTo(ext, 'setUseTls', boolean)) {{
        ext.setUseTls((boolean) cfg.ext_use_tls)
    }}
    if (ext.metaClass.respondsTo(ext, 'setDefaultContentType', String)) {{
        ext.setDefaultContentType('text/html')
    }}
    if (ext.metaClass.respondsTo(ext, 'setDefaultReplyTo', String)) {{
        ext.setDefaultReplyTo(cfg.from_email as String)
    }}
    if (ext.metaClass.respondsTo(ext, 'setCharset', String)) {{
        ext.setCharset('UTF-8')
    }}
    if (ext.metaClass.respondsTo(ext, 'setSmtpUsername', String)) {{
        ext.setSmtpUsername((cfg.smtp_username ?: '') as String)
    }}
    if (ext.metaClass.respondsTo(ext, 'setSmtpPassword', Secret)) {{
        ext.setSmtpPassword(cfg.smtp_password ? Secret.fromString(cfg.smtp_password as String) : null)
    }} else if (ext.metaClass.respondsTo(ext, 'setSmtpPassword', String)) {{
        ext.setSmtpPassword((cfg.smtp_password ?: '') as String)
    }}
    if (cfg.smtp_credential_id && ext.metaClass.respondsTo(ext, 'setSmtpAuthCredentialsId', String)) {{
        ext.setSmtpAuthCredentialsId(cfg.smtp_credential_id as String)
    }}
    ext.save()
}}
j.save()
println "SMTP_CONFIGURED_OK"
"""
        result = self.run_groovy_script(groovy)
        return {
            "email_ext_installed": installed_email_ext,
            "result": result,
            "smtp_credential_id": effective_cred_id or None,
        }

    def ensure_approver_users_and_permissions(self, approvers: List[Dict[str, str]]) -> Dict[str, Any]:
        if not approvers:
            return {"synced": []}
        payload = [
            {
                "username": str(a.get("jenkins_username") or a.get("username") or "").strip(),
                "email": str(a.get("email") or "").strip(),
                "full_name": str(a.get("full_name") or a.get("username") or "").strip(),
                "temp_password": secrets.token_urlsafe(24),
            }
            for a in approvers
            if str(a.get("jenkins_username") or a.get("username") or "").strip()
        ]
        if not payload:
            return {"synced": []}
        b64_payload = __import__("base64").b64encode(json.dumps(payload).encode("utf-8")).decode("ascii")
        groovy = f"""import groovy.json.JsonSlurper
import jenkins.model.Jenkins
import hudson.security.HudsonPrivateSecurityRealm
import hudson.tasks.Mailer

def users = new JsonSlurper().parseText(new String('{b64_payload}'.decodeBase64(), 'UTF-8'))
def j = Jenkins.get()
def realm = j.getSecurityRealm()
def authz = j.getAuthorizationStrategy()
def synced = []
users.each {{ u ->
    String uname = (u.username ?: '').trim()
    if (!uname) return
    if (realm instanceof HudsonPrivateSecurityRealm) {{
        def existing = realm.getUser(uname)
        if (existing == null) {{
            def created = realm.createAccount(uname, u.temp_password as String)
            if (u.full_name) created.setFullName(u.full_name as String)
            if (u.email) created.addProperty(new Mailer.UserProperty(u.email as String))
            created.save()
        }}
    }}
    if (authz != null && authz.metaClass.respondsTo(authz, 'add', hudson.security.Permission, String)) {{
        [
            hudson.model.Jenkins.READ,
            hudson.model.Item.READ,
            hudson.model.Item.BUILD,
            hudson.model.Item.CANCEL,
        ].each {{ perm ->
            if (perm != null) {{
                try {{ authz.add(perm, uname) }} catch (Exception ignored) {{}}
            }}
        }}
    }}
    synced << uname
}}
j.save()
println "APPROVERS_SYNCED:" + synced.join(",")
"""
        out = self.run_groovy_script(groovy)
        return {"synced": [p["username"] for p in payload], "output": out}

    def ensure_python_pod_template(self, python_version: str) -> Dict[str, Any]:
        from app.services.python_runtime_service import (
            get_python_agent_label,
            get_python_image_ref,
            validate_python_version_format,
        )

        clean_ver = validate_python_version_format(python_version)
        pod_label = get_python_agent_label(clean_ver)
        python_image = get_python_image_ref(clean_ver)
        payload_json = json.dumps(
            {
                "pod_name": pod_label,
                "label": pod_label,
                "python_version": clean_ver,
                "python_image": python_image,
                "kaniko_image": "gcr.io/kaniko-project/executor:debug",
                "trivy_image": "aquasec/trivy:latest",
            }
        )
        b64_payload = __import__("base64").b64encode(payload_json.encode("utf-8")).decode("ascii")
        groovy = f"""import groovy.json.JsonSlurper
import jenkins.model.Jenkins
import org.csanchez.jenkins.plugins.kubernetes.KubernetesCloud
import org.csanchez.jenkins.plugins.kubernetes.PodTemplate
import org.csanchez.jenkins.plugins.kubernetes.ContainerTemplate
import org.csanchez.jenkins.plugins.kubernetes.pod.retention.Never

def cfg = new JsonSlurper().parseText(new String('{b64_payload}'.decodeBase64(), 'UTF-8'))
def j = Jenkins.get()
def kClouds = j.clouds.findAll {{ it instanceof KubernetesCloud }}
if (!kClouds) {{
    println "PYTHON_POD_TEMPLATE_SKIPPED_NO_K8S_CLOUD:" + cfg.label
    return
}}
String podName = cfg.pod_name as String
String podLabel = cfg.label as String
String pythonImage = cfg.python_image as String
kClouds.each {{ KubernetesCloud cloud ->
    def existingTemplates = new ArrayList(cloud.templates ?: [])
    def baseTemplate = existingTemplates.find {{ it.name == 'java-agent' || it.label?.contains('java-agent') }} ?: (existingTemplates ? existingTemplates[0] : null)
    existingTemplates.removeAll {{ it.name == podName || it.label == podLabel }}
    def tpl = new PodTemplate()
    tpl.setName(podName)
    tpl.setLabel(podLabel)
    tpl.setNodeUsageMode(hudson.model.Node.Mode.EXCLUSIVE)
    if (baseTemplate != null) {{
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
    }}
    tpl.setPodRetention(new Never())
    def containers = []
    if (baseTemplate != null && baseTemplate.getContainers()) {{
        def jnlpBase = baseTemplate.getContainers().find {{ it.getName() == 'jnlp' }}
        if (jnlpBase != null) {{
            def jnlpCopy = new ContainerTemplate('jnlp', jnlpBase.getImage())
            jnlpCopy.setArgs(jnlpBase.getArgs())
            jnlpCopy.setTtyEnabled(jnlpBase.isTtyEnabled())
            jnlpCopy.setWorkingDir(jnlpBase.getWorkingDir())
            containers << jnlpCopy
        }}
    }}
    def pyC = new ContainerTemplate('python', pythonImage)
    pyC.setCommand('sleep')
    pyC.setArgs('8640000')
    pyC.setTtyEnabled(true)
    pyC.setPrivileged(false)
    pyC.setResourceRequestCpu('100m')
    pyC.setResourceRequestMemory('2Gi')
    pyC.setResourceLimitMemory('4Gi')
    containers << pyC
    def kanikoC = new ContainerTemplate('kaniko', cfg.kaniko_image as String)
    kanikoC.setCommand('/busybox/sh')
    kanikoC.setArgs("-c 'mkdir -p /bin && ln -sf /busybox/* /bin/ && while true; do /busybox/sleep 3600; done'")
    kanikoC.setTtyEnabled(true)
    kanikoC.setPrivileged(false)
    kanikoC.setResourceRequestCpu('250m')
    kanikoC.setResourceRequestMemory('3Gi')
    kanikoC.setResourceLimitMemory('4Gi')
    containers << kanikoC
    def trivyC = new ContainerTemplate('trivy', cfg.trivy_image as String)
    trivyC.setCommand('sleep')
    trivyC.setArgs('8640000')
    trivyC.setTtyEnabled(true)
    trivyC.setPrivileged(false)
    trivyC.setResourceRequestCpu('100m')
    trivyC.setResourceRequestMemory('2Gi')
    trivyC.setResourceLimitMemory('3Gi')
    containers << trivyC
    tpl.setContainers(containers)
    existingTemplates << tpl
    cloud.setTemplates(existingTemplates)
}}
j.save()
println "PYTHON_POD_TEMPLATE_OK:" + podLabel + ":" + pythonImage
"""
        out = self.run_groovy_script(groovy)
        return {
            "python_version": clean_ver,
            "agent_label": pod_label,
            "image": python_image,
            "output": out,
        }

    def job_exists(self, job_name: str) -> bool:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(f"{self.base_url}/job/{quote(job_name, safe='')}/api/json", auth=self.auth)
            return resp.status_code == 200

    def create_or_update_job(self, job_name: str, config_xml: str) -> str:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            crumbs = self._get_crumb_headers(client)
            headers = {**crumbs, "Content-Type": "application/xml; charset=utf-8"}
            if self.job_exists(job_name):
                resp = client.post(
                    f"{self.base_url}/job/{quote(job_name, safe='')}/config.xml",
                    auth=self.auth,
                    headers=headers,
                    content=config_xml.encode("utf-8"),
                )
                if resp.status_code >= 400:
                    self._raise_error(resp, f"update_job({job_name})")
                return "updated"

            resp = client.post(
                f"{self.base_url}/createItem",
                params={"name": job_name},
                auth=self.auth,
                headers=headers,
                content=config_xml.encode("utf-8"),
            )
            if resp.status_code >= 400:
                self._raise_error(resp, f"create_job({job_name})")
            return "created"

    def trigger_multibranch_scan(self, job_name: str) -> None:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            crumbs = self._get_crumb_headers(client)
            resp = client.post(
                f"{self.base_url}/job/{quote(job_name, safe='')}/build",
                auth=self.auth,
                headers=crumbs,
                params={"delay": "0sec"},
            )
            if resp.status_code >= 400:
                self._raise_error(resp, f"trigger_multibranch_scan({job_name})")

    def trigger_build(
        self,
        job_name: str,
        branch: Optional[str] = None,
        is_multibranch: bool = False,
        parameters: Optional[Dict[str, Any]] = None,
    ) -> Optional[int]:
        if is_multibranch and branch:
            encoded_branch = quote(branch, safe="")
            job_path = f"/job/{quote(job_name, safe='')}/job/{encoded_branch}"
        else:
            job_path = f"/job/{quote(job_name, safe='')}"

        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            crumbs = self._get_crumb_headers(client)
            endpoint = f"{self.base_url}{job_path}/buildWithParameters" if parameters else f"{self.base_url}{job_path}/build"
            resp = client.post(
                endpoint,
                auth=self.auth,
                headers=crumbs,
                params=parameters or None,
            )
            if resp.status_code == 404 and is_multibranch:
                # Branch may not have been indexed yet; scan parent first
                self.trigger_multibranch_scan(job_name)
                resp = client.post(endpoint, auth=self.auth, headers=crumbs, params=parameters or None)
            if resp.status_code == 400 and parameters and "not parameterized" in resp.text.lower():
                resp = client.post(f"{self.base_url}{job_path}/build", auth=self.auth, headers=crumbs)
            if resp.status_code >= 400:
                self._raise_error(resp, f"trigger_build({job_path})")
            loc = resp.headers.get("location", "")
            if "/queue/item/" in loc:
                try:
                    return int(loc.rstrip("/").split("/")[-1])
                except ValueError:
                    return None
            return None

    def get_builds(self, job_name: str, branch: Optional[str] = None, is_multibranch: bool = False) -> List[Dict[str, Any]]:
        if is_multibranch and branch:
            job_path = f"/job/{quote(job_name, safe='')}/job/{quote(branch, safe='')}"
        else:
            job_path = f"/job/{quote(job_name, safe='')}"

        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}{job_path}/api/json",
                params={"tree": "builds[number,result,building,timestamp,duration,url,actions[causes[shortDescription,userName]]]"},
                auth=self.auth,
            )
            if resp.status_code == 404:
                return []
            if resp.status_code >= 400:
                self._raise_error(resp, f"get_builds({job_path})")
            return resp.json().get("builds") or []

    def get_build_details(
        self,
        job_name: str,
        build_number: int,
        branch: Optional[str] = None,
        is_multibranch: bool = False,
    ) -> Dict[str, Any]:
        if is_multibranch and branch:
            job_path = f"/job/{quote(job_name, safe='')}/job/{quote(branch, safe='')}"
        else:
            job_path = f"/job/{quote(job_name, safe='')}"

        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}{job_path}/{build_number}/api/json",
                auth=self.auth,
            )
            if resp.status_code >= 400:
                self._raise_error(resp, f"get_build_details({job_path}#{build_number})")
            details = resp.json()

            # Extract Git commit SHA, message, author if present in Jenkins actions/changeSets
            commit_id = details.get("commit_id")
            commit_message = details.get("commit_message")
            commit_author = details.get("commit_author")
            for act in details.get("actions") or []:
                if not isinstance(act, dict):
                    continue
                rev = act.get("lastBuiltRevision") or {}
                if isinstance(rev, dict) and rev.get("SHA1") and not commit_id:
                    commit_id = str(rev["SHA1"])
                by_branch = act.get("buildsByBranchName") or {}
                if isinstance(by_branch, dict) and not commit_id:
                    for entry in by_branch.values():
                        if isinstance(entry, dict):
                            b_rev = entry.get("revision") or {}
                            if isinstance(b_rev, dict) and b_rev.get("SHA1"):
                                commit_id = str(b_rev["SHA1"])
                                break
            for cs in details.get("changeSets") or []:
                if not isinstance(cs, dict):
                    continue
                items = cs.get("items") or []
                if items and isinstance(items[0], dict):
                    first = items[0]
                    if not commit_id and first.get("commitId"):
                        commit_id = str(first["commitId"])
                    if not commit_message and (first.get("msg") or first.get("comment")):
                        commit_message = str(first.get("msg") or first.get("comment"))
                    if not commit_author and isinstance(first.get("author"), dict):
                        commit_author = first["author"].get("fullName")
                    break

            if commit_id:
                details["commit_id"] = commit_id
            if commit_message:
                details["commit_message"] = commit_message
            if commit_author:
                details["commit_author"] = commit_author

            wfapi_resp = client.get(
                f"{self.base_url}{job_path}/{build_number}/wfapi/describe",
                auth=self.auth,
            )
            stages = wfapi_resp.json().get("stages", []) if wfapi_resp.status_code == 200 else []
            details["wfapi_stages"] = stages
            return details

    def get_build_artifact_text(
        self,
        job_name: str,
        build_number: int,
        relative_path: str,
        branch: Optional[str] = None,
        is_multibranch: bool = False,
    ) -> Optional[str]:
        clean_parts = [p for p in str(relative_path or "").replace("\\", "/").split("/") if p and p not in (".", "..")]
        if not clean_parts:
            return None
        encoded_rel = "/".join(quote(p, safe="") for p in clean_parts)
        if is_multibranch and branch:
            job_path = f"/job/{quote(job_name, safe='')}/job/{quote(branch, safe='')}"
        else:
            job_path = f"/job/{quote(job_name, safe='')}"

        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}{job_path}/{build_number}/artifact/{encoded_rel}",
                auth=self.auth,
            )
            if resp.status_code == 404:
                return None
            if resp.status_code >= 400:
                return None
            return resp.text

    def get_build_console(
        self,
        job_name: str,
        build_number: int,
        branch: Optional[str] = None,
        is_multibranch: bool = False,
        start: int = 0,
    ) -> Dict[str, Any]:
        if is_multibranch and branch:
            job_path = f"/job/{quote(job_name, safe='')}/job/{quote(branch, safe='')}"
        else:
            job_path = f"/job/{quote(job_name, safe='')}"

        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}{job_path}/{build_number}/logText/progressiveText",
                params={"start": start},
                auth=self.auth,
            )
            if resp.status_code >= 400:
                self._raise_error(resp, f"get_build_console({job_path}#{build_number})")
            return {
                "text": resp.text,
                "next_start": int(resp.headers.get("x-text-size", start) or start),
                "has_more": resp.headers.get("x-more-data", "false").lower() == "true",
            }

    def stop_build(
        self,
        job_name: str,
        build_number: int,
        branch: Optional[str] = None,
        is_multibranch: bool = False,
    ) -> None:
        if is_multibranch and branch:
            job_path = f"/job/{quote(job_name, safe='')}/job/{quote(branch, safe='')}"
        else:
            job_path = f"/job/{quote(job_name, safe='')}"

        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            crumbs = self._get_crumb_headers(client)
            resp = client.post(
                f"{self.base_url}{job_path}/{build_number}/stop",
                auth=self.auth,
                headers=crumbs,
            )
            if resp.status_code >= 400:
                self._raise_error(resp, f"stop_build({job_path}#{build_number})")

    def get_pending_input_actions(
        self,
        job_name: str,
        build_number: int,
        branch: Optional[str] = None,
        is_multibranch: bool = False,
    ) -> List[Dict[str, Any]]:
        if is_multibranch and branch:
            job_path = f"/job/{quote(job_name, safe='')}/job/{quote(branch, safe='')}"
        else:
            job_path = f"/job/{quote(job_name, safe='')}"
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.get(
                f"{self.base_url}{job_path}/{build_number}/wfapi/pendingInputActions",
                auth=self.auth,
            )
            if resp.status_code == 404:
                return []
            if resp.status_code >= 400:
                self._raise_error(resp, f"get_pending_input_actions({job_path}#{build_number})")
            data = resp.json()
            return data if isinstance(data, list) else []

    def submit_input_action(
        self,
        job_name: str,
        build_number: int,
        input_id: str,
        proceed: bool = True,
        branch: Optional[str] = None,
        is_multibranch: bool = False,
    ) -> None:
        if is_multibranch and branch:
            job_path = f"/job/{quote(job_name, safe='')}/job/{quote(branch, safe='')}"
        else:
            job_path = f"/job/{quote(job_name, safe='')}"
        safe_input_id = quote(input_id, safe="")
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            crumbs = self._get_crumb_headers(client)
            if proceed:
                resp = client.post(
                    f"{self.base_url}{job_path}/{build_number}/input/{safe_input_id}/proceedEmpty",
                    auth=self.auth,
                    headers=crumbs,
                )
                if resp.status_code in (404, 405):
                    resp = client.post(
                        f"{self.base_url}{job_path}/{build_number}/wfapi/inputSubmit",
                        params={"inputId": input_id},
                        auth=self.auth,
                        headers=crumbs,
                        data={"json": json.dumps({"parameter": []})},
                    )
                if resp.status_code >= 400:
                    self._raise_error(resp, f"submit_input_action({job_path}#{build_number}/{input_id})")
            else:
                resp = client.post(
                    f"{self.base_url}{job_path}/{build_number}/input/{safe_input_id}/abort",
                    auth=self.auth,
                    headers=crumbs,
                )
                if resp.status_code >= 400:
                    self._raise_error(resp, f"abort_input_action({job_path}#{build_number}/{input_id})")

    def delete_job(self, job_name: str) -> None:
        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            crumbs = self._get_crumb_headers(client)
            resp = client.post(
                f"{self.base_url}/job/{quote(job_name, safe='')}/doDelete",
                auth=self.auth,
                headers=crumbs,
            )
            if resp.status_code not in (200, 204, 302, 404):
                self._raise_error(resp, f"delete_job({job_name})")

    def forward_github_webhook(self, event_type: str, delivery_id: str, raw_body: bytes, signature: str = "") -> int:
        headers = {
            "Content-Type": "application/json",
            "X-GitHub-Event": event_type,
            "X-GitHub-Delivery": delivery_id,
        }
        if signature:
            headers["X-Hub-Signature-256"] = signature

        with httpx.Client(timeout=settings.EXTERNAL_API_TIMEOUT_SECONDS) as client:
            resp = client.post(
                f"{self.base_url}/github-webhook/",
                headers=headers,
                content=raw_body,
            )
            return resp.status_code
