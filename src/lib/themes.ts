/**
 * Built-in dual-mode runtime themes driven by RGB CSS variables (`--brand-*`, `--brand2-*`).
 * Semantic status greens (`emerald-*`/`green-*`) stay untouched so success/online badges
 * remain semantically meaningful regardless of the active accent theme.
 * Preserves transparent `body` cutout regions when embedded libmpv OpenGL host is active.
 */

export type BuiltInThemeId =
  | 'default'
  | 'dark_blue'
  | 'purple_dream'
  | 'green_forest'
  | 'orange_sunset'
  | 'pink_candy'
  | 'cyan_ocean';

export interface BuiltInThemeDef {
  id: BuiltInThemeId;
  name: string;
  description: string;
  color: string;
  swatch: string;
  lightBg: string;
  darkBg: string;
  css: string;
}

interface BrandScale {
  50: string;
  100: string;
  200: string;
  300: string;
  400: string;
  500: string;
  600: string;
  700: string;
  800: string;
  900: string;
  950: string;
}

interface Brand2Scale {
  300: string;
  400: string;
  500: string;
  600: string;
}

function buildThemeCss(opts: {
  brand: BrandScale;
  brand2: Brand2Scale;
  lightPrimary: string;
  lightHover: string;
  lightBg: string;
  lightBg2: string;
  lightChrome: string;
  lightChromeSolid: string;
  lightText: string;
  lightText2: string;
  lightBorder: string;
  lightGrad: string;
  darkPrimary: string;
  darkHover: string;
  darkBg: string;
  darkBg2: string;
  darkChrome: string;
  darkChromeSolid: string;
  darkText: string;
  darkText2: string;
  darkBorder: string;
  darkGrad: string;
  tintChrome: boolean;
}): string {
  const scaleVars = `
  --brand-50: ${opts.brand[50]};
  --brand-100: ${opts.brand[100]};
  --brand-200: ${opts.brand[200]};
  --brand-300: ${opts.brand[300]};
  --brand-400: ${opts.brand[400]};
  --brand-500: ${opts.brand[500]};
  --brand-600: ${opts.brand[600]};
  --brand-700: ${opts.brand[700]};
  --brand-800: ${opts.brand[800]};
  --brand-900: ${opts.brand[900]};
  --brand-950: ${opts.brand[950]};
  --brand2-300: ${opts.brand2[300]};
  --brand2-400: ${opts.brand2[400]};
  --brand2-500: ${opts.brand2[500]};
  --brand2-600: ${opts.brand2[600]};`;

  const chromeCss = opts.tintChrome
    ? `
:root:not(.dark) aside[data-app-chrome="sidebar"],
:root:not(.dark) header[data-app-chrome="header"],
:root:not(.dark) nav[data-app-chrome="bottom-nav"] {
  background-color: var(--theme-chrome-light) !important;
  border-color: var(--theme-border) !important;
}
:root:not(.dark) aside[data-app-chrome="sidebar"][data-solid-chrome="true"] {
  background-color: var(--theme-chrome-light-solid) !important;
}
.dark aside[data-app-chrome="sidebar"],
.dark header[data-app-chrome="header"],
.dark nav[data-app-chrome="bottom-nav"] {
  background-color: var(--theme-chrome-dark) !important;
  border-color: var(--theme-border) !important;
}
.dark aside[data-app-chrome="sidebar"][data-solid-chrome="true"] {
  background-color: var(--theme-chrome-dark-solid) !important;
}
`
    : '';

  return `
:root {${scaleVars}
}
:root:not(.dark) {
  --theme-primary: ${opts.lightPrimary};
  --theme-primary-hover: ${opts.lightHover};
  --theme-bg: ${opts.lightBg};
  --theme-bg-secondary: ${opts.lightBg2};
  --theme-chrome-light: ${opts.lightChrome};
  --theme-chrome-light-solid: ${opts.lightChromeSolid};
  --theme-text: ${opts.lightText};
  --theme-text-secondary: ${opts.lightText2};
  --theme-border: ${opts.lightBorder};
  --theme-bg-light-grad: ${opts.lightGrad};
}
:root:not(.dark) body:not(.mpv-cutout-active) {
  background: var(--theme-bg-light-grad);
  background-color: var(--theme-bg);
}
.dark {
  --theme-primary: ${opts.darkPrimary};
  --theme-primary-hover: ${opts.darkHover};
  --theme-bg: ${opts.darkBg};
  --theme-bg-secondary: ${opts.darkBg2};
  --theme-chrome-dark: ${opts.darkChrome};
  --theme-chrome-dark-solid: ${opts.darkChromeSolid};
  --theme-text: ${opts.darkText};
  --theme-text-secondary: ${opts.darkText2};
  --theme-border: ${opts.darkBorder};
  --theme-bg-dark-grad: ${opts.darkGrad};
}
.dark body:not(.mpv-cutout-active) {
  background: var(--theme-bg-dark-grad);
  background-color: var(--theme-bg);
}
${chromeCss}`;
}

