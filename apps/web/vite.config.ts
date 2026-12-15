import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  server: {
    port: Number(process.env['WEB_PORT'] ?? 15173),
    strictPort: true,
    proxy: {
      '/api': `http://127.0.0.1:${process.env['API_PORT'] ?? 3000}`,
      '/health': `http://127.0.0.1:${process.env['API_PORT'] ?? 3000}`,
    },
  },
});
