import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('@assistant-ui') || id.includes('assistant-stream') || id.includes('@ai-sdk') || id.includes('/ai/')) {
            return 'vendor-assistant';
          }
          if (id.includes('react-markdown') || id.includes('remark-') || id.includes('micromark') || id.includes('mdast') || id.includes('hast')) {
            return 'vendor-markdown';
          }
          if (id.includes('@radix-ui') || id.includes('cmdk') || id.includes('sonner')) {
            return 'vendor-ui';
          }
          if (id.includes('@tanstack') || id.includes('react-router')) {
            return 'vendor-router-query';
          }
          if (id.includes('lucide-react')) {
            return 'vendor-icons';
          }
          if (id.includes('node_modules/react-dom/') || id.includes('node_modules/react/') || id.includes('node_modules/scheduler/')) {
            return 'vendor-react';
          }
        }
      }
    }
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:3800',
      '/webhooks': 'http://127.0.0.1:3800'
    }
  }
});
