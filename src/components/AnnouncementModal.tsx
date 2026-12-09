import React, { useEffect, useState } from 'react';
import { Megaphone, X } from 'lucide-react';
import { Modal } from '@/components/Modal';
import { getAnnouncementAckVersion, setAnnouncementAckVersion } from '@/lib/storageKeys';
import type { HomeSettings } from '@/types';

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
    const ack = getAnnouncementAckVersion();
    if (ack !== versionToken) {
      setAutoOpen(true);
    }
  }, [
    settingsLoaded,
    home.announcementEnabled,
    home.announcementMode,
    hasContent,
    versionToken,
  ]);

  const isOpen = (forceOpen || autoOpen) && hasContent;

  const dismiss = () => {
    if (home.announcementMode !== 'every') {
      setAnnouncementAckVersion(versionToken);
    }
    shownInThisSession = true;
    setAutoOpen(false);
    onForceClose?.();
  };

  return (
    <Modal open={isOpen} onClose={dismiss} panelClassName="max-w-md overflow-hidden">
      <div className="flex items-center justify-between px-5 py-4 bg-gradient-to-r from-brand-500/15 via-brand2-500/10 to-transparent border-b border-gray-200/70 dark:border-gray-800">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-brand-500 text-white flex items-center justify-center flex-shrink-0 shadow-sm">
            <Megaphone className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base font-bold text-gray-900 dark:text-gray-100 truncate">
              {home.announcementTitle || '站点公告'}
            </h3>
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
    </Modal>
  );
};
