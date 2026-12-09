use crate::db::{Database, CURRENT_SCHEMA_VERSION};
use crate::error::{AppError, AppResult};
use crate::models::{
    CustomCategoryItem, DanmakuFilterRule, EpisodeFilterConfig, EpisodeTitleCorrection,
    FavoriteItem, IptvSourceRecord, MetadataCorrection, MigrationImportResult, PlayRecord,
    SkipConfig, SourceScriptRecord, VideoSourceConfig, WebLiveSourceRecord,
};
use chrono::Utc;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub const KV_LOCAL_PREFS: &str = "prefs:local_settings_v1";

/// Phase 7 (T7.4): Export all MoonTV Desktop data into a single portable JSON document.
pub fn export_full_backup(
    db: &Database,
    local_prefs: Option<HashMap<String, String>>,
) -> AppResult<String> {
    let settings = db.load_settings()?;
    let video_sources = db.list_video_sources()?;
    let source_scripts = db.list_source_scripts()?;
    let play_records = db.list_play_records(10_000)?;
    let favorites = db.list_favorites()?;
    let search_history = db.list_search_history()?;
    let skip_configs = db.list_skip_configs()?;
    let episode_filters = db.list_episode_filter_configs()?;
    let episode_title_corrections = db.list_episode_title_corrections()?;
    let metadata_corrections = db.list_metadata_corrections()?;
    let danmaku_filters = db.list_danmaku_filters()?;
    let iptv_sources = db.list_iptv_sources()?;
    let web_live_sources = db.list_web_live_sources()?;

    let persisted_prefs: HashMap<String, String> = match local_prefs {
        Some(map) => map,
        None => db
            .get_global_kv(KV_LOCAL_PREFS)?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default(),
    };

    let bundle = json!({
        "format": "prismplay-desktop-backup",
        "version": 2,
        "schemaVersion": CURRENT_SCHEMA_VERSION,
        "appVersion": env!("CARGO_PKG_VERSION"),
        "exportedAt": Utc::now().to_rfc3339(),
        "settings": settings,
        "videoSources": video_sources,
        "sourceScripts": source_scripts,
        "playRecords": play_records,
        "favorites": favorites,
        "searchHistory": search_history,
        "skipConfigs": skip_configs,
        "episodeFilters": episode_filters,
        "episodeTitleCorrections": episode_title_corrections,
        "metadataCorrections": metadata_corrections,
        "danmakuFilters": danmaku_filters,
        "iptvSources": iptv_sources,
        "webLiveSources": web_live_sources,
        "localPrefs": persisted_prefs,
    });

    serde_json::to_string_pretty(&bundle)
        .map_err(|e| AppError::msg(format!("序列化备份数据失败: {e}")))
}

/// Phase 7 (T7.4): Import backup JSON with conflict resolution (`merge` | `overwrite` | `skip`).
/// Automatically recognizes BOTH `prismplay-desktop-backup` AND original MoonTVPlus Web export packs!
pub fn import_backup(
    db: &Database,
    raw_json: &str,
    conflict_strategy: &str,
) -> AppResult<MigrationImportResult> {
    let strategy = match conflict_strategy.trim() {
        "overwrite" | "skip" | "merge" => conflict_strategy.trim(),
        _ => "merge",
    };

    let root: Value = serde_json::from_str(raw_json.trim().trim_start_matches('\u{FEFF}'))
        .map_err(|e| AppError::msg(format!("无效的 JSON 备份文件: {e}")))?;
    let Some(obj) = root.as_object() else {
        return Err(AppError::msg("备份文件根节点必须是 JSON 对象"));
    };

    db.in_savepoint("backup_import", || {
        if obj.get("format").and_then(|v| v.as_str()) == Some("prismplay-desktop-backup") {
            import_desktop_backup(db, obj, strategy)
        } else {
            import_moontvplus_web_pack(db, &root, strategy)
        }
    })
}

