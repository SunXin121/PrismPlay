import React, { useMemo } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Link2,
  Moon,
  Settings,
  Sun,
} from 'lucide-react';
import { MobileBottomNav } from './MobileBottomNav';
import { MobileHeader } from './MobileHeader';
import { Sidebar } from './Sidebar';
import { useApp, useVideoCutout } from '@/store/appStore';
import type { VideoCutoutRect } from '@/types';

/**
 * Build an even-odd polygon clip-path that covers the entire viewport EXCEPT
 * the embedded player's rounded rectangle, exposing the underlying GtkGLArea
 * video frame while keeping the rest of the window opaque (zero wallpaper bleed).
 */
function buildCutoutClipPath(rect: VideoCutoutRect | null): string | undefined {
  if (!rect || !rect.visible) return undefined;
  const vw = Math.max(1, rect.viewportWidth);
  const vh = Math.max(1, rect.viewportHeight);
  if (
    rect.width < 2 ||
    rect.height < 2 ||
    rect.x >= vw ||
    rect.y >= vh ||
    rect.x + rect.width <= 0 ||
    rect.y + rect.height <= 0
  ) {
    return undefined;
  }

  const r = Math.max(0, Math.min(rect.radius, rect.width / 2, rect.height / 2));

  // Fullscreen / web-fullscreen cutout covering the entire viewport
  if (
    rect.x <= 0.5 &&
    rect.y <= 0.5 &&
    rect.x + rect.width >= vw - 0.5 &&
    rect.y + rect.height >= vh - 0.5 &&
    r < 1
  ) {
    return 'inset(100%)';
  }

  const x0 = rect.x;
  const y0 = rect.y;
  const x1 = rect.x + rect.width;
  const y1 = rect.y + rect.height;

  const hole: string[] = [];
  if (r < 1) {
    hole.push(
      `${x0.toFixed(1)}px ${y0.toFixed(1)}px`,
      `${x1.toFixed(1)}px ${y0.toFixed(1)}px`,
      `${x1.toFixed(1)}px ${y1.toFixed(1)}px`,
      `${x0.toFixed(1)}px ${y1.toFixed(1)}px`,
      `${x0.toFixed(1)}px ${y0.toFixed(1)}px`
    );
  } else {
    const steps = 6;
    const pushArc = (cx: number, cy: number, startRad: number, endRad: number) => {
      for (let i = 0; i <= steps; i++) {
        const a = startRad + ((endRad - startRad) * i) / steps;
        hole.push(`${(cx + Math.cos(a) * r).toFixed(1)}px ${(cy + Math.sin(a) * r).toFixed(1)}px`);
      }
    };
    pushArc(x1 - r, y0 + r, -Math.PI / 2, 0);
    pushArc(x1 - r, y1 - r, 0, Math.PI / 2);
    pushArc(x0 + r, y1 - r, Math.PI / 2, Math.PI);
    pushArc(x0 + r, y0 + r, Math.PI, Math.PI * 1.5);
    hole.push(hole[0]);
  }

  const outer = [
    `0px 0px`,
    `${vw.toFixed(1)}px 0px`,
    `${vw.toFixed(1)}px ${vh.toFixed(1)}px`,
    `0px ${vh.toFixed(1)}px`,
    `0px 0px`,
  ];

  return `polygon(evenodd, ${outer.join(', ')}, ${hole.join(', ')})`;
}

