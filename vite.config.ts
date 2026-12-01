import { defineConfig, loadEnv } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { relayPlugin } from './server/relay.ts';
import { apiPlugin } from './server/api.ts';

// HTTPS is required so phones can read the gyroscope (DeviceMotion needs a secure context).
// Set HTTP=1 for plain HTTP (desktop play, no certificate warning; phone tilt won't work).
const http = process.env.HTTP === '1';

export default defineConfig(({ mode }) => ({
  // server-only settings (Bachs keys, DB path) come from .env — never exposed to the browser
  plugins: [...(http ? [] : [basicSsl()]), relayPlugin(), apiPlugin(loadEnv(mode, process.cwd(), ''))],
  // allowedHosts: Cloudflare quick tunnels (cloudflared tunnel --url …) give a trusted https://….trycloudflare.com address,
  // which phones can install the app from and reach from any network.
  server: { host: true, port: 5173, allowedHosts: ['.trycloudflare.com'] },
  preview: { host: true, port: 4173, allowedHosts: ['.trycloudflare.com'] },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: { main: 'index.html', controller: 'controller.html' },
    },
  },
}));
