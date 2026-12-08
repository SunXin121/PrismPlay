import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, MessageSquareText, Settings, Star, ThumbsUp, User } from 'lucide-react';
import { api, buildDoubanImageUrl, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { useApp } from '@/store/appStore';
import type { DoubanComment } from '@/types';

interface DoubanCommentsProps {
  doubanId?: string | null;
  mediaType?: 'movie' | 'tv' | string;
  titleHint?: string;
  lightText?: boolean;
}

const PAGE_LIMIT = 20;

/**
 * Paginated Douban short comments component (T2.8).
 * Strictly honors global `settings.douban.enableComments`: when disabled,
 * mounts nothing and fires ZERO network requests.
 */
const DoubanCommentsInner: React.FC<DoubanCommentsProps> = ({
  doubanId,
  mediaType,
  titleHint,
  lightText = false,
}) => {
  const { settings, proxyPort, navigate } = useApp();
  const enabled = settings.douban?.enableComments !== false;

  const [resolvedId, setResolvedId] = useState<string>(doubanId?.trim() || '');
  const [sort, setSort] = useState<'hot' | 'time'>('hot');
  const [started, setStarted] = useState(false);
  const [comments, setComments] = useState<DoubanComment[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [channel, setChannel] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setResolvedId(doubanId?.trim() || '');
    setStarted(false);
    setComments([]);
    setTotal(0);
    setHasMore(false);
    setError('');
    setChannel('');
  }, [doubanId, titleHint]);

  const fetchPage = useCallback(
    async (startIndex: number, targetSort: 'hot' | 'time', explicitId?: string) => {
      if (!enabled || !isTauriRuntime()) return;
      setLoading(true);
      setError('');
      try {
        let idToUse = (explicitId ?? resolvedId).trim();
        if (!idToUse && titleHint?.trim()) {
          const hits = await api.doubanSearch(titleHint.trim());
          if (hits.length > 0) {
            idToUse = hits[0].id;
            setResolvedId(idToUse);
          }
        }
        if (!idToUse) {
          setError('未自动匹配到豆瓣条目，可在上方点击「元数据纠错」手动绑定豆瓣 ID');
          setHasMore(false);
          return;
        }
        const res = await api.doubanComments({
          id: idToUse,
          mediaType: mediaType === 'tv' ? 'tv' : 'movie',
          start: startIndex,
          limit: PAGE_LIMIT,
          sort: targetSort,
        });
        setChannel(res.channel || '');
        setTotal(res.total);
        setHasMore(res.hasMore && res.comments.length > 0);
        if (startIndex === 0) {
          setComments(res.comments);
        } else {
          setComments((prev) => {
            const seen = new Set(prev.map((c) => c.id));
            const next = [...prev];
            for (const c of res.comments) {
              if (!seen.has(c.id)) {
                seen.add(c.id);
                next.push(c);
              }
            }
            return next;
          });
        }
      } catch (e) {
        setError(getErrorMessage(e, '获取豆瓣短评失败'));
      } finally {
        setLoading(false);
      }
    },
    [enabled, mediaType, resolvedId, titleHint]
  );

  // Global switch OFF -> hide section and issue zero requests
  if (!enabled) return null;
  if (!doubanId?.trim() && !titleHint?.trim()) return null;

  return (
    <section
      className={`rounded-2xl border overflow-hidden ${
        lightText
          ? 'bg-black/58 border-white/15 text-white'
          : 'bg-white/75 dark:bg-gray-900/65 border-gray-200/70 dark:border-gray-800 shadow-sm'
      }`}
    >
      <div
        className={`flex items-center justify-between gap-3 flex-wrap px-5 py-3.5 border-b ${
          lightText ? 'border-white/15' : 'border-gray-200/70 dark:border-gray-800'
        }`}
      >
        <div className="flex items-center gap-2">
          <MessageSquareText className="w-4 h-4 text-brand-500" />
          <h3 className="text-base font-bold">豆瓣短评</h3>
          {total > 0 && (
            <span
              className={`text-xs font-mono ${
                lightText ? 'text-white/70' : 'text-gray-500 dark:text-gray-400'
              }`}
            >
              ({total.toLocaleString()} 条)
            </span>
          )}
          {channel && (
            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-brand-500/12 text-brand-600 dark:text-brand-400">
              {channel}
            </span>
          )}
        </div>

        {started && (
          <div
            className={`inline-flex rounded-full p-0.5 text-[11px] ${
              lightText ? 'bg-white/12' : 'bg-gray-200/70 dark:bg-gray-800'
            }`}
          >
            {(
              [
                { id: 'hot', label: '热门' },
                { id: 'time', label: '最新' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setSort(opt.id);
                  void fetchPage(0, opt.id);
                }}
                className={`px-2.5 py-0.5 rounded-full font-medium transition-colors ${
                  sort === opt.id
                    ? 'bg-brand-500 text-white'
                    : lightText
                      ? 'text-white/75 hover:text-white'
                      : 'text-gray-600 dark:text-gray-300'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="p-5">
        {!started ? (
          <div className="py-6 flex flex-col items-center justify-center gap-3 text-center">
            <p
              className={`text-xs ${lightText ? 'text-white/75' : 'text-gray-500 dark:text-gray-400'}`}
            >
              按需加载豆瓣短评（可在「设置 → 多源元数据与分类 → 豆瓣」全局关闭）
            </p>
            <button
              type="button"
              onClick={() => {
                setStarted(true);
                void fetchPage(0, sort);
              }}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white shadow-sm transition-colors"
            >
              <MessageSquareText className="w-3.5 h-3.5" />
              <span>查看豆瓣短评</span>
            </button>
          </div>
        ) : loading && comments.length === 0 ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs opacity-75">
            <Loader2 className="w-4 h-4 animate-spin text-brand-500" />
            <span>正在加载豆瓣短评...</span>
          </div>
        ) : error && comments.length === 0 ? (
          <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-400 space-y-2.5">
            <div>{error}</div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => void fetchPage(0, sort)}
                className="px-3 py-1 rounded-lg bg-brand-600 hover:bg-brand-500 text-white font-semibold"
              >
                重试
              </button>
              <button
                type="button"
                onClick={() => navigate({ name: 'settings', tab: 'tmdb' })}
                className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-current border border-current/20"
              >
                <Settings className="w-3 h-3" />
                <span>切换豆瓣代理 / Cookie</span>
              </button>
            </div>
          </div>
        ) : comments.length === 0 ? (
          <div className="py-8 text-center text-xs opacity-65">暂无短评内容</div>
        ) : (
          <div className="space-y-4">
            <div
              className={`divide-y ${
                lightText ? 'divide-white/15' : 'divide-gray-200/60 dark:divide-gray-800/80'
              }`}
            >
              {comments.map((c) => {
                const avatar = c.userAvatar
                  ? buildDoubanImageUrl(c.userAvatar, settings.douban, proxyPort)
                  : '';
                return (
                  <article key={c.id} className="py-3.5 first:pt-0 last:pb-0 flex gap-3">
                    <div className="w-9 h-9 rounded-full overflow-hidden bg-gray-200 dark:bg-gray-800 flex-shrink-0 flex items-center justify-center">
                      {avatar ? (
                        <img
                          src={avatar}
                          alt={c.userName}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <User className="w-4 h-4 text-gray-400" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold">{c.userName || '豆瓣用户'}</span>
                          {c.rating != null && c.rating > 0 && (
                            <span
                              className="inline-flex items-center gap-0.5"
                              title={`${c.rating} 星`}
                            >
                              {[1, 2, 3, 4, 5].map((s) => (
                                <Star
                                  key={s}
                                  className={`w-3 h-3 ${
                                    s <= c.rating!
                                      ? 'fill-amber-400 text-amber-400'
                                      : 'text-gray-300 dark:text-gray-700'
                                  }`}
                                />
                              ))}
                            </span>
                          )}
                          {c.time && (
                            <span
                              className={`text-[11px] font-mono ${
                                lightText ? 'text-white/60' : 'text-gray-400'
                              }`}
                            >
                              {c.time}
                            </span>
                          )}
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 text-[11px] tabular-nums ${
                            lightText ? 'text-white/70' : 'text-gray-500 dark:text-gray-400'
                          }`}
                        >
                          <ThumbsUp className="w-3 h-3" />
                          {c.votes}
                        </span>
                      </div>
                      <p
                        className={`text-xs sm:text-sm leading-relaxed break-words whitespace-pre-line ${
                          lightText ? 'text-white/90' : 'text-gray-700 dark:text-gray-200'
                        }`}
                      >
                        {c.content}
                      </p>
                    </div>
                  </article>
                );
              })}
            </div>

            {error && <div className="text-xs text-red-400 text-center">{error}</div>}

            {hasMore && (
              <div className="pt-1 flex justify-center">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void fetchPage(comments.length, sort)}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-full text-xs font-medium bg-brand-500/15 hover:bg-brand-500/25 text-brand-600 dark:text-brand-300 border border-brand-500/30 disabled:opacity-50"
                >
                  {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {loading ? '加载中...' : `加载更多短评（已加载 ${comments.length} 条）`}
                  </span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};

export const DoubanComments = React.memo(DoubanCommentsInner);
