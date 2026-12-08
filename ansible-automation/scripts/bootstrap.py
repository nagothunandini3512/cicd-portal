"""Bootstrap an isolated CI/GitOps installation using the active kubectl context."""
import base64
import contextlib
import json
import os
import re
import secrets
import selectors
import subprocess
import sys
import time
from urllib.parse import quote
import requests

SONAR, NEXUS, HARBOR, JENKINS = [
    os.environ[k] for k in ("SONAR_NS", "NEXUS_NS", "HARBOR_NS", "JENKINS_NS")
]
ARGOCD = os.getenv("ARGOCD_NS", "").strip()
PROJECT = os.environ["HARBOR_PROJECT"]
PUBLISHER = "jenkins-publisher"
SCANNER = "jenkins-scanner"


def kube(*args, obj=None):
    proc = subprocess.run(
        ["kubectl", *args],
        text=True,
        capture_output=True,
        input=json.dumps(obj) if obj is not None else None,
    )
    if proc.returncode:
        raise RuntimeError(
            f"kubectl {args[0]} failed. Check context, RBAC and resource state."
        )
    return proc.stdout.strip()


def read_secret(ns, name):
    raw = kube("get", "secret", name, "-n", ns, "--ignore-not-found", "-o", "json")
    if not raw:
        return None
    return {
        k: base64.b64decode(v).decode()
        for k, v in json.loads(raw).get("data", {}).items()
    }


def create_secret(ns, name, data):
    kube(
        "create",
        "-f",
        "-",
        obj={
            "apiVersion": "v1",
            "kind": "Secret",
            "metadata": {"namespace": ns, "name": name},
            "stringData": data,
        },
    )


def upsert_secret(ns, name, data):
    existing = read_secret(ns, name)
    if existing is None:
        create_secret(ns, name, data)
    elif existing != data:
        obj = json.loads(kube("-n", ns, "get", "secret", name, "-o", "json"))
        obj.pop("data", None)
        obj["stringData"] = data
        kube("replace", "-f", "-", obj=obj)


def password():
    return secrets.token_urlsafe(32) + "aA7@$"


def prepare():
    if not re.fullmatch(r"[a-z0-9]+(?:[._-][a-z0-9]+)*", PROJECT):
        raise ValueError("Use a lowercase Harbor project name")
    namespaces = {SONAR, NEXUS, HARBOR, JENKINS}
    if len(namespaces) != 4:
        raise ValueError("Use distinct namespaces for the four CI services")
    if ARGOCD:
        namespaces.add(ARGOCD)
    for ns in namespaces:
        if not kube("get", "ns", ns, "--ignore-not-found", "-o", "name"):
            kube("create", "namespace", ns)
    for ns, name, values in [
        (SONAR, "ci-bootstrap", dict(admin=password(), monitoring=password(), scanner=password(), hook=password())),
        (NEXUS, "ci-bootstrap", dict(admin=password(), publisher=password())),
        (HARBOR, "ci-bootstrap", dict(admin=password())),
        (JENKINS, "ci-admin", dict(username="admin", password=password())),
    ]:
        stored = read_secret(ns, name)
        if stored is None:
            create_secret(ns, name, values)
        elif not all(stored.get(key) for key in values):
            raise RuntimeError(f"Incomplete {ns}/{name}. Restore its backup.")
    username, pat = os.getenv("CI_GITHUB_USERNAME"), os.getenv("CI_GITHUB_PAT")
    if bool(username) != bool(pat):
        raise ValueError("Set both CI_GITHUB_USERNAME and CI_GITHUB_PAT")
    if pat:
        upsert_secret(JENKINS, "ci-github", {"username": username, "pat": pat})


