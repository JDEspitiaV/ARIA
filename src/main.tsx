import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary';
import { installGlobalFetchTimeout } from './lib/fetchTimeout';
import './index.css';

installGlobalFetchTimeout(15000);

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  let hadController = Boolean(navigator.serviceWorker.controller);
  let reloaded = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    if (reloaded) return;
    reloaded = true;
    window.location.reload();
  });

  window.addEventListener(
    'load',
    () => {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((registration) => {
          registration.addEventListener('updatefound', () => {
            const newSW = registration.installing;
            if (!newSW) return;
            newSW.addEventListener('statechange', () => {
              if (newSW.state === 'installed' && navigator.serviceWorker.controller) {
                newSW.postMessage({ type: 'SKIP_WAITING' });
              }
            });
          });

          if (registration.waiting && navigator.serviceWorker.controller) {
            registration.waiting.postMessage({ type: 'SKIP_WAITING' });
          }

          const SW_UPDATE_KEY = 'aria_sw_last_update_check';
          const SW_UPDATE_INTERVAL_MS = 30 * 60 * 1000;

          const triggerThrottledUpdate = () => {
            if (document.visibilityState !== 'visible') return;
            try {
              const now = Date.now();
              const lastRaw = window.sessionStorage.getItem(SW_UPDATE_KEY);
              const last = lastRaw ? Number(lastRaw) : 0;
              if (Number.isFinite(last) && now - last < SW_UPDATE_INTERVAL_MS) {
                return;
              }
              window.sessionStorage.setItem(SW_UPDATE_KEY, String(now));
            } catch {
              // Ignore sessionStorage access errors in restricted contexts
            }
            registration.update().catch(() => undefined);
          };

          document.addEventListener('visibilitychange', triggerThrottledUpdate);
        })
        .catch((err) => {
          console.warn('[PWA] Service Worker registration skipped:', err?.message || err);
        });
    },
    { once: true }
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
