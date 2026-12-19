import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // The dev server and the preview server only ever listen on this computer (never --host / 0.0.0.0).
  server: { host: 'localhost' },
  preview: { host: 'localhost' },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.ico', 'favicon.png', 'apple-touch-icon.png', 'logo-wordmark.png'],
      manifest: {
        name: 'Thrive',
        short_name: 'Thrive',
        description: 'A gentle daily companion for building healthy habits.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#FAF6EF',
        theme_color: '#6B9E7A',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        ],
      },
      workbox: {
        navigateFallback: '/index.html',
        // The Nunito font files are part of the app, so they're saved for offline use with everything else.
        globPatterns: ['**/*.{js,css,html,woff2}'],
        // Keep companion images available offline after they've been seen once.
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/pets/'),
            handler: 'CacheFirst',
            options: { cacheName: 'thrive-pets', expiration: { maxEntries: 40 } },
          },
        ],
      },
    }),
  ],
});
