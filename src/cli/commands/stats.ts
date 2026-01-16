/**
 * Stats command - show index statistics
 */

import path from "node:path";
import { Command } from "commander";

import { loadConfig } from "../../config/index.js";
import { createVectorStore } from "../../storage/index.js";

export const statsCommand = new Command("stats")
  .description("Show index statistics")
  .option("-d, --dir <path>", "Directory (default: current directory)")
  .option("-f, --format <format>", "Output format: text, json", "text")
  .action(async (options) => {
    const rootDir = path.resolve(options.dir ?? process.cwd());
    const format = options.format as "text" | "json";

    try {
      // Load config
      const { config } = await loadConfig(rootDir);

      // Initialize store
      const storePath = path.join(rootDir, config.indexPath);
      const store = createVectorStore({
        dbPath: storePath,
        dimensions: 0, // Will be read from stats
        provider: "",
        model: "",
      });

      try {
        await store.initialize();
      } catch {
        if (format === "json") {
          console.log(JSON.stringify({ error: "No index found" }));
        } else {
          console.log("❌ No index found. Run `codesearch index` first.");
        }
        process.exit(1);
      }

      const stats = await store.getStats();
      const fileCount = await store.countFiles();
      const chunkCount = await store.countChunks();

      if (!stats) {
        if (format === "json") {
          console.log(JSON.stringify({ error: "No index statistics found" }));
        } else {
          console.log("❌ No index statistics found.");
        }
        process.exit(1);
      }

      const output = {
        totalFiles: fileCount,
        totalChunks: chunkCount,
        dimensions: stats.dimensions,
        provider: stats.provider,
        model: stats.model,
        lastFullIndex: stats.lastFullIndex ? new Date(stats.lastFullIndex).toISOString() : null,
        lastUpdate: stats.lastUpdate ? new Date(stats.lastUpdate).toISOString() : null,
        indexPath: storePath,
      };

      if (format === "json") {
        console.log(JSON.stringify(output, null, 2));
      } else {
        console.log("\n📊 Index Statistics\n");
        console.log(`   Files indexed:    ${output.totalFiles}`);
        console.log(`   Total chunks:     ${output.totalChunks}`);
        console.log(`   Vector dimensions: ${output.dimensions}`);
        console.log(`   Provider:         ${output.provider}`);
        console.log(`   Model:            ${output.model}`);
        console.log(`   Index path:       ${output.indexPath}`);
        console.log();
        if (output.lastFullIndex) {
          console.log(`   Last full index:  ${output.lastFullIndex}`);
        }
        if (output.lastUpdate) {
          console.log(`   Last update:      ${output.lastUpdate}`);
        }
      }

      await store.close();
    } catch (error) {
      console.error("❌ Failed to get stats:", error);
      process.exit(1);
    }
  });