fn import_desktop_backup(
    db: &Database,
    obj: &serde_json::Map<String, Value>,
    strategy: &str,
) -> AppResult<MigrationImportResult> {
    let mut res = MigrationImportResult {
        detected_format: "prismplay-desktop".into(),
        ..Default::default()
    };

    if strategy == "overwrite" {
        db.factory_reset(true)?;
    }

    for array_key in [
        "videoSources",
        "sourceScripts",
        "playRecords",
        "favorites",
        "searchHistory",
        "iptvSources",
        "webLiveSources",
    ] {
        if let Some(val) = obj.get(array_key) {
            if !val.is_null() && !val.is_array() {
                return Err(AppError::msg(format!(
                    "备份文件字段 `{array_key}` 格式错误（应为数组），已回滚覆盖操作"
                )));
            }
        }
    }

    if let Some(sv) = obj.get("settings") {
        if !sv.is_null() {
            if !sv.is_object() {
                return Err(AppError::msg(
                    "备份文件 `settings` 字段格式错误（应为对象），已回滚覆盖操作",
                ));
            }
            if strategy != "skip" {
                let (recovered, had_warnings) =
                    crate::db::deserialize_settings_value_non_destructive(sv);
                db.save_settings(&recovered)?;
                res.settings_imported = true;
                if had_warnings {
                    res.warnings
                        .push("settings 部分旧字段已按默认值自动修复".into());
                }
            }
        }
    }

    if let Some(arr) = obj.get("videoSources").and_then(|v| v.as_array()) {
        let existing: HashSet<String> = db
            .list_video_sources()?
            .into_iter()
            .map(|s| s.key)
            .collect();
        for item in arr {
            if let Ok(src) = serde_json::from_value::<VideoSourceConfig>(item.clone()) {
                if strategy == "skip" && existing.contains(&src.key) {
                    continue;
                }
                if db.upsert_video_source(&src).is_ok() {
                    res.sources_imported += 1;
                }
            }
        }
    }

    if let Some(arr) = obj.get("sourceScripts").and_then(|v| v.as_array()) {
        let existing: HashSet<String> = db
            .list_source_scripts()?
            .into_iter()
            .map(|s| s.key)
            .collect();
        for item in arr {
            if let Ok(sc) = serde_json::from_value::<SourceScriptRecord>(item.clone()) {
                if strategy == "skip" && existing.contains(&sc.key) {
                    continue;
                }
                if db.save_source_script(&sc).is_ok() {
                    res.scripts_imported += 1;
                }
            }
        }
    }

    if let Some(arr) = obj.get("playRecords").and_then(|v| v.as_array()) {
        let existing: HashSet<String> = db
            .list_play_records(10_000)?
            .into_iter()
            .map(|r| r.id)
            .collect();
        for item in arr {
            if let Ok(rec) = serde_json::from_value::<PlayRecord>(item.clone()) {
                if strategy == "skip" && existing.contains(&rec.id) {
                    continue;
                }
                if db.upsert_play_record(&rec).is_ok() {
                    res.play_records_imported += 1;
                }
            }
        }
    }

    if let Some(arr) = obj.get("favorites").and_then(|v| v.as_array()) {
        let existing: HashSet<String> = db.list_favorites()?.into_iter().map(|f| f.key).collect();
        for item in arr {
            if let Ok(fav) = serde_json::from_value::<FavoriteItem>(item.clone()) {
                if strategy == "skip" && existing.contains(&fav.key) {
                    continue;
                }
                if db.upsert_favorite(&fav).is_ok() {
                    res.favorites_imported += 1;
                }
            }
        }
    }

    if let Some(arr) = obj.get("searchHistory").and_then(|v| v.as_array()) {
        for item in arr.iter().rev() {
            if let Some(kw) = item.as_str() {
                if !kw.trim().is_empty() && db.add_search_history(kw).is_ok() {
                    res.search_history_imported += 1;
                }
            }
        }
    }

    if let Some(arr) = obj.get("skipConfigs").and_then(|v| v.as_array()) {
        let existing: HashSet<String> = db.list_skip_configs()?.into_iter().map(|s| s.key).collect();
        for item in arr {
            if let Ok(sc) = serde_json::from_value::<SkipConfig>(item.clone()) {
                if strategy == "skip" && existing.contains(&sc.key) {
                    continue;
                }
                if db.save_skip_config(&sc).is_ok() {
                    res.skip_configs_imported += 1;
                }
            }
        }
    }

    if let Some(arr) = obj.get("episodeFilters").and_then(|v| v.as_array()) {
        for item in arr {
            if let Ok(fc) = serde_json::from_value::<EpisodeFilterConfig>(item.clone()) {
                if strategy == "skip" && db.get_episode_filter_config(&fc.key)?.is_some() {
                    continue;
                }
                if db.save_episode_filter_config(&fc).is_ok() {
                    res.episode_filters_imported += 1;
                }
            }
        }
    }

    if let Some(arr) = obj.get("episodeTitleCorrections").and_then(|v| v.as_array()) {
        for item in arr {
            if let Ok(ec) = serde_json::from_value::<EpisodeTitleCorrection>(item.clone()) {
                if strategy == "skip" && db.get_episode_title_correction(&ec.key)?.is_some() {
                    continue;
                }
                if db.save_episode_title_correction(&ec).is_ok() {
                    res.corrections_imported += 1;
                }
            }
        }
    }

    if let Some(arr) = obj.get("metadataCorrections").and_then(|v| v.as_array()) {
        for item in arr {
            if let Ok(mc) = serde_json::from_value::<MetadataCorrection>(item.clone()) {
                if strategy == "skip" && db.get_metadata_correction(&mc.key)?.is_some() {
                    continue;
                }
                if db.save_metadata_correction(&mc).is_ok() {
                    res.corrections_imported += 1;
                }
            }
        }
    }

    if let Some(arr) = obj.get("danmakuFilters").and_then(|v| v.as_array()) {
        let existing: HashSet<String> = db
            .list_danmaku_filters()?
            .into_iter()
            .map(|r| r.pattern)
            .collect();
        for item in arr {
            if let Ok(rule) = serde_json::from_value::<DanmakuFilterRule>(item.clone()) {
                if existing.contains(&rule.pattern) {
                    continue;
                }
                if let Ok(added) = db.add_danmaku_filter(&rule.pattern, rule.is_regex, &rule.note) {
                    if !rule.enabled {
                        let _ = db.toggle_danmaku_filter(added.id, false);
                    }
                    res.danmaku_filters_imported += 1;
                }
            }
        }
    }

    if let Some(arr) = obj.get("iptvSources").and_then(|v| v.as_array()) {
        let existing: HashSet<String> = db
            .list_iptv_sources()?
            .into_iter()
            .map(|s| s.key)
            .collect();
        for item in arr {
            if let Ok(src) = serde_json::from_value::<IptvSourceRecord>(item.clone()) {
                if strategy == "skip" && existing.contains(&src.key) {
                    continue;
                }
                if db.upsert_iptv_source(&src).is_ok() {
                    res.iptv_sources_imported += 1;
                }
            }
        }
    }

    if let Some(arr) = obj.get("webLiveSources").and_then(|v| v.as_array()) {
        let existing: HashSet<String> = db
            .list_web_live_sources()?
            .into_iter()
            .map(|s| s.id)
            .collect();
        for item in arr {
            if let Ok(src) = serde_json::from_value::<WebLiveSourceRecord>(item.clone()) {
                if strategy == "skip" && existing.contains(&src.id) {
                    continue;
                }
                if db.upsert_web_live_source(&src).is_ok() {
                    res.web_live_sources_imported += 1;
                }
            }
        }
    }

    if let Some(prefs_obj) = obj.get("localPrefs").and_then(|v| v.as_object()) {
        let mut merged: HashMap<String, String> = if strategy == "overwrite" {
            HashMap::new()
        } else {
            db.get_global_kv(KV_LOCAL_PREFS)?
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default()
        };
        for (k, v) in prefs_obj {
            if strategy == "skip" && merged.contains_key(k) {
                continue;
            }
            let s = v
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| v.to_string());
            merged.insert(k.clone(), s);
            res.local_prefs_imported += 1;
        }
        db.set_global_kv(KV_LOCAL_PREFS, &serde_json::to_string(&merged)?)?;
    }

    res.message = format!(
        "导入完成：视频源 {}、播放记录 {}、收藏 {}、直播源 {}",
        res.sources_imported,
        res.play_records_imported,
        res.favorites_imported,
        res.iptv_sources_imported
    );
    Ok(res)
}

