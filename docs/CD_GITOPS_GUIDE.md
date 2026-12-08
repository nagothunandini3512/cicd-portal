# Enterprise GitOps Continuous Delivery (CD) Guide

## 1. Tenant-Isolated Argo CD Architecture

Each active tenant subscription provisions and reuses a dedicated Argo CD control plane instance resolved exclusively through `resolve_argocd_instance(db, subscription_id)`.

- **Dedicated Namespace & Credentials**: Each tenant's Argo CD URL, Kubernetes namespace, and bearer token are stored in `ToolInstance` (`tool_type="argocd"`) and encrypted in `SecretRecord` via Fernet (`store_secret` / `retrieve_secret`).
- **Control Plane Proxy**: All backend `/api/cd/*` and `/api/gitops/*` routes proxy authenticated requests through `ArgoCdClient` scoped to the calling tenant's `subscription_id`.
- **Zero Static Simulation**: Overview health, resource trees, managed resources, live vs. desired diffs, pod logs (snapshot and SSE streaming), Kubernetes events, Argo Rollouts actions, and application deletion previews query the tenant's live Argo CD API directly.

---

## 2. Backend API Reference (`/api/cd/*`)

### Overview & Governance
- `GET /api/cd/overview` — Live Argo CD control plane version/reachability, 5-step onboarding checklist, resolved user CD RBAC role, application health/sync metrics, and recent deployment history.
- `GET /api/cd/audit-logs` & `GET /api/cd/audit-logs/export?format=csv|json` — Filterable CD audit trail and compliance export.
- `GET /api/cd/rbac-bindings`, `POST /api/cd/rbac-bindings`, `DELETE /api/cd/rbac-bindings/{id}` — AppProject RBAC role bindings (`CDViewer`, `CDDeveloper`, `CDOperator`, `CDReleaseManager`, `CDProjectAdmin`).

### Repositories & Auto-Discovery
- `GET /api/cd/repositories`, `POST /api/cd/repositories`, `DELETE /api/cd/repositories/{id}`
- `POST /api/cd/repositories/{id}/rotate` — Rotate PAT, SSH key, or basic credentials without downtime.
- `POST /api/cd/repositories/{id}/test` — Live Argo CD connectivity verification.
- `POST /api/cd/repositories/{id}/discover` — Auto-discover Git branches, tags, Helm charts, `values*.yaml`, and Kustomize overlays.
- `GET /api/cd/repositories/{id}/file` — Secret-sanitized repository file preview.

### Kubernetes Clusters
- `POST /api/cd/clusters/parse-kubeconfig` — Safe kubeconfig parser supporting multi-context selection; rejects `exec` and `auth-provider` credential plugins.
- `GET /api/cd/clusters`, `POST /api/cd/clusters`, `DELETE /api/cd/clusters/{id}`
- `POST /api/cd/clusters/{id}/rotate` — Rotate ServiceAccount token / CA bundle.
- `POST /api/cd/clusters/{id}/validate` — Live Kubernetes `/version`, `/apis`, and namespace permission probes.
- `GET /api/cd/clusters/{id}/details` — Live nodes, namespaces, StorageClasses, warning events, and deployed applications.

### Environments & Policy Gates
- `GET /api/cd/environments`, `DELETE /api/cd/environments/{id}`
- `GET /api/cd/environments/{id}/policy`, `PUT /api/cd/environments/{id}/policy` — Enforce `Manual`/`Automatic` sync mode, quorum manual approvals, Separation of Duties (`preventSelfApproval`), allowed CI branches/version regexes, SonarQube Quality Gate, Trivy CVE/secrets thresholds, allowed registries, immutable `@sha256:` digests, and deployment freeze windows.

