const withPWA = require('next-pwa')({
  dest: 'public',
  register: true,
  skipWaiting: true,
  disable: process.env.NODE_ENV === 'development', // Disable in dev to avoid file generation and warnings
  // Offline DATA lives in IndexedDB (src/lib/offline), not in the SW. The SW only needs to
  // open a page shell with no network. So: never cache /api (stale stock, other users' data),
  // cache page navigations only, and src/lib/offline/swCache.ts wipes them on logout.
  // Rules are serialized into sw.js, so the matcher functions must not use outer variables.
  runtimeCaching: [
    {
      urlPattern: ({ request, url, sameOrigin }) =>
        sameOrigin &&
        request.mode === 'navigate' &&
        !url.pathname.startsWith('/api/') &&
        !url.pathname.startsWith('/admin'),
      handler: 'NetworkFirst',
      options: {
        cacheName: 'pages',
        networkTimeoutSeconds: 10,
        expiration: { maxEntries: 50, maxAgeSeconds: 86400 },
        cacheableResponse: { statuses: [200] },
      },
    },
    {
      urlPattern: ({ url, sameOrigin }) =>
        sameOrigin &&
        (url.pathname.startsWith('/_next/image') ||
          /\.(?:png|jpe?g|gif|svg|ico|webp|woff2?)$/i.test(url.pathname)),
      handler: 'CacheFirst',
      options: {
        cacheName: 'static-assets',
        expiration: { maxEntries: 100, maxAgeSeconds: 30 * 86400 },
        cacheableResponse: { statuses: [200] },
      },
    },
  ],
  buildExcludes: [/middleware-manifest\.json$/],
})

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,

  // Note: Electron builds require special handling
  // Static export is not compatible with API routes
  // Electron setup is available but requires running Next.js as a server

  // Baseline security headers (safe defaults that don't break the app).
  // A strict Content-Security-Policy is intentionally deferred (needs per-page nonce work).
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' }, // clickjacking
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
        ],
      },
    ]
  },
}

module.exports = withPWA(nextConfig)