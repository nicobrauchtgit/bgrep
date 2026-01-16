/**
 * AST-based code chunker using native tree-sitter
 * Inspired by claude-context's implementation
 *
 * Features:
 * - Extracts code chunks (functions, classes, methods)
 * - Extracts comments separately for semantic meaning
 * - Tracks hierarchical path (file > class > method)
 */

import path from "node:path";
import Parser from "tree-sitter";

// Language parsers - loaded dynamically
const languageCache: Map<string, unknown> = new Map();

/**
 * Splittable node types for each language
 * These represent logical code units that should be extracted as chunks
 */
const SPLITTABLE_NODE_TYPES: Record<string, string[]> = {
  javascript: [
    "function_declaration",
    "arrow_function",
    "class_declaration",
    "method_definition",
    "export_statement",
    "variable_declaration",
    "lexical_declaration",
  ],
  typescript: [
    "function_declaration",
    "arrow_function",
    "class_declaration",
    "method_definition",
    "export_statement",
    "interface_declaration",
    "type_alias_declaration",
    "variable_declaration",
    "lexical_declaration",
    "enum_declaration",
  ],
  python: ["function_definition", "class_definition", "decorated_definition"],
  go: [
    "function_declaration",
    "method_declaration",
    "type_declaration",
    "var_declaration",
    "const_declaration",
  ],
  rust: ["function_item", "impl_item", "struct_item", "enum_item", "trait_item", "mod_item"],
};

/**
 * Comment node types for each language
 */
const COMMENT_NODE_TYPES: Record<string, string[]> = {
  javascript: ["comment", "multiline_comment"],
  typescript: ["comment", "multiline_comment"],
  python: ["comment", "string"], // Python uses docstrings (strings) as comments
  go: ["comment"],
  rust: ["line_comment", "block_comment", "doc_comment"],
};

/**
 * Container node types that define scope (for hierarchical paths)
 */
const CONTAINER_NODE_TYPES: Record<string, string[]> = {
  javascript: [
    "class_declaration",
    "class_expression",
    "function_declaration",
    "method_definition",
  ],
  typescript: [
    "class_declaration",
    "class_expression",
    "function_declaration",
    "method_definition",
    "interface_declaration",
  ],
  python: ["class_definition", "function_definition"],
  go: ["type_declaration", "function_declaration", "method_declaration"],
  rust: ["impl_item", "struct_item", "enum_item", "trait_item", "mod_item", "function_item"],
};

/**
 * Map file extensions to language names
 */
const EXTENSION_TO_LANGUAGE: Record<string, string> = {
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".py": "python",
  ".pyw": "python",
  ".go": "go",
  ".rs": "rust",
};

/**
 * Represents an extracted comment
 */
export interface AstComment {
  /** Comment content (without delimiters) */
  content: string;
  /** Raw comment text (with delimiters) */
  raw: string;
  /** Starting line (1-indexed) */
  startLine: number;
  /** Ending line (1-indexed) */
  endLine: number;
  /** Comment type: line, block, or doc */
  commentType: "line" | "block" | "doc";
  /** Associated code chunk (if comment is directly above a chunk) */
  associatedSymbol?: string;
  /** Language */
  language: string;
}

/**
 * Represents an extracted code chunk
 */
export interface AstChunk {
  /** Chunk content */
  content: string;
  /** Starting line (1-indexed) */
  startLine: number;
  /** Ending line (1-indexed) */
  endLine: number;
  /** Type of AST node */
  nodeType: string;
  /** Symbol name if available */
  symbolName?: string;
  /** Hierarchical path: file > class > method */
  symbolPath: string;
  /** Parent symbol name (e.g., class name for a method) */
  parentSymbol?: string;
  /** Associated comments (docstrings, preceding comments) */
  comments: AstComment[];
  /** Language */
  language: string;
}

export interface AstChunkerOptions {
  /** Maximum chunk size in characters */
  chunkSize: number;
  /** Overlap between chunks in characters */
  chunkOverlap: number;
  /** Include comments in code chunks (vs separate) */
  includeCommentsInChunks: boolean;
}

export interface AstParseResult {
  /** Code chunks */
  chunks: AstChunk[];
  /** Standalone comments (not associated with code) */
  standaloneComments: AstComment[];
}

const DEFAULT_OPTIONS: AstChunkerOptions = {
  chunkSize: 2500,
  chunkOverlap: 300,
  includeCommentsInChunks: true,
};

/**
 * Load language parser dynamically
 */
