import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  base: '/admin/',
  plugins: [react()],
  build: {
    outDir: path.resolve(__dirname, '../dist/admin'),
    emptyOutDir: true
  },
  server: {
    port: 5178,
    proxy: {
      '/admin/api': 'http://127.0.0.1:3099',
      '/api/public': 'http://127.0.0.1:3099',
      '/uploads': 'http://127.0.0.1:3099',
      '/assets': 'http://127.0.0.1:3099'
    }
  }
});
