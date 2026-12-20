import { cloudflare } from '@cloudflare/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { reportAssets } from './build/report-assets.ts';

// A Flow test run keeps its Durable Objects in a directory of its own.
const flowState = process.env.SCC_E2E_STATE;

export default defineConfig({
  build: { manifest: true },
  plugins: [
    cloudflare({ persistState: flowState ? { path: flowState } : true }),
    tailwindcss(),
    reportAssets(),
  ],
  oxc: { jsx: { runtime: 'automatic', importSource: 'remix/component' } },
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
});
