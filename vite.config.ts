import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.ENABLE_HMR === 'true' ? { port: 3000 } : false,
      ...(process.env.ENABLE_HMR === 'true' ? {} : { ws: false as const }),
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.ENABLE_HMR === 'true' ? {} : null,
    },
  };
});
