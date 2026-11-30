import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { parse } from "npm:yaml@2.9.1";

Deno.test("recipe recognizes preview requests without intercepting write requests", async () => {
  const workflow = parse(await Deno.readTextFile(new URL("../workflows/workflow-4f8c4ffc-c0b6-4758-998e-5009e47c2229.yaml", import.meta.url)));
  const recipe = JSON.parse(workflow.tags.puddlerouterRecipe);
  assertEquals(recipe.bindCwd, true);
  assertEquals(recipe.each.all, true);
  const pattern = new RegExp(recipe.pattern, "i");
  for (const text of ["preview Claude to Codex migration", "preview AGENTS.md from Claude configuration"]) {
    assertEquals(pattern.test(text), true, text);
  }
  for (const text of ["write AGENTS.md from Claude configuration", "preview AGENTSXmd from Claude configuration", "explain how to preview Claude to Codex migration"]) {
    assertEquals(pattern.test(text), false, text);
  }
});
