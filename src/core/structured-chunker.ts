/**
 * Structured data chunker for JSON and YAML files
 * Extracts meaningful chunks from configuration files
 */

import path from "node:path";
import * as commentJson from "comment-json";
import * as yaml from "yaml";

export interface StructuredChunk {
  /** Chunk content (formatted) */
  content: string;
  /** JSON path to this chunk (e.g., "dependencies.typescript") */
  jsonPath: string;
  /** Starting line (1-indexed) */
  startLine: number;
  /** Ending line (1-indexed) */
  endLine: number;
  /** Type of chunk */
  chunkType: "object" | "array" | "field" | "root";
  /** Key name if applicable */
  key?: string;
  /** Description from comments or known fields */
  description?: string;
  /** Language */
  language: string;
}

export interface StructuredParseResult {
  chunks: StructuredChunk[];
  /** File type */
  fileType: "json" | "yaml" | "package.json";
}

/**
 * Known package.json fields with descriptions
 */
const PACKAGE_JSON_FIELDS: Record<string, string> = {
  name: "Package name",
  version: "Package version",
  description: "Package description",
  main: "Main entry point",
  module: "ES module entry point",
  types: "TypeScript types entry point",
  bin: "Executable binaries",
  scripts: "NPM scripts",
  dependencies: "Production dependencies",
  devDependencies: "Development dependencies",
  peerDependencies: "Peer dependencies",
  optionalDependencies: "Optional dependencies",
  engines: "Node/npm version requirements",
  repository: "Source repository",
  keywords: "Package keywords for discovery",
  author: "Package author",
  license: "Package license",
  exports: "Package exports map",
  files: "Files included in package",
  workspaces: "Monorepo workspaces",
};

/**
 * Detect file type from path
 */
export function detectStructuredType(filePath: string): "json" | "yaml" | "package.json" | null {
  const basename = path.basename(filePath).toLowerCase();
  const ext = path.extname(filePath).toLowerCase();

  if (basename === "package.json") {
    return "package.json";
  }
  if (ext === ".json" || ext === ".jsonc") {
    return "json";
  }
  if (ext === ".yaml" || ext === ".yml") {
    return "yaml";
  }
  return null;
}

/**
 * Parse and chunk a package.json file
 */
function chunkPackageJson(content: string, _filePath: string): StructuredChunk[] {
  const chunks: StructuredChunk[] = [];

  try {
    const parsed = commentJson.parse(content) as Record<string, unknown>;
    const lines = content.split("\n");

    // Add root chunk with basic info
    const rootInfo = [
      parsed.name ? `name: ${parsed.name}` : null,
      parsed.version ? `version: ${parsed.version}` : null,
      parsed.description ? `description: ${parsed.description}` : null,
    ]
      .filter(Boolean)
      .join(", ");

    chunks.push({
      content: rootInfo || "package.json",
      jsonPath: "$",
      startLine: 1,
      endLine: lines.length,
      chunkType: "root",
      key: "package.json",
      description: parsed.description as string | undefined,
      language: "json",
    });

    // Chunk important sections
    for (const [key, value] of Object.entries(parsed)) {
      if (value === null || value === undefined) continue;

      const description = PACKAGE_JSON_FIELDS[key];
      const valueStr = typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);

      // Find approximate line numbers
      const keyPattern = new RegExp(`"${key}"\\s*:`);
      let startLine = 1;
      for (let i = 0; i < lines.length; i++) {
        if (keyPattern.test(lines[i])) {
          startLine = i + 1;
          break;
        }
      }

      // Estimate end line based on content
      const valueLines = valueStr.split("\n").length;
      const endLine = Math.min(startLine + valueLines, lines.length);

      // For important sections, create detailed chunks
      if (key === "scripts" && typeof value === "object") {
        const scripts = value as Record<string, string>;
        const scriptList = Object.entries(scripts)
          .map(([name, cmd]) => `${name}: ${cmd}`)
          .join("\n");

        chunks.push({
          content: `Scripts:\n${scriptList}`,
          jsonPath: "$.scripts",
          startLine,
          endLine,
          chunkType: "object",
          key: "scripts",
          description: "NPM scripts - commands that can be run with npm run <script>",
          language: "json",
        });
      } else if (
        key === "dependencies" ||
        key === "devDependencies" ||
        key === "peerDependencies"
      ) {
        const deps = value as Record<string, string>;
        const depList = Object.entries(deps)
          .map(([name, version]) => `${name}@${version}`)
          .join(", ");

        chunks.push({
          content: `${key}: ${depList}`,
          jsonPath: `$.${key}`,
          startLine,
          endLine,
          chunkType: "object",
          key,
          description,
          language: "json",
        });
      } else if (typeof value === "object" && !Array.isArray(value)) {
        chunks.push({
          content: `${key}: ${JSON.stringify(value, null, 2)}`,
          jsonPath: `$.${key}`,
          startLine,
          endLine,
          chunkType: "object",
          key,
          description,
          language: "json",
        });
      } else if (Array.isArray(value)) {
        chunks.push({
          content: `${key}: [${value.join(", ")}]`,
          jsonPath: `$.${key}`,
          startLine,
          endLine,
          chunkType: "array",
          key,
          description,
          language: "json",
        });
      } else {
        // Simple field
        chunks.push({
          content: `${key}: ${valueStr}`,
          jsonPath: `$.${key}`,
          startLine,
          endLine,
          chunkType: "field",
          key,
          description,
          language: "json",
        });
      }
    }
  } catch (_error) {
    // If parsing fails, return the whole file as one chunk
    chunks.push({
      content,
      jsonPath: "$",
      startLine: 1,
      endLine: content.split("\n").length,
      chunkType: "root",
      language: "json",
    });
  }

  return chunks;
}

