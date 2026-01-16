/**
 * Configuration loader using cosmiconfig
 * Supports: .codesearchrc, .codesearchrc.json, codesearch.config.js, etc.
 */

import fs from "node:fs";
import path from "node:path";
import { cosmiconfig } from "cosmiconfig";
import { type CodeSearchConfig, DEFAULT_CONFIG, type ProviderConfig } from "./schema.js";

const MODULE_NAME = "codesearch";

let cachedConfig: CodeSearchConfig | null = null;
let configPath: string | null = null;

/**
 * Load configuration from file or return defaults
 */
export async function loadConfig(
  searchFrom?: string,
): Promise<{ config: CodeSearchConfig; filepath: string | null }> {
  const explorer = cosmiconfig(MODULE_NAME, {
    searchPlaces: [
      "package.json",
      `.${MODULE_NAME}rc`,
      `.${MODULE_NAME}rc.json`,
      `.${MODULE_NAME}rc.yaml`,
      `.${MODULE_NAME}rc.yml`,
      `.${MODULE_NAME}rc.js`,
      `.${MODULE_NAME}rc.cjs`,
      `${MODULE_NAME}.config.js`,
      `${MODULE_NAME}.config.cjs`,
      `${MODULE_NAME}.config.json`,
    ],
    // Search upward until we find package.json (project root)
    searchStrategy: "project",
  });

  try {
    const result = await explorer.search(searchFrom);

    if (result) {
      const mergedConfig = mergeConfig(DEFAULT_CONFIG, result.config);
      cachedConfig = mergedConfig;
      configPath = result.filepath;
      return { config: mergedConfig, filepath: result.filepath };
    }
  } catch (error) {
    console.error("Error loading config:", error);
  }

  cachedConfig = DEFAULT_CONFIG;
  configPath = null;
  return { config: DEFAULT_CONFIG, filepath: null };
}

/**
 * Get cached config or load if not cached
 */
export async function getConfig(searchFrom?: string): Promise<CodeSearchConfig> {
  if (cachedConfig) {
    return cachedConfig;
  }
  const { config } = await loadConfig(searchFrom);
  return config;
}

/**
 * Get the path to the config file
 */
export function getConfigPath(): string | null {
  return configPath;
}

/**
 * Deep merge configuration objects
 */
function mergeConfig(
  defaults: CodeSearchConfig,
  overrides: Partial<CodeSearchConfig>,
): CodeSearchConfig {
  return {
    provider: { ...defaults.provider, ...overrides.provider },
    providers: { ...defaults.providers, ...overrides.providers },
    defaultProvider: overrides.defaultProvider ?? defaults.defaultProvider,
    defaultModel: overrides.defaultModel,
    indexPath: overrides.indexPath ?? defaults.indexPath,
    include: overrides.include ?? defaults.include,
    exclude: overrides.exclude ?? defaults.exclude,
    chunking: {
      ...defaults.chunking,
      ...overrides.chunking,
    },
    watch: {
      ...defaults.watch,
      ...overrides.watch,
    },
  };
}

/**
 * Initialize a new config file in the current directory
 */
export async function initConfig(
  targetDir: string,
  providerType: "openai" | "ollama" | "custom" = "openai",
  customConfig?: {
    name: string;
    baseURL: string;
    model: string;
    dimensions?: number;
  },
): Promise<string> {
  const configFilePath = path.join(targetDir, ".codesearchrc.json");

  let initialConfig: Partial<CodeSearchConfig>;

  if (providerType === "custom" && customConfig) {
    // New-style provider config
    const providerConfig: ProviderConfig = {
      name: customConfig.name,
      options: {
        baseURL: customConfig.baseURL,
      },
      models: {
        [customConfig.model]: {
          name: customConfig.model,
          dimensions: customConfig.dimensions ?? 1536,
        },
      },
    };

    initialConfig = {
      provider: {
        [customConfig.name.toLowerCase().replace(/\s+/g, "-")]: providerConfig,
      },
      defaultProvider: `${customConfig.name.toLowerCase().replace(/\s+/g, "-")}/${customConfig.model}`,
      indexPath: ".codesearch",
    };
  } else {
    // Legacy simple config
    initialConfig = {
      providers: {
        ...(providerType === "openai"
          ? {
              openai: {
                type: "openai",
                model: "text-embedding-3-small",
                // biome-ignore lint/suspicious/noTemplateCurlyInString: intentional placeholder for user config
                apiKey: "${OPENAI_API_KEY}",
              },
            }
          : {
              ollama: {
                type: "ollama",
                model: "nomic-embed-text",
                baseUrl: "http://localhost:11434",
              },
            }),
      },
      defaultProvider: providerType,
      indexPath: ".codesearch",
    };
  }

  await fs.promises.writeFile(configFilePath, JSON.stringify(initialConfig, null, 2), "utf-8");

  return configFilePath;
}

/**
 * Create a sample config with SAP AI Proxy style
 */
export function createSampleConfig(): CodeSearchConfig {
  return {
    provider: {
      "sap-ai-proxy": {
        name: "SAP AI Proxy",
        options: {
          baseURL: "http://localhost:3030/v1",
        },
        models: {
          "text-embedding-3-small": {
            name: "Text Embedding 3 Small",
            dimensions: 1536,
          },
          "text-embedding-3-large": {
            name: "Text Embedding 3 Large",
            dimensions: 3072,
          },
        },
      },
    },
    defaultProvider: "sap-ai-proxy/text-embedding-3-small",
    indexPath: ".codesearch",
    include: DEFAULT_CONFIG.include,
    exclude: DEFAULT_CONFIG.exclude,
    chunking: DEFAULT_CONFIG.chunking,
    watch: DEFAULT_CONFIG.watch,
  };
}

/**
 * Clear the cached configuration
 */
export function clearConfigCache(): void {
  cachedConfig = null;
  configPath = null;
}
