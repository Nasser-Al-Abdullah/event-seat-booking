import path from 'node:path';
import type { NextConfig } from 'next';

const config: NextConfig = {
  output: 'standalone', // a small server with only the files it needs, for the Docker image
  outputFileTracingRoot: path.join(__dirname, '../..'), // npm workspaces keep node_modules at the root
};

export default config;
