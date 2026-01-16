/**
 * Ollama embedding provider for local models
 */

import {
  BaseEmbeddingProvider,
  type EmbeddingResult,
  type ProviderFactoryConfig,
} from "./interface.js";

const DEFAULT_OLLAMA_URL = "http://localhost:11434";

/** Known Ollama embedding model dimensions */
const MODEL_DIMENSIONS: Record<string, number> = {
  "nomic-embed-text": 768,
  "mxbai-embed-large": 1024,
  "all-minilm": 384,
  "snowflake-arctic-embed": 1024,
};

export class OllamaEmbeddingProvider extends BaseEmbeddingProvider {
  readonly name = "ollama";
  readonly dimensions: number;
  readonly model: string;

  private readonly baseUrl: string;
  private detectedDimensions: number | null = null;

  constructor(config: ProviderFactoryConfig) {
    super();
    this.model = config.model;
    this.baseUrl = config.baseUrl ?? DEFAULT_OLLAMA_URL;
    this.dimensions = config.dimensions ?? MODEL_DIMENSIONS[config.model] ?? 768;
  }

  async embed(text: string): Promise<EmbeddingResult> {
    const response = await fetch(`${this.baseUrl}/api/embed`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        input: text,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Ollama API error: ${response.status} - ${error}`);
    }

    const data = (await response.json()) as OllamaEmbedResponse;

    // Ollama returns embeddings array, take the first one for single input
    const embedding = data.embeddings[0];

    // Detect dimensions from first response
    if (!this.detectedDimensions && embedding) {
      this.detectedDimensions = embedding.length;
    }

    return {
      vector: embedding,
    };
  }

  /**
   * Ollama supports batch embedding with the 'input' array
   */
  async embedBatch(texts: string[]): Promise<EmbeddingResult[]> {
    const response = await fetch(`${this.baseUrl}/api/embed`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        input: texts,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Ollama API error: ${response.status} - ${error}`);
    }

    const data = (await response.json()) as OllamaEmbedResponse;

    return data.embeddings.map((embedding) => ({
      vector: embedding,
    }));
  }

  async isAvailable(): Promise<boolean> {
    try {
      // Check if Ollama is running and the model exists
      const response = await fetch(`${this.baseUrl}/api/tags`);
      if (!response.ok) {
        return false;
      }

      const data = (await response.json()) as OllamaTagsResponse;
      const modelExists = data.models?.some(
        (m) => m.name === this.model || m.name === `${this.model}:latest`,
      );

      return modelExists ?? false;
    } catch {
      return false;
    }
  }

  /**
   * Get actual dimensions after first embedding
   */
  getDetectedDimensions(): number {
    return this.detectedDimensions ?? this.dimensions;
  }
}

interface OllamaEmbedResponse {
  embeddings: number[][];
}

interface OllamaTagsResponse {
  models?: Array<{
    name: string;
    size: number;
  }>;
}

/**
 * Factory function for Ollama provider
 */
export function createOllamaProvider(config: ProviderFactoryConfig): OllamaEmbeddingProvider {
  return new OllamaEmbeddingProvider(config);
}
