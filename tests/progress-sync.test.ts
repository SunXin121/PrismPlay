import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  arePlayRecordsSameMedia,
  buildSessionPlayRecord,
  buildSimplifiedTitleLookup,
  findMatchingPlayRecord,
  findSupersededPlayRecords,
  groupPlayRecords,
  normalizeProgressTitle,
  resolveSyncedResumeState,
  sanitizeResumePosition,
} from '@/lib/playRecordService';
import type { MediaEpisodeItem, PlayRecord, UnifiedPlaySession } from '@/types';

function makeMovieSession(overrides: Partial<UnifiedPlaySession> = {}): UnifiedPlaySession {
  const ep: MediaEpisodeItem = {
    id: 'fid-1',
    name: 'Dune.Part.Two.2024.2160p.DV.HDR.mkv',
    displayTitle: 'Dune.Part.Two.2024.2160p.DV.HDR',
    url: null,
    size: 25_000_000_000,
    season: null,
    episode: null,
    isOva: false,
    qualityTags: ['4K', '杜比视界', 'HDR'],
    headers: null,
    proxyMode: 'quark',
    needResolve: true,
    rawFid: 'fid-1',
    folderPath: '/',
  };
  return {
    id: 'qk_new_link',
    sourceKind: 'netdisk:quark',
    sourceKey: 'quark',
    sourceName: '夸克网盘',
    origin: 'vod',
    title: '沙丘2',
    poster: '',
    backdrop: '',
    year: '2024',
    overview: '',
    tmdbId: null,
    mediaType: 'movie',
    voteAverage: 0,
    searchTitle: '沙丘2',
    vodRemarks: '正片',
    isAnime: false,
    isDuanju: false,
    shareUrl: 'https://pan.quark.cn/s/newlink999',
    passcode: '',
    shareId: 'newlink999',
    activeLineId: 'default',
    lines: [
      {
        id: 'default',
        name: '夸克原画',
        sourceKey: 'quark',
        episodes: [ep],
        headers: null,
        remarks: '',
      },
    ],
    subtitles: [],
    headers: null,
    proxyMode: 'quark',
    ...overrides,
  };
}

function makeSeriesSession(
  id: string,
  title: string,
  episodeNums: number[],
  season = 1
): UnifiedPlaySession {
  const episodes: MediaEpisodeItem[] = episodeNums.map((num) => ({
    id: `fid-${num}`,
    name: `${title}.S${String(season).padStart(2, '0')}E${String(num).padStart(2, '0')}.2160p.mkv`,
    displayTitle: `第 ${num} 集`,
    url: null,
    size: 2_500_000_000,
    season,
    episode: num,
    isOva: false,
    qualityTags: ['4K'],
    headers: null,
    proxyMode: 'quark',
    needResolve: true,
    rawFid: `fid-${num}`,
    folderPath: '/',
  }));
  return {
    ...makeMovieSession({
      id,
      title,
      searchTitle: title,
      mediaType: 'tv',
      year: '2024',
      shareUrl: `https://pan.quark.cn/s/${id}`,
    }),
    lines: [
      {
        id: 'default',
        name: '4K HDR',
        sourceKey: 'quark',
        episodes,
        headers: null,
        remarks: '',
      },
      {
        id: 'line-1',
        name: '1080P',
        sourceKey: 'quark',
        episodes: episodes.map((e) => ({ ...e, id: `hd-${e.id}`, rawFid: `hd-${e.id}` })),
        headers: null,
        remarks: '',
      },
    ],
  };
}

