/**
 * Watch command - continuous file watching and incremental indexing
 */

import path from "node:path";
import { Command } from "commander";

import { loadConfig } from "../../config/index.js";
import { createIndexer, createWatcher, type WatchEvent } from "../../core/index.js";
import { getDefaultProvider } from "../../providers/index.js";
import { createVectorStore } from "../../storage/index.js";

export const watchCommand = new Command("watch")
  .description("Watch for file changes and update the index incrementally")
  .option("-d, --dir <path>", "Directory to watch (default: current directory)")
  .option("-q, --quiet", "Suppress event output (only show errors)")
  .option("--initial-index", "Run initial incremental index before watching", true)
  .action(async (options) => {
    const rootDir = path.resolve(options.dir ?? process.cwd());
    const quiet = options.quiet ?? false;

    try {
      // Load config
      const { config, filepath } = await loadConfig(rootDir);

      if (!quiet) {
        console.log(`👁️  Watching: ${rootDir}`);
        if (filepath) {
          console.log(`📄 Config: ${filepath}`);
        }
      }

      // Check if provider is configured
      const hasLegacyProvider = config.providers?.[config.defaultProvider];
      const hasNewProvider = config.provider && Object.keys(config.provider).length > 0;
      if (!config.defaultProvider || (!hasLegacyProvider && !hasNewProvider)) {
        console.error("❌ No embedding provider configured. Run `codesearch init` first.");
        process.exit(1);
      }

      // Initialize provider
      const provider = getDefaultProvider(config);

      if (!quiet) {
        console.log(`🤖 Provider: ${config.defaultProvider} (${provider.model})`);
      }

      // Check provider availability
      const available = await provider.isAvailable();
      if (!available) {
        console.error(`❌ Provider "${config.defaultProvider}" is not available.`);
        console.error("   Check your API key and network connection.");
        process.exit(1);
      }

      // Initialize store
      const storePath = path.join(rootDir, config.indexPath);
      const store = createVectorStore({
        dbPath: storePath,
        dimensions: provider.dimensions,
        provider: config.defaultProvider,
        model: provider.model,
      });
      await store.initialize();

      // Create indexer
      const indexer = createIndexer({
        rootDir,
        config,
        provider,
        store,
      });

      // Run initial incremental index if requested
      if (options.initialIndex) {
        if (!quiet) {
          console.log("\n🔄 Running initial sync...");
        }

        const result = await indexer.indexIncremental();

        if (!quiet) {
          if (result.addedFiles > 0 || result.modifiedFiles > 0 || result.removedFiles > 0) {
            console.log(
              `   Added: ${result.addedFiles}, Modified: ${result.modifiedFiles}, Removed: ${result.removedFiles}`,
            );
          } else {
            console.log("   Index is up to date.");
          }
        }
      }

      // Create watcher
      const watcher = createWatcher({
        rootDir,
        config,
        indexer,
        onEvent: quiet ? undefined : handleWatchEvent,
        onError: (error) => {
          console.error("❌ Watch error:", error.message);
        },
      });

      // Handle shutdown
      const shutdown = async () => {
        if (!quiet) {
          console.log("\n\n🛑 Stopping watcher...");
        }
        await watcher.stop();
        await store.close();
        process.exit(0);
      };

      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);

      // Start watching
      await watcher.start();

      if (!quiet) {
        console.log("\n👀 Watching for changes... (Press Ctrl+C to stop)\n");
      }
    } catch (error) {
      console.error("❌ Watch failed:", error);
      process.exit(1);
    }
  });

function handleWatchEvent(event: WatchEvent): void {
  const timestamp = new Date().toLocaleTimeString();

  switch (event.type) {
    case "ready":
      // Already printed "Watching for changes"
      break;

    case "add":
      console.log(`${timestamp} ➕ Added: ${event.filePath}`);
      break;

    case "change":
      console.log(`${timestamp} 📝 Changed: ${event.filePath}`);
      break;

    case "unlink":
      console.log(`${timestamp} 🗑️  Removed: ${event.filePath}`);
      break;

    case "waiting":
      console.log(`${timestamp} ⏸️  Waiting: ${event.filePath} (${event.reason})`);
      break;

    case "batch-start":
      console.log(`${timestamp} ⏳ Processing ${event.batchSize} changes...`);
      break;

    case "batch-end":
      console.log(`${timestamp} ✅ Processed ${event.batchSize} changes in ${event.duration}ms`);
      break;
  }
}
