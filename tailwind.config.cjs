module.exports = {
  content: ['./src/renderer/index.html', './src/renderer/src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: { 0: '#0d1117', 1: '#12171f', 2: '#171d27', 3: '#1e2632', 4: '#273142' },
        line: '#2a3445',
        ink: { DEFAULT: '#d7deea', dim: '#93a0b4', faint: '#64718a' },
        brand: { DEFAULT: '#5b9bd5', strong: '#3d7fbd' },
        ok: '#5fae7e', warn: '#d9a441', bad: '#d0605e', devil: '#a98bd6'
      },
      fontFamily: {
        sans: ['Segoe UI', 'Inter', 'system-ui', 'sans-serif'],
        mono: ['Cascadia Mono', 'Consolas', 'monospace']
      }
    }
  },
  plugins: []
};
