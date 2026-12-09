use crate::error::{AppError, AppResult};
use crate::models::ShaderPresetInfo;
use std::path::{Path, PathBuf};

/// Self-contained multi-pass mpv GLSL user-shaders implementing Anime4K-style
/// highlight clamping, Sobel gradient-guided edge deblurring/push, bilateral
/// mosquito-noise restoration, 12-tap directional edge-adaptive Lanczos2
/// super-resolution (EASU), analytical ring-free RCAS detail recovery, and
/// outer-ring dehaloing. Users may also place official Anime4K v4 `.glsl` files
/// of the same filename into the shader directory to override them.
const GLSL_CLAMP_HIGHLIGHTS: &str = r#"// PrismPlay Anime4K-compatible Clamp Highlights pass
//!DESC Anime4K-Clamp-Highlights
//!HOOK MAIN
//!BIND HOOKED
//!SAVE CLAMP_STATS

vec4 hook() {
    vec3 c = HOOKED_texOff(vec2(0.0, 0.0)).rgb;
    float mx = max(max(c.r, c.g), c.b);
    return vec4(c, mx);
}

//!DESC Anime4K-Clamp-Apply
//!HOOK MAIN
//!BIND HOOKED
//!BIND CLAMP_STATS

vec4 hook() {
    vec4 center = HOOKED_texOff(vec2(0.0, 0.0));
    vec3 n0 = CLAMP_STATS_texOff(vec2(-1.0,  0.0)).rgb;
    vec3 n1 = CLAMP_STATS_texOff(vec2( 1.0,  0.0)).rgb;
    vec3 n2 = CLAMP_STATS_texOff(vec2( 0.0, -1.0)).rgb;
    vec3 n3 = CLAMP_STATS_texOff(vec2( 0.0,  1.0)).rgb;
    vec3 d0 = CLAMP_STATS_texOff(vec2(-1.0, -1.0)).rgb;
    vec3 d1 = CLAMP_STATS_texOff(vec2( 1.0, -1.0)).rgb;
    vec3 d2 = CLAMP_STATS_texOff(vec2(-1.0,  1.0)).rgb;
    vec3 d3 = CLAMP_STATS_texOff(vec2( 1.0,  1.0)).rgb;
    vec3 hi = max(max(max(n0, n1), max(n2, n3)), max(max(d0, d1), max(d2, d3))) * 1.06;
    vec3 lo = min(min(min(n0, n1), min(n2, n3)), min(min(d0, d1), min(d2, d3))) * 0.94;
    return vec4(clamp(center.rgb, min(center.rgb, lo), max(lo, min(center.rgb, hi))), center.a);
}
"#;

const GLSL_RESTORE_LIGHT: &str = r#"// PrismPlay Anime4K-compatible Adaptive Restore + Analytical RCAS (Fast/Light)
//!DESC Anime4K-Restore-M
//!HOOK MAIN
//!BIND HOOKED

