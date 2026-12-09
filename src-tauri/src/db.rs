use crate::error::{AppError, AppResult};
use crate::models::{
    AppSettings, DanmakuCacheStats, DanmakuComment, DanmakuFilterRule, DanmakuMemoryRecord,
    DatabaseInfo, DownloadTaskRecord, EpisodeFilterConfig, EpisodeFilterRule,
    EpisodeTitleCorrection, FavoriteItem, GlobalKvEntry, IptvSourceRecord, LiveSourceStub,
    MetadataCorrection, NetdiskSavedFileRecord, NotificationRecord, OfflineEpisodeEntry, PlayRecord,
    SkipConfig, SourceScriptRecord, VideoSourceConfig, WebLiveSourceRecord,
};
use chrono::Utc;
use parking_lot::{ReentrantMutex, RwLock};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tracing::{info, warn};

/// Latest SQLite `PRAGMA user_version` understood by this binary.
pub const CURRENT_SCHEMA_VERSION: i32 = 9;

pub const KV_CONFIG_FILE: &str = "sources:config_file";
pub const KV_LIVE_CONFIG: &str = "sources:live_config";
pub const KV_CUSTOM_CATEGORIES: &str = "sources:custom_categories";

type MigrationFn = fn(&Connection) -> AppResult<()>;

struct Migration {
    version: i32,
    name: &'static str,
    apply: MigrationFn,
}

const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "initial_8_tables",
        apply: migrate_v1_initial_schema,
    },
    Migration {
        version: 2,
        name: "extend_records_favorites_and_phase0_tables",
        apply: migrate_v2_phase0_generalization,
    },
    Migration {
        version: 3,
        name: "phase1_video_sources_and_scripts",
        apply: migrate_v3_phase1_sources,
    },
    Migration {
        version: 4,
        name: "phase2_metadata_corrections",
        apply: migrate_v4_phase2_metadata_corrections,
    },
    Migration {
        version: 5,
        name: "phase4_netdisk_ledger_and_anime_subscriptions",
        apply: migrate_v5_phase4_netdisk_and_subs,
    },
    Migration {
        version: 6,
        name: "phase5_iptv_epg_and_web_live",
        apply: migrate_v6_phase5_live,
    },
    Migration {
        version: 7,
        name: "phase6_offline_download_tasks",
        apply: migrate_v7_phase6_downloads,
    },
    Migration {
        version: 8,
        name: "phase7_notifications_center",
        apply: migrate_v8_phase7_notifications,
    },
    Migration {
        version: 9,
        name: "consolidate_netdisk_ledger_and_drop_unused_tables",
        apply: migrate_v9_consolidate_netdisk_ledger,
    },
];

pub struct Database {
    conn: ReentrantMutex<Connection>,
    path: Option<PathBuf>,
    settings_cache: RwLock<Option<Arc<AppSettings>>>,
    savepoint_depth: AtomicUsize,
}