export const BUILT_IN_THEMES: BuiltInThemeDef[] = [
  {
    id: 'default',
    name: '默认主题',
    description: '经典的翡翠绿影院风格',
    color: '#10b981',
    swatch: 'from-emerald-500 to-teal-400',
    lightBg: '#f8fafc',
    darkBg: '#05080d',
    css: buildThemeCss({
      brand: {
        50: '236 253 245',
        100: '209 250 229',
        200: '167 243 208',
        300: '110 231 183',
        400: '52 211 153',
        500: '16 185 129',
        600: '5 150 105',
        700: '4 120 87',
        800: '6 95 70',
        900: '6 78 59',
        950: '2 44 34',
      },
      brand2: {
        300: '94 234 212',
        400: '45 212 191',
        500: '20 184 166',
        600: '13 148 136',
      },
      lightPrimary: '#059669',
      lightHover: '#047857',
      lightBg: '#f8fafc',
      lightBg2: '#ffffff',
      lightChrome: 'rgba(255, 255, 255, 0.65)',
      lightChromeSolid: 'rgba(255, 255, 255, 0.92)',
      lightText: '#0f172a',
      lightText2: '#475569',
      lightBorder: 'rgba(226, 232, 240, 0.72)',
      lightGrad:
        'radial-gradient(ellipse 80% 45% at 50% -10%, rgba(16, 185, 129, 0.08), transparent 65%), linear-gradient(180deg, #f8fafc 0%, #ffffff 30%, #f8fafc 100%)',
      darkPrimary: '#10b981',
      darkHover: '#059669',
      darkBg: '#05080d',
      darkBg2: '#0f172a',
      darkChrome: 'rgba(17, 24, 39, 0.72)',
      darkChromeSolid: 'rgba(17, 24, 39, 0.92)',
      darkText: '#f1f5f9',
      darkText2: '#94a3b8',
      darkBorder: 'rgba(55, 65, 81, 0.55)',
      darkGrad:
        'radial-gradient(ellipse 80% 42% at 50% -12%, rgba(16, 185, 129, 0.11), transparent 65%), linear-gradient(180deg, #06090f 0%, #000000 45%, #05080d 100%)',
      tintChrome: false,
    }),
  },
  {
    id: 'dark_blue',
    name: '深蓝夜空',
    description: '深邃的蓝色科技风格',
    color: '#3b82f6',
    swatch: 'from-blue-600 to-indigo-500',
    lightBg: '#eff6ff',
    darkBg: '#0b1326',
    css: buildThemeCss({
      brand: {
        50: '239 246 255',
        100: '219 234 254',
        200: '191 219 254',
        300: '147 197 253',
        400: '96 165 250',
        500: '59 130 246',
        600: '37 99 235',
        700: '29 78 216',
        800: '30 64 175',
        900: '30 58 138',
        950: '23 37 84',
      },
      brand2: {
        300: '165 180 252',
        400: '129 140 248',
        500: '99 102 241',
        600: '79 70 229',
      },
      lightPrimary: '#2563eb',
      lightHover: '#1d4ed8',
      lightBg: '#eff6ff',
      lightBg2: '#f5f9ff',
      lightChrome: 'rgba(241, 246, 255, 0.78)',
      lightChromeSolid: 'rgba(241, 246, 255, 0.94)',
      lightText: '#0f172a',
      lightText2: '#3b82f6',
      lightBorder: 'rgba(147, 197, 253, 0.55)',
      lightGrad:
        'radial-gradient(ellipse 80% 48% at 50% -10%, rgba(59, 130, 246, 0.14), transparent 65%), linear-gradient(160deg, #f5f9ff 0%, #eef4ff 48%, #e6f0ff 100%)',
      darkPrimary: '#3b82f6',
      darkHover: '#2563eb',
      darkBg: '#0b1326',
      darkBg2: '#131f3a',
      darkChrome: 'rgba(12, 21, 42, 0.80)',
      darkChromeSolid: 'rgba(12, 21, 42, 0.94)',
      darkText: '#e2e8f0',
      darkText2: '#94a3b8',
      darkBorder: 'rgba(59, 130, 246, 0.24)',
      darkGrad:
        'radial-gradient(ellipse 80% 45% at 50% -12%, rgba(59, 130, 246, 0.18), transparent 65%), linear-gradient(160deg, #070d1c 0%, #0b1428 50%, #0f1b36 100%)',
      tintChrome: true,
    }),
  },
  {
    id: 'purple_dream',
    name: '紫色梦境',
    description: '神秘的紫色渐变风格',
    color: '#8b5cf6',
    swatch: 'from-purple-600 to-fuchsia-500',
    lightBg: '#f5f3ff',
    darkBg: '#130924',
    css: buildThemeCss({
      brand: {
        50: '245 243 255',
        100: '237 233 254',
        200: '221 214 254',
        300: '196 181 253',
        400: '167 139 250',
        500: '139 92 246',
        600: '124 58 237',
        700: '109 40 217',
        800: '91 33 182',
        900: '76 29 149',
        950: '46 16 101',
      },
      brand2: {
        300: '240 171 252',
        400: '232 121 249',
        500: '217 70 239',
        600: '192 38 211',
      },
      lightPrimary: '#7c3aed',
      lightHover: '#6d28d9',
      lightBg: '#f5f3ff',
      lightBg2: '#faf8ff',
      lightChrome: 'rgba(248, 244, 255, 0.78)',
      lightChromeSolid: 'rgba(248, 244, 255, 0.94)',
      lightText: '#1e1b4b',
      lightText2: '#7c3aed',
      lightBorder: 'rgba(196, 181, 253, 0.58)',
      lightGrad:
        'radial-gradient(ellipse 80% 48% at 50% -10%, rgba(139, 92, 246, 0.14), transparent 65%), linear-gradient(160deg, #faf8ff 0%, #f5f0ff 50%, #efe8ff 100%)',
      darkPrimary: '#a78bfa',
      darkHover: '#8b5cf6',
      darkBg: '#130924',
      darkBg2: '#1f113a',
      darkChrome: 'rgba(20, 10, 38, 0.80)',
      darkChromeSolid: 'rgba(20, 10, 38, 0.94)',
      darkText: '#f3e8ff',
      darkText2: '#c4b5fd',
      darkBorder: 'rgba(139, 92, 246, 0.28)',
      darkGrad:
        'radial-gradient(ellipse 80% 45% at 50% -12%, rgba(167, 139, 250, 0.19), transparent 65%), linear-gradient(160deg, #0d0619 0%, #150a28 52%, #1d0e36 100%)',
      tintChrome: true,
    }),
  },
  {
    id: 'green_forest',
    name: '翠绿森林',
    description: '清新的绿色自然风格',
    color: '#22c55e',
    swatch: 'from-green-600 to-lime-500',
    lightBg: '#f0fdf4',
    darkBg: '#041d14',
    css: buildThemeCss({
      brand: {
        50: '240 253 244',
        100: '220 252 231',
        200: '187 247 208',
        300: '134 239 172',
        400: '74 222 128',
        500: '34 197 94',
        600: '22 163 74',
        700: '21 128 61',
        800: '22 101 52',
        900: '20 83 45',
        950: '5 46 22',
      },
      brand2: {
        300: '190 242 100',
        400: '163 230 53',
        500: '132 204 22',
        600: '101 163 13',
      },
      lightPrimary: '#16a34a',
      lightHover: '#15803d',
      lightBg: '#f0fdf4',
      lightBg2: '#f6fef9',
      lightChrome: 'rgba(241, 252, 245, 0.78)',
      lightChromeSolid: 'rgba(241, 252, 245, 0.94)',
      lightText: '#052e16',
      lightText2: '#16a34a',
      lightBorder: 'rgba(134, 239, 172, 0.60)',
      lightGrad:
        'radial-gradient(ellipse 80% 48% at 50% -10%, rgba(34, 197, 94, 0.14), transparent 65%), linear-gradient(160deg, #f6fef9 0%, #eefcf3 50%, #e4f8eb 100%)',
      darkPrimary: '#22c55e',
      darkHover: '#16a34a',
      darkBg: '#041d14',
      darkBg2: '#072c1e',
      darkChrome: 'rgba(5, 31, 22, 0.80)',
      darkChromeSolid: 'rgba(5, 31, 22, 0.94)',
      darkText: '#dcfce7',
      darkText2: '#86efac',
      darkBorder: 'rgba(34, 197, 94, 0.25)',
      darkGrad:
        'radial-gradient(ellipse 80% 45% at 50% -12%, rgba(34, 197, 94, 0.18), transparent 65%), linear-gradient(160deg, #03150e 0%, #052016 52%, #082d1f 100%)',
      tintChrome: true,
    }),
  },
  {
    id: 'orange_sunset',
    name: '橙色日落',
    description: '温暖的橙色日落风格',
    color: '#f97316',
    swatch: 'from-orange-500 to-amber-400',
    lightBg: '#fff7ed',
    darkBg: '#1b0b04',
    css: buildThemeCss({
      brand: {
        50: '255 247 237',
        100: '255 237 213',
        200: '254 215 170',
        300: '253 186 116',
        400: '251 146 60',
        500: '249 115 22',
        600: '234 88 12',
        700: '194 65 12',
        800: '154 52 18',
        900: '124 45 18',
        950: '67 20 7',
      },
      brand2: {
        300: '252 211 77',
        400: '251 191 36',
        500: '245 158 11',
        600: '217 119 6',
      },
      lightPrimary: '#ea580c',
      lightHover: '#c2410c',
      lightBg: '#fff7ed',
      lightBg2: '#fffaf5',
      lightChrome: 'rgba(255, 248, 240, 0.78)',
      lightChromeSolid: 'rgba(255, 248, 240, 0.94)',
      lightText: '#431407',
      lightText2: '#ea580c',
      lightBorder: 'rgba(253, 186, 116, 0.62)',
      lightGrad:
        'radial-gradient(ellipse 80% 48% at 50% -10%, rgba(249, 115, 22, 0.14), transparent 65%), linear-gradient(160deg, #fffaf5 0%, #fff4e8 50%, #ffedd9 100%)',
      darkPrimary: '#f97316',
      darkHover: '#ea580c',
      darkBg: '#1b0b04',
      darkBg2: '#2b1207',
      darkChrome: 'rgba(29, 12, 5, 0.80)',
      darkChromeSolid: 'rgba(29, 12, 5, 0.94)',
      darkText: '#ffedd5',
      darkText2: '#fdba74',
      darkBorder: 'rgba(249, 115, 22, 0.26)',
      darkGrad:
        'radial-gradient(ellipse 80% 45% at 50% -12%, rgba(249, 115, 22, 0.18), transparent 65%), linear-gradient(160deg, #140803 0%, #1e0c05 52%, #2c1207 100%)',
      tintChrome: true,
    }),
  },
  {
    id: 'pink_candy',
    name: '粉色糖果',
    description: '甜美的粉色糖果风格',
    color: '#ec4899',
    swatch: 'from-pink-500 to-rose-400',
    lightBg: '#fdf2f8',
    darkBg: '#1c0510',
    css: buildThemeCss({
      brand: {
        50: '253 242 248',
        100: '252 231 243',
        200: '251 207 232',
        300: '249 168 212',
        400: '244 114 182',
        500: '236 72 153',
        600: '219 39 119',
        700: '190 24 93',
        800: '157 23 77',
        900: '131 24 67',
        950: '80 7 36',
      },
      brand2: {
        300: '253 164 175',
        400: '251 113 133',
        500: '244 63 94',
        600: '225 29 72',
      },
      lightPrimary: '#db2777',
      lightHover: '#be185d',
      lightBg: '#fdf2f8',
      lightBg2: '#fff7fb',
      lightChrome: 'rgba(254, 244, 250, 0.78)',
      lightChromeSolid: 'rgba(254, 244, 250, 0.94)',
      lightText: '#500724',
      lightText2: '#db2777',
      lightBorder: 'rgba(249, 168, 212, 0.58)',
      lightGrad:
        'radial-gradient(ellipse 80% 48% at 50% -10%, rgba(236, 72, 153, 0.14), transparent 65%), linear-gradient(160deg, #fff7fb 0%, #fdf0f7 50%, #fce7f3 100%)',
      darkPrimary: '#ec4899',
      darkHover: '#db2777',
      darkBg: '#1c0510',
      darkBg2: '#2d091a',
      darkChrome: 'rgba(30, 6, 18, 0.80)',
      darkChromeSolid: 'rgba(30, 6, 18, 0.94)',
      darkText: '#fce7f3',
      darkText2: '#fbcfe8',
      darkBorder: 'rgba(236, 72, 153, 0.26)',
      darkGrad:
        'radial-gradient(ellipse 80% 45% at 50% -12%, rgba(236, 72, 153, 0.18), transparent 65%), linear-gradient(160deg, #14040c 0%, #1f0612 52%, #2e091b 100%)',
      tintChrome: true,
    }),
  },
  {
    id: 'cyan_ocean',
    name: '青色海洋',
    description: '清爽的青色海洋风格',
    color: '#06b6d4',
    swatch: 'from-cyan-500 to-sky-400',
    lightBg: '#ecfeff',
    darkBg: '#04161e',
    css: buildThemeCss({
      brand: {
        50: '236 254 255',
        100: '207 250 254',
        200: '165 243 252',
        300: '103 232 249',
        400: '34 211 238',
        500: '6 182 212',
        600: '8 145 178',
        700: '14 116 144',
        800: '21 94 117',
        900: '22 78 99',
        950: '8 51 68',
      },
      brand2: {
        300: '125 211 252',
        400: '56 189 248',
        500: '14 165 233',
        600: '2 132 199',
      },
      lightPrimary: '#0891b2',
      lightHover: '#0e7490',
      lightBg: '#ecfeff',
      lightBg2: '#f4fdff',
      lightChrome: 'rgba(240, 252, 255, 0.78)',
      lightChromeSolid: 'rgba(240, 252, 255, 0.94)',
      lightText: '#083344',
      lightText2: '#0891b2',
      lightBorder: 'rgba(103, 232, 249, 0.60)',
      lightGrad:
        'radial-gradient(ellipse 80% 48% at 50% -10%, rgba(6, 182, 212, 0.14), transparent 65%), linear-gradient(160deg, #f4fdff 0%, #eafbff 50%, #e0f8fe 100%)',
      darkPrimary: '#06b6d4',
      darkHover: '#0891b2',
      darkBg: '#04161e',
      darkBg2: '#072330',
      darkChrome: 'rgba(5, 24, 33, 0.80)',
      darkChromeSolid: 'rgba(5, 24, 33, 0.94)',
      darkText: '#cffafe',
      darkText2: '#67e8f9',
      darkBorder: 'rgba(6, 182, 212, 0.25)',
      darkGrad:
        'radial-gradient(ellipse 80% 45% at 50% -12%, rgba(6, 182, 212, 0.18), transparent 65%), linear-gradient(160deg, #031017 0%, #051923 52%, #082534 100%)',
      tintChrome: true,
    }),
  },
];

function parseHexToUnitRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 6) {
    const n = Number.parseInt(clean, 16);
    if (Number.isFinite(n)) {
      return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255];
    }
  }
  return [5 / 255, 8 / 255, 13 / 255];
}

export function resolveThemeBgRgb(params: {
  theme: string;
  builtInTheme: string;
  enableBuiltInTheme: boolean;
}): [number, number, number] {
  const fallbackDefault = BUILT_IN_THEMES[0];
  const preset = params.enableBuiltInTheme
    ? BUILT_IN_THEMES.find((t) => t.id === params.builtInTheme) || fallbackDefault
    : fallbackDefault;
  const hex = params.theme === 'light' ? preset.lightBg : preset.darkBg;
  return parseHexToUnitRgb(hex);
}

export function applyRuntimeTheme(params: {
  builtInTheme: string;
  enableBuiltInTheme: boolean;
  customCss: string;
}): void {
  if (typeof document === 'undefined') return;
  const styleId = 'prismplay-runtime-theme';
  let el = document.getElementById(styleId) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = styleId;
    document.head.appendChild(el);
  }
  const fallbackDefault = BUILT_IN_THEMES[0];
  const preset = BUILT_IN_THEMES.find((t) => t.id === params.builtInTheme) || fallbackDefault;
  const presetCss = params.enableBuiltInTheme ? preset.css : fallbackDefault.css;
  const extraCss = params.customCss?.trim() || '';
  el.textContent = [presetCss, extraCss].filter(Boolean).join('\n\n');
  const activeId = params.enableBuiltInTheme ? preset.id : 'custom';
  document.documentElement.dataset.prismTheme = activeId;
}
