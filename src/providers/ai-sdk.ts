/**
 * AI SDK-based embedding provider
 * Uses the same provider system as OpenCode for consistency
 */

import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { type EmbeddingModel, embed, embedMany } from "ai";
import { type ProviderConfig, resolveEnvVars } from "../config/index.js";
import { BaseEmbeddingProvider, type EmbeddingResult } from "./interface.js";

/** Known embedding model dimensions */
const KNOWN_DIMENSIONS: Record<string, number> = {
  // OpenAI
  "text-embedding-3-small": 1536,
  "text-embedding-3-large": 3072,
  "text-embedding-ada-002": 1536,
  // Mistral
  "mistral-embed": 1024,
  // Default
  default: 1536,
};

export interface AISdkProviderConfig {
  /** Provider name for identification */
  providerName: string;
  /** Model ID */
  model: string;
  /** Model display name */
  modelName?: string;
  /** Base URL for the API */
  baseURL: string;
  /** API key (optional for some providers) */
  apiKey?: string;
  /** Additional headers */
  headers?: Record<string, string>;
  /** Vector dimensions */
  dimensions?: number;
}

export class AISdkEmbeddingProvider extends BaseEmbeddingProvider {
  readonly name: string;
  readonly dimensions: number;
  readonly model: string;

  private embeddingModel: EmbeddingModel;

  constructor(config: AISdkProviderConfig) {
    super();
    this.name = config.providerName;
    this.model = config.model;
    this.dimensions =
      config.dimensions ?? KNOWN_DIMENSIONS[config.model] ?? KNOWN_DIMENSIONS.default;

    // Create the AI SDK provider
    const provider = createOpenAICompatible({
      name: config.providerName,
      baseURL: config.baseURL,
      apiKey: config.apiKey,
      headers: config.headers,
    });

    // Get the embedding model
    this.embeddingModel = provider.textEmbeddingModel(config.model);
  }

  async embed(text: string): Promise<EmbeddingResult> {
    const result = await embed({
      model: this.embeddingModel,
      value: text,
    });

    return {
      vector: result.embedding,
      tokensUsed: result.usage?.tokens,
    };
  }

  /**
   * Batch embedding using AI SDK's embedMany
   */
  async embedBatch(texts: string[]): Promise<EmbeddingResult[]> {
    const result = await embedMany({
      model: this.embeddingModel,
      values: texts,
    });

    return result.embeddings.map((embedding, _i) => ({
      vector: embedding,
      tokensUsed: result.usage?.tokens ? Math.ceil(result.usage.tokens / texts.length) : undefined,
    }));
  }

  async isAvailable(): Promise<boolean> {
    try {
      // Try a minimal embedding request
      await embed({
        model: this.embeddingModel,
        value: "test",
      });
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Create an AI SDK-based provider from OpenCode-style config
 */
export function createAISdkProvider(
  providerName: string,
  providerConfig: ProviderConfig,
  modelName: string,
): AISdkEmbeddingProvider {
  const modelConfig = providerConfig.models[modelName];
  if (!modelConfig) {
    throw new Error(`Model "${modelName}" not found in provider "${providerName}"`);
  }

  // Get base URL
  const baseURL = providerConfig.options?.baseURL;
  if (!baseURL) {
    throw new Error(`Provider "${providerName}" requires options.baseURL`);
  }

  // Resolve API key
  let apiKey = providerConfig.options?.apiKey;
  if (typeof apiKey === "string") {
    // Handle OpenCode's env var syntax: {env:VAR_NAME}
    const envMatch = apiKey.match(/^\{env:(\w+)\}$/);
    if (envMatch) {
      apiKey = process.env[envMatch[1]];
    } else if (apiKey.includes("${")) {
      apiKey = resolveEnvVars(apiKey);
    }
  }

  // Get dimensions from model config
  const dimensions = modelConfig.dimensions ?? modelConfig.limit?.output;

  return new AISdkEmbeddingProvider({
    providerName,
    model: modelName,
    modelName: modelConfig.name,
    baseURL: baseURL as string,
    apiKey: apiKey as string | undefined,
    headers: providerConfig.options?.headers as Record<string, string> | undefined,
    dimensions,
  });
}

/**
 * Create an OpenAI provider using the official AI SDK package
 */
export function createOpenAISdkProvider(
  apiKey: string,
  model: string = "text-embedding-3-small",
  baseURL?: string,
): AISdkEmbeddingProvider {
  const _provider = createOpenAI({
    apiKey,
    baseURL,
  });

  // We need to wrap this in our interface
  return new AISdkEmbeddingProvider({
    providerName: "openai",
    model,
    baseURL: baseURL ?? "https://api.openai.com/v1",
    apiKey,
    dimensions: KNOWN_DIMENSIONS[model] ?? KNOWN_DIMENSIONS.default,
  });
}