### Applications, Rollouts, Diff & Logs
- `GET /api/cd/applications`, `POST /api/cd/applications`, `PUT /api/cd/applications/{id}`, `DELETE /api/cd/applications/{id}`
- `POST /api/cd/applications/bulk` — Batch sync, refresh, or cascade delete.
- `POST /api/cd/applications/{id}/sync`, `POST /api/cd/applications/{id}/refresh`, `POST /api/cd/applications/{id}/terminate`, `POST /api/cd/applications/{id}/rollback` (`ArgoHistory` with auto-sync pause or `GitRevert`).
- `GET /api/cd/applications/{id}/delete-preview` — Cascading resource preview and ApplicationSet ownership guard.
- `GET /api/cd/applications/{id}/tree`, `/resources`, `/manifests`, `/diff`, `/events`, `/metrics`, `/operations`
- `GET /api/cd/applications/{id}/logs` & `GET /api/cd/applications/{id}/logs/stream` — Snapshot and SSE log streaming with automatic secret/token line scrubbing.
- `POST /api/cd/applications/{id}/rollout/action` — Argo Rollouts Canary/Blue-Green `promote`, `promote-full`, `pause`, `resume`, `abort`, `retry`.

### Manifest Builder & 14 Built-In Templates
- `GET /api/cd/templates`, `POST /api/cd/templates`, `POST /api/cd/templates/{id}/clone`, `POST /api/cd/templates/{id}/render`, `DELETE /api/cd/templates/{id}`
- `POST /api/cd/manifests/generate` & `POST /api/cd/manifests/commit` — Render Kubernetes YAML, Helm Chart, or Kustomize base/overlay bundles and commit directly or open a Pull Request.

### Releases, Promotions, Approvals & Deployment Windows
- `GET /api/cd/releases`, `POST /api/cd/releases`, `GET /api/cd/releases/compare`
- `GET /api/cd/promotions`, `POST /api/cd/releases/{id}/promote`
- `GET /api/cd/approvals`, `POST /api/cd/approvals`, `POST /api/cd/approvals/{id}/decide`, `POST /api/cd/approvals/{id}/cancel`
- `GET /api/cd/windows`, `POST /api/cd/windows`, `DELETE /api/cd/windows/{id}`

### Registries, CI-to-CD Webhooks, Notifications & AI Copilot
- `GET /api/cd/registries`, `POST /api/cd/registries`, `GET /api/cd/registries/{id}/tags`, `DELETE /api/cd/registries/{id}`
- `GET /api/cd/ci-pipelines`, `DELETE /api/cd/ci-cd-links/{id}`
- `POST /api/cd/webhooks/ci-build`
- `GET /api/cd/notifications`, `POST /api/cd/notifications`, `DELETE /api/cd/notifications/{id}`, `POST /api/cd/notifications/{id}/test`, `GET /api/cd/notifications/deliveries`, `POST /api/cd/notifications/deliveries/{id}/retry`
- `POST /api/cd/copilot/analyze`

---

## 3. Target Cluster Least-Privilege ServiceAccount Setup

For target Kubernetes clusters registered via API credentials or kubeconfig, create a scoped ServiceAccount rather than binding `cluster-admin` unless cluster-wide CRDs are required:

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: argocd-cd-deployer
  namespace: kube-system
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: argocd-namespace-deployer
  namespace: orders-prod
