use crate::cms::CmsService;
use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::{CmsCategoryNode, CmsPagedResult, CmsVideoItem, DuanjuSourceInfo};
use futures_util::stream::{self, StreamExt};

const KV_DUANJU_SOURCES: &str = "duanju:detected_sources_v1";

pub fn is_duanju_type_name(type_name: &str) -> bool {
    let lower = type_name.trim().to_ascii_lowercase();
    lower.contains("短剧")
        || lower.contains("短视频")
        || lower.contains("微短剧")
        || lower.contains("爽剧")
        || lower.contains("微剧")
}

/// Auto-detect enabled normal CMS sources that expose a short drama category (cached in SQLite `global_kv`).
pub async fn detect_duanju_sources(
    db: &Database,
    cms: &CmsService,
    force_refresh: bool,
) -> AppResult<Vec<DuanjuSourceInfo>> {
    let settings = db.load_settings()?;
    if !force_refresh {
        if let Some(raw) = db.get_global_kv(KV_DUANJU_SOURCES)? {
            if let Ok(cached) = serde_json::from_str::<Vec<DuanjuSourceInfo>>(&raw) {
                if !cached.is_empty() {
                    // Filter out any source that was later disabled
                    let enabled_keys: std::collections::HashSet<String> = db
                        .list_video_sources()?
                        .into_iter()
                        .filter(|s| !s.disabled)
                        .map(|s| s.key)
                        .collect();
                    let valid: Vec<_> = cached
                        .into_iter()
                        .filter(|d| enabled_keys.contains(&d.key) && !d.type_id.is_empty())
                        .collect();
                    if !valid.is_empty() {
                        return Ok(valid);
                    }
                }
            }
        }
    }

    let disable_yellow = settings.sources.disable_yellow_filter;
    let all_sources: Vec<_> = db
        .list_video_sources()?
        .into_iter()
        .filter(|s| !s.disabled)
        .collect();

    let detected: Vec<DuanjuSourceInfo> = stream::iter(all_sources)
        .map(|site| async move {
            let cats = tokio::time::timeout(
                std::time::Duration::from_secs(6),
                cms.get_categories(&site, disable_yellow),
            )
            .await
            .ok()?
            .ok()?;

            let primary = cats
                .iter()
                .find(|c| is_duanju_type_name(&c.name) && (c.pid.is_empty() || c.pid == "0"))
                .or_else(|| cats.iter().find(|c| is_duanju_type_name(&c.name)))?;

            let sub_categories: Vec<CmsCategoryNode> = cats
                .iter()
                .filter(|c| {
                    c.id != primary.id
                        && (c.pid == primary.id || is_duanju_type_name(&c.name))
                })
                .cloned()
                .collect();

            Some(DuanjuSourceInfo {
                key: site.key,
                name: site.name,
                api: site.api,
                type_id: primary.id.clone(),
                type_name: primary.name.clone(),
                sub_categories,
            })
        })
        .buffer_unordered(6)
        .filter_map(|x| async move { x })
        .collect()
        .await;

    let _ = db.set_global_kv(KV_DUANJU_SOURCES, &serde_json::to_string(&detected)?);
    Ok(detected)
}

pub async fn list_duanju_videos(
    db: &Database,
    cms: &CmsService,
    source_key: &str,
    type_id: Option<&str>,
    page: usize,
) -> AppResult<CmsPagedResult> {
    let settings = db.load_settings()?;
    let site = db
        .list_video_sources()?
        .into_iter()
        .find(|s| s.key == source_key && !s.disabled)
        .ok_or_else(|| AppError::msg(format!("未找到或已禁用视频源: {source_key}")))?;

    let effective_tid = if let Some(tid) = type_id.filter(|s| !s.trim().is_empty()) {
        tid.trim().to_string()
    } else {
        let detected = detect_duanju_sources(db, cms, false).await?;
        detected
            .into_iter()
            .find(|d| d.key == source_key)
            .map(|d| d.type_id)
            .ok_or_else(|| AppError::msg("该视频源未找到短剧分类 ID"))?
    };

    cms.get_videos(
        &site,
        &effective_tid,
        page.max(1),
        settings.sources.disable_yellow_filter,
    )
    .await
}

pub async fn get_duanju_recommends(
    db: &Database,
    cms: &CmsService,
    limit: usize,
) -> AppResult<Vec<CmsVideoItem>> {
    let sources = detect_duanju_sources(db, cms, false).await?;
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let top_sources: Vec<DuanjuSourceInfo> = sources.into_iter().take(3).collect();
    let pages: Vec<AppResult<CmsPagedResult>> = stream::iter(top_sources)
        .map(|src| async move {
            list_duanju_videos(db, cms, &src.key, Some(&src.type_id), 1).await
        })
        .buffered(3)
        .collect()
        .await;
    for res in pages {
        if let Ok(page) = res {
            for item in page.results {
                let norm = item.title.trim().to_ascii_lowercase();
                if seen.insert(norm) {
                    out.push(item);
                    if out.len() >= limit {
                        return Ok(out);
                    }
                }
            }
        }
    }
    Ok(out)
}
