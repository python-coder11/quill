import type { NextConfig } from 'next';

const api = new URL(process.env.API_URL ?? 'http://127.0.0.1:4000');
const config: NextConfig = {
  transpilePackages: ['@quill/shared'],
  poweredByHeader: false,
  agentRules: false,
  devIndicators: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
          },
        ],
      },
    ];
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${api.origin}/:path*` }];
  },
};

export default config;
