// What the service worker stores and what it leaves to the network. vite.config.ts hands these
// values to vite-plugin-pwa; they are plain data so that the rules can be tested without a build.
import type { ManifestOptions, VitePWAOptions } from 'vite-plugin-pwa';

/** One caching rule of the generated service worker, as the plugin takes it. */
export type RuntimeCaching = NonNullable<VitePWAOptions['workbox']['runtimeCaching']>[number];

/** The cache of API answers. Sign-out deletes it (register.ts). */
export const DATA_CACHE = 'sm-data';

/**
 * Only the region snapshots and the instance catalog are stored: the cached answer shows at once
 * and a fresh one is fetched behind it. Everything else (status, series, session, login, and the
 * chat and forecast of later plans) has no rule and always goes to the network.
 * A regular expression, not a function: the build would write a function into the service worker as text.
 */
export const runtimeCaching: RuntimeCaching[] = [
  {
    urlPattern: /\/api\/(?:snapshot\/[a-z0-9-]+|catalog\/instances)$/,
    handler: 'StaleWhileRevalidate',
    options: {
      cacheName: DATA_CACHE,
      // an expired session (401) or a failing server must never be answered from the cache later
      cacheableResponse: { statuses: [200] },
      // the page hears when the answer behind a cached one differs and asks again (register.ts)
      broadcastUpdate: { options: {} },
      expiration: { maxEntries: 16, maxAgeSeconds: 7 * 24 * 60 * 60 },
    },
  },
];

/** Page loads the service worker must not answer with the stored app: they belong to the server. */
export const navigateFallbackDenylist: RegExp[] = [/^\/api\//, /^\/auth\//, /^\/healthz$/];

/** The files of the built app that are stored on install, so that the app opens without a network. */
export const precacheGlobs: string[] = ['**/*.{js,css,html,woff2,png}'];

/**
 * The web app manifest. Name and description repeat 'app.name' and 'app.description' of the Korean
 * messages and the two colors repeat --surface (the top bar) and --bg of the dark theme, the one the
 * app starts in; swConfig.test.ts keeps them equal. This file is loaded by the Vite config, so it imports nothing from the app.
 */
export const manifest: Partial<ManifestOptions> = {
  id: '/',
  name: 'Spot Monitor',
  short_name: 'Spot Monitor',
  description: 'EC2 Spot 가격, placement score, 중단 빈도를 리전별로 보는 대시보드',
  lang: 'ko',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  theme_color: '#11151D',
  background_color: '#0B0E14',
  icons: [
    { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
};
