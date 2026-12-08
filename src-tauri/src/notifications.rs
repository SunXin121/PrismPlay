use crate::db::Database;
use crate::error::AppResult;
use crate::models::NotificationRecord;
use chrono::Utc;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;

/// Phase 7 (T7.2): Persistent SQLite notification center + native OS desktop notifications.
pub struct NotificationService {
    db: Arc<Database>,
    app_handle: Option<AppHandle>,
}

impl NotificationService {
    pub fn new(db: Arc<Database>, app_handle: Option<AppHandle>) -> Self {
        Self { db, app_handle }
    }

    pub fn notify(
        &self,
        kind: &str,
        title: impl Into<String>,
        content: impl Into<String>,
        link_json: Option<String>,
        send_os_toast: bool,
    ) -> AppResult<NotificationRecord> {
        let rec = NotificationRecord {
            id: format!("ntf_{}", &uuid::Uuid::new_v4().simple().to_string()[..12]),
            kind: kind.to_string(),
            title: title.into(),
            content: content.into(),
            link_json: link_json.unwrap_or_default(),
            is_read: false,
            created_at: Utc::now().timestamp(),
        };
        self.db.insert_notification(&rec)?;

        if let Some(ref handle) = self.app_handle {
            let _ = handle.emit("notification:new", &rec);
            let desktop_enabled = self
                .db
                .load_settings()
                .map(|s| s.appearance.desktop_notifications_enabled)
                .unwrap_or(true);
            if send_os_toast && desktop_enabled {
                let _ = handle
                    .notification()
                    .builder()
                    .title(&rec.title)
                    .body(&rec.content)
                    .show();
            }
        }
        Ok(rec)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notification_crud_and_unread_counter() {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let svc = NotificationService::new(db.clone(), None);
        let n1 = svc
            .notify("favorite_update", "追更提醒", "《三体》更新至第 12 集", None, false)
            .unwrap();
        let _n2 = svc
            .notify("system", "欢迎", "PrismPlay 就绪", None, false)
            .unwrap();
        assert_eq!(db.unread_notification_count().unwrap(), 2);
        db.mark_notification_read(&n1.id, true).unwrap();
        assert_eq!(db.unread_notification_count().unwrap(), 1);
        db.mark_all_notifications_read().unwrap();
        assert_eq!(db.unread_notification_count().unwrap(), 0);
        assert_eq!(db.list_notifications(10).unwrap().len(), 2);
        db.delete_notification(&n1.id).unwrap();
        assert_eq!(db.list_notifications(10).unwrap().len(), 1);
    }
}
