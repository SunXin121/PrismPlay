import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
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
});
