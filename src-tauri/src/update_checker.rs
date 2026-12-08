use crate::cms::CmsService;
use crate::db::Database;
use crate::error::AppResult;
use crate::models::{FavoriteUpdateCheckSummary, FavoriteUpdateItem, VideoSourceConfig};
use crate::script_engine::{parse_script_source_value, ScriptEngineService};
use crate::tvbox::{parse_tvbox_source_value, resolve_endpoint, TvBoxService};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tracing::debug;

/// Normalize media titles before checking whether a remote source replaced an entry's ID.
pub fn normalize_title_for_compare(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_alphanumeric() || ('\u{4E00}'..='\u{9FFF}').contains(c))
        .flat_map(|c| c.to_lowercase())
        .collect()
}

/// Returns `true` when the remote title looks completely unrelated to the saved title,
/// matching MoonTVPlus `favorite-title.ts` invalidation semantics.
pub fn is_title_completely_changed(saved: &str, remote: &str) -> bool {
    let a = normalize_title_for_compare(saved);
    let b = normalize_title_for_compare(remote);
    if a.is_empty() || b.is_empty() {
        return false;
    }
    if a == b || a.contains(&b) || b.contains(&a) {
        return false;
    }
    let set_a: HashSet<char> = a.chars().collect();
    let set_b: HashSet<char> = b.chars().collect();
    let inter = set_a.intersection(&set_b).count();
    let union = set_a.union(&set_b).count().max(1);
    let jaccard = inter as f64 / union as f64;
    let min_len = set_a.len().min(set_b.len()).max(1);
    let overlap = inter as f64 / min_len as f64;
    jaccard < 0.25 && overlap < 0.4
}

fn parse_composite_key(key: &str) -> Option<(String, String)> {
    let idx = key.find('+')?;
    if idx == 0 || idx + 1 >= key.len() {
        return None;
    }
    Some((key[..idx].to_string(), key[idx + 1..].to_string()))
}

struct FetchedMeta {
    title: String,
    episode_count: usize,
    remarks: String,
}

async fn fetch_remote_item_meta(
    source_key: &str,
    item_id: &str,
    source_map: &HashMap<String, VideoSourceConfig>,
    cms: &CmsService,
    scripts: Option<&ScriptEngineService>,
    tvbox: Option<&TvBoxService>,
    db: &Database,
) -> Option<FetchedMeta> {
    if let Some((script_key, sub_id)) = parse_script_source_value(source_key) {
        if let Some(eng) = scripts {
            if let Ok(Some(sc)) = db.get_source_script_by_key(&script_key) {
                if sc.enabled {
                    if let Ok(session) = eng.get_detail_session(&sc, item_id, Some(&sub_id)).await {
                        let ep_count = session
                            .lines
                            .iter()
                            .map(|l| l.episodes.len())
                            .max()
                            .unwrap_or(0);
                        return Some(FetchedMeta {
                            title: session.title,
                            episode_count: ep_count,
                            remarks: session.vod_remarks,
                        });
                    }
                }
            }
        }
        return None;
    }

    if let Some(site_key) = parse_tvbox_source_value(source_key) {
        if let Some(tvb) = tvbox {
            if let Ok(settings) = db.load_settings() {
                if let Some(ep) = resolve_endpoint(&settings.sources.tvbox_bridge, true) {
                    if let Some(site) = settings
                        .sources
                        .tvbox_bridge
                        .sites
                        .iter()
                        .find(|s| s.key == site_key && s.enabled)
                    {
                        if let Ok(session) = tvb.get_detail_session(&ep, site, item_id, 0).await {
                            let ep_count = session
                                .lines
                                .iter()
                                .map(|l| l.episodes.len())
                                .max()
                                .unwrap_or(0);
                            return Some(FetchedMeta {
                                title: session.title,
                                episode_count: ep_count,
                                remarks: session.vod_remarks,
                            });
                        }
                    }
                }
            }
        }
        return None;
    }

    if let Some(src) = source_map.get(source_key) {
        if src.disabled {
            return None;
        }
        if let Ok(detail) = cms.get_detail(src, item_id).await {
            return Some(FetchedMeta {
                title: detail.title,
                episode_count: detail.episode_count.max(detail.episodes.len()),
                remarks: detail.vod_remarks,
            });
        }
    }

    None
}

