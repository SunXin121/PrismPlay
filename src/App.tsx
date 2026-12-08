import React from 'react';
import { DownloadBubble } from '@/components/DownloadBubble';
import { GlobalErrorIndicator } from '@/components/GlobalErrorIndicator';
import { NotificationPanel } from '@/components/NotificationPanel';
import { PageLayout } from '@/components/PageLayout';
import { QuickPlayModal } from '@/components/QuickPlayModal';
import { ToastContainer } from '@/components/Toast';
import { TopProgressBar } from '@/components/TopProgressBar';
import { AdvancedRecommendationPage } from '@/pages/AdvancedRecommendationPage';
import { DetailPage } from '@/pages/DetailPage';
import { DiscoverPage } from '@/pages/DiscoverPage';
import { DownloadsPage } from '@/pages/DownloadsPage';
import { DuanjuPage } from '@/pages/DuanjuPage';
import { DuanjuPlayPage } from '@/pages/DuanjuPlayPage';
import { HomePage } from '@/pages/HomePage';
import { LibraryPage } from '@/pages/LibraryPage';
import { LivePage } from '@/pages/LivePage';
import { PlayPage } from '@/pages/PlayPage';
import { SearchPage } from '@/pages/SearchPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { SourceSearchPage } from '@/pages/SourceSearchPage';
import { WarningPage } from '@/pages/WarningPage';
import { WebLivePage } from '@/pages/WebLivePage';
import { useApp } from '@/store/appStore';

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
        {renderPage()}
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