function loadLanguageParser(language: string): unknown | null {
  if (languageCache.has(language)) {
    return languageCache.get(language);
  }

  try {
    let parser: unknown;
    switch (language) {
      case "javascript":
        parser = require("tree-sitter-javascript");
        break;
      case "typescript":
        parser = require("tree-sitter-typescript").typescript;
        break;
      case "python":
        parser = require("tree-sitter-python");
        break;
      case "go":
        parser = require("tree-sitter-go");
        break;
      case "rust":
        parser = require("tree-sitter-rust");
        break;
      default:
        return null;
    }
    languageCache.set(language, parser);
    return parser;
  } catch (error) {
    console.warn(`Failed to load parser for ${language}:`, error);
    return null;
  }
}

/**
 * Detect language from file path
 */
export function detectLanguage(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  return EXTENSION_TO_LANGUAGE[ext] ?? null;
}

/**
 * Check if AST chunking is supported for a language
 */
export function isAstSupported(language: string): boolean {
  return language in SPLITTABLE_NODE_TYPES;
}

/**
 * Extract symbol name from AST node
 */
function extractSymbolName(node: Parser.SyntaxNode): string | undefined {
  // Try common patterns for finding identifier/name nodes
  const nameNode =
    node.childForFieldName("name") ??
    node.childForFieldName("identifier") ??
    node.children.find((c) => c.type === "identifier" || c.type === "property_identifier");

  if (nameNode) {
    return nameNode.text;
  }

  // For variable declarations
  if (node.type === "variable_declaration" || node.type === "lexical_declaration") {
    const declarator = node.children.find((c) => c.type === "variable_declarator");
    if (declarator) {
      const nameChild = declarator.childForFieldName("name");
      if (nameChild) {
        return nameChild.text;
      }
    }
  }

  // For export statements, look for the declaration inside
  if (node.type === "export_statement") {
    const declaration = node.children.find(
      (c) =>
        c.type === "function_declaration" ||
        c.type === "class_declaration" ||
        c.type === "lexical_declaration" ||
        c.type === "interface_declaration" ||
        c.type === "type_alias_declaration",
    );
    if (declaration) {
      return extractSymbolName(declaration);
    }
  }

  // For impl items in Rust
  if (node.type === "impl_item") {
    const typeNode = node.childForFieldName("type");
    if (typeNode) {
      return typeNode.text;
    }
  }

  return undefined;
}

/**
 * Clean comment content by removing delimiters
 */
function cleanCommentContent(raw: string, language: string): string {
  let content = raw;

  // Remove JS/TS/Go/Rust style comments
  if (content.startsWith("//")) {
    content = content.slice(2).trim();
  } else if (content.startsWith("/*") && content.endsWith("*/")) {
    content = content.slice(2, -2).trim();
  } else if (content.startsWith("/**") && content.endsWith("*/")) {
    // JSDoc style
    content = content
      .slice(3, -2)
      .split("\n")
      .map((line) => line.replace(/^\s*\*\s?/, ""))
      .join("\n")
      .trim();
  }

  // Python comments
  if (language === "python") {
    if (content.startsWith("#")) {
      content = content.slice(1).trim();
    } else if (
      (content.startsWith('"""') && content.endsWith('"""')) ||
      (content.startsWith("'''") && content.endsWith("'''"))
    ) {
      content = content.slice(3, -3).trim();
    }
  }

  // Rust doc comments
  if (content.startsWith("///")) {
    content = content.slice(3).trim();
  } else if (content.startsWith("//!")) {
    content = content.slice(3).trim();
  }

  return content;
}

/**
 * Determine comment type
 */
function getCommentType(nodeType: string, content: string): "line" | "block" | "doc" {
  if (
    nodeType === "doc_comment" ||
    content.startsWith("/**") ||
    content.startsWith("///") ||
    content.startsWith("//!")
  ) {
    return "doc";
  }
  if (
    nodeType === "multiline_comment" ||
    nodeType === "block_comment" ||
    content.startsWith("/*")
  ) {
    return "block";
  }
  return "line";
}

/**
 * Extract all comments from AST
 */
function extractComments(
  rootNode: Parser.SyntaxNode,
  code: string,
  language: string,
): AstComment[] {
  const comments: AstComment[] = [];
  const commentTypes = COMMENT_NODE_TYPES[language] ?? ["comment"];

  const traverse = (node: Parser.SyntaxNode) => {
    if (commentTypes.includes(node.type)) {
      // For Python, only extract docstrings (strings that are the first statement in a function/class)
      if (language === "python" && node.type === "string") {
        const parent = node.parent;
        if (
          !parent ||
          parent.type !== "expression_statement" ||
          parent.parent?.type !== "block" ||
          parent.parent.children[0] !== parent
        ) {
          // Not a docstring, skip
          for (const child of node.children) {
            traverse(child);
          }
          return;
        }
      }

      const raw = code.slice(node.startIndex, node.endIndex);
      const content = cleanCommentContent(raw, language);

      if (content.trim().length > 0) {
        comments.push({
          content,
          raw,
          startLine: node.startPosition.row + 1,
          endLine: node.endPosition.row + 1,
          commentType: getCommentType(node.type, raw),
          language,
        });
      }
    }

    for (const child of node.children) {
      traverse(child);
    }
  };

  traverse(rootNode);
  return comments;
}