float a4k_luma(vec3 c) {
    return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec4 hook() {
    vec4 c = HOOKED_texOff(vec2(0.0, 0.0));
    vec3 n = HOOKED_texOff(vec2( 0.0, -1.0)).rgb;
    vec3 s = HOOKED_texOff(vec2( 0.0,  1.0)).rgb;
    vec3 e = HOOKED_texOff(vec2( 1.0,  0.0)).rgb;
    vec3 w = HOOKED_texOff(vec2(-1.0,  0.0)).rgb;
    vec3 nw = HOOKED_texOff(vec2(-1.0, -1.0)).rgb;
    vec3 ne = HOOKED_texOff(vec2( 1.0, -1.0)).rgb;
    vec3 sw = HOOKED_texOff(vec2(-1.0,  1.0)).rgb;
    vec3 se = HOOKED_texOff(vec2( 1.0,  1.0)).rgb;

    float lc = a4k_luma(c.rgb);
    float ln = a4k_luma(n);
    float ls = a4k_luma(s);
    float le = a4k_luma(e);
    float lw = a4k_luma(w);

    float gx = (a4k_luma(ne) + 2.0 * le + a4k_luma(se)) - (a4k_luma(nw) + 2.0 * lw + a4k_luma(sw));
    float gy = (a4k_luma(sw) + 2.0 * ls + a4k_luma(se)) - (a4k_luma(nw) + 2.0 * ln + a4k_luma(ne));
    float edge = clamp(sqrt(gx * gx + gy * gy), 0.0, 1.0);

    // Bilateral mosquito-noise smoothing strictly on flat compression macroblocks
    float wn = exp(-abs(ln - lc) * 28.0);
    float ws = exp(-abs(ls - lc) * 28.0);
    float we = exp(-abs(le - lc) * 28.0);
    float ww = exp(-abs(lw - lc) * 28.0);
    vec3 bilateral = (c.rgb + n * wn + s * ws + e * we + w * ww) / (1.0 + wn + ws + we + ww);
    float denoiseAmt = smoothstep(0.035, 0.008, edge) * 0.22;
    vec3 base = mix(c.rgb, bilateral, denoiseAmt);

    // Analytical Robust Contrast-Adaptive Sharpening (RCAS) — mathematically ring-free
    vec3 mn4 = min(min(n, s), min(e, w));
    vec3 mx4 = max(max(n, s), max(e, w));
    vec3 mnAll = min(mn4, base);
    vec3 mxAll = max(mx4, base);

    vec3 hitMin = mnAll / max(4.0 * mxAll, vec3(1e-4));
    vec3 hitMax = (1.0 - mxAll) / max(4.0 * (1.0 - mnAll), vec3(1e-4));
    vec3 lobe = max(-min(hitMin, hitMax), vec3(-0.19));
    float edgeGate = smoothstep(0.012, 0.09, edge);
    vec3 wSharp = lobe * (0.45 + 0.55 * edgeGate);

    vec3 rcas = (wSharp * (n + s + e + w) + base) / max(1.0 + 4.0 * wSharp, vec3(0.25));
    return vec4(clamp(rcas, 0.0, 1.0), c.a);
}
"#;

const GLSL_RESTORE_STRONG: &str = r#"// PrismPlay Anime4K-compatible Gradient-Guided Deblur + Restore (Mode A / Mode A+A)
//!DESC Anime4K-Restore-LumaGrad
//!HOOK MAIN
//!BIND HOOKED
//!SAVE A4K_GRAD

float a4k_luma(vec3 c) {
    return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec4 hook() {
    float tl = a4k_luma(HOOKED_texOff(vec2(-1.0, -1.0)).rgb);
    float tc = a4k_luma(HOOKED_texOff(vec2( 0.0, -1.0)).rgb);
    float tr = a4k_luma(HOOKED_texOff(vec2( 1.0, -1.0)).rgb);
    float ml = a4k_luma(HOOKED_texOff(vec2(-1.0,  0.0)).rgb);
    float mc = a4k_luma(HOOKED_texOff(vec2( 0.0,  0.0)).rgb);
    float mr = a4k_luma(HOOKED_texOff(vec2( 1.0,  0.0)).rgb);
    float bl = a4k_luma(HOOKED_texOff(vec2(-1.0,  1.0)).rgb);
    float bc = a4k_luma(HOOKED_texOff(vec2( 0.0,  1.0)).rgb);
    float br = a4k_luma(HOOKED_texOff(vec2( 1.0,  1.0)).rgb);

    float gx = (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl);
    float gy = (bl + 2.0 * bc + br) - (tl + 2.0 * tc + tr);
    float mag = sqrt(gx * gx + gy * gy);
    return vec4(gx, gy, mag, mc);
}

//!DESC Anime4K-Restore-CNN-VL
//!HOOK MAIN
//!BIND HOOKED
//!BIND A4K_GRAD

vec4 hook() {
    vec4 c = HOOKED_texOff(vec2(0.0, 0.0));
    vec4 g0 = A4K_GRAD_texOff(vec2(0.0, 0.0));
    float mag = g0.z;
    float lc = g0.w;

    vec3 tl = HOOKED_texOff(vec2(-1.0, -1.0)).rgb;
    vec3 tc = HOOKED_texOff(vec2( 0.0, -1.0)).rgb;
    vec3 tr = HOOKED_texOff(vec2( 1.0, -1.0)).rgb;
    vec3 ml = HOOKED_texOff(vec2(-1.0,  0.0)).rgb;
    vec3 mr = HOOKED_texOff(vec2( 1.0,  0.0)).rgb;
    vec3 bl = HOOKED_texOff(vec2(-1.0,  1.0)).rgb;
    vec3 bc = HOOKED_texOff(vec2( 0.0,  1.0)).rgb;
    vec3 br = HOOKED_texOff(vec2( 1.0,  1.0)).rgb;

    // 1. Bilateral H.264/HEVC block & mosquito denoise in low-gradient zones
    float ltc = A4K_GRAD_texOff(vec2( 0.0, -1.0)).w;
    float lbc = A4K_GRAD_texOff(vec2( 0.0,  1.0)).w;
    float lml = A4K_GRAD_texOff(vec2(-1.0,  0.0)).w;
    float lmr = A4K_GRAD_texOff(vec2( 1.0,  0.0)).w;
    float wtc = exp(-abs(ltc - lc) * 24.0);
    float wbc = exp(-abs(lbc - lc) * 24.0);
    float wml = exp(-abs(lml - lc) * 24.0);
    float wmr = exp(-abs(lmr - lc) * 24.0);
    vec3 denoised = (c.rgb + tc * wtc + bc * wbc + ml * wml + mr * wmr)
        / (1.0 + wtc + wbc + wml + wmr);
    vec3 base = mix(c.rgb, denoised, smoothstep(0.055, 0.012, mag) * 0.36);

    // 2. Anime4K directional gradient push — thins blurry broadcast/upscaled edge ramps
    vec2 dir = g0.xy / max(mag, 1e-4);
    vec3 cPlus = HOOKED_tex(HOOKED_pos + dir * HOOKED_pt).rgb;
    vec3 cMinus = HOOKED_tex(HOOKED_pos - dir * HOOKED_pt).rgb;
    vec4 gPlus = A4K_GRAD_tex(A4K_GRAD_pos + dir * A4K_GRAD_pt);
    vec4 gMinus = A4K_GRAD_tex(A4K_GRAD_pos - dir * A4K_GRAD_pt);

    // Push sample toward whichever side of the transition ramp has the stronger edge plateau
    float pushStrength = smoothstep(0.035, 0.28, mag) * 0.42;
    vec3 pushed = base;
    if (gPlus.z < mag && gMinus.z > gPlus.z) {
        pushed = mix(base, cPlus, pushStrength * clamp((gMinus.z - gPlus.z) / max(mag, 1e-3), 0.0, 1.0));
    } else if (gMinus.z < mag && gPlus.z > gMinus.z) {
        pushed = mix(base, cMinus, pushStrength * clamp((gPlus.z - gMinus.z) / max(mag, 1e-3), 0.0, 1.0));
    }
    // Curvature shock term pulls blurred mid-ramp pixels toward the nearer extremum without overshoot
    float lap = (gPlus.w + gMinus.w) - 2.0 * lc;
    vec3 targetSide = lap < 0.0 ? cPlus : cMinus;
    pushed = mix(pushed, targetSide, clamp(abs(lap) * 1.35, 0.0, 0.34) * smoothstep(0.04, 0.24, mag));

    // 3. Anti-ringing unsharp detail recovery bounded strictly within 3x3 neighborhood
    vec3 minN = min(min(min(tc, bc), min(ml, mr)), min(min(tl, tr), min(bl, br)));
    vec3 maxN = max(max(max(tc, bc), max(ml, mr)), max(max(tl, tr), max(bl, br)));
    vec3 gauss = (tl + tr + bl + br) * 0.0625 + (tc + ml + mr + bc) * 0.125 + pushed * 0.25;
    vec3 sharp = pushed + (pushed - gauss) * (0.45 + smoothstep(0.03, 0.30, mag) * 0.75);
    vec3 bounded = clamp(sharp, min(minN, base), max(maxN, base));
    return vec4(clamp(bounded, 0.0, 1.0), c.a);
}
"#;

const GLSL_THIN_DARKEN: &str = r#"// PrismPlay Anime4K-compatible Orientation-Aware Line & Contour Refinement
//!DESC Anime4K-Darken-Thin
//!HOOK MAIN
//!BIND HOOKED

float a4k_luma(vec3 c) {
    return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec4 hook() {
    vec4 c = HOOKED_texOff(vec2(0.0, 0.0));
    vec3 n = HOOKED_texOff(vec2( 0.0, -1.0)).rgb;
    vec3 s = HOOKED_texOff(vec2( 0.0,  1.0)).rgb;
    vec3 e = HOOKED_texOff(vec2( 1.0,  0.0)).rgb;
    vec3 w = HOOKED_texOff(vec2(-1.0,  0.0)).rgb;
    vec3 nw = HOOKED_texOff(vec2(-1.0, -1.0)).rgb;
    vec3 ne = HOOKED_texOff(vec2( 1.0, -1.0)).rgb;
    vec3 sw = HOOKED_texOff(vec2(-1.0,  1.0)).rgb;
    vec3 se = HOOKED_texOff(vec2( 1.0,  1.0)).rgb;

    float lc = a4k_luma(c.rgb);
    float o0 = (a4k_luma(n) + a4k_luma(s)) * 0.5;
    float o1 = (a4k_luma(e) + a4k_luma(w)) * 0.5;
    float o2 = (a4k_luma(nw) + a4k_luma(se)) * 0.5;
    float o3 = (a4k_luma(ne) + a4k_luma(sw)) * 0.5;

    // Strongest orthogonal background contrast across 0/45/90/135 deg stroke normals
    float maxOrtho = max(max(o0, o1), max(o2, o3));
    float minOrtho = min(min(o0, o1), min(o2, o3));

    // Crisp dark ink/text strokes and bright caption/logo ridges symmetrically
    float valley = clamp(maxOrtho - lc, 0.0, 1.0);
    float ridge = clamp(lc - minOrtho, 0.0, 1.0);
    float darken = 1.0 - smoothstep(0.025, 0.22, valley) * 0.22;
    float brighten = smoothstep(0.035, 0.26, ridge) * 0.12;
    vec3 refined = c.rgb * darken + vec3(brighten) * c.rgb;
    return vec4(clamp(refined, 0.0, 1.0), c.a);
}
"#;

const GLSL_UPSCALE_TEMPLATE: &str = r#"// PrismPlay Anime4K-compatible 12-Tap Edge-Adaptive Directional Super-Resolution ({SCALE}x)
//!DESC Anime4K-Upscale-x{SCALE_TAG}
//!HOOK MAIN
//!BIND HOOKED
//!WIDTH HOOKED.w {SCALE} *
//!HEIGHT HOOKED.h {SCALE} *
//!WHEN HOOKED.w {SCALE} * 7681 < HOOKED.h {SCALE} * 7681 < * HOOKED.w HOOKED.h * 8300000 < *

float a4k_luma(vec3 c) {
    return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

// Fast polynomial windowed Lanczos2 lobe (FSR EASU approximation, 0 division overhead)
float easu_weight(vec2 d, vec2 dir, vec2 len2, float lob, float clp) {
    vec2 v;
    v.x = (d.x * dir.x + d.y * dir.y) * len2.x;
    v.y = (d.y * dir.x - d.x * dir.y) * len2.y;
    float d2 = min(dot(v, v), clp);
    float wB = 0.4 * d2 - 1.0;
    float wA = lob * d2 - 1.0;
    wB *= wB;
    wA *= wA;
    wB = 1.5625 * wB - 0.5625;
    return wB * wA;
}

void easu_dir(inout vec2 dir, inout float len, float w, float lA, float lB, float lC, float lD, float lE) {
    float lenX = max(abs(lD - lB), abs(lC - lD));
    float dirX = lD - lB;
    dir.x += dirX * w;
    lenX = clamp(abs(dirX) / max(lenX, 1e-5), 0.0, 1.0);
    lenX *= lenX;
    len += lenX * w;

    float lenY = max(abs(lE - lA), abs(lC - lE));
    float dirY = lE - lA;
    dir.y += dirY * w;
    lenY = clamp(abs(dirY) / max(lenY, 1e-5), 0.0, 1.0);
    lenY *= lenY;
    len += lenY * w;
}

vec4 hook() {
    // Map subpixel output coordinate onto exact integer source texel centers (bypasses hardware bilinear blur)
    vec2 fp = HOOKED_pos * HOOKED_size - vec2(0.5);
    vec2 baseFloor = floor(fp);
    vec2 pp = fp - baseFloor;
    vec2 tc = (baseFloor + vec2(0.5)) * HOOKED_pt;
    vec2 pt = HOOKED_pt;

    // 12-tap cross neighborhood around the 2x2 interpolation cell (f, g, j, k)
    //        [b] [c]
    //    [e] [f] [g] [h]
    //    [i] [j] [k] [l]
    //        [n] [o]
    vec3 b = HOOKED_tex(tc + vec2( 0.0, -1.0) * pt).rgb;
    vec3 c = HOOKED_tex(tc + vec2( 1.0, -1.0) * pt).rgb;
    vec3 e = HOOKED_tex(tc + vec2(-1.0,  0.0) * pt).rgb;
    vec4 f4 = HOOKED_tex(tc);
    vec3 f = f4.rgb;
    vec3 g = HOOKED_tex(tc + vec2( 1.0,  0.0) * pt).rgb;
    vec3 h = HOOKED_tex(tc + vec2( 2.0,  0.0) * pt).rgb;
    vec3 i = HOOKED_tex(tc + vec2(-1.0,  1.0) * pt).rgb;
    vec3 j = HOOKED_tex(tc + vec2( 0.0,  1.0) * pt).rgb;
    vec3 k = HOOKED_tex(tc + vec2( 1.0,  1.0) * pt).rgb;
    vec3 l = HOOKED_tex(tc + vec2( 2.0,  1.0) * pt).rgb;
    vec3 n = HOOKED_tex(tc + vec2( 0.0,  2.0) * pt).rgb;
    vec3 o = HOOKED_tex(tc + vec2( 1.0,  2.0) * pt).rgb;

    float lb = a4k_luma(b);
    float lc = a4k_luma(c);
    float le = a4k_luma(e);
    float lf = a4k_luma(f);
    float lg = a4k_luma(g);
    float lh = a4k_luma(h);
    float li = a4k_luma(i);
    float lj = a4k_luma(j);
    float lk = a4k_luma(k);
    float ll = a4k_luma(l);
    float ln = a4k_luma(n);
    float lo = a4k_luma(o);

    // Accumulate subpixel-weighted directional edge gradient & anisotropy across the 2x2 cell
    vec2 dir = vec2(0.0);
    float len = 0.0;
    easu_dir(dir, len, (1.0 - pp.x) * (1.0 - pp.y), lb, le, lg, lf, lj);
    easu_dir(dir, len, pp.x * (1.0 - pp.y),         lc, lf, lh, lg, lk);
    easu_dir(dir, len, (1.0 - pp.x) * pp.y,         lf, li, lk, lj, ln);
    easu_dir(dir, len, pp.x * pp.y,                 lg, lj, ll, lk, lo);

    float dirR = dot(dir, dir);
    if (dirR < 1e-6) {
        dir = vec2(1.0, 0.0);
    } else {
        dir *= inversesqrt(dirR);
    }

    len = len * 0.5;
    len *= len;
    float stretch = dot(dir, dir) / max(abs(dir.x), abs(dir.y));
    vec2 len2 = vec2(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);
    float lob = 0.5 - 0.29 * len;
    float clp = 1.0 / lob;

    // Evaluate anisotropic rotated 12-tap kernel
    vec3 aC = vec3(0.0);
    float aW = 0.0;
    float wb = easu_weight(vec2( 0.0, -1.0) - pp, dir, len2, lob, clp); aC += b * wb; aW += wb;
    float wc = easu_weight(vec2( 1.0, -1.0) - pp, dir, len2, lob, clp); aC += c * wc; aW += wc;
    float we = easu_weight(vec2(-1.0,  0.0) - pp, dir, len2, lob, clp); aC += e * we; aW += we;
    float wf = easu_weight(vec2( 0.0,  0.0) - pp, dir, len2, lob, clp); aC += f * wf; aW += wf;
    float wg = easu_weight(vec2( 1.0,  0.0) - pp, dir, len2, lob, clp); aC += g * wg; aW += wg;
    float wh = easu_weight(vec2( 2.0,  0.0) - pp, dir, len2, lob, clp); aC += h * wh; aW += wh;
    float wi = easu_weight(vec2(-1.0,  1.0) - pp, dir, len2, lob, clp); aC += i * wi; aW += wi;
    float wj = easu_weight(vec2( 0.0,  1.0) - pp, dir, len2, lob, clp); aC += j * wj; aW += wj;
    float wk = easu_weight(vec2( 1.0,  1.0) - pp, dir, len2, lob, clp); aC += k * wk; aW += wk;
    float wl = easu_weight(vec2( 2.0,  1.0) - pp, dir, len2, lob, clp); aC += l * wl; aW += wl;
    float wn = easu_weight(vec2( 0.0,  2.0) - pp, dir, len2, lob, clp); aC += n * wn; aW += wn;
    float wo = easu_weight(vec2( 1.0,  2.0) - pp, dir, len2, lob, clp); aC += o * wo; aW += wo;

    // Deringing clamp within local 2x2 cell prevents Lanczos negative-lobe halos
    vec3 min4 = min(min(f, g), min(j, k));
    vec3 max4 = max(max(f, g), max(j, k));
    vec3 upscaled = clamp(aC / max(aW, 1e-5), min4, max4);

    // Preset-calibrated subpixel contrast crispness (bounded so zero clipping/ringing occurs)
    vec3 cellAvg = (f + g + j + k) * 0.25;
    vec3 outerAvg = (b + c + e + h + i + l + n + o) * 0.125;
    vec3 crisped = upscaled + (upscaled - mix(cellAvg, outerAvg, 0.35)) * ({SHARP_GAIN} * (0.35 + 0.65 * len));
    vec3 min12 = min(min4, min(min(min(b, c), min(e, h)), min(min(i, l), min(n, o))));
    vec3 max12 = max(max4, max(max(max(b, c), max(e, h)), max(max(i, l), max(n, o))));
    return vec4(clamp(clamp(crisped, min12, max12), 0.0, 1.0), f4.a);
}

//!DESC Anime4K-PostKernel-RCAS-x{SCALE_TAG}
//!HOOK POSTKERNEL
//!BIND HOOKED

float a4k_pk_luma(vec3 c) {
    return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec4 hook() {
    vec4 c = HOOKED_texOff(vec2(0.0, 0.0));
    vec3 n = HOOKED_texOff(vec2( 0.0, -1.0)).rgb;
    vec3 s = HOOKED_texOff(vec2( 0.0,  1.0)).rgb;
    vec3 e = HOOKED_texOff(vec2( 1.0,  0.0)).rgb;
    vec3 w = HOOKED_texOff(vec2(-1.0,  0.0)).rgb;
    vec3 nw = HOOKED_texOff(vec2(-1.0, -1.0)).rgb;
    vec3 ne = HOOKED_texOff(vec2( 1.0, -1.0)).rgb;
    vec3 sw = HOOKED_texOff(vec2(-1.0,  1.0)).rgb;
    vec3 se = HOOKED_texOff(vec2( 1.0,  1.0)).rgb;

    float gx = (a4k_pk_luma(ne) + 2.0 * a4k_pk_luma(e) + a4k_pk_luma(se))
             - (a4k_pk_luma(nw) + 2.0 * a4k_pk_luma(w) + a4k_pk_luma(sw));
    float gy = (a4k_pk_luma(sw) + 2.0 * a4k_pk_luma(s) + a4k_pk_luma(se))
             - (a4k_pk_luma(nw) + 2.0 * a4k_pk_luma(n) + a4k_pk_luma(ne));
    float edge = clamp(sqrt(gx * gx + gy * gy), 0.0, 1.0);

    // Analytical 1:1 viewport-pixel RCAS — preserves crispness even when supersampled frames
    // are downscaled into a windowed TV Live viewport, with zero clipping or halo overshoot.
    vec3 mn4 = min(min(n, s), min(e, w));
    vec3 mx4 = max(max(n, s), max(e, w));
    vec3 mnAll = min(mn4, c.rgb);
    vec3 mxAll = max(mx4, c.rgb);

    vec3 hitMin = mnAll / max(4.0 * mxAll, vec3(1e-4));
    vec3 hitMax = (1.0 - mxAll) / max(4.0 * (1.0 - mnAll), vec3(1e-4));
    vec3 lobe = max(-min(hitMin, hitMax), vec3(-0.20));
    float strength = clamp({POST_RCAS_GAIN} * (0.35 + 0.65 * smoothstep(0.015, 0.14, edge)), 0.0, 1.0);
    vec3 wSharp = lobe * strength;

    vec3 rcas = (wSharp * (n + s + e + w) + c.rgb) / max(1.0 + 4.0 * wSharp, vec3(0.25));
    return vec4(clamp(rcas, 0.0, 1.0), c.a);
}
"#;

const GLSL_DEHALO_PASS: &str = r#"// PrismPlay Anime4K-compatible Outer-Ring Dehalo / Anti-Ringing pass
//!DESC Anime4K-Dehalo
//!HOOK MAIN
//!BIND HOOKED

vec4 hook() {
    vec4 c = HOOKED_texOff(vec2(0.0, 0.0));
    vec3 n1 = HOOKED_texOff(vec2( 0.0, -1.0)).rgb;
    vec3 s1 = HOOKED_texOff(vec2( 0.0,  1.0)).rgb;
    vec3 e1 = HOOKED_texOff(vec2( 1.0,  0.0)).rgb;
    vec3 w1 = HOOKED_texOff(vec2(-1.0,  0.0)).rgb;

    // Compare against 2px outer support so true 1px sharp edges are preserved while detached halos are suppressed
    vec3 n2 = HOOKED_texOff(vec2( 0.0, -2.0)).rgb;
    vec3 s2 = HOOKED_texOff(vec2( 0.0,  2.0)).rgb;
    vec3 e2 = HOOKED_texOff(vec2( 2.0,  0.0)).rgb;
    vec3 w2 = HOOKED_texOff(vec2(-2.0,  0.0)).rgb;

    vec3 min1 = min(min(n1, s1), min(e1, w1));
    vec3 max1 = max(max(n1, s1), max(e1, w1));
    vec3 min2 = min(min1, min(min(n2, s2), min(e2, w2)));
    vec3 max2 = max(max1, max(max(n2, s2), max(e2, w2)));

    vec3 clampedOuter = clamp(c.rgb, min2, max2);
    vec3 overshoot = abs(c.rgb - clampedOuter);
    float haloAmt = smoothstep(0.015, 0.10, max(max(overshoot.r, overshoot.g), overshoot.b)) * 0.75;
    return vec4(mix(c.rgb, clampedOuter, haloAmt), c.a);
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
        } else if (norm_scale - 3.0).abs() < 0.05 {
            "3.0"
        } else if (norm_scale - 4.0).abs() < 0.05 {
            "4.0"
        } else {
            "2.0"
        };
        let (sharp_gain, post_rcas_gain) = match norm_mode {
            "mode_aa" => ("0.90", "0.92"),
            "mode_a" => ("0.84", "0.85"),
            "mode_bb" => ("0.74", "0.84"),
            "mode_ca" => ("0.70", "0.82"),
            "mode_b" => ("0.66", "0.76"),
            _ => ("0.56", "0.72"),
        };
        let upscale_code = GLSL_UPSCALE_TEMPLATE
            .replace("{SCALE}", scale_expr)
            .replace("{SCALE_TAG}", scale_tag)
            .replace("{SHARP_GAIN}", sharp_gain)
            .replace("{POST_RCAS_GAIN}", post_rcas_gain);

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
            "mode_aa" => vec![clamp, restore_vl, darken, upscale, restore_m, dehalo],
            "mode_bb" => vec![clamp, restore_m.clone(), darken, upscale, restore_m, dehalo],
            "mode_ca" => vec![clamp, restore_m.clone(), upscale, restore_m, dehalo],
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

    #[test]
    fn upgrades_legacy_builtin_shaders_and_allows_windowed_supersampling() {
        let dir = tempdir().unwrap();
        let mgr = ShaderManager::new(dir.path().to_path_buf()).unwrap();
        let legacy = dir.path().join("Anime4K_Upscale_mode_ca_x2.glsl");
        std::fs::write(
            &legacy,
            "// PrismPlay Anime4K-compatible Edge-Directed CAS Upscaler (2x)\n//!WHEN OUTPUT.w HOOKED.w / 1.1 >\n",
        )
        .unwrap();

        let (m, s, paths) = mgr.resolve_shader_paths("mode_ca", 2.0).unwrap();
        assert_eq!(m, "mode_ca");
        assert!((s - 2.0).abs() < 0.01);
        let upgraded = std::fs::read_to_string(&legacy).unwrap();
        assert!(!upgraded.contains("OUTPUT.w HOOKED.w / 1.1 >"));
        assert!(upgraded.contains("easu_weight"));
        for p in &paths {
            let body = std::fs::read_to_string(p).unwrap();
            assert!(!body.contains("texOff(0)"));
        }
    }
}