@contextlib.contextmanager
def forward(ns, service, port):
    with subprocess.Popen(
        [
            "kubectl",
            "-n",
            ns,
            "port-forward",
            "--address",
            "127.0.0.1",
            "svc/" + service,
            ":" + str(port),
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    ) as proc:
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(proc.stdout, selectors.EVENT_READ)
                if not selector.select(45):
                    raise RuntimeError(f"Timeout opening port-forward to {ns}/{service}")
                match = re.search(r"127\.0\.0\.1:(\d+)", proc.stdout.readline())
            if not match:
                raise RuntimeError(f"Cannot forward to {ns}/{service}")
            with requests.Session() as s:
                s.trust_env = False
                yield Api(
                    s,
                    "http://127.0.0.1:" + match[1],
                    stateless_auth=service in ("sonarqube", "harbor"),
                )
        finally:
            proc.terminate()


class Api:
    def __init__(self, session, url, stateless_auth=False):
        self.session, self.url = session, url
        self.stateless_auth = stateless_auth

    def call(self, method, path, ok=(200, 201, 204), **kwargs):
        if self.stateless_auth:
            self.session.cookies.clear()
        r = self.session.request(
            method, self.url + path, timeout=40, allow_redirects=False, **kwargs
        )
        if self.url.endswith("/api/v2.0") and r.status_code == 403:
            csrf = r.headers.get("X-Harbor-CSRF-Token")
            if csrf and "csrf" in r.text.lower() and method in ("POST", "PUT", "PATCH"):
                headers = dict(kwargs.pop("headers", {}))
                headers["X-Harbor-CSRF-Token"] = csrf
                r = self.session.request(
                    method,
                    self.url + path,
                    headers=headers,
                    timeout=40,
                    allow_redirects=False,
                    **kwargs,
                )
            if r.status_code == 403:
                reason = "CSRF validation failed" if "csrf" in r.text.lower() else "access forbidden"
                request_id = r.headers.get("X-Request-Id", "")
                raise RuntimeError(
                    f"Harbor {method} {path}: HTTP 403 ({reason}). Request ID: {request_id}"
                )
        if r.status_code not in ok:
            raise RuntimeError(
               f"{method} {path.split('?')[0]} "
                f"returned HTTP {r.status_code}: {r.text}"
            )   
        return r


def sonar(api, state):
    for _ in range(90):
        status = api.call("GET", "/api/system/status", ok=(200, 503))
        if status.ok and status.json().get("status") == "UP":
            break
        time.sleep(5)
    else:
        raise RuntimeError("SonarQube did not reach UP. Check database and server logs.")
    cfg = read_secret(SONAR, "ci-bootstrap")
    admin = ("admin", cfg["admin"])

    def valid(auth):
        res = api.call("GET", "/api/authentication/validate", auth=auth, ok=(200, 401))
        return res.ok and res.json().get("valid")

    if not valid(admin):
        if not valid(("admin", "admin")):
            raise RuntimeError(
                f"SonarQube rejected both the admin password in {SONAR}/ci-bootstrap and the initial admin login."
            )
        api.call(
            "POST",
            "/api/users/change_password",
            auth=("admin", "admin"),
            data=dict(login="admin", previousPassword="admin", password=cfg["admin"]),
        )
        if not valid(admin):
            raise RuntimeError("SonarQube did not accept the stored admin credential after the password change.")
    api.session.auth = admin
    users = api.call("GET", "/api/users/search", params={"q": SCANNER}).json()["users"]
    if not any(u["login"] == SCANNER for u in users):
        api.call("POST", "/api/users/create", data=dict(login=SCANNER, name=SCANNER, password=cfg["scanner"]))
    for permission in ("scan", "provisioning"):
        api.call("POST", "/api/permissions/add_user", data=dict(login=SCANNER, permission=permission))
    scan = (SCANNER, cfg["scanner"])
    token = state.get("sonar")
    if not token or not valid((token, "")):
        name = "ci-bootstrap-jenkins"
        tokens = api.call("GET", "/api/user_tokens/search", auth=scan).json()["userTokens"]
        if any(t["name"] == name for t in tokens):
            api.call("POST", "/api/user_tokens/revoke", auth=scan, data={"name": name})
        token = api.call("POST", "/api/user_tokens/generate", auth=scan, data={"name": name}).json()["token"]
    return {"sonar": token, "hook": cfg["hook"]}


def webhook(api):
    cfg = read_secret(SONAR, "ci-bootstrap")
    api.session.auth = ("admin", cfg["admin"])
    hooks = api.call("GET", "/api/webhooks/list").json()["webhooks"]
    hook = next((h for h in hooks if h["name"] == "ci-bootstrap-jenkins"), None)
    payload = dict(
        name="ci-bootstrap-jenkins",
        url=f"http://jenkins.{JENKINS}.svc:8080/sonarqube-webhook/",
        secret=cfg["hook"],
    )
    if hook:
        payload["webhook"] = hook["key"]
    api.call("POST", "/api/webhooks/" + ("update" if hook else "create"), data=payload)


def nexus(api):
    cfg = read_secret(NEXUS, "ci-bootstrap")
    api.url += "/service/rest/v1"
    api.session.auth = ("admin", cfg["admin"])
    if api.call("GET", "/security/roles", ok=(200, 401, 403)).status_code != 200:
        initial = kube("-n", NEXUS, "exec", "nexus-0", "--", "cat", "/nexus-data/admin.password")
        api.call(
            "PUT",
            "/security/users/admin/change-password",
            auth=("admin", initial),
            data=cfg["admin"],
            headers={"Content-Type": "text/plain"},
        )
    eula_resp = api.call("GET", "/system/eula", ok=(200, 404))
    if eula_resp.status_code == 200:
        eula = eula_resp.json()
        if not eula.get("accepted"):
            eula["accepted"] = True
            api.call("POST", "/system/eula", json=eula)
    repos = ("maven-releases", "maven-snapshots")
    available = {
        r["name"]
        for r in api.call("GET", "/repositories").json()
        if r["format"] == "maven2" and r["type"] == "hosted"
    }
    if not set(repos) <= available:
        raise RuntimeError("Expected the two default Maven hosted repositories in Nexus.")
    role = dict(
        id="ci-maven-publisher",
        name="CI Maven publisher",
        description="Publish release and snapshot artifacts",
        roles=[],
        privileges=[
            f"nx-repository-view-maven2-{repo}-{action}"
            for repo in repos
            for action in ("browse", "read", "add", "edit")
        ],
    )
    path = "/security/roles/" + role["id"]
    if api.call("GET", path, ok=(200, 404)).ok:
        api.call("PUT", path, json=role)
    else:
        api.call("POST", "/security/roles", json=role)
    users = api.call("GET", "/security/users", params={"userId": PUBLISHER, "source": "default"}).json()
    if not any(u["userId"] == PUBLISHER for u in users):
        api.call(
            "POST",
            "/security/users",
            json=dict(
                userId=PUBLISHER,
                firstName="Jenkins",
                lastName="CI",
                emailAddress="jenkins@ci.invalid",
                password=cfg["publisher"],
                status="active",
                roles=[role["id"]],
            ),
        )
    else:
        user = next(u for u in users if u["userId"] == PUBLISHER)
        if user["status"] != "active" or set(user["roles"]) != {role["id"]}:
            raise RuntimeError("Nexus publisher exists with unexpected roles/status. Check its ownership.")
    api.call("GET", "/search", params={"repository": "maven-releases"}, auth=(PUBLISHER, cfg["publisher"]))
    return {"nexus": cfg["publisher"]}


def harbor(api, state):
    api.session.auth = ("admin", read_secret(HARBOR, "ci-bootstrap")["admin"])
    api.url += "/api/v2.0"
    identity = api.call("GET", "/users/current", ok=(200, 401))
    if identity.status_code == 401:
        raise RuntimeError(
            f"Harbor rejected the admin login from {HARBOR}/ci-bootstrap."
        )
    user = identity.json()
    if user.get("username") != "admin" or not user.get("sysadmin_flag"):
        raise RuntimeError("Harbor /users/current did not confirm system administrator rights.")
    if (
        api.call("GET", "/projects/" + PROJECT, headers={"X-Is-Resource-Name": "true"}, ok=(200, 404)).status_code
        == 404
    ):
        api.call("POST", "/projects", json={"project_name": PROJECT, "metadata": {"public": "false"}})
    perms = [
        {
            "kind": "project",
            "namespace": PROJECT,
            "access": [{"resource": "repository", "action": action} for action in ("pull", "push")],
        }
    ]
    project_id = api.call("GET", "/projects/" + PROJECT, headers={"X-Is-Resource-Name": "true"}).json()["project_id"]
    robots = []
    page = 1
    while True:
        batch = api.call(
            "GET", "/robots", params={"project_id": project_id, "page_size": 100, "page": page}
        ).json()
        robots.extend(batch)
        if len(batch) < 100:
            break
        page += 1
    robot = next(
        (
            r
            for r in robots
            if r["name"] == f"robot${PROJECT}+jenkins-publisher" and r["level"] == "project"
        ),
        None,
    )
    if robot is None:
        robot = api.call(
            "POST",
            "/robots",
            json=dict(
                name="jenkins-publisher",
                level="project",
                duration=-1,
                description="CI bootstrap owned publisher",
                permissions=perms,
            ),
        ).json()
        return {"robot": robot["name"], "harbor": robot["secret"]}
    if robot.get("description") != "CI bootstrap owned publisher":
        raise RuntimeError("Existing Harbor robot name is owned by another configuration.")
    if state.get("robot") == robot["name"] and state.get("harbor"):
        return {"robot": state["robot"], "harbor": state["harbor"]}
    new_secret = password()
    api.call("PATCH", f"/robots/{robot['id']}", json={"secret": new_secret})
    return {"robot": robot["name"], "harbor": new_secret}


def connect():
    name = "ci-integrations"
    previous = read_secret(JENKINS, name)
    state = dict(previous or {})
    for ns, svc, port, fn in [
        (SONAR, "sonarqube", 9000, lambda a: sonar(a, state)),
        (NEXUS, "nexus", 8081, nexus),
        (HARBOR, "harbor", 80, lambda a: harbor(a, state)),
    ]:
        with forward(ns, svc, port) as api:
            state.update(fn(api))
            if svc == "harbor":
                url = api.url.removesuffix("/api/v2.0")
                registry = Api(api.session, url, stateless_auth=True)
                payload = registry.call(
                    "GET",
                    "/service/token",
                    auth=(state["robot"], state["harbor"]),
                    params={"service": "harbor-registry", "scope": f"repository:{PROJECT}/ci-check:pull,push"},
                ).json()
                claims = payload["token"].split(".")[1]
                access = json.loads(base64.urlsafe_b64decode(claims + "=" * (-len(claims) % 4)))["access"]
                if not any(
                    a["name"] == PROJECT + "/ci-check" and {"pull", "push"} <= set(a["actions"])
                    for a in access
                ):
                    raise RuntimeError("Harbor did not grant the managed robot pull and push access.")
    upsert_secret(JENKINS, name, state)


def verify():
    cfg = read_secret(JENKINS, "ci-admin")
    with forward(JENKINS, "jenkins", 8080) as api:
        api.session.auth = (cfg["username"], cfg["password"])
        ids = ["sonarqube-token", "sonar-webhook", "nexus-credentials", "harbor-credentials"]
        if read_secret(JENKINS, "ci-github"):
            ids.append("github-credentials")
        for cred in ids:
            api.call("GET", "/credentials/store/system/domain/_/credential/" + quote(cred) + "/api/json")
        plugins = api.call("GET", "/pluginManager/api/json", params={"tree": "plugins[shortName,active]"}).json()
        active = {p["shortName"] for p in plugins["plugins"] if p["active"]}
        expected = {
            "sonar",
            "maven-plugin",
            "config-file-provider",
            "kubernetes",
            "git",
            "workflow-aggregator",
            "configuration-as-code",
            "credentials-binding",
            "pipeline-stage-view",
        }
        if expected - active:
            raise RuntimeError("Inactive Jenkins plugins: " + ", ".join(sorted(expected - active)))
    with forward(SONAR, "sonarqube", 9000) as api:
        webhook(api)
    print("Verified the Jenkins integration credential IDs and active plugins.")


def _detect_node_host():
    configured = os.getenv("TOOL_PUBLIC_HOST", "").strip()
    if configured:
        return configured
    try:
        ip = kube(
            "get",
            "nodes",
            "-o",
            "jsonpath={.items[0].status.addresses[?(@.type=='InternalIP')].address}",
        )
        if ip:
            return ip.split()[0]
    except Exception:
        pass
    return "127.0.0.1"


def _resolve_service_url(ns, svc_name, default_port, scheme="http"):
    raw = kube("get", "svc", svc_name, "-n", ns, "--ignore-not-found", "-o", "json")
    if not raw:
        return f"{scheme}://{svc_name}.{ns}.svc:{default_port}"
    svc = json.loads(raw)
    spec = svc.get("spec", {})
    svc_type = spec.get("type", "ClusterIP")
    ports = spec.get("ports", [])
    if svc_type == "LoadBalancer":
        ing = svc.get("status", {}).get("loadBalancer", {}).get("ingress", [])
        if ing:
            host = ing[0].get("hostname") or ing[0].get("ip")
            port = ports[0].get("port", default_port) if ports else default_port
            if host:
                return f"{scheme}://{host}:{port}"
    if svc_type == "NodePort" and ports:
        chosen = next((p for p in ports if p.get("port") == default_port), ports[0])
        np = chosen.get("nodePort")
        if np:
            return f"{scheme}://{_detect_node_host()}:{np}"
    return f"{scheme}://{svc_name}.{ns}.svc:{default_port}"


def _ensure_jenkins_api_token(admin_user, admin_password):
    cached = read_secret(JENKINS, "ci-automation-api")
    if cached and cached.get("api_token"):
        with forward(JENKINS, "jenkins", 8080) as api:
            res = api.call("GET", "/api/json", auth=(admin_user, cached["api_token"]), ok=(200, 401, 403))
            if res.status_code == 200:
                return cached["api_token"]

    with forward(JENKINS, "jenkins", 8080) as api:
        api.session.auth = (admin_user, admin_password)
        crumb_res = api.call("GET", "/crumbIssuer/api/json", ok=(200, 404))
        headers = {}
        if crumb_res.status_code == 200:
            crumb_json = crumb_res.json()
            headers[crumb_json["crumbRequestField"]] = crumb_json["crumb"]
        tok_res = api.call(
            "POST",
            "/me/descriptorByName/jenkins.security.ApiTokenProperty/generateNewToken",
            headers=headers,
            data={"newTokenName": "devforge-saas-automation"},
            ok=(200, 404),
        )
        if tok_res.status_code == 200 and tok_res.json().get("data", {}).get("tokenValue"):
            api_token = tok_res.json()["data"]["tokenValue"]
            upsert_secret(JENKINS, "ci-automation-api", {"username": admin_user, "api_token": api_token})
            return api_token
    return admin_password


def _ensure_argocd_api_token():
    if not ARGOCD:
        return None
    cached = read_secret(ARGOCD, "ci-argocd-automation")
    if cached and cached.get("api_token"):
        with forward(ARGOCD, "argocd-server", 80) as api:
            res = api.call(
                "GET",
                "/api/version",
                headers={"Authorization": f"Bearer {cached['api_token']}"},
                ok=(200, 401),
            )
            if res.status_code == 200:
                return cached["api_token"]

    init_secret = read_secret(ARGOCD, "argocd-initial-admin-secret")
    if not init_secret or not init_secret.get("password"):
        raise RuntimeError(f"Missing {ARGOCD}/argocd-initial-admin-secret to mint Argo CD API token.")

    with forward(ARGOCD, "argocd-server", 80) as api:
        sess = api.call(
            "POST",
            "/api/v1/session",
            json={"username": "admin", "password": init_secret["password"]},
        ).json()
        admin_jwt = sess["token"]
        tok_res = api.call(
            "POST",
            "/api/v1/account/cicd-automation/token",
            headers={"Authorization": f"Bearer {admin_jwt}"},
            json={"name": "devforge-saas-automation"},
            ok=(200, 400),
        )
        if tok_res.status_code == 200 and tok_res.json().get("token"):
            api_token = tok_res.json()["token"]
            upsert_secret(ARGOCD, "ci-argocd-automation", {"api_token": api_token})
            return api_token
        upsert_secret(ARGOCD, "ci-argocd-automation", {"api_token": admin_jwt})
        return admin_jwt


def export():
    out_path = os.environ["BOOTSTRAP_JSON_PATH"]
    subscription_id = os.environ["SUBSCRIPTION_ID"]
    infrastructure_id = os.getenv("INFRASTRUCTURE_ID", "provider-cluster-01")
    tenant_ns = os.getenv("TENANT_NAMESPACE", JENKINS)

    jenkins_admin = read_secret(JENKINS, "ci-admin")
    integrations = read_secret(JENKINS, "ci-integrations") or {}

    jenkins_token = _ensure_jenkins_api_token(jenkins_admin["username"], jenkins_admin["password"])
    argocd_token = _ensure_argocd_api_token() if ARGOCD else None

    payload = {
        "subscription_id": subscription_id,
        "infrastructure_id": infrastructure_id,
        "namespace": tenant_ns,
        "versions": {
            "jenkins": os.getenv("JENKINS_CHART_VERSION", ""),
            "argocd": os.getenv("ARGOCD_CHART_VERSION", ""),
            "sonarqube": os.getenv("SONAR_CHART_VERSION", ""),
            "harbor": os.getenv("HARBOR_CHART_VERSION", ""),
        },
        "tools": {
            "jenkins": {
                "service_url": _resolve_service_url(JENKINS, "jenkins", 8080),
                "instance_name": f"jenkins-{subscription_id}",
                "username": jenkins_admin["username"],
                "api_token": jenkins_token,
                "version": os.getenv("JENKINS_CHART_VERSION", ""),
            },
            "sonarqube": {
                "service_url": _resolve_service_url(SONAR, "sonarqube", 9000),
                "instance_name": f"sonarqube-{subscription_id}",
                "api_token": integrations.get("sonar", ""),
                "version": os.getenv("SONAR_CHART_VERSION", ""),
            },
            "nexus": {
                "service_url": _resolve_service_url(NEXUS, "nexus", 8081),
                "instance_name": f"nexus-{subscription_id}",
                "username": "jenkins-publisher",
                "api_token": integrations.get("nexus", ""),
            },
            "harbor": {
                "service_url": _resolve_service_url(HARBOR, "harbor", 80),
                "instance_name": f"harbor-{subscription_id}",
                "username": integrations.get("robot", ""),
                "api_token": integrations.get("harbor", ""),
                "version": os.getenv("HARBOR_CHART_VERSION", ""),
            },
        },
    }

    if ARGOCD and argocd_token:
        payload["tools"]["argocd"] = {
            "service_url": _resolve_service_url(ARGOCD, "argocd-server", 80),
            "instance_name": f"argocd-{subscription_id}",
            "api_token": argocd_token,
            "version": os.getenv("ARGOCD_CHART_VERSION", ""),
        }

    parent = os.path.dirname(os.path.abspath(out_path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2)
    print(f"Exported bootstrap metadata to {out_path}")


if __name__ == "__main__":
    {"prepare": prepare, "connect": connect, "verify": verify, "export": export}[sys.argv[1]]()
