/**
 * Configuration schema for codesearch
 * Inspired by OpenCode's provider configuration system
 */

/**
 * Model configuration within a provider
 */
export interface ModelConfig {
  /** Display name */
  name: string;
  /** Vector dimensions (for embedding models) */
  dimensions?: number;
  /** Model limits */
  limit?: {
    /** Context window size */
    context?: number;
    /** Max output tokens (or embedding dimensions) */
    output?: number;
  };
}

/**
 * Provider configuration - OpenCode style
 * Supports both simple (built-in) and custom providers
 */
export interface ProviderConfig {
  /** NPM package for custom providers (e.g., "@ai-sdk/openai-compatible") */
  npm?: string;
  /** Display name for the provider */
  name?: string;
  /** Provider options (baseURL, headers, etc.) */
  options?: {
    baseURL?: string;
    apiKey?: string;
    headers?: Record<string, string>;
    [key: string]: unknown;
  };
  /** Available models for this provider */
  models: Record<string, ModelConfig>;
}

/**
 * Legacy simple provider config for backwards compatibility
 */
export interface SimpleProviderConfig {
  /** Provider type: openai, ollama, custom */
  type: "openai" | "ollama" | "custom";
  /** Model name/identifier */
  model: string;
  /** Base URL for the API */
  baseUrl?: string;
  /** API key (can use ${ENV_VAR} syntax) */
  apiKey?: string;
  /** Vector dimensions (auto-detected if not specified) */
  dimensions?: number;
  /** Additional provider-specific options */
  options?: Record<string, unknown>;
}

/**
 * Union type for provider configurations
 */
export type EmbeddingProviderConfig = SimpleProviderConfig | ProviderConfig;

/**
 * Check if config is the new-style provider config
 */
export function isProviderConfig(config: EmbeddingProviderConfig): config is ProviderConfig {
  return "models" in config;
}

/**
 * Check if config is the legacy simple config
 */
export function isSimpleProviderConfig(
  config: EmbeddingProviderConfig,
): config is SimpleProviderConfig {
  return "type" in config && "model" in config;
}

export interface ChunkingConfig {
  /** Chunking strategy: ast, lines, hybrid */
  strategy: "ast" | "lines" | "hybrid";
  /** Maximum chunk size in characters */
  maxChunkSize: number;
  /** Overlap between chunks in characters */
  overlap: number;
}

export interface WatchConfig {
  /** Debounce delay in milliseconds (used when smartWait is disabled) */
  debounceMs: number;
  /** Maximum concurrent operations during batch processing */
  concurrency: number;
  /** Enable smart waiting based on code completeness (AST validation) */
  smartWait?: boolean;
  /** Maximum time to wait for incomplete code before indexing anyway (ms) */
  maxWaitMs?: number;
  /** Time between completeness rechecks (ms) */
  recheckMs?: number;
  /** Maximum number of completeness checks before forcing index */
  maxChecks?: number;
}

export interface CodeSearchConfig {
  /** Providers configuration (OpenCode style) */
  provider?: Record<string, ProviderConfig>;
  /** Legacy: Embedding providers configuration */
  providers?: Record<string, SimpleProviderConfig>;
  /** Default provider to use (format: "provider-name" or "provider-name/model") */
  defaultProvider: string;
  /** Default model (if not specified in defaultProvider) */
  defaultModel?: string;
  /** Path to store the index (relative to project root) */
  indexPath: string;
  /** File patterns to include */
  include: string[];
  /** File patterns to exclude */
  exclude: string[];
  /** Chunking configuration */
  chunking: ChunkingConfig;
  /** Watch mode configuration */
  watch: WatchConfig;
}

export const DEFAULT_CONFIG: CodeSearchConfig = {
  provider: {},
  providers: {},
  defaultProvider: "",
  indexPath: ".codesearch",
  include: [
    "**/*.ts",
    "**/*.tsx",
    "**/*.js",
    "**/*.jsx",
    "**/*.py",
    "**/*.go",
    "**/*.rs",
    "**/*.java",
    "**/*.c",
    "**/*.cpp",
    "**/*.h",
    "**/*.hpp",
    "**/*.md",
    "**/*.json",
    "**/*.yaml",
    "**/*.yml",
  ],
  exclude: [
    "node_modules/**",
    ".git/**",
    "dist/**",
    "build/**",
    ".codesearch/**",
    "*.lock",
    "*.min.js",
    "*.min.css",
  ],
  chunking: {
    strategy: "hybrid",
    maxChunkSize: 1000,
    overlap: 100,
  },
  watch: {
    debounceMs: 500,
    concurrency: 50,
    smartWait: true,
    maxWaitMs: 5000,
    recheckMs: 500,
    maxChecks: 10,
  },
};

/**
 * Resolve environment variables in config values
 * Supports ${ENV_VAR} syntax
 */
export function resolveEnvVars(value: string): string {
  return value.replace(/\$\{([^}]+)\}/g, (_, envVar) => {
    const envValue = process.env[envVar];
    if (!envValue) {
      throw new Error(`Environment variable ${envVar} is not set`);
    }
    return envValue;
  });
}

/**
 * Parse a provider/model string like "sap-ai-proxy/text-embedding-3-small"
 */
export function parseProviderModel(str: string): { provider: string; model?: string } {
  const parts = str.split("/");
  if (parts.length === 1) {
    return { provider: parts[0] };
  }
  return { provider: parts[0], model: parts.slice(1).join("/") };
}