impl Database {
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "busy_timeout", 5000)?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "cache_size", -2000)?; // Cap SQLite page cache at ~2 MiB
        conn.pragma_update(None, "journal_size_limit", 8 * 1024 * 1024)?; // Cap WAL file growth at 8 MiB
        let db = Self {
            conn: ReentrantMutex::new(conn),
            path: Some(path.to_path_buf()),
            settings_cache: RwLock::new(None),
            savepoint_depth: AtomicUsize::new(0),
        };
        db.run_migrations()?;
        Ok(db)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> AppResult<Self> {
        let conn = Connection::open_in_memory()?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let db = Self {
            conn: ReentrantMutex::new(conn),
            path: None,
            settings_cache: RwLock::new(None),
            savepoint_depth: AtomicUsize::new(0),
        };
        db.run_migrations()?;
        Ok(db)
    }

    #[cfg(test)]
    pub fn from_connection_for_test(conn: Connection) -> AppResult<Self> {
        let db = Self {
            conn: ReentrantMutex::new(conn),
            path: None,
            settings_cache: RwLock::new(None),
            savepoint_depth: AtomicUsize::new(0),
        };
        db.run_migrations()?;
        Ok(db)
    }

    /// Execute a closure atomically inside a nestable SQLite `SAVEPOINT`.
    /// Because `self.conn` is a `ReentrantMutex`, `f` may freely invoke other `Database` methods
    /// on the same thread without deadlocking, and any `Err` rolls back all nested mutations.
    pub fn in_savepoint<T>(&self, name: &str, f: impl FnOnce() -> AppResult<T>) -> AppResult<T> {
        debug_assert!(
            !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'),
            "savepoint name must be ASCII alphanumeric/underscore"
        );
        struct SavepointGuard<'a>(&'a Database);
        impl Drop for SavepointGuard<'_> {
            fn drop(&mut self) {
                self.0.savepoint_depth.fetch_sub(1, Ordering::AcqRel);
                *self.0.settings_cache.write() = None;
            }
        }

        let sp = format!("sp_{name}");
        let conn = self.conn.lock();
        self.savepoint_depth.fetch_add(1, Ordering::AcqRel);
        let _guard = SavepointGuard(self);
        conn.execute_batch(&format!("SAVEPOINT {sp};"))?;
        match f() {
            Ok(val) => {
                conn.execute_batch(&format!("RELEASE SAVEPOINT {sp};"))?;
                Ok(val)
            }
            Err(err) => {
                let _ = conn.execute_batch(&format!(
                    "ROLLBACK TO SAVEPOINT {sp}; RELEASE SAVEPOINT {sp};"
                ));
                Err(err)
            }
        }
    }

    /// Execute sequential transactional migrations using SQLite `PRAGMA user_version`.
    fn run_migrations(&self) -> AppResult<()> {
        let conn = self.conn.lock();
        let current = read_user_version(&conn)?;
        if current > CURRENT_SCHEMA_VERSION {
            return Err(AppError::msg(format!(
                "数据库架构版本 (v{current}) 高于当前客户端支持版本 (v{CURRENT_SCHEMA_VERSION})，请升级客户端"
            )));
        }
        if current == CURRENT_SCHEMA_VERSION {
            return Ok(());
        }

        for migration in MIGRATIONS {
            if migration.version <= current {
                continue;
            }
            info!(
                "[db] applying migration v{}: {}",
                migration.version, migration.name
            );
            conn.execute_batch("BEGIN IMMEDIATE TRANSACTION;")?;
            let result = (|| -> AppResult<()> {
                (migration.apply)(&conn)?;
                conn.pragma_update(None, "user_version", migration.version)?;
                Ok(())
            })();
            match result {
                Ok(()) => {
                    conn.execute_batch("COMMIT;")?;
                }
                Err(err) => {
                    let _ = conn.execute_batch("ROLLBACK;");
                    return Err(AppError::msg(format!(
                        "数据库迁移 v{} ({}) 失败: {}",
                        migration.version, migration.name, err
                    )));
                }
            }
        }
        info!("[db] schema ready at v{CURRENT_SCHEMA_VERSION}");
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn schema_version(&self) -> AppResult<i32> {
        let conn = self.conn.lock();
        read_user_version(&conn)
    }

    /// Checkpoint WAL safely (waiting up to 2s for active queries) and release unused SQLite heap buffers.
    pub fn checkpoint_and_shrink(&self) {
        if let Some(conn) = self.conn.try_lock_for(Duration::from_secs(2)) {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA shrink_memory;");
        } else {
            warn!("[db] skipped shutdown WAL checkpoint because DB lock was held > 2s");
        }
    }

    pub fn info(&self) -> AppResult<DatabaseInfo> {
        let conn = self.conn.lock();
        let schema_version = read_user_version(&conn)?;
        let count = |table: &str| -> AppResult<usize> {
            let sql = format!("SELECT COUNT(*) FROM {table}");
            let n: i64 = conn.query_row(&sql, [], |r| r.get(0))?;
            Ok(n.max(0) as usize)
        };
        let size_bytes = self
            .path
            .as_ref()
            .and_then(|p| std::fs::metadata(p).ok())
            .map(|m| m.len())
            .unwrap_or(0);
        Ok(DatabaseInfo {
            schema_version,
            latest_schema_version: CURRENT_SCHEMA_VERSION,
            path: self
                .path
                .as_ref()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|| ":memory:".to_string()),
            size_bytes,
            play_records_count: count("play_records")?,
            favorites_count: count("favorites")?,
            skip_configs_count: count("skip_configs")?,
            global_kv_count: count("global_kv")?,
        })
    }

    // ─── Settings ────────────────────────────────────────────────────────────

    // ─── Unified Multi-Netdisk Temp Transfer Ledger ──────────────────────────

    pub fn upsert_netdisk_saved_file(&self, rec: &NetdiskSavedFileRecord) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute(
            r#"
            INSERT INTO netdisk_saved_files (
                provider, saved_fid, share_id, orig_fid, file_name, size, folder_fid, folder_path, last_accessed_at, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            ON CONFLICT(provider, saved_fid) DO UPDATE SET
                file_name = CASE WHEN excluded.file_name != '' THEN excluded.file_name ELSE netdisk_saved_files.file_name END,
                size = CASE WHEN excluded.size > 0 THEN excluded.size ELSE netdisk_saved_files.size END,
                folder_fid = CASE WHEN excluded.folder_fid != '' THEN excluded.folder_fid ELSE netdisk_saved_files.folder_fid END,
                folder_path = CASE WHEN excluded.folder_path != '' THEN excluded.folder_path ELSE netdisk_saved_files.folder_path END,
                last_accessed_at = excluded.last_accessed_at
            "#,
            params![
                rec.provider,
                rec.saved_fid,
                rec.share_id,
                rec.orig_fid,
                rec.file_name,
                rec.size as i64,
                rec.folder_fid,
                rec.folder_path,
                rec.last_accessed_at,
                rec.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn find_netdisk_saved_file(
        &self,
        provider: &str,
        share_id: &str,
        orig_fid: &str,
    ) -> AppResult<Option<NetdiskSavedFileRecord>> {
        let conn = self.conn.lock();
        let row = conn
            .query_row(
                "SELECT provider, saved_fid, share_id, orig_fid, file_name, size, folder_fid, folder_path, last_accessed_at, created_at
                 FROM netdisk_saved_files WHERE provider = ?1 AND share_id = ?2 AND orig_fid = ?3 LIMIT 1",
                params![provider, share_id, orig_fid],
                map_netdisk_saved_file_row,
            )
            .optional()?;
        Ok(row)
    }

    pub fn touch_netdisk_saved_file(&self, provider: &str, saved_fid: &str) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute(
            "UPDATE netdisk_saved_files SET last_accessed_at = ?1 WHERE provider = ?2 AND saved_fid = ?3",
            params![Utc::now().timestamp(), provider, saved_fid],
        )?;
        Ok(())
    }

    pub fn list_netdisk_saved_files(
        &self,
        provider: Option<&str>,
    ) -> AppResult<Vec<NetdiskSavedFileRecord>> {
        let conn = self.conn.lock();
        let mut out = Vec::new();
        if let Some(p) = provider {
            let mut stmt = conn.prepare(
                "SELECT provider, saved_fid, share_id, orig_fid, file_name, size, folder_fid, folder_path, last_accessed_at, created_at
                 FROM netdisk_saved_files WHERE provider = ?1 ORDER BY last_accessed_at ASC",
            )?;
            let rows = stmt.query_map(params![p], map_netdisk_saved_file_row)?;
            for r in rows {
                out.push(r?);
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT provider, saved_fid, share_id, orig_fid, file_name, size, folder_fid, folder_path, last_accessed_at, created_at
                 FROM netdisk_saved_files ORDER BY last_accessed_at ASC",
            )?;
            let rows = stmt.query_map([], map_netdisk_saved_file_row)?;
            for r in rows {
                out.push(r?);
            }
        }
        Ok(out)
    }

    pub fn delete_netdisk_saved_file(&self, provider: &str, saved_fid: &str) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute(
            "DELETE FROM netdisk_saved_files WHERE provider = ?1 AND saved_fid = ?2",
            params![provider, saved_fid],
        )?;
        Ok(())
    }

    pub fn delete_netdisk_saved_files(&self, provider: &str, fids: &[String]) -> AppResult<()> {
        self.in_savepoint("delete_netdisk_saved_files", || {
            let conn = self.conn.lock();
            let mut stmt = conn.prepare(
                "DELETE FROM netdisk_saved_files WHERE provider = ?1 AND saved_fid = ?2",
            )?;
            for fid in fids {
                stmt.execute(params![provider, fid])?;
            }
            Ok(())
        })
    }

    // ─── Phase 5: IPTV Sources, Channels Cache, EPG Cache & Web Live ────────

    pub fn list_iptv_sources(&self) -> AppResult<Vec<IptvSourceRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT key, name, url, epg_url, ua, proxy_mode, allow_http, cf_enhance, enabled,
                    origin_from, channel_count, tvbox_channels_json, last_refresh_at, last_error, updated_at
             FROM iptv_sources ORDER BY updated_at DESC, name ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(IptvSourceRecord {
                key: r.get(0)?,
                name: r.get(1)?,
                url: r.get(2)?,
                epg_url: r.get(3)?,
                ua: r.get(4)?,
                proxy_mode: r.get(5)?,
                allow_http: r.get::<_, i64>(6)? != 0,
                cf_enhance: r.get::<_, i64>(7)? != 0,
                enabled: r.get::<_, i64>(8)? != 0,
                from: r.get(9)?,
                channel_count: r.get::<_, i64>(10)?.max(0) as usize,
                tvbox_channels_json: r.get(11)?,
                last_refresh_at: r.get(12)?,
                last_error: r.get(13)?,
                updated_at: r.get(14)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn get_iptv_source(&self, key: &str) -> AppResult<Option<IptvSourceRecord>> {
        let conn = self.conn.lock();
        let row = conn
            .query_row(
                "SELECT key, name, url, epg_url, ua, proxy_mode, allow_http, cf_enhance, enabled,
                        origin_from, channel_count, tvbox_channels_json, last_refresh_at, last_error, updated_at
                 FROM iptv_sources WHERE key = ?1 LIMIT 1",
                params![key],
                |r| {
                    Ok(IptvSourceRecord {
                        key: r.get(0)?,
                        name: r.get(1)?,
                        url: r.get(2)?,
                        epg_url: r.get(3)?,
                        ua: r.get(4)?,
                        proxy_mode: r.get(5)?,
                        allow_http: r.get::<_, i64>(6)? != 0,
                        cf_enhance: r.get::<_, i64>(7)? != 0,
                        enabled: r.get::<_, i64>(8)? != 0,
                        from: r.get(9)?,
                        channel_count: r.get::<_, i64>(10)?.max(0) as usize,
                        tvbox_channels_json: r.get(11)?,
                        last_refresh_at: r.get(12)?,
                        last_error: r.get(13)?,
                        updated_at: r.get(14)?,
                    })
                },
            )
            .optional()?;
        Ok(row)
    }

    pub fn upsert_iptv_source(&self, s: &IptvSourceRecord) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute(
            r#"
            INSERT INTO iptv_sources (
                key, name, url, epg_url, ua, proxy_mode, allow_http, cf_enhance, enabled,
                origin_from, channel_count, tvbox_channels_json, last_refresh_at, last_error, updated_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)
            ON CONFLICT(key) DO UPDATE SET
                name = excluded.name,
                url = excluded.url,
                epg_url = excluded.epg_url,
                ua = excluded.ua,
                proxy_mode = excluded.proxy_mode,
                allow_http = excluded.allow_http,
                cf_enhance = excluded.cf_enhance,
                enabled = excluded.enabled,
                origin_from = excluded.origin_from,
                channel_count = excluded.channel_count,
                tvbox_channels_json = excluded.tvbox_channels_json,
                last_refresh_at = excluded.last_refresh_at,
                last_error = excluded.last_error,
                updated_at = excluded.updated_at
            "#,
            params![
                s.key,
                s.name,
                s.url,
                s.epg_url,
                s.ua,
                s.proxy_mode,
                bool_to_i64(s.allow_http),
                bool_to_i64(s.cf_enhance),
                bool_to_i64(s.enabled),
                s.from,
                s.channel_count as i64,
                s.tvbox_channels_json,
                s.last_refresh_at,
                s.last_error,
                s.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn delete_iptv_source(&self, key: &str) -> AppResult<()> {
        self.in_savepoint("delete_iptv_source", || {
            let conn = self.conn.lock();
            conn.execute("DELETE FROM iptv_channels_cache WHERE source_key = ?1", params![key])?;
            conn.execute("DELETE FROM iptv_sources WHERE key = ?1", params![key])?;
            Ok(())
        })
    }

    pub fn save_iptv_channels_cache(&self, source_key: &str, json: &str, updated_at: i64) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute(
            "INSERT INTO iptv_channels_cache(source_key, json, updated_at) VALUES(?1,?2,?3)
             ON CONFLICT(source_key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at",
            params![source_key, json, updated_at],
        )?;
        Ok(())
    }

    pub fn get_iptv_channels_cache(&self, source_key: &str) -> AppResult<Option<(String, i64)>> {
        let conn = self.conn.lock();
        Ok(conn
            .query_row(
                "SELECT json, updated_at FROM iptv_channels_cache WHERE source_key = ?1 LIMIT 1",
                params![source_key],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()?)
    }

    pub fn save_epg_cache(&self, epg_url: &str, json: &str, updated_at: i64) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute(
            "INSERT INTO epg_cache(epg_url, json, updated_at) VALUES(?1,?2,?3)
             ON CONFLICT(epg_url) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at",
            params![epg_url, json, updated_at],
        )?;
        Ok(())
    }

    pub fn get_epg_cache(&self, epg_url: &str) -> AppResult<Option<(String, i64)>> {
        let conn = self.conn.lock();
        Ok(conn
            .query_row(
                "SELECT json, updated_at FROM epg_cache WHERE epg_url = ?1 LIMIT 1",
                params![epg_url],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()?)
    }

    pub fn list_web_live_sources(&self) -> AppResult<Vec<WebLiveSourceRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT id, platform, room_id, name, category, avatar, enabled, sort_order, created_at, updated_at
             FROM web_live_sources ORDER BY sort_order ASC, updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(WebLiveSourceRecord {
                id: r.get(0)?,
                platform: r.get(1)?,
                room_id: r.get(2)?,
                name: r.get(3)?,
                category: r.get(4)?,
                avatar: r.get(5)?,
                enabled: r.get::<_, i64>(6)? != 0,
                sort_order: r.get(7)?,
                created_at: r.get(8)?,
                updated_at: r.get(9)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn upsert_web_live_source(&self, s: &WebLiveSourceRecord) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute(
            r#"
            INSERT INTO web_live_sources (
                id, platform, room_id, name, category, avatar, enabled, sort_order, created_at, updated_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
            ON CONFLICT(id) DO UPDATE SET
                platform = excluded.platform,
                room_id = excluded.room_id,
                name = excluded.name,
                category = excluded.category,
                avatar = excluded.avatar,
                enabled = excluded.enabled,
                sort_order = excluded.sort_order,
                updated_at = excluded.updated_at
            "#,
            params![
                s.id,
                s.platform,
                s.room_id,
                s.name,
                s.category,
                s.avatar,
                bool_to_i64(s.enabled),
                s.sort_order,
                s.created_at,
                s.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn delete_web_live_source(&self, id: &str) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM web_live_sources WHERE id = ?1", params![id])?;
        Ok(())
    }

    // ─── Phase 6: Offline Download Tasks CRUD (T6.1 ~ T6.4) ─────────────────

    pub fn upsert_download_task(&self, t: &DownloadTaskRecord) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute(
            r#"
            INSERT INTO download_tasks (
                id, task_type, session_id, source_key, source_name, title, episode_index, episode_name,
                poster, url, headers_json, output_path, temp_dir, status, progress,
                downloaded_bytes, total_bytes, downloaded_segments, total_segments, speed_bps,
                error_message, remux_mp4, created_at, updated_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24)
            ON CONFLICT(id) DO UPDATE SET
                task_type = excluded.task_type,
                url = excluded.url,
                headers_json = excluded.headers_json,
                output_path = excluded.output_path,
                temp_dir = excluded.temp_dir,
                status = excluded.status,
                progress = excluded.progress,
                downloaded_bytes = excluded.downloaded_bytes,
                total_bytes = excluded.total_bytes,
                downloaded_segments = excluded.downloaded_segments,
                total_segments = excluded.total_segments,
                speed_bps = excluded.speed_bps,
                error_message = excluded.error_message,
                remux_mp4 = excluded.remux_mp4,
                updated_at = excluded.updated_at
            "#,
            params![
                t.id,
                t.task_type,
                t.session_id,
                t.source_key,
                t.source_name,
                t.title,
                t.episode_index as i64,
                t.episode_name,
                t.poster,
                t.url,
                t.headers_json,
                t.output_path,
                t.temp_dir,
                t.status,
                t.progress,
                t.downloaded_bytes as i64,
                t.total_bytes as i64,
                t.downloaded_segments as i64,
                t.total_segments as i64,
                t.speed_bps as i64,
                t.error_message,
                bool_to_i64(t.remux_mp4),
                t.created_at,
                t.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn get_download_task(&self, id: &str) -> AppResult<Option<DownloadTaskRecord>> {
        let conn = self.conn.lock();
        Ok(conn
            .query_row(
                "SELECT id, task_type, session_id, source_key, source_name, title, episode_index, episode_name,
                        poster, url, headers_json, output_path, temp_dir, status, progress,
                        downloaded_bytes, total_bytes, downloaded_segments, total_segments, speed_bps,
                        error_message, remux_mp4, created_at, updated_at
                 FROM download_tasks WHERE id = ?1 LIMIT 1",
                params![id],
                map_download_task_row,
            )
            .optional()?)
    }

    pub fn list_download_tasks(&self) -> AppResult<Vec<DownloadTaskRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT id, task_type, session_id, source_key, source_name, title, episode_index, episode_name,
                    poster, url, headers_json, output_path, temp_dir, status, progress,
                    downloaded_bytes, total_bytes, downloaded_segments, total_segments, speed_bps,
                    error_message, remux_mp4, created_at, updated_at
             FROM download_tasks ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], map_download_task_row)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn delete_download_task(&self, id: &str) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM download_tasks WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn pause_all_active_downloads(&self) -> AppResult<usize> {
        let conn = self.conn.lock();
        let now = Utc::now().timestamp();
        let n = conn.execute(
            "UPDATE download_tasks SET status = 'paused', speed_bps = 0, updated_at = ?1
             WHERE status IN ('queued', 'downloading', 'merging')",
            params![now],
        )?;
        Ok(n)
    }

    pub fn list_offline_episodes(&self, session_id: &str) -> AppResult<Vec<OfflineEpisodeEntry>> {
        let candidates: Vec<OfflineEpisodeEntry> = {
            let conn = self.conn.lock();
            let mut stmt = conn.prepare(
                "SELECT id, episode_index, episode_name, output_path, downloaded_bytes
                 FROM download_tasks
                 WHERE session_id = ?1 AND status = 'completed'
                 ORDER BY episode_index ASC",
            )?;
            let rows = stmt.query_map(params![session_id], |r| {
                Ok(OfflineEpisodeEntry {
                    task_id: r.get(0)?,
                    episode_index: r.get::<_, i64>(1)?.max(0) as usize,
                    episode_name: r.get(2)?,
                    output_path: r.get(3)?,
                    size_bytes: r.get::<_, i64>(4)?.max(0) as u64,
                })
            })?;
            let mut list = Vec::new();
            for r in rows {
                list.push(r?);
            }
            list
        };
        // Check filesystem existence outside the SQLite mutex lock
        Ok(candidates
            .into_iter()
            .filter(|e| !e.output_path.is_empty() && Path::new(&e.output_path).exists())
            .collect())
    }

    pub fn clear_finished_downloads(&self, statuses: &[&str]) -> AppResult<usize> {
        self.in_savepoint("clear_finished_downloads", || {
            let conn = self.conn.lock();
            let mut total = 0usize;
            for st in statuses {
                total += conn.execute("DELETE FROM download_tasks WHERE status = ?1", params![st])?;
            }
            Ok(total)
        })
    }

    // ─── Phase 7: Notifications, Migration Helpers & Factory Reset ──────────

    pub fn insert_notification(&self, n: &NotificationRecord) -> AppResult<()> {
        self.in_savepoint("insert_notification", || {
            let conn = self.conn.lock();
            conn.execute(
                "INSERT INTO notifications (id, kind, title, content, link_json, is_read, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    n.id,
                    n.kind,
                    n.title,
                    n.content,
                    n.link_json,
                    bool_to_i64(n.is_read),
                    n.created_at,
                ],
            )?;
            // Cap history at 200 entries
            conn.execute(
                "DELETE FROM notifications WHERE id NOT IN (
                    SELECT id FROM notifications ORDER BY created_at DESC LIMIT 200
                )",
                [],
            )?;
            Ok(())
        })
    }

    pub fn list_notifications(&self, limit: usize) -> AppResult<Vec<NotificationRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT id, kind, title, content, link_json, is_read, created_at
             FROM notifications ORDER BY created_at DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit.clamp(1, 200) as i64], |r| {
            Ok(NotificationRecord {
                id: r.get(0)?,
                kind: r.get(1)?,
                title: r.get(2)?,
                content: r.get(3)?,
                link_json: r.get(4)?,
                is_read: r.get::<_, i64>(5)? != 0,
                created_at: r.get(6)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn unread_notification_count(&self) -> AppResult<usize> {
        let conn = self.conn.lock();
        let n: i64 = conn.query_row(
            "SELECT COUNT(*) FROM notifications WHERE is_read = 0",
            [],
            |r| r.get(0),
        )?;
        Ok(n.max(0) as usize)
    }

    pub fn mark_notification_read(&self, id: &str, read: bool) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute(
            "UPDATE notifications SET is_read = ?1 WHERE id = ?2",
            params![bool_to_i64(read), id],
        )?;
        Ok(())
    }

    pub fn mark_all_notifications_read(&self) -> AppResult<usize> {
        let conn = self.conn.lock();
        Ok(conn.execute("UPDATE notifications SET is_read = 1 WHERE is_read = 0", [])?)
    }

    pub fn delete_notification(&self, id: &str) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM notifications WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn clear_notifications(&self) -> AppResult<usize> {
        let conn = self.conn.lock();
        Ok(conn.execute("DELETE FROM notifications", [])?)
    }

    pub fn list_episode_filter_configs(&self) -> AppResult<Vec<EpisodeFilterConfig>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT key, rules_json, reverse_mode, updated_at FROM episode_filter_configs ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let raw_rules: String = r.get(1)?;
            let rules: Vec<EpisodeFilterRule> =
                serde_json::from_str(&raw_rules).unwrap_or_default();
            Ok(EpisodeFilterConfig {
                key: r.get(0)?,
                rules,
                reverse_mode: r.get::<_, i64>(2)? != 0,
                updated_at: r.get(3)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn list_episode_title_corrections(&self) -> AppResult<Vec<EpisodeTitleCorrection>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT key, titles_json, source_hint, updated_at
             FROM episode_title_corrections ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let raw: String = r.get(1)?;
            let titles: HashMap<String, String> = serde_json::from_str(&raw).unwrap_or_default();
            Ok(EpisodeTitleCorrection {
                key: r.get(0)?,
                titles,
                source_hint: r.get(2)?,
                updated_at: r.get(3)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    /// Factory reset all user data and settings cleanly inside a nestable SQLite savepoint.
    pub fn factory_reset(&self, keep_downloads: bool) -> AppResult<()> {
        *self.settings_cache.write() = None;
        self.in_savepoint("factory_reset", || {
            let conn = self.conn.lock();
            Self::clear_user_tables(&conn, keep_downloads)
        })
    }

    fn clear_user_tables(conn: &Connection, keep_downloads: bool) -> AppResult<()> {
        let tables = [
            "app_settings",
            "play_records",
            "favorites",
            "search_history",
            "skip_configs",
            "episode_filter_configs",
            "episode_title_corrections",
            "metadata_corrections",
            "video_sources",
            "source_scripts",
            "danmaku_filters",
            "danmaku_memory",
            "danmaku_cache",
            "netdisk_saved_files",
            "iptv_channels_cache",
            "iptv_sources",
            "epg_cache",
            "web_live_sources",
            "notifications",
            "global_kv",
        ];
        for tbl in tables {
            conn.execute(&format!("DELETE FROM {tbl}"), [])?;
        }
        if !keep_downloads {
            conn.execute("DELETE FROM download_tasks", [])?;
        }
        Ok(())
    }

    /// Zero-copy settings snapshot backed by in-memory `Arc<AppSettings>` cache (~15 ns on hit).
    pub fn load_settings_arc(&self) -> AppResult<Arc<AppSettings>> {
        if self.savepoint_depth.load(Ordering::Acquire) == 0 {
            if let Some(cached) = self.settings_cache.read().as_ref() {
                return Ok(Arc::clone(cached));
            }
        }
        let fresh = Arc::new(self.load_settings_uncached()?);
        if self.savepoint_depth.load(Ordering::Acquire) == 0 {
            *self.settings_cache.write() = Some(Arc::clone(&fresh));
        }
        Ok(fresh)
    }

    pub fn load_settings(&self) -> AppResult<AppSettings> {
        Ok((*self.load_settings_arc()?).clone())
    }

    fn load_settings_uncached(&self) -> AppResult<AppSettings> {
        let conn = self.conn.lock();
        let raw: Option<String> = conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = 'main'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        let mut settings = match raw {
            Some(json_str) => deserialize_settings_non_destructive(&json_str),
            None => AppSettings::default(),
        };

        // One-time transparent retirement of legacy split-brain `KV_CUSTOM_CATEGORIES`
        // into `AppSettings.custom_categories` (the sole SSoT).
        let legacy_kv: Option<String> = conn
            .query_row(
                "SELECT value FROM global_kv WHERE key = ?1",
                params![KV_CUSTOM_CATEGORIES],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(raw_cats) = legacy_kv {
            let mut seen: std::collections::HashSet<String> = settings
                .custom_categories
                .iter()
                .map(|c| {
                    let mt = if c.media_type == "tv" { "tv" } else { "movie" };
                    format!("{mt}:{}", c.query.trim())
                })
                .collect();
            if let Ok(arr) = serde_json::from_str::<Vec<serde_json::Value>>(&raw_cats) {
                for v in arr {
                    let name = v.get("name").and_then(|x| x.as_str()).unwrap_or("").trim();
                    let query = v.get("query").and_then(|x| x.as_str()).unwrap_or("").trim();
                    let mt = if v.get("type").and_then(|x| x.as_str()) == Some("tv") {
                        "tv"
                    } else {
                        "movie"
                    };
                    if name.is_empty() || query.is_empty() {
                        continue;
                    }
                    if seen.insert(format!("{mt}:{query}")) {
                        settings
                            .custom_categories
                            .push(crate::models::CustomCategoryItem {
                                name: name.to_string(),
                                media_type: mt.to_string(),
                                query: query.to_string(),
                                from: "config".to_string(),
                            });
                    }
                }
            }
            let _ = self.in_savepoint("retire_custom_categories_kv", || {
                self.save_settings(&settings)?;
                self.delete_global_kv(KV_CUSTOM_CATEGORIES)
            });
        }

        Ok(settings)
    }

    pub fn save_settings(&self, settings: &AppSettings) -> AppResult<()> {
        let json_str = serde_json::to_string(settings)?;
        let now = Utc::now().timestamp();
        let conn = self.conn.lock();
        conn.execute(
            "INSERT INTO app_settings(key, value, updated_at) VALUES('main', ?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![json_str, now],
        )?;
        drop(conn);
        if self.savepoint_depth.load(Ordering::Acquire) == 0 {
            *self.settings_cache.write() = Some(Arc::new(settings.clone()));
        } else {
            *self.settings_cache.write() = None;
        }
        Ok(())
    }

    // ─── Play Records ────────────────────────────────────────────────────────

    pub fn upsert_play_record(&self, rec: &PlayRecord) -> AppResult<()> {
        let source = normalize_record_source(&rec.source, &rec.share_url);
        let source_name = normalize_source_name(&rec.source_name, &source);
        let origin = normalize_origin(&rec.origin);
        let ep_progress = if rec.episode_progress_json.trim().is_empty() {
            "{}".to_string()
        } else {
            rec.episode_progress_json.clone()
        };

        let conn = self.conn.lock();
        conn.execute(
            r#"
            INSERT INTO play_records (
                id, title, share_url, passcode, poster, backdrop, year, tmdb_id, media_type,
                episode_index, episode_name, total_episodes, position_sec, duration_sec, quality, updated_at,
                source, source_name, origin, search_title, new_episodes, is_anime, is_duanju, line, episode_progress_json
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9,
                ?10, ?11, ?12, ?13, ?14, ?15, ?16,
                ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25
            )
            ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                share_url = CASE WHEN excluded.share_url != '' THEN excluded.share_url ELSE play_records.share_url END,
                passcode = excluded.passcode,
                poster = CASE WHEN excluded.poster != '' THEN excluded.poster ELSE play_records.poster END,
                backdrop = CASE WHEN excluded.backdrop != '' THEN excluded.backdrop ELSE play_records.backdrop END,
                year = CASE WHEN excluded.year != '' THEN excluded.year ELSE play_records.year END,
                tmdb_id = COALESCE(excluded.tmdb_id, play_records.tmdb_id),
                media_type = COALESCE(excluded.media_type, play_records.media_type),
                episode_index = excluded.episode_index,
                episode_name = excluded.episode_name,
                total_episodes = excluded.total_episodes,
                position_sec = excluded.position_sec,
                duration_sec = excluded.duration_sec,
                quality = excluded.quality,
                updated_at = excluded.updated_at,
                source = CASE WHEN excluded.source != '' THEN excluded.source ELSE play_records.source END,
                source_name = CASE WHEN excluded.source_name != '' THEN excluded.source_name ELSE play_records.source_name END,
                origin = excluded.origin,
                search_title = CASE WHEN excluded.search_title != '' THEN excluded.search_title ELSE play_records.search_title END,
                new_episodes = excluded.new_episodes,
                is_anime = excluded.is_anime,
                is_duanju = excluded.is_duanju,
                line = CASE WHEN excluded.line != '' THEN excluded.line ELSE play_records.line END,
                episode_progress_json = CASE
                    WHEN excluded.episode_progress_json != '{}' AND excluded.episode_progress_json != ''
                    THEN excluded.episode_progress_json
                    ELSE play_records.episode_progress_json
                END
            "#,
            params![
                rec.id,
                rec.title,
                rec.share_url,
                rec.passcode,
                rec.poster,
                rec.backdrop,
                rec.year,
                rec.tmdb_id,
                rec.media_type,
                rec.episode_index as i64,
                rec.episode_name,
                rec.total_episodes.max(1) as i64,
                rec.position_sec,
                rec.duration_sec,
                rec.quality,
                rec.updated_at,
                source,
                source_name,
                origin,
                rec.search_title,
                rec.new_episodes as i64,
                bool_to_i64(rec.is_anime),
                bool_to_i64(rec.is_duanju),
                rec.line,
                ep_progress,
            ],
        )?;
        Ok(())
    }

    pub fn get_play_record(&self, id: &str) -> AppResult<Option<PlayRecord>> {
        let conn = self.conn.lock();
        let row = conn
            .query_row(
                "SELECT id, title, share_url, passcode, poster, backdrop, year, tmdb_id, media_type,
                        episode_index, episode_name, total_episodes, position_sec, duration_sec, quality, updated_at,
                        source, source_name, origin, search_title, new_episodes, is_anime, is_duanju, line, episode_progress_json
                 FROM play_records WHERE id = ?1",
                params![id],
                map_play_record_row,
            )
            .optional()?;
        Ok(row)
    }

    pub fn list_play_records(&self, limit: usize) -> AppResult<Vec<PlayRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT id, title, share_url, passcode, poster, backdrop, year, tmdb_id, media_type,
                    episode_index, episode_name, total_episodes, position_sec, duration_sec, quality, updated_at,
                    source, source_name, origin, search_title, new_episodes, is_anime, is_duanju, line, episode_progress_json
             FROM play_records ORDER BY updated_at DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], map_play_record_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn delete_play_record(&self, id: &str) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM play_records WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn delete_play_records(&self, ids: &[String]) -> AppResult<usize> {
        self.in_savepoint("delete_play_records", || {
            let conn = self.conn.lock();
            let mut stmt = conn.prepare("DELETE FROM play_records WHERE id = ?1")?;
            let mut affected = 0usize;
            for id in ids {
                affected += stmt.execute(params![id])?;
            }
            Ok(affected)
        })
    }

    pub fn clear_play_records(&self) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM play_records", [])?;
        Ok(())
    }

    pub fn cleanup_old_play_records(&self, max_records: usize) -> AppResult<usize> {
        if max_records == 0 {
            return Ok(0);
        }
        let conn = self.conn.lock();
        let affected = conn.execute(
            "DELETE FROM play_records WHERE id NOT IN (
                SELECT id FROM play_records ORDER BY updated_at DESC LIMIT ?1
            )",
            params![max_records as i64],
        )?;
        Ok(affected)
    }

    // ─── Favorites ───────────────────────────────────────────────────────────

    pub fn upsert_favorite(&self, item: &FavoriteItem) -> AppResult<()> {
        let source = normalize_favorite_source(&item.source, &item.item_type);
        let source_name = normalize_source_name(&item.source_name, &source);
        let origin = normalize_origin(&item.origin);

        let conn = self.conn.lock();
        conn.execute(
            r#"
            INSERT INTO favorites (
                key, item_type, title, poster, year, vote_average, media_type, tmdb_id,
                share_url, passcode, total_episodes, added_at,
                source, source_name, origin, search_title, is_completed, is_invalid, vod_remarks
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
                ?9, ?10, ?11, ?12,
                ?13, ?14, ?15, ?16, ?17, ?18, ?19
            )
            ON CONFLICT(key) DO UPDATE SET
                item_type = excluded.item_type,
                title = excluded.title,
                poster = CASE WHEN excluded.poster != '' THEN excluded.poster ELSE favorites.poster END,
                year = CASE WHEN excluded.year != '' THEN excluded.year ELSE favorites.year END,
                vote_average = excluded.vote_average,
                media_type = COALESCE(excluded.media_type, favorites.media_type),
                tmdb_id = COALESCE(excluded.tmdb_id, favorites.tmdb_id),
                share_url = COALESCE(excluded.share_url, favorites.share_url),
                passcode = COALESCE(excluded.passcode, favorites.passcode),
                total_episodes = COALESCE(excluded.total_episodes, favorites.total_episodes),
                added_at = excluded.added_at,
                source = CASE WHEN excluded.source != '' THEN excluded.source ELSE favorites.source END,
                source_name = CASE WHEN excluded.source_name != '' THEN excluded.source_name ELSE favorites.source_name END,
                origin = excluded.origin,
                search_title = CASE WHEN excluded.search_title != '' THEN excluded.search_title ELSE favorites.search_title END,
                is_completed = excluded.is_completed,
                is_invalid = excluded.is_invalid,
                vod_remarks = excluded.vod_remarks
            "#,
            params![
                item.key,
                item.item_type,
                item.title,
                item.poster,
                item.year,
                item.vote_average,
                item.media_type,
                item.tmdb_id,
                item.share_url,
                item.passcode,
                item.total_episodes.map(|n| n as i64),
                item.added_at,
                source,
                source_name,
                origin,
                item.search_title,
                bool_to_i64(item.is_completed),
                bool_to_i64(item.is_invalid),
                item.vod_remarks,
            ],
        )?;
        Ok(())
    }

    pub fn get_favorite(&self, key: &str) -> AppResult<Option<FavoriteItem>> {
        let conn = self.conn.lock();
        let row = conn
            .query_row(
                "SELECT key, item_type, title, poster, year, vote_average, media_type, tmdb_id,
                        share_url, passcode, total_episodes, added_at,
                        source, source_name, origin, search_title, is_completed, is_invalid, vod_remarks
                 FROM favorites WHERE key = ?1",
                params![key],
                map_favorite_row,
            )
            .optional()?;
        Ok(row)
    }

    pub fn remove_favorite(&self, key: &str) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM favorites WHERE key = ?1", params![key])?;
        Ok(())
    }

    pub fn list_favorites(&self) -> AppResult<Vec<FavoriteItem>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT key, item_type, title, poster, year, vote_average, media_type, tmdb_id,
                    share_url, passcode, total_episodes, added_at,
                    source, source_name, origin, search_title, is_completed, is_invalid, vod_remarks
             FROM favorites ORDER BY added_at DESC",
        )?;
        let rows = stmt.query_map([], map_favorite_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    // ─── Skip Configs (Intro / Outro) ────────────────────────────────────────

    pub fn get_skip_config(&self, key: &str) -> AppResult<Option<SkipConfig>> {
        let conn = self.conn.lock();
        let row = conn
            .query_row(
                "SELECT key, source, item_id, enable, intro_time, outro_time, updated_at
                 FROM skip_configs WHERE key = ?1",
                params![key],
                map_skip_config_row,
            )
            .optional()?;
        Ok(row)
    }

    pub fn list_skip_configs(&self) -> AppResult<Vec<SkipConfig>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT key, source, item_id, enable, intro_time, outro_time, updated_at
             FROM skip_configs ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], map_skip_config_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn save_skip_config(&self, cfg: &SkipConfig) -> AppResult<SkipConfig> {
        let key = cfg.key.trim();
        if key.is_empty() {
            return Err(AppError::msg("skip_config key 不能为空"));
        }
        let now = if cfg.updated_at > 0 {
            cfg.updated_at
        } else {
            Utc::now().timestamp()
        };
        let (derived_source, derived_id) = match key.split_once('+') {
            Some((s, i)) => (s.to_string(), i.to_string()),
            None => (String::new(), key.to_string()),
        };
        let source = if cfg.source.trim().is_empty() {
            derived_source
        } else {
            cfg.source.trim().to_string()
        };
        let item_id = if cfg.item_id.trim().is_empty() {
            derived_id
        } else {
            cfg.item_id.trim().to_string()
        };
        let intro_time = cfg.intro_time.max(0);
        let outro_time = cfg.outro_time.max(0);

        let conn = self.conn.lock();
        conn.execute(
            "INSERT INTO skip_configs(key, source, item_id, enable, intro_time, outro_time, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(key) DO UPDATE SET
               source = excluded.source,
               item_id = excluded.item_id,
               enable = excluded.enable,
               intro_time = excluded.intro_time,
               outro_time = excluded.outro_time,
               updated_at = excluded.updated_at",
            params![
                key,
                source,
                item_id,
                bool_to_i64(cfg.enable),
                intro_time,
                outro_time,
                now
            ],
        )?;
        Ok(SkipConfig {
            key: key.to_string(),
            source,
            item_id,
            enable: cfg.enable,
            intro_time,
            outro_time,
            updated_at: now,
        })
    }

    pub fn delete_skip_config(&self, key: &str) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM skip_configs WHERE key = ?1", params![key])?;
        Ok(())
    }

    // ─── Episode Filter Configs ──────────────────────────────────────────────

    pub fn get_episode_filter_config(&self, key: &str) -> AppResult<Option<EpisodeFilterConfig>> {
        let conn = self.conn.lock();
        let row = conn
            .query_row(
                "SELECT key, rules_json, reverse_mode, updated_at
                 FROM episode_filter_configs WHERE key = ?1",
                params![key],
                |r| {
                    let raw_rules: String = r.get(1)?;
                    let rules: Vec<EpisodeFilterRule> =
                        serde_json::from_str(&raw_rules).unwrap_or_default();
                    Ok(EpisodeFilterConfig {
                        key: r.get(0)?,
                        rules,
                        reverse_mode: r.get::<_, i64>(2)? != 0,
                        updated_at: r.get(3)?,
                    })
                },
            )
            .optional()?;
        Ok(row)
    }

    pub fn save_episode_filter_config(
        &self,
        cfg: &EpisodeFilterConfig,
    ) -> AppResult<EpisodeFilterConfig> {
        let key = cfg.key.trim();
        if key.is_empty() {
            return Err(AppError::msg("episode_filter_config key 不能为空"));
        }
        for rule in &cfg.rules {
            if rule.rule_type == "regex" && !rule.keyword.is_empty() {
                let _ = regex::Regex::new(&rule.keyword)?;
            }
        }
        let now = if cfg.updated_at > 0 {
            cfg.updated_at
        } else {
            Utc::now().timestamp()
        };
        let rules_json = serde_json::to_string(&cfg.rules)?;
        let conn = self.conn.lock();
        conn.execute(
            "INSERT INTO episode_filter_configs(key, rules_json, reverse_mode, updated_at)
             VALUES(?1, ?2, ?3, ?4)
             ON CONFLICT(key) DO UPDATE SET
               rules_json = excluded.rules_json,
               reverse_mode = excluded.reverse_mode,
               updated_at = excluded.updated_at",
            params![key, rules_json, bool_to_i64(cfg.reverse_mode), now],
        )?;
        Ok(EpisodeFilterConfig {
            key: key.to_string(),
            rules: cfg.rules.clone(),
            reverse_mode: cfg.reverse_mode,
            updated_at: now,
        })
    }

    pub fn delete_episode_filter_config(&self, key: &str) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute(
            "DELETE FROM episode_filter_configs WHERE key = ?1",
            params![key],
        )?;
        Ok(())
    }

    // ─── Episode Title Corrections ───────────────────────────────────────────

    pub fn get_episode_title_correction(
        &self,
        key: &str,
    ) -> AppResult<Option<EpisodeTitleCorrection>> {
        let conn = self.conn.lock();
        let row = conn
            .query_row(
                "SELECT key, titles_json, source_hint, updated_at
                 FROM episode_title_corrections WHERE key = ?1",
                params![key],
                |r| {
                    let raw: String = r.get(1)?;
                    let titles: HashMap<String, String> =
                        serde_json::from_str(&raw).unwrap_or_default();
                    Ok(EpisodeTitleCorrection {
                        key: r.get(0)?,
                        titles,
                        source_hint: r.get(2)?,
                        updated_at: r.get(3)?,
                    })
                },
            )
            .optional()?;
        Ok(row)
    }

    pub fn save_episode_title_correction(
        &self,
        rec: &EpisodeTitleCorrection,
    ) -> AppResult<EpisodeTitleCorrection> {
        let key = rec.key.trim();
        if key.is_empty() {
            return Err(AppError::msg("episode_title_correction key 不能为空"));
        }
        let now = if rec.updated_at > 0 {
            rec.updated_at
        } else {
            Utc::now().timestamp()
        };
        let titles_json = serde_json::to_string(&rec.titles)?;
        let conn = self.conn.lock();
        conn.execute(
            "INSERT INTO episode_title_corrections(key, titles_json, source_hint, updated_at)
             VALUES(?1, ?2, ?3, ?4)
             ON CONFLICT(key) DO UPDATE SET
               titles_json = excluded.titles_json,
               source_hint = excluded.source_hint,
               updated_at = excluded.updated_at",
            params![key, titles_json, rec.source_hint, now],
        )?;
        Ok(EpisodeTitleCorrection {
            key: key.to_string(),
            titles: rec.titles.clone(),
            source_hint: rec.source_hint.clone(),
            updated_at: now,
        })
    }

    pub fn delete_episode_title_correction(&self, key: &str) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute(
            "DELETE FROM episode_title_corrections WHERE key = ?1",
            params![key],
        )?;
        Ok(())
    }

    // ─── Metadata Corrections (T2.7) ─────────────────────────────────────────

    pub fn get_metadata_correction(&self, key: &str) -> AppResult<Option<MetadataCorrection>> {
        let k = key.trim();
        if k.is_empty() {
            return Ok(None);
        }
        let conn = self.conn.lock();
        let row = conn
            .query_row(
                "SELECT key, media_type, tmdb_id, douban_id, title, original_title, poster, backdrop, year, overview, rating, season_number, updated_at
                 FROM metadata_corrections WHERE key = ?1",
                params![k],
                map_metadata_correction_row,
            )
            .optional()?;
        Ok(row)
    }

    pub fn save_metadata_correction(&self, rec: &MetadataCorrection) -> AppResult<()> {
        let k = rec.key.trim();
        if k.is_empty() {
            return Err(AppError::msg("metadata_correction key 不能为空"));
        }
        let now = if rec.updated_at > 0 {
            rec.updated_at
        } else {
            Utc::now().timestamp()
        };
        let mt = if rec.media_type == "tv" { "tv" } else { "movie" };
        let conn = self.conn.lock();
        conn.execute(
            "INSERT INTO metadata_corrections(
                key, media_type, tmdb_id, douban_id, title, original_title,
                poster, backdrop, year, overview, rating, season_number, updated_at
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
             ON CONFLICT(key) DO UPDATE SET
                media_type = excluded.media_type,
                tmdb_id = excluded.tmdb_id,
                douban_id = excluded.douban_id,
                title = excluded.title,
                original_title = excluded.original_title,
                poster = excluded.poster,
                backdrop = excluded.backdrop,
                year = excluded.year,
                overview = excluded.overview,
                rating = excluded.rating,
                season_number = excluded.season_number,
                updated_at = excluded.updated_at",
            params![
                k,
                mt,
                rec.tmdb_id,
                rec.douban_id.trim(),
                rec.title.trim(),
                rec.original_title.trim(),
                rec.poster.trim(),
                rec.backdrop.trim(),
                rec.year.trim(),
                rec.overview.trim(),
                rec.rating,
                rec.season_number,
                now,
            ],
        )?;
        Ok(())
    }

    pub fn delete_metadata_correction(&self, key: &str) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute(
            "DELETE FROM metadata_corrections WHERE key = ?1",
            params![key.trim()],
        )?;
        Ok(())
    }

    pub fn list_metadata_corrections(&self) -> AppResult<Vec<MetadataCorrection>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT key, media_type, tmdb_id, douban_id, title, original_title, poster, backdrop, year, overview, rating, season_number, updated_at
             FROM metadata_corrections ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], map_metadata_correction_row)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    // ─── Global KV Store ─────────────────────────────────────────────────────

    pub fn get_global_kv(&self, key: &str) -> AppResult<Option<String>> {
        let conn = self.conn.lock();
        let val = conn
            .query_row(
                "SELECT value FROM global_kv WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()?;
        Ok(val)
    }

    pub fn set_global_kv(&self, key: &str, value: &str) -> AppResult<()> {
        let k = key.trim();
        if k.is_empty() {
            return Err(AppError::msg("global_kv key 不能为空"));
        }
        let now = Utc::now().timestamp();
        let conn = self.conn.lock();
        conn.execute(
            "INSERT INTO global_kv(key, value, updated_at) VALUES(?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![k, value, now],
        )?;
        drop(conn);
        if k == KV_CUSTOM_CATEGORIES {
            *self.settings_cache.write() = None;
        }
        Ok(())
    }

    pub fn delete_global_kv(&self, key: &str) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM global_kv WHERE key = ?1", params![key])?;
        drop(conn);
        if key == KV_CUSTOM_CATEGORIES {
            *self.settings_cache.write() = None;
        }
        Ok(())
    }

    pub fn list_global_kv_prefix(&self, prefix: &str) -> AppResult<Vec<GlobalKvEntry>> {
        let conn = self.conn.lock();
        let escaped = prefix
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let pattern = format!("{escaped}%");
        let mut stmt = conn.prepare(
            "SELECT key, value, updated_at FROM global_kv
             WHERE key LIKE ?1 ESCAPE '\\'
             ORDER BY key ASC",
        )?;
        let rows = stmt.query_map(params![pattern], |r| {
            Ok(GlobalKvEntry {
                key: r.get(0)?,
                value: r.get(1)?,
                updated_at: r.get(2)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    // ─── Video Sources (Phase 1: T1.1 ~ T1.3) ────────────────────────────────

    pub fn list_video_sources(&self) -> AppResult<Vec<VideoSourceConfig>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT key, name, api, detail, from_kind, disabled, proxy_mode, weight, sort_order, updated_at
             FROM video_sources
             ORDER BY sort_order ASC, updated_at ASC, key ASC",
        )?;
        let rows = stmt.query_map([], map_video_source_row)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn get_video_source(&self, key: &str) -> AppResult<Option<VideoSourceConfig>> {
        let conn = self.conn.lock();
        let row = conn
            .query_row(
                "SELECT key, name, api, detail, from_kind, disabled, proxy_mode, weight, sort_order, updated_at
                 FROM video_sources WHERE key = ?1",
                params![key.trim()],
                map_video_source_row,
            )
            .optional()?;
        Ok(row)
    }

    pub fn upsert_video_source(&self, src: &VideoSourceConfig) -> AppResult<VideoSourceConfig> {
        let key = src.key.trim();
        let name = src.name.trim();
        let api = src.api.trim().trim_end_matches('/');
        if key.is_empty() {
            return Err(AppError::msg("视频源 Key 不能为空"));
        }
        if !key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
        {
            return Err(AppError::msg(
                "视频源 Key 仅支持字母、数字、下划线、中划线和点",
            ));
        }
        if name.is_empty() {
            return Err(AppError::msg("视频源名称不能为空"));
        }
        if !api.starts_with("http://") && !api.starts_with("https://") {
            return Err(AppError::msg("视频源 API 地址必须以 http:// 或 https:// 开头"));
        }
        let detail = src.detail.trim().trim_end_matches('/').to_string();
        let from_kind = if src.from == "config" {
            "config".to_string()
        } else {
            "custom".to_string()
        };
        let weight = src.weight.clamp(0, 100);
        let now = if src.updated_at > 0 {
            src.updated_at
        } else {
            Utc::now().timestamp()
        };

        let conn = self.conn.lock();
        let existing_order: Option<i32> = conn
            .query_row(
                "SELECT sort_order FROM video_sources WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()?;
        let sort_order = if src.sort_order > 0 {
            src.sort_order
        } else if let Some(ord) = existing_order {
            ord
        } else {
            let max_ord: i32 = conn
                .query_row(
                    "SELECT COALESCE(MAX(sort_order), -1) FROM video_sources",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(-1);
            max_ord + 1
        };

        conn.execute(
            "INSERT INTO video_sources (
                key, name, api, detail, from_kind, disabled, proxy_mode, weight, sort_order, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(key) DO UPDATE SET
                name = excluded.name,
                api = excluded.api,
                detail = excluded.detail,
                from_kind = excluded.from_kind,
                disabled = excluded.disabled,
                proxy_mode = excluded.proxy_mode,
                weight = excluded.weight,
                sort_order = excluded.sort_order,
                updated_at = excluded.updated_at",
            params![
                key,
                name,
                api,
                detail,
                from_kind,
                bool_to_i64(src.disabled),
                bool_to_i64(src.proxy_mode),
                weight,
                sort_order,
                now,
            ],
        )?;

        Ok(VideoSourceConfig {
            key: key.to_string(),
            name: name.to_string(),
            api: api.to_string(),
            detail,
            from: from_kind,
            disabled: src.disabled,
            proxy_mode: src.proxy_mode,
            weight,
            sort_order,
            updated_at: now,
        })
    }

    pub fn delete_video_source(&self, key: &str) -> AppResult<bool> {
        let conn = self.conn.lock();
        let n = conn.execute("DELETE FROM video_sources WHERE key = ?1", params![key.trim()])?;
        Ok(n > 0)
    }

    pub fn set_video_sources_disabled(&self, keys: &[String], disabled: bool) -> AppResult<usize> {
        if keys.is_empty() {
            return Ok(0);
        }
        self.in_savepoint("set_video_sources_disabled", || {
            let now = Utc::now().timestamp();
            let conn = self.conn.lock();
            let mut stmt = conn.prepare(
                "UPDATE video_sources SET disabled = ?1, updated_at = ?2 WHERE key = ?3",
            )?;
            let mut affected = 0usize;
            for key in keys {
                affected += stmt.execute(params![bool_to_i64(disabled), now, key.trim()])?;
            }
            Ok(affected)
        })
    }

    pub fn apply_video_sources_order(&self, ordered_keys: &[String]) -> AppResult<()> {
        self.in_savepoint("apply_video_sources_order", || {
            let conn = self.conn.lock();
            let mut stmt =
                conn.prepare("UPDATE video_sources SET sort_order = ?1 WHERE key = ?2")?;
            let mut seen = HashSet::new();
            let mut idx = 0i32;
            for key in ordered_keys {
                let k = key.trim();
                if k.is_empty() || k.starts_with("tvbox:") || !seen.insert(k.to_string()) {
                    continue;
                }
                if stmt.execute(params![idx, k])? > 0 {
                    idx += 1;
                }
            }
            // Push any remaining unmentioned sources after explicit order
            let mut rest_stmt = conn.prepare(
                "SELECT key FROM video_sources ORDER BY sort_order ASC, key ASC",
            )?;
            let remaining: Vec<String> = rest_stmt
                .query_map([], |r| r.get::<_, String>(0))?
                .filter_map(Result::ok)
                .filter(|k| !seen.contains(k))
                .collect();
            for k in remaining {
                stmt.execute(params![idx, k])?;
                idx += 1;
            }
            Ok(())
        })
    }

    // ─── Source Scripts (Phase 1: T1.5 ~ T1.7) ───────────────────────────────

    pub fn list_source_scripts(&self) -> AppResult<Vec<SourceScriptRecord>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT id, key, name, description, enabled, version, code, config_json, created_at, updated_at
             FROM source_scripts
             ORDER BY updated_at DESC, created_at DESC",
        )?;
        let rows = stmt.query_map([], map_source_script_row)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn get_source_script_by_key(&self, key: &str) -> AppResult<Option<SourceScriptRecord>> {
        let conn = self.conn.lock();
        let row = conn
            .query_row(
                "SELECT id, key, name, description, enabled, version, code, config_json, created_at, updated_at
                 FROM source_scripts WHERE key = ?1",
                params![key.trim()],
                map_source_script_row,
            )
            .optional()?;
        Ok(row)
    }

    pub fn save_source_script(&self, rec: &SourceScriptRecord) -> AppResult<SourceScriptRecord> {
        let key = rec.key.trim();
        let name = rec.name.trim();
        if key.is_empty()
            || !key
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            return Err(AppError::msg(
                "脚本 Key 仅支持字母、数字、下划线和中划线",
            ));
        }
        if name.is_empty() {
            return Err(AppError::msg("脚本名称不能为空"));
        }
        if rec.code.trim().is_empty() {
            return Err(AppError::msg("脚本代码不能为空"));
        }
        let cfg_raw = if rec.config_json.trim().is_empty() {
            "{}".to_string()
        } else {
            let parsed: serde_json::Value = serde_json::from_str(&rec.config_json)
                .map_err(|e| AppError::msg(format!("脚本配置 JSON 无效: {e}")))?;
            if !parsed.is_object() {
                return Err(AppError::msg("脚本配置必须是 JSON 对象"));
            }
            serde_json::to_string(&parsed)?
        };

        let now_ms = Utc::now().timestamp_millis();
        let version = Utc::now().to_rfc3339();
        let conn = self.conn.lock();

        if !rec.id.trim().is_empty() {
            let existing: Option<(String, i64)> = conn
                .query_row(
                    "SELECT key, created_at FROM source_scripts WHERE id = ?1",
                    params![rec.id.trim()],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if let Some((_old_key, created_at)) = existing {
                // Ensure key uniqueness against other records
                let conflict: Option<String> = conn
                    .query_row(
                        "SELECT id FROM source_scripts WHERE key = ?1 AND id != ?2",
                        params![key, rec.id.trim()],
                        |r| r.get(0),
                    )
                    .optional()?;
                if conflict.is_some() {
                    return Err(AppError::msg(format!("脚本 Key「{key}」已存在")));
                }
                conn.execute(
                    "UPDATE source_scripts
                     SET key = ?1, name = ?2, description = ?3, enabled = ?4,
                         version = ?5, code = ?6, config_json = ?7, updated_at = ?8
                     WHERE id = ?9",
                    params![
                        key,
                        name,
                        rec.description.trim(),
                        bool_to_i64(rec.enabled),
                        version,
                        rec.code,
                        cfg_raw,
                        now_ms,
                        rec.id.trim(),
                    ],
                )?;
                return Ok(SourceScriptRecord {
                    id: rec.id.trim().to_string(),
                    key: key.to_string(),
                    name: name.to_string(),
                    description: rec.description.trim().to_string(),
                    enabled: rec.enabled,
                    version,
                    code: rec.code.clone(),
                    config_json: cfg_raw,
                    created_at,
                    updated_at: now_ms,
                    hooks: Vec::new(),
                });
            }
        }

        let dup: Option<String> = conn
            .query_row(
                "SELECT id FROM source_scripts WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()?;
        if dup.is_some() {
            return Err(AppError::msg(format!("脚本 Key「{key}」已存在")));
        }

        let id = if rec.id.trim().is_empty() {
            uuid::Uuid::new_v4().simple().to_string()
        } else {
            rec.id.trim().to_string()
        };
        conn.execute(
            "INSERT INTO source_scripts (
                id, key, name, description, enabled, version, code, config_json, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                id,
                key,
                name,
                rec.description.trim(),
                bool_to_i64(rec.enabled),
                version,
                rec.code,
                cfg_raw,
                now_ms,
                now_ms,
            ],
        )?;
        Ok(SourceScriptRecord {
            id,
            key: key.to_string(),
            name: name.to_string(),
            description: rec.description.trim().to_string(),
            enabled: rec.enabled,
            version,
            code: rec.code.clone(),
            config_json: cfg_raw,
            created_at: now_ms,
            updated_at: now_ms,
            hooks: Vec::new(),
        })
    }

    pub fn delete_source_script(&self, id: &str) -> AppResult<Option<String>> {
        let conn = self.conn.lock();
        let key: Option<String> = conn
            .query_row(
                "SELECT key FROM source_scripts WHERE id = ?1",
                params![id.trim()],
                |r| r.get(0),
            )
            .optional()?;
        if key.is_none() {
            return Ok(None);
        }
        conn.execute("DELETE FROM source_scripts WHERE id = ?1", params![id.trim()])?;
        Ok(key)
    }

    pub fn toggle_source_script(&self, id: &str) -> AppResult<SourceScriptRecord> {
        let now_ms = Utc::now().timestamp_millis();
        let conn = self.conn.lock();
        let current: Option<SourceScriptRecord> = conn
            .query_row(
                "SELECT id, key, name, description, enabled, version, code, config_json, created_at, updated_at
                 FROM source_scripts WHERE id = ?1",
                params![id.trim()],
                map_source_script_row,
            )
            .optional()?;
        let mut rec = current.ok_or_else(|| AppError::msg("脚本不存在"))?;
        rec.enabled = !rec.enabled;
        rec.updated_at = now_ms;
        conn.execute(
            "UPDATE source_scripts SET enabled = ?1, updated_at = ?2 WHERE id = ?3",
            params![bool_to_i64(rec.enabled), now_ms, rec.id],
        )?;
        Ok(rec)
    }

    // ─── Live Stubs (KV-backed) ──────────────────────────────────────────────

    pub fn list_live_source_stubs(&self) -> AppResult<Vec<LiveSourceStub>> {
        let raw = self.get_global_kv(KV_LIVE_CONFIG)?;
        match raw {
            Some(s) if !s.trim().is_empty() => Ok(serde_json::from_str(&s).unwrap_or_default()),
            _ => Ok(Vec::new()),
        }
    }

    pub fn save_live_source_stubs(&self, stubs: &[LiveSourceStub]) -> AppResult<()> {
        let raw = serde_json::to_string(stubs)?;
        self.set_global_kv(KV_LIVE_CONFIG, &raw)
    }

    // ─── Search History ──────────────────────────────────────────────────────

    pub fn add_search_history(&self, keyword: &str) -> AppResult<()> {
        let kw = keyword.trim();
        if kw.is_empty() {
            return Ok(());
        }
        self.in_savepoint("add_search_history", || {
            let now = Utc::now().timestamp();
            let conn = self.conn.lock();
            conn.execute(
                "INSERT INTO search_history(keyword, updated_at) VALUES(?1, ?2)
                 ON CONFLICT(keyword) DO UPDATE SET updated_at = excluded.updated_at",
                params![kw, now],
            )?;
            conn.execute(
                "DELETE FROM search_history WHERE keyword NOT IN (
                    SELECT keyword FROM search_history ORDER BY updated_at DESC LIMIT 25
                )",
                [],
            )?;
            Ok(())
        })
    }

    pub fn list_search_history(&self) -> AppResult<Vec<String>> {
        let conn = self.conn.lock();
        let mut stmt =
            conn.prepare("SELECT keyword FROM search_history ORDER BY updated_at DESC LIMIT 25")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn remove_search_history(&self, keyword: &str) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM search_history WHERE keyword = ?1", params![keyword])?;
        Ok(())
    }

    pub fn clear_search_history(&self) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM search_history", [])?;
        Ok(())
    }

    // ─── Danmaku Cache, Memory & Filters ─────────────────────────────────────

    pub fn get_danmaku_cache(&self, episode_id: i64) -> AppResult<Option<Vec<DanmakuComment>>> {
        let now = Utc::now().timestamp();
        let conn = self.conn.lock();
        let payload: Option<String> = conn
            .query_row(
                "SELECT payload FROM danmaku_cache WHERE episode_id = ?1 AND expires_at > ?2",
                params![episode_id, now],
                |r| r.get(0),
            )
            .optional()?;
        match payload {
            Some(s) => Ok(serde_json::from_str(&s).ok()),
            None => Ok(None),
        }
    }

    pub fn put_danmaku_cache(
        &self,
        episode_id: i64,
        comments: &[DanmakuComment],
        ttl_secs: i64,
    ) -> AppResult<()> {
        let now = Utc::now().timestamp();
        let payload = serde_json::to_string(comments)?;
        let conn = self.conn.lock();
        conn.execute(
            "INSERT INTO danmaku_cache(episode_id, payload, expires_at, updated_at)
             VALUES(?1, ?2, ?3, ?4)
             ON CONFLICT(episode_id) DO UPDATE SET
               payload = excluded.payload,
               expires_at = excluded.expires_at,
               updated_at = excluded.updated_at",
            params![episode_id, payload, now + ttl_secs, now],
        )?;
        Ok(())
    }

    pub fn danmaku_cache_stats(&self) -> AppResult<DanmakuCacheStats> {
        let conn = self.conn.lock();
        let (count, bytes): (i64, i64) = conn.query_row(
            "SELECT COUNT(*), COALESCE(SUM(LENGTH(payload)), 0) FROM danmaku_cache",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok(DanmakuCacheStats {
            count: count.max(0) as usize,
            total_bytes: bytes.max(0) as u64,
        })
    }

    pub fn clear_danmaku_cache(&self, expired_only: bool) -> AppResult<usize> {
        let conn = self.conn.lock();
        let affected = if expired_only {
            let now = Utc::now().timestamp();
            conn.execute("DELETE FROM danmaku_cache WHERE expires_at <= ?1", params![now])?
        } else {
            conn.execute("DELETE FROM danmaku_cache", [])?
        };
        Ok(affected)
    }

    pub fn get_danmaku_memory(&self, media_key: &str) -> AppResult<Option<DanmakuMemoryRecord>> {
        let conn = self.conn.lock();
        let row = conn
            .query_row(
                "SELECT media_key, anime_id, anime_title, updated_at FROM danmaku_memory WHERE media_key = ?1",
                params![media_key],
                |r| {
                    Ok(DanmakuMemoryRecord {
                        media_key: r.get(0)?,
                        anime_id: r.get(1)?,
                        anime_title: r.get(2)?,
                        updated_at: r.get(3)?,
                    })
                },
            )
            .optional()?;
        Ok(row)
    }

    pub fn save_danmaku_memory(
        &self,
        media_key: &str,
        anime_id: i64,
        anime_title: &str,
    ) -> AppResult<()> {
        let now = Utc::now().timestamp();
        let conn = self.conn.lock();
        conn.execute(
            "INSERT INTO danmaku_memory(media_key, anime_id, anime_title, updated_at)
             VALUES(?1, ?2, ?3, ?4)
             ON CONFLICT(media_key) DO UPDATE SET
               anime_id = excluded.anime_id,
               anime_title = excluded.anime_title,
               updated_at = excluded.updated_at",
            params![media_key, anime_id, anime_title, now],
        )?;
        Ok(())
    }

    pub fn list_danmaku_filters(&self) -> AppResult<Vec<DanmakuFilterRule>> {
        let conn = self.conn.lock();
        let mut stmt = conn.prepare(
            "SELECT id, pattern, is_regex, enabled, note FROM danmaku_filters ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(DanmakuFilterRule {
                id: r.get(0)?,
                pattern: r.get(1)?,
                is_regex: r.get::<_, i64>(2)? != 0,
                enabled: r.get::<_, i64>(3)? != 0,
                note: r.get(4)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn add_danmaku_filter(
        &self,
        pattern: &str,
        is_regex: bool,
        note: &str,
    ) -> AppResult<DanmakuFilterRule> {
        let pat = pattern.trim();
        if pat.is_empty() {
            return Err(AppError::msg("过滤规则不能为空"));
        }
        if is_regex {
            let _ = regex::Regex::new(pat)?;
        }
        let conn = self.conn.lock();
        conn.execute(
            "INSERT INTO danmaku_filters(pattern, is_regex, enabled, note) VALUES(?1, ?2, 1, ?3)
             ON CONFLICT(pattern) DO UPDATE SET is_regex = excluded.is_regex, enabled = 1, note = excluded.note",
            params![pat, bool_to_i64(is_regex), note.trim()],
        )?;
        let row = conn.query_row(
            "SELECT id, pattern, is_regex, enabled, note FROM danmaku_filters WHERE pattern = ?1",
            params![pat],
            |r| {
                Ok(DanmakuFilterRule {
                    id: r.get(0)?,
                    pattern: r.get(1)?,
                    is_regex: r.get::<_, i64>(2)? != 0,
                    enabled: r.get::<_, i64>(3)? != 0,
                    note: r.get(4)?,
                })
            },
        )?;
        Ok(row)
    }

    pub fn toggle_danmaku_filter(&self, id: i64, enabled: bool) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute(
            "UPDATE danmaku_filters SET enabled = ?1 WHERE id = ?2",
            params![bool_to_i64(enabled), id],
        )?;
        Ok(())
    }

    pub fn delete_danmaku_filter(&self, id: i64) -> AppResult<()> {
        let conn = self.conn.lock();
        conn.execute("DELETE FROM danmaku_filters WHERE id = ?1", params![id])?;
        Ok(())
    }
}

// ─── Migrations ──────────────────────────────────────────────────────────────

fn read_user_version(conn: &Connection) -> AppResult<i32> {
    let ver: i32 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    Ok(ver)
}

fn table_columns(conn: &Connection, table: &str) -> AppResult<HashSet<String>> {
    let sql = format!("PRAGMA table_info({table})");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(1))?;
    let mut cols = HashSet::new();
    for row in rows {
        cols.insert(row?.to_ascii_lowercase());
    }
    Ok(cols)
}

fn add_column_if_missing(
    conn: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> AppResult<()> {
    let cols = table_columns(conn, table)?;
    if !cols.contains(&column.to_ascii_lowercase()) {
        let sql = format!("ALTER TABLE {table} ADD COLUMN {column} {definition}");
        conn.execute(&sql, [])?;
    }
    Ok(())
}

/// v1: Original 8 tables (idempotent for pre-migration databases with `user_version = 0`).
fn migrate_v1_initial_schema(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS play_records (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            share_url TEXT NOT NULL,
            passcode TEXT NOT NULL DEFAULT '',
            poster TEXT NOT NULL DEFAULT '',
            backdrop TEXT NOT NULL DEFAULT '',
            year TEXT NOT NULL DEFAULT '',
            tmdb_id INTEGER,
            media_type TEXT,
            episode_index INTEGER NOT NULL DEFAULT 0,
            episode_name TEXT NOT NULL DEFAULT '',
            total_episodes INTEGER NOT NULL DEFAULT 1,
            position_sec REAL NOT NULL DEFAULT 0,
            duration_sec REAL NOT NULL DEFAULT 0,
            quality TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_play_records_updated ON play_records(updated_at DESC);

        CREATE TABLE IF NOT EXISTS favorites (
            key TEXT PRIMARY KEY,
            item_type TEXT NOT NULL,
            title TEXT NOT NULL,
            poster TEXT NOT NULL DEFAULT '',
            year TEXT NOT NULL DEFAULT '',
            vote_average REAL NOT NULL DEFAULT 0,
            media_type TEXT,
            tmdb_id INTEGER,
            share_url TEXT,
            passcode TEXT,
            total_episodes INTEGER,
            added_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_favorites_added ON favorites(added_at DESC);

        CREATE TABLE IF NOT EXISTS search_history (
            keyword TEXT PRIMARY KEY,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS saved_quark_files (
            saved_fid TEXT PRIMARY KEY,
            share_id TEXT NOT NULL,
            share_file_fid TEXT NOT NULL,
            folder_fid TEXT NOT NULL,
            folder_path TEXT NOT NULL,
            file_name TEXT NOT NULL,
            file_size INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            last_played_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_saved_quark_lru ON saved_quark_files(last_played_at ASC);

        CREATE TABLE IF NOT EXISTS danmaku_cache (
            episode_id INTEGER PRIMARY KEY,
            payload TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS danmaku_memory (
            media_key TEXT PRIMARY KEY,
            anime_id INTEGER NOT NULL,
            anime_title TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS danmaku_filters (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            pattern TEXT NOT NULL UNIQUE,
            is_regex INTEGER NOT NULL DEFAULT 0,
            enabled INTEGER NOT NULL DEFAULT 1,
            note TEXT NOT NULL DEFAULT ''
        );
        "#,
    )?;
    Ok(())
}

/// v2 (T0.2): Generalize `play_records` & `favorites` for multi-source media, backfill legacy rows,
/// and create `skip_configs`, `episode_filter_configs`, `episode_title_corrections`, `global_kv`.
fn migrate_v2_phase0_generalization(conn: &Connection) -> AppResult<()> {
    // 1. Extend play_records
    add_column_if_missing(
        conn,
        "play_records",
        "source",
        "TEXT NOT NULL DEFAULT 'netdisk:quark'",
    )?;
    add_column_if_missing(
        conn,
        "play_records",
        "source_name",
        "TEXT NOT NULL DEFAULT '夸克网盘'",
    )?;
    add_column_if_missing(conn, "play_records", "origin", "TEXT NOT NULL DEFAULT 'vod'")?;
    add_column_if_missing(
        conn,
        "play_records",
        "search_title",
        "TEXT NOT NULL DEFAULT ''",
    )?;
    add_column_if_missing(
        conn,
        "play_records",
        "new_episodes",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    add_column_if_missing(
        conn,
        "play_records",
        "is_anime",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    add_column_if_missing(
        conn,
        "play_records",
        "is_duanju",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    add_column_if_missing(conn, "play_records", "line", "TEXT NOT NULL DEFAULT ''")?;
    add_column_if_missing(
        conn,
        "play_records",
        "episode_progress_json",
        "TEXT NOT NULL DEFAULT '{}'",
    )?;

    // Backfill legacy play_records metadata safely
    conn.execute_batch(
        r#"
        UPDATE play_records
        SET source = 'netdisk:quark'
        WHERE source = '' OR source IS NULL;

        UPDATE play_records
        SET source_name = '夸克网盘'
        WHERE source = 'netdisk:quark' AND (source_name = '' OR source_name IS NULL);

        UPDATE play_records
        SET search_title = title
        WHERE search_title = '';

        CREATE INDEX IF NOT EXISTS idx_play_records_source ON play_records(source, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_play_records_origin ON play_records(origin, updated_at DESC);
        "#,
    )?;

    // 2. Extend favorites
    add_column_if_missing(conn, "favorites", "source", "TEXT NOT NULL DEFAULT ''")?;
    add_column_if_missing(conn, "favorites", "source_name", "TEXT NOT NULL DEFAULT ''")?;
    add_column_if_missing(conn, "favorites", "origin", "TEXT NOT NULL DEFAULT 'vod'")?;
    add_column_if_missing(conn, "favorites", "search_title", "TEXT NOT NULL DEFAULT ''")?;
    add_column_if_missing(
        conn,
        "favorites",
        "is_completed",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    add_column_if_missing(
        conn,
        "favorites",
        "is_invalid",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    add_column_if_missing(conn, "favorites", "vod_remarks", "TEXT NOT NULL DEFAULT ''")?;

    // Backfill legacy quark & tmdb favorites
    conn.execute_batch(
        r#"
        UPDATE favorites
        SET source = CASE
            WHEN item_type = 'quark' THEN 'netdisk:quark'
            WHEN item_type = 'tmdb' THEN 'tmdb'
            ELSE item_type
        END
        WHERE source = '';

        UPDATE favorites
        SET source_name = CASE
            WHEN source = 'netdisk:quark' THEN '夸克网盘'
            WHEN source = 'tmdb' THEN 'TMDB'
            ELSE source
        END
        WHERE source_name = '';

        UPDATE favorites
        SET search_title = title
        WHERE search_title = '';

        CREATE INDEX IF NOT EXISTS idx_favorites_source ON favorites(source, added_at DESC);
        CREATE INDEX IF NOT EXISTS idx_favorites_origin ON favorites(origin, added_at DESC);
        "#,
    )?;

    // 3. New Phase 0 tables
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS skip_configs (
            key TEXT PRIMARY KEY,
            source TEXT NOT NULL DEFAULT '',
            item_id TEXT NOT NULL DEFAULT '',
            enable INTEGER NOT NULL DEFAULT 1,
            intro_time INTEGER NOT NULL DEFAULT 0,
            outro_time INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_skip_configs_source ON skip_configs(source);

        CREATE TABLE IF NOT EXISTS episode_filter_configs (
            key TEXT PRIMARY KEY,
            rules_json TEXT NOT NULL DEFAULT '[]',
            reverse_mode INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS episode_title_corrections (
            key TEXT PRIMARY KEY,
            titles_json TEXT NOT NULL DEFAULT '{}',
            source_hint TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS global_kv (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );
        "#,
    )?;
    Ok(())
}

/// v3 (Phase 1): Add `video_sources` (CMS acquisition sources) and `source_scripts` (SOURCE_SCRIPT.md registry).
fn migrate_v3_phase1_sources(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS video_sources (
            key TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            api TEXT NOT NULL,
            detail TEXT NOT NULL DEFAULT '',
            from_kind TEXT NOT NULL DEFAULT 'custom',
            disabled INTEGER NOT NULL DEFAULT 0,
            proxy_mode INTEGER NOT NULL DEFAULT 0,
            weight INTEGER NOT NULL DEFAULT 0,
            sort_order INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_video_sources_order ON video_sources(sort_order ASC, key ASC);
        CREATE INDEX IF NOT EXISTS idx_video_sources_disabled ON video_sources(disabled);

        CREATE TABLE IF NOT EXISTS source_scripts (
            id TEXT PRIMARY KEY,
            key TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            enabled INTEGER NOT NULL DEFAULT 1,
            version TEXT NOT NULL DEFAULT '',
            code TEXT NOT NULL,
            config_json TEXT NOT NULL DEFAULT '{}',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_source_scripts_enabled ON source_scripts(enabled, updated_at DESC);
        "#,
    )?;
    Ok(())
}

/// Phase 2 (T2.7): Persisted manual/scraped metadata corrections (`CorrectDialog`).
fn migrate_v4_phase2_metadata_corrections(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS metadata_corrections (
            key TEXT PRIMARY KEY,
            media_type TEXT NOT NULL DEFAULT 'movie',
            tmdb_id INTEGER,
            douban_id TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL DEFAULT '',
            original_title TEXT NOT NULL DEFAULT '',
            poster TEXT NOT NULL DEFAULT '',
            backdrop TEXT NOT NULL DEFAULT '',
            year TEXT NOT NULL DEFAULT '',
            overview TEXT NOT NULL DEFAULT '',
            rating REAL NOT NULL DEFAULT 0,
            season_number INTEGER,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_metadata_corrections_updated ON metadata_corrections(updated_at DESC);
        "#,
    )?;
    Ok(())
}

/// Phase 4 (T4.1, T4.13): Generic multi-netdisk temp transfer ledger & auto anime subscriptions.
fn migrate_v5_phase4_netdisk_and_subs(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS netdisk_saved_files (
            provider TEXT NOT NULL,
            saved_fid TEXT NOT NULL,
            share_id TEXT NOT NULL,
            orig_fid TEXT NOT NULL,
            file_name TEXT NOT NULL DEFAULT '',
            size INTEGER NOT NULL DEFAULT 0,
            folder_fid TEXT NOT NULL DEFAULT '',
            last_accessed_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (provider, saved_fid)
        );
        CREATE INDEX IF NOT EXISTS idx_netdisk_saved_lookup ON netdisk_saved_files(provider, share_id, orig_fid);
        CREATE INDEX IF NOT EXISTS idx_netdisk_saved_lru ON netdisk_saved_files(provider, last_accessed_at ASC);

        CREATE TABLE IF NOT EXISTS anime_subscriptions (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            rss_url TEXT NOT NULL DEFAULT '',
            search_keyword TEXT NOT NULL DEFAULT '',
            source_site TEXT NOT NULL DEFAULT 'mikan',
            filter_expr TEXT NOT NULL DEFAULT '',
            exclude_expr TEXT NOT NULL DEFAULT '',
            episode_regex TEXT NOT NULL DEFAULT '',
            one_per_episode INTEGER NOT NULL DEFAULT 1,
            refill_missing_episodes INTEGER NOT NULL DEFAULT 0,
            save_dir TEXT NOT NULL DEFAULT '',
            downloader TEXT NOT NULL DEFAULT '',
            enabled INTEGER NOT NULL DEFAULT 1,
            poster TEXT NOT NULL DEFAULT '',
            bangumi_id INTEGER,
            tmdb_id INTEGER,
            last_check_at INTEGER,
            last_status TEXT NOT NULL DEFAULT 'idle',
            last_message TEXT NOT NULL DEFAULT '',
            downloaded_count INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS anime_downloaded_episodes (
            sub_id TEXT NOT NULL,
            item_key TEXT NOT NULL,
            episode_num TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL DEFAULT '',
            magnet TEXT NOT NULL DEFAULT '',
            downloaded_at INTEGER NOT NULL,
            PRIMARY KEY (sub_id, item_key)
        );
        "#,
    )?;
    Ok(())
}

/// Phase 5 (T5.1 ~ T5.5): IPTV live sources, parsed channel cache, XMLTV EPG cache, WebLive rooms.
fn migrate_v6_phase5_live(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS iptv_sources (
            key TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            url TEXT NOT NULL DEFAULT '',
            epg_url TEXT NOT NULL DEFAULT '',
            ua TEXT NOT NULL DEFAULT '',
            proxy_mode TEXT NOT NULL DEFAULT 'm3u8-only',
            allow_http INTEGER NOT NULL DEFAULT 1,
            cf_enhance INTEGER NOT NULL DEFAULT 0,
            enabled INTEGER NOT NULL DEFAULT 1,
            origin_from TEXT NOT NULL DEFAULT 'custom',
            channel_count INTEGER NOT NULL DEFAULT 0,
            tvbox_channels_json TEXT,
            last_refresh_at INTEGER,
            last_error TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS iptv_channels_cache (
            source_key TEXT PRIMARY KEY,
            json TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS epg_cache (
            epg_url TEXT PRIMARY KEY,
            json TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS web_live_sources (
            id TEXT PRIMARY KEY,
            platform TEXT NOT NULL,
            room_id TEXT NOT NULL,
            name TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT '默认',
            avatar TEXT NOT NULL DEFAULT '',
            enabled INTEGER NOT NULL DEFAULT 1,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_web_live_platform ON web_live_sources(platform, sort_order);
        "#,
    )?;
    Ok(())
}

/// Phase 6 (T6.1 ~ T6.4): Offline download tasks persistence & resume metadata.
fn migrate_v7_phase6_downloads(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS download_tasks (
            id TEXT PRIMARY KEY,
            task_type TEXT NOT NULL DEFAULT 'm3u8',
            session_id TEXT NOT NULL DEFAULT '',
            source_key TEXT NOT NULL DEFAULT '',
            source_name TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL,
            episode_index INTEGER NOT NULL DEFAULT 0,
            episode_name TEXT NOT NULL DEFAULT '',
            poster TEXT NOT NULL DEFAULT '',
            url TEXT NOT NULL,
            headers_json TEXT NOT NULL DEFAULT '',
            output_path TEXT NOT NULL DEFAULT '',
            temp_dir TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'queued',
            progress REAL NOT NULL DEFAULT 0,
            downloaded_bytes INTEGER NOT NULL DEFAULT 0,
            total_bytes INTEGER NOT NULL DEFAULT 0,
            downloaded_segments INTEGER NOT NULL DEFAULT 0,
            total_segments INTEGER NOT NULL DEFAULT 0,
            speed_bps INTEGER NOT NULL DEFAULT 0,
            error_message TEXT NOT NULL DEFAULT '',
            remux_mp4 INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_download_session_ep ON download_tasks(session_id, episode_index, status);
        CREATE INDEX IF NOT EXISTS idx_download_status ON download_tasks(status, created_at DESC);
        "#,
    )?;
    Ok(())
}

/// Phase 7 (T7.2): In-app persistent notification center.
fn migrate_v8_phase7_notifications(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS notifications (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL DEFAULT 'system',
            title TEXT NOT NULL,
            content TEXT NOT NULL DEFAULT '',
            link_json TEXT NOT NULL DEFAULT '',
            is_read INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(is_read, created_at DESC);
        "#,
    )?;
    Ok(())
}

/// v9: Consolidate `saved_quark_files` into `netdisk_saved_files` (`provider = 'quark'`)
/// with `folder_path` preservation, and drop legacy unused tables (`saved_quark_files`,
/// `anime_subscriptions`, `anime_downloaded_episodes`).
fn migrate_v9_consolidate_netdisk_ledger(conn: &Connection) -> AppResult<()> {
    add_column_if_missing(
        conn,
        "netdisk_saved_files",
        "folder_path",
        "TEXT NOT NULL DEFAULT ''",
    )?;

    let has_legacy_quark: bool = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'saved_quark_files' LIMIT 1",
            [],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);

    if has_legacy_quark {
        conn.execute_batch(
            r#"
            INSERT INTO netdisk_saved_files (
                provider, saved_fid, share_id, orig_fid, file_name, size,
                folder_fid, folder_path, last_accessed_at, created_at
            )
            SELECT
                'quark', saved_fid, share_id, share_file_fid, file_name, file_size,
                folder_fid, folder_path, last_played_at, created_at
            FROM saved_quark_files
            WHERE true
            ON CONFLICT(provider, saved_fid) DO UPDATE SET
                file_name = CASE WHEN excluded.file_name != '' THEN excluded.file_name ELSE netdisk_saved_files.file_name END,
                size = CASE WHEN excluded.size > 0 THEN excluded.size ELSE netdisk_saved_files.size END,
                folder_fid = CASE WHEN excluded.folder_fid != '' THEN excluded.folder_fid ELSE netdisk_saved_files.folder_fid END,
                folder_path = CASE WHEN excluded.folder_path != '' THEN excluded.folder_path ELSE netdisk_saved_files.folder_path END,
                last_accessed_at = MAX(netdisk_saved_files.last_accessed_at, excluded.last_accessed_at);
            "#,
        )?;
    }

    conn.execute_batch(
        r#"
        DROP INDEX IF EXISTS idx_saved_quark_lru;
        DROP TABLE IF EXISTS saved_quark_files;
        DROP TABLE IF EXISTS anime_downloaded_episodes;
        DROP TABLE IF EXISTS anime_subscriptions;
        "#,
    )?;
    Ok(())
}

fn map_netdisk_saved_file_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<NetdiskSavedFileRecord> {
    Ok(NetdiskSavedFileRecord {
        provider: r.get(0)?,
        saved_fid: r.get(1)?,
        share_id: r.get(2)?,
        orig_fid: r.get(3)?,
        file_name: r.get(4)?,
        size: r.get::<_, i64>(5)?.max(0) as u64,
        folder_fid: r.get(6)?,
        folder_path: r.get(7)?,
        last_accessed_at: r.get(8)?,
        created_at: r.get(9)?,
    })
}

fn map_download_task_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<DownloadTaskRecord> {
    Ok(DownloadTaskRecord {
        id: r.get(0)?,
        task_type: r.get(1)?,
        session_id: r.get(2)?,
        source_key: r.get(3)?,
        source_name: r.get(4)?,
        title: r.get(5)?,
        episode_index: r.get::<_, i64>(6)?.max(0) as usize,
        episode_name: r.get(7)?,
        poster: r.get(8)?,
        url: r.get(9)?,
        headers_json: r.get(10)?,
        output_path: r.get(11)?,
        temp_dir: r.get(12)?,
        status: r.get(13)?,
        progress: r.get(14)?,
        downloaded_bytes: r.get::<_, i64>(15)?.max(0) as u64,
        total_bytes: r.get::<_, i64>(16)?.max(0) as u64,
        downloaded_segments: r.get::<_, i64>(17)?.max(0) as usize,
        total_segments: r.get::<_, i64>(18)?.max(0) as usize,
        speed_bps: r.get::<_, i64>(19)?.max(0) as u64,
        error_message: r.get(20)?,
        remux_mp4: r.get::<_, i64>(21)? != 0,
        created_at: r.get(22)?,
        updated_at: r.get(23)?,
    })
}

fn map_metadata_correction_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<MetadataCorrection> {
    Ok(MetadataCorrection {
        key: r.get(0)?,
        media_type: r.get(1)?,
        tmdb_id: r.get(2)?,
        douban_id: r.get(3)?,
        title: r.get(4)?,
        original_title: r.get(5)?,
        poster: r.get(6)?,
        backdrop: r.get(7)?,
        year: r.get(8)?,
        overview: r.get(9)?,
        rating: r.get(10)?,
        season_number: r.get(11)?,
        updated_at: r.get(12)?,
    })
}

// ─── Row Mappers & Normalization Helpers ─────────────────────────────────────

fn bool_to_i64(b: bool) -> i64 {
    if b {
        1
    } else {
        0
    }
}

fn normalize_origin(origin: &str) -> String {
    if origin.eq_ignore_ascii_case("live") {
        "live".to_string()
    } else {
        "vod".to_string()
    }
}

fn normalize_record_source(source: &str, share_url: &str) -> String {
    let trimmed = source.trim();
    if !trimmed.is_empty() {
        return trimmed.to_string();
    }
    let lower = share_url.to_ascii_lowercase();
    if lower.is_empty() || lower.contains("pan.quark.cn") || lower.contains("pan.qoark.cn") {
        "netdisk:quark".to_string()
    } else if lower.starts_with("http://") || lower.starts_with("https://") {
        "direct".to_string()
    } else {
        "local".to_string()
    }
}

fn normalize_favorite_source(source: &str, item_type: &str) -> String {
    let trimmed = source.trim();
    if !trimmed.is_empty() {
        return trimmed.to_string();
    }
    match item_type.trim() {
        "quark" => "netdisk:quark".to_string(),
        "tmdb" => "tmdb".to_string(),
        other => other.to_string(),
    }
}

fn normalize_source_name(name: &str, source: &str) -> String {
    let trimmed = name.trim();
    if !trimmed.is_empty() {
        return trimmed.to_string();
    }
    match source {
        "netdisk:quark" => "夸克网盘".to_string(),
        "tmdb" => "TMDB".to_string(),
        "direct" => "直链播放".to_string(),
        "local" => "本地文件".to_string(),
        "live" => "电视直播".to_string(),
        "weblive" => "网络直播".to_string(),
        other => other.to_string(),
    }
}

fn map_video_source_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<VideoSourceConfig> {
    Ok(VideoSourceConfig {
        key: r.get(0)?,
        name: r.get(1)?,
        api: r.get(2)?,
        detail: r.get(3)?,
        from: r.get(4)?,
        disabled: r.get::<_, i64>(5)? != 0,
        proxy_mode: r.get::<_, i64>(6)? != 0,
        weight: r.get(7)?,
        sort_order: r.get(8)?,
        updated_at: r.get(9)?,
    })
}

fn map_source_script_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<SourceScriptRecord> {
    Ok(SourceScriptRecord {
        id: r.get(0)?,
        key: r.get(1)?,
        name: r.get(2)?,
        description: r.get(3)?,
        enabled: r.get::<_, i64>(4)? != 0,
        version: r.get(5)?,
        code: r.get(6)?,
        config_json: r.get(7)?,
        created_at: r.get(8)?,
        updated_at: r.get(9)?,
        hooks: Vec::new(),
    })
}

fn map_play_record_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<PlayRecord> {
    Ok(PlayRecord {
        id: r.get(0)?,
        title: r.get(1)?,
        share_url: r.get(2)?,
        passcode: r.get(3)?,
        poster: r.get(4)?,
        backdrop: r.get(5)?,
        year: r.get(6)?,
        tmdb_id: r.get(7)?,
        media_type: r.get(8)?,
        episode_index: r.get::<_, i64>(9)?.max(0) as usize,
        episode_name: r.get(10)?,
        total_episodes: r.get::<_, i64>(11)?.max(1) as usize,
        position_sec: r.get(12)?,
        duration_sec: r.get(13)?,
        quality: r.get(14)?,
        updated_at: r.get(15)?,
        source: r.get(16)?,
        source_name: r.get(17)?,
        origin: r.get(18)?,
        search_title: r.get(19)?,
        new_episodes: r.get::<_, i64>(20)?.max(0) as usize,
        is_anime: r.get::<_, i64>(21)? != 0,
        is_duanju: r.get::<_, i64>(22)? != 0,
        line: r.get(23)?,
        episode_progress_json: r.get(24)?,
    })
}

fn map_favorite_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<FavoriteItem> {
    Ok(FavoriteItem {
        key: r.get(0)?,
        item_type: r.get(1)?,
        title: r.get(2)?,
        poster: r.get(3)?,
        year: r.get(4)?,
        vote_average: r.get(5)?,
        media_type: r.get(6)?,
        tmdb_id: r.get(7)?,
        share_url: r.get(8)?,
        passcode: r.get(9)?,
        total_episodes: r.get::<_, Option<i64>>(10)?.map(|n| n.max(0) as usize),
        added_at: r.get(11)?,
        source: r.get(12)?,
        source_name: r.get(13)?,
        origin: r.get(14)?,
        search_title: r.get(15)?,
        is_completed: r.get::<_, i64>(16)? != 0,
        is_invalid: r.get::<_, i64>(17)? != 0,
        vod_remarks: r.get(18)?,
    })
}

fn map_skip_config_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<SkipConfig> {
    Ok(SkipConfig {
        key: r.get(0)?,
        source: r.get(1)?,
        item_id: r.get(2)?,
        enable: r.get::<_, i64>(3)? != 0,
        intro_time: r.get(4)?,
        outro_time: r.get(5)?,
        updated_at: r.get(6)?,
    })
}

fn deserialize_settings_non_destructive(json_str: &str) -> AppSettings {
    match serde_json::from_str::<AppSettings>(json_str) {
        Ok(parsed) => parsed,
        Err(err) => {
            warn!("[db] AppSettings JSON had incompatible field(s) ({err}); recovering valid fields");
            let Ok(patch) = serde_json::from_str::<serde_json::Value>(json_str) else {
                warn!("[db] AppSettings JSON syntax unrecoverable; falling back to defaults");
                return AppSettings::default();
            };
            deserialize_settings_value_non_destructive(&patch).0
        }
    }
}

/// Recover all valid `AppSettings` fields and valid array items from a JSON object,
/// returning `(recovered_settings, had_schema_warnings)`.
pub(crate) fn deserialize_settings_value_non_destructive(
    patch: &serde_json::Value,
) -> (AppSettings, bool) {
    if let Ok(parsed) = serde_json::from_value::<AppSettings>(patch.clone()) {
        return (parsed, false);
    }
    let Ok(mut base) = serde_json::to_value(AppSettings::default()) else {
        return (AppSettings::default(), true);
    };
    let mut path = Vec::new();
    merge_json_validated(&mut base, &mut path, patch);
    (serde_json::from_value(base).unwrap_or_default(), true)
}

fn json_value_at_mut<'a>(
    mut cur: &'a mut serde_json::Value,
    path: &[String],
) -> Option<&'a mut serde_json::Value> {
    for key in path {
        cur = cur.as_object_mut()?.get_mut(key)?;
    }
    Some(cur)
}

fn merge_json_validated(
    base_root: &mut serde_json::Value,
    path: &mut Vec<String>,
    patch: &serde_json::Value,
) {
    use serde_json::Value;
    let Some(patch_obj) = patch.as_object() else {
        return;
    };
    let existing_keys: Vec<(String, bool, bool)> =
        match json_value_at_mut(base_root, path).and_then(Value::as_object_mut) {
            Some(dst) => dst
                .iter()
                .map(|(k, v)| (k.clone(), v.is_object(), v.is_array()))
                .collect(),
            None => return,
        };

    for (key, dst_is_obj, dst_is_arr) in existing_keys {
        let Some(src_val) = patch_obj.get(&key) else {
            continue;
        };
        path.push(key);
        if dst_is_obj && src_val.is_object() {
            merge_json_validated(base_root, path, src_val);
        } else if dst_is_arr {
            if let Some(items) = src_val.as_array() {
                let prev = json_value_at_mut(base_root, path)
                    .cloned()
                    .unwrap_or(Value::Null);
                if let Some(slot) = json_value_at_mut(base_root, path) {
                    *slot = Value::Array(items.clone());
                }
                if serde_json::from_value::<AppSettings>(base_root.clone()).is_err() {
                    if let Some(slot) = json_value_at_mut(base_root, path) {
                        *slot = Value::Array(Vec::new());
                    }
                    if serde_json::from_value::<AppSettings>(base_root.clone()).is_err() {
                        if let Some(slot) = json_value_at_mut(base_root, path) {
                            *slot = prev;
                        }
                    } else {
                        for item in items {
                            if let Some(Value::Array(arr)) = json_value_at_mut(base_root, path) {
                                arr.push(item.clone());
                            }
                            if serde_json::from_value::<AppSettings>(base_root.clone()).is_err() {
                                if let Some(Value::Array(arr)) = json_value_at_mut(base_root, path)
                                {
                                    arr.pop();
                                }
                            }
                        }
                    }
                }
            }
        } else {
            let prev = json_value_at_mut(base_root, path)
                .cloned()
                .unwrap_or(Value::Null);
            if let Some(slot) = json_value_at_mut(base_root, path) {
                *slot = src_val.clone();
            }
            if serde_json::from_value::<AppSettings>(base_root.clone()).is_err() {
                if let Some(slot) = json_value_at_mut(base_root, path) {
                    *slot = prev;
                }
            }
        }
        path.pop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn settings_and_danmaku_filters_roundtrip() {
        let db = Database::open_in_memory().unwrap();
        assert_eq!(db.schema_version().unwrap(), CURRENT_SCHEMA_VERSION);

        let mut s = db.load_settings().unwrap();
        assert_eq!(s.quark.play_mode, "direct_first");
        assert_eq!(s.site.site_name, "PrismPlay");
        s.quark.concurrency = 8;
        s.tmdb.api_key = "k1,k2".into();
        s.site.nav_features.live = true;
        db.save_settings(&s).unwrap();
        let loaded = db.load_settings().unwrap();
        assert_eq!(loaded.quark.concurrency, 8);
        assert_eq!(loaded.tmdb.api_key, "k1,k2");
        assert!(loaded.site.nav_features.live);

        let rule = db.add_danmaku_filter(r"剧透\d+", true, "test").unwrap();
        assert!(rule.is_regex);
        assert_eq!(db.list_danmaku_filters().unwrap().len(), 1);
        db.toggle_danmaku_filter(rule.id, false).unwrap();
        assert!(!db.list_danmaku_filters().unwrap()[0].enabled);
        db.delete_danmaku_filter(rule.id).unwrap();
        assert!(db.list_danmaku_filters().unwrap().is_empty());
    }

    #[test]
    fn migrates_legacy_v0_database_without_data_loss() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("legacy.db");

        // Build a pre-migration v0 database with the exact original 8 tables and rows
        {
            let conn = Connection::open(&db_path).unwrap();
            assert_eq!(read_user_version(&conn).unwrap(), 0);
            migrate_v1_initial_schema(&conn).unwrap();
            conn.execute(
                "INSERT INTO app_settings(key, value, updated_at) VALUES('main', ?1, 100)",
                params![r#"{"theme":"light","quark":{"cookie":"__puus=abc","concurrency":4}}"#],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO play_records(
                    id, title, share_url, passcode, poster, backdrop, year, tmdb_id, media_type,
                    episode_index, episode_name, total_episodes, position_sec, duration_sec, quality, updated_at
                ) VALUES('q_sess_1', '流浪地球2', 'https://pan.quark.cn/s/abc123', '8888', '/p.jpg', '/b.jpg', '2023', 842675, 'movie', 0, '4K REMUX', 1, 1234.5, 10380.0, '原画', 1700000000)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO favorites(key, item_type, title, poster, year, vote_average, media_type, tmdb_id, share_url, passcode, total_episodes, added_at)
                 VALUES('quark:q_sess_1', 'quark', '流浪地球2', '/p.jpg', '2023', 8.1, 'movie', 842675, 'https://pan.quark.cn/s/abc123', '8888', 1, 1700000001)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO favorites(key, item_type, title, poster, year, vote_average, media_type, tmdb_id, share_url, passcode, total_episodes, added_at)
                 VALUES('tmdb:tv:1399', 'tmdb', '权力的游戏', '/got.jpg', '2011', 8.4, 'tv', 1399, NULL, NULL, 73, 1700000002)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO search_history(keyword, updated_at) VALUES('沙丘', 1700000000)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO saved_quark_files(saved_fid, share_id, share_file_fid, folder_fid, folder_path, file_name, file_size, created_at, last_played_at)
                 VALUES('fid_1', 'abc123', 'sfid_1', 'dir_1', '/MoonTV_Temp', 'movie.mkv', 4096, 100, 200)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO danmaku_memory(media_key, anime_id, anime_title, updated_at) VALUES('q_sess_1', 99, '流浪地球2', 100)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO danmaku_filters(pattern, is_regex, enabled, note) VALUES('广告', 0, 1, 'legacy')",
                [],
            )
            .unwrap();
        }

        // Open via Database::open -> should migrate v0 -> v1 -> v2 losslessly
        let db = Database::open(&db_path).unwrap();
        assert_eq!(db.schema_version().unwrap(), CURRENT_SCHEMA_VERSION);

        let settings = db.load_settings().unwrap();
        assert_eq!(settings.theme, "light");
        assert_eq!(settings.quark.cookie, "__puus=abc");
        assert_eq!(settings.quark.concurrency, 4);
        assert_eq!(settings.site.site_name, "PrismPlay");

        let records = db.list_play_records(10).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].id, "q_sess_1");
        assert_eq!(records[0].source, "netdisk:quark");
        assert_eq!(records[0].source_name, "夸克网盘");
        assert_eq!(records[0].origin, "vod");
        assert_eq!(records[0].search_title, "流浪地球2");
        assert_eq!(records[0].episode_progress_json, "{}");
        assert!((records[0].position_sec - 1234.5).abs() < 0.01);

        let favs = db.list_favorites().unwrap();
        assert_eq!(favs.len(), 2);
        let q_fav = favs.iter().find(|f| f.key == "quark:q_sess_1").unwrap();
        assert_eq!(q_fav.source, "netdisk:quark");
        assert_eq!(q_fav.source_name, "夸克网盘");
        assert_eq!(q_fav.search_title, "流浪地球2");
        let t_fav = favs.iter().find(|f| f.key == "tmdb:tv:1399").unwrap();
        assert_eq!(t_fav.source, "tmdb");
        assert_eq!(t_fav.source_name, "TMDB");

        assert_eq!(db.list_search_history().unwrap(), vec!["沙丘"]);
        let quark_saved = db.list_netdisk_saved_files(Some("quark")).unwrap();
        assert_eq!(quark_saved.len(), 1);
        assert_eq!(quark_saved[0].saved_fid, "fid_1");
        assert_eq!(quark_saved[0].orig_fid, "sfid_1");
        assert_eq!(quark_saved[0].folder_path, "/MoonTV_Temp");
        assert_eq!(quark_saved[0].size, 4096);
        assert_eq!(quark_saved[0].last_accessed_at, 200);
        {
            let conn = db.conn.lock();
            for dropped in [
                "saved_quark_files",
                "anime_subscriptions",
                "anime_downloaded_episodes",
            ] {
                let exists: Option<i64> = conn
                    .query_row(
                        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
                        params![dropped],
                        |r| r.get(0),
                    )
                    .optional()
                    .unwrap();
                assert!(exists.is_none(), "table {dropped} should be dropped in v9");
            }
        }
        assert_eq!(db.get_danmaku_memory("q_sess_1").unwrap().unwrap().anime_id, 99);
        assert_eq!(db.list_danmaku_filters().unwrap().len(), 1);

        // Re-opening is completely idempotent
        drop(db);
        let db2 = Database::open(&db_path).unwrap();
        assert_eq!(db2.schema_version().unwrap(), CURRENT_SCHEMA_VERSION);
        assert_eq!(db2.list_play_records(10).unwrap().len(), 1);
    }

    #[test]
    fn rejects_database_with_newer_schema_version() {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "user_version", CURRENT_SCHEMA_VERSION + 5)
            .unwrap();
        let err = Database::from_connection_for_test(conn).err().unwrap();
        assert!(err.to_string().contains("高于当前客户端支持版本"));
    }

    #[test]
    fn extended_play_records_and_favorites_crud() {
        let db = Database::open_in_memory().unwrap();

        let rec = PlayRecord {
            id: "tvbox_site+12345".into(),
            title: "葬送的芙莉莲".into(),
            share_url: "https://cdn.example.com/ep5.m3u8".into(),
            passcode: String::new(),
            poster: "https://img.example.com/poster.jpg".into(),
            backdrop: String::new(),
            year: "2023".into(),
            tmdb_id: Some(209867),
            media_type: Some("tv".into()),
            episode_index: 4,
            episode_name: "第5集".into(),
            total_episodes: 28,
            position_sec: 420.0,
            duration_sec: 1440.0,
            quality: "1080P".into(),
            updated_at: 1700001000,
            source: "tvbox:site1".into(),
            source_name: "TVBox 主线".into(),
            origin: "vod".into(),
            search_title: "芙莉莲".into(),
            new_episodes: 2,
            is_anime: true,
            is_duanju: false,
            line: "线路B".into(),
            episode_progress_json: r#"{"4":{"positionSec":420,"durationSec":1440}}"#.into(),
        };
        db.upsert_play_record(&rec).unwrap();

        let fetched = db.get_play_record(&rec.id).unwrap().unwrap();
        assert_eq!(fetched.source, "tvbox:site1");
        assert_eq!(fetched.source_name, "TVBox 主线");
        assert_eq!(fetched.search_title, "芙莉莲");
        assert_eq!(fetched.new_episodes, 2);
        assert!(fetched.is_anime);
        assert!(!fetched.is_duanju);
        assert_eq!(fetched.line, "线路B");
        assert!(fetched.episode_progress_json.contains("420"));

        // Deserializing legacy JSON without new columns still works seamlessly
        let legacy_json = r#"{
            "id": "legacy_rec",
            "title": "老记录",
            "shareUrl": "https://pan.quark.cn/s/xyz",
            "passcode": "",
            "poster": "",
            "backdrop": "",
            "year": "2024",
            "episodeIndex": 0,
            "episodeName": "E01",
            "totalEpisodes": 12,
            "positionSec": 60.0,
            "durationSec": 2400.0,
            "quality": "原画",
            "updatedAt": 1700002000
        }"#;
        let legacy_rec: PlayRecord = serde_json::from_str(legacy_json).unwrap();
        db.upsert_play_record(&legacy_rec).unwrap();
        let legacy_loaded = db.get_play_record("legacy_rec").unwrap().unwrap();
        assert_eq!(legacy_loaded.source, "netdisk:quark");
        assert_eq!(legacy_loaded.source_name, "夸克网盘");
        assert_eq!(legacy_loaded.origin, "vod");

        // Cleanup keeps most recent N records
        let cleaned = db.cleanup_old_play_records(1).unwrap();
        assert_eq!(cleaned, 1);
        assert!(db.get_play_record("legacy_rec").unwrap().is_some());
        assert!(db.get_play_record(&rec.id).unwrap().is_none());

        // Extended favorites CRUD
        let fav = FavoriteItem {
            key: "cms1+999".into(),
            item_type: "cms".into(),
            title: "测试短剧".into(),
            poster: "https://img.example.com/a.jpg".into(),
            year: "2026".into(),
            vote_average: 7.8,
            media_type: Some("tv".into()),
            tmdb_id: None,
            share_url: None,
            passcode: None,
            total_episodes: Some(60),
            added_at: 1700003000,
            source: "cms:cms1".into(),
            source_name: "采集源1".into(),
            origin: "vod".into(),
            search_title: "测试短剧".into(),
            is_completed: true,
            is_invalid: false,
            vod_remarks: "全60集".into(),
        };
        db.upsert_favorite(&fav).unwrap();
        let got = db.get_favorite("cms1+999").unwrap().unwrap();
        assert!(got.is_completed);
        assert!(!got.is_invalid);
        assert_eq!(got.vod_remarks, "全60集");
        assert_eq!(got.source_name, "采集源1");

        // Mark invalid and update
        let mut fav2 = got;
        fav2.is_invalid = true;
        db.upsert_favorite(&fav2).unwrap();
        assert!(db.get_favorite("cms1+999").unwrap().unwrap().is_invalid);
    }

    #[test]
    fn phase0_auxiliary_tables_crud() {
        let db = Database::open_in_memory().unwrap();

        // skip_configs
        let saved_skip = db
            .save_skip_config(&SkipConfig {
                key: "cms1+42".into(),
                source: String::new(),
                item_id: String::new(),
                enable: true,
                intro_time: 90,
                outro_time: 105,
                updated_at: 0,
            })
            .unwrap();
        assert_eq!(saved_skip.source, "cms1");
        assert_eq!(saved_skip.item_id, "42");
        assert_eq!(db.get_skip_config("cms1+42").unwrap().unwrap().intro_time, 90);
        assert_eq!(db.list_skip_configs().unwrap().len(), 1);
        db.delete_skip_config("cms1+42").unwrap();
        assert!(db.get_skip_config("cms1+42").unwrap().is_none());

        // episode_filter_configs
        let filter_cfg = EpisodeFilterConfig {
            key: "global".into(),
            rules: vec![
                EpisodeFilterRule {
                    id: "r1".into(),
                    keyword: "预告".into(),
                    rule_type: "normal".into(),
                    enabled: true,
                },
                EpisodeFilterRule {
                    id: "r2".into(),
                    keyword: r"^(PV|CM)\d*$".into(),
                    rule_type: "regex".into(),
                    enabled: true,
                },
            ],
            reverse_mode: false,
            updated_at: 0,
        };
        db.save_episode_filter_config(&filter_cfg).unwrap();
        let got_filter = db.get_episode_filter_config("global").unwrap().unwrap();
        assert_eq!(got_filter.rules.len(), 2);
        assert!(!got_filter.reverse_mode);
        db.delete_episode_filter_config("global").unwrap();
        assert!(db.get_episode_filter_config("global").unwrap().is_none());

        // episode_title_corrections
        let mut titles = HashMap::new();
        titles.insert("0".into(), "冒险的终点".into());
        titles.insert("1".into(), "就算不是魔法也没关系".into());
        db.save_episode_title_correction(&EpisodeTitleCorrection {
            key: "cms1+42".into(),
            titles,
            source_hint: "tmdb".into(),
            updated_at: 0,
        })
        .unwrap();
        let got_corr = db.get_episode_title_correction("cms1+42").unwrap().unwrap();
        assert_eq!(got_corr.titles.get("0").map(String::as_str), Some("冒险的终点"));
        assert_eq!(got_corr.source_hint, "tmdb");
        db.delete_episode_title_correction("cms1+42").unwrap();
        assert!(db.get_episode_title_correction("cms1+42").unwrap().is_none());

        // global_kv
        db.set_global_kv("scheduler:task:a", r#"{"enabled":true}"#).unwrap();
        db.set_global_kv("scheduler:task:b", r#"{"enabled":false}"#).unwrap();
        db.set_global_kv("other:key_1", "hello").unwrap();
        assert_eq!(
            db.get_global_kv("other:key_1").unwrap().as_deref(),
            Some("hello")
        );
        let prefixed = db.list_global_kv_prefix("scheduler:task:").unwrap();
        assert_eq!(prefixed.len(), 2);
        db.delete_global_kv("other:key_1").unwrap();
        assert!(db.get_global_kv("other:key_1").unwrap().is_none());

        let info = db.info().unwrap();
        assert_eq!(info.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(info.global_kv_count, 2);
    }

    #[test]
    fn phase1_video_sources_and_scripts_crud() {
        let db = Database::open_in_memory().unwrap();
        assert_eq!(db.schema_version().unwrap(), CURRENT_SCHEMA_VERSION);

        let s1 = db
            .upsert_video_source(&VideoSourceConfig {
                key: "demo_a".into(),
                name: "源 A".into(),
                api: "https://a.example.com/api.php/provide/vod/".into(),
                detail: String::new(),
                from: "custom".into(),
                disabled: false,
                proxy_mode: false,
                weight: 80,
                sort_order: 0,
                updated_at: 0,
            })
            .unwrap();
        assert_eq!(s1.api, "https://a.example.com/api.php/provide/vod");
        assert_eq!(s1.weight, 80);

        db.upsert_video_source(&VideoSourceConfig {
            key: "demo_b".into(),
            name: "源 B".into(),
            api: "https://b.example.com/api.php/provide/vod".into(),
            detail: "https://b.example.com".into(),
            from: "config".into(),
            disabled: false,
            proxy_mode: true,
            weight: 120, // clamped to 100
            sort_order: 0,
            updated_at: 0,
        })
        .unwrap();
        assert_eq!(db.get_video_source("demo_b").unwrap().unwrap().weight, 100);

        db.apply_video_sources_order(&["tvbox:x".into(), "demo_b".into(), "demo_a".into()])
            .unwrap();
        let ordered = db.list_video_sources().unwrap();
        assert_eq!(ordered[0].key, "demo_b");
        assert_eq!(ordered[1].key, "demo_a");

        assert_eq!(db.set_video_sources_disabled(&["demo_a".into()], true).unwrap(), 1);
        assert!(db.get_video_source("demo_a").unwrap().unwrap().disabled);
        assert!(db.delete_video_source("demo_a").unwrap());
        assert_eq!(db.list_video_sources().unwrap().len(), 1);

        // Source scripts
        let saved = db
            .save_source_script(&SourceScriptRecord {
                key: "my_script".into(),
                name: "测试脚本".into(),
                description: "desc".into(),
                enabled: true,
                code: "return { meta: { name: 'x' } };".into(),
                config_json: r#"{"token":"abc"}"#.into(),
                ..Default::default()
            })
            .unwrap();
        assert!(!saved.id.is_empty());
        assert_eq!(db.get_source_script_by_key("my_script").unwrap().unwrap().name, "测试脚本");

        let toggled = db.toggle_source_script(&saved.id).unwrap();
        assert!(!toggled.enabled);
        assert_eq!(db.delete_source_script(&saved.id).unwrap().as_deref(), Some("my_script"));
    }

    #[test]
    fn phase2_metadata_corrections_crud() {
        let db = Database::open_in_memory().unwrap();
        assert_eq!(db.schema_version().unwrap(), CURRENT_SCHEMA_VERSION);

        let corr = MetadataCorrection {
            key: "title:庆余年".into(),
            media_type: "tv".into(),
            tmdb_id: Some(95603),
            douban_id: "25853071".into(),
            title: "庆余年".into(),
            original_title: "Joy of Life".into(),
            poster: "/poster.jpg".into(),
            backdrop: "/bg.jpg".into(),
            year: "2019".into(),
            overview: "范闲成长史".into(),
            rating: 8.0,
            season_number: Some(2),
            updated_at: 0,
        };
        db.save_metadata_correction(&corr).unwrap();
        let got = db.get_metadata_correction("title:庆余年").unwrap().unwrap();
        assert_eq!(got.tmdb_id, Some(95603));
        assert_eq!(got.douban_id, "25853071");
        assert_eq!(got.season_number, Some(2));
        assert!(got.updated_at > 0);
        assert_eq!(db.list_metadata_corrections().unwrap().len(), 1);

        db.delete_metadata_correction("title:庆余年").unwrap();
        assert!(db.get_metadata_correction("title:庆余年").unwrap().is_none());
    }

    #[test]
    fn load_settings_recovers_valid_fields_from_partially_corrupt_json_and_savepoint_rolls_back() {
        let db = Database::open_in_memory().unwrap();
        {
            let conn = db.conn.lock();
            conn.execute(
                "INSERT INTO app_settings(key, value, updated_at) VALUES('main', ?1, 100)",
                params![r#"{
                    "theme": "light",
                    "quark": { "cookie": "__puus=my_secret_cookie", "maxTempFiles": "not-a-number" },
                    "mpv": { "seekStepSeconds": -5, "quickForwardSeconds": 45 },
                    "customCategories": [
                        { "name": "科幻佳片", "type": "movie", "query": "科幻", "from": "custom" },
                        { "name": 12345, "type": ["invalid_array"] },
                        { "name": "悬疑剧场", "type": "tv", "query": "悬疑", "from": "custom" }
                    ],
                    "appearance": { "builtInTheme": "purple_dream" }
                }"#],
            )
            .unwrap();
        }

        let recovered = db.load_settings().unwrap();
        assert_eq!(recovered.theme, "light");
        assert_eq!(recovered.quark.cookie, "__puus=my_secret_cookie");
        assert_eq!(recovered.appearance.built_in_theme, "purple_dream");
        assert_eq!(recovered.quark.max_temp_files, AppSettings::default().quark.max_temp_files);
        assert_eq!(recovered.mpv.seek_step_seconds, AppSettings::default().mpv.seek_step_seconds);
        assert_eq!(recovered.mpv.quick_forward_seconds, 45);
        assert_eq!(recovered.custom_categories.len(), 2);
        assert_eq!(recovered.custom_categories[0].name, "科幻佳片");
        assert_eq!(recovered.custom_categories[1].name, "悬疑剧场");

        // Verify nested savepoint rollback preserves data even after inner `factory_reset`!
        let err = db.in_savepoint("outer_import", || -> AppResult<()> {
            db.factory_reset(true)?;
            Err(AppError::msg("simulated mid-import failure"))
        });
        assert!(err.is_err());
        let after_rollback = db.load_settings().unwrap();
        assert_eq!(after_rollback.quark.cookie, "__puus=my_secret_cookie");
    }
}
