/**
 * File indexer with incremental change detection
 * Inspired by mgrep's mtime + hash approach
 */

import fs from "node:fs";
import path from "node:path";
import { glob } from "glob";
import ignore, { type Ignore } from "ignore";
import { isText } from "istextorbinary";
import pLimit from "p-limit";

import type { CodeSearchConfig } from "../config/index.js";
import type { EmbeddingProvider } from "../providers/index.js";
import type { StoredChunk, VectorStore } from "../storage/index.js";
import { parseWithAst } from "./ast-chunker.js";
import {
  type ChunkOptions,
  chunkContentAsync,
  detectLanguage,
  generateChunkId,
  hashContent,
} from "./chunker.js";
import { isStructuredFile, parseStructuredFile } from "./structured-chunker.js";

export interface IndexerOptions {
  /** Root directory to index */
  rootDir: string;
  /** Configuration */
  config: CodeSearchConfig;
  /** Embedding provider */
  provider: EmbeddingProvider;
  /** Vector store */
  store: VectorStore;
  /** Progress callback */
  onProgress?: (progress: IndexProgress) => void;
}

export interface IndexProgress {
  phase: "scanning" | "checking" | "embedding" | "storing" | "complete";
  totalFiles: number;
  processedFiles: number;
  currentFile?: string;
  addedFiles: number;
  modifiedFiles: number;
  removedFiles: number;
  skippedFiles: number;
}

export interface IndexResult {
  totalFiles: number;
  addedFiles: number;
  modifiedFiles: number;
  removedFiles: number;
  skippedFiles: number;
  totalChunks: number;
  duration: number;
}

export interface FileChange {
  filePath: string;
  type: "added" | "modified" | "removed";
}

/**
 * Main indexer class
 */
export class Indexer {
  private rootDir: string;
  private config: CodeSearchConfig;
  private provider: EmbeddingProvider;
  private store: VectorStore;
  private onProgress?: (progress: IndexProgress) => void;
  private ignoreFilter: Ignore;

  constructor(options: IndexerOptions) {
    this.rootDir = path.resolve(options.rootDir);
    this.config = options.config;
    this.provider = options.provider;
    this.store = options.store;
    this.onProgress = options.onProgress;

    // Set up ignore filter
    this.ignoreFilter = ignore();
    this.ignoreFilter.add(this.config.exclude);

    // Try to load .gitignore
    this.loadGitignore();
  }

  private loadGitignore(): void {
    const gitignorePath = path.join(this.rootDir, ".gitignore");
    try {
      const content = fs.readFileSync(gitignorePath, "utf-8");
      this.ignoreFilter.add(content);
    } catch {
      // .gitignore not found, ignore
    }
  }

  /**
   * Run a full index of the codebase
   */
  async indexAll(): Promise<IndexResult> {
    const startTime = Date.now();

    // Reset the store for full reindex
    await this.store.reset();

    const progress: IndexProgress = {
      phase: "scanning",
      totalFiles: 0,
      processedFiles: 0,
      addedFiles: 0,
      modifiedFiles: 0,
      removedFiles: 0,
      skippedFiles: 0,
    };

    // Scan for files
    this.reportProgress(progress);
    const files = await this.scanFiles();
    progress.totalFiles = files.length;
    progress.phase = "embedding";
    this.reportProgress(progress);

    // Process files
    let totalChunks = 0;
    const limit = pLimit(this.config.watch.concurrency);

    const tasks = files.map((filePath) =>
      limit(async () => {
        try {
          const chunks = await this.processFile(filePath);
          totalChunks += chunks;
          progress.processedFiles++;
          progress.addedFiles++;
          progress.currentFile = filePath;
          this.reportProgress(progress);
        } catch (error) {
          console.error(`Error processing ${filePath}:`, error);
          progress.skippedFiles++;
        }
      }),
    );

    await Promise.all(tasks);

    // Update stats
    progress.phase = "complete";
    this.reportProgress(progress);

    await this.store.updateStats({
      totalChunks,
      totalFiles: progress.addedFiles,
      lastFullIndex: Date.now(),
      lastUpdate: Date.now(),
    });

    return {
      totalFiles: files.length,
      addedFiles: progress.addedFiles,
      modifiedFiles: 0,
      removedFiles: 0,
      skippedFiles: progress.skippedFiles,
      totalChunks,
      duration: Date.now() - startTime,
    };
  }

