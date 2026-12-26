import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import vercel from './vercel.json';

const headers = Object.fromEntries(vercel.headers[0].headers.map((h) => [h.key, h.value]));

export default defineConfig({
  plugins: [react()],
  optimizeDeps: { exclude: ['@nymproject/sdk-full-fat'] },
  preview: { headers },
});
