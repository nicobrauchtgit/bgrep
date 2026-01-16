/**
 * Embedding provider interface
 * All providers must implement this interface
 */

export interface EmbeddingResult {
  /** The embedding vector */
  vector: number[];
  /** Number of tokens used (if available) */
  tokensUsed?: number;
}

export interface EmbeddingProvider {
  /** Provider name for identification */
  readonly name: string;
  /** Vector dimensions */
  readonly dimensions: number;
  /** Model identifier */
  readonly model: string;

  /**
   * Generate embeddings for a single text
   */
  embed(text: string): Promise<EmbeddingResult>;

  /**
   * Generate embeddings for multiple texts (batch)
   * Default implementation calls embed() for each text
   */
  embedBatch(texts: string[]): Promise<EmbeddingResult[]>;

  /**
   * Check if the provider is available/configured correctly
   */
  isAvailable(): Promise<boolean>;
}

/**
 * Base class for embedding providers with common functionality
 */
export abstract class BaseEmbeddingProvider implements EmbeddingProvider {
  abstract readonly name: string;
  abstract readonly dimensions: number;
  abstract readonly model: string;

  abstract embed(text: string): Promise<EmbeddingResult>;

  /**
   * Default batch implementation - can be overridden for providers
   * that support native batching
   */
  async embedBatch(texts: string[]): Promise<EmbeddingResult[]> {
    return Promise.all(texts.map((text) => this.embed(text)));
  }

  abstract isAvailable(): Promise<boolean>;
}

/**
 * Provider factory function type
 */
export type ProviderFactory = (config: ProviderFactoryConfig) => EmbeddingProvider;

export interface ProviderFactoryConfig {
  model: string;
  apiKey?: string;
  baseUrl?: string;
  dimensions?: number;
  options?: Record<string, unknown>;
}
