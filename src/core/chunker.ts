/**
 * Code chunking strategies for splitting files into indexable chunks
 */

import crypto from "node:crypto";
import path from "node:path";
import { chunkByAst, detectLanguage as detectAstLanguage, isAstSupported } from "./ast-chunker.js";

export interface ChunkOptions {
  /** Maximum chunk size in characters */
  maxChunkSize: number;
  /** Overlap between chunks in characters */
  overlap: number;
  /** Chunking strategy */
  strategy: "ast" | "lines" | "hybrid";
}

export interface RawChunk {
  /** Chunk content */
  content: string;
  /** Starting line (1-indexed) */
  startLine: number;
  /** Ending line (1-indexed) */
  endLine: number;
  /** Type of chunk */
  chunkType: string;
  /** Symbol name if applicable */
  symbolName?: string;
}

/** Language detection from file extension */
const EXTENSION_TO_LANGUAGE: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".c": "c",
  ".cpp": "cpp",
  ".h": "c",
  ".hpp": "cpp",
  ".cs": "csharp",
  ".rb": "ruby",
  ".php": "php",
  ".swift": "swift",
  ".kt": "kotlin",
  ".scala": "scala",
  ".md": "markdown",
  ".json": "json",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".toml": "toml",
  ".xml": "xml",
  ".html": "html",
  ".css": "css",
  ".scss": "scss",
  ".sql": "sql",
  ".sh": "shell",
  ".bash": "shell",
  ".zsh": "shell",
};

/**
 * Detect language from file path
 */
export function detectLanguage(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return EXTENSION_TO_LANGUAGE[ext] ?? "text";
}

/**
 * Generate a unique chunk ID
 */
export function generateChunkId(filePath: string, startLine: number, contentHash: string): string {
  const input = `${filePath}:${startLine}:${contentHash}`;
  return crypto.createHash("sha256").update(input).digest("hex").slice(0, 16);
}

/**
 * Generate content hash using xxhash (fast) or sha256 as fallback
 */
export function hashContent(content: string): string {
  return crypto.createHash("sha256").update(content).digest("hex").slice(0, 16);
}

/**
 * Split content into chunks using line-based strategy
 */
export function chunkByLines(content: string, options: ChunkOptions): RawChunk[] {
  const lines = content.split("\n");
  const chunks: RawChunk[] = [];

  const linesPerChunk = Math.floor(options.maxChunkSize / 80); // Assume ~80 chars per line
  const overlapLines = Math.floor(options.overlap / 80);

  let i = 0;
  while (i < lines.length) {
    const startLine = i + 1;
    const endIdx = Math.min(i + linesPerChunk, lines.length);
    const chunkLines = lines.slice(i, endIdx);
    const chunkContent = chunkLines.join("\n");

    if (chunkContent.trim()) {
      chunks.push({
        content: chunkContent,
        startLine,
        endLine: endIdx,
        chunkType: "block",
      });
    }

    // Move forward with overlap
    i = endIdx - overlapLines;
    const lastEndLine = chunks.length > 0 ? chunks[chunks.length - 1].endLine - 1 : 0;
    if (i <= lastEndLine) {
      i = endIdx; // Prevent infinite loop
    }
  }

  return chunks;
}

/**
 * Split content into chunks using hybrid strategy
 * Tries to split at logical boundaries (functions, classes) when possible
 */
export function chunkByHybrid(
  content: string,
  language: string,
  options: ChunkOptions,
): RawChunk[] {
  const lines = content.split("\n");
  const chunks: RawChunk[] = [];

  // Patterns for logical boundaries by language
  const boundaryPatterns = getBoundaryPatterns(language);

  let currentChunk: string[] = [];
  let chunkStartLine = 1;
  let currentSymbol: string | undefined;
  let currentType = "block";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;

    // Check if this line starts a new logical boundary
    const boundary = detectBoundary(line, boundaryPatterns);

    if (boundary && currentChunk.length > 0) {
      // Save current chunk if it has content
      const chunkContent = currentChunk.join("\n");
      if (chunkContent.trim()) {
        chunks.push({
          content: chunkContent,
          startLine: chunkStartLine,
          endLine: lineNum - 1,
          chunkType: currentType,
          symbolName: currentSymbol,
        });
      }

      // Start new chunk
      currentChunk = [line];
      chunkStartLine = lineNum;
      currentSymbol = boundary.name;
      currentType = boundary.type;
    } else {
      currentChunk.push(line);

      // Check if chunk is too large
      const currentContent = currentChunk.join("\n");
      if (currentContent.length > options.maxChunkSize) {
        // Split at current position
        chunks.push({
          content: currentContent,
          startLine: chunkStartLine,
          endLine: lineNum,
          chunkType: currentType,
          symbolName: currentSymbol,
        });

        // Start new chunk with overlap
        const overlapLines = Math.floor(options.overlap / 80);
        const overlapStart = Math.max(0, currentChunk.length - overlapLines);
        currentChunk = currentChunk.slice(overlapStart);
        chunkStartLine = lineNum - overlapLines + 1;
        currentSymbol = undefined;
        currentType = "block";
      }
    }
  }

  // Don't forget the last chunk
  if (currentChunk.length > 0) {
    const chunkContent = currentChunk.join("\n");
    if (chunkContent.trim()) {
      chunks.push({
        content: chunkContent,
        startLine: chunkStartLine,
        endLine: lines.length,
        chunkType: currentType,
        symbolName: currentSymbol,
      });
    }
  }

  return chunks;
}

