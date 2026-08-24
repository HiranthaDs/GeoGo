const forms = require('@tailwindcss/forms');
// Reuse one local-first font stack across every application text role.
const sans = ['"Manrope Variable"', 'ui-sans-serif', 'system-ui', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'sans-serif'];

module.exports = {
  // Route views are JavaScript templates, so both HTML and source files are scanned.
  content: ['./index.html', './src/**/*.{js,html}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        'surface-variant': '#edf0f6',
        'on-primary-container': '#29216f',
        outline: '#6b7280',
        background: '#f6f7fb',
        error: '#ba1a1a',
        'mesh-gradient-2': '#00D68F',
        'slate-text': '#58637a',
        'surface-container-lowest': '#ffffff',
        'tertiary-fixed': '#d2e4ff',
        'on-tertiary': '#ffffff',
        'on-surface-variant': '#535b70',
        'on-secondary-fixed': '#002112',
        'inverse-primary': '#c3c0ff',
        'surface-tint': '#4c42e9',
        'on-surface': '#161a26',
        'primary-container': '#e8e5ff',
        'on-secondary-fixed-variant': '#005234',
        'inverse-surface': '#2d3133',
        'inverse-on-surface': '#eef1f4',
        'outline-variant': '#d9dde7',
        'warning-amber': '#FFAD06',
        tertiary: '#455c7a',
        'surface-container-high': '#e9ecf3',
        'surface-container-highest': '#e2e6ef',
        'surface-container': '#f1f3f8',
        'on-error-container': '#93000a',
        'primary-fixed-dim': '#cbc6ff',
        'primary-fixed-variant': '#4036c8',
        'on-tertiary-fixed': '#001c37',
        primary: '#5146e5',
        'on-background': '#161a26',
        'on-primary-fixed-variant': '#3730a3',
        'surface-bright': '#f6f7fb',
        'error-container': '#ffdad6',
        'mesh-gradient-1': '#635BFF',
        'indigo-light': '#80E9FF',
        'on-secondary-container': '#00714a',
        secondary: '#087a5b',
        'secondary-fixed': '#54feb3',
        'on-primary': '#ffffff',
        'on-tertiary-fixed-variant': '#314865',
        'on-secondary': '#ffffff',
        'secondary-fixed-dim': '#27e199',
        'on-error': '#ffffff',
        'on-tertiary-container': '#fafaff',
        'primary-fixed': '#eeecff',
        'secondary-container': '#ddf8ed',
        'tertiary-fixed-dim': '#b0c8eb',
        'tertiary-container': '#5e7594',
        'surface-container-low': '#f8fafc',
        'surface-dim': '#d7dadd',
        surface: '#f6f7fb',
        'on-primary-fixed': '#0f0069'
      },
      borderRadius: {
        DEFAULT: '0.25rem',
        lg: '0.5rem',
        xl: '0.75rem',
        full: '9999px'
      },
      spacing: {
        'margin-desktop': '40px',
        'margin-mobile': '16px',
        'container-max': '1280px',
        gutter: '24px',
        unit: '4px'
      },
      fontFamily: {
        'headline-lg': sans,
        'body-sm': sans,
        'body-lg': sans,
        'label-md': sans,
        'headline-sm': sans,
        'display-lg': sans,
        'headline-md': sans,
        'body-md': sans,
        'headline-lg-mobile': sans
      },
      fontSize: {
        'headline-lg': ['34px', { lineHeight: '42px', letterSpacing: '-0.025em', fontWeight: '750' }],
        'body-sm': ['14px', { lineHeight: '20px', fontWeight: '400' }],
        'body-lg': ['18px', { lineHeight: '28px', fontWeight: '400' }],
        'label-md': ['12px', { lineHeight: '16px', letterSpacing: '0.01em', fontWeight: '700' }],
        'headline-sm': ['20px', { lineHeight: '28px', fontWeight: '600' }],
        'display-lg': ['48px', { lineHeight: '56px', letterSpacing: '-0.02em', fontWeight: '700' }],
        'headline-md': ['24px', { lineHeight: '32px', fontWeight: '600' }],
        'body-md': ['16px', { lineHeight: '24px', fontWeight: '400' }],
        'headline-lg-mobile': ['28px', { lineHeight: '34px', letterSpacing: '-0.02em', fontWeight: '750' }]
      }
    }
  },
  plugins: [forms]
};
