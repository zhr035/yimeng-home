import { defineConfig } from 'vite';
import path from 'node:path';

export default defineConfig({
  base: '/',
  publicDir: false,
  build: {
    outDir: path.resolve(__dirname, '../dist/public'),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
        },
      },
    },
  },
  server: {
    port: 5175,
    proxy: {
      '/api': 'http://127.0.0.1:3099',
      '/uploads': 'http://127.0.0.1:3099',
      '/fonts': 'http://127.0.0.1:3099',
      '/assets': 'http://127.0.0.1:3099',
      '/favicon.png': 'http://127.0.0.1:3099',
    },
  },
});
