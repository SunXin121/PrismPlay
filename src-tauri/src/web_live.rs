use crate::error::{AppError, AppResult};
use crate::models::{MediaHttpHeaders, WebLiveQualityItem, WebLiveStreamInfo};
use base64::Engine;
use md5::{Digest, Md5};
use rand::Rng;
use regex::Regex;
use reqwest::header::{COOKIE, REFERER, USER_AGENT};
use reqwest::Client;
use serde_json::Value;
use std::collections::HashMap;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const CHROME_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const DEFAULT_DOUYIN_TTWID: &str = "ttwid=1%7C2iDIYVmjzMcpZ20fcaFde0VghXAA3NaNXE_SLR68IyE%7C1761045455%7Cab35197d5cfb21df6cbb2fa7ef1c9262206b062c315b9d04da746d0b37dfbc7d";

pub struct WebLiveService {
    client: Client,
}

impl WebLiveService {
    pub fn new() -> AppResult<Self> {
        let client = Client::builder()
            .timeout(Duration::from_secs(15))
            .connect_timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::limited(5))
            .build()?;
        Ok(Self { client })
    }

    pub async fn resolve_stream(
        &self,
        platform: &str,
        room_id: &str,
        douyin_cookie: &str,
    ) -> AppResult<WebLiveStreamInfo> {
        let rid = room_id.trim();
        if rid.is_empty() {
            return Err(AppError::msg("房间号不能为空"));
        }
        match platform.trim().to_ascii_lowercase().as_str() {
            "huya" => self.resolve_huya(rid).await,
            "bilibili" | "bili" => self.resolve_bilibili(rid).await,
            "douyin" | "dy" => self.resolve_douyin(rid, douyin_cookie).await,
            other => Err(AppError::msg(format!("不支持的网络直播平台: {other}"))),
        }
    }

    async fn resolve_huya(&self, room_id: &str) -> AppResult<WebLiveStreamInfo> {
        let html = self
            .client
            .get(format!("https://www.huya.com/{room_id}"))
            .header(USER_AGENT, CHROME_UA)
            .header(REFERER, "https://www.huya.com/")
            .send()
            .await?
            .text()
            .await?;

        let re = Regex::new(r#"stream:\s*(\{"data".*?),"iWebDefaultBitRate""#)
            .map_err(|e| AppError::msg(e.to_string()))?;
        let Some(caps) = re.captures(&html) else {
            return Ok(WebLiveStreamInfo {
                platform: "huya".into(),
                room_id: room_id.into(),
                is_live: false,
                title: String::new(),
                anchor_name: String::new(),
                avatar: String::new(),
                cover: String::new(),
                url: String::new(),
                format: "flv".into(),
                headers: None,
                qualities: Vec::new(),
                message: "未找到直播流数据（可能未开播或房间号无效）".into(),
            });
        };
        let raw_json = format!("{}}}", &caps[1]);
        let val: Value = serde_json::from_str(&raw_json)
            .map_err(|e| AppError::msg(format!("解析虎牙直播 JSON 失败: {e}")))?;

        let first = &val["data"][0];
        let live_info = &first["gameLiveInfo"];
        let anchor = live_info["nick"].as_str().unwrap_or("").to_string();
        let title = live_info["introduction"].as_str().unwrap_or("").to_string();
        let avatar = live_info["avatar180"].as_str().unwrap_or("").to_string();
        let cover = live_info["screenshot"].as_str().unwrap_or("").to_string();

        let list = first["gameStreamInfoList"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        if list.is_empty() {
            return Ok(WebLiveStreamInfo {
                platform: "huya".into(),
                room_id: room_id.into(),
                is_live: false,
                title,
                anchor_name: anchor,
                avatar,
                cover,
                url: String::new(),
                format: "flv".into(),
                headers: None,
                qualities: Vec::new(),
                message: "主播未开播".into(),
            });
        }

        let mut qualities = Vec::new();
        for (idx, si) in list.iter().enumerate() {
            let cdn = si["sCdnType"].as_str().unwrap_or("CDN");
            let stream_name = si["sStreamName"].as_str().unwrap_or("");
            if stream_name.is_empty() {
                continue;
            }
            if let (Some(flv_base), Some(flv_suffix), Some(flv_anti)) = (
                si["sFlvUrl"].as_str(),
                si["sFlvUrlSuffix"].as_str(),
                si["sFlvAntiCode"].as_str(),
            ) {
                if !flv_base.is_empty() {
                    let signed = huya_anti_code(flv_anti, stream_name);
                    let base = flv_base.replace("http://", "https://");
                    qualities.push(WebLiveQualityItem {
                        label: format!("{cdn} FLV 原画 #{}", idx + 1),
                        url: format!("{base}/{stream_name}.{flv_suffix}?{signed}"),
                        format: "flv".into(),
                    });
                }
            }
            if let (Some(hls_base), Some(hls_suffix), Some(hls_anti)) = (
                si["sHlsUrl"].as_str(),
                si["sHlsUrlSuffix"].as_str(),
                si["sHlsAntiCode"].as_str(),
            ) {
                if !hls_base.is_empty() {
                    let signed = huya_anti_code(hls_anti, stream_name);
                    let base = hls_base.replace("http://", "https://");
                    qualities.push(WebLiveQualityItem {
                        label: format!("{cdn} HLS #{}", idx + 1),
                        url: format!("{base}/{stream_name}.{hls_suffix}?{signed}"),
                        format: "m3u8".into(),
                    });
                }
            }
        }

        let best = qualities
            .first()
            .ok_or_else(|| AppError::msg("未提取到可用虎牙流地址"))?;

        Ok(WebLiveStreamInfo {
            platform: "huya".into(),
            room_id: room_id.into(),
            is_live: true,
            title,
            anchor_name: anchor,
            avatar,
            cover,
            url: best.url.clone(),
            format: best.format.clone(),
            headers: Some(MediaHttpHeaders {
                user_agent: Some(CHROME_UA.into()),
                referer: Some("https://www.huya.com/".into()),
                origin: Some("https://www.huya.com".into()),
                cookie: None,
                extra: HashMap::new(),
            }),
            qualities,
            message: "直播中".into(),
        })
    }

    async fn resolve_bilibili(&self, room_id: &str) -> AppResult<WebLiveStreamInfo> {
        let init: Value = self
            .client
            .get(format!(
                "https://api.live.bilibili.com/room/v1/Room/room_init?id={room_id}"
            ))
            .header(USER_AGENT, CHROME_UA)
            .header(REFERER, "https://live.bilibili.com/")
            .send()
            .await?
            .json()
            .await?;

        if init["code"].as_i64().unwrap_or(-1) != 0 {
            return Err(AppError::msg(
                init["message"]
                    .as_str()
                    .unwrap_or("获取 B 站房间信息失败")
                    .to_string(),
            ));
        }

        let real_room_id = init["data"]["room_id"]
            .as_i64()
            .map(|n| n.to_string())
            .unwrap_or_else(|| room_id.to_string());
        let live_status = init["data"]["live_status"].as_i64().unwrap_or(0);
        let uid = init["data"]["uid"].as_i64().unwrap_or(0);

        let mut anchor = String::new();
        let mut avatar = String::new();
        if uid > 0 {
            if let Ok(resp) = self
                .client
                .get(format!(
                    "https://api.live.bilibili.com/live_user/v1/Master/info?uid={uid}"
                ))
                .header(USER_AGENT, CHROME_UA)
                .header(REFERER, "https://live.bilibili.com/")
                .send()
                .await
            {
                if let Ok(u) = resp.json::<Value>().await {
                    if u["code"].as_i64() == Some(0) {
                        anchor = u["data"]["info"]["uname"].as_str().unwrap_or("").into();
                        avatar = u["data"]["info"]["face"].as_str().unwrap_or("").into();
                    }
                }
            }
        }

        let mut title = String::new();
        let mut cover = String::new();
        if let Ok(resp) = self
            .client
            .get(format!(
                "https://api.live.bilibili.com/room/v1/Room/get_info?room_id={real_room_id}"
            ))
            .header(USER_AGENT, CHROME_UA)
            .header(REFERER, "https://live.bilibili.com/")
            .send()
            .await
        {
            if let Ok(info) = resp.json::<Value>().await {
                if info["code"].as_i64() == Some(0) {
                    title = info["data"]["title"].as_str().unwrap_or("").into();
                    cover = info["data"]["user_cover"]
                        .as_str()
                        .or_else(|| info["data"]["keyframe"].as_str())
                        .unwrap_or("")
                        .into();
                }
            }
        }

        if live_status != 1 {
            return Ok(WebLiveStreamInfo {
                platform: "bilibili".into(),
                room_id: real_room_id,
                is_live: false,
                title,
                anchor_name: anchor,
                avatar,
                cover,
                url: String::new(),
                format: "m3u8".into(),
                headers: None,
                qualities: Vec::new(),
                message: if live_status == 2 {
                    "轮播中（未开播）".into()
                } else {
                    "未开播".into()
                },
            });
        }

        let play: Value = self
            .client
            .get(format!(
                "https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?room_id={real_room_id}&protocol=0,1&format=0,1,2&codec=0,1&qn=10000&platform=web&ptype=8"
            ))
            .header(USER_AGENT, CHROME_UA)
            .header(REFERER, "https://live.bilibili.com/")
            .send()
            .await?
            .json()
            .await?;

        if play["code"].as_i64().unwrap_or(-1) != 0 {
            return Err(AppError::msg(
                play["message"]
                    .as_str()
                    .unwrap_or("获取 B 站直播流失败")
                    .to_string(),
            ));
        }

        let mut qualities = Vec::new();
        if let Some(streams) = play["data"]["playurl_info"]["playurl"]["stream"].as_array() {
            for stream in streams {
                let proto = stream["protocol_name"].as_str().unwrap_or("");
                if let Some(formats) = stream["format"].as_array() {
                    for fmt in formats {
                        let fmt_name = fmt["format_name"].as_str().unwrap_or("");
                        let out_fmt = if fmt_name == "flv" { "flv" } else { "m3u8" };
                        if let Some(codecs) = fmt["codec"].as_array() {
                            for codec in codecs {
                                let codec_name = codec["codec_name"].as_str().unwrap_or("avc");
                                let base_url = codec["base_url"].as_str().unwrap_or("");
                                if base_url.is_empty() {
                                    continue;
                                }
                                if let Some(uinfos) = codec["url_info"].as_array() {
                                    for (idx, ui) in uinfos.iter().take(2).enumerate() {
                                        let host = ui["host"].as_str().unwrap_or("");
                                        let extra = ui["extra"].as_str().unwrap_or("");
                                        if host.is_empty() {
                                            continue;
                                        }
                                        qualities.push(WebLiveQualityItem {
                                            label: format!(
                                                "{} {} ({}) #{}",
                                                if proto == "http_hls" { "HLS" } else { "HTTP" },
                                                fmt_name.to_uppercase(),
                                                codec_name.to_uppercase(),
                                                idx + 1
                                            ),
                                            url: format!("{host}{base_url}{extra}"),
                                            format: out_fmt.into(),
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Prefer HLS TS / FMP4 first, then FLV
        qualities.sort_by_key(|q| {
            if q.label.contains("TS") {
                0
            } else if q.format == "m3u8" {
                1
            } else {
                2
            }
        });

        let best = qualities
            .first()
            .ok_or_else(|| AppError::msg("未找到 B 站可用直播流地址"))?;

        Ok(WebLiveStreamInfo {
            platform: "bilibili".into(),
            room_id: real_room_id,
            is_live: true,
            title,
            anchor_name: anchor,
            avatar,
            cover,
            url: best.url.clone(),
            format: best.format.clone(),
            headers: Some(MediaHttpHeaders {
                user_agent: Some(CHROME_UA.into()),
                referer: Some("https://live.bilibili.com/".into()),
                origin: Some("https://live.bilibili.com".into()),
                cookie: None,
                extra: HashMap::new(),
            }),
            qualities,
            message: "直播中".into(),
        })
    }

    async fn resolve_douyin(
        &self,
        room_id: &str,
        custom_cookie: &str,
    ) -> AppResult<WebLiveStreamInfo> {
        let cookie = if !custom_cookie.trim().is_empty() {
            custom_cookie.trim().to_string()
        } else {
            DEFAULT_DOUYIN_TTWID.to_string()
        };

        let encoded_rid: String = url::form_urlencoded::byte_serialize(room_id.as_bytes()).collect();
        let api_url = format!(
            "https://live.douyin.com/webcast/room/web/enter/?aid=6383&app_name=douyin_web&live_id=1&device_platform=web&language=zh-CN&browser_language=zh-CN&browser_platform=Win32&browser_name=Chrome&browser_version=126.0.0.0&web_rid={encoded_rid}&msToken="
        );
        let resp = self
            .client
            .get(&api_url)
            .header(USER_AGENT, CHROME_UA)
            .header(REFERER, "https://live.douyin.com/")
            .header(COOKIE, &cookie)
            .send()
            .await?;
        let text = resp.text().await?;
        let data: Value = serde_json::from_str(&text)
            .map_err(|_| AppError::msg("抖音直播接口返回非 JSON（可在设置中填写最新抖音 Cookie）"))?;

        let room = &data["data"]["data"][0];
        if room.is_null() {
            return Err(AppError::msg("未获取到抖音直播间信息"));
        }
        let status = room["status"].as_i64().unwrap_or(0);
        let anchor = data["data"]["user"]["nickname"]
            .as_str()
            .unwrap_or("")
            .to_string();
        let avatar = data["data"]["user"]["avatar_thumb"]["url_list"][0]
            .as_str()
            .unwrap_or("")
            .to_string();
        let title = room["title"].as_str().unwrap_or("").to_string();
        let cover = room["cover"]["url_list"][0]
            .as_str()
            .unwrap_or("")
            .to_string();

        if status != 2 {
            return Ok(WebLiveStreamInfo {
                platform: "douyin".into(),
                room_id: room_id.into(),
                is_live: false,
                title,
                anchor_name: anchor,
                avatar,
                cover,
                url: String::new(),
                format: "m3u8".into(),
                headers: None,
                qualities: Vec::new(),
                message: "未开播".into(),
            });
        }

        let mut qualities = Vec::new();
        let order = [
            ("ORIGIN", "原画"),
            ("FULL_HD1", "蓝光 1080P"),
            ("HD1", "超清 720P"),
            ("SD1", "高清"),
            ("SD2", "标清"),
        ];
        if let Some(hls_map) = room["stream_url"]["hls_pull_url_map"].as_object() {
            for (k, cn) in order {
                if let Some(u) = hls_map.get(k).and_then(|v| v.as_str()) {
                    if !u.trim().is_empty() {
                        qualities.push(WebLiveQualityItem {
                            label: format!("{cn} (HLS)"),
                            url: u.trim().to_string(),
                            format: "m3u8".into(),
                        });
                    }
                }
            }
            for (k, v) in hls_map {
                if let Some(u) = v.as_str() {
                    if !u.trim().is_empty() && !qualities.iter().any(|q| q.url == u.trim()) {
                        qualities.push(WebLiveQualityItem {
                            label: format!("{k} (HLS)"),
                            url: u.trim().to_string(),
                            format: "m3u8".into(),
                        });
                    }
                }
            }
        }
        if let Some(flv_map) = room["stream_url"]["flv_pull_url"].as_object() {
            for (k, cn) in order {
                if let Some(u) = flv_map.get(k).and_then(|v| v.as_str()) {
                    if !u.trim().is_empty() {
                        qualities.push(WebLiveQualityItem {
                            label: format!("{cn} (FLV)"),
                            url: u.trim().to_string(),
                            format: "flv".into(),
                        });
                    }
                }
            }
        }

        let best = qualities
            .first()
            .ok_or_else(|| AppError::msg("未找到抖音可用直播流地址"))?;

        Ok(WebLiveStreamInfo {
            platform: "douyin".into(),
            room_id: room_id.into(),
            is_live: true,
            title,
            anchor_name: anchor,
            avatar,
            cover,
            url: best.url.clone(),
            format: best.format.clone(),
            headers: Some(MediaHttpHeaders {
                user_agent: Some(CHROME_UA.into()),
                referer: Some("https://live.douyin.com/".into()),
                origin: Some("https://live.douyin.com".into()),
                cookie: None,
                extra: HashMap::new(),
            }),
            qualities,
            message: "直播中".into(),
        })
    }
}

/// Ported directly from MoonTVPlus `/api/web-live/stream/route.ts` Huya `getAntiCode`.
pub fn huya_anti_code(old_anti_code: &str, stream_name: &str) -> String {
    let params_t: u64 = 100;
    let sdk_version: u64 = 2403051612;
    let t13 = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let sdk_sid = t13;
    let mut rng = rand::thread_rng();
    let rand_tail: u64 = rng.gen_range(0..1000);
    let init_uuid = (((t13 % 10_000_000_000) * 1000) + rand_tail) % 4_294_967_295;
    let uid: u64 = rng.gen_range(1_400_000_000_000..=1_400_009_999_999);
    let seq_id = uid + sdk_sid;
    let target_unix_time = (t13 + 110_624) / 1000;
    let ws_time = format!("{target_unix_time:x}");

    let query: HashMap<String, String> = url::form_urlencoded::parse(old_anti_code.as_bytes())
        .into_owned()
        .collect();
    let Some(fm) = query.get("fm") else {
        return old_anti_code.to_string();
    };
    let fm_decoded = url::form_urlencoded::parse(format!("v={fm}").as_bytes())
        .next()
        .map(|(_, v)| v.replace(' ', "+"))
        .unwrap_or_else(|| fm.clone());
    let Ok(fm_bytes) = base64::engine::general_purpose::STANDARD.decode(fm_decoded.trim()) else {
        return old_anti_code.to_string();
    };
    let fm_str = String::from_utf8_lossy(&fm_bytes);
    let ws_secret_pf = fm_str.split('_').next().unwrap_or("");
    let ctype = query.get("ctype").map(String::as_str).unwrap_or("");
    let fs = query.get("fs").map(String::as_str).unwrap_or("");

    let hash_input = format!("{seq_id}|{ctype}|{params_t}");
    let ws_secret_hash = format!("{:x}", Md5::digest(hash_input.as_bytes()));
    let secret_input = format!("{ws_secret_pf}_{uid}_{stream_name}_{ws_secret_hash}_{ws_time}");
    let ws_secret_md5 = format!("{:x}", Md5::digest(secret_input.as_bytes()));

    format!(
        "wsSecret={ws_secret_md5}&wsTime={ws_time}&seqid={seq_id}&ctype={ctype}&ver=1&fs={fs}&uuid={init_uuid}&u={uid}&t={params_t}&sv={sdk_version}&sdk_sid={sdk_sid}&codec=264"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signs_huya_anti_code_when_fm_present() {
        let fm = base64::engine::general_purpose::STANDARD.encode("DWq8BcJ3h6DJt6TY_$0_$1_$2_$3");
        let fm_enc: String = url::form_urlencoded::byte_serialize(fm.as_bytes()).collect();
        let old = format!("fm={fm_enc}&ctype=huya_live&fs=bgct");
        let signed = huya_anti_code(&old, "12345-12345-0");
        assert!(signed.contains("wsSecret="));
        assert!(signed.contains("wsTime="));
        assert!(signed.contains("ctype=huya_live"));
        assert!(signed.contains("fs=bgct"));
        assert!(signed.contains("codec=264"));
    }
}
