import { startPublicServer, assertPublicStartupConfig } from './public-server.js';
import { startServerWithWatchdog } from '../core/server-watchdog.js';

// Tunnel-facing surface only: /api/nagham/* + minimal /api/health.
async function main() {
  assertPublicStartupConfig();
  await startServerWithWatchdog(
    async () => {
      await startPublicServer();
    },
    { maxRestarts: parseInt(process.env.HYSA_WATCHDOG_MAX_RESTARTS || '10', 10) },
  );
  await new Promise(() => {});
}

main().catch((err) => {
  console.error('[HYSA Public] Nagham server failed to start:', err);
  process.exit(1);
});
