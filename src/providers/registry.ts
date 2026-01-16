/**
 * Provider registry for managing embedding providers
 * Supports both legacy simple config and OpenCode-style provider config
 */

import {
  type CodeSearchConfig,
  type ProviderConfig,
  parseProviderModel,
  resolveEnvVars,
  type SimpleProviderConfig,
} from "../config/index.js";
import { createAISdkProvider } from "./ai-sdk.js";
import type { EmbeddingProvider, ProviderFactory, ProviderFactoryConfig } from "./interface.js";
import { createOllamaProvider } from "./ollama.js";
import { createOpenAIProvider } from "./openai.js";

/**
 * Registry of built-in provider factories (for legacy simple config)
 */
const BUILT_IN_FACTORIES: Record<string, ProviderFactory> = {
  openai: createOpenAIProvider,
  ollama: createOllamaProvider,
};

/**
 * Custom provider factories registered at runtime
 */
const customFactories: Map<string, ProviderFactory> = new Map();

/**
 * Cached provider instances
 */
const providerCache: Map<string, EmbeddingProvider> = new Map();

/**
 * Register a custom provider factory
 */
export function registerProviderFactory(type: string, factory: ProviderFactory): void {
  customFactories.set(type, factory);
}

/**
 * Get a provider factory by type
 */
function getFactory(type: string): ProviderFactory | undefined {
  return customFactories.get(type) ?? BUILT_IN_FACTORIES[type];
}

/**
 * Create a provider instance from legacy simple config
 */
export function createProviderFromSimpleConfig(
  name: string,
  providerConfig: SimpleProviderConfig,
): EmbeddingProvider {
  // Check cache first
  const cacheKey = `simple:${name}:${providerConfig.type}:${providerConfig.model}`;
  const cached = providerCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const factory = getFactory(providerConfig.type);
  if (!factory) {
    throw new Error(`Unknown provider type: ${providerConfig.type}`);
  }

  // Resolve environment variables in config
  const factoryConfig: ProviderFactoryConfig = {
    model: providerConfig.model,
    apiKey: providerConfig.apiKey ? resolveEnvVars(providerConfig.apiKey) : undefined,
    baseUrl: providerConfig.baseUrl,
    dimensions: providerConfig.dimensions,
    options: providerConfig.options,
  };

  const provider = factory(factoryConfig);
  providerCache.set(cacheKey, provider);

  return provider;
}

/**
 * Create a provider instance from OpenCode-style provider config
 * Uses AI SDK for consistency with OpenCode
 */
export function createProviderFromConfig(
  providerName: string,
  providerConfig: ProviderConfig,
  modelName: string,
): EmbeddingProvider {
  // Check cache first
  const cacheKey = `aisdk:${providerName}:${modelName}`;
  const cached = providerCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const modelConfig = providerConfig.models[modelName];
  if (!modelConfig) {
    throw new Error(
      `Model "${modelName}" not found in provider "${providerName}". Available models: ${Object.keys(providerConfig.models).join(", ")}`,
    );
  }

  // Use AI SDK provider for consistency with OpenCode
  const provider = createAISdkProvider(providerName, providerConfig, modelName);
  providerCache.set(cacheKey, provider);

  return provider;
}

/**
 * Get the default provider from config
 */
export function getDefaultProvider(config: CodeSearchConfig): EmbeddingProvider {
  const { defaultProvider, defaultModel } = config;

  if (!defaultProvider) {
    throw new Error("No default provider configured");
  }

  // Parse provider/model string (e.g., "sap-ai-proxy/text-embedding-3-small")
  const { provider: providerName, model: parsedModel } = parseProviderModel(defaultProvider);
  const modelName = parsedModel ?? defaultModel;

  // Try new-style provider config first
  if (config.provider?.[providerName]) {
    if (!modelName) {
      throw new Error(
        `No model specified for provider "${providerName}". Use format "provider/model" or set defaultModel.`,
      );
    }
    return createProviderFromConfig(providerName, config.provider[providerName], modelName);
  }

  // Fall back to legacy providers config
  if (config.providers?.[providerName]) {
    return createProviderFromSimpleConfig(providerName, config.providers[providerName]);
  }

  throw new Error(`Provider "${providerName}" not found in config`);
}

/**
 * Get a specific provider by name from config
 */
export function getProviderByName(
  config: CodeSearchConfig,
  providerPath: string,
): EmbeddingProvider {
  const { provider: providerName, model: modelName } = parseProviderModel(providerPath);

  // Try new-style provider config first
  if (config.provider?.[providerName]) {
    if (!modelName) {
      throw new Error(
        `No model specified for provider "${providerName}". Use format "provider/model".`,
      );
    }
    return createProviderFromConfig(providerName, config.provider[providerName], modelName);
  }

  // Fall back to legacy providers config
  if (config.providers?.[providerName]) {
    return createProviderFromSimpleConfig(providerName, config.providers[providerName]);
  }

  throw new Error(`Provider "${providerName}" not found in config`);
}

/**
 * List all available provider types
 */
export function listProviderTypes(): string[] {
  const builtIn = Object.keys(BUILT_IN_FACTORIES);
  const custom = Array.from(customFactories.keys());
  return [...new Set([...builtIn, ...custom])];
}

/**
 * List all configured providers and their models
 */
export function listConfiguredProviders(
  config: CodeSearchConfig,
): Array<{ provider: string; models: string[] }> {
  const result: Array<{ provider: string; models: string[] }> = [];

  // New-style providers
  if (config.provider) {
    for (const [name, providerConfig] of Object.entries(config.provider)) {
      result.push({
        provider: name,
        models: Object.keys(providerConfig.models),
      });
    }
  }

  // Legacy providers
  if (config.providers) {
    for (const [name, providerConfig] of Object.entries(config.providers)) {
      result.push({
        provider: name,
        models: [providerConfig.model],
      });
    }
  }

  return result;
}

/**
 * Clear the provider cache
 */
export function clearProviderCache(): void {
  providerCache.clear();
}
