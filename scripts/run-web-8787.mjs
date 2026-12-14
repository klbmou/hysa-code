import { startWebServer } from '../dist/web/server.js';

const PORT = 8787;
console.log(`[web-launcher] starting on ${PORT}`);
await startWebServer(PORT, '127.0.0.1');
console.log(`[web-launcher] READY on ${PORT}`);
