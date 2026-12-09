import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildPancheckBatchInputs,
  filterHealthyPansouLinks,
  getEnabledNetdiskProviders,
  getEnabledPansouCloudTypes,
  isPancheckResultHealthy,
} from '@/lib/format';
import { filterPansouResultByKeyword, scorePansouNoteRelevance } from '@/lib/pansouRelevance';
import {
  LOCAL_SETTINGS_KEYS,
  applyLocalPrefsToSettings,
  extractLocalPrefsFromSettings,
} from '@/lib/localSettings';
import { DEFAULT_SETTINGS, mergeWithDefaultSettings } from '@/lib/settingsDefaults';

function snakeToCamel(name: string): string {
  return name.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

function parseRustStructFields(modelsSource: string, structName: string): string[] {
  const re = new RegExp(`pub\\s+struct\\s+${structName}\\s*\\{([\\s\\S]*?)\\n\\}`);
  const m = modelsSource.match(re);
  assert.ok(m, `Could not find \`pub struct ${structName}\` in src-tauri/src/models.rs`);
  const fields: string[] = [];
  for (const line of m[1].split('\n')) {
    const clean = line.replace(/\/\/.*$/, '').trim();
    const fm = clean.match(/^pub\s+([a-zA-Z0-9_]+)\s*:/);
    if (fm) {
      fields.push(snakeToCamel(fm[1]));
    }
  }
  return fields.sort();
}

describe('settings SSoT & Rust <-> TypeScript contract parity', () => {
  it('maintains 1:1 JSON field parity between DEFAULT_SETTINGS and Rust models.rs structs', () => {
    const modelsPath = path.join(__PRISMPLAY_REPO_ROOT__, 'src-tauri', 'src', 'models.rs');
    const modelsRs = fs.readFileSync(modelsPath, 'utf8');

    const structPairs: Array<[string, Record<string, unknown>]> = [
      ['AppSettings', DEFAULT_SETTINGS as unknown as Record<string, unknown>],
      ['SiteSettings', DEFAULT_SETTINGS.site as unknown as Record<string, unknown>],
      ['NavFeatureFlags', DEFAULT_SETTINGS.site.navFeatures as unknown as Record<string, unknown>],
      ['VideoSourceSettings', DEFAULT_SETTINGS.sources as unknown as Record<string, unknown>],
      [
        'ConfigSubscriptionSettings',
        DEFAULT_SETTINGS.sources.subscription as unknown as Record<string, unknown>,
      ],
      [
        'TvBoxBridgeConfig',
        DEFAULT_SETTINGS.sources.tvboxBridge as unknown as Record<string, unknown>,
      ],
      ['AdFilterConfig', DEFAULT_SETTINGS.sources.adFilter as unknown as Record<string, unknown>],
      ['QuarkSettings', DEFAULT_SETTINGS.quark as unknown as Record<string, unknown>],
      ['NetdiskSettings', DEFAULT_SETTINGS.netdisk as unknown as Record<string, unknown>],
      ['UcNetdiskSettings', DEFAULT_SETTINGS.netdisk.uc as unknown as Record<string, unknown>],
      [
        'BaiduNetdiskSettings',
        DEFAULT_SETTINGS.netdisk.baidu as unknown as Record<string, unknown>,
      ],
      [
        'AccountPasswordNetdiskSettings',
        DEFAULT_SETTINGS.netdisk.tianyi as unknown as Record<string, unknown>,
      ],
      ['CmccNetdiskSettings', DEFAULT_SETTINGS.netdisk.cmcc as unknown as Record<string, unknown>],
      [
        'Pan115NetdiskSettings',
        DEFAULT_SETTINGS.netdisk.pan115 as unknown as Record<string, unknown>,
      ],
      ['PansouSettings', DEFAULT_SETTINGS.pansou as unknown as Record<string, unknown>],
      ['LiveSettings', DEFAULT_SETTINGS.live as unknown as Record<string, unknown>],
      ['DownloadSettings', DEFAULT_SETTINGS.download as unknown as Record<string, unknown>],
      ['DanmakuSettings', DEFAULT_SETTINGS.danmaku as unknown as Record<string, unknown>],
      ['TmdbSettings', DEFAULT_SETTINGS.tmdb as unknown as Record<string, unknown>],
      ['DoubanSettings', DEFAULT_SETTINGS.douban as unknown as Record<string, unknown>],
      ['AnimeSettings', DEFAULT_SETTINGS.anime as unknown as Record<string, unknown>],
      ['HomeSettings', DEFAULT_SETTINGS.home as unknown as Record<string, unknown>],
      ['ThemeSettings', DEFAULT_SETTINGS.appearance as unknown as Record<string, unknown>],
      ['MpvSettings', DEFAULT_SETTINGS.mpv as unknown as Record<string, unknown>],
    ];

    for (const [rustStruct, tsObj] of structPairs) {
      const rustKeys = parseRustStructFields(modelsRs, rustStruct);
      const tsKeys = Object.keys(tsObj).sort();
      assert.deepEqual(
        tsKeys,
        rustKeys,
        `Schema drift detected between frontend DEFAULT_SETTINGS and Rust \`${rustStruct}\``
      );
    }
  });

  it('roundtrips MoonTVPlus 47-key preferences through AppSettings SSoT cleanly', () => {
    assert.equal(LOCAL_SETTINGS_KEYS.length, 47);

    const patch: Record<string, string> = {
      saveLivePlayRecords: 'false',
      enableOptimization: 'false',
      preferStrategy: 'quality',
      preferMode: 'accurate',
      speedTestTimeout: '12000',
      bufferStrategy: 'large',
      nextEpisodePreCache: 'true',
      disablePlaybackThumbnail: 'true',
      seekStepSeconds: '10',
      quickForwardSeconds: '60',
      maxConcurrentDownloads: '4',
      downloadThreadsPerTask: '8',
      downloadMode: 'remux',
      filesystemSavePath: '/data/downloads',
      doubanDataSource: 'cmliussss-cdn-ali',
      tmdbImageBaseUrl: 'https://tmdb-img.example.com',
      disableAutoLoadDanmaku: 'true',
      danmaku_heatmap_disabled: 'true',
      danmakuTraditionalToSimplified: 'true',
      danmakuMaxCount: '4500',
      homeBannerEnabled: 'false',
      desktopNotificationsEnabled: 'false',
    };

    const { nextSettings, appliedCount } = applyLocalPrefsToSettings(DEFAULT_SETTINGS, patch);
    assert.equal(appliedCount, Object.keys(patch).length);
    assert.equal(nextSettings.mpv.seekStepSeconds, 10);
    assert.equal(nextSettings.mpv.quickForwardSeconds, 60);
    assert.equal(nextSettings.mpv.disablePlaybackThumbnail, true);
    assert.equal(nextSettings.download.remuxMp4, true);
    assert.equal(nextSettings.danmaku.defaultAutoLoad, false);
    assert.equal(nextSettings.danmaku.heatmapEnabled, false);

    const extracted = extractLocalPrefsFromSettings(nextSettings);
    for (const [k, v] of Object.entries(patch)) {
      assert.equal(extracted[k], v, `Roundtrip mismatch on MoonTVPlus key \`${k}\``);
    }

    // Float strings must round cleanly to integers for Rust u32 IPC deserialization
    const floatRes = applyLocalPrefsToSettings(DEFAULT_SETTINGS, {
      seekStepSeconds: '7.6',
      quickForwardSeconds: '42.4',
    });
    assert.equal(floatRes.nextSettings.mpv.seekStepSeconds, 8);
    assert.equal(floatRes.nextSettings.mpv.quickForwardSeconds, 42);
  });

  it('recovers missing nested fields non-destructively in mergeWithDefaultSettings', () => {
    const merged = mergeWithDefaultSettings({
      theme: 'light',
      mpv: {
        ...DEFAULT_SETTINGS.mpv,
        loadingStyle: 'talisman',
      },
    });
    assert.equal(merged.theme, 'light');
    assert.equal(merged.mpv.loadingStyle, 'talisman');
    assert.equal(merged.site.siteName, 'PrismPlay');
    assert.equal(merged.home.modules.length, 6);
  });

  it('derives enabled PanSou cloud types strictly from enabled netdisks and filters problematic pancheck results', () => {
    const custom = mergeWithDefaultSettings({
      quark: { ...DEFAULT_SETTINGS.quark, enabled: false },
      netdisk: {
        ...DEFAULT_SETTINGS.netdisk,
        baidu: { ...DEFAULT_SETTINGS.netdisk.baidu, enabled: true },
        pan123: { ...DEFAULT_SETTINGS.netdisk.pan123, enabled: true },
        cmcc: { ...DEFAULT_SETTINGS.netdisk.cmcc, enabled: true },
        pan115: { ...DEFAULT_SETTINGS.netdisk.pan115, enabled: true },
      },
    });
    assert.deepEqual(getEnabledNetdiskProviders(custom), ['baidu', 'pan123', 'cmcc', 'pan115']);
    assert.deepEqual(getEnabledPansouCloudTypes(custom), ['baidu', '123', 'mobile', '115']);

    assert.equal(isPancheckResultHealthy({ valid: true, contentStatus: 'complete' }), true);
    assert.equal(isPancheckResultHealthy({ valid: true, contentStatus: 'unchecked' }), true);
    assert.equal(isPancheckResultHealthy({ valid: true, contentStatus: 'incomplete' }), false);
    assert.equal(isPancheckResultHealthy({ valid: true, contentStatus: 'empty' }), false);
    assert.equal(isPancheckResultHealthy({ valid: false, contentStatus: 'unchecked' }), false);
    assert.equal(
      isPancheckResultHealthy({ valid: true, rateLimited: true, contentStatus: 'unchecked' }),
      false
    );
    assert.equal(isPancheckResultHealthy(undefined), false);
  });

  it('builds round-robin deduplicated pancheck batches across all enabled clouds and filters only healthy links', () => {
    const merged = {
      quark: [
        { url: ' https://pan.quark.cn/s/q1 ', password: '111', note: 'q1' },
        { url: 'https://pan.quark.cn/s/q1', password: '111', note: 'q1-dup' },
        { url: 'https://pan.quark.cn/s/q2', password: '', note: 'q2' },
        { url: 'https://pan.quark.cn/s/q3', password: '', note: 'q3' },
      ],
      mobile: [
        { url: 'https://yun.139.com/shareweb/#/w/i/m1', password: '', note: 'm1' },
        { url: 'https://yun.139.com/shareweb/#/w/i/m2', password: '', note: 'm2' },
      ],
      '123': [{ url: 'https://www.123pan.com/s/p1', password: 'abcd', note: 'p1' }],
      magnet: [{ url: 'magnet:?xt=urn:btih:123', password: '', note: 'skip' }],
    };

    const batch = buildPancheckBatchInputs(merged, ['quark', 'mobile', '123', 'magnet'], {
      maxPerCloud: 2,
      maxTotal: 4,
    });
    assert.deepEqual(
      batch.map((item) => [item.cloudType, item.url, item.password]),
      [
        ['quark', 'https://pan.quark.cn/s/q1', '111'],
        ['cmcc', 'https://yun.139.com/shareweb/#/w/i/m1', ''],
        ['pan123', 'https://www.123pan.com/s/p1', 'abcd'],
        ['quark', 'https://pan.quark.cn/s/q2', ''],
      ]
    );

    const healthy = filterHealthyPansouLinks(merged.quark, {
      'https://pan.quark.cn/s/q1': { valid: true, contentStatus: 'complete' },
      'https://pan.quark.cn/s/q2': { valid: true, contentStatus: 'incomplete' },
      'https://pan.quark.cn/s/q3': { valid: false, contentStatus: 'unchecked' },
    });
    assert.deepEqual(
      healthy.map((item) => item.note),
      ['q1']
    );
    // Unchecked links must never pass filterHealthyPansouLinks
    assert.deepEqual(filterHealthyPansouLinks(merged.mobile, {}), []);
  });

  it('filters unrelated PanSou search results by title relevance with OpenCC and metadata awareness', async () => {
    // Exact user-reported scenario: searching "走马上任" drops unrelated TG results
    const raw = {
      total: 6,
      mergedByType: {
        baidu: [
          {
            url: 'https://pan.baidu.com/s/bad1',
            password: '8888',
            note: '韩剧「我的有罪之人 更新10/12集」(2026)',
            datetime: '2026-11-18',
            source: 'tg:TG654TG',
            images: [],
          },
          {
            url: 'https://pan.baidu.com/s/bad2',
            password: '',
            note: '',
            datetime: '2026-11-18',
            source: 'tg:TG654TG',
            images: [],
          },
          {
            url: 'https://pan.baidu.com/s/ok1',
            password: 'fvgx',
            note: '走马上任',
            datetime: '2026-12-09',
            source: 'plugin:aipan',
            images: [],
          },
          {
            url: 'https://pan.baidu.com/s/ok2',
            password: 'yyds',
            note: '【走马上任】全集 40集 完结',
            datetime: '2026-12-09',
            source: 'plugin:ikantv',
            images: [],
          },
          {
            url: 'https://pan.baidu.com/s/ok3',
            password: '9ckk',
            note: '走馬上任 (2026) 【趙本山】 4K SDR S01 40集全',
            datetime: '2026-12-02',
            source: 'tg:leoziyuan',
            images: [],
          },
        ],
        quark: [
          {
            url: 'https://pan.quark.cn/s/bad3',
            password: '',
            note: '走马观花 2025 4K',
            datetime: '2026-12-01',
            source: 'tg:misc',
            images: [],
          },
        ],
      },
    };

    const { result, filteredCount } = await filterPansouResultByKeyword(raw, '走马上任');
    assert.equal(filteredCount, 3);
    assert.equal(result.total, 3);
    assert.deepEqual(
      (result.mergedByType.baidu || []).map((l) => l.url),
      [
        'https://pan.baidu.com/s/ok1',
        'https://pan.baidu.com/s/ok2',
        'https://pan.baidu.com/s/ok3',
      ]
    );
    assert.equal(result.mergedByType.quark, undefined);

    // Season / year / quality / numeric / subtitle / short-ASCII cases
    assert.ok(scorePansouNoteRelevance('庆余年 第二季', '庆余年2 全36集 4K') > 0);
    assert.ok(scorePansouNoteRelevance('庆余年 第二季', '庆余年 S02 2024 4K') > 0);
    assert.ok(scorePansouNoteRelevance('三体 (2023)', '三体 全30集 4K') > 0);
    assert.ok(scorePansouNoteRelevance('走马上任 4K', '【走马上任】全集 40集 完结') > 0);
    assert.ok(scorePansouNoteRelevance('1917 4K', '1917 蓝光原盘') > 0);
    assert.equal(scorePansouNoteRelevance('1917 4K', '2024 蓝光原盘 4K'), 0);
    assert.ok(scorePansouNoteRelevance('斗破苍穹：双帝之战', '双帝之战 2026 4K') > 0);
    assert.ok(scorePansouNoteRelevance('Re:从零开始的异世界生活', '从零开始的异世界生活 4K') > 0);
    assert.ok(scorePansouNoteRelevance('Dune: Part Two', 'Dune 2 (2024) 4K') > 0);
    assert.equal(scorePansouNoteRelevance('Dune: Part Two', 'Avatar Part Two 4K'), 0);
    assert.ok(scorePansouNoteRelevance('F1', 'F1.2025.2160p.WEB-DL') > 0);
    assert.equal(scorePansouNoteRelevance('F1', 'AF1000 纪录片'), 0);

    // Exact full-keyword matches rank ahead of subtitle-only matches
    const ranked = await filterPansouResultByKeyword(
      {
        total: 2,
        mergedByType: {
          quark: [
            {
              url: 'https://pan.quark.cn/s/sub',
              password: '',
              note: '双帝之战 2026 4K',
              datetime: '',
              source: '',
              images: [],
            },
            {
              url: 'https://pan.quark.cn/s/exact',
              password: '',
              note: '斗破苍穹：双帝之战 4K',
              datetime: '',
              source: '',
              images: [],
            },
          ],
        },
      },
      '斗破苍穹：双帝之战'
    );
    assert.deepEqual(
      (ranked.result.mergedByType.quark || []).map((l) => l.url),
      ['https://pan.quark.cn/s/exact', 'https://pan.quark.cn/s/sub']
    );
  });
});
