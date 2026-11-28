import {
  assertEquals,
  assertExists,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  model,
  parseMarkdownSections,
  extractSwampManagedSection,
  classifySection,
  transformSection,
  walkForClaudeMd,
} from "./migrate.ts";
import type { MarkdownSection } from "./migrate.ts";

Deno.test("model type is @puddleworks/migrate-claude-to-codex", () => {
  assertEquals(model.type, "@puddleworks/migrate-claude-to-codex");
});

Deno.test("model has scan and generate methods", () => {
  assertExists(model.methods.scan);
  assertExists(model.methods.generate);
});

Deno.test("globalArguments requires repoPath", () => {
  const schema = model.globalArguments;
  const result = schema.safeParse({});
  assertEquals(result.success, false);

  const valid = schema.safeParse({ repoPath: "/some/repo" });
  assertEquals(valid.success, true);
});

Deno.test("scan method has a description", () => {
  assertEquals(typeof model.methods.scan.description, "string");
  assertEquals(model.methods.scan.description.length > 0, true);
});

Deno.test("generate method has a description", () => {
  assertEquals(typeof model.methods.generate.description, "string");
  assertEquals(model.methods.generate.description.length > 0, true);
});

Deno.test("method descriptions are agent-neutral", () => {
  assertEquals(model.methods.generate.description.includes("Codex"), false);
  assertEquals(model.methods.generate.description.includes("AGENTS.md"), true);
});

Deno.test("model declares scan and output resources", () => {
  assertExists(model.resources.scan);
  assertExists(model.resources.output);
});

// ---------------------------------------------------------------------------
// Integration tests — scan and generate against fixture repo
// ---------------------------------------------------------------------------

const FIXTURE_PATH = new URL("testdata/sample-repo", import.meta.url).pathname;

function mockContext(
  repoPath: string,
): {
  ctx: Parameters<typeof model.methods.scan.execute>[1];
  written: Map<string, Record<string, unknown>>;
} {
  const written = new Map<string, Record<string, unknown>>();
  return {
    ctx: {
      globalArgs: { repoPath },
      logger: {
        info: () => {},
        debug: () => {},
      },
      writeResource: async (
        specName: string,
        name: string,
        data: Record<string, unknown>,
      ) => {
        written.set(specName, data);
        return { name };
      },
      readResource: async (specName: string) => {
        return written.get(specName) ?? null;
      },
    } as Parameters<typeof model.methods.scan.execute>[1],
    written,
  };
}

Deno.test("scan finds CLAUDE.md, settings.json, and commands", async () => {
  const { ctx, written } = mockContext(FIXTURE_PATH);
  await model.methods.scan.execute({} as Record<string, never>, ctx);

  const scan = written.get("scan") as {
    repoPath: string;
    files: Array<{ path: string; type: string }>;
  };
  assertExists(scan);
  assertEquals(scan.repoPath, FIXTURE_PATH);

  const types = scan.files.map((f) => f.type);
  assertEquals(types.includes("claude_md"), true);
  assertEquals(types.includes("settings"), true);
  assertEquals(types.includes("command"), true);
});

Deno.test("generate produces AGENTS.md content from scan", async () => {
  const { ctx, written } = mockContext(FIXTURE_PATH);
  // scan first
  await model.methods.scan.execute({} as Record<string, never>, ctx);
  // then generate
  await model.methods.generate.execute({}, ctx);

  const output = written.get("output") as {
    outputs: Array<{ relativePath: string; agentsMd: string }>;
    sourceFiles: string[];
  };
  assertExists(output);
  assertExists(output.outputs);
  assertEquals(output.outputs.length > 0, true);

  const agentsMd = output.outputs[0].agentsMd;
  // should contain content from CLAUDE.md
  assertEquals(agentsMd.includes("Always run tests before committing"), true);
  // should contain permission guardrails
  assertEquals(agentsMd.includes("npm test"), true);
  // should reference the deploy workflow
  assertEquals(agentsMd.includes("deploy"), true);
});

Deno.test("generate throws without prior scan", async () => {
  const { ctx } = mockContext(FIXTURE_PATH);
  let threw = false;
  try {
    await model.methods.generate.execute({}, ctx);
  } catch (e) {
    threw = true;
    assertEquals((e as Error).message.includes("scan"), true);
  }
  assertEquals(threw, true);
});

Deno.test("scan handles repo with no claude config gracefully", async () => {
  const emptyDir = new URL("testdata/empty-repo", import.meta.url).pathname;
  await Deno.mkdir(emptyDir, { recursive: true });
  try {
    const { ctx, written } = mockContext(emptyDir);
    await model.methods.scan.execute({} as Record<string, never>, ctx);
    const scan = written.get("scan") as { files: unknown[] };
    assertEquals(scan.files.length, 0);
  } finally {
    await Deno.remove(emptyDir, { recursive: true });
  }
});

Deno.test("scan rejects a repoPath that is not a readable directory", async () => {
  const missingDir = new URL("testdata/no-such-repo", import.meta.url).pathname;
  const { ctx, written } = mockContext(missingDir);

  await assertRejects(
    () => model.methods.scan.execute({} as Record<string, never>, ctx),
    Error,
    "not a readable directory",
  );
  assertEquals(written.has("scan"), false);
});

// ---------------------------------------------------------------------------
// Phase A1: parseMarkdownSections
// ---------------------------------------------------------------------------

