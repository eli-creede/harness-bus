import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import {
  useCatalog,
  useCliTypes,
  useModelEffort,
  useProviders,
  useRefreshCatalog,
  useRoles,
  useThreadSessions,
} from '@/hooks/queries';
import { useDraft } from '@/hooks/useDraft';
import { api, enc } from '@/lib/api';
import { effortOptions, modelLabel, modelName, when } from '@/lib/format';
import type { Session, ThreadItem } from '@/lib/types';
import { useUi } from '@/store';
import { DraftActions } from './parts';
import { RuntimeFields } from './RuntimeFields';
import { SessionsSection } from './SessionList';

const activeSession = (t: ThreadItem, sessions: Session[]) =>
  sessions.find((s) => s.active)?.sessionId ?? t.sessionId ?? sessions[0]?.sessionId ?? null;

export function ExecutorSettings({ t }: { t: ThreadItem }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { select, setDrawer, reloadConversation, setViewing } = useUi.getState();
  const viewing = useUi((s) => s.viewing[t.key]);
  const types = useCliTypes();
  const { data: sessions, error: sessionsError } = useThreadSessions(t.key);
  const { data: roles = [] } = useRoles();
  const providers = useProviders().data?.providers ?? [];

  const [probing, setProbing] = useState(false);

  const savedBase = {
    type: t.type,
    role: t.role ?? '',
    model: t.model ?? t.preferModel ?? '',
    effort: t.effort ?? '',
    provider: t.provider?.id ?? '',
    providerModel: t.provider?.model ?? '',
  };
  const draft = useDraft(`draft:thread:${t.key}`, savedBase);
  const v = draft.values;
  const activeType = v.type || t.type;
  const { data: catalog, isFetching: modelsFetching } = useCatalog(activeType);
  const { refresh: refreshModels, refreshing: modelsRefreshing } = useRefreshCatalog(activeType);
  let current = v.type === t.type ? (t.model ?? t.preferModel ?? '') : '';
  if (current === catalog?.default) current = '';
  const saved = { ...savedBase, model: current };

  const chosenModel = v.provider ? '' : v.model;
  const lazy = Boolean(chosenModel || v.provider);
  const probeKey = `${v.type}|${chosenModel}|${v.provider}|${v.providerModel}`;
  const [probed, setProbed] = useState('');
  const modelEffort = useModelEffort(activeType, chosenModel, v.provider, v.providerModel, probed === probeKey);
  const effortSource = lazy ? modelEffort.data : catalog?.effort;

  const options = [
    { value: '', label: catalog?.default ? `默认（${modelName(catalog, catalog.default)}）` : '默认' },
    ...(catalog?.models ?? []).map((x) => ({ value: x.value, label: modelLabel(x.value, x.name) })),
  ];
  if (current && !options.some((o) => o.value === current)) {
    options.push({ value: current, label: modelName(catalog, current) ?? current });
  }

  const refreshAll = async () => {
    await qc.invalidateQueries({ queryKey: ['threads'] });
    await qc.invalidateQueries({ queryKey: ['sessions', t.key] });
    reloadConversation();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const patch: Record<string, unknown> = {};
    if (v.type !== t.type) patch.type = v.type;
    if (v.role !== (t.role ?? '')) patch.role = v.role || null;
    if (v.model !== current) patch.model = v.model || null;
    if (v.effort !== saved.effort) patch.effort = v.effort || null;
    if (v.provider !== saved.provider || (v.provider && v.providerModel !== saved.providerModel)) {
      patch.provider = v.provider ? { id: v.provider, model: v.providerModel || providers.find((p) => p.id === v.provider)?.models[0] } : null;
    }
    try {
      await api('PATCH', `/api/threads/${enc(t.key)}`, patch);
      draft.clear();
      toast('已更新工作线配置');
      await qc.invalidateQueries({ queryKey: ['threads'] });
      if (patch.type !== undefined) reloadConversation();
    } catch (err) {
      toast((err as Error).message);
    }
  };

  const base = `/api/threads/${enc(t.key)}`;
  const active = sessions ? activeSession(t, sessions) : null;

  const runProbe = async () => {
    setProbing(true);
    try {
      const r = await api<{ ok: boolean; ms: number; reply?: string; error?: string }>('POST', `${base}/probe`, {});
      if (r.ok) toast(`预检通过（${(r.ms / 1000).toFixed(1)} 秒）：${r.reply || 'OK'}`);
      else toast(`预检未通过：${r.error || '未知错误'}`);
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setProbing(false);
      await qc.invalidateQueries({ queryKey: ['threads'] });
    }
  };

  const remove = async () => {
    if (
      !(await confirm({
        title: `清理工作线「${t.topic || t.id}」？`,
        description: '将停止其进程并从左侧目录树移除，历史转录日志保留在本地磁盘。',
        confirmText: '清理',
        danger: true,
      }))
    ) {
      return;
    }
    try {
      await api('DELETE', `/api/threads/${enc(t.key)}`);
      setDrawer(false);
      select('');
      await qc.invalidateQueries({ queryKey: ['threads'] });
    } catch (err) {
      toast((err as Error).message);
    }
  };

  return (
    <>
      <form onSubmit={submit} className="grid gap-2">
        <Field label="目录">
          <div className="truncate text-[12px] text-ink-2" title={t.cwd}>
            {t.cwd}
          </div>
        </Field>
        <Field label="CLI">
          <Select
            value={v.type}
            disabled={t.busy}
            onChange={(x) => {
              const keepProv =
                Boolean(v.provider) &&
                providers.find((p) => p.id === v.provider)?.support?.some((s) => s.type === x && s.supported && s.enabled);
              draft.set({
                type: x,
                model: '',
                effort: '',
                ...(keepProv ? {} : { provider: '', providerModel: '' }),
              });
            }}
            options={(types.length ? types : [t.type]).map((cli) => ({ value: cli, label: cli }))}
          />
        </Field>
        <Field label="角色">
          <Select
            value={v.role}
            onChange={(x) => draft.set({ role: x })}
            options={[{ value: '', label: '不指定角色' }, ...roles.map((r) => ({ value: r.id, label: `${r.name} (${r.id})` }))]}
          />
        </Field>
        <RuntimeFields
          type={v.type}
          providerId={v.provider}
          providerModel={v.providerModel}
          onProvider={(id, model) => draft.set({ provider: id, providerModel: model, effort: '' })}
          onProviderModel={(model) => draft.set({ providerModel: model, effort: '' })}
          effort={{
            value: v.effort,
            onChange: (x) => draft.set({ effort: x }),
            disabled: lazy && modelEffort.isFetching,
            onOpen: lazy ? () => setProbed(probeKey) : undefined,
            options: effortOptions(effortSource?.options, effortSource?.current, saved.effort),
          }}
          base={{
            value: v.model,
            options,
            onChange: (x) => draft.set({ model: x, effort: '' }),
            refreshing: modelsRefreshing || (modelsFetching && !(catalog?.models?.length)),
            onRefresh: () => {
              setProbed('');
              void refreshModels();
            },
          }}
        />
        <DraftActions dirty={draft.dirty} valid submitText="提交修改" onUndo={draft.undo} />
      </form>

      <SessionsSection
        busyKey={t.key}
        onNew={async () => {
          setViewing(t.key, null);
          const r = await api<{ queued?: boolean }>('POST', `${base}/sessions`, {});
          await refreshAll();
          return r?.queued ? '已排队：当前任务结束后新建会话' : '已新建干净会话';
        }}
        rows={sessions?.map((s) => ({
          key: s.sessionId,
          title: s.label || s.title || s.sessionId.slice(0, 8),
          sub: when(s.updatedAt),
          current: s.sessionId === active,
          viewing: s.sessionId === viewing,
          canReturn: s.sessionId === active && viewing != null,
        }))}
        error={sessionsError?.message}
        emptyText="还没有会话"
        onUse={async (id) => {
          if (id === active) {
            setViewing(t.key, null);
            return;
          }
          if (t.busy || t.waiting > 0) {
            setViewing(t.key, id);
            return;
          }
          setViewing(t.key, null);
          await api('POST', `${base}/use`, { sessionId: id });
          await refreshAll();
        }}
        onRename={async (id, label) => {
          await api('POST', `${base}/rename`, { sessionId: id, label });
          await refreshAll();
        }}
        onDelete={async (id) => {
          await api('DELETE', `${base}/sessions/${enc(id)}`);
          await refreshAll();
        }}
      />

      <div className="flex items-center justify-between border-t border-line pt-3.5">
        <Button size="sm" disabled={t.busy || draft.dirty || probing} onClick={() => void runProbe()}>
          {probing ? <Spinner /> : null}
          {probing ? '预检中…' : '快速预检'}
        </Button>
        <Button variant="linkDanger" onClick={() => void remove()}>
          清理此工作线
        </Button>
      </div>
    </>
  );
}
