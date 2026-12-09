use crate::error::{AppError, AppResult};
use crate::models::{PansouLink, PansouSearchResult, PansouSettings};
use chrono::Utc;
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Duration;
use tokio::sync::RwLock;

struct CachedToken {
    api_url: String,
    username: String,
    token: String,
    expires_at: i64,
}

pub struct PansouService {
    http: Client,
    token_cache: RwLock<Option<CachedToken>>,
}

impl PansouService {
    pub fn new() -> AppResult<Self> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(30))
            .build()?;
        Ok(Self {
            http,
            token_cache: RwLock::new(None),
        })
    }

    pub async fn clear_token(&self) {
        *self.token_cache.write().await = None;
    }

    fn normalize_base(raw: &str) -> AppResult<String> {
        let trimmed = raw.trim().trim_end_matches('/');
        if trimmed.is_empty() {
            return Err(AppError::msg("请先在设置页配置 PanSou 盘搜 API 地址"));
        }
        if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
            return Ok(format!("https://{trimmed}"));
        }
        Ok(trimmed.to_string())
    }

    async fn login(&self, base_url: &str, username: &str, password: &str) -> AppResult<String> {
        let resp = self
            .http
            .post(format!("{base_url}/api/auth/login"))
            .json(&json!({ "username": username, "password": password }))
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let err_text = resp.text().await.unwrap_or_default();
            let msg = serde_json::from_str::<Value>(&err_text)
                .ok()
                .and_then(|v| {
                    v.get("error")
                        .or_else(|| v.get("message"))
                        .and_then(Value::as_str)
                        .map(ToString::to_string)
                })
                .unwrap_or_else(|| format!("PanSou 登录失败 (HTTP {status})"));
            return Err(AppError::msg(msg));
        }

        let data: Value = resp.json().await?;
        let inner = data.get("data").unwrap_or(&data);
        let token = inner
            .get("token")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::msg("PanSou 登录未返回 token"))?
            .to_string();
        let expires_at = inner
            .get("expires_at")
            .and_then(Value::as_i64)
            .unwrap_or_else(|| Utc::now().timestamp() + 3600);

        *self.token_cache.write().await = Some(CachedToken {
            api_url: base_url.to_string(),
            username: username.to_string(),
            token: token.clone(),
            expires_at,
        });
        Ok(token)
    }

    async fn get_valid_token(&self, base_url: &str, settings: &PansouSettings) -> AppResult<Option<String>> {
        if settings.username.trim().is_empty() || settings.password.is_empty() {
            return Ok(None);
        }
        let now = Utc::now().timestamp();
        if let Some(ref cached) = *self.token_cache.read().await {
            if cached.api_url == base_url
                && cached.username == settings.username
                && cached.expires_at - now > 300
            {
                return Ok(Some(cached.token.clone()));
            }
        }
        let token = self
            .login(base_url, settings.username.trim(), &settings.password)
            .await?;
        Ok(Some(token))
    }

    pub async fn search(
        &self,
        settings: &PansouSettings,
        keyword: &str,
        cloud_types: Option<Vec<String>>,
        refresh: bool,
    ) -> AppResult<PansouSearchResult> {
        let kw = keyword.trim();
        if kw.is_empty() {
            return Err(AppError::msg("搜索关键词不能为空"));
        }
        let base_url = Self::normalize_base(&settings.api_url)?;

        let mut body = json!({
            "kw": kw,
            "res": "merge",
        });
        if refresh {
            body["refresh"] = json!(true);
        }
        let types = cloud_types.unwrap_or_default();
        if !types.is_empty() {
            body["cloud_types"] = json!(types);
        }

        // Retry once on 401 in case cached token became invalid
        for attempt in 0..2 {
            let token = self.get_valid_token(&base_url, settings).await?;
            let mut req = self.http.post(format!("{base_url}/api/search")).json(&body);
            if let Some(ref t) = token {
                req = req.bearer_auth(t);
            }
            let resp = req.send().await?;
            if resp.status() == reqwest::StatusCode::UNAUTHORIZED && attempt == 0 && token.is_some() {
                self.clear_token().await;
                continue;
            }
            if !resp.status().is_success() {
                let status = resp.status();
                let err_text = resp.text().await.unwrap_or_default();
                let msg = serde_json::from_str::<Value>(&err_text)
                    .ok()
                    .and_then(|v| {
                        v.get("error")
                            .or_else(|| v.get("message"))
                            .and_then(Value::as_str)
                            .map(ToString::to_string)
                    })
                    .unwrap_or_else(|| format!("PanSou 搜索失败 (HTTP {status})"));
                return Err(AppError::msg(msg));
            }

            let raw: Value = resp.json().await?;
            let mut parsed = parse_pansou_response(&raw);
            apply_keyword_blacklist(&mut parsed, &settings.keyword_blacklist);
            return Ok(parsed);
        }

        Err(AppError::msg("PanSou 认证失败"))
    }

    pub async fn health_check(&self, api_url: &str) -> AppResult<String> {
        let base_url = Self::normalize_base(api_url)?;
        let resp = self
            .http
            .get(format!("{base_url}/api/health"))
            .timeout(Duration::from_secs(10))
            .send()
            .await?;
        if !resp.status().is_success() {
            return Err(AppError::msg(format!(
                "PanSou 健康检查失败 (HTTP {})",
                resp.status()
            )));
        }
        let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
        let status = data
            .get("status")
            .or_else(|| data.pointer("/data/status"))
            .and_then(Value::as_str)
            .unwrap_or("ok");
        if status.eq_ignore_ascii_case("ok") || status.eq_ignore_ascii_case("healthy") {
            Ok("PanSou 服务连接正常".to_string())
        } else {
            Err(AppError::msg(format!("PanSou 状态异常: {status}")))
        }
    }
}

