import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { toast } from '@/components/ui/toast';
import { api, enc, pq } from '@/lib/api';
import type { DispatcherModels, DispatcherSession, Llm, ModelCatalog, Preset, Project, ProjectsResponse, Provider, ProviderCli, Session, Template } from '@/lib/types';
import { DISPATCHER, useUi } from '@/store';

export const useProjectsQuery = () => useQuery({ queryKey: ['projects'], queryFn: () => api<ProjectsResponse>('GET', '/api/projects') });

export function useProject(): Project | undefined {
  const { data } = useProjectsQuery();
  const id = useUi((s) => s.project);
  const setProject = useUi((s) => s.setProject);
  const found = data?.projects.find((p) => p.id === id);
  useEffect(() => {
    if (data && !found && id !== (data.projects[0]?.id ?? '')) setProject(data.projects[0]?.id ?? '');
  }, [data, found, id, setProject]);
  return found;
}

export function useSelectedMember() {
  const project = useProject();
  const sel = useUi((s) => s.sel);
  const member = sel === DISPATCHER ? undefined : project?.instances.find((i) => i.key === sel);
  return { project, sel, member, isDispatcher: sel === DISPATCHER };
}

export const useCatalog = (type: string | undefined) =>
  useQuery({
    queryKey: ['models', type],
    queryFn: async () => {
      const res = await api<ModelCatalog>('GET', `/api/models?type=${enc(type ?? '')}`);
      if (res.models.length > 0) return res;
      return api<ModelCatalog>('GET', `/api/models?type=${enc(type ?? '')}&refresh=1`);
    },
    enabled: Boolean(type),
    staleTime: (query) => ((query.state.data?.models?.length ?? 0) > 0 ? Infinity : 0),
    retry: 3,
    retryDelay: 30_000,
  });

export function useRefreshCatalog(type: string | undefined) {
  const qc = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(async () => {
    if (!type || refreshing) return;
    setRefreshing(true);
    try {
      const fresh = await api<ModelCatalog>('GET', `/api/models?type=${enc(type)}&refresh=1`);
      qc.setQueryData(['models', type], fresh);
      qc.removeQueries({ queryKey: ['effort', type] });
      toast(fresh.models.length ? `已刷新模型列表（${fresh.models.length} 个）` : '未探测到可用模型');
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setRefreshing(false);
    }
  }, [qc, refreshing, type]);
  return { refresh, refreshing };
}

export const useDispatcherModels = (project: string, enabled = true) =>
  useQuery({ queryKey: ['dispatcher-models', project], queryFn: () => api<DispatcherModels>('GET', `/api/dispatcher/models${pq(project)}`), enabled: enabled && Boolean(project) });

export const useInstanceTypes = () => useQuery({ queryKey: ['instance-types'], queryFn: async () => (await api<{ types: string[] }>('GET', '/api/instances')).types, staleTime: Infinity });

export const useDirs = (project: string, enabled: boolean) =>
  useQuery({ queryKey: ['dirs', project], queryFn: async () => (await api<{ dirs: string[] }>('GET', `/api/projects/${enc(project)}/dirs`)).dirs, enabled, staleTime: 0 });

export const useExecutorSessions = (key: string, enabled = true) =>
  useQuery({ queryKey: ['sessions', key], queryFn: async () => (await api<{ sessions: Session[] }>('GET', `/api/agents/${enc(key)}/sessions`)).sessions, enabled, gcTime: 0 });

export const useDispatcherSessions = (project: string, enabled = true) =>
  useQuery({ queryKey: ['dispatcher-sessions', project], queryFn: async () => (await api<{ sessions: DispatcherSession[] }>('GET', `/api/dispatcher/sessions${pq(project)}`)).sessions, enabled, gcTime: 0 });

export const useProbeSessions = (project: string, type: string, dir: string, enabled: boolean) =>
  useQuery({
    queryKey: ['probe-sessions', project, type, dir],
    queryFn: async () => (await api<{ sessions: Session[] }>('GET', `/api/projects/${enc(project)}/sessions?type=${enc(type)}&dir=${enc(dir)}`)).sessions,
    enabled: enabled && Boolean(type),
    retry: false,
    staleTime: 60_000,
  });

export const useLlms = () => useQuery({ queryKey: ['llms'], queryFn: async () => (await api<{ providers: Llm[] }>('GET', '/api/dispatcher/llms')).providers });

export const useProviders = (enabled = true) => useQuery({ queryKey: ['providers'], queryFn: () => api<{ providers: Provider[]; clis: ProviderCli[] }>('GET', '/api/providers'), enabled });
export function useProviderName() {
  const list = useProviders().data?.providers ?? [];
  return (id: string) => list.find((p) => p.id === id)?.name ?? id;
}
export const useTemplates = (enabled = true) => useQuery({ queryKey: ['templates'], queryFn: async () => (await api<{ templates: Template[] }>('GET', '/api/templates')).templates, enabled });
export const usePresets = (enabled = true) => useQuery({ queryKey: ['presets'], queryFn: async () => (await api<{ presets: Preset[] }>('GET', '/api/presets')).presets, enabled });

export const useModelEffort = (type: string | undefined, model: string, provider = '', providerModel = '', enabled = true) =>
  useQuery({
    queryKey: ['effort', type, model, provider, providerModel],
    queryFn: () => api<ModelCatalog['effort']>('GET', `/api/effort?type=${enc(type ?? '')}&model=${enc(model)}${provider ? `&provider=${enc(provider)}&providerModel=${enc(providerModel)}` : ''}`),
    enabled: enabled && Boolean(type) && (Boolean(model) || Boolean(provider)),
    staleTime: (query) => ((query.state.data?.options?.length ?? 0) > 0 ? Infinity : 0),
    retry: 1,
  });

export interface SpecsStatus {
  found: boolean;
  built: boolean;
  setUp: boolean;
  running: boolean;
  version: string | null;
  url: string;
  coreProjectId: number | null;
}

export const useSpecsStatus = (enabled: boolean, project: string) =>
  useQuery({
    queryKey: ['specs', project],
    queryFn: () => api<SpecsStatus>('GET', `/api/specs?project=${enc(project)}`),
    enabled,
    refetchInterval: (q) => (q.state.data?.running && (q.state.data.coreProjectId != null || !project) ? false : 4000),
  });