export const PageLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    settings,
    toggleTheme,
    route,
    canGoBack,
    canGoForward,
    goBack,
    goForward,
    navigate,
    sidebarCollapsed,
    setQuickPlayOpen,
    playBackdropUrl,
    hideNavigation,
  } = useApp();
  const videoCutout = useVideoCutout();

  const isPlayPage = route.name === 'play';
  const isDuanjuPlayPage = route.name === 'duanju-play';
  const isEmbeddedRoute =
    isPlayPage || route.name === 'live' || route.name === 'web-live' || isDuanjuPlayPage;
  const showPlayBack = canGoBack && isPlayPage;
  const isEmbeddedCutout = Boolean(videoCutout?.visible);
  const useClippedBackground = isEmbeddedRoute || isEmbeddedCutout;

  const bgClipPath = useMemo(
    () => (isEmbeddedCutout ? buildCutoutClipPath(videoCutout) : undefined),
    [isEmbeddedCutout, videoCutout]
  );

  const hideBackgroundLayer =
    isEmbeddedCutout && (bgClipPath === 'inset(100%)' || (hideNavigation && !isDuanjuPlayPage));

  const isDark = settings.theme !== 'light';
  const hasDarkBackdrop = isPlayPage && Boolean(playBackdropUrl) && isDark;

  return (
    <div
      className={`relative min-h-screen w-full text-gray-900 dark:text-gray-100 transition-colors duration-200 ${
        useClippedBackground ? 'bg-transparent' : 'prism-bg-light prism-bg-dark'
      }`}
    >
      {/* Clipped background & blurred backdrop (unmounted when occluded/fullscreen to free GPU layer) */}
      {useClippedBackground && !hideBackgroundLayer && (
        <div
          className={`fixed inset-0 z-0 pointer-events-none overflow-hidden ${
            isDuanjuPlayPage ? 'bg-black' : 'prism-bg-light prism-bg-dark'
          }`}
          style={bgClipPath ? { clipPath: bgClipPath, WebkitClipPath: bgClipPath } : undefined}
        >
          {isPlayPage && playBackdropUrl && (
            <>
              <div
                className="absolute -inset-5 bg-cover bg-center bg-no-repeat"
                style={{
                  backgroundImage: `url(${JSON.stringify(playBackdropUrl)})`,
                  filter: isDark
                    ? 'blur(8px) brightness(0.58)'
                    : 'blur(8px) saturate(1.1) brightness(1.12)',
                }}
              />
              <div
                className={
                  isDark
                    ? 'absolute inset-0 bg-black/35'
                    : 'absolute inset-0 bg-gradient-to-b from-white/55 via-white/65 to-white/75'
                }
                style={
                  isDark
                    ? undefined
                    : {
                        background:
                          'linear-gradient(180deg, color-mix(in srgb, var(--theme-bg, #f8fafc) 56%, transparent) 0%, color-mix(in srgb, var(--theme-bg, #f8fafc) 64%, transparent) 55%, color-mix(in srgb, var(--theme-bg, #f8fafc) 74%, transparent) 100%)',
                      }
                }
              />
            </>
          )}
        </div>
      )}

      {/* Desktop Left Sidebar (`hidden md:flex`) */}
      {!hideNavigation && <Sidebar />}

      <div
        className={`relative z-10 min-h-screen flex flex-col transition-all duration-300 ${
          hideNavigation
            ? 'pl-0'
            : sidebarCollapsed
              ? 'pl-0 md:pl-16'
              : 'pl-0 md:pl-64'
        }`}
      >
        {/* PlayPage floating chrome vs Standard desktop/mobile headers */}
        {isPlayPage ? (
          !hideNavigation && (
            <>
              {showPlayBack && (
                <div className="absolute top-3 left-2.5 z-20">
                  <button
                    type="button"
                    onClick={goBack}
                    title="返回 (Alt+←)"
                    className={`w-9 h-9 rounded-full flex items-center justify-center transition-all duration-200 shadow-sm border ${
                      hasDarkBackdrop
                        ? 'bg-black/55 hover:bg-black/70 text-white border-white/20'
                        : 'bg-white/90 hover:bg-white dark:bg-gray-800/90 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 border-gray-200/60 dark:border-gray-700/60'
                    }`}
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                </div>
              )}

              <div className="absolute top-2.5 right-4 z-20 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setQuickPlayOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-brand-600/95 hover:bg-brand-500 text-white shadow-sm transition-colors"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">链接播放</span>
                </button>

                <button
                  type="button"
                  onClick={toggleTheme}
                  title={settings.theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
                  className={`w-8 h-8 rounded-full flex items-center justify-center border transition-colors ${
                    hasDarkBackdrop
                      ? 'bg-black/55 hover:bg-black/70 text-white border-white/20'
                      : 'bg-white/90 hover:bg-white dark:bg-gray-800/90 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300 border-gray-200/60 dark:border-gray-700/60'
                  }`}
                >
                  {settings.theme === 'dark' ? (
                    <Sun className="w-4 h-4 text-amber-400" />
                  ) : (
                    <Moon className="w-4 h-4" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => navigate({ name: 'settings', tab: 'general' })}
                  title="设置"
                  className={`w-8 h-8 rounded-full flex items-center justify-center border transition-colors ${
                    hasDarkBackdrop
                      ? 'bg-black/55 hover:bg-black/70 text-white border-white/20'
                      : 'bg-white/90 hover:bg-white dark:bg-gray-800/90 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300 border-gray-200/60 dark:border-gray-700/60'
                  }`}
                >
                  <Settings className="w-4 h-4" />
                </button>
              </div>
            </>
          )
        ) : (
          <>
            {/* Narrow-screen Mobile Header */}
            {!hideNavigation && <MobileHeader showBackButton={canGoBack} />}

            {/* Desktop Top Floating Header (`hidden md:flex`) */}
            {!hideNavigation && (
              <header
                data-app-chrome="header"
                className="hidden md:flex sticky top-0 z-20 h-14 px-5 sm:px-7 items-center justify-between bg-white/60 dark:bg-black/50 backdrop-blur-xl border-b border-gray-200/40 dark:border-gray-800/40"
              >
              <div className="flex items-center gap-2.5 min-w-0">
                {(canGoBack || canGoForward) && (
                  <div className="inline-flex items-center gap-1 mr-1">
                    <button
                      type="button"
                      disabled={!canGoBack}
                      onClick={goBack}
                      title="后退 (Alt+←)"
                      className="w-8 h-8 rounded-lg inline-flex items-center justify-center bg-gray-100/90 hover:bg-gray-200/90 dark:bg-gray-800/80 dark:hover:bg-gray-700/80 text-gray-700 dark:text-gray-200 disabled:opacity-30 disabled:pointer-events-none transition-colors"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={!canGoForward}
                      onClick={goForward}
                      title="前进 (Alt+→)"
                      className="w-8 h-8 rounded-lg inline-flex items-center justify-center bg-gray-100/90 hover:bg-gray-200/90 dark:bg-gray-800/80 dark:hover:bg-gray-700/80 text-gray-700 dark:text-gray-200 disabled:opacity-30 disabled:pointer-events-none transition-colors"
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setQuickPlayOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white shadow-sm shadow-brand-600/25 transition-colors"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>链接播放</span>
                </button>

                <button
                  type="button"
                  onClick={toggleTheme}
                  title={settings.theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
                  className="w-8 h-8 rounded-full flex items-center justify-center bg-gray-100 hover:bg-gray-200 dark:bg-gray-800/80 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300 transition-colors"
                >
                  {settings.theme === 'dark' ? (
                    <Sun className="w-4 h-4 text-amber-400" />
                  ) : (
                    <Moon className="w-4 h-4 text-slate-600" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => navigate({ name: 'settings', tab: 'general' })}
                  title="设置"
                  className="w-8 h-8 rounded-full flex items-center justify-center bg-gray-100 hover:bg-gray-200 dark:bg-gray-800/80 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300 transition-colors"
                >
                  <Settings className="w-4 h-4" />
                </button>
              </div>
              </header>
            )}
          </>
        )}

        {/* Main View */}
        <main
          className={
            isPlayPage
              ? `flex-1 w-full min-h-0 ${hideNavigation ? '' : 'pb-16 md:pb-0'}`
              : hideNavigation
                ? 'flex-1 w-full min-h-0'
                : 'flex-1 px-4 sm:px-7 py-5 pb-20 md:pb-12 max-w-[1680px] w-full mx-auto'
          }
        >
          {children}
        </main>
      </div>

      {/* Narrow-screen Bottom Navigation (`md:hidden`) */}
      {!hideNavigation && <MobileBottomNav />}
    </div>
  );
};
