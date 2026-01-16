/**
 * OpenAI-compatible embedding provider
 * Works with any API that implements the OpenAI embeddings API format
 * (OpenAI, Azure, SAP AI Proxy, local proxies, etc.)
 */

import {
  BaseEmbeddingProvider,
  type EmbeddingResult,
  type ProviderFactoryConfig,
} from "./interface.js";

/** Known embedding model dimensions */
const KNOWN_DIMENSIONS: Record<string, number> = {
  // OpenAI
  "text-embedding-3-small": 1536,
  "text-embedding-3-large": 3072,
  "text-embedding-ada-002": 1536,
  // Cohere (via OpenAI-compatible APIs)
  "embed-english-v3.0": 1024,
  "embed-multilingual-v3.0": 1024,
  // Voyage AI
  "voyage-code-2": 1536,
  "voyage-code-3": 1024,
  // Default
  default: 1536,
};

export interface OpenAICompatibleConfig extends ProviderFactoryConfig {
  /** Provider name for identification */
  providerName: string;
  /** Base URL for the API */
  baseURL: string;
  /** API key (optional for some local proxies) */
  apiKey?: string;
  /** Additional headers */
  headers?: Record<string, string>;
}

export class OpenAICompatibleEmbeddingProvider extends BaseEmbeddingProvider {
  readonly name: string;
  readonly dimensions: number;
  readonly model: string;

  private readonly baseURL: string;
  private readonly apiKey?: string;
  private readonly headers: Record<string, string>;

  constructor(config: OpenAICompatibleConfig) {
    super();
    this.name = config.providerName;
    this.model = config.model;
    this.baseURL = config.baseURL.replace(/\/$/, ""); // Remove trailing slash
    this.apiKey = config.apiKey;
    this.headers = config.headers ?? {};
    this.dimensions =
      config.dimensions ?? KNOWN_DIMENSIONS[config.model] ?? KNOWN_DIMENSIONS.default;
  }

  async embed(text: string): Promise<EmbeddingResult> {
    const results = await this.embedBatch([text]);
    return results[0];
  }

  /**
   * Batch embedding using OpenAI-compatible API
   */
  async embedBatch(texts: string[]): Promise<EmbeddingResult[]> {
    const url = `${this.baseURL}/embeddings`;

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...this.headers,
    };

    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: this.model,
        input: texts,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`${this.name} API error: ${response.status} - ${error}`);
    }

    const data = (await response.json()) as OpenAIEmbeddingResponse;

    // Sort by index to ensure correct order
    const sortedData = [...data.data].sort((a, b) => a.index - b.index);

    return sortedData.map((item) => ({
      vector: item.embedding,
      tokensUsed: data.usage ? Math.ceil(data.usage.total_tokens / texts.length) : undefined,
    }));
  }

  async isAvailable(): Promise<boolean> {
    try {
      // Try a minimal embedding request
      const url = `${this.baseURL}/embeddings`;

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...this.headers,
      };

      if (this.apiKey) {
        headers.Authorization = `Bearer ${this.apiKey}`;
      }

      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: this.model,
          input: "test",
        }),
      });

      return response.ok;
    } catch {
      return false;
    }
  }
}

interface OpenAIEmbeddingResponse {
  data: Array<{
    embedding: number[];
    index: number;
  }>;
  usage?: {
    prompt_tokens: number;
    total_tokens: number;
  };
}

/**
 * Factory function for OpenAI-compatible provider
 */
export function createOpenAICompatibleProvider(
  config: OpenAICompatibleConfig,
): OpenAICompatibleEmbeddingProvider {
  return new OpenAICompatibleEmbeddingProvider(config);
}
