/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['Plus Jakarta Sans', 'system-ui', '-apple-system', 'sans-serif'],
      },
      colors: {
        cyber: {
          dark: '#060709',
          surface: '#0d0f14',
          border: '#1e2530',
        },
        electric: '#4285F4',
        deep: {
          purple: '#a855f7',
          indigo: '#6366f1',
        },
      },
    },
  },
  plugins: [
    require('@tailwindcss/typography'),],
};
