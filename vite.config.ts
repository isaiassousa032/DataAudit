import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {
  const isDesktopRenderer = mode === 'desktop';

  return {
    base: isDesktopRenderer ? './' : '/',
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    worker: {
      format: 'es',
    },
    build: {
      outDir: isDesktopRenderer ? 'dist-renderer' : 'dist-web',
      emptyOutDir: true,
      chunkSizeWarningLimit: 1500,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/monaco-editor') || id.includes('@monaco-editor')) {
              return 'monaco';
            }
            if (id.includes('node_modules/@duckdb')) {
              return 'duckdb';
            }
            if (id.includes('node_modules/exceljs')) {
              return 'exceljs';
            }
          },
        },
      },
    },
    optimizeDeps: {
      exclude: ['@duckdb/duckdb-wasm', '@duckdb/node-api'],
    },
  };
});
