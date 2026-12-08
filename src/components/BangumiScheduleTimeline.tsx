import React, { useCallback, useEffect, useState } from 'react';
import { Clock, Globe, RefreshCw, Sparkles } from 'lucide-react';
import { VideoCard } from '@/components/VideoCard';
import { api, buildBangumiImageUrl, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { useApp } from '@/store/appStore';
import type { AnimeScheduleData, AnimeScheduleItem } from '@/types';

const WEEKDAY_ORDER = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const SOURCE_LABELS: Record<string, string> = {
  auto: '自动降级',
  anilist: 'AniList',
  bangumi: 'Bangumi + LiveChart',
  yuc: "YuC's Anime List",
};
const SEASON_CN: Record<string, string> = {
  winter: '1月冬番',
  spring: '4月春番',
  summer: '7月夏番',
  fall: '10月秋番',
};

interface BangumiScheduleTimelineProps {
  weekday: string;
}

const TimelineSkeleton: React.FC = () => (
  <div className="space-y-6 animate-pulse">
    <div className="flex items-center gap-2">
      <div className="h-5 w-24 rounded bg-gray-200 dark:bg-gray-800" />
      <div className="h-4 w-32 rounded bg-gray-200 dark:bg-gray-800" />
    </div>
    <div className="relative space-y-6">
      <div className="absolute left-[4.75rem] top-2 bottom-2 w-px bg-gray-200 dark:bg-gray-800" />
      {[3, 2, 2].map((cnt, row) => (
        <div key={row} className="grid grid-cols-[4rem_1.5rem_1fr] items-start gap-1">
          <div className="h-4 w-11 ml-auto rounded bg-gray-200 dark:bg-gray-800 mt-1" />
          <div className="flex justify-center pt-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-gray-300 dark:bg-gray-700" />
          </div>
          <div className="flex gap-3 overflow-hidden">
            {Array.from({ length: cnt }).map((_, i) => (
              <div key={i} className="w-32 sm:w-36 flex-shrink-0">
                <div className="aspect-[2/3] rounded-xl bg-gray-200 dark:bg-gray-800" />
                <div className="mt-2 h-3.5 w-3/4 rounded bg-gray-200 dark:bg-gray-800" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  </div>
);

export const BangumiScheduleTimeline: React.FC<BangumiScheduleTimelineProps> = ({ weekday }) => {
  const { settings, proxyPort, navigate, favoriteKeys, toggleFavorite } = useApp();
  const [sourceChoice, setSourceChoice] = useState<string>(
    settings.anime?.scheduleSource || 'auto'
  );
  const [data, setData] = useState<AnimeScheduleData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadSchedule = useCallback(
    async (src: string, force = false) => {
      if (!isTauriRuntime()) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setError('');
      try {
        const res = await api.animeSchedule(src, force);
        setData(res);
      } catch (e) {
        setError(getErrorMessage(e, '新番时刻表加载失败'));
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void loadSchedule(sourceChoice, false);
  }, [sourceChoice, loadSchedule]);

  const renderCard = (item: AnimeScheduleItem) => {
    const displayTitle = item.nameCn?.trim() || item.name;
    const orig = item.nameCn?.trim() && item.name !== item.nameCn ? item.name : undefined;
    const isUpcoming = item.airingAt != null && item.airingAt * 1000 > Date.now();
    const caption =
      item.episode != null
        ? `${isUpcoming ? '预计 ' : ''}第 ${item.episode} 集`
        : item.scheduleLabel || undefined;
    const ratingNum = item.rating ? Number(item.rating) : undefined;
    const yr = item.airDate?.slice(0, 4) || (data ? String(data.year) : '');
    const posterUrl = buildBangumiImageUrl(item.poster, settings.anime, proxyPort);
    const favKey = item.bangumiId ? `bgm:${item.bangumiId}` : `anime:${displayTitle}`;

    return (
      <div key={`${item.id}-${item.time ?? 'u'}`} className="w-32 sm:w-40 flex-shrink-0 group relative">
        <VideoCard
          title={displayTitle}
          originalTitle={orig}
          posterUrl={posterUrl}
          fallbackPosterUrl={item.poster}
          rating={ratingNum && ratingNum > 0 ? ratingNum : undefined}
          year={yr}
          posterCaption={caption}
          badge={item.bangumiId ? 'BGM' : data?.source?.toUpperCase()}
          isFavorited={favoriteKeys.has(favKey)}
          onToggleFavorite={() =>
            void toggleFavorite({
              key: favKey,
              itemType: 'bangumi',
              title: displayTitle,
              poster: item.poster,
              year: yr,
              voteAverage: ratingNum || 0,
              mediaType: 'tv',
              searchTitle: displayTitle,
              source: 'bangumi',
              sourceName: '新番时刻表',
            })
          }
          onClick={() =>
            navigate({
              name: 'detail',
              mediaType: 'tv',
              bangumiId: item.bangumiId ?? undefined,
              title: displayTitle,
              seed: {
                title: displayTitle,
                originalTitle: orig,
                posterUrl: item.poster,
                year: yr,
                voteAverage: ratingNum || 0,
                bangumiId: item.bangumiId ?? undefined,
              },
            })
          }
        />
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Schedule source toolbar */}
      <div className="flex items-center justify-between gap-3 flex-wrap px-3.5 py-2.5 rounded-2xl bg-white/70 dark:bg-gray-900/60 border border-gray-200/70 dark:border-gray-800 text-xs">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1 text-gray-500 dark:text-gray-400 font-medium">
            <Clock className="w-3.5 h-3.5 text-brand-500" />
            北京时间 (UTC+8)
          </span>
          {data && (
            <span className="px-2 py-0.5 rounded-full bg-brand-500/12 text-brand-700 dark:text-brand-300 font-semibold border border-brand-500/25">
              {data.year} {SEASON_CN[data.season] || data.season} · 当前源：
              {SOURCE_LABELS[data.source] || data.source}
              {data.fromCache ? ' (缓存)' : ''}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center rounded-full bg-gray-100 dark:bg-gray-800 p-0.5 border border-gray-200/70 dark:border-gray-700/70">
            {(['auto', 'anilist', 'bangumi', 'yuc'] as const).map((src) => (
              <button
                key={src}
                type="button"
                onClick={() => setSourceChoice(src)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors ${
                  sourceChoice === src
                    ? 'bg-brand-500 text-white shadow-sm'
                    : 'text-gray-600 dark:text-gray-300 hover:text-brand-600'
                }`}
              >
                {src === 'auto'
                  ? 'Auto'
                  : src === 'anilist'
                    ? 'AniList'
                    : src === 'bangumi'
                      ? 'BGM'
                      : 'YuC'}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadSchedule(sourceChoice, true)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 disabled:opacity-50"
            title="强制刷新时刻表"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {data?.fallbackErrors && data.fallbackErrors.length > 0 && (
        <div className="px-3.5 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-700 dark:text-amber-300">
          自动降级记录：{data.fallbackErrors.join(' ； ')}
        </div>
      )}

      {loading ? (
        <TimelineSkeleton />
      ) : error ? (
        <div className="py-16 text-center space-y-3 rounded-2xl bg-white/60 dark:bg-gray-900/50 border border-gray-200/70 dark:border-gray-800">
          <p className="text-sm text-red-500">{error}</p>
          <p className="text-xs text-gray-400">
            可尝试切换上方时刻表源（Auto / AniList / BGM / YuC）或在设置中心配置代理
          </p>
          <button
            type="button"
            onClick={() => void loadSchedule(sourceChoice, true)}
            className="px-4 py-1.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
          >
            重新加载
          </button>
        </div>
      ) : data ? (
        (() => {
          const dayIdx = Math.max(0, WEEKDAY_ORDER.indexOf(weekday));
          const day = data.days[dayIdx] || data.days[0];
          const dayUnknown =
            day?.unknown && day.unknown.length > 0
              ? day.unknown
              : data.unknown.filter((it) => it.weekday === dayIdx);
          const totalToday =
            (day?.slots.reduce((s, slot) => s + slot.items.length, 0) ?? 0) + dayUnknown.length;

          return (
            <div className="space-y-8">
              <div className="flex items-baseline gap-2.5">
                <h2 className="text-lg font-bold">{day?.cn}</h2>
                {day?.date && (
                  <span className="text-xs font-mono text-gray-400">{day.date}</span>
                )}
                <span className="text-xs text-gray-500 dark:text-gray-400">
                  共 {totalToday} 部更新
                </span>
              </div>

              {totalToday === 0 ? (
                <div className="py-14 text-center text-sm text-gray-400 rounded-2xl border border-dashed border-gray-300 dark:border-gray-800">
                  {day?.cn}暂无已收录的放送番剧
                </div>
              ) : (
                <>
                  {day.slots.length > 0 && (
                    <div className="relative space-y-6">
                      <div className="absolute left-[4.75rem] top-2 bottom-2 w-px bg-gradient-to-b from-brand-500/60 via-gray-300 dark:via-gray-700 to-transparent" />
                      {day.slots.map((slot) => (
                        <div
                          key={slot.time}
                          className="relative grid grid-cols-[4rem_1.5rem_1fr] items-start gap-1"
                        >
                          <div className="text-right pr-2 pt-0.5 text-xs font-mono font-bold text-brand-600 dark:text-brand-400 tabular-nums">
                            {slot.time}
                          </div>
                          <div className="flex justify-center pt-1.5">
                            <span className="w-2.5 h-2.5 rounded-full bg-brand-500 ring-4 ring-brand-500/20" />
                          </div>
                          <div className="flex gap-3.5 overflow-x-auto scrollbar-hide pb-2">
                            {slot.items.map(renderCard)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {dayUnknown.length > 0 && (
                    <div className="space-y-3 pt-2 border-t border-gray-200/60 dark:border-gray-800">
                      <h3 className="text-sm font-bold text-gray-600 dark:text-gray-300 flex items-center gap-1.5">
                        <Sparkles className="w-4 h-4 text-amber-500" />
                        <span>待确认具体时段 ({dayUnknown.length})</span>
                      </h3>
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7 gap-4">
                        {dayUnknown.map((it) => (
                          <div key={it.id} className="w-full">
                            {renderCard(it)}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}

              {data.online && data.online.length > 0 && (
                <div className="space-y-3 pt-4 border-t border-gray-200/60 dark:border-gray-800">
                  <h3 className="text-sm font-bold text-gray-700 dark:text-gray-200 flex items-center gap-1.5">
                    <Globe className="w-4 h-4 text-sky-500" />
                    <span>网络放送 & 其他 ({data.online.length})</span>
                  </h3>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7 gap-4">
                    {data.online.map((it) => (
                      <div key={it.id} className="w-full">
                        {renderCard(it)}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })()
      ) : null}
    </div>
  );
};
