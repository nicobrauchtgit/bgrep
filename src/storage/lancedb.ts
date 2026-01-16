/**
 * LanceDB storage wrapper for vector storage and search
 */

import fs from "node:fs";
import type { Connection, Table } from "@lancedb/lancedb";
import * as lancedb from "@lancedb/lancedb";
import type {
  CommentSearchResult,
  FileMetadata,
  IndexStats,
  SearchResult,
  StoredChunk,
  StoredComment,
} from "./types.js";

const CHUNKS_TABLE = "chunks";
const COMMENTS_TABLE = "comments";
const FILES_TABLE = "files";
const META_TABLE = "meta";

export interface VectorStoreConfig {
  /** Path to the database directory */
  dbPath: string;
  /** Vector dimensions */
  dimensions: number;
  /** Provider name */
  provider: string;
  /** Model name */
  model: string;
}

export class VectorStore {
  private db: Connection | null = null;
  private chunksTable: Table | null = null;
  private commentsTable: Table | null = null;
  private filesTable: Table | null = null;
  private config: VectorStoreConfig;
  private initialized = false;

  constructor(config: VectorStoreConfig) {
    this.config = config;
  }

  /**
   * Initialize the database connection and tables
   */
  async initialize(): Promise<void> {
    if (this.initialized) return;

    // Ensure directory exists
    await fs.promises.mkdir(this.config.dbPath, { recursive: true });

    // Connect to LanceDB
    this.db = await lancedb.connect(this.config.dbPath);

    // Initialize tables
    await this.initializeTables();

    this.initialized = true;
  }

  private async initializeTables(): Promise<void> {
    if (!this.db) throw new Error("Database not connected");

    const existingTables = await this.db.tableNames();

    // Initialize chunks table
    if (existingTables.includes(CHUNKS_TABLE)) {
      this.chunksTable = await this.db.openTable(CHUNKS_TABLE);
    }

    // Initialize comments table
    if (existingTables.includes(COMMENTS_TABLE)) {
      this.commentsTable = await this.db.openTable(COMMENTS_TABLE);
    }

    // Initialize files table
    if (existingTables.includes(FILES_TABLE)) {
      this.filesTable = await this.db.openTable(FILES_TABLE);
    }

    // Initialize meta table if needed
    if (!existingTables.includes(META_TABLE)) {
      await this.db.createTable(META_TABLE, [
        {
          key: "stats",
          value: JSON.stringify({
            totalChunks: 0,
            totalComments: 0,
            totalFiles: 0,
            dimensions: this.config.dimensions,
            provider: this.config.provider,
            model: this.config.model,
            lastFullIndex: 0,
            lastUpdate: 0,
          } satisfies IndexStats),
        },
      ]);
    }
  }

  /**
   * Add chunks to the store
   */
  async addChunks(chunks: StoredChunk[]): Promise<void> {
    if (!this.db) throw new Error("Database not initialized");
    if (chunks.length === 0) return;

    const records = chunks.map((chunk) => ({
      id: chunk.id,
      vector: chunk.vector,
      filePath: chunk.filePath,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      content: chunk.content,
      language: chunk.language,
      chunkType: chunk.chunkType,
      symbolName: chunk.symbolName ?? "",
      symbolPath: chunk.symbolPath ?? "",
      parentSymbol: chunk.parentSymbol ?? "",
      docstring: chunk.docstring ?? "",
      mtime: chunk.mtime,
      contentHash: chunk.contentHash,
    }));

    if (this.chunksTable) {
      await this.chunksTable.add(records);
    } else {
      this.chunksTable = await this.db.createTable(CHUNKS_TABLE, records);
    }
  }

