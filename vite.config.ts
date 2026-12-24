import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { execSync } from 'child_process'
import { apiPlugin } from './scripts/vite-api-plugin'
import { parseTailnetHosts, resolveTailnetAddress } from './scripts/tailnet'

const commitHash = execSync('git rev-parse HEAD').toString().trim()
process.env.VITE_COMMIT_HASH = commitHash

// https://vitejs.dev/config/
export default defineConfig(async ({ mode }) => {
  // Loopback only, unless TAILNET_HOST names this machine on Tailscale: then
  // the Tailscale address only, and those names are accepted (scripts/tailnet.ts).
  const tailnetHosts = parseTailnetHosts(loadEnv(mode, process.cwd(), '').TAILNET_HOST)
  const host = tailnetHosts.length ? await resolveTailnetAddress(tailnetHosts) : '127.0.0.1'
  const allowedHosts = tailnetHosts.length ? tailnetHosts : undefined
  return {
    // apiPlugin serves /api/* from api/*.ts (Capital.com proxy) in both
    // `npm run dev` and `npm start` (vite preview), using keys from .env.local.
    plugins: [react(), apiPlugin()],
    // The app is served and used same-origin, so no CORS grant at all: Vite's
    // default would let pages on any other localhost port read what it serves.
    server: {
      host,
      allowedHosts,
      port: 3001,
      strictPort: true, // a second copy would send every alert twice
      cors: false,
    },
    preview: {
      host,
      allowedHosts,
      port: 3001,
      strictPort: true, // a second copy would send every alert twice
      cors: false,
    },
  }
})
