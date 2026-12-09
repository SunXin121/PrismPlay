/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          'Inter',
          'PingFang SC',
          'Hiragino Sans GB',
          'Microsoft YaHei',
          'Noto Sans CJK SC',
          'system-ui',
          'sans-serif',
        ],
      },
      colors: {
        brand: {
          50: 'rgb(var(--brand-50) / <alpha-value>)',
          100: 'rgb(var(--brand-100) / <alpha-value>)',
          200: 'rgb(var(--brand-200) / <alpha-value>)',
          300: 'rgb(var(--brand-300) / <alpha-value>)',
          400: 'rgb(var(--brand-400) / <alpha-value>)',
          500: 'rgb(var(--brand-500) / <alpha-value>)',
          600: 'rgb(var(--brand-600) / <alpha-value>)',
          700: 'rgb(var(--brand-700) / <alpha-value>)',
          800: 'rgb(var(--brand-800) / <alpha-value>)',
          900: 'rgb(var(--brand-900) / <alpha-value>)',
          950: 'rgb(var(--brand-950) / <alpha-value>)',
        },
        brand2: {
          300: 'rgb(var(--brand2-300) / <alpha-value>)',
          400: 'rgb(var(--brand2-400) / <alpha-value>)',
          500: 'rgb(var(--brand2-500) / <alpha-value>)',
          600: 'rgb(var(--brand2-600) / <alpha-value>)',
        },
        'theme-bg': 'var(--theme-bg)',
        'theme-surface': 'var(--theme-bg-secondary)',
        'theme-text': 'var(--theme-text)',
        'theme-muted': 'var(--theme-text-secondary)',
        'theme-border': 'var(--theme-border)',
      },
      opacity: {
        8: '0.08',
        12: '0.12',
        18: '0.18',
        22: '0.22',
        48: '0.48',
        58: '0.58',
        62: '0.62',
        68: '0.68',
        78: '0.78',
        88: '0.88',
        92: '0.92',
      },
      animation: {
        'fade-in': 'fadeIn 0.25s ease-out',
        'slide-up': 'slideUp 0.28s cubic-bezier(0.16, 1, 0.3, 1)',
      },
      keyframes: {
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        slideUp: {
          '0%': { opacity: '0', transform: 'translateY(10px) scale(0.98)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
      },
    },
  },
  plugins: [],
};
