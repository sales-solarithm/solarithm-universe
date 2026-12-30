import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  output: 'export',
  devIndicators: false,
  reactStrictMode: true,
  env: {
    NEXT_PUBLIC_REACH_ENABLE_SERVER_AGGREGATION: 'true',
  },
  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'picsum.photos',
        port: '',
        pathname: '/**',
      },
    ],
  },
  ...(process.env.DISABLE_HMR === 'true'
    ? {
        webpack: (config, { dev }) => {
          if (dev) {
            config.watchOptions = {
              ignored: /.*/,
            };
          }
          return config;
        },
      }
    : {}),
};

export default nextConfig;
