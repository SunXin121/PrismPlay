import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Megaphone, X } from 'lucide-react';
import type { HomeSettings } from '@/types';

const ACK_KEY = 'prismplay_announcement_ack_version';
let shownInThisSession = false;

interface AnnouncementModalProps {
  home: HomeSettings;
  settingsLoaded: boolean;
  forceOpen?: boolean;
  onForceClose?: () => void;
}

/**
 * Site Announcement modal supporting `once` (persisted by announcement version)
 * and `every` (shown once per app session start). (T2.5)
 */
export const AnnouncementModal: React.FC<AnnouncementModalProps> = ({
  home,
  settingsLoaded,
  forceOpen = false,
  onForceClose,
}) => {
  const [autoOpen, setAutoOpen] = useState(false);

  const hasContent = Boolean(home.announcementContent?.trim());
  const versionToken = `${home.announcementVersion || '1'}:${home.announcementTitle}:${home.announcementContent?.length ?? 0}`;

  useEffect(() => {
    if (!settingsLoaded || !home.announcementEnabled || !hasContent) return;
    if (home.announcementMode === 'every') {
      if (!shownInThisSession) {
        shownInThisSession = true;
        setAutoOpen(true);
      }
      return;
    }
    try {
      const ack = localStorage.getItem(ACK_KEY);
      if (ack !== versionToken) {
        setAutoOpen(true);
      }
    } catch {
      if (!shownInThisSession) {
        shownInThisSession = true;
        setAutoOpen(true);
      }
    }
  }, [
    settingsLoaded,
    home.announcementEnabled,
    home.announcementMode,
    hasContent,
    versionToken,
  ]);

  const isOpen = forceOpen || autoOpen;

  const dismiss = () => {
    if (home.announcementMode !== 'every') {
      try {
        localStorage.setItem(ACK_KEY, versionToken);
      } catch {
        // ignore
      }
    }
    shownInThisSession = true;
    setAutoOpen(false);
    onForceClose?.();
  };

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, versionToken]);

  if (!isOpen || !hasContent || typeof document === 'undefined') return null;

  return createPortal(
    <div
      onClick={dismiss}
      className="fixed inset-0 z-[9996] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fade-in"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl overflow-hidden bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 shadow-2xl"
      >
        <div className="flex items-center justify-between px-5 py-4 bg-gradient-to-r from-brand-500/15 via-brand2-500/10 to-transparent border-b border-gray-200/70 dark:border-gray-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-brand-500 text-white flex items-center justify-center flex-shrink-0 shadow-sm">
              <Megaphone className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-gray-900 dark:text-white truncate">
                {home.announcementTitle?.trim() || '站点公告'}
              </h3>
              <p className="text-[10px] text-gray-500 dark:text-gray-400">
                {home.announcementMode === 'every' ? '每次启动提示' : '单次提示（关闭后不再弹出）'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={dismiss}
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-200/60 dark:hover:bg-gray-800"
            aria-label="关闭公告"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 max-h-[60vh] overflow-y-auto text-sm text-gray-700 dark:text-gray-200 leading-relaxed whitespace-pre-line break-words">
          {home.announcementContent}
        </div>

        <div className="px-5 py-3.5 border-t border-gray-200/70 dark:border-gray-800 flex justify-end">
          <button
            type="button"
            onClick={dismiss}
            className="px-5 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white shadow-sm transition-colors"
          >
            我知道了
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
