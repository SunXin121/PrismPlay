/**
 * Canonical adapter for ephemeral UI-chrome `localStorage` keys.
 * Domain/business settings live in SQLite `AppSettings` (ADR-002).
 */

export const STORAGE_KEYS = {
  SIDEBAR_COLLAPSED: 'prismplay_sidebar_collapsed',
  ANNOUNCEMENT_ACK_VERSION: 'prismplay_announcement_ack_version',
} as const;

export function getSidebarCollapsed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(STORAGE_KEYS.SIDEBAR_COLLAPSED) === '1';
  } catch {
    return false;
  }
}

export function setSidebarCollapsed(collapsed: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEYS.SIDEBAR_COLLAPSED, collapsed ? '1' : '0');
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

export function getAnnouncementAckVersion(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(STORAGE_KEYS.ANNOUNCEMENT_ACK_VERSION);
  } catch {
    return null;
  }
}

export function setAnnouncementAckVersion(versionToken: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEYS.ANNOUNCEMENT_ACK_VERSION, versionToken);
  } catch {
    // ignore
  }
}
