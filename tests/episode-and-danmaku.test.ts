import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildMatchFileNames,
  cleanMediaTitle,
  pickBestDanmakuAnime,
  pickBestDanmakuEpisode,
} from '@/lib/danmakuMatch';
import {
  buildCorrectionKeys,
  getSubtitlePriority,
  isEpisodeHiddenByFilter,
  parseEpisodeProgressMap,
} from '@/lib/episodeUtils';
import { expandChineseVariants, toSimplified, toTraditional } from '@/lib/opencc';
import { buildSessionPlayRecord, mergeEpisodeProgressJson } from '@/lib/playRecordService';
import { buildDirectPlaySession } from '@/lib/session';

describe('episodeUtils, opencc, danmakuMatch & playRecordService', () => {
  it('orders subtitle formats and Chinese tags identically to Rust subtitle.rs', () => {
    const bilingualAss = getSubtitlePriority('Show.S01E01.中英双语.ass');
    const simpAss = getSubtitlePriority('Show.S01E01.chs.ass');
    const tradAss = getSubtitlePriority('Show.S01E01.cht.ass');
    const simpSrt = getSubtitlePriority('Show.S01E01.zh-cn.srt');
    const vtt = getSubtitlePriority('Show.S01E01.vtt');
    const sup = getSubtitlePriority('Show.S01E01.sup');
    const ttml = getSubtitlePriority('Show.S01E01.ttml');
    const lrc = getSubtitlePriority('Show.S01E01.lrc');

    assert.ok(bilingualAss > simpAss);
    assert.ok(simpAss > tradAss);
    assert.ok(tradAss > simpSrt);
    assert.ok(simpSrt > vtt);
    assert.ok(vtt > sup);
    assert.ok(sup > ttml);
    assert.ok(ttml > lrc);
  });

  it('evaluates normal, regex, malformed-regex, and reverseMode episode filters', () => {
    const cfg = {
      key: 's1',
      reverseMode: false,
      updatedAt: 0,
      rules: [
        { id: '1', keyword: '预告', type: 'normal' as const, enabled: true },
        { id: '2', keyword: '^(SP|OVA)', type: 'regex' as const, enabled: true },
        { id: '3', keyword: '[unclosed', type: 'regex' as const, enabled: true },
        { id: '4', keyword: '正片', type: 'normal' as const, enabled: false },
      ],
    };

    assert.equal(isEpisodeHiddenByFilter('第01集 抢先预告', cfg), true);
    assert.equal(isEpisodeHiddenByFilter('OVA01 特别篇', cfg), true);
    assert.equal(isEpisodeHiddenByFilter('第01集 正片', cfg), false);

    // Reverse mode keeps ONLY matched items
    const reverseCfg = { ...cfg, reverseMode: true };
    assert.equal(isEpisodeHiddenByFilter('OVA01 特别篇', reverseCfg), false);
    assert.equal(isEpisodeHiddenByFilter('第01集 正片', reverseCfg), true);
  });

  it('derives shared DetailPage <-> PlayPage correction keys with legacy play:sessionId fallback', () => {
    const keys = buildCorrectionKeys({
      mediaType: 'tv',
      tmdbId: 1399,
      doubanId: '12345',
      title: 'Game of Thrones',
      sessionId: 'cms_a+88',
    });
    assert.equal(keys.primaryKey, 'tmdb:tv:1399');
    assert.deepEqual(keys.fallbackKeys, [
      'douban:12345',
      'play:cms_a+88',
      'title:tv:game of thrones',
    ]);
  });

  it('converts Simplified <-> Traditional Chinese media titles accurately with slim OpenCC', async () => {
    assert.equal(await toTraditional('庆余年'), '慶餘年');
    assert.equal(await toTraditional('白发魔女传'), '白髮魔女傳');
    assert.equal(await toSimplified('慶餘年第二季'), '庆余年第二季');
    const variants = await expandChineseVariants('庆余年');
    assert.ok(variants.includes('庆余年'));
    assert.ok(variants.includes('慶餘年'));
  });

  it('cleans noisy release filenames and picks accurate danmaku anime & episode', () => {
    assert.equal(cleanMediaTitle('[动漫国] 葬送的芙莉莲 [2160p][HDR][HEVC].mkv'), '葬送的芙莉莲');
    const names = buildMatchFileNames({
      fileName: '4K高码率.mp4',
      title: '庆余年 第二季',
      season: 2,
      episode: 5,
      totalFiles: 36,
    });
    assert.deepEqual(names, ['庆余年 第二季 S02E05.mp4', '庆余年 第二季 第5集.mp4']);

    const bestAnime = pickBestDanmakuAnime(
      [
        {
          animeId: 10,
          animeTitle: '凡人修仙传 剧场版',
          type: 'movie',
          typeDescription: '剧场版',
          source: 'dandanplay',
          episodeCount: 1,
        },
        {
          animeId: 20,
          animeTitle: '凡人修仙传',
          type: 'tvseries',
          typeDescription: 'TV动画',
          source: 'dandanplay',
          episodeCount: 120,
          startDate: '2020-07-25',
        },
      ],
      '凡人修仙传',
      { year: '2020', totalFiles: 24 }
    );
    assert.equal(bestAnime?.animeId, 20);

    const bestEp = pickBestDanmakuEpisode(
      [
        { episodeId: 101, episodeTitle: '第1话 启程' },
        { episodeId: 102, episodeTitle: '第2话 邂逅' },
      ],
      2,
      1,
      12
    );
    assert.equal(bestEp?.episodeId, 102);
  });

  it('merges per-episode playback progress into PlayRecord non-destructively', () => {
    const session = buildDirectPlaySession({
      id: 'vod+demo',
      url: 'https://cdn.example.com/ep1.mp4',
      title: '测试剧集',
    });
    const firstJson = mergeEpisodeProgressJson('{}', 0, 125.44, 1400);
    const secondJson = mergeEpisodeProgressJson(firstJson, 1, 300, 1420);
    const parsed = parseEpisodeProgressMap(secondJson);
    assert.equal(parsed['0'].positionSec, 125.4);
    assert.equal(parsed['1'].positionSec, 300);

    const rec = buildSessionPlayRecord({
      session,
      episodeIndex: 0,
      positionSec: 180,
      durationSec: 1400,
      existingProgressMap: parsed,
    });
    const afterMap = parseEpisodeProgressMap(rec.episodeProgressJson);
    assert.equal(afterMap['0'].positionSec, 180);
    assert.equal(afterMap['1'].positionSec, 300);
  });
});
