let _restartCount = 0;
let _startTime = 0;

export interface ServerWatchdogStats {
  restartCount: number;
  uptimeMs: number;
  isRunning: boolean;
}

export function getServerWatchdogStats(): ServerWatchdogStats {
  return {
    restartCount: _restartCount,
    uptimeMs: _startTime ? Date.now() - _startTime : 0,
    isRunning: _startTime > 0,
  };
}

export async function startServerWithWatchdog(
  startFn: () => Promise<void>,
  options?: { maxRestarts?: number; onRestart?: (count: number) => void }
): Promise<void> {
  const { maxRestarts = Infinity, onRestart } = options || {};
  _restartCount = 0;

  while (_restartCount < maxRestarts) {
    _startTime = Date.now();
    console.log(`[ServerWatchdog] Starting server... (restart #${_restartCount})`);
    try {
      await startFn();
      console.log('[ServerWatchdog] Server exited cleanly — stopping watchdog.');
      return;
    } catch (err) {
      _restartCount++;
      const elapsed = Date.now() - _startTime;
      const reason = (err as Error)?.message || String(err);
      console.error(`[ServerWatchdog] Server crashed after ${elapsed}ms: ${reason}`);
      if (onRestart) onRestart(_restartCount);
      if (_restartCount >= maxRestarts) {
        console.error(`[ServerWatchdog] Max restarts (${maxRestarts}) reached — giving up.`);
        throw err;
      }
      console.log(`[ServerWatchdog] Restarting in <2s... (attempt ${_restartCount}/${maxRestarts})`);
      await new Promise(r => setTimeout(r, 500 + Math.min(_restartCount * 250, 1500)));
    }
  }
}
