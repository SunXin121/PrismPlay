use crate::error::{AppError, AppResult};
use crate::models::{
    AnimeScheduleData, AnimeScheduleDay, AnimeScheduleItem, AnimeScheduleSlot, AnimeSettings,
    BangumiCalendarDay, BangumiCalendarItem, BangumiImages, BangumiSubject,
};
use chrono::{Datelike, FixedOffset, NaiveDate, TimeZone, Timelike, Utc};
use parking_lot::RwLock;
use regex::Regex;
use reqwest::Client;
use scraper::{Html, Selector};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tracing::warn;

pub const DEFAULT_BANGUMI_BASE_URL: &str = "https://api.bgm.tv";
pub const BANGUMI_SAKURA_API_BASE_URL: &str = "https://api.bgm.lat";
pub const BANGUMI_OFFICIAL_SITE_URL: &str = "https://bgm.tv";
pub const BANGUMI_SAKURA_SITE_URL: &str = "https://bgm.lat";
const ANILIST_GRAPHQL_URL: &str = "https://graphql.anilist.co";
const LIVE_CHART_UA: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BANGUMI_UA: &str = "PrismPlay/0.1 (Cross-platform Desktop Media Player)";

const WEEKDAYS: [(&str, &str); 7] = [
    ("Mon", "周一"),
    ("Tue", "周二"),
    ("Wed", "周三"),
    ("Thu", "周四"),
    ("Fri", "周五"),
    ("Sat", "周六"),
    ("Sun", "周日"),
];

const SEASONS: [&str; 4] = ["winter", "spring", "summer", "fall"];

const ANILIST_QUERY: &str = r#"
  query ($from: Int!, $to: Int!, $page: Int!) {
    Page(page: $page, perPage: 50) {
      pageInfo { hasNextPage }
      airingSchedules(airingAt_greater: $from, airingAt_lesser: $to, sort: TIME) {
        id
        airingAt
        episode
        media {
          title { native romaji english }
          synonyms
          coverImage { large medium }
          averageScore
          startDate { year }
        }
      }
    }
  }
"#;

#[derive(Clone)]
struct CacheEntry<T> {
    value: T,
    expires_at: Instant,
}

#[derive(Debug, Clone)]
pub struct LiveChartCard {
    pub native: String,
    pub english: String,
    pub romaji: String,
    pub next_ts: Option<i64>,
}

#[derive(Debug, Clone)]
struct BangumiTitleMatch {
    id: i64,
    name_cn: String,
}

pub struct AnimeScheduleService {
    default_client: Client,
    proxy_clients: RwLock<HashMap<String, Client>>,
    calendar_cache: RwLock<Option<CacheEntry<Vec<BangumiCalendarDay>>>>,
    schedule_cache: RwLock<HashMap<String, CacheEntry<AnimeScheduleData>>>,
    subject_cache: RwLock<HashMap<i64, CacheEntry<BangumiSubject>>>,
}

