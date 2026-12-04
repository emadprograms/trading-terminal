import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { execSync } from 'child_process'
import { apiPlugin } from './scripts/vite-api-plugin'

const commitHash = execSync('git rev-parse HEAD').toString().trim()
process.env.VITE_COMMIT_HASH = commitHash

// https://vitejs.dev/config/
export default defineConfig(() => {
  return {
    // apiPlugin serves /api/* from api/*.ts (Capital.com proxy) in both
    // `npm run dev` and `npm start` (vite preview), using keys from .env.local.
    plugins: [react(), apiPlugin()],
    server: {
      host: '127.0.0.1',
      port: 3001,
    },
    preview: {
      host: '127.0.0.1',
      port: 3001,
    },
  }
})
