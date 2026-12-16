import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    },
    port: Number(process.env['WEB_PORT'] ?? 15173),
    strictPort: true,
    proxy: {
      '/api': `http://127.0.0.1:${process.env['API_PORT'] ?? 3000}`,
      '/health': `http://127.0.0.1:${process.env['API_PORT'] ?? 3000}`,
    },
  },
});
