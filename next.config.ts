import type { NextConfig } from 'next'

const config: NextConfig = {
  serverExternalPackages: ['better-sqlite3'],
  outputFileTracingIncludes: { '/api/next': ['./data/hellsdj.db'] },
  devIndicators: false,
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  }
}
export default config