  /**
   * Add comments to the store
   */
  async addComments(comments: StoredComment[]): Promise<void> {
    if (!this.db) throw new Error("Database not initialized");
    if (comments.length === 0) return;

    const records = comments.map((comment) => ({
      id: comment.id,
      vector: comment.vector,
      filePath: comment.filePath,
      startLine: comment.startLine,
      endLine: comment.endLine,
      content: comment.content,
      raw: comment.raw,
      commentType: comment.commentType,
      associatedSymbol: comment.associatedSymbol ?? "",
      language: comment.language,
    }));

    if (this.commentsTable) {
      await this.commentsTable.add(records);
    } else {
      this.commentsTable = await this.db.createTable(COMMENTS_TABLE, records);
    }
  }

  /**
   * Update file metadata
   */
  async updateFileMetadata(files: FileMetadata[]): Promise<void> {
    if (!this.db) throw new Error("Database not initialized");
    if (files.length === 0) return;

    const records = files.map((file) => ({
      filePath: file.filePath,
      mtime: file.mtime,
      contentHash: file.contentHash,
      chunkCount: file.chunkCount,
      commentCount: file.commentCount ?? 0,
      indexedAt: file.indexedAt,
    }));

    if (this.filesTable) {
      // Delete existing entries for these files first
      for (const file of files) {
        await this.filesTable.delete(`"filePath" = '${escapeString(file.filePath)}'`);
      }
      await this.filesTable.add(records);
    } else {
      this.filesTable = await this.db.createTable(FILES_TABLE, records);
    }
  }

  /**
   * Get file metadata
   */
  async getFileMetadata(filePath: string): Promise<FileMetadata | null> {
    if (!this.filesTable) return null;

    const results = await this.filesTable
      .query()
      .where(`"filePath" = '${escapeString(filePath)}'`)
      .limit(1)
      .toArray();

    if (results.length === 0) return null;

    const row = results[0];
    return {
      filePath: row.filePath as string,
      mtime: row.mtime as number,
      contentHash: row.contentHash as string,
      chunkCount: row.chunkCount as number,
      commentCount: (row.commentCount as number) ?? 0,
      indexedAt: row.indexedAt as number,
    };
  }

  /**
   * Get all file metadata
   */
  async getAllFileMetadata(): Promise<FileMetadata[]> {
    if (!this.filesTable) return [];

    const results = await this.filesTable.query().toArray();

    return results.map((row) => ({
      filePath: row.filePath as string,
      mtime: row.mtime as number,
      contentHash: row.contentHash as string,
      chunkCount: row.chunkCount as number,
      commentCount: (row.commentCount as number) ?? 0,
      indexedAt: row.indexedAt as number,
    }));
  }

  /**
   * Delete chunks and comments for a specific file
   */
  async deleteFileChunks(filePath: string): Promise<void> {
    if (this.chunksTable) {
      await this.chunksTable.delete(`"filePath" = '${escapeString(filePath)}'`);
    }
    if (this.commentsTable) {
      await this.commentsTable.delete(`"filePath" = '${escapeString(filePath)}'`);
    }
    if (this.filesTable) {
      await this.filesTable.delete(`"filePath" = '${escapeString(filePath)}'`);
    }
  }

  /**
   * Search for similar chunks
   */
  async search(
    queryVector: number[],
    options: {
      limit?: number;
      filter?: string;
      minScore?: number;
    } = {},
  ): Promise<SearchResult[]> {
    if (!this.chunksTable) return [];

    const { limit = 10, filter, minScore = 0 } = options;

    let query = this.chunksTable.search(queryVector).limit(limit);

    if (filter) {
      query = query.where(filter);
    }

    const results = await query.toArray();

    return results
      .map((row) => {
        const distance = row._distance as number;
        // Convert L2 distance to similarity score (0-1)
        const score = 1 / (1 + distance);

        return {
          chunk: {
            id: row.id as string,
            filePath: row.filePath as string,
            startLine: row.startLine as number,
            endLine: row.endLine as number,
            content: row.content as string,
            language: row.language as string,
            chunkType: row.chunkType as string,
            symbolName: (row.symbolName as string) || undefined,
            symbolPath: (row.symbolPath as string) || "",
            parentSymbol: (row.parentSymbol as string) || undefined,
            docstring: (row.docstring as string) || undefined,
            mtime: row.mtime as number,
            contentHash: row.contentHash as string,
          },
          distance,
          score,
        };
      })
      .filter((result) => result.score >= minScore);
  }

