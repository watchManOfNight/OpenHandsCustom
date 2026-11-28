import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { check } from "../check-agent-skills.mjs";

function fixture({ skill = "good", agentsMd, frontmatter = "name: good\ndescription: A good skill." } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-skills-"));
  const dir = path.join(root, ".agents/skills", skill);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---\n${frontmatter}\n---\n\n# ${skill}\n`);
  fs.writeFileSync(
    path.join(root, "AGENTS.md"),
    agentsMd ?? `| Skill | Use for |\n| --- | --- |\n| [\`${skill}\`](.agents/skills/${skill}/SKILL.md) | testing |\n`,
  );
  return root;
}

test("a listed skill with valid frontmatter passes", () => {
  const { problems } = check({ root: fixture() });

  assert.deepEqual(problems, []);
});

test("a skill missing from the AGENTS.md table is reported", () => {
  const { problems } = check({ root: fixture({ agentsMd: "| Skill |\n| --- |\n" }) });

  assert.deepEqual(problems, [
    "good: listed in .agents/skills but missing from the AGENTS.md table",
  ]);
});

test("a name that differs from the directory is reported, because the portable form requires equality", () => {
  const { problems } = check({ root: fixture({ frontmatter: "name: other\ndescription: x" }) });

  assert.deepEqual(problems, ['good: name "other" differs from its directory']);
});

test("a folded description is unfolded before the length check", () => {
  const long = "word ".repeat(300).trim();
  const { problems } = check({
    root: fixture({ frontmatter: `name: good\ndescription: >-\n  ${long}` }),
  });

  assert.equal(problems.length, 1);
  assert.match(problems[0], /description is \d+ chars, over 1024/);
});
