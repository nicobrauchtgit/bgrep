/**
 * Code completeness checker
 * Determines if a file is "complete" (syntactically valid) or still being edited
 * Used by watcher to avoid indexing incomplete code
 */

import path from "node:path";
import Parser from "tree-sitter";
import Go from "tree-sitter-go";
import JavaScript from "tree-sitter-javascript";
import Python from "tree-sitter-python";
import Rust from "tree-sitter-rust";
import TypeScript from "tree-sitter-typescript";

// Initialize parsers lazily
let jsParser: Parser | null = null;
let tsParser: Parser | null = null;
let tsxParser: Parser | null = null;
let pyParser: Parser | null = null;
let goParser: Parser | null = null;
let rustParser: Parser | null = null;

function getParser(language: string): Parser | null {
  switch (language) {
    case "javascript":
      if (!jsParser) {
        jsParser = new Parser();
        jsParser.setLanguage(JavaScript);
      }
      return jsParser;

    case "typescript":
      if (!tsParser) {
        tsParser = new Parser();
        tsParser.setLanguage(TypeScript.typescript);
      }
      return tsParser;

    case "tsx":
      if (!tsxParser) {
        tsxParser = new Parser();
        tsxParser.setLanguage(TypeScript.tsx);
      }
      return tsxParser;

    case "python":
      if (!pyParser) {
        pyParser = new Parser();
        pyParser.setLanguage(Python);
      }
      return pyParser;

    case "go":
      if (!goParser) {
        goParser = new Parser();
        goParser.setLanguage(Go);
      }
      return goParser;

    case "rust":
      if (!rustParser) {
        rustParser = new Parser();
        rustParser.setLanguage(Rust);
      }
      return rustParser;

    default:
      return null;
  }
}

/**
 * Detect language from file path for completeness checking
 */
function detectLanguage(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();

  switch (ext) {
    case ".js":
    case ".mjs":
    case ".cjs":
    case ".jsx":
      return "javascript";
    case ".ts":
      return "typescript";
    case ".tsx":
      return "tsx";
    case ".py":
      return "python";
    case ".go":
      return "go";
    case ".rs":
      return "rust";
    default:
      return null;
  }
}

export interface CompletenessResult {
  /** Is the code syntactically complete? */
  isComplete: boolean;
  /** Reason for incompleteness */
  reason?: string;
  /** Number of syntax errors found */
  errorCount: number;
  /** Whether we could parse this file type */
  supported: boolean;
}

/**
 * Check if brackets are balanced (fast pre-check)
 */
function areBracketsBalanced(content: string): { balanced: boolean; reason?: string } {
  const stack: string[] = [];
  const pairs: Record<string, string> = {
    ")": "(",
    "]": "[",
    "}": "{",
  };
  const openers = new Set(["(", "[", "{"]);
  const closers = new Set([")", "]", "}"]);

  // Track if we're in a string or comment to avoid false positives
  let inString: string | null = null;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < content.length; i++) {
    const char = content[i];
    const prevChar = i > 0 ? content[i - 1] : "";
    const nextChar = i < content.length - 1 ? content[i + 1] : "";

    // Handle newlines (reset line comment)
    if (char === "\n") {
      inLineComment = false;
      continue;
    }

    // Skip if in line comment
    if (inLineComment) continue;

    // Handle block comment start/end
    if (!inString && char === "/" && nextChar === "*") {
      inBlockComment = true;
      i++; // Skip next char
      continue;
    }
    if (inBlockComment && char === "*" && nextChar === "/") {
      inBlockComment = false;
      i++; // Skip next char
      continue;
    }
    if (inBlockComment) continue;

    // Handle line comment start
    if (!inString && char === "/" && nextChar === "/") {
      inLineComment = true;
      continue;
    }

    // Handle string boundaries
    if (!inString && (char === '"' || char === "'" || char === "`")) {
      inString = char;
      continue;
    }
    if (inString && char === inString && prevChar !== "\\") {
      inString = null;
      continue;
    }
    if (inString) continue;

    // Check brackets
    if (openers.has(char)) {
      stack.push(char);
    } else if (closers.has(char)) {
      const expected = pairs[char];
      if (stack.length === 0) {
        return { balanced: false, reason: `Unexpected '${char}'` };
      }
      const top = stack.pop();
      if (top !== expected) {
        return {
          balanced: false,
          reason: `Mismatched bracket: expected '${expected}' but got '${char}'`,
        };
      }
    }
  }

  // Check for unclosed strings
  if (inString) {
    return { balanced: false, reason: `Unclosed string (${inString})` };
  }

  // Check for unclosed block comment
  if (inBlockComment) {
    return { balanced: false, reason: "Unclosed block comment" };
  }

  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1];
    return { balanced: false, reason: `Unclosed '${unclosed}'` };
  }

  return { balanced: true };
}

/**
 * Count ERROR nodes in a tree-sitter AST
 */
function countErrors(node: Parser.SyntaxNode): number {
  let count = 0;

  if (node.type === "ERROR" || node.isMissing) {
    count++;
  }

  for (let i = 0; i < node.childCount; i++) {
    count += countErrors(node.child(i)!);
  }

  return count;
}

/**
 * Check if code is syntactically complete
 * Returns true if the code parses without errors
 */
export function checkCompleteness(content: string, filePath: string): CompletenessResult {
  const language = detectLanguage(filePath);

  // For unsupported languages, use bracket balancing only
  if (!language) {
    const bracketCheck = areBracketsBalanced(content);
    return {
      isComplete: bracketCheck.balanced,
      reason: bracketCheck.reason,
      errorCount: bracketCheck.balanced ? 0 : 1,
      supported: false,
    };
  }

  // Quick bracket check first (fast fail)
  const bracketCheck = areBracketsBalanced(content);
  if (!bracketCheck.balanced) {
    return {
      isComplete: false,
      reason: bracketCheck.reason,
      errorCount: 1,
      supported: true,
    };
  }

  // Full AST parse
  const parser = getParser(language);
  if (!parser) {
    return {
      isComplete: true, // Assume complete if we can't parse
      errorCount: 0,
      supported: false,
    };
  }

  try {
    const tree = parser.parse(content);
    const errorCount = countErrors(tree.rootNode);

    if (errorCount > 0) {
      return {
        isComplete: false,
        reason: `${errorCount} syntax error${errorCount > 1 ? "s" : ""} found`,
        errorCount,
        supported: true,
      };
    }

    return {
      isComplete: true,
      errorCount: 0,
      supported: true,
    };
  } catch (error) {
    // If parsing throws, assume incomplete
    return {
      isComplete: false,
      reason: `Parse error: ${error}`,
      errorCount: 1,
      supported: true,
    };
  }
}

/**
 * Check if a file type supports completeness checking
 */
export function supportsCompletenessCheck(filePath: string): boolean {
  const language = detectLanguage(filePath);
  return language !== null;
}

/**
 * Supported languages for completeness checking
 */
export const COMPLETENESS_SUPPORTED_LANGUAGES = [
  "javascript",
  "typescript",
  "tsx",
  "python",
  "go",
  "rust",
];