Deno.test("parseMarkdownSections splits on headings", () => {
  const content = `# Title

Some intro text.

## Section One

Body of section one.

### Subsection

Sub body.

## Section Two

Body two.`;

  const sections = parseMarkdownSections(content);
  assertEquals(sections.length, 4);

  assertEquals(sections[0].level, 1);
  assertEquals(sections[0].heading, "Title");
  assertEquals(sections[0].body.includes("Some intro text."), true);

  assertEquals(sections[1].level, 2);
  assertEquals(sections[1].heading, "Section One");
  assertEquals(sections[1].body.includes("Body of section one."), true);

  assertEquals(sections[2].level, 3);
  assertEquals(sections[2].heading, "Subsection");

  assertEquals(sections[3].level, 2);
  assertEquals(sections[3].heading, "Section Two");
});

Deno.test("parseMarkdownSections handles preamble before first heading", () => {
  const content = `Some preamble text.

# Title

Body.`;

  const sections = parseMarkdownSections(content);
  assertEquals(sections[0].level, 0);
  assertEquals(sections[0].heading, "");
  assertEquals(sections[0].body.includes("Some preamble text."), true);

  assertEquals(sections[1].level, 1);
  assertEquals(sections[1].heading, "Title");
});

Deno.test("parseMarkdownSections handles empty content", () => {
  assertEquals(parseMarkdownSections("").length, 0);
  assertEquals(parseMarkdownSections("   ").length, 0);
});

Deno.test("parseMarkdownSections does not split headings inside code blocks", () => {
  const content = `# Title

\`\`\`bash
# this is a comment, not a heading
echo hello
\`\`\`

## Real Section

Body.`;

  const sections = parseMarkdownSections(content);
  assertEquals(sections.length, 2);
  assertEquals(sections[0].heading, "Title");
  assertEquals(sections[0].body.includes("# this is a comment"), true);
  assertEquals(sections[1].heading, "Real Section");
});

// ---------------------------------------------------------------------------
// Phase A2: extractSwampManagedSection
// ---------------------------------------------------------------------------

Deno.test("extractSwampManagedSection extracts and transforms managed block", () => {
  const content = `# Project

Some intro.

<!-- BEGIN swamp managed section — do not edit below this line -->

## Rules

1. **Search before you build.** Always search extensions first.
2. **Use the data model.** Reference with CEL.

## Skills

- \`swamp\` - Swamp CLI reference
- \`swamp-getting-started\` - Interactive onboarding

## Getting Started

Run \`swamp model search --json\` at start.

## Communication

Use \`/skill-name\` syntax for Claude Code features.

<!-- END swamp managed section -->

## Domain

Domain-specific content here.`;

  const result = extractSwampManagedSection(content);

  // Should have transformed managed content
  assertExists(result.managedContent);
  // Rules should be preserved
  assertEquals(result.managedContent.includes("Search before you build"), true);
  assertEquals(result.managedContent.includes("Use the data model"), true);
  // Getting Started should be dropped
  assertEquals(result.managedContent.includes("Getting Started"), false);
  // Communication should be dropped
  assertEquals(result.managedContent.includes("Communication"), false);
  // Skills should be transformed
  assertEquals(result.managedContent.includes("/skill-name") || false, false);

  // Remaining content should not contain the managed block
  assertEquals(result.remainingContent.includes("BEGIN swamp managed"), false);
  assertEquals(result.remainingContent.includes("Domain-specific content"), true);
  assertEquals(result.remainingContent.includes("Some intro"), true);
});

Deno.test("extractSwampManagedSection returns null when no markers", () => {
  const content = `# Project

No managed section here.`;

  const result = extractSwampManagedSection(content);
  assertEquals(result.managedContent, null);
  assertEquals(result.remainingContent, content);
});

// ---------------------------------------------------------------------------
// Phase A3: classifySection
// ---------------------------------------------------------------------------

Deno.test("classifySection drops Memory and Hooks sections", () => {
  assertEquals(classifySection({ level: 2, heading: "Memory Rules", body: "..." }), "drop");
  assertEquals(classifySection({ level: 2, heading: "Hooks", body: "..." }), "drop");
  assertEquals(classifySection({ level: 3, heading: "Pre-commit Hook", body: "Configure in .claude/settings.json." }), "drop");
});

Deno.test("classifySection transforms Git Workflow and Before Pushing", () => {
  assertEquals(
    classifySection({ level: 2, heading: "Git Workflow", body: "..." }),
    "transform",
  );
  assertEquals(
    classifySection({ level: 3, heading: "Before Pushing", body: "..." }),
    "transform",
  );
});

Deno.test("classifySection transforms sections with Claude Code references", () => {
  assertEquals(
    classifySection({
      level: 2,
      heading: "Development",
      body: 'Use `--author="Claude Code <claude-code@anthropic.com>"`',
    }),
    "transform",
  );
});

Deno.test("classifySection drops agent-specific headings", () => {
  assertEquals(
    classifySection({ level: 2, heading: "Claude Code specifics", body: "Use plan mode." }),
    "drop",
  );
  assertEquals(
    classifySection({ level: 2, heading: "Codex specifics", body: "Use sandbox." }),
    "drop",
  );
  assertEquals(
    classifySection({ level: 2, heading: "OpenCode Specifics", body: "Use TUI." }),
    "drop",
  );
});

Deno.test("classifySection keeps domain sections", () => {
  assertEquals(classifySection({ level: 2, heading: "Tech Stack", body: "TypeScript" }), "keep");
  assertEquals(classifySection({ level: 2, heading: "Architecture", body: "Hexagonal" }), "keep");
  assertEquals(classifySection({ level: 2, heading: "Domain Layer", body: "Pure logic" }), "keep");
});