/**
 * Build hierarchical path for a node
 * Returns: file.ts > ClassName > methodName
 */
function buildSymbolPath(
  node: Parser.SyntaxNode,
  filePath: string,
  language: string,
): { path: string; parentSymbol?: string } {
  const containerTypes = CONTAINER_NODE_TYPES[language] ?? [];
  const ancestorNames: string[] = [];
  let parentSymbol: string | undefined;

  // Walk up the tree to find container ancestors
  let current = node.parent;

  while (current) {
    if (containerTypes.includes(current.type)) {
      const name = extractSymbolName(current);
      if (name) {
        ancestorNames.push(name);
        // The first ancestor found is the immediate parent
        if (!parentSymbol) {
          parentSymbol = name;
        }
      }
    }
    current = current.parent;
  }

  // Reverse ancestors so they go from outermost to innermost
  ancestorNames.reverse();

  // Build path: file > ancestors > current symbol
  const pathParts: string[] = [path.basename(filePath)];
  pathParts.push(...ancestorNames);

  // Add current symbol name
  const currentName = extractSymbolName(node);
  if (currentName) {
    pathParts.push(currentName);
  }

  return {
    path: pathParts.join(" > "),
    parentSymbol,
  };
}

/**
 * Find comments associated with a node (preceding comments or docstrings)
 */
function findAssociatedComments(
  node: Parser.SyntaxNode,
  allComments: AstComment[],
  code: string,
  language: string,
): AstComment[] {
  const nodeStartLine = node.startPosition.row + 1;
  const associated: AstComment[] = [];

  // Find comments that end right before this node starts
  for (const comment of allComments) {
    // Comment is directly above (within 1 line)
    if (comment.endLine >= nodeStartLine - 2 && comment.endLine < nodeStartLine) {
      associated.push(comment);
    }
  }

  // For Python, check for docstring inside the node
  if (language === "python") {
    const body = node.childForFieldName("body");
    if (body && body.children.length > 0) {
      const firstStmt = body.children[0];
      if (firstStmt.type === "expression_statement") {
        const expr = firstStmt.children[0];
        if (expr && expr.type === "string") {
          const raw = code.slice(expr.startIndex, expr.endIndex);
          if (raw.startsWith('"""') || raw.startsWith("'''")) {
            associated.push({
              content: cleanCommentContent(raw, language),
              raw,
              startLine: expr.startPosition.row + 1,
              endLine: expr.endPosition.row + 1,
              commentType: "doc",
              language,
            });
          }
        }
      }
    }
  }

  return associated;
}

/**
 * Extract chunks from AST with hierarchical paths and comments
 */
function extractChunksWithMetadata(
  rootNode: Parser.SyntaxNode,
  code: string,
  splittableTypes: string[],
  language: string,
  filePath: string,
  allComments: AstComment[],
): AstChunk[] {
  const chunks: AstChunk[] = [];
  const visitedRanges = new Set<string>();
  const usedCommentLines = new Set<number>();

  const traverse = (currentNode: Parser.SyntaxNode) => {
    if (splittableTypes.includes(currentNode.type)) {
      const startLine = currentNode.startPosition.row + 1;
      const endLine = currentNode.endPosition.row + 1;
      const rangeKey = `${startLine}-${endLine}`;

      if (!visitedRanges.has(rangeKey)) {
        const nodeText = code.slice(currentNode.startIndex, currentNode.endIndex);

        if (nodeText.trim().length > 0) {
          visitedRanges.add(rangeKey);

          const { path: symbolPath, parentSymbol } = buildSymbolPath(
            currentNode,
            filePath,
            language,
          );

          const associatedComments = findAssociatedComments(
            currentNode,
            allComments,
            code,
            language,
          );

          // Mark comments as used
          for (const comment of associatedComments) {
            for (let line = comment.startLine; line <= comment.endLine; line++) {
              usedCommentLines.add(line);
            }
          }

          chunks.push({
            content: nodeText,
            startLine,
            endLine,
            nodeType: currentNode.type,
            symbolName: extractSymbolName(currentNode),
            symbolPath,
            parentSymbol,
            comments: associatedComments,
            language,
          });
        }
      }
    }

    for (const child of currentNode.children) {
      traverse(child);
    }
  };

  traverse(rootNode);

  // Mark which comments were used
  for (const comment of allComments) {
    if (usedCommentLines.has(comment.startLine)) {
      // Comment is associated with a chunk
    }
  }

  return chunks;
}

/**
 * Split a large chunk into smaller pieces (preserving metadata)
 */