impl AnimeScheduleService {
    pub fn new() -> AppResult<Self> {
        let default_client = Client::builder()
            .pool_max_idle_per_host(4)
            .pool_idle_timeout(Duration::from_secs(25))
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(24))
            .build()?;
        Ok(Self {
            default_client,
            proxy_clients: RwLock::new(HashMap::new()),
            calendar_cache: RwLock::new(None),
            schedule_cache: RwLock::new(HashMap::new()),
            subject_cache: RwLock::new(HashMap::new()),
        })
    }

    pub fn clear_cache(&self) {
        *self.calendar_cache.write() = None;
        self.schedule_cache.write().clear();
        self.subject_cache.write().clear();
    }

    pub fn prune_expired(&self) {
        let now = Instant::now();
        {
            let mut cal = self.calendar_cache.write();
            if cal.as_ref().is_some_and(|c| c.expires_at <= now) {
                *cal = None;
            }
        }
        {
            let mut sched = self.schedule_cache.write();
            sched.retain(|_, v| v.expires_at > now);
            while sched.len() > 24 {
                if let Some(oldest) = sched
                    .iter()
                    .min_by_key(|(_, v)| v.expires_at)
                    .map(|(k, _)| k.clone())
                {
                    sched.remove(&oldest);
                } else {
                    break;
                }
            }
            sched.shrink_to_fit();
        }
        {
            let mut subj = self.subject_cache.write();
            subj.retain(|_, v| v.expires_at > now);
            while subj.len() > 64 {
                if let Some(oldest) = subj
                    .iter()
                    .min_by_key(|(_, v)| v.expires_at)
                    .map(|(k, _)| *k)
                {
                    subj.remove(&oldest);
                } else {
                    break;
                }
            }
            subj.shrink_to_fit();
        }
    }

    fn client_for(&self, proxy_url: &str) -> AppResult<Client> {
        let trimmed = proxy_url.trim();
        if trimmed.is_empty() {
            return Ok(self.default_client.clone());
        }
        if let Some(c) = self.proxy_clients.read().get(trimmed) {
            return Ok(c.clone());
        }
        let proxy = reqwest::Proxy::all(trimmed)
            .map_err(|e| AppError::msg(format!("动漫代理地址无效: {e}")))?;
        let client = Client::builder()
            .proxy(proxy)
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(30))
            .build()?;
        self.proxy_clients
            .write()
            .insert(trimmed.to_string(), client.clone());
        Ok(client)
    }

    fn bangumi_endpoint<'a>(source: &str, cfg: &'a AnimeSettings) -> (String, &'a str) {
        match source.trim() {
            "sakura" => (BANGUMI_SAKURA_API_BASE_URL.to_string(), ""),
            "custom-baseurl" => {
                let b = cfg.bangumi_custom_base_url.trim().trim_end_matches('/');
                if b.is_empty() {
                    (DEFAULT_BANGUMI_BASE_URL.to_string(), "")
                } else {
                    (b.to_string(), "")
                }
            }
            "proxy" => (DEFAULT_BANGUMI_BASE_URL.to_string(), cfg.bangumi_proxy_url.as_str()),
            _ => (DEFAULT_BANGUMI_BASE_URL.to_string(), ""),
        }
    }

    async fn fetch_bangumi_json(&self, cfg: &AnimeSettings, path: &str) -> AppResult<Value> {
        let normalized_path = if path.starts_with('/') {
            path.to_string()
        } else {
            format!("/{path}")
        };
        let mut sources = vec![cfg.bangumi_source.trim().to_string()];
        let backup = cfg.bangumi_backup_source.trim();
        if !backup.is_empty() && backup != "none" && backup != sources[0] {
            sources.push(backup.to_string());
        }
        let mut last_err: Option<AppError> = None;
        for src in sources {
            let (base, proxy_url) = Self::bangumi_endpoint(&src, cfg);
            let url = format!("{base}{normalized_path}");
            let client = match self.client_for(proxy_url) {
                Ok(c) => c,
                Err(e) => {
                    last_err = Some(e);
                    continue;
                }
            };
            match client
                .get(&url)
                .header(reqwest::header::ACCEPT, "application/json")
                .header(reqwest::header::USER_AGENT, BANGUMI_UA)
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => match resp.json::<Value>().await {
                    Ok(v) => return Ok(v),
                    Err(e) => last_err = Some(AppError::msg(format!("Bangumi JSON 解析失败: {e}"))),
                },
                Ok(resp) => {
                    last_err = Some(AppError::msg(format!(
                        "Bangumi ({src}) 请求失败: HTTP {}",
                        resp.status()
                    )));
                }
                Err(e) => {
                    last_err = Some(AppError::msg(format!("Bangumi ({src}) 连接失败: {e}")));
                }
            }
        }
        Err(last_err.unwrap_or_else(|| AppError::msg("Bangumi 请求失败")))
    }

    pub async fn test_connection(&self, cfg: &AnimeSettings) -> AppResult<String> {
        let days = self.get_bangumi_calendar(cfg, true).await?;
        let total: usize = days.iter().map(|d| d.items.len()).sum();
        Ok(format!(
            "Bangumi 连接正常（共 {} 天，{} 部在播番剧）",
            days.len(),
            total
        ))
    }

    pub async fn get_bangumi_calendar(
        &self,
        cfg: &AnimeSettings,
        force_refresh: bool,
    ) -> AppResult<Vec<BangumiCalendarDay>> {
        if !force_refresh {
            if let Some(hit) = self.calendar_cache.read().as_ref() {
                if hit.expires_at > Instant::now() {
                    return Ok(hit.value.clone());
                }
            }
        }
        let data = self.fetch_bangumi_json(cfg, "/calendar").await?;
        let days = parse_bangumi_calendar(&data);
        if days.is_empty() {
            return Err(AppError::msg("Bangumi 日历返回为空"));
        }
        *self.calendar_cache.write() = Some(CacheEntry {
            value: days.clone(),
            expires_at: Instant::now() + Duration::from_secs(3600),
        });
        Ok(days)
    }

    pub async fn get_bangumi_subject(
        &self,
        cfg: &AnimeSettings,
        id: i64,
    ) -> AppResult<BangumiSubject> {
        if let Some(hit) = self.subject_cache.read().get(&id) {
            if hit.expires_at > Instant::now() {
                return Ok(hit.value.clone());
            }
        }
        let data = self
            .fetch_bangumi_json(cfg, &format!("/v0/subjects/{id}"))
            .await?;
        let origin = if cfg.bangumi_source == "sakura" {
            BANGUMI_SAKURA_SITE_URL
        } else {
            BANGUMI_OFFICIAL_SITE_URL
        };
        let images = parse_bgm_images(data.get("images"));
        let poster = images.best().to_string();
        let tags = data
            .get("tags")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .take(12)
                    .filter_map(|t| t.get("name").and_then(Value::as_str).map(ToString::to_string))
                    .collect()
            })
            .unwrap_or_default();
        let subject = BangumiSubject {
            id,
            name: data
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            name_cn: data
                .get("name_cn")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            date: data
                .get("date")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            summary: data
                .get("summary")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string(),
            poster,
            rating: data
                .pointer("/rating/score")
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
            rating_total: data
                .pointer("/rating/total")
                .and_then(Value::as_i64)
                .unwrap_or(0),
            eps: data
                .get("eps")
                .or_else(|| data.get("total_episodes"))
                .and_then(Value::as_i64)
                .filter(|n| *n > 0)
                .map(|n| n as i32),
            tags,
            site_url: format!("{origin}/subject/{id}"),
        };
        self.subject_cache.write().insert(
            id,
            CacheEntry {
                value: subject.clone(),
                expires_at: Instant::now() + Duration::from_secs(3600),
            },
        );
        Ok(subject)
    }

    /// Fetch weekly anime schedule supporting `anilist`, `bangumi` (+LiveChart), `yuc`, and `auto` fallback.
    pub async fn get_schedule(
        &self,
        cfg: &AnimeSettings,
        source_override: Option<&str>,
        force_refresh: bool,
    ) -> AppResult<AnimeScheduleData> {
        let requested = normalize_schedule_source(
            source_override.unwrap_or(cfg.schedule_source.as_str()),
        );
        if !force_refresh {
            if let Some(hit) = self.schedule_cache.read().get(&requested) {
                if hit.expires_at > Instant::now() {
                    let mut cached = hit.value.clone();
                    cached.from_cache = true;
                    return Ok(cached);
                }
            }
        }

        let order: Vec<&str> = if requested == "auto" {
            vec!["anilist", "bangumi", "yuc"]
        } else {
            vec![requested.as_str()]
        };

        // Preload Bangumi calendar best-effort so AniList/YuC can enrich Chinese names & IDs
        let bgm_calendar = self.get_bangumi_calendar(cfg, false).await.ok();
        let mut fallback_errors = Vec::new();

        for src in order {
            let attempt = match src {
                "anilist" => self.fetch_anilist_schedule(cfg, bgm_calendar.as_deref()).await,
                "bangumi" => self.fetch_bangumi_livechart_schedule(cfg, bgm_calendar.clone()).await,
                "yuc" => self.fetch_yuc_schedule(cfg, bgm_calendar.as_deref()).await,
                _ => continue,
            };
            match attempt {
                Ok(mut data) => {
                    let has_any = !data.online.is_empty()
                        || data.days.iter().any(|d| !d.slots.is_empty() || !d.unknown.is_empty())
                        || !data.unknown.is_empty();
                    if requested == "auto" && !has_any {
                        fallback_errors.push(format!("{src}: 返回空时刻表"));
                        continue;
                    }
                    data.requested_source = requested.clone();
                    data.from_cache = false;
                    data.fallback_errors = fallback_errors.clone();
                    let ttl = Duration::from_secs(2 * 3600);
                    self.schedule_cache.write().insert(
                        requested.clone(),
                        CacheEntry {
                            value: data.clone(),
                            expires_at: Instant::now() + ttl,
                        },
                    );
                    self.schedule_cache.write().insert(
                        src.to_string(),
                        CacheEntry {
                            value: data.clone(),
                            expires_at: Instant::now() + ttl,
                        },
                    );
                    return Ok(data);
                }
                Err(err) => {
                    warn!("[anime-schedule] source '{src}' failed: {err}");
                    fallback_errors.push(format!("{src}: {err}"));
                }
            }
        }

        Err(AppError::msg(format!(
            "动漫时刻表加载失败（{}）",
            fallback_errors.join("；")
        )))
    }

    async fn fetch_bangumi_livechart_schedule(
        &self,
        cfg: &AnimeSettings,
        preloaded_calendar: Option<Vec<BangumiCalendarDay>>,
    ) -> AppResult<AnimeScheduleData> {
        let calendar = match preloaded_calendar {
            Some(c) if !c.is_empty() => c,
            _ => self.get_bangumi_calendar(cfg, false).await?,
        };
        let (season, year, _) = current_beijing_season(Utc::now().timestamp());
        let livechart_url = format!("https://www.livechart.me/{season}-{year}/all");
        let client = self.client_for(&cfg.bangumi_proxy_url)?;
        let cards = match client
            .get(&livechart_url)
            .header(reqwest::header::USER_AGENT, LIVE_CHART_UA)
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                let html = resp.text().await.unwrap_or_default();
                parse_livechart_html(&html)
            }
            _ => Vec::new(),
        };

        Ok(build_bangumi_schedule(
            &calendar,
            &cards,
            season,
            year,
            Utc::now().timestamp(),
        ))
    }

    async fn fetch_anilist_schedule(
        &self,
        cfg: &AnimeSettings,
        bgm_calendar: Option<&[BangumiCalendarDay]>,
    ) -> AppResult<AnimeScheduleData> {
        let now_ts = Utc::now().timestamp();
        let (week_start_ts, dates) = current_beijing_week(now_ts);
        let from = week_start_ts - 1;
        let to = week_start_ts + 7 * 86400;
        let client = self.client_for(&cfg.bangumi_proxy_url)?;

        let mut raw_schedules = Vec::new();
        for page in 1..=6 {
            let resp = client
                .post(ANILIST_GRAPHQL_URL)
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .header(reqwest::header::ACCEPT, "application/json")
                .header(reqwest::header::USER_AGENT, BANGUMI_UA)
                .json(&json!({
                    "query": ANILIST_QUERY,
                    "variables": { "from": from, "to": to, "page": page }
                }))
                .send()
                .await?;
            if !resp.status().is_success() {
                return Err(AppError::msg(format!(
                    "AniList 请求失败: HTTP {}",
                    resp.status()
                )));
            }
            let body: Value = resp.json().await?;
            if body
                .get("errors")
                .and_then(Value::as_array)
                .is_some_and(|e| !e.is_empty())
            {
                return Err(AppError::msg("AniList GraphQL 返回错误"));
            }
            let Some(page_obj) = body.pointer("/data/Page") else {
                return Err(AppError::msg("AniList 未返回有效 Page 数据"));
            };
            if let Some(arr) = page_obj.get("airingSchedules").and_then(Value::as_array) {
                raw_schedules.extend(arr.iter().cloned());
            }
            let has_next = page_obj
                .pointer("/pageInfo/hasNextPage")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if !has_next {
                break;
            }
            tokio::time::sleep(Duration::from_millis(450)).await;
        }

        let mut data = parse_anilist_schedules(&raw_schedules, week_start_ts, &dates, now_ts);
        if let Some(cal) = bgm_calendar {
            enrich_schedule_with_bangumi(&mut data, cal);
        }
        Ok(data)
    }

    async fn fetch_yuc_schedule(
        &self,
        cfg: &AnimeSettings,
        bgm_calendar: Option<&[BangumiCalendarDay]>,
    ) -> AppResult<AnimeScheduleData> {
        let now_ts = Utc::now().timestamp();
        let (season, year, season_month) = current_beijing_season(now_ts);
        let url = format!("https://yuc.wiki/{year}{season_month:02}/");
        let client = self.client_for(&cfg.bangumi_proxy_url)?;
        let resp = client
            .get(&url)
            .header(reqwest::header::USER_AGENT, LIVE_CHART_UA)
            .send()
            .await?;
        if !resp.status().is_success() {
            return Err(AppError::msg(format!(
                "YuC 时刻表请求失败: HTTP {}",
                resp.status()
            )));
        }
        let html = resp.text().await?;
        let mut data = parse_yuc_schedule_html(&html, &url, season, year, season_month, now_ts)?;
        if let Some(cal) = bgm_calendar {
            enrich_schedule_with_bangumi(&mut data, cal);
        }
        Ok(data)
    }
}