Deno.test("cascading drop: subsections under a dropped heading are also dropped", async () => {
  const fixture = `# Project

## Memory Rules

Memory is persistent.

### Memory Storage

Stored in ~/.claude/.

### Memory Retrieval

Retrieved on load.

## Tech Stack

TypeScript and Deno.
`;
  const tmpDir = await Deno.makeTempDir();
  const claudeMd = `${tmpDir}/CLAUDE.md`;
  await Deno.writeTextFile(claudeMd, fixture);
  try {
    const { ctx, written } = mockContext(tmpDir);
    await model.methods.scan.execute({} as Record<string, never>, ctx);
    await model.methods.generate.execute({}, ctx);
    const output = written.get("output") as { outputs: Array<{ agentsMd: string }> };
    const md = output.outputs[0].agentsMd;
    assertEquals(md.includes("Memory Rules"), false);
    assertEquals(md.includes("Memory Storage"), false);
    assertEquals(md.includes("Memory Retrieval"), false);
    assertEquals(md.includes("Tech Stack"), true);
  } finally {
    await Deno.remove(tmpDir, { recursive: true });
  }
});

Deno.test("cascading drop: agent-specifics section and its children are dropped", async () => {
  const fixture = `# Project

## Architecture

Clean architecture.

## Claude Code specifics

- Use plan mode for changes spanning multiple components.

### Compacting

- Preserve the modified-file list when compacting.

## Testing

Run tests with deno test.
`;
  const tmpDir = await Deno.makeTempDir();
  await Deno.writeTextFile(`${tmpDir}/CLAUDE.md`, fixture);
  try {
    const { ctx, written } = mockContext(tmpDir);
    await model.methods.scan.execute({} as Record<string, never>, ctx);
    await model.methods.generate.execute({}, ctx);
    const output = written.get("output") as { outputs: Array<{ agentsMd: string }> };
    const md = output.outputs[0].agentsMd;
    assertEquals(md.includes("Claude Code specifics"), false);
    assertEquals(md.includes("Compacting"), false);
    assertEquals(md.includes("plan mode"), false);
    assertEquals(md.includes("Architecture"), true);
    assertEquals(md.includes("Testing"), true);
  } finally {
    await Deno.remove(tmpDir, { recursive: true });
  }
});

// ---------------------------------------------------------------------------
// Phase A4: transformSection
// ---------------------------------------------------------------------------

Deno.test("transformSection rewrites headings", () => {
  const section: MarkdownSection = {
    level: 3,
    heading: "Before Pushing",
    body: "Run tests.",
  };
  const result = transformSection(section);
  assertEquals(result.heading, "Pre-PR Checklist");
});

Deno.test("transformSection replaces Claude Code identity references", () => {
  const section: MarkdownSection = {
    level: 2,
    heading: "Development",
    body: 'Use `--author="Claude Code <claude-code@anthropic.com>"` for commits.',
  };
  const result = transformSection(section);
  assertEquals(result.body.includes("Claude Code"), false);
  assertEquals(result.body.includes("claude-code@anthropic.com"), false);
  assertEquals(result.body.includes("the coding agent"), true);
});

Deno.test("transformSection rewrites negatives to positives", () => {
  const section: MarkdownSection = {
    level: 2,
    heading: "Git Workflow",
    body: "- **Never push directly to main** — always use a feature branch + PR\n- **Never merge PRs** — create PRs and leave merging to the user",
  };
  const result = transformSection(section);
  assertEquals(result.body.includes("Never push directly to main"), false);
  assertEquals(result.body.includes("Never merge PRs"), false);
});

Deno.test("transformSection renames Git Workflow heading", () => {
  const section: MarkdownSection = {
    level: 2,
    heading: "Git Workflow",
    body: "Some rules.",
  };
  const result = transformSection(section);
  assertEquals(result.heading, "Git Workflow Rules");
});

// ---------------------------------------------------------------------------
// Phase A5: Pipeline integration — ravegraph-like fixture
// ---------------------------------------------------------------------------

const RAVEGRAPH_PATH = new URL("testdata/ravegraph-like", import.meta.url).pathname;

Deno.test("generate with ravegraph-like repo strips Claude-specific sections", async () => {
  const { ctx, written } = mockContext(RAVEGRAPH_PATH);
  await model.methods.scan.execute({} as Record<string, never>, ctx);
  await model.methods.generate.execute({}, ctx);

  const output = written.get("output") as {
    outputs: Array<{ relativePath: string; agentsMd: string }>;
  };
  assertExists(output);
  const agentsMd = output.outputs[0].agentsMd;

  // Domain content preserved
  assertEquals(agentsMd.includes("Tech Stack"), true);
  assertEquals(agentsMd.includes("TypeScript 5.x"), true);
  assertEquals(agentsMd.includes("Repository Pattern"), true);

  // Memory and Hooks sections dropped
  assertEquals(agentsMd.includes("Memory Rules"), false);
  assertEquals(agentsMd.includes("Pre-commit Hook"), false);

  // Claude Code references removed
  assertEquals(agentsMd.includes("Claude Code"), false);
  assertEquals(agentsMd.includes("claude-code@anthropic.com"), false);
});

// ---------------------------------------------------------------------------
// Phase B: Swamp Dual-Tool Support
// ---------------------------------------------------------------------------

const PUDDLE_PATH = new URL("testdata/puddle-like", import.meta.url).pathname;

Deno.test("scan detects .swamp.yaml in swamp repos", async () => {
  const { ctx, written } = mockContext(PUDDLE_PATH);
  await model.methods.scan.execute({} as Record<string, never>, ctx);

  const scan = written.get("scan") as {
    files: Array<{ type: string; content: string }>;
  };
  const swampFile = scan.files.find((f) => f.type === "swamp_config");
  assertExists(swampFile);
  assertEquals(swampFile.content.includes("tools:"), true);
});

