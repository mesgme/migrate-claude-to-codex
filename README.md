# @puddleworks/migrate-claude-to-codex

A swamp extension that scans a repo's Claude Code configuration (CLAUDE.md,
.claude/settings.json, commands, skills) and generates equivalent Codex
AGENTS.md files. Handles swamp-managed sections, recursive subdirectory
scanning, and negative-to-positive rule rewrites.

## Moving from @mesgme

This package uses the behavior type `@puddleworks/migrate-claude-to-codex`.
Existing `@mesgme/migrate-claude-to-codex` behavior instances keep their old
type: create a new instance with the same `repoPath` and run a fresh scan.
The old package remains installable after deprecation.

## Usage

```bash
# Add the model to your swamp project
swamp behavior create @puddleworks/migrate-claude-to-codex migrate \
  --global-arg repoPath=/path/to/target/repo

# Scan for Claude Code configuration
swamp behavior run migrate scan

# Generate AGENTS.md (dry run)
swamp behavior run migrate generate

# Generate and write AGENTS.md to disk
swamp behavior run migrate generate --input writeToDisk=true

# Or do both in one step
swamp behavior run migrate migrate --input writeToDisk=true
```

Writes refuse to replace any existing `AGENTS.md` unless `overwrite=true` is
explicitly supplied. The dry run returns generated content in the output data.
`.swamp.yaml` changes are suggested in the output but are never written.

Skills and hooks need review: the generated root `AGENTS.md` lists discovered
nested skills, tells the agent when to read them, and lists hook configuration
and scripts. It does not install skills, execute hooks, or recreate automatic
hook enforcement. Review and migrate those
guardrails separately before relying on them. Claude permission rules are
advisory; configure Codex permissions independently.

The scan resource stores instruction and skill content and the allow/ask/deny
permission rules, so treat it as sensitive. Other settings, such as environment
variables and hook command contents, are not retained. Hook scan entries carry
`contentOmitted: true`; their contents are not read. Writes check all targets
before starting, but a later I/O failure can still leave a partial set of files.
Avoid modifying the target directory concurrently: these checks cannot prevent
a directory from being replaced between checking and writing.

## Router recipe

In puddlerouter, say “preview Claude to Codex migration” or “preview AGENTS.md
from Claude configuration” from the project directory. After you confirm, it
shows generated paths and contents without writing project instruction files.
The router asks for confirmation because the extension also has methods that
can write. The router binds the preview to the working directory at the request; if it
changes before confirmation, the recipe refuses to run. This recipe requires
a version of `@puddleworks/recipes` that supports `bindCwd` and `each.all`.

## Features

- **Section-aware parsing**: Splits CLAUDE.md into heading-based sections,
  classifies each as keep/transform/drop
- **Swamp-managed section handling**: Extracts and transforms swamp project
  rules, drops Claude-specific subsections (Getting Started, Communication)
- **Identity replacement**: Rewrites "Claude Code" references to tool-agnostic
  alternatives
- **Negative-to-positive rewrites**: Converts "Never push directly to main"
  to "Create a branch and open a PR"
- **Recursive scanning**: Finds CLAUDE.md at any depth (skips node_modules,
  .git, etc.)
- **Swamp dual-tool support**: Detects `.swamp.yaml` and prepares config
  updates to add codex alongside claude

## Example

Given a CLAUDE.md with Claude-specific sections:

```markdown
# Project

## Tech Stack
- TypeScript 5.x
- React 19

## Memory Rules
- Save preferences across sessions

## Git Workflow
- **Never push directly to main** — always use a feature branch + PR
- Use `--author="Claude Code <claude-code@anthropic.com>"`
```

The extension generates an AGENTS.md that preserves domain content, drops
Claude-specific sections, and rewrites references:

```markdown
# AGENTS.md

> Auto-generated from project configuration (CLAUDE.md).

# Project

## Tech Stack
- TypeScript 5.x
- React 19

## Git Workflow Rules
- **Create a branch and open a PR** — do not push directly to main
- Use `--author="the coding agent <coding-agent@users.noreply.github.com>"`
```

## Development

```bash
# Type check
~/.swamp/deno/deno check extensions/models/migrate.ts

# Run tests
~/.swamp/deno/deno test --allow-read --allow-write --allow-env extensions/models/migrate_test.ts

# Run smoke tests against real repos
SMOKE_TEST=1 ~/.swamp/deno/deno test --allow-read --allow-write --allow-env extensions/models/migrate_test.ts
```
