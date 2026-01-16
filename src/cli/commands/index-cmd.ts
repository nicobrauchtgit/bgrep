/**
 * Index command - build or rebuild the semantic index
 */

import path from "node:path";
import { Command } from "commander";
import yoctoSpinner from "yocto-spinner";

import { loadConfig } from "../../config/index.js";
import { createIndexer, type IndexProgress } from "../../core/index.js";
import { getDefaultProvider } from "../../providers/index.js";
import { createVectorStore } from "../../storage/index.js";

export const indexCommand = new Command("index")
  .description("Build or rebuild the semantic index for the codebase")
  .option("-f, --full", "Force a full reindex (default: incremental)")
  .option("-d, --dir <path>", "Directory to index (default: current directory)")
  .option("-q, --quiet", "Suppress progress output")
  .action(async (options) => {
    const rootDir = path.resolve(options.dir ?? process.cwd());
    const quiet = options.quiet ?? false;

    let spinner: ReturnType<typeof yoctoSpinner> | undefined;

    try {
      // Load config
      const { config, filepath } = await loadConfig(rootDir);

      if (!quiet) {
        console.log(`📁 Indexing: ${rootDir}`);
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
      if (!quiet) {
        spinner = yoctoSpinner({ text: "Checking provider availability..." }).start();
      }

      const available = await provider.isAvailable();
      if (!available) {
        spinner?.error("Provider not available");
        console.error(`❌ Provider "${config.defaultProvider}" is not available.`);
        console.error("   Check your API key and network connection.");
        process.exit(1);
      }

      spinner?.success("Provider available");

      // Initialize store
      if (!quiet) {
        spinner = yoctoSpinner({ text: "Initializing vector store..." }).start();
      }

      const storePath = path.join(rootDir, config.indexPath);
      const store = createVectorStore({
        dbPath: storePath,
        dimensions: provider.dimensions,
        provider: config.defaultProvider,
        model: provider.model,
      });
      await store.initialize();

      spinner?.success("Vector store initialized");

      // Create progress reporter with spinner
      let currentSpinner: ReturnType<typeof yoctoSpinner> | undefined;
      const progressReporter = quiet
        ? undefined
        : (progress: IndexProgress) => {
            const pct =
              progress.totalFiles > 0
                ? Math.round((progress.processedFiles / progress.totalFiles) * 100)
                : 0;

            const fileInfo = progress.currentFile
              ? ` ${truncatePath(progress.currentFile, 40)}`
              : "";

            const text = `${getPhaseText(progress.phase)} [${pct}%] ${progress.processedFiles}/${progress.totalFiles}${fileInfo}`;

            if (progress.phase === "complete") {
              currentSpinner?.success("Indexing complete");
              currentSpinner = undefined;
            } else if (!currentSpinner) {
              currentSpinner = yoctoSpinner({ text }).start();
            } else {
              currentSpinner.text = text;
            }
          };

      // Create indexer
      const indexer = createIndexer({
        rootDir,
        config,
        provider,
        store,
        onProgress: progressReporter,
      });

      // Run indexing
      const result = options.full ? await indexer.indexAll() : await indexer.indexIncremental();

      // Stop any lingering spinner
      currentSpinner?.stop();

      if (!quiet) {
        console.log("");
        console.log(`   Files: ${result.totalFiles}`);
        console.log(`   Added: ${result.addedFiles}`);
        console.log(`   Modified: ${result.modifiedFiles}`);
        console.log(`   Removed: ${result.removedFiles}`);
        console.log(`   Skipped: ${result.skippedFiles}`);
        console.log(`   Chunks: ${result.totalChunks}`);
        console.log(`   Duration: ${(result.duration / 1000).toFixed(2)}s`);
      }

      await store.close();
    } catch (error) {
      spinner?.error("Failed");
      console.error("❌ Indexing failed:", error);
      process.exit(1);
    }
  });

function getPhaseText(phase: IndexProgress["phase"]): string {
  switch (phase) {
    case "scanning":
      return "Scanning files";
    case "checking":
      return "Checking changes";
    case "embedding":
      return "Embedding";
    case "storing":
      return "Storing";
    case "complete":
      return "Complete";
    default:
      return "Processing";
  }
}

function truncatePath(filePath: string, maxLen: number): string {
  if (filePath.length <= maxLen) return filePath;
  return `...${filePath.slice(-(maxLen - 3))}`;
}