Deno.test("generate for swamp repo preserves transformed rules", async () => {
  const { ctx, written } = mockContext(PUDDLE_PATH);
  await model.methods.scan.execute({} as Record<string, never>, ctx);
  await model.methods.generate.execute({}, ctx);

  const output = written.get("output") as {
    outputs: Array<{ relativePath: string; agentsMd: string }>;
  };
  const agentsMd = output.outputs[0].agentsMd;

  // Swamp rules preserved
  assertEquals(agentsMd.includes("Search before you build"), true);
  assertEquals(agentsMd.includes("Use the data model"), true);

  // Domain content preserved
  assertEquals(agentsMd.includes("Data Pipeline"), true);

  // Claude-specific subsections dropped
  assertEquals(agentsMd.includes("Getting Started"), false);
  assertEquals(agentsMd.includes("Communication"), false);
});

Deno.test("generate for swamp repo prepares .swamp.yaml update", async () => {
  const { ctx, written } = mockContext(PUDDLE_PATH);
  await model.methods.scan.execute({} as Record<string, never>, ctx);
  await model.methods.generate.execute({}, ctx);

  const output = written.get("output") as {
    agentsMd: string;
    swampConfigUpdate: { tools: string[] } | null;
  };

  // Should suggest adding AGENTS.md-consuming tools
  assertExists(output.swampConfigUpdate);
  assertEquals(output.swampConfigUpdate.tools.includes("claude"), true);
  assertEquals(output.swampConfigUpdate.tools.includes("codex"), true);
  assertEquals(output.swampConfigUpdate.tools.includes("opencode"), true);
});

Deno.test("generate for non-swamp repo has no swamp config update", async () => {
  const { ctx, written } = mockContext(RAVEGRAPH_PATH);
  await model.methods.scan.execute({} as Record<string, never>, ctx);
  await model.methods.generate.execute({}, ctx);

  const output = written.get("output") as {
    swampConfigUpdate: unknown;
  };
  assertEquals(output.swampConfigUpdate, null);
});

// ---------------------------------------------------------------------------
// Phase C: Recursive Subdirectory Scanning
// ---------------------------------------------------------------------------

const MULTI_PATH = new URL("testdata/multi-repo", import.meta.url).pathname;

Deno.test("walkForClaudeMd finds CLAUDE.md at multiple levels", async () => {
  const results = await walkForClaudeMd(MULTI_PATH);
  assertEquals(results.length, 2);

  const paths = results.map((r) => r.relativePath);
  assertEquals(paths.includes("CLAUDE.md"), true);
  assertEquals(paths.includes("apps/web/CLAUDE.md"), true);
});

Deno.test("walkForClaudeMd skips node_modules and .git", async () => {
  const testDir = new URL("testdata/walk-skip-test", import.meta.url).pathname;
  await Deno.mkdir(`${testDir}/node_modules`, { recursive: true });
  await Deno.mkdir(`${testDir}/.git`, { recursive: true });
  await Deno.writeTextFile(`${testDir}/CLAUDE.md`, "# Root");
  await Deno.writeTextFile(`${testDir}/node_modules/CLAUDE.md`, "# Should skip");
  await Deno.writeTextFile(`${testDir}/.git/CLAUDE.md`, "# Should skip");

  try {
    const results = await walkForClaudeMd(testDir);
    assertEquals(results.length, 1);
    assertEquals(results[0].relativePath, "CLAUDE.md");
  } finally {
    await Deno.remove(testDir, { recursive: true });
  }
});

Deno.test("generate with multi-repo produces multiple outputs", async () => {
  const { ctx, written } = mockContext(MULTI_PATH);
  await model.methods.scan.execute({} as Record<string, never>, ctx);
  await model.methods.generate.execute({}, ctx);

  const output = written.get("output") as {
    outputs: Array<{ relativePath: string; agentsMd: string }>;
  };
  assertExists(output.outputs);
  assertEquals(output.outputs.length, 2);

  const rootOutput = output.outputs.find((o) => o.relativePath === "AGENTS.md");
  assertExists(rootOutput);
  assertEquals(rootOutput.agentsMd.includes("Always run tests before committing"), true);

  const webOutput = output.outputs.find((o) => o.relativePath === "apps/web/AGENTS.md");
  assertExists(webOutput);
  assertEquals(webOutput.agentsMd.includes("Next.js App Router"), true);
});

// ---------------------------------------------------------------------------
// Phase D: Migrate convenience method
// ---------------------------------------------------------------------------

Deno.test("model has migrate method", () => {
  assertExists(model.methods.migrate);
  assertEquals(typeof model.methods.migrate.description, "string");
});

Deno.test("migrate produces same result as scan-then-generate", async () => {
  const { ctx: ctx1, written: written1 } = mockContext(FIXTURE_PATH);
  await model.methods.scan.execute({} as Record<string, never>, ctx1);
  await model.methods.generate.execute({}, ctx1);
  const separateOutput = written1.get("output") as { outputs: Array<{ agentsMd: string }> };

  const { ctx: ctx2, written: written2 } = mockContext(FIXTURE_PATH);
  await model.methods.migrate.execute({}, ctx2);
  const migrateOutput = written2.get("output") as { outputs: Array<{ agentsMd: string }> };

  assertEquals(
    separateOutput.outputs[0].agentsMd,
    migrateOutput.outputs[0].agentsMd,
  );
});