pub fn normalize_schedule_source(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "anilist" => "anilist".to_string(),
        "bangumi" => "bangumi".to_string(),
        "yuc" => "yuc".to_string(),
        _ => "auto".to_string(),
    }
}

fn beijing_offset() -> FixedOffset {
    FixedOffset::east_opt(8 * 3600).unwrap()
}

pub fn current_beijing_season(now_ts: i64) -> (&'static str, i32, u32) {
    let dt = beijing_offset()
        .timestamp_opt(now_ts, 0)
        .single()
        .unwrap_or_else(|| Utc::now().with_timezone(&beijing_offset()));
    let quarter = ((dt.month() - 1) / 3) as usize;
    let month = (quarter as u32) * 3 + 1;
    (SEASONS[quarter.min(3)], dt.year(), month)
}

fn current_beijing_week(now_ts: i64) -> (i64, Vec<String>) {
    let offset = beijing_offset();
    let dt = offset
        .timestamp_opt(now_ts, 0)
        .single()
        .unwrap_or_else(|| Utc::now().with_timezone(&offset));
    let weekday_idx = dt.weekday().num_days_from_monday() as i64; // 0=Mon..6=Sun
    let today_date = dt.date_naive();
    let monday = today_date - chrono::Duration::days(weekday_idx);
    let monday_dt = offset
        .from_local_datetime(&monday.and_hms_opt(0, 0, 0).unwrap())
        .single()
        .unwrap();
    let dates = (0..7)
        .map(|i| (monday + chrono::Duration::days(i)).format("%Y-%m-%d").to_string())
        .collect();
    (monday_dt.timestamp(), dates)
}