  /**
   * Search for similar comments
   */
  async searchComments(
    queryVector: number[],
    options: {
      limit?: number;
      filter?: string;
      minScore?: number;
    } = {},
  ): Promise<CommentSearchResult[]> {
    if (!this.commentsTable) return [];

    const { limit = 10, filter, minScore = 0 } = options;

    let query = this.commentsTable.search(queryVector).limit(limit);

    if (filter) {
      query = query.where(filter);
    }

    const results = await query.toArray();

    return results
      .map((row) => {
        const distance = row._distance as number;
        const score = 1 / (1 + distance);

        return {
          comment: {
            id: row.id as string,
            filePath: row.filePath as string,
            startLine: row.startLine as number,
            endLine: row.endLine as number,
            content: row.content as string,
            raw: row.raw as string,
            commentType: row.commentType as "line" | "block" | "doc",
            associatedSymbol: (row.associatedSymbol as string) || undefined,
            language: row.language as string,
            vector: row.vector as number[],
          },
          distance,
          score,
        };
      })
      .filter((result) => result.score >= minScore);
  }

  /**
   * Get index statistics
   */
  async getStats(): Promise<IndexStats | null> {
    if (!this.db) return null;

    const tables = await this.db.tableNames();
    if (!tables.includes(META_TABLE)) return null;

    const metaTable = await this.db.openTable(META_TABLE);
    const results = await metaTable.query().where("key = 'stats'").limit(1).toArray();

    if (results.length === 0) return null;

    return JSON.parse(results[0].value as string) as IndexStats;
  }

  /**
   * Update index statistics
   */
  async updateStats(stats: Partial<IndexStats>): Promise<void> {
    if (!this.db) return;

    const currentStats = (await this.getStats()) ?? {
      totalChunks: 0,
      totalComments: 0,
      totalFiles: 0,
      dimensions: this.config.dimensions,
      provider: this.config.provider,
      model: this.config.model,
      lastFullIndex: 0,
      lastUpdate: 0,
    };

    const newStats = { ...currentStats, ...stats };

    const metaTable = await this.db.openTable(META_TABLE);
    await metaTable.delete("key = 'stats'");
    await metaTable.add([{ key: "stats", value: JSON.stringify(newStats) }]);
  }

  /**
   * Count total chunks
   */
  async countChunks(): Promise<number> {
    if (!this.chunksTable) return 0;
    return this.chunksTable.countRows();
  }

  /**
   * Count total comments
   */
  async countComments(): Promise<number> {
    if (!this.commentsTable) return 0;
    return this.commentsTable.countRows();
  }

  /**
   * Count total files
   */
  async countFiles(): Promise<number> {
    if (!this.filesTable) return 0;
    return this.filesTable.countRows();
  }

  /**
   * Drop all tables (reset the index)
   */
  async reset(): Promise<void> {
    if (!this.db) return;

    const tables = await this.db.tableNames();
    for (const table of tables) {
      await this.db.dropTable(table);
    }

    this.chunksTable = null;
    this.commentsTable = null;
    this.filesTable = null;

    await this.initializeTables();
  }

  /**
   * Close the database connection
   */
  async close(): Promise<void> {
    // LanceDB doesn't require explicit close
    this.db = null;
    this.chunksTable = null;
    this.commentsTable = null;
    this.filesTable = null;
    this.initialized = false;
  }
}

/**
 * Escape single quotes in SQL strings
 */
function escapeString(str: string): string {
  return str.replace(/'/g, "''");
}

/**
 * Create a vector store instance
 */
export function createVectorStore(config: VectorStoreConfig): VectorStore {
  return new VectorStore(config);
}
