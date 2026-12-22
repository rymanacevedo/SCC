import { cloudflare } from '@cloudflare/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { reportAssets } from './build/report-assets.ts';

const flowState = process.env.SCC_E2E_STATE;

export default defineConfig(({ command, mode }) => ({
  define: {
    __LOCAL_JOB_SEARCH_DEMO__: command === 'serve' && mode === 'jobs-demo',
  },
  build: { manifest: true },
  plugins: [
    cloudflare({ persistState: flowState ? { path: flowState } : true }),
    tailwindcss(),
    reportAssets(),
  ],
  oxc: { jsx: { runtime: 'automatic', importSource: 'remix/component' } },
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
}));
