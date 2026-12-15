import { startWebServer, resolveListenHost } from './server.js';
import { startServerWithWatchdog } from '../core/server-watchdog.js';

const PORT = parseInt(process.env.PORT || '8787', 10);
const HOST = resolveListenHost();

async function main() {
  await startServerWithWatchdog(
    async () => {
      await startWebServer(PORT, HOST);
    },
    { maxRestarts: parseInt(process.env.HYSA_WATCHDOG_MAX_RESTARTS || '10', 10) },
  );
  await new Promise(() => {});
}

main().catch((err) => {
  console.error('[HYSA Web] Coding server failed to start:', err);
  process.exit(1);
});
