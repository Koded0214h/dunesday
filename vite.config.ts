import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { relayPlugin } from './server/relay.ts';

// HTTPS is required so phones can read the gyroscope (DeviceMotion needs a secure context).
export default defineConfig({
  plugins: [basicSsl(), relayPlugin()],
  server: { host: true, port: 5173 },
  preview: { host: true, port: 4173 },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: { main: 'index.html', controller: 'controller.html' },
    },
  },
});