  /**
   * Run incremental index - only process changed files
   */
  async indexIncremental(): Promise<IndexResult> {
    const startTime = Date.now();

    const progress: IndexProgress = {
      phase: "scanning",
      totalFiles: 0,
      processedFiles: 0,
      addedFiles: 0,
      modifiedFiles: 0,
      removedFiles: 0,
      skippedFiles: 0,
    };

    this.reportProgress(progress);

    // Detect changes
    const changes = await this.detectChanges();
    progress.totalFiles = changes.length;
    progress.phase = "embedding";
    this.reportProgress(progress);

    let totalChunks = 0;
    const limit = pLimit(this.config.watch.concurrency);

    const tasks = changes.map((change) =>
      limit(async () => {
        try {
          if (change.type === "removed") {
            await this.store.deleteFileChunks(change.filePath);
            progress.removedFiles++;
          } else {
            // Delete old chunks first for modified files
            if (change.type === "modified") {
              await this.store.deleteFileChunks(change.filePath);
            }

            const chunks = await this.processFile(change.filePath);
            totalChunks += chunks;

            if (change.type === "added") {
              progress.addedFiles++;
            } else {
              progress.modifiedFiles++;
            }
          }

          progress.processedFiles++;
          progress.currentFile = change.filePath;
          this.reportProgress(progress);
        } catch (error) {
          console.error(`Error processing ${change.filePath}:`, error);
          progress.skippedFiles++;
        }
      }),
    );

    await Promise.all(tasks);

    // Update stats
    progress.phase = "complete";
    this.reportProgress(progress);

    const currentStats = await this.store.getStats();
    await this.store.updateStats({
      totalChunks: (currentStats?.totalChunks ?? 0) + totalChunks,
      totalFiles: await this.store.countFiles(),
      lastUpdate: Date.now(),
    });

    return {
      totalFiles: changes.length,
      addedFiles: progress.addedFiles,
      modifiedFiles: progress.modifiedFiles,
      removedFiles: progress.removedFiles,
      skippedFiles: progress.skippedFiles,
      totalChunks,
      duration: Date.now() - startTime,
    };
  }

  /**
   * Index a single file
   */
  async indexFile(filePath: string): Promise<number> {
    // Delete existing chunks for this file
    await this.store.deleteFileChunks(filePath);

    // Process the file
    return this.processFile(filePath);
  }

  /**
   * Remove a file from the index
   */
  async removeFile(filePath: string): Promise<void> {
    await this.store.deleteFileChunks(filePath);
  }

  /**
   * Scan for all indexable files
   */
  private async scanFiles(): Promise<string[]> {
    const allFiles: string[] = [];

    for (const pattern of this.config.include) {
      const matches = await glob(pattern, {
        cwd: this.rootDir,
        nodir: true,
        absolute: false,
      });

      for (const match of matches) {
        if (!this.ignoreFilter.ignores(match)) {
          allFiles.push(match);
        }
      }
    }

    // Deduplicate
    return [...new Set(allFiles)];
  }

  /**
   * Detect file changes since last index
   */
  async detectChanges(): Promise<FileChange[]> {
    const changes: FileChange[] = [];

    // Get current files
    const currentFiles = await this.scanFiles();
    const currentFileSet = new Set(currentFiles);

    // Get indexed files
    const indexedFiles = await this.store.getAllFileMetadata();
    const indexedFileMap = new Map(indexedFiles.map((f) => [f.filePath, f]));

    // Check for added or modified files
    for (const filePath of currentFiles) {
      const absolutePath = path.join(this.rootDir, filePath);
      const stat = await fs.promises.stat(absolutePath);
      const indexed = indexedFileMap.get(filePath);

      if (!indexed) {
        // New file
        changes.push({ filePath, type: "added" });
      } else if (stat.mtimeMs > indexed.mtime) {
        // mtime changed - check content hash
        const content = await fs.promises.readFile(absolutePath, "utf-8");
        const hash = hashContent(content);

        if (hash !== indexed.contentHash) {
          changes.push({ filePath, type: "modified" });
        }
      }
    }

    // Check for removed files
    for (const [filePath] of indexedFileMap) {
      if (!currentFileSet.has(filePath)) {
        changes.push({ filePath, type: "removed" });
      }
    }

    return changes;
  }

