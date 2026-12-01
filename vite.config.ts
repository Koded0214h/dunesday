import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { relayPlugin } from './server/relay.ts';

// HTTPS is required so phones can read the gyroscope (DeviceMotion needs a secure context).
// Set HTTP=1 for plain HTTP (desktop play, no certificate warning; phone tilt won't work).
const http = process.env.HTTP === '1';

export default defineConfig({
  plugins: [...(http ? [] : [basicSsl()]), relayPlugin()],
  server: { host: true, port: 5173 },
  preview: { host: true, port: 4173 },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: { main: 'index.html', controller: 'controller.html' },
    },
  },
});