/// Check non-completed favorites and recent play records for new episodes or source invalidation.
pub async fn run_favorite_update_check(
    db: &Arc<Database>,
    cms: &Arc<CmsService>,
    scripts: Option<&Arc<ScriptEngineService>>,
    tvbox: Option<&Arc<TvBoxService>>,
    max_items: usize,
) -> AppResult<FavoriteUpdateCheckSummary> {
    let favorites = db.list_favorites()?;
    let play_records = db.list_play_records(200)?;
    let sources = db.list_video_sources()?;
    let source_map: HashMap<String, VideoSourceConfig> =
        sources.into_iter().map(|s| (s.key.clone(), s)).collect();

    let cap = max_items.clamp(1, 120);
    let mut checked = 0usize;
    let mut updated_items: Vec<FavoriteUpdateItem> = Vec::new();
    let mut invalid_items: Vec<FavoriteUpdateItem> = Vec::new();
    let mut seen_keys: HashSet<String> = HashSet::new();

    // 1. Check active favorites
    for mut fav in favorites {
        if checked >= cap {
            break;
        }
        if fav.is_completed || fav.origin == "live" {
            continue;
        }
        let Some((src_key, item_id)) = parse_composite_key(&fav.key) else {
            continue;
        };
        if !matches!(fav.source.as_str(), "cms" | "script" | "tvbox" | "")
            && !matches!(fav.item_type.as_str(), "cms" | "script" | "tvbox")
        {
            continue;
        }
        seen_keys.insert(fav.key.clone());
        checked += 1;

        let Some(remote) = fetch_remote_item_meta(
            &src_key,
            &item_id,
            &source_map,
            cms,
            scripts.map(Arc::as_ref),
            tvbox.map(Arc::as_ref),
            db,
        )
        .await
        else {
            debug!("[update_checker] skipped unreachable favorite {}", fav.key);
            continue;
        };

        if is_title_completely_changed(&fav.title, &remote.title) {
            if !fav.is_invalid {
                fav.is_invalid = true;
                fav.vod_remarks = format!("源站已变更为: {}", remote.title);
                let _ = db.upsert_favorite(&fav);
            }
            invalid_items.push(FavoriteUpdateItem {
                key: fav.key.clone(),
                title: fav.title.clone(),
                source_name: fav.source_name.clone(),
                old_episodes: fav.total_episodes.unwrap_or(0),
                new_episodes: remote.episode_count,
                added_count: 0,
                is_invalid: true,
                remote_title: Some(remote.title),
                vod_remarks: fav.vod_remarks.clone(),
            });
            continue;
        }

        let old_count = fav.total_episodes.unwrap_or(0);
        let added = remote.episode_count.saturating_sub(old_count);
        let remarks_changed = !remote.remarks.is_empty() && remote.remarks != fav.vod_remarks;
        if added > 0 || remarks_changed || fav.is_invalid {
            fav.is_invalid = false;
            if remote.episode_count > 0 {
                fav.total_episodes = Some(remote.episode_count);
            }
            if !remote.remarks.is_empty() {
                fav.vod_remarks = remote.remarks.clone();
            }
            let _ = db.upsert_favorite(&fav);
        }

        if added > 0 {
            if let Ok(Some(mut rec)) = db.get_play_record(&fav.key) {
                rec.total_episodes = remote.episode_count;
                rec.new_episodes = rec.new_episodes.saturating_add(added);
                let _ = db.upsert_play_record(&rec);
            }
            updated_items.push(FavoriteUpdateItem {
                key: fav.key.clone(),
                title: fav.title.clone(),
                source_name: fav.source_name.clone(),
                old_episodes: old_count,
                new_episodes: remote.episode_count,
                added_count: added,
                is_invalid: false,
                remote_title: Some(remote.title),
                vod_remarks: remote.remarks,
            });
        }
    }

    // 2. Check recent multi-source play records not already checked via favorites
    for mut rec in play_records {
        if checked >= cap {
            break;
        }
        if rec.origin == "live" || seen_keys.contains(&rec.id) {
            continue;
        }
        let Some((src_key, item_id)) = parse_composite_key(&rec.id) else {
            continue;
        };
        if !matches!(rec.source.as_str(), "cms" | "script" | "tvbox") {
            continue;
        }
        checked += 1;

        let Some(remote) = fetch_remote_item_meta(
            &src_key,
            &item_id,
            &source_map,
            cms,
            scripts.map(Arc::as_ref),
            tvbox.map(Arc::as_ref),
            db,
        )
        .await
        else {
            continue;
        };
        if is_title_completely_changed(&rec.title, &remote.title) {
            continue;
        }
        if remote.episode_count > rec.total_episodes {
            let old_count = rec.total_episodes;
            let added = remote.episode_count - old_count;
            rec.total_episodes = remote.episode_count;
            rec.new_episodes = rec.new_episodes.saturating_add(added);
            let _ = db.upsert_play_record(&rec);
            updated_items.push(FavoriteUpdateItem {
                key: rec.id.clone(),
                title: rec.title.clone(),
                source_name: rec.source_name.clone(),
                old_episodes: old_count,
                new_episodes: remote.episode_count,
                added_count: added,
                is_invalid: false,
                remote_title: Some(remote.title),
                vod_remarks: remote.remarks,
            });
        }
    }

    let message = format!(
        "共检测 {} 项：{} 项有新剧集，{} 项已失效",
        checked,
        updated_items.len(),
        invalid_items.len()
    );

    Ok(FavoriteUpdateCheckSummary {
        checked_count: checked,
        updated_count: updated_items.len(),
        invalid_count: invalid_items.len(),
        updated_items,
        invalid_items,
        message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_unrelated_titles_without_false_positives() {
        assert!(!is_title_completely_changed("三体", "三体 (2023)"));
        assert!(!is_title_completely_changed("葬送的芙莉莲", "葬送的芙莉莲 第一季"));
        assert!(!is_title_completely_changed("进击的巨人 最终季", "进击的巨人 最终季 完结篇"));
        assert!(is_title_completely_changed("三体", "海贼王剧场版红发歌姬"));
        assert!(is_title_completely_changed("庆余年第二季", "流浪地球2"));
    }
}
