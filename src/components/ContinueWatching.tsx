import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { ConfirmDialog } from './ConfirmDialog';
import { ScrollableRow } from './ScrollableRow';
import { VideoCard } from './VideoCard';
import { useApp } from '@/store/appStore';
import { api, buildSmartPosterUrl } from '@/lib/api';
import { formatDuration } from '@/lib/format';

export const ContinueWatching: React.FC = () => {
  const {
    settings,
    proxyPort,
    groupedPlayRecords,
    refreshPlayRecords,
    openPlayRecord,
    showToast,
    navigate,
  } = useApp();
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  if (groupedPlayRecords.length === 0) return null;

  const handleRemove = async (memberIds: string[]) => {
    if (memberIds.length <= 1) {
      await api.deletePlayRecord(memberIds[0]);
    } else {
      await api.deletePlayRecords(memberIds);
    }
    await refreshPlayRecords();
    showToast('已移除播放记录', 'info');
  };

  const handleClearAll = async () => {
    await api.clearPlayRecords();
    await refreshPlayRecords();
    setConfirmClearOpen(false);
    showToast('已清空继续观看记录', 'info');
  };

  return (
    <>
    <ScrollableRow
      title="继续观看"
      actionLabel="查看更多"
      onAction={() => navigate({ name: 'library', tab: 'history' })}
      rightSlot={
        <button
          type="button"
          onClick={() => setConfirmClearOpen(true)}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-gray-400 hover:text-red-500 hover:bg-red-500/10 transition-colors"
          title="清空记录"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>清空</span>
        </button>
      }
    >
      {groupedPlayRecords.slice(0, 15).map((group, idx) => {
        const rec = group.record;
        const pct = rec.durationSec > 0 ? (rec.positionSec / rec.durationSec) * 100 : 0;
        const posterUrl = rec.poster
          ? buildSmartPosterUrl(rec.poster, settings, proxyPort, 'w342')
          : '';
        const fallbackPosterUrl =
          rec.poster && rec.poster.startsWith('http')
            ? buildSmartPosterUrl(rec.poster, settings, proxyPort, 'w780')
            : undefined;
        const epLabel =
          rec.totalEpisodes > 1
            ? `第 ${rec.episodeIndex + 1}/${rec.totalEpisodes} 集`
            : formatDuration(rec.positionSec);

        return (
          <div key={rec.id} className="w-[138px] sm:w-[158px] lg:w-[172px] flex-shrink-0">
            <VideoCard
              title={rec.title}
              posterUrl={posterUrl}
              fallbackPosterUrl={
                fallbackPosterUrl && fallbackPosterUrl !== posterUrl
                  ? fallbackPosterUrl
                  : rec.poster?.startsWith('http')
                    ? rec.poster
                    : undefined
              }
              priority={idx < 6 ? 'high' : 'auto'}
              badge={rec.quality || undefined}
              subText={epLabel}
              progress={pct}
              newEpisodes={rec.newEpisodes}
              onRemove={() => void handleRemove(group.memberIds)}
              onClick={() => void openPlayRecord(rec)}
            />
            <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate mt-0.5 tabular-nums">
              {rec.durationSec > 0
                ? `${formatDuration(rec.positionSec)} / ${formatDuration(rec.durationSec)}`
                : rec.episodeName}
            </p>
          </div>
        );
      })}
    </ScrollableRow>
    <ConfirmDialog
      open={confirmClearOpen}
      title="清空继续观看记录"
      description="确定要清空全部播放历史与观看进度吗？此操作无法撤销。"
      confirmLabel="确认清空"
      onConfirm={handleClearAll}
      onCancel={() => setConfirmClearOpen(false)}
    />
    </>
  );
};
