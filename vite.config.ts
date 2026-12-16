import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { defineConfig, type Plugin, type ResolvedConfig } from 'vite';

function stampServiceWorkerBuildId(): Plugin {
  let resolvedConfig: ResolvedConfig | null = null;
  return {
    name: 'aria-sw-build-id',
    apply: 'build',
    configResolved(config) {
      resolvedConfig = config;
    },
    closeBundle() {
      const rootDir = resolvedConfig?.root || __dirname;
      const outDir = resolvedConfig?.build?.outDir || 'dist';
      const distDir = path.resolve(rootDir, outDir);
      const swPath = path.join(distDir, 'sw.js');
      if (!fs.existsSync(swPath)) {
        return;
      }

      const indexHtmlPath = path.join(distDir, 'index.html');
      const htmlHash = fs.existsSync(indexHtmlPath)
        ? crypto.createHash('sha256').update(fs.readFileSync(indexHtmlPath)).digest('hex').slice(0, 8)
        : 'nohtml';
      const buildId = `strides-${Date.now().toString(36)}-${htmlHash}-${crypto.randomBytes(3).toString('hex')}`;

      const existingSw = fs
        .readFileSync(swPath, 'utf8')
        .replace(/^self\.__ARIA_BUILD_ID__\s*=\s*['"][^'"]*['"];\r?\n?/, '');
      const stampedSw = `self.__ARIA_BUILD_ID__ = '${buildId}';\n${existingSw}`;
      fs.writeFileSync(swPath, stampedSw, 'utf8');
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss(), stampServiceWorkerBuildId()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            'react-vendor': ['react', 'react-dom'],
            'firebase-vendor': ['firebase/app', 'firebase/auth', 'firebase/firestore'],
            'markdown-vendor': ['react-markdown', 'remark-gfm'],
            'icons-vendor': ['lucide-react'],
          },
        },
      },
    },
    server: {
      host: '0.0.0.0',
      allowedHosts: true as const,
      hmr: false, // Disable HMR to prevent mobile websocket crashes
      ws: false as const,
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.ENABLE_HMR === 'true' ? {} : null,
    },
  };
});