function splitLargeChunk(chunk: AstChunk, maxSize: number, overlap: number): AstChunk[] {
  const lines = chunk.content.split("\n");
  const result: AstChunk[] = [];

  let currentChunk: string[] = [];
  let currentSize = 0;
  let chunkStartLine = chunk.startLine;
  let partIndex = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineSize = line.length + 1;

    if (currentSize + lineSize > maxSize && currentChunk.length > 0) {
      partIndex++;
      result.push({
        content: currentChunk.join("\n"),
        startLine: chunkStartLine,
        endLine: chunkStartLine + currentChunk.length - 1,
        nodeType: chunk.nodeType,
        symbolName: chunk.symbolName ? `${chunk.symbolName}[part${partIndex}]` : undefined,
        symbolPath: chunk.symbolPath + (partIndex > 0 ? `[part${partIndex}]` : ""),
        parentSymbol: chunk.parentSymbol,
        comments: partIndex === 1 ? chunk.comments : [], // Only first part gets comments
        language: chunk.language,
      });

      const overlapLines = Math.ceil(overlap / 80);
      const startIdx = Math.max(0, currentChunk.length - overlapLines);

      currentChunk = currentChunk.slice(startIdx);
      chunkStartLine = chunk.startLine + i - currentChunk.length;
      currentSize = currentChunk.join("\n").length;
    }

    currentChunk.push(line);
    currentSize += lineSize;
  }

  if (currentChunk.length > 0) {
    partIndex++;
    result.push({
      content: currentChunk.join("\n"),
      startLine: chunkStartLine,
      endLine: chunk.endLine,
      nodeType: chunk.nodeType,
      symbolName: result.length > 0 ? `${chunk.symbolName}[part${partIndex}]` : chunk.symbolName,
      symbolPath: result.length > 0 ? `${chunk.symbolPath}[part${partIndex}]` : chunk.symbolPath,
      parentSymbol: chunk.parentSymbol,
      comments: result.length === 0 ? chunk.comments : [],
      language: chunk.language,
    });
  }

  return result;
}

/**
 * Refine chunks - split large ones
 */
function refineChunks(chunks: AstChunk[], options: AstChunkerOptions): AstChunk[] {
  const refined: AstChunk[] = [];

  for (const chunk of chunks) {
    if (chunk.content.length <= options.chunkSize) {
      refined.push(chunk);
    } else {
      const subChunks = splitLargeChunk(chunk, options.chunkSize, options.chunkOverlap);
      refined.push(...subChunks);
    }
  }

  return refined;
}

/**
 * Parse code and extract AST-based chunks with full metadata
 */
export async function parseWithAst(
  code: string,
  filePath: string,
  options: Partial<AstChunkerOptions> = {},
): Promise<AstParseResult | null> {
  const opts = { ...DEFAULT_OPTIONS, ...options };

  const language = detectLanguage(filePath);
  if (!language || !isAstSupported(language)) {
    return null;
  }

  const languageParser = loadLanguageParser(language);
  if (!languageParser) {
    return null;
  }

  try {
    const parser = new Parser();
    parser.setLanguage(languageParser as Parameters<typeof parser.setLanguage>[0]);

    const tree = parser.parse(code);
    const splittableTypes = SPLITTABLE_NODE_TYPES[language];

    // Extract all comments first
    const allComments = extractComments(tree.rootNode, code, language);

    // Extract chunks with metadata
    const chunks = extractChunksWithMetadata(
      tree.rootNode,
      code,
      splittableTypes,
      language,
      filePath,
      allComments,
    );

    if (chunks.length === 0) {
      return null;
    }

    // Find standalone comments (not associated with any chunk)
    const usedCommentLines = new Set<number>();
    for (const chunk of chunks) {
      for (const comment of chunk.comments) {
        for (let line = comment.startLine; line <= comment.endLine; line++) {
          usedCommentLines.add(line);
        }
      }
    }

    const standaloneComments = allComments.filter(
      (comment) => !usedCommentLines.has(comment.startLine),
    );

    // Refine chunks
    const refined = refineChunks(chunks, opts);

    return {
      chunks: refined,
      standaloneComments,
    };
  } catch (error) {
    console.error(`AST parsing failed for ${filePath}:`, error);
    return null;
  }
}

/**
 * Parse code and extract AST-based chunks (backward compatible)
 */
export async function chunkByAst(
  code: string,
  filePath: string,
  options: Partial<AstChunkerOptions> = {},
): Promise<AstChunk[] | null> {
  const result = await parseWithAst(code, filePath, options);
  return result?.chunks ?? null;
}

/**
 * Get list of supported languages
 */
export function getSupportedLanguages(): string[] {
  return Object.keys(SPLITTABLE_NODE_TYPES);
}
