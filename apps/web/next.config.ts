import type { NextConfig } from 'next';

const api = new URL(process.env.API_URL ?? 'http://127.0.0.1:4000');
const config: NextConfig = {
  transpilePackages: ['@quill/shared'],
  poweredByHeader: false,
  agentRules: false,
  devIndicators: false,
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${api.origin}/:path*` }];
  },
};

export default config;
