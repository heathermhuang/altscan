/** @type {import('next').NextConfig} */
const nextConfig = {
  // Standalone output — produces a minimal self-contained server (~80MB vs ~500MB).
  // Dramatically reduces base memory footprint on the web service (Render pro, 4 GB; 1280 MB Node heap).
  output: 'standalone',
  // Build-time SSG queries hit the same DB that the indexer is writing. BNB's
  // 36GB transactions table under heavy indexer load can exceed the default
  // 60s timeout. Raise to 180s so builds don't fail during DB contention.
  staticPageGenerationTimeout: 180,
  // Limit build workers to prevent OOM during the Render build
  experimental: {
    workerThreads: false,
    cpus: 1,
    // Keep the ISR/data cache in memory only. On disk, every on-demand page
    // (each /tx/<hash>, /blocks/<n>) wrote .html+.rsc+.meta that is never
    // deleted; crawlers request ~13k distinct tx pages an hour, so the
    // instance's 18 GB temp storage filled and Render evicted it (ETH 4x,
    // BNB 3x, 2026-10-14..18). Build-time prerenders are still read from disk.
    isrFlushToDisk: false,
  },
  // Treat EVERY user agent as an "HTML-limited bot": disables Next 15.2+
  // streaming metadata, so generateMetadata resolves BEFORE the response
  // shell flushes. On dynamic routes (token/address read request data) this
  // is what lets notFound() thrown in generateMetadata produce a real HTTP
  // 404 instead of a streamed-200 soft-404. Cost: TTFB on dynamic pages
  // waits for metadata — a cache()-deduped PK lookup the page needs anyway.
  htmlLimitedBots: /./,
  // Skip ESLint during build — reduces memory and time on Render
  eslint: { ignoreDuringBuilds: true },
  // Nothing renders through next/image (HouseAd uses a plain <img> on purpose),
  // yet /_next/image was live and fetching + decoding whatever `url` it was
  // given — the attack surface of an unauthenticated RCE fixed in 15.5.24.
  // With `unoptimized`, next-server answers that path with a 404 before it
  // validates params or reaches the optimizer (or sharp).
  images: { unoptimized: true },
  transpilePackages: ['@altscan/db', '@altscan/chain-config', '@altscan/explorer-core', '@altscan/settings-schema', '@altscan/oauth'],
  async headers() {
    return [
      // Security headers for all pages
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-DNS-Prefetch-Control', value: 'on' },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
      // Next drops a route's own header when one is set here, so /oauth/authorize is left out: that page sends a stricter
      // policy, whose form-action also names the client's site its form redirects to. 'self' alone blocks the sign-in.
      {
        source: '/:path((?!oauth/authorize$).*)',
        headers: [
          { key: 'Content-Security-Policy', value: `default-src 'self'; script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''} https://www.googletagmanager.com https://www.google-analytics.com https://tagmanager.google.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self' https://api.coincap.io https://api.coingecko.com https://www.google-analytics.com https://analytics.google.com https://stats.g.doubleclick.net https://*.google.com https://*.google.com.hk https://*.doubleclick.net wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'` },
        ],
      },
      // Routes that answer differently for a credential: never kept by a shared cache. Set here rather than in each
      // handler so it also covers their 401, 429 and 500 answers. api-no-store.test.ts finds any route missing from it.
      ...['/api/admin/:path*', '/api/health', '/api/v1/:area(keys|webhooks|watch)/:path*'].map((source) => ({
        source,
        headers: [{ key: 'Cache-Control', value: 'no-store' }],
      })),
    ]
  },
}

export default nextConfig
