/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: ['class', '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        bg: 'var(--bg-primary)',
        'bg-secondary': 'var(--bg-secondary)',
        card: 'var(--bg-card)',
        elevated: 'var(--bg-elevated)',
        accent: 'var(--accent-primary)',
        'accent-secondary': 'var(--accent-secondary)',
        highlight: 'var(--accent-highlight)',
        'text-primary': 'var(--text-primary)',
        'text-secondary': 'var(--text-secondary)',
        success: 'var(--status-success)',
        warning: 'var(--status-warning)',
        danger: 'var(--status-danger)',
        border: 'var(--border-subtle)',
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'Inter', 'system-ui', 'sans-serif'],
        display: ['"Space Grotesk"', '"Plus Jakarta Sans"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'monospace'],
      },
      boxShadow: {
        glass: '0 8px 32px rgba(4, 10, 24, 0.45)',
        glow: '0 0 28px rgba(67, 217, 197, 0.25)',
        'glow-violet': '0 0 28px rgba(156, 123, 255, 0.22)',
      },
    },
  },
  plugins: [],
};
