use crate::error::{AppError, AppResult};
use crate::models::ShaderPresetInfo;
use std::path::{Path, PathBuf};

/// Lightweight, self-contained mpv user-shader passes implementing Anime4K-style
/// highlight clamping, line darkening/thinning, adaptive denoising/deblurring,
/// and edge-directed sharpening/upscaling. Users may also place official Anime4K
/// v4 `.glsl` files of the same filename into the shader directory to override them.
const GLSL_CLAMP_HIGHLIGHTS: &str = r#"// PrismPlay Anime4K-compatible Clamp Highlights pass
//!DESC Anime4K-Clamp-Highlights
//!HOOK MAIN
//!BIND HOOKED
//!SAVE CLAMP_STATS

vec4 hook() {
    vec3 c = HOOKED_texOff(0).rgb;
    float mx = max(max(c.r, c.g), c.b);
    return vec4(c, mx);
}

//!DESC Anime4K-Clamp-Apply
//!HOOK MAIN
//!BIND HOOKED
//!BIND CLAMP_STATS

vec4 hook() {
    vec4 center = HOOKED_texOff(0);
    vec3 n0 = CLAMP_STATS_texOff(vec2(-1.0, 0.0)).rgb;
    vec3 n1 = CLAMP_STATS_texOff(vec2( 1.0, 0.0)).rgb;
    vec3 n2 = CLAMP_STATS_texOff(vec2( 0.0,-1.0)).rgb;
    vec3 n3 = CLAMP_STATS_texOff(vec2( 0.0, 1.0)).rgb;
    vec3 hi = max(max(n0, n1), max(n2, n3)) * 1.12;
    vec3 lo = min(min(n0, n1), min(n2, n3)) * 0.88;
    return vec4(clamp(center.rgb, min(center.rgb, lo), max(lo, min(center.rgb, hi))), center.a);
}
"#;

const GLSL_RESTORE_LIGHT: &str = r#"// PrismPlay Anime4K-compatible Adaptive Restore (Fast/Light)
//!DESC Anime4K-Restore-M
//!HOOK MAIN
//!BIND HOOKED

float luma(vec3 c) {
    return dot(c, vec3(0.299, 0.587, 0.114));
}

vec4 hook() {
    vec4 c = HOOKED_texOff(0);
    vec3 n = HOOKED_texOff(vec2( 0.0, -1.0)).rgb;
    vec3 s = HOOKED_texOff(vec2( 0.0,  1.0)).rgb;
    vec3 e = HOOKED_texOff(vec2( 1.0,  0.0)).rgb;
    vec3 w = HOOKED_texOff(vec2(-1.0,  0.0)).rgb;
    vec3 avg = (n + s + e + w) * 0.25;
    float grad = abs(luma(n) - luma(s)) + abs(luma(e) - luma(w));
    // Smooth mild compression noise on flat areas, gently crisp edges
    float denoiseWeight = smoothstep(0.06, 0.01, grad) * 0.28;
    float sharpWeight = smoothstep(0.04, 0.22, grad) * 0.24;
    vec3 denoised = mix(c.rgb, avg, denoiseWeight);
    vec3 detail = denoised - avg;
    vec3 outRgb = clamp(denoised + detail * sharpWeight, 0.0, 1.0);
    return vec4(outRgb, c.a);
}
"#;

const GLSL_RESTORE_STRONG: &str = r#"// PrismPlay Anime4K-compatible Restore + Deblur (Mode A / Mode B)
//!DESC Anime4K-Restore-CNN-VL
//!HOOK MAIN
//!BIND HOOKED