rules:
  - apiGroups: ["", "apps", "autoscaling", "batch", "networking.k8s.io", "policy", "argoproj.io"]
    resources: ["*"]
    verbs: ["get", "list", "watch", "create", "update", "patch", "delete"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: argocd-namespace-deployer-binding
  namespace: orders-prod
subjects:
  - kind: ServiceAccount
    name: argocd-cd-deployer
    namespace: kube-system
roleRef:
  kind: Role
  name: argocd-namespace-deployer
  apiGroup: rbac.authorization.k8s.io
```

For node/namespace/StorageClass inspection in Cluster Details, grant read-only metadata discovery:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: argocd-cluster-metadata-reader
rules:
  - apiGroups: [""]
    resources: ["namespaces", "nodes", "events"]
    verbs: ["get", "list", "watch"]
  - apiGroups: ["storage.k8s.io"]
    resources: ["storageclasses"]
    verbs: ["get", "list"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: argocd-cluster-metadata-reader-binding
subjects:
  - kind: ServiceAccount
    name: argocd-cd-deployer
    namespace: kube-system
roleRef:
  kind: ClusterRole
  name: argocd-cluster-metadata-reader
  apiGroup: rbac.authorization.k8s.io
```

Generate a token with `kubectl -n kube-system create token argocd-cd-deployer --duration=8760h`.

---

## 4. CI-to-CD Webhook Payload & HMAC-SHA256 Signing

Jenkins post-build stages or external CI runners notify `/api/cd/webhooks/ci-build` with:

- **Headers**:
  - `Content-Type: application/json`
  - `X-Delivery-Id: <unique-uuid-or-build-delivery-id>` (enforces replay idempotency via `CDWebhookEvent`)
  - `X-CD-Signature: sha256=<hex_hmac_sha256(secret, raw_request_body)>` (or `Authorization: Bearer <secret>`)
- **JSON Body**:
```json
{
  "pipelineId": "pipe_123456",
  "buildNumber": 42,
  "branch": "main",
  "commitSha": "a1b2c3d4e5f6",
  "imageTag": "v1.4.2-42",
  "imageDigest": "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
}
```

When authenticated and validated against the target environment's policy gates (branch allowlist, SonarQube Quality Gate, Trivy CVE/secrets thresholds, immutable digest requirement, and deployment freeze windows), the endpoint updates the configured YAML key in the GitOps repository via direct commit or Pull Request and optionally triggers an Argo CD sync.

---

## 5. Governance & Policy Gates

1. **RBAC Enforcement**: `CDViewer` (read-only), `CDDeveloper` (create apps, dev sync, manifest builder, logs), `CDOperator` (sync/refresh/terminate/rollback), `CDReleaseManager` (approvals and release promotions), `CDProjectAdmin` (full AppProject lifecycle, governance, delete).
2. **Separation of Duties (SoD)**: With `preventSelfApproval=true`, the user who initiated a sync or release promotion cannot approve their own `CDApprovalRequest`. Pending approvals are automatically transitioned to `Invalidated` if the underlying `targetDigest` or `manifestHash` mutates before promotion.
3. **Security Gates**: Environments can enforce passing `BuildSonarQubeReport` (`OK`/`PASSED`), maximum `BuildTrivyReport` Critical/High counts, zero Trivy secrets, and allowed registries with `@sha256:` immutable digests.
4. **Secret Redaction**: All Kubernetes `Secret` `data`, `stringData`, and `kubectl.kubernetes.io/last-applied-configuration` annotations are stripped by `sanitize_manifest_secrets()` before serving `/manifests`, `/diff`, or `/repositories/{id}/file`.

---

## 6. Argo CD Backup, High Availability & Disaster Recovery

- **Dedicated Tenant Helm Values**: Configured via `ansible-automation/values/argocd.yml.j2` (HA controller/repo-server replicas, RBAC default policy, resource limits).
- **Backup Strategy**:
  1. **Git as Source of Truth**: Application workloads, Helm values, Kustomize overlays, and Visual Manifest Builder outputs live in tenant GitOps repositories.
  2. **Argo CD Declarative State**: Periodically snapshot Argo CD CRDs (`argocd admin export > argocd-backup.yaml`) alongside the platform PostgreSQL database (`gitops_applications`, `gitops_projects`, `gitops_clusters`, `gitops_repositories`, `cd_*` tables).
  3. **Credential Vault**: Rotate Fernet `SECRET_ENCRYPTION_KEY` cleanly via offline re-encryption, and maintain encrypted backups of `secret_records`.
  4. **Recovery**: Provision replacement Argo CD control plane instance, run `argocd admin import`, re-validate registered clusters (`POST /api/cd/clusters/{id}/validate`), and reconcile applications (`POST /api/cd/applications/{id}/refresh?hard=true`).
