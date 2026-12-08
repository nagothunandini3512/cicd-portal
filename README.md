# DevForge Multi-Tenant CI/CD & GitOps SaaS Platform

Multi-tenant CI/CD & GitOps SaaS platform pairing the React + TypeScript CI Pipeline Studio & Argo CD GitOps workspace with a FastAPI control plane, PostgreSQL persistence, Redis + Celery asynchronous workers, and `ansible-runner` provisioning using your integrated `ansible-automation/` suite (**CloudNativePG**, **SonarQube**, **Sonatype Nexus**, **Harbor**, **Argo CD**, and **Jenkins**).

---

## Direct-on-VM Installation & Prerequisites (Recommended)

Follow these steps to run the entire SaaS platform directly on your VM alongside your existing Kubernetes + Helm + Longhorn cluster.

### 1. System & Cluster Prerequisites on Your VM

Verify your existing Kubernetes prerequisites first:
```bash
kubectl cluster-info
helm version
kubectl get storageclass   # Ensure Longhorn is present and marked (default)
```

Install the control-plane OS prerequisites (Ubuntu/Debian example):
```bash
sudo apt-get update
sudo apt-get install -y \
  git curl ca-certificates build-essential \
  python3 python3-venv python3-pip \
  postgresql postgresql-contrib \
  redis-server \
  openssh-client sshpass
```

Install **Node.js 22 LTS** (required for building/serving the React frontend):
```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v   # Should be >= v20 / v22
```

Ensure PostgreSQL and Redis are running and enabled:
```bash
sudo systemctl enable --now postgresql redis-server
```

---

### 2. Create the PostgreSQL Database & User

```bash
sudo -u postgres psql <<'SQL'
CREATE USER cicd_user WITH PASSWORD 'CHANGE_ME_DB_PASSWORD';
CREATE DATABASE cicd_saas OWNER cicd_user;
SQL
```

---

### 3. Configure Backend Environment & Run Migrations

1. Copy `backend/.env.example` to `backend/.env`:
   ```bash
   cp backend/.env.example backend/.env
   ```
2. Generate strong secrets for `JWT_SECRET_KEY` and `SECRET_ENCRYPTION_KEY`:
   ```bash
   python3 -c "import secrets; print('JWT_SECRET_KEY=' + secrets.token_urlsafe(48))"
   ```
   After creating the virtualenv below, generate the Fernet encryption key:
   ```bash
   python3 -c "from cryptography.fernet import Fernet; print('SECRET_ENCRYPTION_KEY=' + Fernet.generate_key().decode())"
   ```
3. Edit `backend/.env`:
   - Set `DATABASE_URL=postgresql+psycopg2://cicd_user:CHANGE_ME_DB_PASSWORD@127.0.0.1:5432/cicd_saas`
   - Paste your `JWT_SECRET_KEY` and `SECRET_ENCRYPTION_KEY`
   - Update `CORS_ORIGINS`, `PUBLIC_BASE_URL`, and `FRONTEND_URL` if accessing your VM by its LAN/VPN IP instead of `localhost` (for example `http://10.20.0.15:3000`).
   - Confirm Ansible paths:
     ```ini
     ANSIBLE_PROJECT_DIR=../ansible-automation
     ANSIBLE_INVENTORY_PATH=../ansible-automation/inventory/hosts.ini
     ANSIBLE_PLAYBOOK_PATH=site.yml
     BOOTSTRAP_OUTPUT_DIR=/tmp/devforge-bootstrap
     PROVIDER_TOOL_SERVICE_TYPE=NodePort
     ```
4. Create the Python virtual environment, install all Python & Ansible dependencies (`fastapi`, `celery`, `ansible-core`, `ansible-runner`, `requests`), and apply database migrations:
   ```bash
   cd backend
   python3 -m venv .venv
   source .venv/bin/activate
   pip install --upgrade pip
   pip install -r requirements.txt
   alembic upgrade head
   cd ..
   ```

---

### 4. Configure Ansible Inventory (`ansible-automation/inventory/hosts.ini`)

- **If running the backend on the same VM where `kubectl` and `helm` are configured**, the default file already works as-is:
  ```ini
  [k8s_control]
  k8s-control-01 ansible_connection=local
  ```
- **If targeting a separate Kubernetes control VM over your VPN via SSH**, edit `ansible-automation/inventory/hosts.ini`:
  ```ini
  [k8s_control]
  k8s-control-01 ansible_host=10.x.x.x ansible_user=ubuntu ansible_ssh_private_key_file=/path/to/id_ed25519
  ```
  Verify Ansible connectivity before starting the app:
  ```bash
  source backend/.venv/bin/activate
  ansible -i ansible-automation/inventory/hosts.ini k8s_control -m command -a "kubectl cluster-info"
  ```

---

### 5. Build Frontend & Start All Services on Your VM

Install Node packages and build the frontend:
```bash
npm install
npm run build
```

Run the 4 processes in separate terminals, `tmux`, or `systemd` services:

1. **FastAPI Control Plane (port `8000`):**
   ```bash
   cd backend
   source .venv/bin/activate
   uvicorn app.main:app --host 0.0.0.0 --port 8000
   ```
2. **Celery Provisioning Worker (runs `ansible-runner` -> `site.yml` on Subscribe):**
   ```bash
   cd backend
   source .venv/bin/activate
   celery -A app.workers.celery_app worker -Q provisioning -c 2 --loglevel=info
   ```
3. **Celery Pipeline & Webhook Worker:**
   ```bash
   cd backend
   source .venv/bin/activate
   celery -A app.workers.celery_app worker -Q pipelines,webhooks -c 4 --loglevel=info
   ```
4. **Frontend App Server (port `3000`, proxying `/api/*` to FastAPI on `127.0.0.1:8000`):**
   ```bash
   NODE_ENV=production BACKEND_URL=http://127.0.0.1:8000 npm start
   ```

Open **`http://<your-vm-ip>:3000`**, register an account, and click **Subscribe & Provision Workspace**. The provisioning worker executes `ansible-automation/site.yml`, installs CloudNativePG, SonarQube, Sonatype Nexus, Harbor, Argo CD, and Jenkins into tenant-isolated namespaces using Longhorn storage, verifies Jenkins & Argo CD API health, encrypts tool credentials, and unlocks your CI/CD + GitOps workspace.

---

## Optional Docker Compose Startup

If you prefer containers instead of native VM services, `docker-compose.yml` is also included (`cp .env.example .env && docker compose up --build -d`).

## Running Backend Tests

```bash
cd backend
source .venv/bin/activate
pytest -v
```

See [docs/ANSIBLE_INTEGRATION.md](docs/ANSIBLE_INTEGRATION.md) for full `extravars`, bootstrap JSON contract, and Argo CD configuration details.