Deno.test("migrate handles empty repo", async () => {
  const emptyDir = new URL("testdata/empty-migrate", import.meta.url).pathname;
  await Deno.mkdir(emptyDir, { recursive: true });
  try {
    const { ctx, written } = mockContext(emptyDir);
    await model.methods.migrate.execute({}, ctx);
    const output = written.get("output") as { outputs: Array<{ agentsMd: string }> };
    assertExists(output);
    assertEquals(output.outputs.length, 0);
  } finally {
    await Deno.remove(emptyDir, { recursive: true });
  }
});

// ---------------------------------------------------------------------------
// Phase E: Smoke tests against real repos (guarded by SMOKE_TEST=1)
// ---------------------------------------------------------------------------

const SMOKE = Deno.env.get("SMOKE_TEST") === "1";

Deno.test({
  name: "smoke: ravegraph (non-swamp) — no Claude refs, domain preserved",
  ignore: !SMOKE,
  async fn() {
    const repoPath = `${Deno.env.get("HOME")}/dev/rave/ravegraph`;
    const { ctx, written } = mockContext(repoPath);
    await model.methods.scan.execute({} as Record<string, never>, ctx);
    await model.methods.generate.execute({}, ctx);

    const output = written.get("output") as {
      outputs: Array<{ relativePath: string; agentsMd: string }>;
      swampConfigUpdate: unknown;
    };
    assertExists(output);
    const rootOutput = output.outputs.find((o) => o.relativePath === "AGENTS.md");
    assertExists(rootOutput);

    // No Claude Code references
    assertEquals(rootOutput.agentsMd.includes("Claude Code"), false);
    assertEquals(rootOutput.agentsMd.includes("claude-code@"), false);
    assertEquals(rootOutput.agentsMd.includes(".claude/"), false);

    // Not a swamp repo
    assertEquals(output.swampConfigUpdate, null);

    console.log("--- Ravegraph AGENTS.md preview (first 40 lines) ---");
    console.log(rootOutput.agentsMd.split("\n").slice(0, 40).join("\n"));
  },
});

Deno.test({
  name: "smoke: puddle (swamp repo) — rules preserved, Claude sections dropped",
  ignore: !SMOKE,
  async fn() {
    const repoPath = `${Deno.env.get("HOME")}/dev/puddle`;
    const { ctx, written } = mockContext(repoPath);
    await model.methods.scan.execute({} as Record<string, never>, ctx);
    await model.methods.generate.execute({}, ctx);

    const output = written.get("output") as {
      outputs: Array<{ relativePath: string; agentsMd: string }>;
      swampConfigUpdate: { tools: string[] } | null;
    };
    assertExists(output);
    const rootOutput = output.outputs.find((o) => o.relativePath === "AGENTS.md");
    assertExists(rootOutput);

    // Swamp rules should be present
    assertEquals(rootOutput.agentsMd.includes("Search before you build"), true);
    assertEquals(rootOutput.agentsMd.includes("CEL expressions"), true);

    // Claude-specific section headings should be dropped
    assertEquals(rootOutput.agentsMd.includes("Getting Started"), false);
    assertEquals(rootOutput.agentsMd.includes("## Communication"), false);

    // Should suggest adding AGENTS.md-consuming tools
    assertExists(output.swampConfigUpdate);
    assertEquals(output.swampConfigUpdate.tools.includes("codex"), true);
    assertEquals(output.swampConfigUpdate.tools.includes("opencode"), true);

    console.log("--- Puddle AGENTS.md preview (first 40 lines) ---");
    console.log(rootOutput.agentsMd.split("\n").slice(0, 40).join("\n"));
  },
});

// ---------------------------------------------------------------------------
// Phase F: @AGENTS.md directive stripping
// ---------------------------------------------------------------------------

Deno.test("generate strips @AGENTS.md directive line from CLAUDE.md", async () => {
  const tmpDir = await Deno.makeTempDir();
  await Deno.writeTextFile(
    `${tmpDir}/CLAUDE.md`,
    `@AGENTS.md

## Claude Code specifics

- Use plan mode for changes spanning multiple components.
- Preserve the modified-file list when compacting.

## Architecture

Clean architecture.
`,
  );
  try {
    const { ctx, written } = mockContext(tmpDir);
    await model.methods.scan.execute({} as Record<string, never>, ctx);
    await model.methods.generate.execute({}, ctx);
    const output = written.get("output") as {
      outputs: Array<{ relativePath: string; agentsMd: string }>;
    };
    const agentsMd = output.outputs[0].agentsMd;
    assertEquals(agentsMd.includes("@AGENTS.md"), false);
    assertEquals(agentsMd.includes("Claude Code specifics"), false);
    assertEquals(agentsMd.includes("Architecture"), true);
  } finally {
    await Deno.remove(tmpDir, { recursive: true });
  }
});

// ---------------------------------------------------------------------------
// Issue fixes — duplicate H1, dangling refs, claude.ai/code identity
// ---------------------------------------------------------------------------

Deno.test("transformSection replaces claude.ai/code URL", () => {
  const section: MarkdownSection = {
    level: 1,
    heading: "CLAUDE.md",
    body: 'This file provides guidance to the coding agent (claude.ai/code) when working with code.',
  };
  const result = transformSection(section);
  assertEquals(result.body.includes("claude.ai/code"), false);
});

Deno.test("transformSection strips dangling Communication cross-reference", () => {
  const section: MarkdownSection = {
    level: 0,
    heading: "",
    body: '9. **"Workflow" means a swamp workflow.** If the user uses "workflow" in its everyday sense, see **Communication** below. Do not keep correcting the vocabulary.',
  };
  const result = transformSection(section);
  assertEquals(result.body.includes("see **Communication** below"), false);
  assertEquals(result.body.includes("Do not keep correcting the vocabulary"), true);
});

