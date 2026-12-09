import React, { Suspense, lazy } from 'react';
import { Loader2 } from 'lucide-react';
import { DownloadBubble } from '@/components/DownloadBubble';
import { GlobalErrorIndicator } from '@/components/GlobalErrorIndicator';
import { NotificationPanel } from '@/components/NotificationPanel';
import { PageLayout } from '@/components/PageLayout';
import { QuickPlayModal } from '@/components/QuickPlayModal';
import { ToastContainer } from '@/components/Toast';
import { TopProgressBar } from '@/components/TopProgressBar';
import { HomePage } from '@/pages/HomePage';
import { useApp } from '@/store/appStore';

const AdvancedRecommendationPage = lazy(() =>
  import('@/pages/AdvancedRecommendationPage').then((m) => ({
    default: m.AdvancedRecommendationPage,
  }))
);
const DetailPage = lazy(() =>
  import('@/pages/DetailPage').then((m) => ({ default: m.DetailPage }))
);
const DiscoverPage = lazy(() =>
  import('@/pages/DiscoverPage').then((m) => ({ default: m.DiscoverPage }))
);
const DownloadsPage = lazy(() =>
  import('@/pages/DownloadsPage').then((m) => ({ default: m.DownloadsPage }))
);
const DuanjuPage = lazy(() =>
  import('@/pages/DuanjuPage').then((m) => ({ default: m.DuanjuPage }))
);
const DuanjuPlayPage = lazy(() =>
  import('@/pages/DuanjuPlayPage').then((m) => ({ default: m.DuanjuPlayPage }))
);
const LibraryPage = lazy(() =>
  import('@/pages/LibraryPage').then((m) => ({ default: m.LibraryPage }))
);
const LivePage = lazy(() =>
  import('@/pages/LivePage').then((m) => ({ default: m.LivePage }))
);
const PlayPage = lazy(() =>
  import('@/pages/PlayPage').then((m) => ({ default: m.PlayPage }))
);
const SearchPage = lazy(() =>
  import('@/pages/SearchPage').then((m) => ({ default: m.SearchPage }))
);
const SettingsPage = lazy(() =>
  import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);
const SourceSearchPage = lazy(() =>
  import('@/pages/SourceSearchPage').then((m) => ({ default: m.SourceSearchPage }))
);
const WarningPage = lazy(() =>
  import('@/pages/WarningPage').then((m) => ({ default: m.WarningPage }))
);
const WebLivePage = lazy(() =>
  import('@/pages/WebLivePage').then((m) => ({ default: m.WebLivePage }))
);

const RouteLoadingFallback: React.FC = () => (
  <div className="flex items-center justify-center py-24 text-xs text-gray-500 dark:text-gray-400">
    <Loader2 className="w-5 h-5 animate-spin text-brand-500 mr-2" />
    <span>加载页面模块中...</span>
  </div>
);

export const App: React.FC = () => {
  const { route, notificationPanelOpen, setNotificationPanelOpen } = useApp();

  const renderPage = () => {
    switch (route.name) {
      case 'home':
        return <HomePage />;
      case 'discover':
        return (
          <DiscoverPage
            key={route.category}
            category={route.category}
            initialView={route.view}
          />
        );
      case 'search':
        return <SearchPage initialQuery={route.query} initialTab={route.tab} />;
      case 'source-search':
        return <SourceSearchPage />;
      case 'advanced-recommendation':
        return <AdvancedRecommendationPage initialSource={route.source} />;
      case 'detail':
        return (
          <DetailPage
            key={`${route.mediaType}-${route.id ?? ''}-${route.doubanId ?? ''}-${route.bangumiId ?? ''}-${route.title ?? ''}`}
            mediaType={route.mediaType}
            id={route.id}
            doubanId={route.doubanId}
            bangumiId={route.bangumiId}
            initialTitle={route.title}
            seed={route.seed}
          />
        );
      case 'play':
        return (
          <PlayPage
            key={route.sessionId}
            sessionId={route.sessionId}
            initialMeta={route.meta}
            initialSession={route.session}
          />
        );
      case 'live':
        return (
          <LivePage
            initialSourceKey={route.sourceKey}
            initialChannelKey={route.channelKey}
          />
        );
      case 'web-live':
        return (
          <WebLivePage
            initialPlatform={route.platform}
            initialRoomId={route.roomId}
          />
        );
      case 'duanju':
        return <DuanjuPage initialSourceKey={route.sourceKey} />;
      case 'duanju-play':
        return (
          <DuanjuPlayPage
            key={`${route.sourceKey}+${route.itemId}`}
            sourceKey={route.sourceKey}
            itemId={route.itemId}
            initialTitle={route.title}
            initialPoster={route.poster}
            initialEpisodeIndex={route.initialEpisodeIndex}
            initialSession={route.session}
          />
        );
      case 'downloads':
        return <DownloadsPage />;
      case 'warning':
        return <WarningPage />;
      case 'library':
        return <LibraryPage initialTab={route.tab} />;
      case 'settings':
        return <SettingsPage initialTab={route.tab} />;
      default:
        return <HomePage />;
    }
  };

  return (
    <>
      <TopProgressBar />
      <GlobalErrorIndicator />
      <PageLayout>
        <Suspense fallback={<RouteLoadingFallback />}>{renderPage()}</Suspense>
        <DownloadBubble />
        <NotificationPanel
          open={notificationPanelOpen}
          onClose={() => setNotificationPanelOpen(false)}
        />
        <QuickPlayModal />
        <ToastContainer />
      </PageLayout>
    </>
  );
};

export default App;