function makeRecord(overrides: Partial<PlayRecord> = {}): PlayRecord {
  return {
    id: 'qk_expired_link',
    title: '沙丘2',
    shareUrl: 'https://pan.quark.cn/s/expired111',
    passcode: '',
    poster: '/poster.jpg',
    backdrop: '/backdrop.jpg',
    year: '2024',
    tmdbId: 693134,
    mediaType: 'movie',
    episodeIndex: 0,
    episodeName: 'Dune.Part.Two.2024.1080p.mkv',
    totalEpisodes: 1,
    positionSec: 2712,
    durationSec: 9960,
    quality: '原画',
    updatedAt: 1_700_000_100,
    source: 'netdisk:quark',
    sourceName: '夸克网盘',
    origin: 'vod',
    searchTitle: '沙丘2',
    newEpisodes: 0,
    isAnime: false,
    isDuanju: false,
    line: '',
    episodeProgressJson: JSON.stringify({
      '0': { positionSec: 2712, durationSec: 9960, updatedAt: 1_700_000_100 },
    }),
    ...overrides,
  };
}

describe('cross-link and cross-source playback progress sync', () => {
  it('syncs movie progress across expired and newly searched netdisk share links by title or tmdbId', () => {
    const expiredRec = makeRecord({
      id: 'qk_old',
      title: '【4K杜比视界】沙丘2 2024 HDR 高码版',
      searchTitle: '沙丘2',
      tmdbId: 693134,
      positionSec: 2712,
      durationSec: 9960,
    });

    // Opened from SearchPage (no tmdbId yet, noisy link title)
    const newSession = makeMovieSession({
      id: 'nd_uc_fresh',
      sourceKind: 'netdisk:uc',
      sourceName: 'UC 网盘',
      title: '沙丘2 (2024) 4K Remux',
      searchTitle: '沙丘2',
      shareUrl: 'https://drive.uc.cn/s/fresh888',
      tmdbId: null,
    });

    const synced = resolveSyncedResumeState({
      session: newSession,
      meta: { title: '沙丘2' },
      records: [expiredRec],
    });
    assert.ok(synced);
    assert.equal(synced.isCrossSource, true);
    assert.equal(synced.episodeIndex, 0);
    assert.equal(synced.positionSec, 2712);
    assert.equal(synced.durationSec, 9960);
    assert.equal(synced.matchedRecord.tmdbId, 693134);

    // Different localized titles matched via tmdbId (e.g. DetailPage or Stage-2 auto TMDB scrape)
    const englishSession = makeMovieSession({
      id: 'qk_english',
      title: 'Dune Part Two',
      searchTitle: 'Dune Part Two',
    });
    const tmdbRec = makeRecord({
      title: '沙丘：第二部',
      searchTitle: '沙丘：第二部',
      tmdbId: 693134,
      positionSec: 4100,
    });
    const byTmdb = resolveSyncedResumeState({
      session: englishSession,
      meta: { title: 'Dune Part Two', tmdbId: 693134, mediaType: 'movie' },
      records: [tmdbRec],
    });
    assert.ok(byTmdb);
    assert.equal(byTmdb.matchKind, 'tmdb');
    assert.equal(byTmdb.positionSec, 4100);
  });

  it('matches Traditional <-> Simplified Chinese titles via OpenCC lookup', async () => {
    const tradRec = makeRecord({
      title: '慶餘年',
      searchTitle: '慶餘年',
      tmdbId: null,
      year: '2019',
      positionSec: 1200,
      durationSec: 2700,
    });
    const simpSess = makeMovieSession({
      id: 'qk_simp',
      title: '庆余年',
      searchTitle: '庆余年',
      year: '2019',
    });
    const lookup = await buildSimplifiedTitleLookup([tradRec.title, simpSess.title]);
    const synced = resolveSyncedResumeState({
      session: simpSess,
      records: [tradRec],
      simplifiedLookup: lookup,
    });
    assert.ok(synced);
    assert.equal(synced.positionSec, 1200);
  });

  it('picks the most recently updated record with real progress and skips accidental <5s opens', () => {
    const oldReal = makeRecord({
      id: 'qk_link_a',
      positionSec: 2712,
      updatedAt: 1000,
    });
    const newerFailedOpen = makeRecord({
      id: 'qk_link_b',
      positionSec: 2,
      durationSec: 0,
      episodeProgressJson: '{}',
      updatedAt: 2000,
    });
    const newestReal = makeRecord({
      id: 'qk_link_c',
      positionSec: 3900,
      updatedAt: 3000,
    });

    const sessionB = makeMovieSession({ id: 'qk_link_b' });
    const skipFailed = resolveSyncedResumeState({
      session: sessionB,
      records: [newerFailedOpen, oldReal],
    });
    assert.ok(skipFailed);
    assert.equal(skipFailed.matchedRecord.id, 'qk_link_a');
    assert.equal(skipFailed.positionSec, 2712);

    const pickNewest = resolveSyncedResumeState({
      session: sessionB,
      records: [oldReal, newerFailedOpen, newestReal],
    });
    assert.ok(pickNewest);
    assert.equal(pickNewest.matchedRecord.id, 'qk_link_c');
    assert.equal(pickNewest.positionSec, 3900);
  });

  it('enforces year, sequel, season, TMDB mediaType, and live-origin isolation guards', () => {
    // Year guard: Dune (1984) must not sync with Dune (2021)
    const dune1984 = makeRecord({
      title: 'Dune',
      searchTitle: 'Dune',
      year: '1984',
      tmdbId: null,
      episodeName: 'Dune.1984.1080p.mkv',
      positionSec: 1800,
    });
    const dune2021 = makeMovieSession({
      title: 'Dune (2021) 4K',
      searchTitle: 'Dune',
      year: '2021',
    });
    assert.equal(
      findMatchingPlayRecord({ session: dune2021, records: [dune1984] }),
      null
    );

    // Sequel guard: 沙丘 must not sync with 沙丘2
    const dune1 = makeRecord({
      title: '沙丘',
      searchTitle: '沙丘',
      year: '',
      tmdbId: null,
      episodeName: 'Dune.2021.1080p.mkv',
      positionSec: 1800,
    });
    const dune2 = makeMovieSession({
      title: '沙丘2',
      searchTitle: '沙丘2',
      year: '',
    });
    assert.equal(findMatchingPlayRecord({ session: dune2, records: [dune1] }), null);

    // Season guard: 庆余年 第一季 must not sync with 庆余年 第二季
    const s1Rec = makeRecord({
      id: 'qk_s1',
      title: '庆余年 第一季',
      searchTitle: '庆余年',
      mediaType: 'tv',
      tmdbId: null,
      year: '',
      totalEpisodes: 46,
      episodeIndex: 10,
      episodeName: 'S01E11.mkv',
      positionSec: 900,
    });
    const s2Sess = makeSeriesSession('qk_s2', '庆余年 第二季', [1, 2, 3, 4], 2);
    assert.equal(findMatchingPlayRecord({ session: s2Sess, records: [s1Rec] }), null);

    // TMDB movie/tv namespace separation (movie/550 != tv/550)
    const tv550 = makeRecord({
      title: 'Unrelated Show',
      searchTitle: 'Unrelated Show',
      tmdbId: 550,
      mediaType: 'tv',
      totalEpisodes: 10,
    });
    const movie550 = makeMovieSession({
      title: 'Fight Club',
      searchTitle: 'Fight Club',
      tmdbId: 550,
      mediaType: 'movie',
    });
    assert.equal(findMatchingPlayRecord({ session: movie550, records: [tv550] }), null);

    // Live records never match VOD sessions
    const liveRec = makeRecord({ origin: 'live', tmdbId: 693134 });
    assert.equal(
      findMatchingPlayRecord({ session: makeMovieSession(), records: [liveRec] }),
      null
    );
  });

  it('syncs legacy pre-fix multi-quality movie records onto deduplicated 1-movie sessions', () => {
    const legacyMovieRec = makeRecord({
      id: 'qk_legacy_movie',
      title: '沙丘2',
      tmdbId: null,
      mediaType: null,
      totalEpisodes: 4, // 4 qualities before deduplication fix
      episodeIndex: 0,
      positionSec: 3300,
      durationSec: 9960,
    });
    const dedupedMovie = makeMovieSession({ id: 'qk_new_movie', title: '沙丘2' });
    const synced = resolveSyncedResumeState({
      session: dedupedMovie,
      records: [legacyMovieRec],
    });
    assert.ok(synced);
    assert.equal(synced.episodeIndex, 0);
    assert.equal(synced.positionSec, 3300);
  });

  it('maps series episode index & per-episode progress by episode number when new link skips leading episodes', () => {
    const oldSeriesRec = makeRecord({
      id: 'qk_series_old',
      title: '人生切割术 第二季',
      searchTitle: '人生切割术 第二季',
      mediaType: 'tv',
      tmdbId: 95396,
      totalEpisodes: 7,
      episodeIndex: 3, // Ep 4 in old 1..7 link
      episodeName: 'Severance.S02E04.2160p.mkv',
      positionSec: 1120,
      durationSec: 3000,
      episodeProgressJson: JSON.stringify({
        '0': { positionSec: 2950, durationSec: 3000, season: 2, episode: 1 },
        '2': { positionSec: 2900, durationSec: 3000, season: 2, episode: 3 },
        '3': { positionSec: 1120, durationSec: 3000, season: 2, episode: 4 },
      }),
    });

    // New link starts at episode 2 (missing episode 1): [2, 3, 4, 5, 6, 7]
    const shiftedSession = makeSeriesSession('qk_series_new', '人生切割术 第二季', [2, 3, 4, 5, 6, 7], 2);
    const synced = resolveSyncedResumeState({
      session: shiftedSession,
      meta: { title: '人生切割术 第二季', tmdbId: 95396, mediaType: 'tv' },
      records: [oldSeriesRec],
    });
    assert.ok(synced);
    // Episode 4 sits at index 2 in [2, 3, 4, 5, 6, 7]
    assert.equal(synced.episodeIndex, 2);
    assert.equal(synced.positionSec, 1120);
    // Migrated map: ep 3 -> index 1, ep 4 -> index 2 (ep 1 omitted since missing from new link)
    assert.equal(synced.episodeProgressMap['1']?.positionSec, 2900);
    assert.equal(synced.episodeProgressMap['2']?.positionSec, 1120);
    assert.equal(synced.episodeProgressMap['0'], undefined);
  });

  it('guards against near-EOF instant finish and preserves duration & episode numbers in buildSessionPlayRecord', () => {
    assert.equal(sanitizeResumePosition(4.9, 3600), 0);
    assert.equal(sanitizeResumePosition(1200, 3600), 1200);
    assert.equal(sanitizeResumePosition(3590, 3600), 0); // <= 15s left
    assert.equal(sanitizeResumePosition(9900, 10000), 0); // >= 98%
    assert.equal(normalizeProgressTitle('夸克分享 abc123'), '');
    assert.equal(normalizeProgressTitle('1917 (2019) 4K HDR.mkv'), '1917');
    assert.equal(normalizeProgressTitle('沙丘2.2024.国英双语.官方中字.4K.mkv'), '沙丘2');

    // Cross-language single-movie match via underlying filename when tmdbId is unavailable
    const cnTitleEnFileRec = makeRecord({
      id: 'qk_cn',
      title: '沙丘2',
      searchTitle: '沙丘2',
      tmdbId: null,
      episodeName: 'Dune.Part.Two.2024.2160p.DV.mkv',
      positionSec: 1850,
    });
    const enOnlySession = makeMovieSession({
      id: 'qk_en',
      title: 'Dune.Part.Two.2024.1080p.WEB-DL',
      searchTitle: 'Dune.Part.Two.2024.1080p.WEB-DL',
      tmdbId: null,
    });
    const crossLang = resolveSyncedResumeState({
      session: enOnlySession,
      records: [cnTitleEnFileRec],
    });
    assert.ok(crossLang);
    assert.equal(crossLang.positionSec, 1850);

    // Generic single-episode labels ("HD中字", "正片") must NEVER cross-match unrelated movies
    const cmsA = makeRecord({
      id: 'cms+1',
      title: '流浪地球2',
      searchTitle: '流浪地球2',
      tmdbId: null,
      year: '2023',
      episodeName: 'HD中字',
      positionSec: 1500,
    });
    const cmsB = makeMovieSession({
      id: 'cms+2',
      title: '满江红',
      searchTitle: '满江红',
      year: '2023',
      lines: [
        {
          id: 'default',
          name: '默认',
          episodes: [
            {
              ...makeMovieSession().lines[0].episodes[0],
              name: 'HD中字',
              displayTitle: 'HD中字',
            },
          ],
          remarks: '',
        },
      ],
    });
    assert.equal(findMatchingPlayRecord({ session: cmsB, records: [cmsA] }), null);

    const series = makeSeriesSession('qk_s', '测试剧', [1, 2, 3], 2);
    const rec = buildSessionPlayRecord({
      session: series,
      episodeIndex: 1,
      positionSec: 600,
      durationSec: 0, // initial launch before mpv reports duration
      lineId: 'line-1',
      existingProgressMap: {
        '1': { positionSec: 580, durationSec: 2800, season: 2, episode: 2 },
      },
    });
    assert.equal(rec.durationSec, 2800);
    assert.equal(rec.line, '1080P');
    assert.equal(rec.totalEpisodes, 3);
    const parsed = JSON.parse(rec.episodeProgressJson) as Record<
      string,
      { positionSec: number; season?: number; episode?: number }
    >;
    assert.equal(parsed['1'].positionSec, 600);
    assert.equal(parsed['1'].season, 2);
    assert.equal(parsed['1'].episode, 2);
  });

  it('groups cross-source watch history entries for the same show into one unified item with synced progress', async () => {
    const quarkRec = makeRecord({
      id: 'qk_jifeng_old',
      title: '疾风劲草',
      searchTitle: '疾风劲草',
      shareUrl: 'https://pan.quark.cn/s/jifeng111',
      source: 'netdisk:quark',
      sourceName: '夸克网盘',
      poster: '/jifeng-poster.jpg',
      tmdbId: 88888,
      mediaType: 'tv',
      year: '2026',
      episodeIndex: 1,
      episodeName: '02',
      totalEpisodes: 8,
      positionSec: 474,
      durationSec: 2518,
      updatedAt: 1_700_000_000,
      newEpisodes: 1,
    });
    const baiduRec = makeRecord({
      id: 'nd_baidu_jifeng_new',
      title: '疾风劲草',
      searchTitle: '疾风劲草',
      shareUrl: 'https://pan.baidu.com/s/1jifeng222',
      source: 'netdisk:baidu',
      sourceName: '百度网盘',
      poster: '',
      tmdbId: null,
      mediaType: 'tv',
      year: '',
      episodeIndex: 1,
      episodeName: 'S01E02 · S01E02 4KHQHDR60FPS-GyWEB.mp4',
      totalEpisodes: 8,
      positionSec: 503,
      durationSec: 2518,
      updatedAt: 1_700_003_300,
      newEpisodes: 0,
    });
    const otherShow = makeRecord({
      id: 'qk_other',
      title: '庆余年 第二季',
      searchTitle: '庆余年 第二季',
      shareUrl: 'https://pan.quark.cn/s/other333',
      tmdbId: 99999,
      mediaType: 'tv',
      episodeIndex: 0,
      episodeName: 'S02E01.mkv',
      totalEpisodes: 36,
      positionSec: 600,
      updatedAt: 1_700_002_000,
    });

    assert.equal(arePlayRecordsSameMedia(baiduRec, quarkRec), true);
    assert.equal(arePlayRecordsSameMedia(baiduRec, otherShow), false);

    const groups = groupPlayRecords([quarkRec, baiduRec, otherShow]);
    assert.equal(groups.length, 2);
    assert.equal(groups[0].record.id, 'nd_baidu_jifeng_new');
    assert.equal(groups[0].record.sourceName, '百度网盘');
    assert.equal(groups[0].record.positionSec, 503);
    assert.equal(groups[0].record.poster, '/jifeng-poster.jpg');
    assert.equal(groups[0].record.tmdbId, 88888);
    assert.equal(groups[0].record.newEpisodes, 1);
    assert.deepEqual(groups[0].memberIds.sort(), ['nd_baidu_jifeng_new', 'qk_jifeng_old']);
    assert.equal(groups[1].record.id, 'qk_other');

    // Accidental 2s open on another source must never override meaningful progress in group or persistence
    const accidentalOpen = makeRecord({
      id: 'nd_uc_accidental',
      title: '疾风劲草',
      searchTitle: '疾风劲草',
      shareUrl: 'https://drive.uc.cn/s/jifeng444',
      source: 'netdisk:uc',
      sourceName: 'UC网盘',
      tmdbId: null,
      mediaType: 'tv',
      year: '',
      episodeIndex: 0,
      episodeName: '01',
      totalEpisodes: 8,
      positionSec: 2,
      durationSec: 0,
      episodeProgressJson: '{}',
      updatedAt: 1_700_009_000,
    });
    const protectedGroups = groupPlayRecords([accidentalOpen, baiduRec, quarkRec]);
    assert.equal(protectedGroups.length, 1);
    assert.equal(protectedGroups[0].record.id, 'nd_baidu_jifeng_new');
    assert.equal(protectedGroups[0].record.positionSec, 503);
    assert.equal(protectedGroups[0].memberIds.length, 3);

    const noClobber = findSupersededPlayRecords(accidentalOpen, [baiduRec, quarkRec]);
    assert.deepEqual(noClobber.supersededIds, []);

    const consolidated = findSupersededPlayRecords(baiduRec, [quarkRec, otherShow]);
    assert.deepEqual(consolidated.supersededIds, ['qk_jifeng_old']);
    assert.equal(consolidated.mergedRecord.poster, '/jifeng-poster.jpg');
    assert.equal(consolidated.mergedRecord.tmdbId, 88888);

    // Traditional <-> Simplified cross-source grouping via OpenCC lookup
    const trad = makeRecord({
      id: 'cms+1',
      title: '疾風勁草',
      searchTitle: '疾風勁草',
      shareUrl: 'https://cms.example.com/play/1',
      tmdbId: null,
      mediaType: 'tv',
      year: '',
      episodeIndex: 0,
      episodeName: '第1集',
      totalEpisodes: 8,
      positionSec: 300,
      updatedAt: 1_699_999_000,
    });
    const lookup = await buildSimplifiedTitleLookup([trad.title, baiduRec.title]);
    const crossScript = groupPlayRecords([trad, baiduRec], lookup);
    assert.equal(crossScript.length, 1);
    assert.equal(crossScript[0].memberIds.length, 2);

    // Live channels and distinct seasons/TMDB IDs are never merged together
    const liveA = makeRecord({
      id: 'live_a',
      title: 'CCTV-1',
      shareUrl: 'http://live.example.com/1.m3u8',
      origin: 'live',
      updatedAt: 100,
    });
    const liveB = makeRecord({
      id: 'live_b',
      title: 'CCTV-1',
      shareUrl: 'http://live.example.com/2.m3u8',
      origin: 'live',
      updatedAt: 200,
    });
    const diffTmdb = makeRecord({
      id: 'qk_diff_tmdb',
      title: '沙丘',
      shareUrl: 'https://pan.quark.cn/s/dune2021',
      tmdbId: 438631,
      updatedAt: 300,
    });
    const diffTmdb2 = makeRecord({
      id: 'qk_diff_tmdb2',
      title: '沙丘',
      shareUrl: 'https://pan.quark.cn/s/dune1984',
      tmdbId: 841,
      updatedAt: 400,
    });
    assert.equal(groupPlayRecords([liveA, liveB]).length, 2);
    assert.equal(groupPlayRecords([diffTmdb, diffTmdb2]).length, 2);
  });
});
