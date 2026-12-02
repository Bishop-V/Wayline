import { readFile } from 'node:fs/promises';
import { defineConfig } from 'vite';

const motis = process.env.MOTIS_ORIGIN || 'http://127.0.0.1:8097';
const api = {
  '/api/v1/geocode': { target: motis, changeOrigin: true },
  '/api/v6/plan': { target: motis, changeOrigin: true },
  '/api/v6/stoptimes': { target: motis, changeOrigin: true },
};

function vehicles(server) {
  server.middlewares.use(async (request, response, next) => {
    if (request.url !== '/api/vehicles' || request.method !== 'GET') { next(); return; }
    response.setHeader('Cache-Control', 'no-store');
    try {
      const data = await readFile('.data/realtime/vehicles.geojson');
      response.setHeader('Content-Type', 'application/geo+json');
      response.end(data);
    } catch {
      response.statusCode = 404;
      response.end();
    }
  });
}

export default defineConfig({
  base: './',
  plugins: [{ name: 'wayline-live-vehicles', configureServer: vehicles, configurePreviewServer: vehicles }],
  server: { proxy: api },
  preview: { proxy: api },
});
