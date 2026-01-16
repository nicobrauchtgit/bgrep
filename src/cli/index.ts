#!/usr/bin/env node

/**
 * codesearch - Local semantic similarity search for codebases
 */

import { Command } from "commander";
import { indexCommand } from "./commands/index-cmd.js";
import { initCommand } from "./commands/init.js";
import { searchCommand } from "./commands/search.js";
import { statsCommand } from "./commands/stats.js";
import { watchCommand } from "./commands/watch.js";

const program = new Command();

program
  .name("codesearch")
  .description("Local semantic similarity search for codebases")
  .version("0.1.0");

// Add commands
program.addCommand(initCommand);
program.addCommand(indexCommand);
program.addCommand(searchCommand);
program.addCommand(watchCommand);
program.addCommand(statsCommand);

// Parse arguments
program.parse();