  /**
   * Process a single file - chunk, embed, and store
   */
  private async processFile(filePath: string): Promise<number> {
    const absolutePath = path.join(this.rootDir, filePath);

    // Read file as buffer first for binary detection
    const buffer = await fs.promises.readFile(absolutePath);
    const stat = await fs.promises.stat(absolutePath);

    // Skip binary files
    if (!isText(filePath, buffer)) {
      return 0;
    }

    const content = buffer.toString("utf-8");

    // Skip empty files
    if (!content.trim()) {
      return 0;
    }

    const language = detectLanguage(filePath);
    const contentHash = hashContent(content);

    // Try structured file parsing first (JSON/YAML)
    if (isStructuredFile(filePath)) {
      const structuredResult = parseStructuredFile(content, filePath);
      if (structuredResult && structuredResult.chunks.length > 0) {
        return this.processStructuredChunks(
          filePath,
          structuredResult.chunks,
          contentHash,
          stat.mtimeMs,
        );
      }
    }

    // Try AST-based parsing first for better metadata
    if (this.config.chunking.strategy === "ast") {
      const astResult = await parseWithAst(content, filePath, {
        chunkSize: this.config.chunking.maxChunkSize,
        chunkOverlap: this.config.chunking.overlap,
      });

      if (astResult && astResult.chunks.length > 0) {
        // Generate embeddings for chunks
        const chunkTexts = astResult.chunks.map((c) => c.content);
        const chunkEmbeddings = await this.provider.embedBatch(chunkTexts);

        // Create stored chunks with full metadata
        const storedChunks: StoredChunk[] = astResult.chunks.map((chunk, i) => ({
          id: generateChunkId(filePath, chunk.startLine, contentHash),
          filePath,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          content: chunk.content,
          language,
          chunkType: chunk.nodeType,
          symbolName: chunk.symbolName,
          symbolPath: chunk.symbolPath,
          parentSymbol: chunk.parentSymbol,
          docstring:
            chunk.comments.length > 0 ? chunk.comments.map((c) => c.content).join("\n") : undefined,
          mtime: stat.mtimeMs,
          contentHash,
          vector: chunkEmbeddings[i].vector,
        }));

        // Store chunks
        await this.store.addChunks(storedChunks);

        // Optionally store standalone comments separately
        // (comments not associated with any code chunk)
        if (astResult.standaloneComments.length > 0) {
          const commentTexts = astResult.standaloneComments.map((c) => c.content);
          const commentEmbeddings = await this.provider.embedBatch(commentTexts);

          const storedComments = astResult.standaloneComments.map((comment, i) => ({
            id: generateChunkId(filePath, comment.startLine, `${contentHash}-comment`),
            filePath,
            startLine: comment.startLine,
            endLine: comment.endLine,
            content: comment.content,
            raw: comment.raw,
            commentType: comment.commentType,
            associatedSymbol: comment.associatedSymbol,
            language,
            vector: commentEmbeddings[i].vector,
          }));

          await this.store.addComments(storedComments);
        }

        // Update file metadata
        await this.store.updateFileMetadata([
          {
            filePath,
            mtime: stat.mtimeMs,
            contentHash,
            chunkCount: storedChunks.length,
            commentCount: astResult.standaloneComments.length,
            indexedAt: Date.now(),
          },
        ]);

        return storedChunks.length;
      }
    }

    // Fall back to regular chunking
    const chunkOptions: ChunkOptions = {
      maxChunkSize: this.config.chunking.maxChunkSize,
      overlap: this.config.chunking.overlap,
      strategy: this.config.chunking.strategy,
    };

    const rawChunks = await chunkContentAsync(content, filePath, chunkOptions);

    if (rawChunks.length === 0) {
      return 0;
    }

    // Generate embeddings
    const texts = rawChunks.map((c) => c.content);
    const embeddings = await this.provider.embedBatch(texts);

    const storedChunks: StoredChunk[] = rawChunks.map((chunk, i) => ({
      id: generateChunkId(filePath, chunk.startLine, contentHash),
      filePath,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      content: chunk.content,
      language,
      chunkType: chunk.chunkType,
      symbolName: chunk.symbolName,
      symbolPath: `${path.basename(filePath)}${chunk.symbolName ? ` > ${chunk.symbolName}` : ""}`,
      parentSymbol: undefined,
      docstring: undefined,
      mtime: stat.mtimeMs,
      contentHash,
      vector: embeddings[i].vector,
    }));

    // Store chunks
    await this.store.addChunks(storedChunks);

    // Update file metadata
    await this.store.updateFileMetadata([
      {
        filePath,
        mtime: stat.mtimeMs,
        contentHash,
        chunkCount: storedChunks.length,
        commentCount: 0,
        indexedAt: Date.now(),
      },
    ]);

    return storedChunks.length;
  }

  /**
   * Process structured file chunks (JSON/YAML)
   */
  private async processStructuredChunks(
    filePath: string,
    chunks: import("./structured-chunker.js").StructuredChunk[],
    contentHash: string,
    mtime: number,
  ): Promise<number> {
    // Generate embeddings for all chunks
    const chunkTexts = chunks.map((c) => {
      // Include description in embedding text for better semantic search
      const parts = [c.content];
      if (c.description) {
        parts.push(c.description);
      }
      if (c.key) {
        parts.push(`key: ${c.key}`);
      }
      return parts.join("\n");
    });

    const embeddings = await this.provider.embedBatch(chunkTexts);

    // Create stored chunks
    const storedChunks: StoredChunk[] = chunks.map((chunk, i) => ({
      id: generateChunkId(filePath, chunk.startLine, contentHash),
      filePath,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      content: chunk.content,
      language: chunk.language,
      chunkType: chunk.chunkType,
      symbolName: chunk.key,
      symbolPath: chunk.jsonPath,
      parentSymbol: undefined,
      docstring: chunk.description,
      mtime,
      contentHash,
      vector: embeddings[i].vector,
    }));

    // Store chunks
    await this.store.addChunks(storedChunks);

    // Update file metadata
    await this.store.updateFileMetadata([
      {
        filePath,
        mtime,
        contentHash,
        chunkCount: storedChunks.length,
        commentCount: 0,
        indexedAt: Date.now(),
      },
    ]);

    return storedChunks.length;
  }

  private reportProgress(progress: IndexProgress): void {
    if (this.onProgress) {
      this.onProgress({ ...progress });
    }
  }
}

/**
 * Create an indexer instance
 */
export function createIndexer(options: IndexerOptions): Indexer {
  return new Indexer(options);
}