/// Native compatibility parser for original MoonTVPlus Web export packs:
/// Supports top-level or nested `data` / `adminConfig` / `userData` shapes:
/// `playRecords`, `favorites`, `searchHistory`, `skipConfigs`, `SourceConfig` / `api_site`, `LiveConfig`, `CustomCategories`, `SiteConfig`, `ThemeConfig`.
fn import_moontvplus_web_pack(
    db: &Database,
    root: &Value,
    strategy: &str,
) -> AppResult<MigrationImportResult> {
    let mut res = MigrationImportResult {
        detected_format: "moontvplus-web".into(),
        ..Default::default()
    };
    let now = Utc::now().timestamp();

    let scope = root.get("data").unwrap_or(root);
    let admin = root
        .get("adminConfig")
        .or_else(|| scope.get("adminConfig"))
        .or_else(|| root.get("config"))
        .unwrap_or(scope);

    let recognized = [
        "SourceConfig",
        "api_site",
        "LiveConfig",
        "SiteConfig",
        "ThemeConfig",
        "CustomCategories",
        "playRecords",
        "favorites",
        "searchHistory",
        "skipConfigs",
    ]
    .iter()
    .any(|k| root.get(*k).is_some() || scope.get(*k).is_some() || admin.get(*k).is_some());

    if !recognized {
        return Err(AppError::msg(
            "未识别的备份文件格式（既非 PrismPlay 备份，也未包含 MoonTVPlus 导出字段）",
        ));
    }

    if strategy == "overwrite" {
        db.factory_reset(true)?;
    }

    // 1. SourceConfig (array) or api_site (map)
    let existing_sources: HashSet<String> = db
        .list_video_sources()?
        .into_iter()
        .map(|s| s.key)
        .collect();
    if let Some(arr) = admin.get("SourceConfig").and_then(|v| v.as_array()) {
        for (idx, item) in arr.iter().enumerate() {
            let key = item["key"].as_str().unwrap_or("").trim();
            let api = item["api"].as_str().unwrap_or("").trim();
            if key.is_empty() || api.is_empty() {
                continue;
            }
            if strategy == "skip" && existing_sources.contains(key) {
                continue;
            }
            let cfg = VideoSourceConfig {
                key: key.to_string(),
                name: item["name"].as_str().unwrap_or(key).to_string(),
                api: api.to_string(),
                detail: item["detail"].as_str().unwrap_or("").to_string(),
                from: item["from"].as_str().unwrap_or("custom").to_string(),
                disabled: item["disabled"].as_bool().unwrap_or(false),
                proxy_mode: item["proxyMode"].as_bool().unwrap_or(false),
                weight: item["weight"].as_i64().unwrap_or(50) as i32,
                sort_order: idx as i32,
                updated_at: now,
            };
            if db.upsert_video_source(&cfg).is_ok() {
                res.sources_imported += 1;
            }
        }
    } else if let Some(map) = admin
        .get("api_site")
        .or_else(|| root.get("api_site"))
        .and_then(|v| v.as_object())
    {
        for (idx, (key, item)) in map.iter().enumerate() {
            let api = item["api"].as_str().unwrap_or("").trim();
            if api.is_empty() {
                continue;
            }
            if strategy == "skip" && existing_sources.contains(key) {
                continue;
            }
            let cfg = VideoSourceConfig {
                key: key.clone(),
                name: item["name"].as_str().unwrap_or(key).to_string(),
                api: api.to_string(),
                detail: item["detail"].as_str().unwrap_or("").to_string(),
                from: "config".into(),
                disabled: false,
                proxy_mode: false,
                weight: 50,
                sort_order: idx as i32,
                updated_at: now,
            };
            if db.upsert_video_source(&cfg).is_ok() {
                res.sources_imported += 1;
            }
        }
    }

    // 2. LiveConfig (array)
    if let Some(arr) = admin.get("LiveConfig").and_then(|v| v.as_array()) {
        for item in arr {
            let key = item["key"].as_str().unwrap_or("").trim();
            let url = item["url"].as_str().unwrap_or("").trim();
            if key.is_empty() || url.is_empty() {
                continue;
            }
            let rec = IptvSourceRecord {
                key: key.to_string(),
                name: item["name"].as_str().unwrap_or(key).to_string(),
                url: url.to_string(),
                epg_url: item["epg"].as_str().unwrap_or("").to_string(),
                ua: item["ua"].as_str().unwrap_or("").to_string(),
                proxy_mode: item["proxyMode"].as_str().unwrap_or("m3u8-only").to_string(),
                enabled: !item["disabled"].as_bool().unwrap_or(false),
                from: item["from"].as_str().unwrap_or("config").to_string(),
                updated_at: now,
                ..Default::default()
            };
            if db.upsert_iptv_source(&rec).is_ok() {
                res.iptv_sources_imported += 1;
            }
        }
    }

    // 3. SiteConfig / CustomCategories / ThemeConfig -> merge into AppSettings
    let mut settings = db.load_settings()?;
    let mut settings_dirty = false;
    if let Some(sc) = admin.get("SiteConfig").and_then(|v| v.as_object()) {
        if let Some(sn) = sc.get("SiteName").and_then(|v| v.as_str()) {
            if !sn.trim().is_empty() {
                settings.site.site_name = sn.trim().to_string();
                settings_dirty = true;
            }
        }
        if let Some(ann) = sc.get("Announcement").and_then(|v| v.as_str()) {
            if !ann.trim().is_empty() {
                settings.home.announcement_content = ann.to_string();
                settings.home.announcement_enabled = true;
                settings_dirty = true;
            }
        }
        if let Some(df) = sc.get("DisableYellowFilter").and_then(|v| v.as_bool()) {
            settings.sources.disable_yellow_filter = df;
            settings_dirty = true;
        }
    }
    if let Some(tc) = admin.get("ThemeConfig").and_then(|v| v.as_object()) {
        if let Some(bt) = tc.get("builtInTheme").and_then(|v| v.as_str()) {
            settings.appearance.built_in_theme = bt.to_string();
            settings_dirty = true;
        }
        if let Some(en) = tc.get("enableBuiltInTheme").and_then(|v| v.as_bool()) {
            settings.appearance.enable_built_in_theme = en;
            settings_dirty = true;
        }
        if let Some(css) = tc.get("customCSS").and_then(|v| v.as_str()) {
            settings.appearance.custom_css = css.to_string();
            settings_dirty = true;
        }
    }
    if let Some(cats) = admin.get("CustomCategories").and_then(|v| v.as_array()) {
        let mut out = settings.custom_categories.clone();
        for c in cats {
            let name = c["name"].as_str().unwrap_or("").trim();
            let query = c["query"].as_str().unwrap_or("").trim();
            if name.is_empty() || query.is_empty() {
                continue;
            }
            if !out.iter().any(|x| x.name == name && x.query == query) {
                out.push(CustomCategoryItem {
                    name: name.to_string(),
                    media_type: c["type"].as_str().unwrap_or("movie").to_string(),
                    query: query.to_string(),
                    from: c["from"].as_str().unwrap_or("custom").to_string(),
                });
                settings_dirty = true;
            }
        }
        settings.custom_categories = out;
    }
    if settings_dirty && strategy != "skip" {
        db.save_settings(&settings)?;
        res.settings_imported = true;
    }

    // 4. playRecords (MoonTVPlus stores as Record<string, PlayRecord> map keyed by `source+id`)
    let existing_recs: HashSet<String> = db
        .list_play_records(10_000)?
        .into_iter()
        .map(|r| r.id)
        .collect();
    if let Some(pr_val) = scope
        .get("playRecords")
        .or_else(|| root.get("playRecords"))
    {
        let entries: Vec<(String, &Value)> = if let Some(m) = pr_val.as_object() {
            m.iter().map(|(k, v)| (k.clone(), v)).collect()
        } else if let Some(a) = pr_val.as_array() {
            a.iter()
                .enumerate()
                .map(|(i, v)| {
                    (
                        v["id"]
                            .as_str()
                            .or_else(|| v["key"].as_str())
                            .map(str::to_string)
                            .unwrap_or_else(|| format!("imp_rec_{i}")),
                        v,
                    )
                })
                .collect()
        } else {
            Vec::new()
        };
        for (key, v) in entries {
            if strategy == "skip" && existing_recs.contains(&key) {
                continue;
            }
            let title = v["title"].as_str().unwrap_or("").trim();
            if title.is_empty() {
                continue;
            }
            let idx = v["index"]
                .as_u64()
                .or_else(|| v["episodeIndex"].as_u64())
                .map(|n| if v.get("index").is_some() { n.saturating_sub(1) } else { n })
                .unwrap_or(0) as usize;
            let save_ts = v["save_time"]
                .as_i64()
                .or_else(|| v["updatedAt"].as_i64())
                .map(|t| if t > 10_000_000_000 { t / 1000 } else { t })
                .unwrap_or(now);
            let rec = PlayRecord {
                id: key.clone(),
                title: title.to_string(),
                share_url: v["shareUrl"].as_str().unwrap_or("").to_string(),
                passcode: v["passcode"].as_str().unwrap_or("").to_string(),
                poster: v["cover"]
                    .as_str()
                    .or_else(|| v["poster"].as_str())
                    .unwrap_or("")
                    .to_string(),
                backdrop: String::new(),
                year: v["year"].as_str().unwrap_or("").to_string(),
                tmdb_id: v["tmdbId"].as_i64(),
                media_type: v["mediaType"].as_str().map(str::to_string),
                episode_index: idx,
                episode_name: v["episodeName"]
                    .as_str()
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("第 {} 集", idx + 1)),
                total_episodes: v["total_episodes"]
                    .as_u64()
                    .or_else(|| v["totalEpisodes"].as_u64())
                    .unwrap_or(1)
                    .max(1) as usize,
                position_sec: v["play_time"]
                    .as_f64()
                    .or_else(|| v["positionSec"].as_f64())
                    .unwrap_or(0.0),
                duration_sec: v["total_time"]
                    .as_f64()
                    .or_else(|| v["durationSec"].as_f64())
                    .unwrap_or(0.0),
                quality: v["quality"].as_str().unwrap_or("直链").to_string(),
                updated_at: save_ts,
                source: if key.contains('+') {
                    "cms".into()
                } else {
                    v["source"].as_str().unwrap_or("cms").to_string()
                },
                source_name: v["source_name"]
                    .as_str()
                    .or_else(|| v["sourceName"].as_str())
                    .unwrap_or("MoonTVPlus 导入")
                    .to_string(),
                origin: v["origin"].as_str().unwrap_or("vod").to_string(),
                search_title: v["search_title"]
                    .as_str()
                    .unwrap_or(title)
                    .to_string(),
                new_episodes: v["new_episodes"].as_u64().unwrap_or(0) as usize,
                is_anime: v["isAnime"].as_bool().unwrap_or(false),
                is_duanju: v["isDuanju"].as_bool().unwrap_or(false),
                line: v["line"].as_str().unwrap_or("").to_string(),
                episode_progress_json: "{}".into(),
            };
            if db.upsert_play_record(&rec).is_ok() {
                res.play_records_imported += 1;
            }
        }
    }

    // 5. favorites (map or array)
    let existing_favs: HashSet<String> = db.list_favorites()?.into_iter().map(|f| f.key).collect();
    if let Some(fv_val) = scope.get("favorites").or_else(|| root.get("favorites")) {
        let entries: Vec<(String, &Value)> = if let Some(m) = fv_val.as_object() {
            m.iter().map(|(k, v)| (k.clone(), v)).collect()
        } else if let Some(a) = fv_val.as_array() {
            a.iter()
                .enumerate()
                .map(|(i, v)| {
                    (
                        v["key"]
                            .as_str()
                            .map(str::to_string)
                            .unwrap_or_else(|| format!("imp_fav_{i}")),
                        v,
                    )
                })
                .collect()
        } else {
            Vec::new()
        };
        for (key, v) in entries {
            if strategy == "skip" && existing_favs.contains(&key) {
                continue;
            }
            let title = v["title"].as_str().unwrap_or("").trim();
            if title.is_empty() {
                continue;
            }
            let save_ts = v["save_time"]
                .as_i64()
                .or_else(|| v["addedAt"].as_i64())
                .map(|t| if t > 10_000_000_000 { t / 1000 } else { t })
                .unwrap_or(now);
            let fav = FavoriteItem {
                key: key.clone(),
                item_type: v["itemType"].as_str().unwrap_or("cms").to_string(),
                title: title.to_string(),
                poster: v["cover"]
                    .as_str()
                    .or_else(|| v["poster"].as_str())
                    .unwrap_or("")
                    .to_string(),
                year: v["year"].as_str().unwrap_or("").to_string(),
                vote_average: v["voteAverage"].as_f64().unwrap_or(0.0),
                media_type: v["mediaType"].as_str().map(str::to_string),
                tmdb_id: v["tmdbId"].as_i64(),
                share_url: v["shareUrl"].as_str().map(str::to_string),
                passcode: v["passcode"].as_str().map(str::to_string),
                total_episodes: v["total_episodes"]
                    .as_u64()
                    .or_else(|| v["totalEpisodes"].as_u64())
                    .map(|n| n as usize),
                added_at: save_ts,
                source: v["source"].as_str().unwrap_or("cms").to_string(),
                source_name: v["source_name"]
                    .as_str()
                    .or_else(|| v["sourceName"].as_str())
                    .unwrap_or("MoonTVPlus 导入")
                    .to_string(),
                origin: v["origin"].as_str().unwrap_or("vod").to_string(),
                search_title: v["search_title"].as_str().unwrap_or(title).to_string(),
                is_completed: v["isCompleted"].as_bool().unwrap_or(false),
                is_invalid: v["isInvalid"].as_bool().unwrap_or(false),
                vod_remarks: v["remarks"]
                    .as_str()
                    .or_else(|| v["vodRemarks"].as_str())
                    .unwrap_or("")
                    .to_string(),
            };
            if db.upsert_favorite(&fav).is_ok() {
                res.favorites_imported += 1;
            }
        }
    }

    // 6. searchHistory
    if let Some(arr) = scope
        .get("searchHistory")
        .or_else(|| root.get("searchHistory"))
        .and_then(|v| v.as_array())
    {
        for item in arr.iter().rev() {
            if let Some(kw) = item.as_str() {
                if !kw.trim().is_empty() && db.add_search_history(kw).is_ok() {
                    res.search_history_imported += 1;
                }
            }
        }
    }

    // 7. skipConfigs (map)
    if let Some(sc_map) = scope
        .get("skipConfigs")
        .or_else(|| root.get("skipConfigs"))
        .and_then(|v| v.as_object())
    {
        for (key, v) in sc_map {
            let cfg = SkipConfig {
                key: key.clone(),
                source: v["source"].as_str().unwrap_or("").to_string(),
                item_id: v["id"].as_str().unwrap_or(key).to_string(),
                enable: v["enable"].as_bool().unwrap_or(true),
                intro_time: v["intro_time"]
                    .as_i64()
                    .or_else(|| v["introTime"].as_i64())
                    .or_else(|| v["intro_time"].as_f64().map(|n| n as i64))
                    .unwrap_or(0),
                outro_time: v["outro_time"]
                    .as_i64()
                    .or_else(|| v["outroTime"].as_i64())
                    .or_else(|| v["outro_time"].as_f64().map(|n| n as i64))
                    .unwrap_or(0),
                updated_at: now,
            };
            if db.save_skip_config(&cfg).is_ok() {
                res.skip_configs_imported += 1;
            }
        }
    }

    res.message = format!(
        "兼容导入完成（MoonTVPlus Web 导出包 / {strategy}）：视频源 {}、播放记录 {}、收藏 {}、跳过配置 {}、直播源 {}",
        res.sources_imported,
        res.play_records_imported,
        res.favorites_imported,
        res.skip_configs_imported,
        res.iptv_sources_imported
    );
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_desktop_backup_export_import() {
        let db1 = Database::open_in_memory().unwrap();
        let mut s = db1.load_settings().unwrap();
        s.site.site_name = "MyCinema".into();
        s.appearance.built_in_theme = "purple_dream".into();
        db1.save_settings(&s).unwrap();
        db1.add_search_history("芙莉莲").unwrap();
        db1.upsert_video_source(&VideoSourceConfig {
            key: "demo".into(),
            name: "演示源".into(),
            api: "https://cms.test/api.php/provide/vod".into(),
            from: "custom".into(),
            weight: 80,
            ..Default::default()
        })
        .unwrap();

        let json = export_full_backup(&db1, None).unwrap();

        let db2 = Database::open_in_memory().unwrap();
        let sum = import_backup(&db2, &json, "merge").unwrap();
        assert_eq!(sum.detected_format, "prismplay-desktop");
        assert!(sum.settings_imported);
        assert_eq!(sum.sources_imported, 1);
        assert_eq!(sum.search_history_imported, 1);
        let loaded = db2.load_settings().unwrap();
        assert_eq!(loaded.site.site_name, "MyCinema");
        assert_eq!(loaded.appearance.built_in_theme, "purple_dream");
    }

    #[test]
    fn imports_original_moontvplus_web_export_pack() {
        let web_json = r#"{
          "SiteConfig": { "SiteName": "PlusWeb", "DisableYellowFilter": true },
          "ThemeConfig": { "builtInTheme": "cyan_ocean", "enableBuiltInTheme": true },
          "SourceConfig": [
            { "key": "heimuer", "name": "黑木耳", "api": "https://hm.test/vod", "from": "config" }
          ],
          "LiveConfig": [
            { "key": "cn_tv", "name": "央卫", "url": "https://tv.test/cn.m3u", "epg": "https://tv.test/e.xml.gz" }
          ],
          "playRecords": {
            "heimuer+999": { "title": "三体", "source_name": "黑木耳", "index": 3, "total_episodes": 30, "play_time": 120, "total_time": 2700, "save_time": 1730000000000 }
          },
          "favorites": {
            "heimuer+999": { "title": "三体", "source_name": "黑木耳", "total_episodes": 30, "save_time": 1730000000000 }
          },
          "skipConfigs": {
            "heimuer+999": { "enable": true, "intro_time": 90, "outro_time": 120 }
          },
          "searchHistory": ["沙丘", "三体"]
        }"#;
        let db = Database::open_in_memory().unwrap();
        let sum = import_backup(&db, web_json, "merge").unwrap();
        assert_eq!(sum.detected_format, "moontvplus-web");
        assert_eq!(sum.sources_imported, 1);
        assert_eq!(sum.iptv_sources_imported, 1);
        assert_eq!(sum.play_records_imported, 1);
        assert_eq!(sum.favorites_imported, 1);
        assert_eq!(sum.skip_configs_imported, 1);
        assert_eq!(sum.search_history_imported, 2);
        let recs = db.list_play_records(10).unwrap();
        assert_eq!(recs[0].episode_index, 2); // 1-based web index 3 -> 0-based desktop index 2
        let s = db.load_settings().unwrap();
        assert_eq!(s.site.site_name, "PlusWeb");
        assert_eq!(s.appearance.built_in_theme, "cyan_ocean");
    }

    #[test]
    fn rolls_back_overwrite_factory_reset_when_backup_payload_is_corrupted() {
        let db = Database::open_in_memory().unwrap();
        let mut s = db.load_settings().unwrap();
        s.site.site_name = "PreExistingVault".into();
        db.save_settings(&s).unwrap();
        db.add_search_history("庆余年").unwrap();

        // Malformed desktop backup (`videoSources` is a string instead of an array) under `overwrite`
        let corrupted = r#"{
          "format": "prismplay-desktop-backup",
          "videoSources": "corrupted_not_an_array"
        }"#;
        let err = import_backup(&db, corrupted, "overwrite");
        assert!(err.is_err());

        // Savepoint rollback must preserve 100% of pre-existing user data despite `factory_reset(true)` running first!
        let after = db.load_settings().unwrap();
        assert_eq!(after.site.site_name, "PreExistingVault");
        assert_eq!(db.list_search_history().unwrap(), vec!["庆余年".to_string()]);
    }

    #[test]
    fn rejects_unrecognized_json_without_mutating_database() {
        let db = Database::open_in_memory().unwrap();
        db.add_search_history("三体").unwrap();

        let unrelated = r#"{ "name": "package.json", "version": "1.0.0" }"#;
        assert!(import_backup(&db, unrelated, "overwrite").is_err());
        assert_eq!(db.list_search_history().unwrap(), vec!["三体".to_string()]);
    }
}
