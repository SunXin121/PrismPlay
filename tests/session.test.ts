import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildDirectPlaySession,
  detectInputPlayKind,
  getActiveEpisodes,
  getActiveLine,
  getSourceBadgeLabel,
  isQuarkSession,
  mergeHeaders,
  rawHeadersToMediaHeaders,
} from '@/lib/session';

describe('session: link classification, headers & UnifiedPlaySession helpers', () => {
  it('classifies all 7 netdisk share links, HLS, direct URLs, and local paths', () => {
    assert.equal(detectInputPlayKind('https://pan.quark.cn/s/abcd1234efgh'), 'quark');
    assert.equal(detectInputPlayKind('https://drive.uc.cn/s/9876abcd1234'), 'netdisk');
    assert.equal(detectInputPlayKind('https://pan.baidu.com/s/1abcDEF123456?pwd=8888'), 'netdisk');
    assert.equal(detectInputPlayKind('https://cloud.189.cn/t/AbCdEfGhIjKl'), 'netdisk');
    assert.equal(detectInputPlayKind('https://www.123pan.com/s/AbCd-EfGh.html'), 'netdisk');
    assert.equal(detectInputPlayKind('https://caiyun.139.com/m/i?1A2B3C4D5E'), 'netdisk');
    assert.equal(detectInputPlayKind('https://115.com/s/sw3abc12345#'), 'netdisk');

    assert.equal(
      detectInputPlayKind('https://cdn.example.com/live/index.m3u8?token=xyz'),
      'direct_m3u8'
    );
    assert.equal(detectInputPlayKind('https://cdn.example.com/movie.mp4'), 'direct_url');
    assert.equal(detectInputPlayKind('/home/user/Videos/episode01.mkv'), 'local');
    assert.equal(detectInputPlayKind('D:\\Movies\\film.mkv'), 'local');
    assert.equal(detectInputPlayKind('   '), 'unknown');
  });

  it('normalizes and merges HTTP headers with right-most precedence', () => {
    const parsed = rawHeadersToMediaHeaders({
      'User-Agent': 'CustomUA/1.0',
      Referer: 'https://a.example/',
      'X-Token': 'abc',
      EmptyHeader: '   ',
    });
    assert.ok(parsed);
    assert.equal(parsed.userAgent, 'CustomUA/1.0');
    assert.equal(parsed.referer, 'https://a.example/');
    assert.deepEqual(parsed.extra, { 'X-Token': 'abc' });

    const merged = mergeHeaders(parsed, {
      referer: 'https://b.example/',
      origin: 'https://b.example',
      extra: { 'X-Second': '2' },
    });
    assert.ok(merged);
    assert.equal(merged.userAgent, 'CustomUA/1.0');
    assert.equal(merged.referer, 'https://b.example/');
    assert.equal(merged.origin, 'https://b.example');
    assert.deepEqual(merged.extra, { 'X-Token': 'abc', 'X-Second': '2' });
  });

  it('builds deterministic UnifiedPlaySession for direct M3U8 and local files', () => {
    const session = buildDirectPlaySession({
      url: 'https://vod.example.com/series/ep01.m3u8?sig=1',
      headers: { referer: 'https://vod.example.com/' },
      subtitles: ['/tmp/ep01.zh.ass', 'https://vod.example.com/ep01.vtt'],
    });
    assert.equal(session.origin, 'vod');
    assert.equal(session.sourceKind, 'direct');
    assert.equal(isQuarkSession(session), false);
    assert.equal(getSourceBadgeLabel(session.sourceKind), '直链');

    const line = getActiveLine(session);
    assert.ok(line);
    const eps = getActiveEpisodes(session);
    assert.equal(eps.length, 1);
    assert.deepEqual(eps[0].qualityTags, ['M3U8']);
    assert.equal(session.subtitles.length, 2);
    assert.equal(session.subtitles[0].isLocal, true);
    assert.equal(session.subtitles[1].isLocal, false);
  });
});
