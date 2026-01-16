/**
 * OpenAI embedding provider
 */

import {
  BaseEmbeddingProvider,
  type EmbeddingResult,
  type ProviderFactoryConfig,
} from "./interface.js";

const OPENAI_API_URL = "https://api.openai.com/v1/embeddings";

/** Known OpenAI embedding model dimensions */
const MODEL_DIMENSIONS: Record<string, number> = {
  "text-embedding-3-small": 1536,
  "text-embedding-3-large": 3072,
  "text-embedding-ada-002": 1536,
};

export class OpenAIEmbeddingProvider extends BaseEmbeddingProvider {
  readonly name = "openai";
  readonly dimensions: number;
  readonly model: string;

  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor(config: ProviderFactoryConfig) {
    super();
    this.model = config.model;
    this.apiKey = config.apiKey ?? "";
    this.baseUrl = config.baseUrl ?? OPENAI_API_URL;
    this.dimensions = config.dimensions ?? MODEL_DIMENSIONS[config.model] ?? 1536;
  }

  async embed(text: string): Promise<EmbeddingResult> {
    const results = await this.embedBatch([text]);
    return results[0];
  }

  /**
   * OpenAI supports native batching - up to 2048 texts per request
   */
  async embedBatch(texts: string[]): Promise<EmbeddingResult[]> {
    const response = await fetch(this.baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        input: texts,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`OpenAI API error: ${response.status} - ${error}`);
    }

    const data = (await response.json()) as OpenAIEmbeddingResponse;

    return data.data.map((item) => ({
      vector: item.embedding,
      tokensUsed: Math.ceil(data.usage.total_tokens / texts.length),
    }));
  }

  async isAvailable(): Promise<boolean> {
    if (!this.apiKey) {
      return false;
    }

    try {
      // Make a minimal request to check connectivity
      const response = await fetch(this.baseUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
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
  usage: {
    prompt_tokens: number;
    total_tokens: number;
  };
}

/**
 * Factory function for OpenAI provider
 */
export function createOpenAIProvider(config: ProviderFactoryConfig): OpenAIEmbeddingProvider {
  return new OpenAIEmbeddingProvider(config);
}
