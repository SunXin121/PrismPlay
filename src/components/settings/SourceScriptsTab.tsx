import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  Code2,
  Download,
  FileCode2,
  Loader2,
  Play,
  Plus,
  Power,
  RefreshCw,
  Save,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { useApp } from '@/store/appStore';
import type {
  SourceScriptHook,
  SourceScriptImportItem,
  SourceScriptRecord,
  SourceScriptTestResult,
} from '@/types';
import { SETTINGS_CARD_CLS, SETTINGS_INPUT_CLS, SETTINGS_LABEL_CLS } from './shared';

const ALL_HOOKS: Array<{ id: SourceScriptHook; label: string; desc: string }> = [
  { id: 'getSources', label: 'getSources', desc: '返回脚本提供的子视频源列表' },
  { id: 'search', label: 'search', desc: '按关键词分页搜索影片' },
  { id: 'recommend', label: 'recommend', desc: '高级推荐页瀑布流数据源' },
  { id: 'detail', label: 'detail', desc: '获取影片详情与播放列表' },
  { id: 'resolvePlayUrl', label: 'resolvePlayUrl', desc: '懒解析实际可播放流地址' },
];

interface ScriptDraft {
  id: string;
  key: string;
  name: string;
  description: string;
  enabled: boolean;
  version: string;
  code: string;
  configJson: string;
  createdAt: number;
  updatedAt: number;
  hooks: string[];
  isNew: boolean;
}

function buildDefaultPayload(
  hook: SourceScriptHook,
  params: {
    keyword: string;
    page: number;
    sourceId: string;
    itemId: string;
    playUrl: string;
    episodeIndex: number;
  }
): Record<string, unknown> {
  switch (hook) {
    case 'getSources':
      return {};
    case 'search':
      return {
        keyword: params.keyword || '流浪地球',
        page: Math.max(1, params.page || 1),
        ...(params.sourceId.trim() ? { sourceId: params.sourceId.trim() } : {}),
      };
    case 'recommend':
      return {
        page: Math.max(1, params.page || 1),
        ...(params.sourceId.trim() ? { sourceId: params.sourceId.trim() } : {}),
      };
    case 'detail':
      return {
        id: params.itemId || '1',
        ...(params.sourceId.trim() ? { sourceId: params.sourceId.trim() } : {}),
      };
    case 'resolvePlayUrl':
      return {
        playUrl: params.playUrl || 'https://example.com/watch/1',
        episodeIndex: Math.max(0, params.episodeIndex || 0),
        ...(params.sourceId.trim() ? { sourceId: params.sourceId.trim() } : {}),
      };
  }
}

function normalizeImportPayload(raw: unknown): SourceScriptImportItem[] {
  const arr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { scripts?: unknown }).scripts)
      ? (raw as { scripts: unknown[] }).scripts
      : raw && typeof raw === 'object'
        ? [raw]
        : [];
  const out: SourceScriptImportItem[] = [];
  for (const entry of arr) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const key = typeof obj.key === 'string' ? obj.key.trim() : '';
    const name = typeof obj.name === 'string' ? obj.name.trim() : key;
    const code = typeof obj.code === 'string' ? obj.code : '';
    if (!key || !code.trim()) continue;
    let config: Record<string, string> | undefined;
    if (obj.config && typeof obj.config === 'object' && !Array.isArray(obj.config)) {
      config = {};
      for (const [k, v] of Object.entries(obj.config as Record<string, unknown>)) {
        config[k] = typeof v === 'string' ? v : JSON.stringify(v);
      }
    } else if (typeof obj.configJson === 'string' && obj.configJson.trim()) {
      try {
        const parsed = JSON.parse(obj.configJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          config = {};
          for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
            config[k] = typeof v === 'string' ? v : JSON.stringify(v);
          }
        }
      } catch {
        // ignore invalid configJson in import
      }
    }
    out.push({
      key,
      name,
      description: typeof obj.description === 'string' ? obj.description : '',
      code,
      enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true,
      config,
    });
  }
  return out;
}