pub fn ts_to_beijing_hm_weekday(ts: i64) -> (String, usize) {
    let dt = beijing_offset()
        .timestamp_opt(ts, 0)
        .single()
        .unwrap_or_else(|| Utc::now().with_timezone(&beijing_offset()));
    let hm = format!("{:02}:{:02}", dt.hour(), dt.minute());
    let wd = dt.weekday().num_days_from_monday() as usize;
    (hm, wd)
}

fn https_url(raw: &str) -> String {
    let t = raw.trim();
    if let Some(rest) = t.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        t.to_string()
    }
}

fn parse_bgm_images(v: Option<&Value>) -> BangumiImages {
    let get = |k: &str| {
        v.and_then(|o| o.get(k))
            .and_then(Value::as_str)
            .map(https_url)
            .unwrap_or_default()
    };
    BangumiImages {
        large: get("large"),
        common: get("common"),
        medium: get("medium"),
        small: get("small"),
        grid: get("grid"),
    }
}

pub fn parse_bangumi_calendar(data: &Value) -> Vec<BangumiCalendarDay> {
    let Some(arr) = data.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in arr {
        let raw_en = entry
            .pointer("/weekday/en")
            .and_then(Value::as_str)
            .unwrap_or("");
        let wd_idx = WEEKDAYS
            .iter()
            .position(|(en, _)| en.eq_ignore_ascii_case(raw_en))
            .or_else(|| {
                entry
                    .pointer("/weekday/id")
                    .and_then(Value::as_u64)
                    .map(|n| n.saturating_sub(1) as usize)
            })
            .unwrap_or(0)
            .min(6);
        let (en, cn) = WEEKDAYS[wd_idx];
        let items = entry
            .get("items")
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .filter_map(|it| {
                        let id = it.get("id")?.as_i64()?;
                        let name = it.get("name").and_then(Value::as_str).unwrap_or("").trim().to_string();
                        let name_cn = it
                            .get("name_cn")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        if name.is_empty() && name_cn.is_empty() {
                            return None;
                        }
                        let images = parse_bgm_images(it.get("images"));
                        let poster = images.best().to_string();
                        let rating = it
                            .pointer("/rating/score")
                            .and_then(Value::as_f64)
                            .filter(|r| *r > 0.0);
                        let air_date = it
                            .get("air_date")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        Some(BangumiCalendarItem {
                            id,
                            name,
                            name_cn,
                            rating,
                            air_date,
                            weekday: wd_idx,
                            poster,
                            images,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        out.push(BangumiCalendarDay {
            en: en.to_string(),
            cn: cn.to_string(),
            items,
        });
    }
    out
}

pub fn parse_livechart_html(html: &str) -> Vec<LiveChartCard> {
    let doc = Html::parse_document(html);
    let card_sel = Selector::parse("article.anime, article[data-anime-id]").unwrap();
    let time_sel = Selector::parse(
        ".episode-countdown time[data-timestamp], time[data-controller~=\"countdown\"][data-timestamp]",
    )
    .unwrap();

    let mut cards = Vec::new();
    for el in doc.select(&card_sel) {
        let attr = |k: &str| el.value().attr(k).unwrap_or("").trim().to_string();
        let native = {
            let a = attr("data-anime-item-native-title");
            if a.is_empty() { attr("data-native") } else { a }
        };
        let english = {
            let a = attr("data-anime-item-english-title");
            if a.is_empty() { attr("data-english") } else { a }
        };
        let romaji = {
            let a = attr("data-anime-item-romanized-native-title");
            if a.is_empty() { attr("data-romaji") } else { a }
        };
        let next_ts = el
            .select(&time_sel)
            .next()
            .and_then(|t| t.value().attr("data-timestamp"))
            .and_then(|s| s.parse::<i64>().ok())
            .filter(|n| *n > 0);
        if !native.is_empty() || !english.is_empty() || !romaji.is_empty() {
            cards.push(LiveChartCard {
                native,
                english,
                romaji,
                next_ts,
            });
        }
    }
    cards
}

fn norm_match_key(s: &str) -> String {
    static STRIP_RE: OnceLock<Regex> = OnceLock::new();
    let re = STRIP_RE.get_or_init(|| {
        Regex::new(r"(?i)2nd|second|Ⅱ|ＩＩ|第2期|2期|第二|第2|二期|[\s「」『』【】《》〈〉\-—_()（）:：!！?？.,，。·'“”‘’]").unwrap()
    });
    re.replace_all(&s.to_lowercase(), "").into_owned()
}

fn match_livechart_time(
    item: &BangumiCalendarItem,
    by_name: &HashMap<String, Option<i64>>,
) -> Option<i64> {
    let key = {
        let k = norm_match_key(&item.name);
        if k.is_empty() {
            norm_match_key(&item.name_cn)
        } else {
            k
        }
    };
    if key.is_empty() {
        return None;
    }
    if let Some(ts) = by_name.get(&key) {
        return *ts;
    }
    let key_chars = key.chars().count();
    if key_chars < 6 {
        return None;
    }
    let mut best: Option<i64> = None;
    let mut best_len = 0usize;
    for (k, ts) in by_name {
        let k_chars = k.chars().count();
        if k_chars < 6 {
            continue;
        }
        if key.contains(k.as_str()) && k_chars > best_len {
            best = *ts;
            best_len = k_chars;
        } else if k.contains(key.as_str()) && key_chars > best_len {
            best = *ts;
            best_len = key_chars;
        }
    }
    best
}

pub fn build_bangumi_schedule(
    calendar: &[BangumiCalendarDay],
    cards: &[LiveChartCard],
    season: &str,
    year: i32,
    now_ts: i64,
) -> AnimeScheduleData {
    let mut by_name: HashMap<String, Option<i64>> = HashMap::new();
    for c in cards {
        for nm in [&c.native, &c.english, &c.romaji] {
            let k = norm_match_key(nm);
            if !k.is_empty() {
                by_name.entry(k).or_insert(c.next_ts);
            }
        }
    }

    let mut day_slots: Vec<BTreeMap<String, Vec<AnimeScheduleItem>>> =
        (0..7).map(|_| BTreeMap::new()).collect();
    let mut day_unknown: Vec<Vec<AnimeScheduleItem>> = (0..7).map(|_| Vec::new()).collect();
    let mut all_unknown: Vec<AnimeScheduleItem> = Vec::new();

    for day in calendar {
        for it in &day.items {
            if it.poster.is_empty() {
                continue;
            }
            let base = AnimeScheduleItem {
                id: it.id.to_string(),
                bangumi_id: Some(it.id),
                name: it.name.clone(),
                name_cn: it.name_cn.clone(),
                alternate_titles: Vec::new(),
                weekday: it.weekday as i32,
                time: None,
                schedule_label: None,
                airing_at: None,
                episode: None,
                rating: it.rating.map(|r| format!("{r:.1}")),
                air_date: if it.air_date.is_empty() {
                    None
                } else {
                    Some(it.air_date.clone())
                },
                poster: it.poster.clone(),
            };
            if let Some(ts) = match_livechart_time(it, &by_name) {
                let (hm, wd) = ts_to_beijing_hm_weekday(ts);
                let mut slotted = base;
                slotted.weekday = wd as i32;
                slotted.time = Some(hm.clone());
                slotted.airing_at = Some(ts);
                day_slots[wd].entry(hm).or_default().push(slotted);
            } else {
                let wd = it.weekday.min(6);
                day_unknown[wd].push(base.clone());
                all_unknown.push(base);
            }
        }
    }

    let (_, dates) = current_beijing_week(now_ts);
    let days = WEEKDAYS
        .iter()
        .enumerate()
        .map(|(wd, (en, cn))| AnimeScheduleDay {
            en: (*en).to_string(),
            cn: (*cn).to_string(),
            date: dates.get(wd).cloned(),
            slots: day_slots[wd]
                .iter()
                .map(|(time, items)| AnimeScheduleSlot {
                    time: time.clone(),
                    items: items.clone(),
                })
                .collect(),
            unknown: day_unknown[wd].clone(),
        })
        .collect();

    AnimeScheduleData {
        source: "bangumi".to_string(),
        requested_source: "bangumi".to_string(),
        generated_at: now_ts,
        season: season.to_string(),
        year,
        days,
        unknown: all_unknown,
        online: Vec::new(),
        from_cache: false,
        fallback_errors: Vec::new(),
    }
}

pub fn parse_anilist_schedules(
    airings: &[Value],
    week_start_ts: i64,
    dates: &[String],
    now_ts: i64,
) -> AnimeScheduleData {
    let mut day_slots: Vec<BTreeMap<String, Vec<AnimeScheduleItem>>> =
        (0..7).map(|_| BTreeMap::new()).collect();

    for airing in airings {
        let Some(media) = airing.get("media").filter(|v| !v.is_null()) else {
            continue;
        };
        let Some(airing_at) = airing.get("airingAt").and_then(Value::as_i64) else {
            continue;
        };
        let diff = airing_at - week_start_ts;
        if diff < 0 || diff >= 7 * 86400 {
            continue;
        }
        let wd = (diff / 86400) as usize;
        let id = airing
            .get("id")
            .and_then(Value::as_i64)
            .map(|n| n.to_string())
            .unwrap_or_default();
        let episode = airing.get("episode").and_then(Value::as_i64).map(|n| n as i32);

        let mut titles: Vec<String> = Vec::new();
        for ptr in ["/title/native", "/title/romaji", "/title/english"] {
            if let Some(s) = media.pointer(ptr).and_then(Value::as_str).map(str::trim) {
                if !s.is_empty() {
                    titles.push(s.to_string());
                }
            }
        }
        if let Some(syns) = media.get("synonyms").and_then(Value::as_array) {
            for s in syns.iter().filter_map(Value::as_str).map(str::trim) {
                if !s.is_empty() {
                    titles.push(s.to_string());
                }
            }
        }
        if titles.is_empty() {
            continue;
        }
        let name = titles.remove(0);
        let poster = media
            .pointer("/coverImage/large")
            .or_else(|| media.pointer("/coverImage/medium"))
            .and_then(Value::as_str)
            .map(https_url)
            .unwrap_or_default();
        let rating = media
            .get("averageScore")
            .and_then(Value::as_f64)
            .map(|s| format!("{:.1}", s / 10.0));
        let air_date = media
            .pointer("/startDate/year")
            .and_then(Value::as_i64)
            .map(|y| y.to_string());
        let (hm, _) = ts_to_beijing_hm_weekday(airing_at);

        day_slots[wd]
            .entry(hm.clone())
            .or_default()
            .push(AnimeScheduleItem {
                id,
                bangumi_id: None,
                name,
                name_cn: String::new(),
                alternate_titles: titles,
                weekday: wd as i32,
                time: Some(hm),
                schedule_label: None,
                airing_at: Some(airing_at),
                episode,
                rating,
                air_date,
                poster,
            });
    }

    let (season, year, _) = current_beijing_season(now_ts);
    let days = WEEKDAYS
        .iter()
        .enumerate()
        .map(|(wd, (en, cn))| AnimeScheduleDay {
            en: (*en).to_string(),
            cn: (*cn).to_string(),
            date: dates.get(wd).cloned(),
            slots: day_slots[wd]
                .iter()
                .map(|(time, items)| AnimeScheduleSlot {
                    time: time.clone(),
                    items: items.clone(),
                })
                .collect(),
            unknown: Vec::new(),
        })
        .collect();

    AnimeScheduleData {
        source: "anilist".to_string(),
        requested_source: "anilist".to_string(),
        generated_at: now_ts,
        season: season.to_string(),
        year,
        days,
        unknown: Vec::new(),
        online: Vec::new(),
        from_cache: false,
        fallback_errors: Vec::new(),
    }
}

fn parse_yuc_air_date(label: &str, year: i32, season_month: u32) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"^(\d{1,2})/(\d{1,2})(?:\D|$)").unwrap());
    let caps = re.captures(label.trim())?;
    let m: u32 = caps.get(1)?.as_str().parse().ok()?;
    let d: u32 = caps.get(2)?.as_str().parse().ok()?;
    let offset = m as i32 - season_month as i32;
    let air_year = year + if offset > 6 { -1 } else if offset < -6 { 1 } else { 0 };
    let date = NaiveDate::from_ymd_opt(air_year, m, d)?;
    Some(date.format("%Y-%m-%d").to_string())
}

pub fn parse_yuc_schedule_html(
    html: &str,
    base_url: &str,
    season: &str,
    year: i32,
    season_month: u32,
    now_ts: i64,
) -> AppResult<AnimeScheduleData> {
    let online_split_re = Regex::new(r"<!--\s*网络放送&其他\s*-->").unwrap();
    let intro_split_re = Regex::new(r"<!--\s*新番介绍部分\s*-->").unwrap();
    let day_re = Regex::new(r"<!--\s*(周[一二三四五六日])\s*-->").unwrap();
    let time_re = Regex::new(r"^(\d{1,2}):(\d{2})[~～]?$").unwrap();
    let ws_re = Regex::new(r"\s+").unwrap();

    let (weekly_html, online_html) = match online_split_re.find(html) {
        Some(m) => (&html[..m.start()], &html[m.end()..]),
        None => (html, ""),
    };

    let mut day_slots: Vec<BTreeMap<String, Vec<AnimeScheduleItem>>> =
        (0..7).map(|_| BTreeMap::new()).collect();
    let mut online_items: Vec<AnimeScheduleItem> = Vec::new();
    let base = url::Url::parse(base_url).ok();

    let parse_section = |section: &str,
                         weekday: i32,
                         day_slots: &mut Vec<BTreeMap<String, Vec<AnimeScheduleItem>>>,
                         online_items: &mut Vec<AnimeScheduleItem>| {
        let is_online = weekday == -1;
        let doc = Html::parse_fragment(section);
        let cover_sel = Selector::parse(if is_online { ".div_date_" } else { ".div_date" }).unwrap();
        let title_sel = Selector::parse("td[class^=\"date_title_\"]").unwrap();
        let label_sel = Selector::parse(if is_online { ".pmfs2" } else { ".imgep" }).unwrap();
        let img_sel = Selector::parse("img").unwrap();
        let time_sel = Selector::parse(".imgtext4, .imgtext5").unwrap();

        for (index, cover) in doc.select(&cover_sel).enumerate() {
            let parent = cover.parent().and_then(scraper::ElementRef::wrap);
            let title_text = parent
                .and_then(|p| p.select(&title_sel).next())
                .map(|t| {
                    let joined = t.text().collect::<Vec<_>>().join(" ");
                    ws_re.replace_all(joined.trim(), " ").into_owned()
                })
                .unwrap_or_default();
            if title_text.is_empty() {
                continue;
            }
            let label = if is_online {
                parent
                    .and_then(|p| p.select(&label_sel).next())
                    .map(|e| e.text().collect::<String>().trim().to_string())
                    .unwrap_or_default()
            } else {
                cover
                    .select(&label_sel)
                    .next()
                    .map(|e| e.text().collect::<String>().trim().to_string())
                    .unwrap_or_default()
            };
            let raw_poster = cover
                .select(&img_sel)
                .next()
                .and_then(|i| i.value().attr("data-src").or_else(|| i.value().attr("src")))
                .unwrap_or("")
                .trim();
            let poster = if raw_poster.is_empty() {
                String::new()
            } else if let Some(b) = &base {
                b.join(raw_poster)
                    .ok()
                    .filter(|u| u.scheme() == "https" || u.scheme() == "http")
                    .map(|u| u.to_string())
                    .unwrap_or_default()
            } else {
                raw_poster.to_string()
            };

            let item = AnimeScheduleItem {
                id: format!("yuc-{weekday}-{index}"),
                bangumi_id: None,
                name: title_text,
                name_cn: String::new(),
                alternate_titles: Vec::new(),
                weekday,
                time: None,
                schedule_label: None,
                airing_at: None,
                episode: None,
                rating: None,
                air_date: parse_yuc_air_date(&label, year, season_month),
                poster,
            };

            if is_online {
                if !label.is_empty() {
                    let mut oi = item;
                    oi.schedule_label = Some(label);
                    online_items.push(oi);
                }
                continue;
            }

            let raw_time = cover
                .select(&time_sel)
                .next()
                .map(|e| e.text().collect::<String>().trim().to_string())
                .unwrap_or_default();
            let Some(caps) = time_re.captures(&raw_time) else {
                continue;
            };
            let Ok(hours) = caps[1].parse::<u32>() else {
                continue;
            };
            let Ok(minutes) = caps[2].parse::<u32>() else {
                continue;
            };
            if minutes >= 60 {
                continue;
            }
            let day_index = ((weekday as u32) + hours / 24) as usize % 7;
            let hm = format!("{:02}:{:02}", hours % 24, minutes);
            let mut slotted = item;
            slotted.weekday = day_index as i32;
            slotted.time = Some(hm.clone());
            day_slots[day_index].entry(hm).or_default().push(slotted);
        }
    };

    let markers: Vec<(usize, usize, usize)> = day_re
        .captures_iter(weekly_html)
        .filter_map(|cap| {
            let m = cap.get(0)?;
            let cn = cap.get(1)?.as_str();
            let wd = WEEKDAYS.iter().position(|(_, c)| *c == cn)?;
            Some((m.start(), m.end(), wd))
        })
        .collect();

    for (i, (_, end, wd)) in markers.iter().enumerate() {
        let next_start = markers
            .get(i + 1)
            .map(|(s, _, _)| *s)
            .unwrap_or(weekly_html.len());
        parse_section(&weekly_html[*end..next_start], *wd as i32, &mut day_slots, &mut online_items);
    }

    if !online_html.is_empty() {
        let online_sec = match intro_split_re.find(online_html) {
            Some(m) => &online_html[..m.start()],
            None => online_html,
        };
        parse_section(online_sec, -1, &mut day_slots, &mut online_items);
    }

    if online_items.is_empty() && day_slots.iter().all(|m| m.is_empty()) {
        return Err(AppError::msg("YuC 页面未解析到时刻表条目"));
    }

    let (_, dates) = current_beijing_week(now_ts);
    let days = WEEKDAYS
        .iter()
        .enumerate()
        .map(|(wd, (en, cn))| AnimeScheduleDay {
            en: (*en).to_string(),
            cn: (*cn).to_string(),
            date: dates.get(wd).cloned(),
            slots: day_slots[wd]
                .iter()
                .map(|(time, items)| AnimeScheduleSlot {
                    time: time.clone(),
                    items: items.clone(),
                })
                .collect(),
            unknown: Vec::new(),
        })
        .collect();

    Ok(AnimeScheduleData {
        source: "yuc".to_string(),
        requested_source: "yuc".to_string(),
        generated_at: now_ts,
        season: season.to_string(),
        year,
        days,
        unknown: Vec::new(),
        online: online_items,
        from_cache: false,
        fallback_errors: Vec::new(),
    })
}

fn enrich_normalize(title: &str) -> String {
    title
        .to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

fn build_bgm_title_index(calendar: &[BangumiCalendarDay]) -> HashMap<String, Option<BangumiTitleMatch>> {
    let mut index: HashMap<String, Option<BangumiTitleMatch>> = HashMap::new();
    for day in calendar {
        for it in &day.items {
            let entry = BangumiTitleMatch {
                id: it.id,
                name_cn: it.name_cn.clone(),
            };
            for t in [&it.name, &it.name_cn] {
                let k = enrich_normalize(t);
                if k.is_empty() {
                    continue;
                }
                match index.get(&k) {
                    None => {
                        index.insert(k, Some(entry.clone()));
                    }
                    Some(Some(existing)) if existing.id == entry.id => {}
                    _ => {
                        index.insert(k, None);
                    }
                }
            }
        }
    }
    index
}

fn enrich_item(item: &mut AnimeScheduleItem, idx: &HashMap<String, Option<BangumiTitleMatch>>) {
    if item.bangumi_id.is_some() && !item.name_cn.is_empty() {
        return;
    }
    let mut candidates = vec![item.name.as_str()];
    for alt in &item.alternate_titles {
        candidates.push(alt.as_str());
    }
    for cand in candidates {
        let k = enrich_normalize(cand);
        if let Some(Some(m)) = idx.get(&k) {
            if item.bangumi_id.is_none() {
                item.bangumi_id = Some(m.id);
            }
            if item.name_cn.is_empty() && !m.name_cn.is_empty() {
                item.name_cn = m.name_cn.clone();
            }
            return;
        }
    }
}

pub fn enrich_schedule_with_bangumi(data: &mut AnimeScheduleData, calendar: &[BangumiCalendarDay]) {
    let idx = build_bgm_title_index(calendar);
    for day in &mut data.days {
        for slot in &mut day.slots {
            for item in &mut slot.items {
                enrich_item(item, &idx);
            }
        }
        for item in &mut day.unknown {
            enrich_item(item, &idx);
        }
    }
    for item in &mut data.online {
        enrich_item(item, &idx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_livechart_and_matches_bangumi_schedule() {
        let html = r#"
        <article class="anime" data-anime-id="101" data-anime-item-native-title="葬送のフリーレン" data-anime-item-english-title="Frieren">
          <div class="episode-countdown"><time data-timestamp="1767362400"></time></div>
        </article>"#;
        let cards = parse_livechart_html(html);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].next_ts, Some(1767362400));

        let calendar = vec![BangumiCalendarDay {
            en: "Fri".into(),
            cn: "周五".into(),
            items: vec![
                BangumiCalendarItem {
                    id: 400602,
                    name: "葬送のフリーレン".into(),
                    name_cn: "葬送的芙莉莲".into(),
                    rating: Some(8.6),
                    air_date: "2026-01-02".into(),
                    weekday: 4,
                    poster: "https://lain.bgm.tv/pic/cover/l/frieren.jpg".into(),
                    images: BangumiImages::default(),
                },
                BangumiCalendarItem {
                    id: 400999,
                    name: "未知番剧XYZ".into(),
                    name_cn: "未知番剧".into(),
                    rating: None,
                    air_date: "2026-01-02".into(),
                    weekday: 4,
                    poster: "https://lain.bgm.tv/pic/cover/l/unknown.jpg".into(),
                    images: BangumiImages::default(),
                },
            ],
        }];

        let sched = build_bangumi_schedule(&calendar, &cards, "winter", 2026, 1767360000);
        assert_eq!(sched.source, "bangumi");
        assert_eq!(sched.unknown.len(), 1);
        assert_eq!(sched.days[4].unknown.len(), 1);
        let matched_count: usize = sched
            .days
            .iter()
            .flat_map(|d| d.slots.iter())
            .map(|s| s.items.len())
            .sum();
        assert_eq!(matched_count, 1);
    }

    #[test]
    fn parses_yuc_schedule_with_after_midnight_rollover_and_online() {
        let html = r#"
        <!-- 周一 -->
        <table><tr>
          <td class="div_date">
            <img data-src="img/a.jpg">
            <span class="imgep">1/6</span>
            <span class="imgtext4">25:30~</span>
          </td>
          <td class="date_title_1">深夜新番<br>第二季</td>
        </tr></table>
        <!-- 网络放送&其他 -->
        <table><tr>
          <td class="div_date_"><img src="https://yuc.wiki/img/b.jpg"></td>
          <td class="date_title_2">网播动画</td>
          <td class="pmfs2">1/10 全集上线</td>
        </tr></table>
        <!-- 新番介绍部分 -->
        "#;
        let data = parse_yuc_schedule_html(
            html,
            "https://yuc.wiki/202601/",
            "winter",
            2026,
            1,
            1767360000,
        )
        .unwrap();
        // Monday 25:30 rolls over to Tuesday (index 1) 01:30
        assert_eq!(data.days[1].slots.len(), 1);
        assert_eq!(data.days[1].slots[0].time, "01:30");
        assert_eq!(data.days[1].slots[0].items[0].name, "深夜新番 第二季");
        assert_eq!(
            data.days[1].slots[0].items[0].poster,
            "https://yuc.wiki/202601/img/a.jpg"
        );
        assert_eq!(
            data.days[1].slots[0].items[0].air_date.as_deref(),
            Some("2026-01-06")
        );
        assert_eq!(data.online.len(), 1);
        assert_eq!(data.online[0].schedule_label.as_deref(), Some("1/10 全集上线"));
    }

    #[test]
    fn parses_anilist_and_enriches_chinese_title() {
        let now_ts = 1767571200; // 2026-01-05 00:00 UTC (Monday)
        let (week_start, dates) = current_beijing_week(now_ts);
        let airings = vec![json!({
            "id": 987,
            "airingAt": week_start + 21 * 3600 + 1800, // Monday 21:30 Beijing
            "episode": 5,
            "media": {
                "title": { "native": "葬送のフリーレン", "romaji": "Sousou no Frieren", "english": "Frieren" },
                "synonyms": [],
                "coverImage": { "large": "https://s4.anilist.co/frieren.jpg", "medium": null },
                "averageScore": 91,
                "startDate": { "year": 2026 }
            }
        })];
        let mut sched = parse_anilist_schedules(&airings, week_start, &dates, now_ts);
        let cal = vec![BangumiCalendarDay {
            en: "Mon".into(),
            cn: "周一".into(),
            items: vec![BangumiCalendarItem {
                id: 400602,
                name: "葬送のフリーレン".into(),
                name_cn: "葬送的芙莉莲".into(),
                rating: Some(8.6),
                air_date: "2026-01-05".into(),
                weekday: 0,
                poster: "https://lain.bgm.tv/f.jpg".into(),
                images: BangumiImages::default(),
            }],
        }];
        enrich_schedule_with_bangumi(&mut sched, &cal);
        let item = &sched.days[0].slots[0].items[0];
        assert_eq!(item.time.as_deref(), Some("21:30"));
        assert_eq!(item.episode, Some(5));
        assert_eq!(item.rating.as_deref(), Some("9.1"));
        assert_eq!(item.name_cn, "葬送的芙莉莲");
        assert_eq!(item.bangumi_id, Some(400602));
    }
}
