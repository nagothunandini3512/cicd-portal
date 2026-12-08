import React, { useState } from 'react';
import { Edit3, Plus, Server, Trash2, X } from 'lucide-react';
import { Layout } from '../components/Layout';
import { DataTable, DataTableColumn } from '../components/DataTable';
import { StatusBadge } from '../components/StatusBadge';
import { useApp } from '../context/AppContext';
import { InfrastructureItem } from '../types/cicd';
import { createId, formatRelativeTime, slugifyIdentifier } from '../utils/formatters';

export const InfrastructurePage: React.FC = () => {
  const { state, activeProject, upsertInfrastructure, deleteInfrastructure } = useApp();
  const [typeFilter, setTypeFilter] = useState<'All' | 'Kubernetes' | 'Docker' | 'VM'>('All');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<InfrastructureItem | null>(null);

  const [name, setName] = useState('');
  const [type, setType] = useState<InfrastructureItem['type']>('Kubernetes');
  const [environmentId, setEnvironmentId] = useState(state.environments[0]?.id || 'env_prod_us');
  const [connectorId, setConnectorId] = useState('conn_k8s_prod');
  const [clusterName, setClusterName] = useState('eks-us-east-prod-01');
  const [namespace, setNamespace] = useState('payments-prod');
  const [serviceAccount, setServiceAccount] = useState('payments-deployer-sa');
  const [executionEnvironment, setExecutionEnvironment] = useState('Kubernetes Pod (Managed)');
  const [cpuRequest, setCpuRequest] = useState('500m');
  const [cpuLimit, setCpuLimit] = useState('2000m');
  const [memoryRequest, setMemoryRequest] = useState('1024Mi');
  const [memoryLimit, setMemoryLimit] = useState('4096Mi');
  const [dockerHost, setDockerHost] = useState('tcp://buildkit-01.acme-internal.io:2376');
  const [vmHostPool, setVmHostPool] = useState('10.42.18.10, 10.42.18.11');
  const [sshUser, setSshUser] = useState('deploy-agent');

  const openModal = (item?: InfrastructureItem) => {
    if (item) {
      setEditing(item);
      setName(item.name);
      setType(item.type);
      setEnvironmentId(item.environmentId);
      setConnectorId(item.connectorId);
      setClusterName(item.config.clusterName || '');
      setNamespace(item.config.namespace || '');
      setServiceAccount(item.config.serviceAccount || '');
      setExecutionEnvironment(item.config.executionEnvironment || '');
      setCpuRequest(item.config.cpuRequest || '500m');
      setCpuLimit(item.config.cpuLimit || '2000m');
      setMemoryRequest(item.config.memoryRequest || '1024Mi');
      setMemoryLimit(item.config.memoryLimit || '4096Mi');
      setDockerHost(item.config.dockerHost || '');
      setVmHostPool(item.config.vmHostPool || '');
      setSshUser(item.config.sshUser || 'deploy-agent');
    } else {
      setEditing(null);
      setName('');
      setType('Kubernetes');
    }
    setModalOpen(true);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    upsertInfrastructure({
      id: editing?.id || createId('infra'),
      name: name.trim(),
      identifier: editing?.identifier || slugifyIdentifier(name),
      type,
      environmentId,
      connectorId,
      status: 'Healthy',
      updatedAt: new Date().toISOString(),
      config:
        type === 'Kubernetes'
          ? {
              clusterName,
              namespace,
              serviceAccount,
              executionEnvironment,
              cpuRequest,
              cpuLimit,
              memoryRequest,
              memoryLimit,
            }
          : type === 'Docker'
          ? { dockerHost, dockerTlsVerify: true, executionEnvironment: 'Docker Engine 26.1' }
          : { vmHostPool, sshUser, sshPort: '22', executionEnvironment: 'Ubuntu 24.04 LTS' },
    });
    setModalOpen(false);
  };

  const filtered = state.infrastructures.filter(
    (i) => typeFilter === 'All' || i.type === typeFilter
  );

  const columns: DataTableColumn<InfrastructureItem>[] = [
    {
      key: 'name',
      header: 'Infrastructure Name',
      render: (i) => (
        <div>
          <div className="font-semibold text-[#0C3346] flex items-center gap-1.5">
            <Server className="w-3.5 h-3.5 text-[#0C3346]" />
            <span>{i.name}</span>
          </div>
          <div className="text-[11px] font-mono text-[#64748B]">{i.identifier}</div>
        </div>
      ),
    },
    { key: 'type', header: 'Type', render: (i) => i.type },
    {
      key: 'env',
      header: 'Environment',
      render: (i) =>
        state.environments.find((e) => e.id === i.environmentId)?.name || i.environmentId,
    },
    {
      key: 'target',
      header: 'Cluster / Host / Namespace',
      render: (i) => (
        <span className="font-mono text-xs text-[#475569]">
          {i.type === 'Kubernetes'
            ? `${i.config.clusterName} / ${i.config.namespace}`
            : i.type === 'Docker'
            ? i.config.dockerHost
            : i.config.vmHostPool}
        </span>
      ),
    },
    {
      key: 'resources',
      header: 'Limits',
      render: (i) => (
        <span className="font-mono text-xs text-[#64748B]">
          {i.type === 'Kubernetes'
            ? `${i.config.cpuLimit} CPU · ${i.config.memoryLimit}`
            : i.config.executionEnvironment}
        </span>
      ),
    },
    { key: 'status', header: 'Health', render: (i) => <StatusBadge status={i.status} /> },
    {
      key: 'updated',
      header: 'Updated',
      align: 'right',
      render: (i) => (
        <span className="text-[#64748B] tabular-nums">{formatRelativeTime(i.updatedAt)}</span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (i) => (
        <div className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            onClick={() => openModal(i)}
            className="p-1.5 rounded text-[#64748B] hover:text-[#0C3346] hover:bg-[#EDF2F7]"
          >
            <Edit3 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => deleteInfrastructure(i.id)}
            className="p-1.5 rounded text-[#64748B] hover:text-rose-700 hover:bg-[#EDF2F7]"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ),
    },
  ];

  return (
    <Layout
      breadcrumbs={[
        { label: activeProject.orgName, to: '/' },
        { label: activeProject.name, to: '/' },
        { label: 'Infrastructure' },
      ]}
      headerActions={
        <button
          type="button"
          onClick={() => openModal()}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add Infrastructure</span>
        </button>
      }
    >
      <div className="space-y-5">
        <div>
          <h1 className="text-xl font-bold text-[#0C3346] tracking-tight">Infrastructure Definitions</h1>
          <p className="text-xs text-[#64748B] mt-0.5">
            Configure Kubernetes clusters, Docker BuildKit pools, and VM deployment targets.
          </p>
        </div>

        <div className="flex items-center rounded-md bg-white border border-[#CBD5E1] p-0.5 w-fit">
          {(['All', 'Kubernetes', 'Docker', 'VM'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTypeFilter(t)}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                typeFilter === t ? 'bg-[#0C3346] text-white' : 'text-[#64748B] hover:text-[#0C3346]'
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        <DataTable data={filtered} columns={columns} rowKey={(i) => i.id} onRowClick={openModal} />
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleSave}
            className="w-full max-w-2xl rounded-xl border border-[#CBD5E1] bg-white overflow-hidden flex flex-col max-h-[90vh]"
          >
            <div className="px-6 py-4 border-b border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0C3346]">
                {editing ? 'Edit Infrastructure' : 'Configure Infrastructure'}
              </h2>
              <button type="button" onClick={() => setModalOpen(false)} className="text-[#64748B] hover:text-[#0C3346]">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">Name *</label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">Infrastructure Type</label>
                  <select
                    value={type}
                    onChange={(e) => setType(e.target.value as any)}
                    className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  >
                    <option value="Kubernetes">Kubernetes Infrastructure</option>
                    <option value="Docker">Docker Infrastructure</option>
                    <option value="VM">VM Infrastructure</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-[#0F2433] mb-1">Environment</label>
                  <select
                    value={environmentId}
                    onChange={(e) => setEnvironmentId(e.target.value)}
                    className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                  >
                    {state.environments.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {type === 'Kubernetes' && (
                <div className="space-y-3 p-4 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-[#0F2433] mb-1">Kubernetes Connector</label>
                      <select
                        value={connectorId}
                        onChange={(e) => setConnectorId(e.target.value)}
                        className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                      >
                        {state.connectors
                          .filter((c) => c.type === 'Kubernetes')
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-[#0F2433] mb-1">Cluster</label>
                      <select
                        value={clusterName}
                        onChange={(e) => setClusterName(e.target.value)}
                        className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                      >
                        <option value="eks-us-east-prod-01">eks-us-east-prod-01</option>
                        <option value="eks-us-east-stage-01">eks-us-east-stage-01</option>
                        <option value="eks-us-east-build-02">eks-us-east-build-02</option>
                        <option value="gke-eu-west-prod-01">gke-eu-west-prod-01</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs text-[#0F2433] mb-1">Namespace</label>
                      <input
                        type="text"
                        value={namespace}
                        onChange={(e) => setNamespace(e.target.value)}
                        className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#0F2433] mb-1">Service Account</label>
                      <input
                        type="text"
                        value={serviceAccount}
                        onChange={(e) => setServiceAccount(e.target.value)}
                        className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346] font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#0F2433] mb-1">Execution Environment</label>
                      <select
                        value={executionEnvironment}
                        onChange={(e) => setExecutionEnvironment(e.target.value)}
                        className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs text-[#0C3346]"
                      >
                        <option value="Kubernetes Pod (Managed)">Kubernetes Pod (Managed)</option>
                        <option value="Kubernetes Build Pod (DinD)">Kubernetes Build Pod (DinD)</option>
                        <option value="Ephemeral Spot Node Pool">Ephemeral Spot Node Pool</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-4 gap-2.5 pt-1">
                    <div>
                      <label className="block text-[11px] text-[#64748B] mb-1">CPU Request</label>
                      <input
                        type="text"
                        value={cpuRequest}
                        onChange={(e) => setCpuRequest(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#64748B] mb-1">CPU Limit</label>
                      <input
                        type="text"
                        value={cpuLimit}
                        onChange={(e) => setCpuLimit(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#64748B] mb-1">Mem Request</label>
                      <input
                        type="text"
                        value={memoryRequest}
                        onChange={(e) => setMemoryRequest(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#64748B] mb-1">Mem Limit</label>
                      <input
                        type="text"
                        value={memoryLimit}
                        onChange={(e) => setMemoryLimit(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
                      />
                    </div>
                  </div>
                </div>
              )}

              {type === 'Docker' && (
                <div className="p-4 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
                  <label className="block text-xs text-[#0F2433] mb-1">Docker Engine Host URI</label>
                  <input
                    type="text"
                    value={dockerHost}
                    onChange={(e) => setDockerHost(e.target.value)}
                    className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
                  />
                </div>
              )}

              {type === 'VM' && (
                <div className="grid grid-cols-2 gap-3 p-4 rounded-lg border border-[#CBD5E1] bg-[#F4F7FA]">
                  <div>
                    <label className="block text-xs text-[#0F2433] mb-1">VM Host Pool IPs</label>
                    <input
                      type="text"
                      value={vmHostPool}
                      onChange={(e) => setVmHostPool(e.target.value)}
                      className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#0F2433] mb-1">SSH User</label>
                    <input
                      type="text"
                      value={sshUser}
                      onChange={(e) => setSshUser(e.target.value)}
                      className="w-full px-3 py-2 rounded bg-[#F4F7FA] border border-[#CBD5E1] text-xs font-mono text-[#0C3346]"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="px-6 py-3.5 border-t border-[#CBD5E1] bg-[#F8FAFC] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-3.5 py-2 rounded-md border border-[#CBD5E1] text-xs text-[#0F2433]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-md bg-[#0C3346] hover:bg-[#134760] text-xs font-semibold text-white cursor-pointer"
              >
                Save Infrastructure
              </button>
            </div>
          </form>
        </div>
      )}
    </Layout>
  );
};