/**
 * Parse and chunk a generic JSON file
 */
function chunkJson(content: string, filePath: string): StructuredChunk[] {
  const chunks: StructuredChunk[] = [];
  const _fileName = path.basename(filePath);

  try {
    const parsed = commentJson.parse(content);
    const lines = content.split("\n");

    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;

      // Create chunks for top-level keys
      for (const [key, value] of Object.entries(obj)) {
        if (value === null || value === undefined) continue;

        const valueStr = typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);

        // Find line number
        const keyPattern = new RegExp(`"${key}"\\s*:`);
        let startLine = 1;
        for (let i = 0; i < lines.length; i++) {
          if (keyPattern.test(lines[i])) {
            startLine = i + 1;
            break;
          }
        }

        const valueLines = valueStr.split("\n").length;
        const endLine = Math.min(startLine + valueLines, lines.length);

        chunks.push({
          content: `${key}: ${valueStr}`,
          jsonPath: `$.${key}`,
          startLine,
          endLine,
          chunkType:
            typeof value === "object" ? (Array.isArray(value) ? "array" : "object") : "field",
          key,
          language: "json",
        });
      }
    } else {
      // Array or primitive at root
      chunks.push({
        content,
        jsonPath: "$",
        startLine: 1,
        endLine: lines.length,
        chunkType: Array.isArray(parsed) ? "array" : "root",
        language: "json",
      });
    }
  } catch {
    chunks.push({
      content,
      jsonPath: "$",
      startLine: 1,
      endLine: content.split("\n").length,
      chunkType: "root",
      language: "json",
    });
  }

  return chunks;
}

/**
 * Parse and chunk a YAML file
 */
function chunkYaml(content: string, _filePath: string): StructuredChunk[] {
  const chunks: StructuredChunk[] = [];

  try {
    const doc = yaml.parseDocument(content);
    const parsed = doc.toJS() as Record<string, unknown>;
    const lines = content.split("\n");

    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed)) {
        if (value === null || value === undefined) continue;

        const valueStr = typeof value === "object" ? yaml.stringify(value) : String(value);

        // Find line number (YAML keys start at beginning of line)
        const keyPattern = new RegExp(`^${key}\\s*:`);
        let startLine = 1;
        for (let i = 0; i < lines.length; i++) {
          if (keyPattern.test(lines[i])) {
            startLine = i + 1;
            break;
          }
        }

        const valueLines = valueStr.split("\n").length;
        const endLine = Math.min(startLine + valueLines, lines.length);

        chunks.push({
          content: `${key}:\n${valueStr}`,
          jsonPath: `$.${key}`,
          startLine,
          endLine,
          chunkType:
            typeof value === "object" ? (Array.isArray(value) ? "array" : "object") : "field",
          key,
          language: "yaml",
        });
      }
    } else {
      chunks.push({
        content,
        jsonPath: "$",
        startLine: 1,
        endLine: lines.length,
        chunkType: Array.isArray(parsed) ? "array" : "root",
        language: "yaml",
      });
    }
  } catch {
    chunks.push({
      content,
      jsonPath: "$",
      startLine: 1,
      endLine: content.split("\n").length,
      chunkType: "root",
      language: "yaml",
    });
  }

  return chunks;
}

/**
 * Parse and chunk a structured data file (JSON/YAML)
 */
export function parseStructuredFile(
  content: string,
  filePath: string,
): StructuredParseResult | null {
  const fileType = detectStructuredType(filePath);

  if (!fileType) {
    return null;
  }

  let chunks: StructuredChunk[];

  switch (fileType) {
    case "package.json":
      chunks = chunkPackageJson(content, filePath);
      break;
    case "json":
      chunks = chunkJson(content, filePath);
      break;
    case "yaml":
      chunks = chunkYaml(content, filePath);
      break;
    default:
      return null;
  }

  return { chunks, fileType };
}

/**
 * Check if file is a structured data file
 */
export function isStructuredFile(filePath: string): boolean {
  return detectStructuredType(filePath) !== null;
}