interface BoundaryPattern {
  pattern: RegExp;
  type: string;
  nameGroup?: number;
}

interface BoundaryMatch {
  type: string;
  name?: string;
}

function getBoundaryPatterns(language: string): BoundaryPattern[] {
  switch (language) {
    case "typescript":
    case "javascript":
      return [
        {
          pattern: /^(?:export\s+)?(?:async\s+)?function\s+(\w+)/,
          type: "function",
          nameGroup: 1,
        },
        {
          pattern: /^(?:export\s+)?class\s+(\w+)/,
          type: "class",
          nameGroup: 1,
        },
        {
          pattern:
            /^(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[\w]+)\s*=>/,
          type: "function",
          nameGroup: 1,
        },
        {
          pattern: /^(?:export\s+)?interface\s+(\w+)/,
          type: "interface",
          nameGroup: 1,
        },
        {
          pattern: /^(?:export\s+)?type\s+(\w+)/,
          type: "type",
          nameGroup: 1,
        },
      ];

    case "python":
      return [
        { pattern: /^def\s+(\w+)/, type: "function", nameGroup: 1 },
        { pattern: /^async\s+def\s+(\w+)/, type: "function", nameGroup: 1 },
        { pattern: /^class\s+(\w+)/, type: "class", nameGroup: 1 },
      ];

    case "go":
      return [
        { pattern: /^func\s+(\w+)/, type: "function", nameGroup: 1 },
        {
          pattern: /^func\s+\([^)]+\)\s+(\w+)/,
          type: "method",
          nameGroup: 1,
        },
        { pattern: /^type\s+(\w+)\s+struct/, type: "struct", nameGroup: 1 },
        {
          pattern: /^type\s+(\w+)\s+interface/,
          type: "interface",
          nameGroup: 1,
        },
      ];

    case "rust":
      return [
        { pattern: /^(?:pub\s+)?fn\s+(\w+)/, type: "function", nameGroup: 1 },
        {
          pattern: /^(?:pub\s+)?struct\s+(\w+)/,
          type: "struct",
          nameGroup: 1,
        },
        { pattern: /^(?:pub\s+)?enum\s+(\w+)/, type: "enum", nameGroup: 1 },
        { pattern: /^(?:pub\s+)?trait\s+(\w+)/, type: "trait", nameGroup: 1 },
        { pattern: /^impl\s+(\w+)/, type: "impl", nameGroup: 1 },
      ];

    case "java":
    case "kotlin":
      return [
        {
          pattern: /^(?:public|private|protected)?\s*(?:static\s+)?(?:\w+\s+)+(\w+)\s*\(/,
          type: "method",
          nameGroup: 1,
        },
        {
          pattern: /^(?:public|private|protected)?\s*class\s+(\w+)/,
          type: "class",
          nameGroup: 1,
        },
        {
          pattern: /^(?:public|private|protected)?\s*interface\s+(\w+)/,
          type: "interface",
          nameGroup: 1,
        },
      ];

    default:
      // Generic patterns for unknown languages
      return [
        { pattern: /^function\s+(\w+)/, type: "function", nameGroup: 1 },
        { pattern: /^class\s+(\w+)/, type: "class", nameGroup: 1 },
      ];
  }
}

function detectBoundary(line: string, patterns: BoundaryPattern[]): BoundaryMatch | null {
  const trimmedLine = line.trimStart();

  for (const { pattern, type, nameGroup } of patterns) {
    const match = trimmedLine.match(pattern);
    if (match) {
      return {
        type,
        name: nameGroup !== undefined ? match[nameGroup] : undefined,
      };
    }
  }

  return null;
}

/**
 * Main chunking function - dispatches to appropriate strategy
 * For AST strategy, falls back to hybrid if AST parsing fails
 */
export async function chunkContentAsync(
  content: string,
  filePath: string,
  options: ChunkOptions,
): Promise<RawChunk[]> {
  const language = detectLanguage(filePath);

  switch (options.strategy) {
    case "ast": {
      // Try AST-based chunking first
      const astLanguage = detectAstLanguage(filePath);
      if (astLanguage && isAstSupported(astLanguage)) {
        try {
          const astChunks = await chunkByAst(content, filePath, {
            chunkSize: options.maxChunkSize,
            chunkOverlap: options.overlap,
          });

          if (astChunks && astChunks.length > 0) {
            // Convert AST chunks to RawChunk format
            return astChunks.map((chunk) => ({
              content: chunk.content,
              startLine: chunk.startLine,
              endLine: chunk.endLine,
              chunkType: chunk.nodeType,
              symbolName: chunk.symbolName,
            }));
          }
        } catch (error) {
          console.warn(`AST chunking failed for ${filePath}, falling back to hybrid:`, error);
        }
      }
      // Fall through to hybrid
      return chunkByHybrid(content, language, options);
    }

    case "lines":
      return chunkByLines(content, options);
    default:
      return chunkByHybrid(content, language, options);
  }
}

/**
 * Synchronous chunking function - uses hybrid/lines only (no AST)
 * Use chunkContentAsync for AST support
 */
export function chunkContent(content: string, filePath: string, options: ChunkOptions): RawChunk[] {
  const language = detectLanguage(filePath);

  switch (options.strategy) {
    case "lines":
      return chunkByLines(content, options);
    default:
      return chunkByHybrid(content, language, options);
  }
}
