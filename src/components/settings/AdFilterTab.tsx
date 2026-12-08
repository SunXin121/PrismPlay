import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  CheckSquare,
  Code2,
  FlaskConical,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Scissors,
  Trash2,
  X,
} from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { useApp } from '@/store/appStore';
import type { AdFilterConfig, AdFilterTestResult, AppSettings } from '@/types';
import { SETTINGS_CARD_CLS, SETTINGS_INPUT_CLS, SETTINGS_LABEL_CLS } from './shared';

const SAMPLE_M3U8 = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXTINF:10.0,
https://cdn.example.com/vod/ep1/seg001.ts
#EXTINF:10.0,
https://cdn.example.com/vod/ep1/seg002.ts
#EXTINF:10.0,
https://cdn.example.com/vod/ep1/seg003.ts
#EXTINF:10.0,
https://cdn.example.com/vod/ep1/seg004.ts
#EXT-X-DISCONTINUITY
#EXTINF:6.0,
https://promo.other-cdn.com/slot/insert_01.ts
#EXTINF:6.0,
https://promo.other-cdn.com/slot/insert_02.ts
#EXT-X-DISCONTINUITY
#EXTINF:10.0,
https://cdn.example.com/vod/ep1/seg005.ts
#EXTINF:4.5,
https://cdn.example.com/ads/banner_01.ts
#EXTINF:10.0,
https://cdn.example.com/vod/ep1/seg006.ts
#EXT-X-ENDLIST`;

interface AdFilterTabProps {
  setDraft: React.Dispatch<React.SetStateAction<AppSettings>>;
}

