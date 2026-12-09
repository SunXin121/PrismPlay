import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getRouteSnapshotKey,
  parseNotificationLink,
  parseRoute,
  serializeRoute,
} from '@/lib/router';
import type { AppRoute } from '@/types';

describe('router: serializeRoute <-> parseRoute roundtrips', () => {
  it('roundtrips all 15 canonical application routes', () => {
    const cases: AppRoute[] = [
      { name: 'home' },
      { name: 'discover', category: 'anime', view: 'schedule' },
      { name: 'discover', category: 'tv' },
      { name: 'search', query: '庆余年', tab: 'pansou' },
      { name: 'source-search' },
      { name: 'advanced-recommendation', source: 'script_demo' },
      { name: 'detail', mediaType: 'tv', id: 94605, title: 'Arcane' },
      { name: 'detail', mediaType: 'movie', doubanId: '35267208', bangumiId: 400602 },
      {
        name: 'play',
        sessionId: 'cms_bfzy+10086',
        meta: {
          title: '流浪地球2',
          initialEpisodeIndex: 2,
          initialLineId: 'm3u8',
          sourceKind: 'cms',
          sourceKey: 'bfzy',
          autoStart: false,
        },
      },
      { name: 'live', sourceKey: 'cctv', channelKey: 'cctv1' },
      { name: 'web-live', platform: 'bilibili', roomId: '21452505' },
      { name: 'duanju', sourceKey: 'dj_main' },
      {
        name: 'duanju-play',
        sourceKey: 'dj_main',
        itemId: '9981',
        title: '短剧测试',
        initialEpisodeIndex: 5,
      },
      { name: 'downloads' },
      { name: 'warning' },
      { name: 'library', tab: 'history' },
      { name: 'settings', tab: 'sources' },
    ];

    for (const route of cases) {
      const hash = serializeRoute(route);
      const parsed = parseRoute(hash);
      assert.deepEqual(
        JSON.parse(JSON.stringify(parsed)),
        JSON.parse(JSON.stringify(route)),
        `Roundtrip mismatch for ${hash}`
      );
      assert.equal(serializeRoute(parsed), hash, `Re-serialization mismatch for ${hash}`);
    }
  });

  it('normalizes invalid or incomplete hashes safely back to home or safe defaults', () => {
    assert.deepEqual(parseRoute(''), { name: 'home' });
    assert.deepEqual(parseRoute('#/'), { name: 'home' });
    assert.deepEqual(parseRoute('#/detail?type=movie'), { name: 'home' });
    assert.deepEqual(parseRoute('#/play'), { name: 'home' });
    assert.deepEqual(parseRoute('#/discover?category=invalid_cat'), {
      name: 'discover',
      category: 'movie',
      view: undefined,
    });
  });

  it('produces stable snapshot keys via getRouteSnapshotKey', () => {
    assert.equal(
      getRouteSnapshotKey({ name: 'discover', category: 'anime', view: 'schedule' }),
      'discover:anime'
    );
    assert.equal(getRouteSnapshotKey({ name: 'source-search' }), 'source-search');
    assert.equal(
      getRouteSnapshotKey({ name: 'duanju-play', sourceKey: 's1', itemId: '42' }),
      'duanju-play:s1:42'
    );
  });

  it('validates notification linkJson payloads without unsafe casts', () => {
    assert.equal(parseNotificationLink(null), null);
    assert.equal(parseNotificationLink('not-json'), null);
    assert.equal(parseNotificationLink('{}'), null);
    assert.deepEqual(
      parseNotificationLink(JSON.stringify({ route: 'library', tab: 'history' })),
      { name: 'library', tab: 'history' }
    );
    assert.deepEqual(
      parseNotificationLink(JSON.stringify({ route: 'settings', tab: 'unknown_tab' })),
      { name: 'settings', tab: 'general' }
    );
    assert.deepEqual(
      parseNotificationLink(JSON.stringify({ route: '#/detail?type=tv&id=1399' })),
      {
        name: 'detail',
        mediaType: 'tv',
        id: 1399,
        doubanId: undefined,
        bangumiId: undefined,
        title: undefined,
      }
    );
  });
});
