import { loadConfig } from "./config.ts";
import { openDb } from "./db/client.ts";
import { startServer } from "./api/server.ts";
import { createWatcher } from "./services/watcher.ts";

function main() {
  const cfg = loadConfig();
  openDb(cfg.dbFile);

  const watcher = createWatcher();
  watcher.start();

  const server = startServer(cfg.port);
  console.log(`[start] sui-agents-topup listening on :${cfg.port} (network=${cfg.network})`);
  console.log(`[start] watcher polling every ${cfg.watcherIntervalMs}ms`);

  const shutdown = async () => {
    console.log("[shutdown] stopping...");
    await watcher.stop();
    server.stop?.();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main();
