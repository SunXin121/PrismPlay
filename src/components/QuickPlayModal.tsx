import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FolderDown,
  Globe,
  Link2,
  Loader2,
  Play,
  Radio,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { Modal } from '@/components/Modal';
import { Select } from '@/components/Select';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { detectNetdiskLinkLocal, extractQuarkLinkParts } from '@/lib/format';
import { detectInputPlayKind } from '@/lib/session';
import { useApp } from '@/store/appStore';
import type { MediaHttpHeaders, MediaProxyMode, PancheckLinkResult } from '@/types';

export const QuickPlayModal: React.FC = () => {
  const {
    quickPlayOpen,
    setQuickPlayOpen,
    openNetdiskAndPlay,
    openDirectUrlAndPlay,
    showToast,
  } = useApp();

  const [rawInput, setRawInput] = useState('');
  const [passcode, setPasscode] = useState('');
  const [title, setTitle] = useState('');
  const [proxyMode, setProxyMode] = useState<MediaProxyMode>('auto');
  const [isLive, setIsLive] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [referer, setReferer] = useState('');
  const [userAgent, setUserAgent] = useState('');
  const [origin, setOrigin] = useState('');
  const [cookie, setCookie] = useState('');
  const [subtitleInput, setSubtitleInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [checkingLink, setCheckingLink] = useState(false);
  const [checkResult, setCheckResult] = useState<PancheckLinkResult | null>(null);

  const detectedNetdisk = useMemo(() => detectNetdiskLinkLocal(rawInput), [rawInput]);
  const detectedKind = useMemo(() => detectInputPlayKind(rawInput), [rawInput]);
  const isNetdisk =
    detectedKind === 'quark' || detectedKind === 'netdisk' || detectedKind === 'unknown';

  const resetForm = () => {
    setRawInput('');
    setPasscode('');
    setTitle('');
    setReferer('');
    setUserAgent('');
    setOrigin('');
    setCookie('');
    setSubtitleInput('');
    setProxyMode('auto');
    setIsLive(false);
    setShowAdvanced(false);
    setCheckResult(null);
  };

  const handleInputChange = (val: string) => {
    setRawInput(val);
    setCheckResult(null);
    const nd = detectNetdiskLinkLocal(val);
    if (nd && !passcode.trim() && nd.passcode) {
      setPasscode(nd.passcode);
    } else if (detectInputPlayKind(val) === 'quark' && !passcode.trim()) {
      const parts = extractQuarkLinkParts(val);
      if (parts.passcode) setPasscode(parts.passcode);
    }
    if (!title.trim()) {
      const m = val.match(/「([^」]{1,50})」/);
      if (m?.[1]) setTitle(m[1].trim());
    }
  };

  const handleCheckLiveness = async () => {
    const targetUrl = detectedNetdisk?.url || rawInput.trim();
    if (!targetUrl || !isTauriRuntime()) return;
    setCheckingLink(true);
    try {
      const res = await api.pancheckCheckOne(
        targetUrl,
        passcode.trim() || detectedNetdisk?.passcode || '',
        detectedNetdisk?.provider,
        true,
        title.trim() || rawInput.trim() || undefined
      );
      setCheckResult(res);
      if (!res.valid) {
        showToast(`链接无效：${res.reason || '已失效'}`, 'error');
      } else if (res.contentStatus === 'incomplete') {
        const epText =
          res.episodeCount != null && res.episodeCount > 0 ? `，实有 ${res.episodeCount} 集` : '';
        showToast(`链接有效但内容不全：${res.missingSummary || '存在缺集'}${epText}`, 'info');
      } else {
        const isSingleMovie = res.episodeCount === 1 && !res.episodeRange;
        const epText =
          res.episodeCount != null && res.episodeCount > 0
            ? isSingleMovie
              ? (res.versionCount ?? 1) > 1
                ? ` · 1部 (${res.versionCount}画质)`
                : ''
              : ` · ${res.episodeCount}${res.truncated ? '+' : ''}集${(res.versionCount ?? 1) > 1 ? ` (${res.versionCount}画质)` : ''}`
            : '';
        showToast(`链接有效（${res.cloudType}${epText}）`, 'success');
      }
    } catch (e) {
      showToast(getErrorMessage(e, '验活失败'), 'error');
    } finally {
      setCheckingLink(false);
    }
  };

  const handlePlay = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = rawInput.trim();
    if (!trimmed) {
      showToast('请粘贴夸克分享链接、M3U8 / 视频直链或本地文件路径', 'error');
      return;
    }

    if (detectedKind === 'direct_m3u8' || detectedKind === 'direct_url' || detectedKind === 'local') {
      const headers: MediaHttpHeaders = {};
      if (referer.trim()) headers.referer = referer.trim();
      if (userAgent.trim()) headers.userAgent = userAgent.trim();
      if (origin.trim()) headers.origin = origin.trim();
      if (cookie.trim()) headers.cookie = cookie.trim();
      const hasHeaders = Object.keys(headers).length > 0;
      const subtitles = subtitleInput
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);

      openDirectUrlAndPlay({
        url: trimmed,
        title: title.trim() || undefined,
        headers: hasHeaders ? headers : undefined,
        proxyMode: detectedKind === 'local' ? 'none' : proxyMode,
        isLive,
        subtitles,
      });
      setQuickPlayOpen(false);
      resetForm();
      return;
    }

    setLoading(true);
    try {
      await openNetdiskAndPlay(
        detectedNetdisk?.url || trimmed,
        passcode.trim() || detectedNetdisk?.passcode || '',
        {
          title: title.trim() || undefined,
          autoStart: true,
        },
        detectedNetdisk?.provider
      );
      setQuickPlayOpen(false);
      resetForm();
    } catch {
      // toast shown by openNetdiskAndPlay
    } finally {
      setLoading(false);
    }
  };

  const handleTransfer = async () => {
    if (!rawInput.trim() || detectedKind !== 'quark') {
      showToast('仅夸克网盘分享链接支持转存', 'error');
      return;
    }
    setTransferring(true);
    try {
      const res = await api.quarkTransferShare(rawInput.trim(), passcode.trim());
      if (res.skipped) {
        showToast(`文件已存在于 ${res.targetPath}，已跳过`, 'info');
      } else {
        showToast(`已转存 ${res.fileCount} 项到 ${res.targetPath}`, 'success');
      }
    } catch (e) {
      showToast(getErrorMessage(e, '转存失败'), 'error');
    } finally {
      setTransferring(false);
    }
  };

  const badgeInfo =
    detectedKind === 'quark'
      ? { label: '夸克网盘', cls: 'bg-purple-500/12 text-purple-600 dark:text-purple-300 border-purple-500/30' }
      : detectedKind === 'netdisk' && detectedNetdisk
        ? { label: detectedNetdisk.displayName, cls: 'bg-cyan-500/12 text-cyan-600 dark:text-cyan-300 border-cyan-500/30' }
        : detectedKind === 'direct_m3u8'
          ? { label: 'M3U8', cls: 'bg-sky-500/12 text-sky-600 dark:text-sky-300 border-sky-500/30' }
          : detectedKind === 'direct_url'
            ? { label: '视频直链', cls: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300 border-emerald-500/30' }
            : detectedKind === 'local'
              ? { label: '本地文件', cls: 'bg-amber-500/12 text-amber-600 dark:text-amber-300 border-amber-500/30' }
              : null;

  const inputCls =
    'w-full px-3.5 py-2 rounded-xl text-sm bg-gray-50 dark:bg-gray-800/80 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500 text-gray-900 dark:text-gray-100';

  return (
    <Modal
      open={quickPlayOpen}
      onClose={() => setQuickPlayOpen(false)}
      disableDismiss={loading || transferring}
      panelClassName="max-w-lg max-h-[90vh] overflow-y-auto p-6"
      ariaLabel="链接播放"
    >
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-brand-500/15 text-brand-600 dark:text-brand-400 flex items-center justify-center">
              {isNetdisk ? <Link2 className="w-5 h-5" /> : <Globe className="w-5 h-5" />}
            </div>
            <h3 className="text-base font-bold text-gray-900 dark:text-white">
              链接播放
            </h3>
          </div>
          <button
            type="button"
            onClick={() => setQuickPlayOpen(false)}
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handlePlay} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1.5">
              视频链接 / 分享文案 / 本地路径
            </label>
            <textarea
              rows={3}
              value={rawInput}
              onChange={(e) => handleInputChange(e.target.value)}
              placeholder="支持夸克/UC/百度/天翼/123/移动/115 分享文案、M3U8 直链或本地路径"
              className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-gray-50 dark:bg-gray-800/80 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500 text-gray-900 dark:text-gray-100 resize-none font-mono"
              autoFocus
            />
            {(badgeInfo || checkResult) && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {badgeInfo && (
                  <div
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1.5 ${badgeInfo.cls}`}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-current" />
                    <span>{badgeInfo.label}</span>
                  </div>
                )}
                {checkResult && (
                  <span
                    className={`px-2 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 ${
                      !checkResult.valid
                        ? 'bg-red-500/15 text-red-500'
                        : checkResult.contentStatus === 'incomplete'
                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                    }`}
                    title={
                      [
                        checkResult.episodeRange ? `范围: ${checkResult.episodeRange}` : '',
                        checkResult.missingSummary ? `缺失: ${checkResult.missingSummary}` : '',
                        checkResult.videoFileCount != null && (checkResult.versionCount ?? 1) > 1
                          ? `共 ${checkResult.videoFileCount} 个视频（${checkResult.versionCount} 个版本）`
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' | ') || undefined
                    }
                  >
                    {!checkResult.valid ? (
                      <XCircle className="w-3.5 h-3.5" />
                    ) : checkResult.contentStatus === 'incomplete' ? (
                      <AlertTriangle className="w-3.5 h-3.5" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    )}
                    {!checkResult.valid
                      ? checkResult.reason || '已失效'
                      : checkResult.contentStatus === 'incomplete'
                        ? `${checkResult.missingSummary || '内容不全'}${checkResult.episodeCount != null && checkResult.episodeCount > 0 ? ` · ${checkResult.episodeCount}集` : ''}`
                        : `有效${
                            checkResult.episodeCount != null && checkResult.episodeCount > 0
                              ? checkResult.episodeCount === 1 && !checkResult.episodeRange
                                ? (checkResult.versionCount ?? 1) > 1
                                  ? ` · 1部/${checkResult.versionCount}画质`
                                  : ''
                                : ` · ${checkResult.episodeCount}${checkResult.truncated ? '+' : ''}集${(checkResult.versionCount ?? 1) > 1 ? `/${checkResult.versionCount}画质` : ''}`
                              : ''
                          }`}
                  </span>
                )}
              </div>
            )}
          </div>

          {isNetdisk ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1.5">
                  提取码（可选）
                </label>
                <input
                  type="text"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="自动识别或手动填写"
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1.5">
                  自定义片名（可选）
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="用于 TMDB 刮削与弹幕"
                  className={inputCls}
                />
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1.5">
                    显示标题（可选）
                  </label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="自动从 URL 提取"
                    className={inputCls}
                  />
                </div>
                {detectedKind !== 'local' && (
                  <div>
                    <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1.5">
                      代理模式
                    </label>
                    <Select
                      value={proxyMode}
                      onChange={(v) => setProxyMode(v as MediaProxyMode)}
                      options={[
                        { value: 'auto', label: '自动' },
                        { value: 'none', label: '直连' },
                        { value: 'stream', label: '直链代理' },
                        { value: 'vod_m3u8', label: '点播代理' },
                        { value: 'live_m3u8', label: '直播代理' },
                      ]}
                    />
                  </div>
                )}
              </div>

              {detectedKind !== 'local' && (
                <label className="flex items-center justify-between px-3 py-2 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/70 dark:border-gray-700/60 cursor-pointer text-xs">
                  <span className="inline-flex items-center gap-1.5 font-medium text-gray-700 dark:text-gray-200">
                    <Radio className="w-3.5 h-3.5 text-rose-500" />
                    直播流模式
                  </span>
                  <input
                    type="checkbox"
                    checked={isLive}
                    onChange={(e) => {
                      setIsLive(e.target.checked);
                      if (e.target.checked && proxyMode === 'vod_m3u8') {
                        setProxyMode('live_m3u8');
                      }
                    }}
                    className="accent-brand-500 w-4 h-4"
                  />
                </label>
              )}

              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-medium text-brand-600 dark:text-brand-400 hover:underline"
              >
                {showAdvanced ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
                <span>自定义 HTTP Headers / 外挂字幕（可选）</span>
              </button>

              {showAdvanced && (
                <div className="p-3.5 rounded-xl bg-gray-50/90 dark:bg-gray-800/50 border border-gray-200/70 dark:border-gray-700/60 space-y-2.5 text-xs">
                  {detectedKind !== 'local' && (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[11px] text-gray-500 mb-1">Referer</label>
                          <input
                            type="text"
                            value={referer}
                            onChange={(e) => setReferer(e.target.value)}
                            placeholder="https://example.com/"
                            className={`${inputCls} text-xs py-1.5 font-mono`}
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-gray-500 mb-1">Origin</label>
                          <input
                            type="text"
                            value={origin}
                            onChange={(e) => setOrigin(e.target.value)}
                            placeholder="https://example.com"
                            className={`${inputCls} text-xs py-1.5 font-mono`}
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-[11px] text-gray-500 mb-1">User-Agent</label>
                        <input
                          type="text"
                          value={userAgent}
                          onChange={(e) => setUserAgent(e.target.value)}
                          placeholder="留空使用默认浏览器 / AptvPlayer UA"
                          className={`${inputCls} text-xs py-1.5 font-mono`}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-gray-500 mb-1">Cookie</label>
                        <input
                          type="text"
                          value={cookie}
                          onChange={(e) => setCookie(e.target.value)}
                          placeholder="key=value; ..."
                          className={`${inputCls} text-xs py-1.5 font-mono`}
                        />
                      </div>
                    </>
                  )}
                  <div>
                    <label className="block text-[11px] text-gray-500 mb-1">
                      外挂字幕路径或 URL（每行一条）
                    </label>
                    <textarea
                      rows={2}
                      value={subtitleInput}
                      onChange={(e) => setSubtitleInput(e.target.value)}
                      placeholder="/path/to/sub.ass 或 https://example.com/sub.srt"
                      className={`${inputCls} text-xs py-1.5 font-mono resize-none`}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 flex-wrap">
            {rawInput.trim() && detectedKind !== 'local' && (
              <button
                type="button"
                onClick={() => void handleCheckLiveness()}
                disabled={checkingLink || loading}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium bg-sky-500/15 hover:bg-sky-500/25 text-sky-600 dark:text-sky-300 border border-sky-500/25 disabled:opacity-50 transition-colors"
              >
                {checkingLink ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ShieldCheck className="w-4 h-4" />
                )}
                <span>检测有效性</span>
              </button>
            )}
            {detectedKind === 'quark' && (
              <button
                type="button"
                onClick={handleTransfer}
                disabled={transferring || loading}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium bg-purple-600/15 hover:bg-purple-600/25 text-purple-600 dark:text-purple-300 border border-purple-500/30 disabled:opacity-50 transition-colors"
              >
                {transferring ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <FolderDown className="w-4 h-4" />
                )}
                <span>仅转存</span>
              </button>
            )}
            <button
              type="submit"
              disabled={loading || transferring}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl text-sm font-semibold bg-brand-600 hover:bg-brand-500 text-white shadow-md shadow-brand-600/25 disabled:opacity-50 transition-colors"
            >
              {loading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4 fill-white" />
              )}
              <span>
                {loading
                  ? '解析中...'
                  : isNetdisk
                    ? '解析并播放'
                    : '开始播放'}
              </span>
            </button>
          </div>
        </form>
    </Modal>
  );
};
