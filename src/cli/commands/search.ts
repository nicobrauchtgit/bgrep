/**
 * Search command - semantic search through the indexed codebase
 */

import path from "node:path";
import { Command } from "commander";

import { loadConfig } from "../../config/index.js";
import { getDefaultProvider } from "../../providers/index.js";
import { createVectorStore, type SearchResult } from "../../storage/index.js";

export const searchCommand = new Command("search")
  .description("Search the codebase using natural language")
  .argument("<query>", "Search query")
  .option("-n, --limit <number>", "Maximum number of results", "10")
  .option("-d, --dir <path>", "Directory to search (default: current directory)")
  .option("-f, --format <format>", "Output format: text, json, compact, llm", "text")
  .option("-l, --lang <language>", "Filter by language (e.g., typescript, python)")
  .option("-p, --parent <symbol>", "Filter by parent symbol (e.g., class name)")
  .option("--path <pattern>", "Filter by symbol path pattern")
  .option("--min-score <score>", "Minimum similarity score (0-1)", "0")
  .action(async (query, options) => {
    const rootDir = path.resolve(options.dir ?? process.cwd());
    const limit = parseInt(options.limit, 10);
    const format = options.format as "text" | "json" | "compact" | "llm";
    const minScore = parseFloat(options.minScore);

    try {
      // Load config
      const { config } = await loadConfig(rootDir);

      // Check if provider is configured
      const hasLegacyProvider = config.providers?.[config.defaultProvider];
      const hasNewProvider = config.provider && Object.keys(config.provider).length > 0;
      if (!config.defaultProvider || (!hasLegacyProvider && !hasNewProvider)) {
        console.error("❌ No embedding provider configured. Run `codesearch init` first.");
        process.exit(1);
      }

      // Initialize provider
      const provider = getDefaultProvider(config);

      // Initialize store
      const storePath = path.join(rootDir, config.indexPath);
      const store = createVectorStore({
        dbPath: storePath,
        dimensions: provider.dimensions,
        provider: config.defaultProvider,
        model: provider.model,
      });
      await store.initialize();

      // Check if index exists
      const stats = await store.getStats();
      if (!stats || stats.totalChunks === 0) {
        console.error("❌ No index found. Run `codesearch index` first.");
        process.exit(1);
      }

      // Generate query embedding
      const { vector: queryVector } = await provider.embed(query);

      // Build filter
      const filters: string[] = [];
      if (options.lang) {
        filters.push(`language = '${options.lang}'`);
      }
      if (options.parent) {
        filters.push(`parentSymbol = '${options.parent}'`);
      }
      if (options.path) {
        filters.push(`symbolPath LIKE '%${options.path}%'`);
      }
      const filter = filters.length > 0 ? filters.join(" AND ") : undefined;

      // Search
      const results = await store.search(queryVector, {
        limit,
        filter,
        minScore,
      });

      // Output results
      outputResults(results, format, query, rootDir);

      await store.close();
    } catch (error) {
      console.error("❌ Search failed:", error);
      process.exit(1);
    }
  });

function outputResults(
  results: SearchResult[],
  format: "text" | "json" | "compact" | "llm",
  query: string,
  rootDir: string,
): void {
  if (results.length === 0) {
    if (format === "json") {
      console.log(JSON.stringify({ query, results: [] }));
    } else {
      console.log("No results found.");
    }
    return;
  }

  switch (format) {
    case "json":
      console.log(
        JSON.stringify(
          {
            query,
            results: results.map((r) => ({
              file: r.chunk.filePath,
              absolutePath: path.join(rootDir, r.chunk.filePath),
              startLine: r.chunk.startLine,
              endLine: r.chunk.endLine,
              lineRange: `${r.chunk.startLine}-${r.chunk.endLine}`,
              score: parseFloat(r.score.toFixed(4)),
              language: r.chunk.language,
              type: r.chunk.chunkType,
              symbol: r.chunk.symbolName,
              symbolPath: r.chunk.symbolPath,
              parentSymbol: r.chunk.parentSymbol,
              docstring: r.chunk.docstring,
              content: r.chunk.content,
            })),
          },
          null,
          2,
        ),
      );
      break;

    case "compact":
      // Compact format - one line per result with location info
      for (const result of results) {
        const { chunk, score } = result;
        console.log(
          `${chunk.filePath}:${chunk.startLine}-${chunk.endLine} (${(score * 100).toFixed(1)}%)`,
        );
      }
      break;

    case "llm":
      // LLM-optimized format with full context for AI consumption
      console.log(`# Search Results for: "${query}"\n`);

      for (let i = 0; i < results.length; i++) {
        const { chunk, score } = results[i];

        console.log(`## Result ${i + 1}: ${chunk.symbolPath || chunk.symbolName || "unnamed"}`);
        console.log();
        console.log(`- **File**: \`${chunk.filePath}\``);
        console.log(`- **Lines**: ${chunk.startLine}-${chunk.endLine}`);
        console.log(`- **Location**: \`${chunk.filePath}:${chunk.startLine}\``);
        console.log(`- **Type**: ${chunk.chunkType}`);
        console.log(`- **Score**: ${(score * 100).toFixed(1)}%`);

        if (chunk.parentSymbol) {
          console.log(`- **Parent**: ${chunk.parentSymbol}`);
        }

        if (chunk.docstring) {
          console.log(`- **Documentation**: ${chunk.docstring.split("\n")[0]}...`);
        }

        console.log();
        console.log(`\`\`\`${chunk.language}`);
        console.log(chunk.content);
        console.log("```");
        console.log();
      }
      break;
    default:
      console.log(`\n🔍 Results for: "${query}"\n`);
      console.log(`Found ${results.length} matches:\n`);

      for (let i = 0; i < results.length; i++) {
        const { chunk, score } = results[i];
        const location = `${chunk.filePath}:${chunk.startLine}-${chunk.endLine}`;

        console.log(`${"─".repeat(70)}`);
        console.log(`📄 ${i + 1}. ${location}`);

        // Symbol path for navigation
        if (chunk.symbolPath) {
          console.log(`   📍 ${chunk.symbolPath}`);
        }

        const meta = [`Score: ${(score * 100).toFixed(1)}%`, chunk.language, chunk.chunkType]
          .filter(Boolean)
          .join(" | ");

        console.log(`   ${meta}`);

        // Show docstring preview if available
        if (chunk.docstring) {
          const docPreview = chunk.docstring.split("\n")[0].slice(0, 60);
          console.log(`   📝 ${docPreview}${chunk.docstring.length > 60 ? "..." : ""}`);
        }

        console.log();

        // Show content with line numbers
        const lines = chunk.content.split("\n");
        const maxLines = 15;
        const showLines = lines.slice(0, maxLines);

        for (let j = 0; j < showLines.length; j++) {
          const lineNum = chunk.startLine + j;
          console.log(`   ${lineNum.toString().padStart(4)} │ ${showLines[j]}`);
        }

        if (lines.length > maxLines) {
          console.log(`   ... (${lines.length - maxLines} more lines)`);
        }

        console.log();
      }
      break;
  }
}