Deno.test("generated AGENTS.md has exactly one H1", async () => {
  const { ctx, written } = mockContext(FIXTURE_PATH);
  await model.methods.scan.execute({} as Record<string, never>, ctx);
  await model.methods.generate.execute({}, ctx);

  const output = written.get("output") as {
    outputs: Array<{ relativePath: string; agentsMd: string }>;
  };
  const agentsMd = output.outputs[0].agentsMd;
  const h1Lines = agentsMd.split("\n").filter((l: string) => /^# /.test(l));
  assertEquals(
    h1Lines.length,
    1,
    `Expected exactly one H1, got ${h1Lines.length}: ${JSON.stringify(h1Lines)}`,
  );
  assertEquals(h1Lines[0], "# AGENTS.md");
});

Deno.test("scan populates relativePath on every file", async () => {
  const { ctx, written } = mockContext(FIXTURE_PATH);
  await model.methods.scan.execute({} as Record<string, never>, ctx);

  const scan = written.get("scan") as {
    files: Array<{ path: string; relativePath?: string; type: string }>;
  };
  assertExists(scan);

  for (const f of scan.files) {
    assertExists(
      f.relativePath,
      `file ${f.path} (type=${f.type}) is missing relativePath`,
    );
    assertEquals(typeof f.relativePath, "string");
    assertEquals(f.relativePath.length > 0, true);
  }
});

// ---------------------------------------------------------------------------
// Scanner compatibility: CLAUDE.md YAML frontmatter
// ---------------------------------------------------------------------------

Deno.test("generate strips YAML frontmatter from CLAUDE.md", async () => {
  const tmpDir = await Deno.makeTempDir();
  await Deno.writeTextFile(
    `${tmpDir}/CLAUDE.md`,
    `---
version: 2
memory: dual
---

# Project

## Tech Stack

TypeScript and React.

## Memory Rules

Save user preferences to memory.
`,
  );
  try {
    const { ctx, written } = mockContext(tmpDir);
    await model.methods.scan.execute({} as Record<string, never>, ctx);
    await model.methods.generate.execute({}, ctx);
    const output = written.get("output") as {
      outputs: Array<{ agentsMd: string }>;
    };
    const agentsMd = output.outputs[0].agentsMd;
    // Frontmatter should not leak
    assertEquals(agentsMd.includes("version: 2"), false, "CLAUDE.md frontmatter leaked");
    assertEquals(agentsMd.includes("memory: dual"), false, "CLAUDE.md frontmatter leaked");
    // Domain content preserved, Memory dropped
    assertEquals(agentsMd.includes("Tech Stack"), true);
    assertEquals(agentsMd.includes("Memory Rules"), false);
  } finally {
    await Deno.remove(tmpDir, { recursive: true });
  }
});

Deno.test("generate handles progressive-disclosure CLAUDE.md with <details>", async () => {
  const tmpDir = await Deno.makeTempDir();
  await Deno.writeTextFile(
    `${tmpDir}/CLAUDE.md`,
    `# Project

Quick-start: run \`npm test\` before committing.

## Essential Rules

- Always run tests before pushing

## Tech Stack

TypeScript 5.x with Vitest.

## Deep Dive

<details>
<summary>Architecture details</summary>

### Service Layer

Orchestrates use cases between domain and adapters.

### Repository Pattern

Abstract persistence behind interfaces.

</details>

## Hooks

Pre-commit hooks configured in .claude/settings.json.
`,
  );
  try {
    const { ctx, written } = mockContext(tmpDir);
    await model.methods.scan.execute({} as Record<string, never>, ctx);
    await model.methods.generate.execute({}, ctx);
    const output = written.get("output") as {
      outputs: Array<{ agentsMd: string }>;
    };
    const agentsMd = output.outputs[0].agentsMd;
    // Domain content including <details> preserved
    assertEquals(agentsMd.includes("Essential Rules"), true);
    assertEquals(agentsMd.includes("Tech Stack"), true);
    assertEquals(agentsMd.includes("Service Layer"), true);
    assertEquals(agentsMd.includes("Repository Pattern"), true);
    // Hooks section dropped
    assertEquals(agentsMd.includes("## Hooks"), false);
  } finally {
    await Deno.remove(tmpDir, { recursive: true });
  }
});

// ---------------------------------------------------------------------------
// Scanner compatibility: custom command YAML frontmatter
// ---------------------------------------------------------------------------

Deno.test("generate strips YAML frontmatter from custom commands", async () => {
  const tmpDir = await Deno.makeTempDir();
  await Deno.writeTextFile(`${tmpDir}/CLAUDE.md`, "# Project\n\n## Architecture\n\nREST API.\n");
  await Deno.mkdir(`${tmpDir}/.claude/commands`, { recursive: true });
  await Deno.writeTextFile(
    `${tmpDir}/.claude/commands/deploy.md`,
    `---
description: Deploy the app to staging
allowed-tools: Bash, Read
model: claude-sonnet-4-20250514
---
Deploy the application to staging.

1. Run tests
2. Build the Docker image
3. Push to ECR
`,
  );
  try {
    const { ctx, written } = mockContext(tmpDir);
    await model.methods.scan.execute({} as Record<string, never>, ctx);
    await model.methods.generate.execute({}, ctx);
    const output = written.get("output") as {
      outputs: Array<{ agentsMd: string }>;
    };
    const agentsMd = output.outputs[0].agentsMd;
    // Frontmatter should NOT appear in output
    assertEquals(agentsMd.includes("allowed-tools:"), false, "frontmatter leaked into AGENTS.md");
    assertEquals(agentsMd.includes("claude-sonnet"), false, "model field leaked into AGENTS.md");
    // The prompt body should still be present
    assertEquals(agentsMd.includes("Deploy the application to staging"), true);
    assertEquals(agentsMd.includes("Push to ECR"), true);
  } finally {
    await Deno.remove(tmpDir, { recursive: true });
  }
});

Deno.test("generate keeps commands without frontmatter unchanged", async () => {
  const tmpDir = await Deno.makeTempDir();
  await Deno.writeTextFile(`${tmpDir}/CLAUDE.md`, "# Project\n");
  await Deno.mkdir(`${tmpDir}/.claude/commands`, { recursive: true });
  await Deno.writeTextFile(
    `${tmpDir}/.claude/commands/review.md`,
    "Review the current PR for correctness.\n\nCheck all changed files.\n",
  );
  try {
    const { ctx, written } = mockContext(tmpDir);
    await model.methods.scan.execute({} as Record<string, never>, ctx);
    await model.methods.generate.execute({}, ctx);
    const output = written.get("output") as {
      outputs: Array<{ agentsMd: string }>;
    };
    const agentsMd = output.outputs[0].agentsMd;
    assertEquals(agentsMd.includes("Review the current PR for correctness"), true);
    assertEquals(agentsMd.includes("Check all changed files"), true);
  } finally {
    await Deno.remove(tmpDir, { recursive: true });
  }
});

Deno.test("migration identifies nested skills and hooks without treating hooks as enforced", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.mkdir(`${dir}/.claude/skills/review`, { recursive: true });
    await Deno.mkdir(`${dir}/.claude/hooks`, { recursive: true });
    await Deno.writeTextFile(
      `${dir}/.claude/skills/review/SKILL.md`,
      "---\nname: review\ndescription: Review changes\n---\nCheck correctness.\n",
    );
    await Deno.writeTextFile(
      `${dir}/.claude/hooks/check.sh`,
      "#!/bin/sh\necho check\n",
    );
    await Deno.writeTextFile(
      `${dir}/.claude/settings.json`,
      JSON.stringify({
        hooks: {
          PreToolUse: [{
            hooks: [{ type: "command", command: ".claude/hooks/check.sh" }],
          }],
        },
      }),
    );
    const { ctx, written } = mockContext(dir);
    await model.methods.migrate.execute({}, ctx);
    const scan = written.get("scan") as {
      files: Array<{ relativePath: string }>;
    };
    assertEquals(
      scan.files.some((f) =>
        f.relativePath === ".claude/skills/review/SKILL.md"
      ),
      true,
    );
    assertEquals(
      scan.files.some((f) => f.relativePath === ".claude/hooks/check.sh"),
      true,
    );
    const output = written.get("output") as {
      outputs: Array<{ agentsMd: string }>;
    };
    const content = output.outputs[0].agentsMd;
    assertEquals(content.includes(".claude/skills/review/SKILL.md"), true);
    assertEquals(
      content.includes("hooks are not automatically enforced"),
      true,
    );
    assertEquals(content.includes(".claude/hooks/check.sh"), true);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("writes refuse existing AGENTS.md before writing anything and leave swamp config alone", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.mkdir(`${dir}/sub`, { recursive: true });
    await Deno.writeTextFile(`${dir}/CLAUDE.md`, "# Root\n");
    await Deno.writeTextFile(`${dir}/sub/CLAUDE.md`, "# Sub\n");
    await Deno.writeTextFile(`${dir}/sub/AGENTS.md`, "Keep me\n");
    await Deno.writeTextFile(`${dir}/.swamp.yaml`, "tools:\n  - claude\n");
    const { ctx } = mockContext(dir);
    await assertRejects(
      () => model.methods.migrate.execute({ writeToDisk: true }, ctx),
      Error,
      "AGENTS.md",
    );
    assertEquals(await Deno.readTextFile(`${dir}/sub/AGENTS.md`), "Keep me\n");
    await assertRejects(
      () => Deno.stat(`${dir}/AGENTS.md`),
      Deno.errors.NotFound,
    );
    assertEquals(
      await Deno.readTextFile(`${dir}/.swamp.yaml`),
      "tools:\n  - claude\n",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("explicit overwrite replaces instructions without modifying swamp configuration", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(`${dir}/CLAUDE.md`, "# Project\n");
    await Deno.writeTextFile(`${dir}/AGENTS.md`, "Old instructions\n");
    await Deno.writeTextFile(`${dir}/.swamp.yaml`, "tools:\n  - claude\n");
    const { ctx } = mockContext(dir);
    await model.methods.migrate.execute(
      { writeToDisk: true, overwrite: true },
      ctx,
    );
    assertEquals(
      (await Deno.readTextFile(`${dir}/AGENTS.md`)).includes("# Project"),
      true,
    );
    assertEquals(
      await Deno.readTextFile(`${dir}/.swamp.yaml`),
      "tools:\n  - claude\n",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("generate rejects a scan from another repository when writing", async () => {
  const first = await Deno.makeTempDir();
  const second = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(`${first}/CLAUDE.md`, "# First\n");
    const { ctx } = mockContext(first);
    await model.methods.scan.execute({}, ctx);
    ctx.globalArgs.repoPath = second;
    await assertRejects(() => model.methods.generate.execute({ writeToDisk: true, overwrite: true }, ctx), Error, "different repository");
    await assertRejects(() => Deno.stat(`${second}/AGENTS.md`), Deno.errors.NotFound);
  } finally {
    await Deno.remove(first, { recursive: true });
    await Deno.remove(second, { recursive: true });
  }
});

Deno.test("skill descriptions and command invocation rules are included without hook contents", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.mkdir(`${dir}/.claude/skills/review`, { recursive: true });
    await Deno.mkdir(`${dir}/.claude/commands/admin`, { recursive: true });
    await Deno.mkdir(`${dir}/.claude/hooks`, { recursive: true });
    await Deno.writeTextFile(`${dir}/.claude/skills/review/SKILL.md`, "---\nname: review\ndescription: Review changes for bugs\n---\nInspect changes.\n");
    await Deno.writeTextFile(`${dir}/.claude/commands/admin/delete.md`, "Delete the deployment.\n");
    await Deno.writeTextFile(`${dir}/.claude/hooks/check.sh`, "private-hook-content");
    const { ctx, written } = mockContext(dir);
    await model.methods.migrate.execute({}, ctx);
    const scan = written.get("scan") as { files: Array<{ type: string; content: string }> };
    assertEquals(scan.files.find((f) => f.type === "hook")?.content, "");
    const output = written.get("output") as { outputs: Array<{ agentsMd: string }> };
    const content = output.outputs[0].agentsMd;
    assertEquals(content.includes("Review changes for bugs"), true);
    assertEquals(content.includes("user explicitly requests"), true);
    assertEquals(content.includes("private-hook-content"), false);
  } finally { await Deno.remove(dir, { recursive: true }); }
});

Deno.test("skills expose declared names and folded descriptions", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.mkdir(`${dir}/.claude/skills/folder`, { recursive: true });
    await Deno.writeTextFile(`${dir}/.claude/skills/folder/SKILL.md`, "---\nname: security-review\ndescription: >\n  Review changes for\n  security bugs.\n---\nInspect changes.\n");
    const { ctx, written } = mockContext(dir);
    await model.methods.migrate.execute({}, ctx);
    const output = written.get("output") as { outputs: Array<{ agentsMd: string }> };
    assertEquals(output.outputs[0].agentsMd.includes("security-review: `.claude/skills/folder/SKILL.md` — Review changes for security bugs."), true);
  } finally { await Deno.remove(dir, { recursive: true }); }
});

Deno.test("saved scan refuses writing through a substituted directory symlink", async () => {
  const dir = await Deno.makeTempDir();
  const outside = await Deno.makeTempDir();
  try {
    await Deno.mkdir(`${dir}/sub`);
    await Deno.writeTextFile(`${dir}/sub/CLAUDE.md`, "# Sub\n");
    await Deno.writeTextFile(`${outside}/AGENTS.md`, "Do not replace\n");
    const { ctx } = mockContext(dir);
    await model.methods.scan.execute({}, ctx);
    await Deno.rename(`${dir}/sub`, `${dir}/original`);
    await Deno.symlink(outside, `${dir}/sub`);
    await assertRejects(() => model.methods.generate.execute({ writeToDisk: true, overwrite: true }, ctx), Error, "symlink");
    assertEquals(await Deno.readTextFile(`${outside}/AGENTS.md`), "Do not replace\n");
  } finally {
    await Deno.remove(dir, { recursive: true });
    await Deno.remove(outside, { recursive: true });
  }
});

Deno.test("scan excludes settings environment secrets from stored resources", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.mkdir(`${dir}/.claude`);
    await Deno.writeTextFile(`${dir}/.claude/settings.local.json`, JSON.stringify({ env: { TOKEN: "sensitive-value" }, permissions: { deny: ["Bash(rm:*)"] }, hooks: { PreToolUse: [{ hooks: [{ command: "private-secret" }] }] } }));
    const { ctx, written } = mockContext(dir);
    await model.methods.migrate.execute({}, ctx);
    assertEquals(JSON.stringify(written.get("scan")).includes("sensitive-value"), false);
    assertEquals(JSON.stringify(written.get("scan")).includes("private-secret"), false);
    assertEquals(JSON.stringify(written.get("output")).includes("Bash(rm:*)"), true);
    assertEquals(JSON.stringify(written.get("output")).includes("settings.local.json"), true);
  } finally { await Deno.remove(dir, { recursive: true }); }
});

