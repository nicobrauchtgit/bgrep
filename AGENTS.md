# Agent Instructions

## btca

When you need up-to-date information about technologies used in this project, use btca to query source repositories directly.

**Available resources**: lancedb, mgrep, claudeContext

### Usage

```bash
bunx btca ask -r <resource> -q "<question>"
```

Use multiple `-r` flags to query multiple resources at once:

```bash
bunx btca ask -r lancedb -q "How do I create a table and perform similarity search?"
```

## codesearch

This project implements a local semantic similarity search tool for codebases. It uses:

- **LanceDB** for local vector storage
- **AI SDK** (`@ai-sdk/openai-compatible`) for embedding providers (same as OpenCode)
- **OpenCode-style provider configuration** for consistency

### Configuration Format

The configuration supports both legacy simple format and OpenCode-style provider format:

**OpenCode-style (recommended):**
```json
{
  "provider": {
    "sap-ai-proxy": {
      "name": "SAP AI Proxy",
      "options": {
        "baseURL": "http://localhost:3030/v1"
      },
      "models": {
        "text-embedding-3-small": {
          "name": "Text Embedding 3 Small",
          "dimensions": 1536
        }
      }
    }
  },
  "defaultProvider": "sap-ai-proxy/text-embedding-3-small"
}
```

**Legacy simple format:**
```json
{
  "providers": {
    "openai": {
      "type": "openai",
      "model": "text-embedding-3-small",
      "apiKey": "${OPENAI_API_KEY}"
    }
  },
  "defaultProvider": "openai"
}
```

### CLI Commands

```bash
# Initialize configuration
bun dist/cli/index.js init

# Build index
bun dist/cli/index.js index

# Search
bun dist/cli/index.js search "your query"

# Watch for changes
bun dist/cli/index.js watch

# Show stats
bun dist/cli/index.js stats
```
