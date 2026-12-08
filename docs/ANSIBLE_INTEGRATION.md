# Provider Ansible Playbook Integration Guide (`jenkins-tools` + Argo CD)

Every customer subscription triggers the Ansible automation in `./ansible-automation/` via `ansible_runner` inside the Celery `provisioning` worker. This integrates the `jenkins-tools` stack (**CloudNativePG**, **SonarQube**, **Sonatype Nexus**, **Harbor**, **Jenkins**) alongside **Argo CD**.

## 1. Inventory Configuration (`ansible-automation/inventory/hosts.ini`)

- **Running directly on your Kubernetes VM (default):**
  ```ini
  [k8s_control]
  k8s-control-01 ansible_connection=local
  ```
- **Targeting another Kubernetes VM inside your VPN over SSH:**
  ```ini
  [k8s_control]
  k8s-control-01 ansible_host=10.20.0.15 ansible_user=ubuntu ansible_ssh_private_key_file=/path/to/id_ed25519
  ```

`site.yml` copies `scripts/bootstrap.py` to a per-subscription temporary directory on the target host before running `prepare`, `connect`, `verify`, and `export`, so both local and SSH-over-VPN inventories work identically.

## 2. Environment Variables (`backend/.env`)

| Variable | Description | Default / Example |
| :--- | :--- | :--- |
| `ANSIBLE_PROJECT_DIR` | Path to `./ansible-automation` (relative to `backend/` or absolute) | `../ansible-automation` |
| `ANSIBLE_INVENTORY_PATH` | Path to inventory INI/script | `../ansible-automation/inventory/hosts.ini` |
| `ANSIBLE_PLAYBOOK_PATH` | Playbook relative to `ANSIBLE_PROJECT_DIR` | `site.yml` |
| `ANSIBLE_PRIVATE_KEY_PATH` | Optional SSH key if not set per host in `hosts.ini` | `""` |
| `PROVIDER_TOOL_SERVICE_TYPE` | Kubernetes Service type for Jenkins & Argo CD (`NodePort` recommended when backend runs on VM) | `NodePort` |
| `PROVIDER_TOOL_HOST` | Override VM/node IP for `NodePort` URLs (auto-detects K8s node InternalIP if empty) | `""` |
| `BOOTSTRAP_OUTPUT_DIR` | Directory where `site.yml` fetches per-subscription bootstrap JSON | `/tmp/devforge-bootstrap` |

## 3. Automated Per-Subscription `extravars`

When a customer clicks **Subscribe & Provision Workspace**, `backend/app/services/ansible_service.py` isolates each tenant by passing unique namespaces and release names:

- `subscription_id`: `sub-...`
- `namespace`: `tenant-sub-...`
- `sonar_namespace`: `tenant-sub-...-sonar`
- `nexus_namespace`: `tenant-sub-...-nexus`
- `harbor_namespace`: `tenant-sub-...-harbor`
- `jenkins_namespace`: `tenant-sub-...-jenkins`
- `argocd_namespace`: `tenant-sub-...-argocd`
- `harbor_project`: `ci-sub-...`
- `install_argocd`: `true`
- `bootstrap_output_path`: `/tmp/devforge-bootstrap/sub-....json`

## 4. Storage & CloudNativePG Behavior

- `storage_class: ""` in `ansible-automation/config.yml` uses your cluster's default `StorageClass` (**Longhorn**).
- `site.yml` checks `kubectl get crd clusters.postgresql.cnpg.io` before installing the CloudNativePG operator so multiple subscriptions do not collide on the cluster-scoped operator.

## 5. Post-Installation Bootstrap & Security Scrubbing

`scripts/bootstrap.py export` mints a Jenkins API token for the tenant admin and an Argo CD `cicd-automation` bearer token (`role:admin`), exports all tool URLs and tokens to `bootstrap_output_path`, and `backend/app/services/bootstrap_service.py`:
1. Validates live HTTP reachability to Jenkins (`/api/json`) and Argo CD (`/api/version`).
2. Encrypts all tool tokens into the database secret store (`EncryptedSecret`).
3. Overwrites the plaintext tokens inside `bootstrap_output_path` on disk before marking the subscription `ACTIVE`.
