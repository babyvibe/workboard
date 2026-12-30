// Wires the pieces into a running server. `server.mjs` calls this; so do the tests.
import http from 'node:http';
import { createApp } from './api.mjs';
import { initDispatcher, shutdown } from './dispatcher.mjs';
import { findGit } from './git.mjs';
import { HOME, paths } from './paths.mjs';
import { checkAll, refreshSettingsFiles, startQuotaPolling, stopQuotaPolling } from './providers.mjs';
import { mark, unmark } from './running.mjs';
import { getSettings } from './settings.mjs';
import { flushStore, loadStore } from './store.mjs';
import { removeStaleTemps } from './util.mjs';

export async function startServer({ port, check = true } = {}) {
  // A server that ended between writing a temp file and renaming it left the temp file behind.
  for (const dir of [HOME, paths.providers]) {
    const removed = removeStaleTemps(dir);
    if (removed.length) console.log(`[workboard] Removed temp files left by an earlier run in ${dir}: ${removed.join(', ')}`);
  }
  loadStore();
  refreshSettingsFiles();
  await findGit();
  let actualPort = Number(port ?? process.env.WORKBOARD_PORT ?? getSettings().server.port);
  const server = http.createServer(createApp({ port: () => actualPort }));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(actualPort, '127.0.0.1', () => {
      actualPort = server.address().port;
      mark(HOME, actualPort);
      if (check) {
        checkAll().catch((error) => console.error('[workboard] provider check:', error.message));
        startQuotaPolling();
      }
      initDispatcher();
      resolve({
        server,
        port: actualPort,
        url: `http://127.0.0.1:${actualPort}`,
        close: () =>
          new Promise((done) => {
            stopQuotaPolling();
            shutdown();
            flushStore();
            server.closeAllConnections?.();
            server.close(() => {
              unmark(HOME, actualPort);
              done();
            });
          }),
      });
    });
  });
}
