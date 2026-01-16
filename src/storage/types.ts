/**
 * Storage types for code chunks and search results
 */

/**
 * A stored comment with metadata
 */
export interface StoredComment {
  /** Unique identifier for this comment */
  id: string;
  /** File path relative to project root */
  filePath: string;
  /** Starting line number (1-indexed) */
  startLine: number;
  /** Ending line number (1-indexed) */
  endLine: number;
  /** The comment content (cleaned, without delimiters) */
  content: string;
  /** Raw comment text (with delimiters) */
  raw: string;
  /** Comment type: line, block, or doc */
  commentType: "line" | "block" | "doc";
  /** Associated symbol name (if comment is for a specific function/class) */
  associatedSymbol?: string;
  /** Language of the file */
  language: string;
  /** The embedding vector */
  vector: number[];
}

/**
 * A code chunk with metadata
 */
export interface CodeChunk {
  /** Unique identifier for this chunk */
  id: string;
  /** File path relative to project root */
  filePath: string;
  /** Starting line number (1-indexed) */
  startLine: number;
  /** Ending line number (1-indexed) */
  endLine: number;
  /** The actual code/text content */
  content: string;
  /** Language of the file (e.g., "typescript", "python") */
  language: string;
  /** Type of chunk (e.g., "function_declaration", "class_declaration", "block") */
  chunkType: string;
  /** Optional symbol name (function name, class name, etc.) */
  symbolName?: string;
  /** Hierarchical path: file > class > method */
  symbolPath: string;
  /** Parent symbol name (e.g., class name for a method) */
  parentSymbol?: string;
  /** Associated comment/docstring content (for semantic enrichment) */
  docstring?: string;
  /** File modification timestamp */
  mtime: number;
  /** Content hash for change detection */
  contentHash: string;
}

/**
 * A stored chunk with embedding vector
 */
export interface StoredChunk extends CodeChunk {
  /** The embedding vector */
  vector: number[];
}

/**
 * Search result with similarity score
 */
export interface SearchResult {
  /** The matched chunk */
  chunk: CodeChunk;
  /** Similarity score (lower is more similar for L2 distance) */
  distance: number;
  /** Normalized similarity score (0-1, higher is better) */
  score: number;
}

/**
 * Search result for comments
 */
export interface CommentSearchResult {
  /** The matched comment */
  comment: StoredComment;
  /** Similarity score (lower is more similar for L2 distance) */
  distance: number;
  /** Normalized similarity score (0-1, higher is better) */
  score: number;
}

/**
 * File metadata for change tracking
 */
export interface FileMetadata {
  /** File path relative to project root */
  filePath: string;
  /** File modification timestamp */
  mtime: number;
  /** Content hash */
  contentHash: string;
  /** Number of chunks from this file */
  chunkCount: number;
  /** Number of comments from this file */
  commentCount: number;
  /** Last indexed timestamp */
  indexedAt: number;
}

/**
 * Index statistics
 */
export interface IndexStats {
  /** Total number of chunks */
  totalChunks: number;
  /** Total number of comments indexed */
  totalComments: number;
  /** Total number of files indexed */
  totalFiles: number;
  /** Vector dimensions */
  dimensions: number;
  /** Provider used for embeddings */
  provider: string;
  /** Model used for embeddings */
  model: string;
  /** Last full index timestamp */
  lastFullIndex: number;
  /** Last incremental update timestamp */
  lastUpdate: number;
}
