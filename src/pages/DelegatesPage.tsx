import React, { useState } from 'react';
import { Copy, Cpu, Plus, X } from 'lucide-react';
import { Layout } from '../components/Layout';
import { DataTable, DataTableColumn } from '../components/DataTable';
import { StatusBadge } from '../components/StatusBadge';
import { useApp } from '../context/AppContext';
import { DelegateItem } from '../types/cicd';

export const DelegatesPage: React.FC = () => {
  const { state, activeProject, addToast } = useApp();
  const [installModal, setInstallModal] = useState(false);
  const [installType, setInstallType] = useState<'Helm' | 'Kubernetes' | 'Docker'>('Helm');
  const [delegateName, setDelegateName] = useState('eks-runner-delegate');

  const columns: DataTableColumn<DelegateItem>[] = [
    {
      key: 'name',
      header: 'Delegate Name',
      render: (d) => (
        <div>
          <div className="font-semibold text-[#0C3346] flex items-center gap-1.5">
            <Cpu className="w-3.5 h-3.5 text-[#0C3346]" />
            <span>{d.name}</span>
          </div>
          <div className="text-[11px] font-mono text-[#64748B]">{d.hostname}</div>
        </div>
      ),
    },
    { key: 'type', header: 'Type', render: (d) => d.type },
    {
      key: 'status',
      header: 'Status',
      render: (d) => <StatusBadge status={d.status} />,
    },
    {
      key: 'tags',
      header: 'Selector Tags',
      render: (d) => (
        <span className="font-mono text-xs text-[#475569]">{d.tags.join(', ')}</span>
      ),
    },
    {
      key: 'resources',
      header: 'CPU / Mem',
      align: 'right',
      render: (d) => (
        <span className="font-mono tabular-nums text-xs">
          {d.cpuUsage}% / {d.memoryUsage}%
        </span>
      ),
    },
    {
      key: 'tasks',
      header: 'Active Tasks',
      align: 'right',
      render: (d) => <span className="font-mono tabular-nums">{d.runningTasks}</span>,
    },
    {
      key: 'heartbeat',
      header: 'Last Heartbeat',
      align: 'right',
      render: (d) => <span className="text-[#64748B] tabular-nums">{d.lastHeartbeat}</span>,
    },
  ];

  const installCommand =
    installType === 'Helm'
      ? `helm repo add harness-delegate https://app.harness.io/storage/harness-download/delegate-helm-chart/\nhelm upgrade -i ${delegateName} harness-delegate/harness-delegate-ng \\\n  --namespace harness-delegate-ng --create-namespace \\\n  --set delegateName=${delegateName} \\\n  --set accountId=acme_cloud_org`
      : installType === 'Docker'
      ? `docker run -d --restart unless-stopped --name ${delegateName} \\\n  -e DELEGATE_NAME=${delegateName} \\\n  -e ACCOUNT_ID=acme_cloud_org \\\n  harness/delegate:24.11.84201`
      : `kubectl apply -f https://app.harness.io/manifests/delegate-${delegateName}.yaml`;

  return (
    <Layout
      breadcrumbs={[
        { label: activeProject.orgName, to: '/' },
        { label: activeProject.name, to: '/' },
        { label: 'Delegates / Agents' },
      ]}
      headerActions={
        <button
          type="button"
          onClick={() => setInstallModal(true)}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Delegate</span>
        </button>
      }
    >
      <div className="space-y-5">
        <div>
          <h1 className="text-xl font-bold text-[#0C3346] tracking-tight">Delegates & Build Agents</h1>
          <p className="text-xs text-[#64748B] mt-0.5">
            Monitor distributed runner agents executing CI/CD steps inside your VPCs and Kubernetes clusters.
          </p>
        </div>

        <DataTable data={state.delegates} columns={columns} rowKey={(d) => d.id} />
      </div>

      {installModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-xl rounded-xl border border-[#CBD5E1] bg-white overflow-hidden">
            <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0C3346]">Install New Delegate</h2>
              <button
                type="button"
                onClick={() => setInstallModal(false)}
                className="text-[#64748B] hover:text-[#0C3346]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">Delegate Name</label>
                  <input
                    type="text"
                    value={delegateName}
                    onChange={(e) => setDelegateName(e.target.value)}
                    className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">Installation Method</label>
                  <select
                    value={installType}
                    onChange={(e) => setInstallType(e.target.value as any)}
                    className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  >
                    <option value="Helm">Helm Chart</option>
                    <option value="Kubernetes">Kubernetes Manifest</option>
                    <option value="Docker">Docker Container</option>
                  </select>
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs text-[#0F2433]">Run in your cluster or host</span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(installCommand);
                      addToast({ type: 'success', title: 'Install Command Copied' });
                    }}
                    className="inline-flex items-center gap-1 text-xs text-[#0C3346] hover:underline"
                  >
                    <Copy className="w-3 h-3" />
                    <span>Copy</span>
                  </button>
                </div>
                <pre className="p-3.5 rounded bg-[#082433] border border-[#16445B] text-xs font-mono text-emerald-300 overflow-x-auto">
                  {installCommand}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
};