pub fn parse_pansou_response(raw: &Value) -> PansouSearchResult {
    let inner = raw.get("data").filter(|v| v.is_object()).unwrap_or(raw);
    let mut merged: HashMap<String, Vec<PansouLink>> = HashMap::new();

    if let Some(obj) = inner.get("merged_by_type").and_then(Value::as_object) {
        for (cloud, arr) in obj {
            if let Some(items) = arr.as_array() {
                let mut links = Vec::with_capacity(items.len());
                for it in items {
                    let url = it
                        .get("url")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if url.is_empty() {
                        continue;
                    }
                    let password = it
                        .get("password")
                        .or_else(|| it.get("pwd"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let note = it
                        .get("note")
                        .or_else(|| it.get("title"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let datetime = it
                        .get("datetime")
                        .or_else(|| it.get("time"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let source = it
                        .get("source")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let images = it
                        .get("images")
                        .and_then(Value::as_array)
                        .map(|a| {
                            a.iter()
                                .filter_map(Value::as_str)
                                .map(ToString::to_string)
                                .collect()
                        })
                        .unwrap_or_default();
                    links.push(PansouLink {
                        url,
                        password,
                        note,
                        datetime,
                        source,
                        images,
                    });
                }
                if !links.is_empty() {
                    merged.insert(cloud.to_ascii_lowercase(), links);
                }
            }
        }
    }

    let computed_total: usize = merged.values().map(Vec::len).sum();
    let total = inner
        .get("total")
        .and_then(Value::as_u64)
        .map(|n| n as usize)
        .unwrap_or(computed_total)
        .max(computed_total);

    PansouSearchResult {
        total,
        merged_by_type: merged,
    }
}

/// Filter out PanSou links matching any configured blacklist keyword (case-insensitive) (T4.10).
pub fn apply_keyword_blacklist(res: &mut PansouSearchResult, blacklist: &[String]) {
    let patterns: Vec<String> = blacklist
        .iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    if patterns.is_empty() {
        return;
    }
    res.merged_by_type.retain(|_, links| {
        links.retain(|l| {
            let hay = format!("{} {} {}", l.note, l.source, l.url).to_lowercase();
            !patterns.iter().any(|p| hay.contains(p))
        });
        !links.is_empty()
    });
    res.total = res.merged_by_type.values().map(Vec::len).sum();
}

/// Retain only cloud buckets belonging to currently enabled netdisk providers.
pub fn filter_result_by_enabled_providers(
    res: &mut PansouSearchResult,
    enabled_providers: &[&str],
) {
    res.merged_by_type.retain(|cloud_key, links| {
        let canonical = crate::netdisk::normalize_provider_alias(cloud_key);
        enabled_providers.contains(&canonical) && !links.is_empty()
    });
    res.total = res.merged_by_type.values().map(Vec::len).sum();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_link(url: &str) -> PansouLink {
        PansouLink {
            url: url.into(),
            password: String::new(),
            note: "test".into(),
            datetime: String::new(),
            source: String::new(),
            images: Vec::new(),
        }
    }

    #[test]
    fn filters_pansou_result_to_enabled_netdisk_providers_only() {
        let mut merged = HashMap::new();
        merged.insert("quark".into(), vec![sample_link("https://pan.quark.cn/s/1")]);
        merged.insert("baidu".into(), vec![sample_link("https://pan.baidu.com/s/1")]);
        merged.insert("mobile".into(), vec![sample_link("https://yun.139.com/w/i/1")]);
        merged.insert("123".into(), vec![sample_link("https://www.123684.com/s/1")]);
        merged.insert("aliyun".into(), vec![sample_link("https://www.alipan.com/s/1")]);
        merged.insert("xunlei".into(), vec![sample_link("https://pan.xunlei.com/s/1")]);

        let mut res = PansouSearchResult {
            total: 6,
            merged_by_type: merged,
        };
        filter_result_by_enabled_providers(&mut res, &["baidu", "cmcc", "pan123"]);

        assert_eq!(res.total, 3);
        assert!(res.merged_by_type.contains_key("baidu"));
        assert!(res.merged_by_type.contains_key("mobile"));
        assert!(res.merged_by_type.contains_key("123"));
        assert!(!res.merged_by_type.contains_key("quark"));
        assert!(!res.merged_by_type.contains_key("aliyun"));
        assert!(!res.merged_by_type.contains_key("xunlei"));
    }
}
