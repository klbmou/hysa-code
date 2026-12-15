import { startWebServer } from './server.js';
import { startPublicServer, assertPublicStartupConfig } from './public-server.js';
import { startServerWithWatchdog } from '../core/server-watchdog.js';

const CODING_PORT = parseInt(process.env.PORT || '10000', 10);
const CODING_HOST = process.env.HYSA_BIND_HOST || '127.0.0.1';
const PUBLIC_PORT = parseInt(process.env.HYSA_PUBLIC_PORT || '8788', 10);
const PUBLIC_HOST = process.env.HYSA_PUBLIC_HOST || '127.0.0.1';
const MAX_RESTARTS = parseInt(process.env.HYSA_WATCHDOG_MAX_RESTARTS || '10', 10);

async function main() {
  try {
    // Fail closed before binding anything when the tunnel mode lacks keys.
    assertPublicStartupConfig();
    // Both surfaces are supervised: a crash restarts both in <2s.
    await startServerWithWatchdog(
      async () => {
        await startWebServer(CODING_PORT, CODING_HOST);
        console.log(`  [HYSA Web] Coding server on http://${CODING_HOST}:${CODING_PORT} (local only)`);
        await startPublicServer(PUBLIC_PORT, PUBLIC_HOST);
        console.log(`  [HYSA Web] Public Nagham server on http://${PUBLIC_HOST}:${PUBLIC_PORT} (tunnel target)`);
      },
      { maxRestarts: MAX_RESTARTS },
    );

    process.on('SIGTERM', () => {
      console.log('\n  [HYSA Web] SIGTERM received, shutting down...');
      process.exit(0);
    });
    process.on('SIGINT', () => {
      console.log('\n  [HYSA Web] SIGINT received, shutting down...');
      process.exit(0);
    });

    await new Promise(() => {});
  } catch (err) {
    console.error('[HYSA Web] Failed to start:', err);
    process.exit(1);
  }
}

main();