Deno.test("scan reports malformed settings instead of silently losing guardrails", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.mkdir(`${dir}/.claude`);
    await Deno.writeTextFile(`${dir}/.claude/settings.json`, "{broken");
    const { ctx } = mockContext(dir);
    await assertRejects(() => model.methods.scan.execute({}, ctx), Error, "Cannot parse settings");
  } finally { await Deno.remove(dir, { recursive: true }); }
});

Deno.test("scan preserves permission approval rules as guidance", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.mkdir(`${dir}/.claude`);
    await Deno.writeTextFile(`${dir}/.claude/settings.json`, JSON.stringify({ permissions: { ask: ["Bash(git push:*)"] } }));
    const { ctx, written } = mockContext(dir);
    await model.methods.migrate.execute({}, ctx);
    const output = written.get("output") as { outputs: Array<{ agentsMd: string }> };
    assertEquals(output.outputs[0].agentsMd.includes("Ask for approval: Bash(git push:*)"), true);
  } finally { await Deno.remove(dir, { recursive: true }); }
});

Deno.test({
  name: "scan reports unreadable instruction directories",
  ignore: Deno.build.os === "windows",
  async fn() {
    const dir = await Deno.makeTempDir();
    try {
      await Deno.mkdir(`${dir}/blocked`);
      await Deno.chmod(`${dir}/blocked`, 0);
      try { for await (const _entry of Deno.readDir(`${dir}/blocked`)) {} return; }
      catch (error) { if (!(error instanceof Deno.errors.PermissionDenied)) throw error; }
      await assertRejects(() => walkForClaudeMd(dir), Deno.errors.PermissionDenied);
    } finally {
      await Deno.chmod(`${dir}/blocked`, 0o700);
      await Deno.remove(dir, { recursive: true });
    }
  },
});
