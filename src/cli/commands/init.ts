/**
 * Init command - initialize codesearch configuration
 */

import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";

import { initConfig } from "../../config/index.js";

export const initCommand = new Command("init")
  .description("Initialize codesearch configuration in the current directory")
  .option("-p, --provider <provider>", "Default embedding provider: openai, ollama", "openai")
  .option("-d, --dir <path>", "Directory to initialize (default: current directory)")
  .option("-f, --force", "Overwrite existing configuration")
  .action(async (options) => {
    const rootDir = path.resolve(options.dir ?? process.cwd());
    const provider = options.provider as "openai" | "ollama";

    try {
      // Check if config already exists
      const configPath = path.join(rootDir, ".codesearchrc.json");
      if (fs.existsSync(configPath) && !options.force) {
        console.error("❌ Configuration already exists. Use --force to overwrite.");
        process.exit(1);
      }

      // Create config
      const createdPath = await initConfig(rootDir, provider);

      console.log("✅ Configuration created!");
      console.log(`📄 ${createdPath}`);
      console.log();

      if (provider === "openai") {
        console.log("📝 Next steps:");
        console.log("   1. Set your OpenAI API key:");
        console.log("      export OPENAI_API_KEY=your-key-here");
        console.log("   2. Build the index:");
        console.log("      codesearch index");
        console.log("   3. Search your codebase:");
        console.log('      codesearch search "your query"');
      } else {
        console.log("📝 Next steps:");
        console.log("   1. Make sure Ollama is running:");
        console.log("      ollama serve");
        console.log("   2. Pull the embedding model:");
        console.log("      ollama pull nomic-embed-text");
        console.log("   3. Build the index:");
        console.log("      codesearch index");
        console.log("   4. Search your codebase:");
        console.log('      codesearch search "your query"');
      }

      // Add index path to .gitignore if it exists
      const gitignorePath = path.join(rootDir, ".gitignore");
      if (fs.existsSync(gitignorePath)) {
        const content = fs.readFileSync(gitignorePath, "utf-8");
        if (!content.includes(".codesearch")) {
          fs.appendFileSync(gitignorePath, "\n# Codesearch index\n.codesearch\n");
          console.log("\n📝 Added .codesearch to .gitignore");
        }
      }
    } catch (error) {
      console.error("❌ Initialization failed:", error);
      process.exit(1);
    }
  });