export const AdFilterTab: React.FC<AdFilterTabProps> = ({ setDraft }) => {
  const { showToast } = useApp();
  const [cfg, setCfg] = useState<AdFilterConfig>({
    enabled: true,
    stripDiscontinuity: true,
    filterDiscontinuityAds: true,
    customKeywords: [],
    customCode: '',
    version: 0,
  });
  const [newKeyword, setNewKeyword] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Multi-select batch state for custom keywords
  const [batchMode, setBatchMode] = useState(false);
  const [selectedKeywords, setSelectedKeywords] = useState<Set<string>>(() => new Set());
  const [confirmAction, setConfirmAction] = useState<'selected' | 'all' | null>(null);

  // Test workbench state
  const [testSource, setTestSource] = useState('bfzy');
  const [testInput, setTestInput] = useState(SAMPLE_M3U8);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AdFilterTestResult | null>(null);

  const loadConfig = useCallback(async () => {
    if (!isTauriRuntime()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await api.adFilterGetConfig();
      setCfg(data);
    } catch (e) {
      showToast(getErrorMessage(e, '加载去广告配置失败'), 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const saved = await api.adFilterSaveConfig(cfg);
      setCfg(saved);
      setDraft((prev) => ({
        ...prev,
        sources: { ...prev.sources, adFilter: saved },
      }));
      showToast(
        saved.version > 0
          ? `去广告配置已热生效（自定义脚本 v${saved.version}）`
          : '去广告配置已保存并热生效（内置规则）',
        'success'
      );
    } catch (e) {
      showToast(getErrorMessage(e, '保存去广告配置失败'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleLoadTemplate = async () => {
    try {
      const tpl = await api.adFilterGetTemplate();
      setCfg((p) => ({ ...p, customCode: tpl }));
    } catch (e) {
      showToast(getErrorMessage(e, '获取模板失败'), 'error');
    }
  };

  const handleRunTest = async () => {
    setTesting(true);
    try {
      const res = await api.adFilterTest({
        sourceKey: testSource.trim() || 'demo',
        m3u8Content: testInput,
        overrideConfig: cfg,
      });
      setTestResult(res);
    } catch (e) {
      showToast(getErrorMessage(e, '执行测试失败'), 'error');
    } finally {
      setTesting(false);
    }
  };

  useEffect(() => {
    if (selectedKeywords.size === 0) return;
    const valid = new Set(cfg.customKeywords);
    setSelectedKeywords((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const kw of prev) {
        if (valid.has(kw)) next.add(kw);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [cfg.customKeywords, selectedKeywords.size]);

  const selectedKeywordList = useMemo(
    () => cfg.customKeywords.filter((kw) => selectedKeywords.has(kw)),
    [cfg.customKeywords, selectedKeywords]
  );
  const allKeywordsSelected =
    cfg.customKeywords.length > 0 &&
    cfg.customKeywords.every((kw) => selectedKeywords.has(kw));

  const exitBatchMode = useCallback(() => {
    setBatchMode(false);
    setSelectedKeywords(new Set());
  }, []);

  const toggleKeyword = useCallback((kw: string) => {
    setSelectedKeywords((prev) => {
      const next = new Set(prev);
      if (next.has(kw)) next.delete(kw);
      else next.add(kw);
      return next;
    });
  }, []);

  const handleToggleSelectAll = useCallback(() => {
    setSelectedKeywords(allKeywordsSelected ? new Set() : new Set(cfg.customKeywords));
  }, [allKeywordsSelected, cfg.customKeywords]);

  const handleInvertSelection = useCallback(() => {
    setSelectedKeywords((prev) => {
      const next = new Set<string>();
      for (const kw of cfg.customKeywords) {
        if (!prev.has(kw)) next.add(kw);
      }
      return next;
    });
  }, [cfg.customKeywords]);

  const addKeyword = () => {
    const parts = newKeyword
      .split(/[,，;；\r\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    const existing = new Set(cfg.customKeywords);
    const added: string[] = [];
    let skipped = 0;
    for (const kw of parts) {
      if (existing.has(kw)) {
        skipped += 1;
      } else {
        existing.add(kw);
        added.push(kw);
      }
    }
    setNewKeyword('');
    if (added.length === 0) {
      showToast(`${skipped} 个关键字已存在，未重复添加`, 'info');
      return;
    }
    setCfg((p) => ({ ...p, customKeywords: [...p.customKeywords, ...added] }));
    if (added.length > 1 || skipped > 0) {
      showToast(
        `已添加 ${added.length} 个关键字${skipped > 0 ? `（跳过 ${skipped} 个重复）` : ''}，请点击右上角「保存」生效`,
        'success'
      );
    } else {
      showToast(`已添加关键字「${added[0]}」，请点击右上角「保存」生效`, 'info');
    }
  };

  const handleConfirmKeywordDelete = () => {
    if (confirmAction === 'selected') {
      const count = selectedKeywordList.length;
      if (count > 0) {
        const drop = new Set(selectedKeywordList);
        setCfg((p) => ({
          ...p,
          customKeywords: p.customKeywords.filter((kw) => !drop.has(kw)),
        }));
        setSelectedKeywords(new Set());
        showToast(`已移除 ${count} 个关键字，请点击右上角「保存」生效`, 'info');
      }
    } else if (confirmAction === 'all') {
      const count = cfg.customKeywords.length;
      if (count > 0) {
        setCfg((p) => ({ ...p, customKeywords: [] }));
        exitBatchMode();
        showToast(`已清空全部 ${count} 个关键字，请点击右上角「保存」生效`, 'info');
      }
    }
    setConfirmAction(null);
  };

  if (loading) {
    return (
      <div className={`${SETTINGS_CARD_CLS} py-12 flex items-center justify-center gap-2 text-xs text-gray-400`}>
        <Loader2 className="w-4 h-4 animate-spin" />
        加载 M3U8 去广告配置...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <Scissors className="w-4 h-4 text-brand-500" />
            <h3 className="text-sm sm:text-base font-bold">去广告设置</h3>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50 shadow-sm"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            保存
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-gray-200/60 dark:border-gray-800">
          <label className="flex items-center justify-between gap-2 px-3.5 py-3 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/50 cursor-pointer">
            <span className="text-xs font-semibold">启用去广告</span>
            <input
              type="checkbox"
              checked={cfg.enabled}
              onChange={(e) => setCfg((p) => ({ ...p, enabled: e.target.checked }))}
              className="accent-brand-500 w-4 h-4"
            />
          </label>

          <label className="flex items-center justify-between gap-2 px-3.5 py-3 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/50 cursor-pointer">
            <span className="text-xs font-semibold">移除 DISCONTINUITY</span>
            <input
              type="checkbox"
              checked={cfg.stripDiscontinuity}
              onChange={(e) => setCfg((p) => ({ ...p, stripDiscontinuity: e.target.checked }))}
              className="accent-brand-500 w-4 h-4"
            />
          </label>

          <label className="flex items-center justify-between gap-2 px-3.5 py-3 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/50 cursor-pointer">
            <span className="text-xs font-semibold">过滤插播广告片段</span>
            <input
              type="checkbox"
              checked={cfg.filterDiscontinuityAds}
              onChange={(e) =>
                setCfg((p) => ({ ...p, filterDiscontinuityAds: e.target.checked }))
              }
              className="accent-brand-500 w-4 h-4"
            />
          </label>
        </div>

        {/* Extra Keywords */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <label className={`${SETTINGS_LABEL_CLS} mb-0`}>
              额外广告关键字
              {cfg.customKeywords.length > 0 && (
                <span className="ml-1.5 text-[11px] font-mono text-gray-400">
                  ({cfg.customKeywords.length})
                </span>
              )}
            </label>
            {(cfg.customKeywords.length > 0 || batchMode) && (
              <button
                type="button"
                onClick={() => (batchMode ? exitBatchMode() : setBatchMode(true))}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors ${
                  batchMode
                    ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40'
                    : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300 border-transparent'
                }`}
              >
                <CheckSquare className="w-3 h-3" />
                <span>{batchMode ? '退出批量' : '批量操作'}</span>
              </button>
            )}
          </div>
          <div className="flex items-start gap-2 max-w-xl">
            <textarea
              rows={2}
              value={newKeyword}
              onChange={(e) => setNewKeyword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  addKeyword();
                }
              }}
              placeholder="输入关键字片段并回车；支持逗号、分号或换行批量粘贴（自动去重）..."
              className={`${SETTINGS_INPUT_CLS} text-xs py-1.5 resize-y min-h-[38px]`}
            />
            <button
              type="button"
              onClick={addKeyword}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 whitespace-nowrap flex-shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              添加
            </button>
          </div>

          {batchMode && (
            <BatchActionBar
              compact
              selectedCount={selectedKeywordList.length}
              totalCount={cfg.customKeywords.length}
              allSelected={allKeywordsSelected}
              onToggleSelectAll={handleToggleSelectAll}
              onInvertSelection={handleInvertSelection}
              onClearSelection={() => setSelectedKeywords(new Set())}
              onExit={exitBatchMode}
              hint="点击下方标签切换选中"
            >
              <button
                type="button"
                disabled={selectedKeywordList.length === 0}
                onClick={() => setConfirmAction('selected')}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-red-600 hover:bg-red-500 text-white disabled:opacity-45 transition-colors"
              >
                <Trash2 className="w-3 h-3" />
                <span>删除所选</span>
              </button>
              <button
                type="button"
                disabled={cfg.customKeywords.length === 0}
                onClick={() => setConfirmAction('all')}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-red-500/15 hover:bg-red-500/25 text-red-600 dark:text-red-300 disabled:opacity-45 transition-colors"
              >
                <span>清空全部</span>
              </button>
            </BatchActionBar>
          )}

          {cfg.customKeywords.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {cfg.customKeywords.map((kw) => {
                if (batchMode) {
                  const isSelected = selectedKeywords.has(kw);
                  return (
                    <button
                      key={kw}
                      type="button"
                      onClick={() => toggleKeyword(kw)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-mono border transition-all cursor-pointer ${
                        isSelected
                          ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500 ring-1 ring-brand-500/30'
                          : 'bg-gray-100/80 dark:bg-gray-800/80 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:border-brand-500/50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        readOnly
                        tabIndex={-1}
                        className="accent-brand-500 w-3 h-3 pointer-events-none"
                      />
                      <span>{kw}</span>
                    </button>
                  );
                }
                return (
                  <span
                    key={kw}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-mono bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25"
                  >
                    {kw}
                    <button
                      type="button"
                      onClick={() =>
                        setCfg((p) => ({
                          ...p,
                          customKeywords: p.customKeywords.filter((x) => x !== kw),
                        }))
                      }
                      className="hover:text-red-500"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* CustomAdFilterCode Editor */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Code2 className="w-4 h-4 text-brand-500" />
            <h3 className="text-sm font-bold">自定义去广告代码</h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleLoadTemplate()}
              className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
            >
              填入默认模板
            </button>
            {cfg.customCode.trim() && (
              <button
                type="button"
                onClick={() => setCfg((p) => ({ ...p, customCode: '', version: 0 }))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-red-500 bg-red-500/10 hover:bg-red-500/20"
              >
                <RotateCcw className="w-3 h-3" />
                清空回退内置
              </button>
            )}
          </div>
        </div>

        <textarea
          value={cfg.customCode}
          onChange={(e) => setCfg((p) => ({ ...p, customCode: e.target.value }))}
          rows={11}
          spellCheck={false}
          placeholder="// 留空使用内置启发式去广告；或定义 function filterAdsFromM3U8(type, m3u8Content) { return m3u8Content; }"
          className="w-full p-3.5 rounded-xl font-mono text-xs leading-relaxed bg-gray-950 text-sky-200 border border-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500"
        />
      </div>

      {/* Live Preview / Test Workbench */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <FlaskConical className="w-4 h-4 text-sky-500" />
            <h3 className="text-sm font-bold">去广告测试</h3>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={testSource}
              onChange={(e) => setTestSource(e.target.value)}
              placeholder="source key"
              className="w-28 px-2.5 py-1.5 rounded-lg text-xs font-mono bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700"
            />
            <button
              type="button"
              disabled={testing}
              onClick={() => void handleRunTest()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
            >
              {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FlaskConical className="w-3.5 h-3.5" />}
              预览过滤效果
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div className="space-y-1">
            <div className="text-[11px] font-medium text-gray-500">原始 M3U8 输入</div>
            <textarea
              value={testInput}
              onChange={(e) => setTestInput(e.target.value)}
              rows={9}
              spellCheck={false}
              className="w-full p-3 rounded-xl font-mono text-[11px] bg-gray-50 dark:bg-gray-950 border border-gray-200 dark:border-gray-800"
            />
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-gray-500">
              <span>过滤后输出</span>
              {testResult && (
                <span className="inline-flex items-center gap-1.5 font-mono text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="w-3 h-3" />
                  剔除 {testResult.removedSegments} 切片 · {testResult.removedDiscontinuities} 中断 ·{' '}
                  {testResult.usedCustomCode ? '自定义JS' : '内置规则'} · {testResult.durationMs}ms
                </span>
              )}
            </div>
            <textarea
              readOnly
              value={testResult?.filtered || ''}
              rows={9}
              placeholder="点击「预览过滤效果」查看实际代理输出..."
              className="w-full p-3 rounded-xl font-mono text-[11px] bg-gray-50 dark:bg-gray-950 border border-gray-200 dark:border-gray-800 text-emerald-700 dark:text-emerald-300"
            />
          </div>
        </div>

        {testResult?.error && (
          <div className="p-2.5 rounded-lg bg-amber-500/12 border border-amber-500/30 text-xs text-amber-700 dark:text-amber-300">
            自定义脚本报错（已自动降级为内置规则）：{testResult.error}
          </div>
        )}
        {testResult && testResult.logs.length > 0 && (
          <pre className="p-2.5 rounded-lg bg-gray-950 text-gray-300 text-[11px] font-mono max-h-28 overflow-auto">
            {testResult.logs.join('\n')}
          </pre>
        )}
      </div>
      <ConfirmDialog
        open={confirmAction !== null}
        title={confirmAction === 'all' ? '清空全部广告关键字' : '删除所选广告关键字'}
        description={
          confirmAction === 'all'
            ? `确定要移除全部 ${cfg.customKeywords.length} 个额外广告关键字吗？移除后需点击右上角「保存」才会持久化生效。`
            : `确定要移除选中的 ${selectedKeywordList.length} 个额外广告关键字吗？移除后需点击右上角「保存」才会持久化生效。`
        }
        confirmLabel={confirmAction === 'all' ? '确认清空' : '确认删除'}
        variant="danger"
        onConfirm={handleConfirmKeywordDelete}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
};
