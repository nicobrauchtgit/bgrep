/**
 * File watcher for continuous indexing
 * Uses chokidar for robust cross-platform watching
 * Implements smart waiting (syntax-based) + debouncing fallback
 */

import fs from "node:fs";
import path from "node:path";
import chokidar, { type FSWatcher } from "chokidar";
import ignore, { type Ignore } from "ignore";

import type { CodeSearchConfig } from "../config/index.js";
import { checkCompleteness, supportsCompletenessCheck } from "./completeness.js";
import type { Indexer } from "./indexer.js";

export interface WatcherOptions {
  /** Root directory to watch */
  rootDir: string;
  /** Configuration */
  config: CodeSearchConfig;
  /** Indexer instance */
  indexer: Indexer;
  /** Callback for watch events */
  onEvent?: (event: WatchEvent) => void;
  /** Callback for errors */
  onError?: (error: Error) => void;
}

export interface WatchEvent {
  type: "add" | "change" | "unlink" | "ready" | "batch-start" | "batch-end" | "waiting";
  filePath?: string;
  batchSize?: number;
  duration?: number;
  /** Reason for waiting (incomplete code) */
  reason?: string;
}

interface PendingChange {
  filePath: string;
  type: "add" | "change" | "unlink";
  timestamp: number;
  /** Number of times we've checked and found incomplete */
  checkCount: number;
  /** Last incompleteness reason */
  lastReason?: string;
}

/**
 * File watcher with debouncing
 */
export class Watcher {
  private rootDir: string;
  private config: CodeSearchConfig;
  private indexer: Indexer;
  private onEvent?: (event: WatchEvent) => void;
  private onError?: (error: Error) => void;

  private watcher: FSWatcher | null = null;
  private ignoreFilter: Ignore;
  private pendingChanges: Map<string, PendingChange> = new Map();
  private debounceTimer: NodeJS.Timeout | null = null;
  private isProcessing = false;

  constructor(options: WatcherOptions) {
    this.rootDir = path.resolve(options.rootDir);
    this.config = options.config;
    this.indexer = options.indexer;
    this.onEvent = options.onEvent;
    this.onError = options.onError;

    // Set up ignore filter
    this.ignoreFilter = ignore();
    this.ignoreFilter.add(this.config.exclude);

    // Load .gitignore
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
   * Start watching for file changes
   */
  async start(): Promise<void> {
    if (this.watcher) {
      throw new Error("Watcher is already running");
    }

    // Create watcher
    this.watcher = chokidar.watch(this.config.include, {
      cwd: this.rootDir,
      ignored: (filePath: string) => {
        // Get relative path for ignore check
        const relativePath = path.relative(this.rootDir, filePath);
        if (!relativePath) return false;
        return this.ignoreFilter.ignores(relativePath);
      },
      persistent: true,
      ignoreInitial: true,
      awaitWriteFinish: {
        stabilityThreshold: 100,
        pollInterval: 50,
      },
    });

    // Set up event handlers
    this.watcher
      .on("add", (filePath) => this.handleChange(filePath, "add"))
      .on("change", (filePath) => this.handleChange(filePath, "change"))
      .on("unlink", (filePath) => this.handleChange(filePath, "unlink"))
      .on("ready", () => {
        this.reportEvent({ type: "ready" });
      })
      .on("error", (error: unknown) => {
        if (this.onError) {
          this.onError(error instanceof Error ? error : new Error(String(error)));
        }
      });
  }

  /**
   * Stop watching
   */
  async stop(): Promise<void> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }

    // Process any remaining changes
    if (this.pendingChanges.size > 0) {
      await this.processPendingChanges();
    }
  }

  /**
   * Handle a file change event
   */
  private handleChange(filePath: string, type: "add" | "change" | "unlink"): void {
    const existing = this.pendingChanges.get(filePath);

    // Store the change
    this.pendingChanges.set(filePath, {
      filePath,
      type,
      timestamp: Date.now(),
      checkCount: existing?.checkCount ?? 0,
      lastReason: existing?.lastReason,
    });

    this.reportEvent({ type, filePath });

    // Reset debounce timer
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }

    // Use smart waiting if enabled
    if (this.config.watch.smartWait) {
      this.scheduleSmartProcess();
    } else {
      // Traditional debounce
      this.debounceTimer = setTimeout(() => {
        this.processPendingChanges().catch((error) => {
          if (this.onError) {
            this.onError(error as Error);
          }
        });
      }, this.config.watch.debounceMs);
    }
  }

  /**
   * Schedule processing with smart completeness checking
   */
  private scheduleSmartProcess(): void {
    // Short initial delay to batch rapid saves
    this.debounceTimer = setTimeout(async () => {
      await this.processWithCompletenessCheck();
    }, 100); // 100ms initial delay
  }

  /**
   * Process changes, checking for code completeness
   */
  private async processWithCompletenessCheck(): Promise<void> {
    if (this.isProcessing || this.pendingChanges.size === 0) {
      return;
    }

    const readyChanges: PendingChange[] = [];
    const waitingChanges: PendingChange[] = [];
    const maxWaitTime = this.config.watch.maxWaitMs ?? 5000; // Default 5s max wait
    const maxChecks = this.config.watch.maxChecks ?? 10; // Default 10 checks before forcing

    for (const [filePath, change] of this.pendingChanges) {
      // Deletions are always ready
      if (change.type === "unlink") {
        readyChanges.push(change);
        continue;
      }

      // Check if we've waited too long (fallback to timeout)
      const waitTime = Date.now() - change.timestamp;
      if (waitTime > maxWaitTime || change.checkCount >= maxChecks) {
        readyChanges.push(change);
        continue;
      }

      // Check if file supports completeness checking
      const absolutePath = path.join(this.rootDir, filePath);
      if (!supportsCompletenessCheck(filePath)) {
        // For unsupported files, use simple debounce
        if (waitTime > this.config.watch.debounceMs) {
          readyChanges.push(change);
        } else {
          waitingChanges.push(change);
        }
        continue;
      }

      // Read and check completeness
      try {
        const content = await fs.promises.readFile(absolutePath, "utf-8");
        const result = checkCompleteness(content, filePath);

        if (result.isComplete) {
          readyChanges.push(change);
        } else {
          // Update check count and reason
          change.checkCount++;
          change.lastReason = result.reason;
          waitingChanges.push(change);

          this.reportEvent({
            type: "waiting",
            filePath,
            reason: result.reason,
          });
        }
      } catch (_error) {
        // File might have been deleted, or read error - process anyway
        readyChanges.push(change);
      }
    }

    // Process ready changes
    if (readyChanges.length > 0) {
      // Remove ready changes from pending
      for (const change of readyChanges) {
        this.pendingChanges.delete(change.filePath);
      }

      await this.processBatch(readyChanges);
    }

    // Schedule recheck for waiting changes
    if (waitingChanges.length > 0) {
      this.debounceTimer = setTimeout(() => {
        this.processWithCompletenessCheck().catch((error) => {
          if (this.onError) {
            this.onError(error as Error);
          }
        });
      }, this.config.watch.recheckMs ?? 500); // Default 500ms between checks
    }
  }

  /**
   * Process all pending changes in a batch (traditional debounce mode)
   */
  private async processPendingChanges(): Promise<void> {
    if (this.isProcessing || this.pendingChanges.size === 0) {
      return;
    }

    const changes = Array.from(this.pendingChanges.values());
    this.pendingChanges.clear();

    await this.processBatch(changes);

    // Check if more changes came in while processing
    if (this.pendingChanges.size > 0) {
      // Schedule another batch
      this.debounceTimer = setTimeout(() => {
        this.processPendingChanges().catch((error) => {
          if (this.onError) {
            this.onError(error as Error);
          }
        });
      }, this.config.watch.debounceMs);
    }
  }

  /**
   * Process a batch of changes
   */
  private async processBatch(changes: PendingChange[]): Promise<void> {
    if (changes.length === 0) return;

    this.isProcessing = true;
    const startTime = Date.now();

    this.reportEvent({
      type: "batch-start",
      batchSize: changes.length,
    });

    try {
      // Group changes by type
      const toAdd: string[] = [];
      const toUpdate: string[] = [];
      const toRemove: string[] = [];

      for (const change of changes) {
        switch (change.type) {
          case "add":
            toAdd.push(change.filePath);
            break;
          case "change":
            toUpdate.push(change.filePath);
            break;
          case "unlink":
            toRemove.push(change.filePath);
            break;
        }
      }

      // Process removals
      for (const filePath of toRemove) {
        await this.indexer.removeFile(filePath);
      }

      // Process additions and updates
      for (const filePath of [...toAdd, ...toUpdate]) {
        try {
          await this.indexer.indexFile(filePath);
        } catch (error) {
          console.error(`Error indexing ${filePath}:`, error);
        }
      }

      const duration = Date.now() - startTime;
      this.reportEvent({
        type: "batch-end",
        batchSize: changes.length,
        duration,
      });
    } finally {
      this.isProcessing = false;
    }
  }

  private reportEvent(event: WatchEvent): void {
    if (this.onEvent) {
      this.onEvent(event);
    }
  }

  /**
   * Get the number of pending changes
   */
  getPendingCount(): number {
    return this.pendingChanges.size;
  }

  /**
   * Check if the watcher is running
   */
  isRunning(): boolean {
    return this.watcher !== null;
  }
}

/**
 * Create a watcher instance
 */
export function createWatcher(options: WatcherOptions): Watcher {
  return new Watcher(options);
}