function triggerJsonDownload(filename: string, content: string) {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function logLineClass(line: string): string {
  const lower = line.toLowerCase();
  if (lower.includes('[error]')) return 'text-red-400';
  if (lower.includes('[warn]')) return 'text-amber-300';
  return 'text-emerald-300/90';
}

export const SourceScriptsTab: React.FC = () => {
  const { showToast, refreshSourceMeta } = useApp();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [scripts, setScripts] = useState<SourceScriptRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ScriptDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SourceScriptRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Multi-select batch state
  const [batchMode, setBatchMode] = useState(false);
  const [selectedBatchIds, setSelectedBatchIds] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);

  // Import modal state
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);

  // Debugger state
  const [debugHook, setDebugHook] = useState<SourceScriptHook>('getSources');
  const [quickKeyword, setQuickKeyword] = useState('流浪地球');
  const [quickPage, setQuickPage] = useState(1);
  const [quickSourceId, setQuickSourceId] = useState('');
  const [quickItemId, setQuickItemId] = useState('1');
  const [quickPlayUrl, setQuickPlayUrl] = useState('https://example.com/watch/1');
  const [quickEpisodeIndex, setQuickEpisodeIndex] = useState(0);
  const [payloadText, setPayloadText] = useState('{}');
  const [useRawPayload, setUseRawPayload] = useState(false);
  const [timeoutMs, setTimeoutMs] = useState(12000);
  const [runningTest, setRunningTest] = useState(false);
  const [testResult, setTestResult] = useState<SourceScriptTestResult | null>(null);

  const selectScriptRecord = useCallback((rec: SourceScriptRecord) => {
    setSelectedId(rec.id);
    setDraft({ ...rec, isNew: false });
    setTestResult(null);
  }, []);

  const loadScripts = useCallback(
    async (preferId?: string) => {
      if (!isTauriRuntime()) {
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const list = await api.scriptsList();
        setScripts(list);
        const targetId = preferId ?? selectedId;
        if (targetId) {
          const found = list.find((s) => s.id === targetId || s.key === targetId);
          if (found) {
            setSelectedId(found.id);
            setDraft({ ...found, isNew: false });
            return;
          }
        }
        if (list.length > 0 && !draft?.isNew) {
          setSelectedId(list[0].id);
          setDraft({ ...list[0], isNew: false });
        } else if (list.length === 0 && !draft?.isNew) {
          setSelectedId(null);
          setDraft(null);
        }
      } catch (e) {
        showToast(getErrorMessage(e, '加载脚本列表失败'), 'error');
      } finally {
        setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [showToast]
  );

  useEffect(() => {
    void loadScripts();
  }, [loadScripts]);

  const scriptIds = useMemo(() => scripts.map((s) => s.id), [scripts]);

  useEffect(() => {
    if (selectedBatchIds.size === 0) return;
    const valid = new Set(scriptIds);
    setSelectedBatchIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [scriptIds, selectedBatchIds.size]);

  const selectedBatchScripts = useMemo(
    () => scripts.filter((s) => selectedBatchIds.has(s.id)),
    [scripts, selectedBatchIds]
  );
  const allBatchSelected =
    scriptIds.length > 0 && scriptIds.every((id) => selectedBatchIds.has(id));

  const exitBatchMode = useCallback(() => {
    setBatchMode(false);
    setSelectedBatchIds(new Set());
  }, []);

  const toggleBatchId = useCallback((id: string) => {
    setSelectedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleToggleSelectAll = useCallback(() => {
    setSelectedBatchIds(allBatchSelected ? new Set() : new Set(scriptIds));
  }, [allBatchSelected, scriptIds]);

  const handleInvertSelection = useCallback(() => {
    setSelectedBatchIds((prev) => {
      const next = new Set<string>();
      for (const id of scriptIds) {
        if (!prev.has(id)) next.add(id);
      }
      return next;
    });
  }, [scriptIds]);

  const handleBatchSetEnabled = async (targetEnabled: boolean) => {
    if (selectedBatchScripts.length === 0) return;
    const toToggle = selectedBatchScripts.filter((s) => s.enabled !== targetEnabled);
    const alreadyIds = selectedBatchScripts
      .filter((s) => s.enabled === targetEnabled)
      .map((s) => s.id);
    const verb = targetEnabled ? '启用' : '停用';
    if (toToggle.length === 0) {
      setSelectedBatchIds(new Set());
      showToast(`所选 ${selectedBatchScripts.length} 个脚本已全部${verb}`, 'info');
      return;
    }
    setBatchBusy(true);
    const succeeded: string[] = [...alreadyIds];
    let toggledCount = 0;
    let failed = 0;
    try {
      for (const sc of toToggle) {
        try {
          await api.scriptsToggle(sc.id);
          succeeded.push(sc.id);
          toggledCount += 1;
        } catch {
          failed += 1;
        }
      }
      await loadScripts();
      await refreshSourceMeta();
      const okSet = new Set(succeeded);
      setSelectedBatchIds((prev) => new Set([...prev].filter((id) => !okSet.has(id))));
      const alreadyNote = alreadyIds.length > 0 ? `（${alreadyIds.length} 个原本已${verb}）` : '';
      showToast(
        `批量${verb}完成：已${verb} ${toggledCount} 个${alreadyNote}${failed > 0 ? `，失败 ${failed} 个` : ''}`,
        failed > 0 ? (toggledCount > 0 ? 'info' : 'error') : 'success'
      );
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchExport = async () => {
    const ids = selectedBatchScripts.map((s) => s.id);
    if (ids.length === 0) return;
    setBatchBusy(true);
    try {
      const json = await api.scriptsExport(ids);
      const filename = `prismplay-source-scripts-selected-${new Date().toISOString().slice(0, 10)}.json`;
      triggerJsonDownload(filename, json);
      showToast(`已导出 ${ids.length} 个脚本 JSON`, 'success');
    } catch (e) {
      showToast(getErrorMessage(e, '导出所选脚本失败'), 'error');
    } finally {
      setBatchBusy(false);
    }
  };

  const handleConfirmBatchDelete = async () => {
    const ids = selectedBatchScripts.map((s) => s.id);
    if (ids.length === 0) {
      setConfirmBatchDelete(false);
      return;
    }
    setBatchBusy(true);
    const succeeded: string[] = [];
    let failed = 0;
    try {
      for (const id of ids) {
        try {
          await api.scriptsDelete(id);
          succeeded.push(id);
        } catch {
          failed += 1;
        }
      }
      setConfirmBatchDelete(false);
      const okSet = new Set(succeeded);
      if (selectedId && okSet.has(selectedId)) {
        setSelectedId(null);
        setDraft(null);
      }
      await loadScripts();
      await refreshSourceMeta();
      setSelectedBatchIds((prev) => new Set([...prev].filter((id) => !okSet.has(id))));
      showToast(
        `批量删除完成：成功 ${succeeded.length} 个${failed > 0 ? `，失败 ${failed} 个` : ''}`,
        failed > 0 ? (succeeded.length > 0 ? 'info' : 'error') : 'success'
      );
    } finally {
      setBatchBusy(false);
    }
  };

  // Keep payloadText synchronized with quick form unless user chose raw mode
  useEffect(() => {
    if (useRawPayload) return;
    const built = buildDefaultPayload(debugHook, {
      keyword: quickKeyword,
      page: quickPage,
      sourceId: quickSourceId,
      itemId: quickItemId,
      playUrl: quickPlayUrl,
      episodeIndex: quickEpisodeIndex,
    });
    setPayloadText(JSON.stringify(built, null, 2));
  }, [
    useRawPayload,
    debugHook,
    quickKeyword,
    quickPage,
    quickSourceId,
    quickItemId,
    quickPlayUrl,
    quickEpisodeIndex,
  ]);

  const activeConfigError = useMemo(() => {
    if (!draft) return '';
    const trimmed = draft.configJson.trim();
    if (!trimmed) return '';
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return 'configJson 必须是 JSON 对象（如 {"baseUrl": "https://..."}）';
      }
      return '';
    } catch (err) {
      return `JSON 语法错误: ${err instanceof Error ? err.message : String(err)}`;
    }
  }, [draft]);

  const handleCreateNew = async () => {
    let template = '';
    try {
      template = await api.scriptsGetTemplate();
    } catch {
      template = `module.exports = {\n  async getSources(ctx) {\n    return [{ id: 'default', name: '示例源' }];\n  },\n  async search({ keyword, page = 1 }, ctx) {\n    return { results: [], page, pageCount: 1, total: 0 };\n  },\n};\n`;
    }
    const suffix = Math.floor(Date.now() % 10000);
    setSelectedId(null);
    setDraft({
      id: '',
      key: `custom_script_${suffix}`,
      name: `自定义脚本 ${suffix}`,
      description: '',
      enabled: true,
      version: '1.0.0',
      code: template,
      configJson: '{}',
      createdAt: 0,
      updatedAt: 0,
      hooks: [],
      isNew: true,
    });
    setTestResult(null);
  };

  const handleSave = async () => {
    if (!draft) return;
    if (!draft.key.trim()) {
      showToast('请填写唯一的脚本 key（仅建议字母、数字、下划线或短横线）', 'error');
      return;
    }
    if (!draft.name.trim()) {
      showToast('请填写脚本名称', 'error');
      return;
    }
    if (!draft.code.trim()) {
      showToast('脚本代码不能为空', 'error');
      return;
    }
    if (activeConfigError) {
      showToast(activeConfigError, 'error');
      return;
    }

    setSaving(true);
    try {
      const payload: SourceScriptRecord = {
        id: draft.id,
        key: draft.key.trim(),
        name: draft.name.trim(),
        description: draft.description.trim(),
        enabled: draft.enabled,
        version: draft.version.trim() || '1.0.0',
        code: draft.code,
        configJson: draft.configJson.trim() || '{}',
        createdAt: draft.createdAt,
        updatedAt: draft.updatedAt,
        hooks: draft.hooks,
      };
      const saved = await api.scriptsSave(payload);
      await loadScripts(saved.id);
      await refreshSourceMeta();
      showToast(
        `脚本「${saved.name}」已保存，检测到 ${saved.hooks.length} 个 Hook：${saved.hooks.join(', ') || '无'}`,
        'success'
      );
    } catch (e) {
      showToast(getErrorMessage(e, '保存脚本失败'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (rec: SourceScriptRecord) => {
    setTogglingId(rec.id);
    try {
      const updated = await api.scriptsToggle(rec.id);
      setScripts((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      if (draft && draft.id === updated.id) {
        setDraft({ ...updated, isNew: false });
      }
      await refreshSourceMeta();
      showToast(
        `脚本「${updated.name}」已${updated.enabled ? '启用' : '停用'}`,
        'info'
      );
    } catch (e) {
      showToast(getErrorMessage(e, '切换脚本状态失败'), 'error');
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.scriptsDelete(deleteTarget.id);
      const removedId = deleteTarget.id;
      setDeleteTarget(null);
      if (selectedId === removedId) {
        setSelectedId(null);
        setDraft(null);
      }
      await loadScripts();
      await refreshSourceMeta();
      showToast(`已删除脚本「${deleteTarget.name}」`, 'success');
    } catch (e) {
      showToast(getErrorMessage(e, '删除脚本失败'), 'error');
    } finally {
      setDeleting(false);
    }
  };

  const handleExport = async (single?: SourceScriptRecord) => {
    try {
      const json = await api.scriptsExport(single ? [single.id] : undefined);
      const filename = single
        ? `prismplay-script-${single.key}.json`
        : `prismplay-source-scripts-${new Date().toISOString().slice(0, 10)}.json`;
      triggerJsonDownload(filename, json);
      showToast(single ? `已导出脚本 ${single.key}` : '已导出全部脚本 JSON', 'success');
    } catch (e) {
      showToast(getErrorMessage(e, '导出脚本失败'), 'error');
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      setImportText(text);
      setImportOpen(true);
    } catch (err) {
      showToast(getErrorMessage(err, '读取文件失败'), 'error');
    }
  };

  const handleCommitImport = async () => {
    if (!importText.trim()) {
      showToast('请先粘贴或选择脚本 JSON', 'error');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(importText);
    } catch (err) {
      showToast(
        `JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
      return;
    }
    const items = normalizeImportPayload(parsed);
    if (items.length === 0) {
      showToast('未识别到有效脚本（需包含 key 与 code 字段）', 'error');
      return;
    }
    setImporting(true);
    try {
      const imported = await api.scriptsImport(items);
      setImportOpen(false);
      setImportText('');
      await loadScripts(imported[0]?.id);
      await refreshSourceMeta();
      showToast(`成功导入 / 更新 ${imported.length} 个脚本`, 'success');
    } catch (e) {
      showToast(getErrorMessage(e, '导入脚本失败'), 'error');
    } finally {
      setImporting(false);
    }
  };

  const handleRunTest = async () => {
    if (!draft) return;
    if (!draft.code.trim()) {
      showToast('请先编写脚本代码', 'error');
      return;
    }
    if (activeConfigError) {
      showToast(activeConfigError, 'error');
      return;
    }
    let payload: Record<string, unknown> = {};
    const trimmedPayload = payloadText.trim();
    if (trimmedPayload) {
      try {
        const parsed = JSON.parse(trimmedPayload);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        } else {
          showToast('测试 payload 必须是 JSON 对象', 'error');
          return;
        }
      } catch (err) {
        showToast(
          `测试 payload JSON 错误: ${err instanceof Error ? err.message : String(err)}`,
          'error'
        );
        return;
      }
    }

    setRunningTest(true);
    try {
      const res = await api.scriptsTest({
        code: draft.code,
        hook: debugHook,
        payload,
        key: draft.key.trim() || 'sandbox',
        name: draft.name.trim() || '测试脚本',
        configJson: draft.configJson.trim() || '{}',
        timeoutMs: Math.max(500, Math.min(60000, timeoutMs || 12000)),
      });
      setTestResult(res);
    } catch (e) {
      showToast(getErrorMessage(e, '脚本测试调用失败'), 'error');
    } finally {
      setRunningTest(false);
    }
  };

  const handleCodeKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const next = `${target.value.slice(0, start)}  ${target.value.slice(end)}`;
      setDraft((prev) => (prev ? { ...prev, code: next } : prev));
      requestAnimationFrame(() => {
        target.selectionStart = target.selectionEnd = start + 2;
      });
    }
  };

  return (
    <div className="space-y-4">
      {/* Header Toolbar */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <FileCode2 className="w-4 h-4 text-brand-500" />
            <h3 className="text-sm sm:text-base font-bold">
              脚本源管理
            </h3>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-brand-500/12 text-brand-700 dark:text-brand-300">
              {scripts.filter((s) => s.enabled).length} / {scripts.length}
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => void handleImportFile(e)}
            />
            <button
              type="button"
              onClick={() => void loadScripts()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
              title="刷新脚本列表"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              刷新
            </button>
            <button
              type="button"
              onClick={() => {
                setImportText('');
                setImportOpen(true);
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
            >
              <Upload className="w-3.5 h-3.5" />
              导入 JSON
            </button>
            <button
              type="button"
              disabled={scripts.length === 0}
              onClick={() => void handleExport()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              导出全部
            </button>
            <button
              type="button"
              onClick={() => void handleCreateNew()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white shadow-sm"
            >
              <Plus className="w-3.5 h-3.5" />
              新建脚本
            </button>
          </div>
        </div>
      </div>

      {/* Main Split: Script List + Editor / Debugger */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Left List */}
        <div className={`xl:col-span-4 ${SETTINGS_CARD_CLS} p-4 space-y-2.5`}>
          <div className="flex items-center justify-between gap-2 flex-wrap text-xs font-semibold text-gray-500 dark:text-gray-400 px-1">
            <div className="flex items-center gap-2 min-w-0">
              <span>已安装脚本 ({scripts.length})</span>
              {draft?.isNew && (
                <span className="text-[11px] text-brand-600 dark:text-brand-400 truncate">
                  正在编辑新脚本
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={scripts.length === 0 && !batchMode}
              onClick={() => (batchMode ? exitBatchMode() : setBatchMode(true))}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border transition-colors disabled:opacity-45 ${
                batchMode
                  ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40'
                  : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300 border-transparent'
              }`}
            >
              <CheckSquare className="w-3 h-3" />
              <span>{batchMode ? '退出批量' : '批量操作'}</span>
            </button>
          </div>

          {batchMode && (
            <BatchActionBar
              compact
              selectedCount={selectedBatchScripts.length}
              totalCount={scripts.length}
              allSelected={allBatchSelected}
              onToggleSelectAll={handleToggleSelectAll}
              onInvertSelection={handleInvertSelection}
              onClearSelection={() => setSelectedBatchIds(new Set())}
              onExit={exitBatchMode}
              busy={batchBusy}
            >
              <button
                type="button"
                disabled={batchBusy || selectedBatchScripts.length === 0}
                onClick={() => void handleBatchSetEnabled(true)}
                className="px-2 py-1 rounded-lg text-[11px] font-medium bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-45 transition-colors"
              >
                启用
              </button>
              <button
                type="button"
                disabled={batchBusy || selectedBatchScripts.length === 0}
                onClick={() => void handleBatchSetEnabled(false)}
                className="px-2 py-1 rounded-lg text-[11px] font-medium bg-white/85 dark:bg-gray-900/80 border border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 disabled:opacity-45 transition-colors"
              >
                禁用
              </button>
              <button
                type="button"
                disabled={batchBusy || selectedBatchScripts.length === 0}
                onClick={() => void handleBatchExport()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-white/85 dark:bg-gray-900/80 border border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 disabled:opacity-45 transition-colors"
              >
                <Download className="w-3 h-3" />
                <span>导出所选</span>
              </button>
              <button
                type="button"
                disabled={batchBusy || selectedBatchScripts.length === 0}
                onClick={() => setConfirmBatchDelete(true)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-red-600 hover:bg-red-500 text-white disabled:opacity-45 transition-colors"
              >
                <Trash2 className="w-3 h-3" />
                <span>删除所选</span>
              </button>
            </BatchActionBar>
          )}

          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-gray-400">
              <Loader2 className="w-4 h-4 animate-spin" />
              加载脚本...
            </div>
          ) : scripts.length === 0 ? (
            <div className="py-10 px-3 text-center space-y-2 rounded-xl border border-dashed border-gray-300 dark:border-gray-700">
              <Code2 className="w-7 h-7 mx-auto text-gray-400" />
              <div className="text-xs font-medium text-gray-600 dark:text-gray-300">
                暂无视频源脚本
              </div>
              <p className="text-[11px] text-gray-400">
                点击右上角「新建脚本」使用官方模板，或「导入 JSON」批量导入
              </p>
            </div>
          ) : (
            <div className="space-y-2 max-h-[680px] overflow-y-auto pr-0.5">
              {scripts.map((sc) => {
                const active = !draft?.isNew && selectedId === sc.id;
                const isBatchChecked = batchMode && selectedBatchIds.has(sc.id);
                const hasRecommend = sc.hooks.includes('recommend');
                return (
                  <div
                    key={sc.id}
                    onClick={() => (batchMode ? toggleBatchId(sc.id) : selectScriptRecord(sc))}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        if (batchMode) toggleBatchId(sc.id);
                        else selectScriptRecord(sc);
                      }
                    }}
                    className={`p-3 rounded-xl border transition-all cursor-pointer space-y-2 ${
                      isBatchChecked
                        ? 'bg-brand-500/12 border-brand-500 ring-1 ring-brand-500/30'
                        : active
                          ? 'bg-brand-500/10 border-brand-500/40 ring-1 ring-brand-500/30'
                          : 'bg-gray-50/80 dark:bg-gray-800/50 border-gray-200/70 dark:border-gray-800 hover:border-gray-300 dark:hover:border-gray-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2 min-w-0">
                        {batchMode && (
                          <input
                            type="checkbox"
                            checked={isBatchChecked}
                            disabled={batchBusy}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => toggleBatchId(sc.id)}
                            aria-label={`选择脚本 ${sc.name}`}
                            className="accent-brand-500 w-4 h-4 mt-0.5 flex-shrink-0 cursor-pointer"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-bold text-gray-900 dark:text-gray-100 truncate">
                              {sc.name}
                            </span>
                            {!sc.enabled && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] bg-gray-200 dark:bg-gray-700 text-gray-500 dark:text-gray-400">
                                已停用
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-gray-500 dark:text-gray-400 truncate mt-0.5">
                            script:{sc.key} · v{sc.version || '1.0.0'}
                          </div>
                        </div>
                      </div>

                      <div
                        className="flex items-center gap-1 flex-shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          disabled={togglingId === sc.id}
                          onClick={() => void handleToggle(sc)}
                          title={sc.enabled ? '停用脚本' : '启用脚本'}
                          className={`p-1.5 rounded-lg transition-colors ${
                            sc.enabled
                              ? 'text-brand-600 dark:text-brand-400 bg-brand-500/12 hover:bg-brand-500/20'
                              : 'text-gray-400 bg-gray-200/70 dark:bg-gray-700/60 hover:text-gray-700 dark:hover:text-gray-200'
                          }`}
                        >
                          {togglingId === sc.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Power className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleExport(sc)}
                          title="导出此脚本 JSON"
                          className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-200/60 dark:hover:bg-gray-700/60"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(sc)}
                          title="删除脚本"
                          className="p-1.5 rounded-lg text-gray-400 hover:text-red-500 hover:bg-red-500/10"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {sc.description && (
                      <p className="text-[11px] text-gray-500 dark:text-gray-400 line-clamp-2">
                        {sc.description}
                      </p>
                    )}

                    <div className="flex items-center gap-1 flex-wrap">
                      {sc.hooks.length === 0 ? (
                        <span className="text-[10px] text-amber-500">未检测到导出 Hook</span>
                      ) : (
                        sc.hooks.map((h) => (
                          <span
                            key={h}
                            className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-mono border ${
                              h === 'recommend'
                                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 font-semibold'
                                : 'bg-white/70 dark:bg-gray-900/60 text-gray-600 dark:text-gray-300 border-gray-200/80 dark:border-gray-700/80'
                            }`}
                          >
                            {h === 'recommend' && <Sparkles className="w-2.5 h-2.5" />}
                            {h}
                          </span>
                        ))
                      )}
                      {hasRecommend && sc.enabled && (
                        <span className="ml-auto text-[10px] text-emerald-600 dark:text-emerald-400">
                          已接入高级推荐
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Editor & Debugger */}
        <div className="xl:col-span-8 space-y-4">
          {!draft ? (
            <div className={`${SETTINGS_CARD_CLS} py-16 text-center space-y-3`}>
              <Code2 className="w-10 h-10 mx-auto text-gray-300 dark:text-gray-600" />
              <div className="text-sm font-semibold text-gray-700 dark:text-gray-300">
                选择一个脚本进行编辑
              </div>
              <button
                type="button"
                onClick={() => void handleCreateNew()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
              >
                <Plus className="w-3.5 h-3.5" />
                从模板创建第一个脚本
              </button>
            </div>
          ) : (
            <>
              {/* Metadata & Code Editor */}
              <div className={SETTINGS_CARD_CLS}>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <h4 className="text-sm font-bold">
                      {draft.isNew ? '新建视频源脚本' : `编辑脚本：${draft.name}`}
                    </h4>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer select-none px-2.5 py-1.5 rounded-xl bg-gray-100 dark:bg-gray-800">
                      <input
                        type="checkbox"
                        checked={draft.enabled}
                        onChange={(e) =>
                          setDraft((p) => (p ? { ...p, enabled: e.target.checked } : p))
                        }
                        className="accent-brand-500 w-3.5 h-3.5"
                      />
                      启用
                    </label>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSave()}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50 shadow-sm"
                    >
                      {saving ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      保存脚本
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className={SETTINGS_LABEL_CLS}>脚本 Key（唯一标识）</label>
                    <input
                      type="text"
                      value={draft.key}
                      onChange={(e) =>
                        setDraft((p) => (p ? { ...p, key: e.target.value } : p))
                      }
                      placeholder="例如: demo_site"
                      className={`${SETTINGS_INPUT_CLS} font-mono text-xs py-1.5`}
                    />
                  </div>
                  <div>
                    <label className={SETTINGS_LABEL_CLS}>显示名称</label>
                    <input
                      type="text"
                      value={draft.name}
                      onChange={(e) =>
                        setDraft((p) => (p ? { ...p, name: e.target.value } : p))
                      }
                      placeholder="例如: 示例站点"
                      className={`${SETTINGS_INPUT_CLS} text-xs py-1.5`}
                    />
                  </div>
                  <div>
                    <label className={SETTINGS_LABEL_CLS}>版本号</label>
                    <input
                      type="text"
                      value={draft.version}
                      onChange={(e) =>
                        setDraft((p) => (p ? { ...p, version: e.target.value } : p))
                      }
                      placeholder="1.0.0"
                      className={`${SETTINGS_INPUT_CLS} font-mono text-xs py-1.5`}
                    />
                  </div>
                </div>

                <div>
                  <label className={SETTINGS_LABEL_CLS}>简介说明</label>
                  <input
                    type="text"
                    value={draft.description}
                    onChange={(e) =>
                      setDraft((p) => (p ? { ...p, description: e.target.value } : p))
                    }
                    placeholder="可选，将展示在脚本列表与高级推荐页顶部"
                    className={`${SETTINGS_INPUT_CLS} text-xs py-1.5`}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-semibold text-gray-700 dark:text-gray-300">
                      脚本配置 <code className="font-mono text-[11px]">configJson</code>（通过{' '}
                      <code className="font-mono text-[11px]">ctx.config.get / require / all</code> 读取）
                    </label>
                    {activeConfigError && (
                      <span className="text-[11px] text-red-500 flex items-center gap-1">
                        <AlertTriangle className="w-3 h-3" />
                        {activeConfigError}
                      </span>
                    )}
                  </div>
                  <textarea
                    rows={3}
                    value={draft.configJson}
                    onChange={(e) =>
                      setDraft((p) => (p ? { ...p, configJson: e.target.value } : p))
                    }
                    spellCheck={false}
                    placeholder='{"baseUrl": "https://example.com", "cookie": ""}'
                    className={`${SETTINGS_INPUT_CLS} font-mono text-xs leading-relaxed`}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-semibold text-gray-700 dark:text-gray-300">
                      JavaScript 代码（支持 <code className="font-mono text-[11px]">Tab</code> 缩进 2 空格）
                    </label>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const tpl = await api.scriptsGetTemplate();
                          setDraft((p) => (p ? { ...p, code: tpl } : p));
                          showToast('已载入官方脚本模板（未保存）', 'info');
                        } catch (e) {
                          showToast(getErrorMessage(e, '加载模板失败'), 'error');
                        }
                      }}
                      className="text-[11px] text-brand-600 dark:text-brand-400 hover:underline"
                    >
                      重置为官方模板
                    </button>
                  </div>
                  <textarea
                    rows={16}
                    value={draft.code}
                    onChange={(e) =>
                      setDraft((p) => (p ? { ...p, code: e.target.value } : p))
                    }
                    onKeyDown={handleCodeKeyDown}
                    spellCheck={false}
                    className="w-full px-3.5 py-3 rounded-xl font-mono text-xs leading-relaxed bg-slate-950 text-slate-100 border border-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500 resize-y"
                  />
                </div>
              </div>

              {/* Online Hook Debugger */}
              <div className={SETTINGS_CARD_CLS}>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Terminal className="w-4 h-4 text-brand-500" />
                    <h4 className="text-sm font-bold">脚本调试</h4>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="text-[11px] text-gray-500 dark:text-gray-400 flex items-center gap-1.5">
                      超时(ms)
                      <input
                        type="number"
                        min={500}
                        max={60000}
                        step={500}
                        value={timeoutMs}
                        onChange={(e) => setTimeoutMs(Number(e.target.value) || 12000)}
                        className="w-20 px-2 py-1 rounded-lg text-xs font-mono bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={runningTest}
                      onClick={() => void handleRunTest()}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50 shadow-sm"
                    >
                      {runningTest ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5 fill-white" />
                      )}
                      运行 {debugHook}
                    </button>
                  </div>
                </div>

                {/* 5 Hook Pills */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  {ALL_HOOKS.map((h) => {
                    const active = debugHook === h.id;
                    const implemented = draft.hooks.includes(h.id);
                    return (
                      <button
                        key={h.id}
                        type="button"
                        title={h.desc}
                        onClick={() => {
                          setDebugHook(h.id);
                          setUseRawPayload(false);
                        }}
                        className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-mono border transition-all ${
                          active
                            ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40 font-semibold'
                            : 'bg-gray-50 dark:bg-gray-800/70 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800'
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            implemented ? 'bg-emerald-500' : 'bg-gray-400/50'
                          }`}
                        />
                        {h.label}
                      </button>
                    );
                  })}
                </div>

                {/* Quick Params Form */}
                {debugHook !== 'getSources' && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {debugHook === 'search' && (
                      <div>
                        <label className={SETTINGS_LABEL_CLS}>keyword</label>
                        <input
                          type="text"
                          value={quickKeyword}
                          onChange={(e) => {
                            setUseRawPayload(false);
                            setQuickKeyword(e.target.value);
                          }}
                          className={`${SETTINGS_INPUT_CLS} text-xs py-1.5`}
                        />
                      </div>
                    )}
                    {(debugHook === 'search' || debugHook === 'recommend') && (
                      <div>
                        <label className={SETTINGS_LABEL_CLS}>page</label>
                        <input
                          type="number"
                          min={1}
                          value={quickPage}
                          onChange={(e) => {
                            setUseRawPayload(false);
                            setQuickPage(Math.max(1, Number(e.target.value) || 1));
                          }}
                          className={`${SETTINGS_INPUT_CLS} font-mono text-xs py-1.5`}
                        />
                      </div>
                    )}
                    {debugHook === 'detail' && (
                      <div>
                        <label className={SETTINGS_LABEL_CLS}>id</label>
                        <input
                          type="text"
                          value={quickItemId}
                          onChange={(e) => {
                            setUseRawPayload(false);
                            setQuickItemId(e.target.value);
                          }}
                          className={`${SETTINGS_INPUT_CLS} font-mono text-xs py-1.5`}
                        />
                      </div>
                    )}
                    {debugHook === 'resolvePlayUrl' && (
                      <>
                        <div className="sm:col-span-2">
                          <label className={SETTINGS_LABEL_CLS}>playUrl</label>
                          <input
                            type="text"
                            value={quickPlayUrl}
                            onChange={(e) => {
                              setUseRawPayload(false);
                              setQuickPlayUrl(e.target.value);
                            }}
                            className={`${SETTINGS_INPUT_CLS} font-mono text-xs py-1.5`}
                          />
                        </div>
                        <div>
                          <label className={SETTINGS_LABEL_CLS}>episodeIndex</label>
                          <input
                            type="number"
                            min={0}
                            value={quickEpisodeIndex}
                            onChange={(e) => {
                              setUseRawPayload(false);
                              setQuickEpisodeIndex(Math.max(0, Number(e.target.value) || 0));
                            }}
                            className={`${SETTINGS_INPUT_CLS} font-mono text-xs py-1.5`}
                          />
                        </div>
                      </>
                    )}
                    <div>
                      <label className={SETTINGS_LABEL_CLS}>sourceId（可选）</label>
                      <input
                        type="text"
                        value={quickSourceId}
                        onChange={(e) => {
                          setUseRawPayload(false);
                          setQuickSourceId(e.target.value);
                        }}
                        placeholder="子源 ID"
                        className={`${SETTINGS_INPUT_CLS} font-mono text-xs py-1.5`}
                      />
                    </div>
                  </div>
                )}

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-semibold text-gray-600 dark:text-gray-400">
                      原始 JSON Payload {useRawPayload && '（已手动编辑）'}
                    </label>
                    {useRawPayload && (
                      <button
                        type="button"
                        onClick={() => setUseRawPayload(false)}
                        className="text-[11px] text-brand-600 dark:text-brand-400 hover:underline"
                      >
                        恢复表单同步
                      </button>
                    )}
                  </div>
                  <textarea
                    rows={3}
                    value={payloadText}
                    onChange={(e) => {
                      setUseRawPayload(true);
                      setPayloadText(e.target.value);
                    }}
                    spellCheck={false}
                    className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
                  />
                </div>

                {/* Test Result Output */}
                {testResult && (
                  <div className="space-y-3 pt-2 border-t border-gray-200/70 dark:border-gray-800">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        {testResult.ok ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            执行成功
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-red-500/15 text-red-600 dark:text-red-300">
                            <XCircle className="w-3.5 h-3.5" />
                            执行失败
                          </span>
                        )}
                        <span className="text-xs font-mono text-gray-500 dark:text-gray-400">
                          耗时 {testResult.durationMs} ms · 日志 {testResult.logs.length} 条
                        </span>
                      </div>
                    </div>

                    {!testResult.ok && (testResult.error || testResult.stack) && (
                      <div className="p-3 rounded-xl bg-red-950/85 border border-red-500/30 text-red-200 font-mono text-xs space-y-1.5 overflow-x-auto">
                        {testResult.error && (
                          <div className="font-semibold text-red-300">{testResult.error}</div>
                        )}
                        {testResult.stack && (
                          <pre className="text-[11px] whitespace-pre-wrap opacity-85">
                            {testResult.stack}
                          </pre>
                        )}
                      </div>
                    )}

                    {/* ctx.log panel */}
                    <div className="rounded-xl bg-slate-950 border border-slate-800 overflow-hidden">
                      <div className="px-3 py-1.5 text-[11px] font-mono text-slate-400 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between">
                        <span>ctx.log 输出</span>
                        <span>{testResult.logs.length} 行</span>
                      </div>
                      <div className="p-3 max-h-40 overflow-y-auto font-mono text-[11px] space-y-1">
                        {testResult.logs.length === 0 ? (
                          <div className="text-slate-500 italic">无日志输出</div>
                        ) : (
                          testResult.logs.map((line, i) => (
                            <div
                              key={i}
                              className={`whitespace-pre-wrap break-all ${logLineClass(line)}`}
                            >
                              {line}
                            </div>
                          ))
                        )}
                      </div>
                    </div>

                    {/* Return value JSON */}
                    {testResult.result !== undefined && (
                      <div className="rounded-xl bg-slate-950 border border-slate-800 overflow-hidden">
                        <div className="px-3 py-1.5 text-[11px] font-mono text-slate-400 bg-slate-900/90 border-b border-slate-800">
                          返回值 (result)
                        </div>
                        <pre className="p-3 max-h-72 overflow-auto font-mono text-[11px] text-sky-200 whitespace-pre-wrap break-words">
                          {JSON.stringify(testResult.result, null, 2)}
                        </pre>
                      </div>
                    )}

                    {testResult.meta && Object.keys(testResult.meta).length > 0 && (
                      <div className="rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 p-2.5 font-mono text-[11px] text-gray-600 dark:text-gray-300 overflow-x-auto">
                        meta: {JSON.stringify(testResult.meta)}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Import Modal */}
      {importOpen && (
        <div
          className="fixed inset-0 z-[1400] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => !importing && setImportOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl rounded-2xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 shadow-2xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm sm:text-base font-bold">导入视频源脚本 JSON</h3>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                  支持单个脚本对象或脚本数组（同名 key 自动覆盖更新）
                </p>
              </div>
              <button
                type="button"
                disabled={importing}
                onClick={() => setImportOpen(false)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
              >
                <Upload className="w-3.5 h-3.5" />
                从本地选择 .json 文件
              </button>
            </div>

            <textarea
              rows={10}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              spellCheck={false}
              placeholder='[{"key": "demo", "name": "示例脚本", "code": "module.exports = { ... }"}]'
              className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
            />

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={importing}
                onClick={() => setImportOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
              >
                取消
              </button>
              <button
                type="button"
                disabled={importing}
                onClick={() => void handleCommitImport()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
              >
                {importing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                确认导入
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirm */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除视频源脚本"
        description={
          deleteTarget ? (
            <>
              确定永久删除脚本 <strong>{deleteTarget.name}</strong>（
              <code className="font-mono text-xs">script:{deleteTarget.key}</code>
              ）吗？此操作无法撤销。
            </>
          ) : null
        }
        confirmLabel="确认删除"
        variant="danger"
        loading={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* Batch Delete Confirm */}
      <ConfirmDialog
        open={confirmBatchDelete}
        title="批量删除视频源脚本"
        description={
          <>
            确定永久删除选中的 <strong>{selectedBatchScripts.length}</strong> 个视频源脚本吗？此操作无法撤销。
          </>
        }
        confirmLabel="确认删除"
        variant="danger"
        loading={batchBusy}
        onConfirm={() => void handleConfirmBatchDelete()}
        onCancel={() => setConfirmBatchDelete(false)}
      />
    </div>
  );
};