float luma(vec3 c) {
    return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec4 hook() {
    vec4 c = HOOKED_texOff(0);
    vec3 tl = HOOKED_texOff(vec2(-1.0, -1.0)).rgb;
    vec3 tc = HOOKED_texOff(vec2( 0.0, -1.0)).rgb;
    vec3 tr = HOOKED_texOff(vec2( 1.0, -1.0)).rgb;
    vec3 ml = HOOKED_texOff(vec2(-1.0,  0.0)).rgb;
    vec3 mr = HOOKED_texOff(vec2( 1.0,  0.0)).rgb;
    vec3 bl = HOOKED_texOff(vec2(-1.0,  1.0)).rgb;
    vec3 bc = HOOKED_texOff(vec2( 0.0,  1.0)).rgb;
    vec3 br = HOOKED_texOff(vec2( 1.0,  1.0)).rgb;

    vec3 blur = (tl + tr + bl + br) * 0.0625 + (tc + ml + mr + bc) * 0.125 + c.rgb * 0.25;
    float gx = luma(tr + 2.0 * mr + br) - luma(tl + 2.0 * ml + bl);
    float gy = luma(bl + 2.0 * bc + br) - luma(tl + 2.0 * tc + tr);
    float edge = clamp(sqrt(gx * gx + gy * gy), 0.0, 1.0);

    vec3 minN = min(min(min(tc, bc), min(ml, mr)), c.rgb);
    vec3 maxN = max(max(max(tc, bc), max(ml, mr)), c.rgb);

    // Bilateral-like denoise in low-gradient regions + anti-ringing unsharp mask on edges
    vec3 base = mix(c.rgb, blur, smoothstep(0.08, 0.015, edge) * 0.35);
    vec3 sharpened = base + (base - blur) * (0.28 + edge * 0.55);
    vec3 clamped = clamp(sharpened, minN - 0.04, maxN + 0.04);
    return vec4(clamp(clamped, 0.0, 1.0), c.a);
}
"#;

const GLSL_THIN_DARKEN: &str = r#"// PrismPlay Anime4K-compatible Line Darkening & Edge Refinement
//!DESC Anime4K-Darken-Thin
//!HOOK MAIN
//!BIND HOOKED

float luma(vec3 c) {
    return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec4 hook() {
    vec4 c = HOOKED_texOff(0);
    float lc = luma(c.rgb);
    float ln = luma(HOOKED_texOff(vec2( 0.0, -1.0)).rgb);
    float ls = luma(HOOKED_texOff(vec2( 0.0,  1.0)).rgb);
    float le = luma(HOOKED_texOff(vec2( 1.0,  0.0)).rgb);
    float lw = luma(HOOKED_texOff(vec2(-1.0,  0.0)).rgb);
    float avgL = (ln + ls + le + lw) * 0.25;
    // Detect dark line valleys (typical anime ink strokes)
    float valley = clamp(avgL - lc, 0.0, 1.0);
    float factor = 1.0 - smoothstep(0.02, 0.18, valley) * 0.18;
    return vec4(clamp(c.rgb * factor, 0.0, 1.0), c.a);
}
"#;

const GLSL_UPSCALE_TEMPLATE: &str = r#"// PrismPlay Anime4K-compatible Edge-Directed CAS Upscaler ({SCALE}x)
//!DESC Anime4K-Upscale-x{SCALE_TAG}
//!HOOK MAIN
//!BIND HOOKED
//!WIDTH HOOKED.w {SCALE} *
//!HEIGHT HOOKED.h {SCALE} *
//!WHEN OUTPUT.w HOOKED.w / 1.1 > OUTPUT.h HOOKED.h / 1.1 > +

vec4 hook() {
    vec2 pos = HOOKED_pos;
    vec4 e = HOOKED_tex(pos);
    vec3 b = HOOKED_tex(pos + vec2( 0.0, -HOOKED_pt.y)).rgb;
    vec3 d = HOOKED_tex(pos + vec2(-HOOKED_pt.x,  0.0)).rgb;
    vec3 f = HOOKED_tex(pos + vec2( HOOKED_pt.x,  0.0)).rgb;
    vec3 h = HOOKED_tex(pos + vec2( 0.0,  HOOKED_pt.y)).rgb;

    vec3 mn = min(min(min(d, e.rgb), min(f, b)), h);
    vec3 mx = max(max(max(d, e.rgb), max(f, b)), h);

    // Contrast Adaptive Sharpening (AMD CAS style weight adapted for anime edges)
    vec3 rcpM = 1.0 / max(mx, vec3(1e-5));
    vec3 amp = clamp(min(mn, 1.0 - mx) * rcpM, 0.0, 1.0);
    amp = sqrt(amp);
    vec3 w = amp * {SHARP_GAIN};
    vec3 outRgb = (b * w + d * w + f * w + h * w + e.rgb) / (1.0 + 4.0 * w);
    return vec4(clamp(outRgb, 0.0, 1.0), e.a);
}
"#;

const GLSL_DEHALO_PASS: &str = r#"// PrismPlay Anime4K-compatible Fine Dehalo / Anti-Ringing pass
//!DESC Anime4K-Dehalo
//!HOOK MAIN
//!BIND HOOKED

vec4 hook() {
    vec4 c = HOOKED_texOff(0);
    vec3 n = HOOKED_texOff(vec2( 0.0, -1.0)).rgb;
    vec3 s = HOOKED_texOff(vec2( 0.0,  1.0)).rgb;
    vec3 e = HOOKED_texOff(vec2( 1.0,  0.0)).rgb;
    vec3 w = HOOKED_texOff(vec2(-1.0,  0.0)).rgb;
    vec3 minN = min(min(n, s), min(e, w));
    vec3 maxN = max(max(n, s), max(e, w));
    vec3 soft = clamp(c.rgb, minN, maxN);
    vec3 halo = abs(c.rgb - soft);
    float amount = smoothstep(0.03, 0.16, max(max(halo.r, halo.g), halo.b)) * 0.45;
    return vec4(mix(c.rgb, soft, amount), c.a);
}
"#;

pub struct ShaderManager {
    shader_dir: PathBuf,
}

impl ShaderManager {
    pub fn new(shader_dir: PathBuf) -> AppResult<Self> {
        std::fs::create_dir_all(&shader_dir)?;
        Ok(Self { shader_dir })
    }

    pub fn shader_dir(&self) -> &Path {
        &self.shader_dir
    }

    pub fn list_presets() -> Vec<ShaderPresetInfo> {
        vec![
            ShaderPresetInfo {
                id: "off".into(),
                name: "关闭超分".into(),
                short_name: "关闭".into(),
                description: "使用 mpv 默认缩放器，零额外 GPU 开销".into(),
                category: "none".into(),
                recommended_for: "原生 4K / 低功耗设备".into(),
            },
            ShaderPresetInfo {
                id: "mode_a".into(),
                name: "Anime4K Mode A".into(),
                short_name: "Mode A".into(),
                description: "重建+去模糊+超分，强力修复低清/糊片与压缩伪影".into(),
                category: "fast".into(),
                recommended_for: "480p/720p 动漫、老番".into(),
            },
            ShaderPresetInfo {
                id: "mode_b".into(),
                name: "Anime4K Mode B".into(),
                short_name: "Mode B".into(),
                description: "柔和降噪+轻微锐化+超分，保留更多原生线条与质感".into(),
                category: "fast".into(),
                recommended_for: "720p/1080p 现代新番".into(),
            },
            ShaderPresetInfo {
                id: "mode_c".into(),
                name: "Anime4K Mode C".into(),
                short_name: "Mode C".into(),
                description: "高光钳制+纯边缘自适应超分，最小化画面改动".into(),
                category: "fast".into(),
                recommended_for: "高质量 1080p 蓝光 / 实拍".into(),
            },
            ShaderPresetInfo {
                id: "mode_aa".into(),
                name: "Anime4K Mode A+A".into(),
                short_name: "Mode A+A".into(),
                description: "双重重建+线条加深+去光晕+超分，极致线条锐利度".into(),
                category: "hq".into(),
                recommended_for: "独显 · 糊片/老番极致修复".into(),
            },
            ShaderPresetInfo {
                id: "mode_bb".into(),
                name: "Anime4K Mode B+B".into(),
                short_name: "Mode B+B".into(),
                description: "双重柔和降噪+线条优化+去光晕+超分，兼顾锐度与观感".into(),
                category: "hq".into(),
                recommended_for: "独显 · 高码率新番推荐".into(),
            },
            ShaderPresetInfo {
                id: "mode_ca".into(),
                name: "Anime4K Mode C+A".into(),
                short_name: "Mode C+A".into(),
                description: "先边缘超分再轻量重建与去光晕，细节通透自然".into(),
                category: "hq".into(),
                recommended_for: "独显 · 1080p→4K 综合优选".into(),
            },
        ]
    }

    pub fn normalize_mode(raw: &str) -> &'static str {
        match raw.trim().to_ascii_lowercase().as_str() {
            "mode_a" | "a" | "modea" => "mode_a",
            "mode_b" | "b" | "modeb" => "mode_b",
            "mode_c" | "c" | "modec" => "mode_c",
            "mode_aa" | "a+a" | "aa" | "modeaa" => "mode_aa",
            "mode_bb" | "b+b" | "bb" | "modebb" => "mode_bb",
            "mode_ca" | "c+a" | "ca" | "modeca" => "mode_ca",
            _ => "off",
        }
    }

    pub fn normalize_scale(scale: f64) -> f64 {
        if !scale.is_finite() {
            return 2.0;
        }
        let tiers = [1.5_f64, 2.0, 3.0, 4.0];
        *tiers
            .iter()
            .min_by(|a, b| ((*a - scale).abs()).total_cmp(&((*b - scale).abs())))
            .unwrap_or(&2.0)
    }

    fn ensure_file(&self, filename: &str, content: &str) -> AppResult<String> {
        std::fs::create_dir_all(&self.shader_dir)?;
        let path = self.shader_dir.join(filename);
        // Preserve custom user-supplied GLSL files if they don't start with our marker header
        let should_write = match std::fs::read_to_string(&path) {
            Ok(existing) => {
                existing.starts_with("// PrismPlay Anime4K-compatible") && existing != content
            }
            Err(_) => true,
        };
        if should_write {
            std::fs::write(&path, content.as_bytes())
                .map_err(|e| AppError::msg(format!("写入着色器文件失败 ({filename}): {e}")))?;
        }
        Ok(path.to_string_lossy().to_string())
    }

    /// Materialize and return the ordered list of `.glsl` files for `mode` + `scale`.
    /// Returns an empty list for `"off"`.
    pub fn resolve_shader_paths(&self, mode: &str, scale: f64) -> AppResult<(String, f64, Vec<String>)> {
        let norm_mode = Self::normalize_mode(mode);
        let norm_scale = Self::normalize_scale(scale);
        if norm_mode == "off" {
            return Ok(("off".into(), norm_scale, Vec::new()));
        }

        let scale_tag = if (norm_scale - 1.5).abs() < 0.05 {
            "1_5"
        } else if (norm_scale - 3.0).abs() < 0.05 {
            "3"
        } else if (norm_scale - 4.0).abs() < 0.05 {
            "4"
        } else {
            "2"
        };
        let scale_expr = if (norm_scale - 1.5).abs() < 0.05 {
            "1.5"
        } else {
            scale_tag
        };
        let sharp_gain = match norm_mode {
            "mode_a" | "mode_aa" => "-0.16",
            "mode_b" | "mode_bb" => "-0.125",
            _ => "-0.10",
        };
        let upscale_code = GLSL_UPSCALE_TEMPLATE
            .replace("{SCALE}", scale_expr)
            .replace("{SCALE_TAG}", scale_tag)
            .replace("{SHARP_GAIN}", sharp_gain);

        let clamp = self.ensure_file("Anime4K_Clamp_Highlights.glsl", GLSL_CLAMP_HIGHLIGHTS)?;
        let restore_m = self.ensure_file("Anime4K_Restore_M.glsl", GLSL_RESTORE_LIGHT)?;
        let restore_vl = self.ensure_file("Anime4K_Restore_CNN_VL.glsl", GLSL_RESTORE_STRONG)?;
        let darken = self.ensure_file("Anime4K_Darken_Thin.glsl", GLSL_THIN_DARKEN)?;
        let dehalo = self.ensure_file("Anime4K_Dehalo.glsl", GLSL_DEHALO_PASS)?;
        let upscale_name = format!("Anime4K_Upscale_{norm_mode}_x{scale_tag}.glsl");
        let upscale = self.ensure_file(&upscale_name, &upscale_code)?;

        let paths = match norm_mode {
            "mode_a" => vec![clamp, restore_vl, upscale],
            "mode_b" => vec![clamp, restore_m, upscale],
            "mode_c" => vec![clamp, upscale],
            "mode_aa" => vec![clamp, restore_vl.clone(), darken, upscale, restore_m, dehalo],
            "mode_bb" => vec![clamp, restore_m.clone(), darken, upscale, restore_m, dehalo],
            "mode_ca" => vec![clamp, upscale, restore_m, dehalo],
            _ => Vec::new(),
        };

        Ok((norm_mode.to_string(), norm_scale, paths))
    }

    pub fn display_label(mode: &str, scale: f64) -> String {
        let norm_mode = Self::normalize_mode(mode);
        let norm_scale = Self::normalize_scale(scale);
        let scale_str = if (norm_scale - 1.5).abs() < 0.05 {
            "1.5x".to_string()
        } else {
            format!("{}x", norm_scale as u32)
        };
        match norm_mode {
            "mode_a" => format!("Anime4K Mode A ({scale_str})"),
            "mode_b" => format!("Anime4K Mode B ({scale_str})"),
            "mode_c" => format!("Anime4K Mode C ({scale_str})"),
            "mode_aa" => format!("Anime4K Mode A+A ({scale_str})"),
            "mode_bb" => format!("Anime4K Mode B+B ({scale_str})"),
            "mode_ca" => format!("Anime4K Mode C+A ({scale_str})"),
            _ => "超分: 已关闭".to_string(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn resolves_and_materializes_anime4k_presets() {
        let dir = tempdir().unwrap();
        let mgr = ShaderManager::new(dir.path().to_path_buf()).unwrap();

        let (m, _, paths) = mgr.resolve_shader_paths("off", 2.0).unwrap();
        assert_eq!(m, "off");
        assert!(paths.is_empty());

        let (m, s, paths) = mgr.resolve_shader_paths("mode_aa", 2.9).unwrap();
        assert_eq!(m, "mode_aa");
        assert!((s - 3.0).abs() < 0.01);
        assert!(paths.len() >= 4);
        for p in &paths {
            let content = std::fs::read_to_string(p).unwrap();
            assert!(content.contains("//!HOOK MAIN"));
        }
    }

    #[test]
    fn preserves_custom_user_glsl_override() {
        let dir = tempdir().unwrap();
        let mgr = ShaderManager::new(dir.path().to_path_buf()).unwrap();
        let custom = dir.path().join("Anime4K_Clamp_Highlights.glsl");
        std::fs::write(&custom, "// Custom Official Anime4K v4\n//!HOOK MAIN\n").unwrap();
        let _ = mgr.resolve_shader_paths("mode_c", 2.0).unwrap();
        let after = std::fs::read_to_string(&custom).unwrap();
        assert!(after.starts_with("// Custom Official Anime4K v4"));
    }
}
