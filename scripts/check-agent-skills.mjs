#!/usr/bin/env node
// Keeps .agents/skills/ and AGENTS.md honest about each other. Run in CI and
// before touching a skill; it is cheap and catches the drift that otherwise
// goes unnoticed for months.
//
//   node scripts/check-agent-skills.mjs
//
// Checks, all of which fail the build:
//   1. every skill directory has a SKILL.md with a name, a description <= 1024
//      characters, and a name equal to its directory (the portable form);
//   2. every skill directory is listed in the AGENTS.md skill table;
//   3. every table row points at something that exists;
//   4. every single-file skill under .agents/skills/ is mentioned in AGENTS.md.

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const SKILLS_DIR = path.join(ROOT, ".agents/skills");
const AGENTS_MD = path.join(ROOT, "AGENTS.md");
const DESCRIPTION_LIMIT = 1024;

function readFrontmatter(file) {
  const text = fs.readFileSync(file, "utf8");
  const block = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!block) return null;
  const fields = {};
  const lines = block[1].split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^([a-z][\w-]*):\s*(.*)$/.exec(lines[i]);
    if (!match) continue;
    let [, key, value] = match;
    if (/^[>|]-?$/.test(value)) {
      const folded = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) {
        i += 1;
        folded.push(lines[i].trim());
      }
      value = folded.join(" ");
    }
    fields[key] = value.replace(/^["']|["']$/g, "").trim();
  }
  return fields;
}

function listedInAgentsMd(markdown) {
  const table = new Set();
  for (const line of markdown.split("\n")) {
    const row = /^\|\s*\[`([a-z0-9-]+)`\]\(([^)]+)\)/.exec(line);
    if (row) table.add(row[1]);
  }
  return table;
}

export function check({ root = ROOT } = {}) {
  const skillsDir = path.join(root, ".agents/skills");
  const agentsMd = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
  const table = listedInAgentsMd(agentsMd);
  const problems = [];
  const skillDirs = fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const singleFiles = fs
    .readdirSync(skillsDir)
    .filter((name) => name.endsWith(".md"))
    .map((name) => name.replace(/\.md$/, ""))
    .sort();

  for (const name of skillDirs) {
    const file = path.join(skillsDir, name, "SKILL.md");
    if (!fs.existsSync(file)) {
      problems.push(`${name}: directory has no SKILL.md`);
      continue;
    }
    const fields = readFrontmatter(file);
    if (!fields) {
      problems.push(`${name}: SKILL.md has no frontmatter`);
      continue;
    }
    if (!fields.name) problems.push(`${name}: frontmatter has no name`);
    else if (fields.name !== name) problems.push(`${name}: name "${fields.name}" differs from its directory`);
    if (!fields.description) problems.push(`${name}: frontmatter has no description`);
    else if (fields.description.length > DESCRIPTION_LIMIT) {
      problems.push(`${name}: description is ${fields.description.length} chars, over ${DESCRIPTION_LIMIT}`);
    }
    if (!table.has(name)) problems.push(`${name}: listed in .agents/skills but missing from the AGENTS.md table`);
  }

  for (const name of singleFiles) {
    if (!agentsMd.includes(name)) problems.push(`${name}.md: single-file skill never mentioned in AGENTS.md`);
  }

  for (const name of table) {
    if (!skillDirs.includes(name) && !singleFiles.includes(name)) {
      problems.push(`${name}: listed in the AGENTS.md table but missing from .agents/skills`);
    }
  }

  return { problems, skillDirs, singleFiles, table: [...table].sort() };
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const { problems, skillDirs, singleFiles, table } = check();
  console.log(`${skillDirs.length} skill directories, ${singleFiles.length} single-file skills, ${table.length} table rows`);
  if (problems.length === 0) {
    console.log("agent skills are consistent");
    process.exitCode = 0;
  } else {
    for (const problem of problems) console.error(`::error::${problem}`);
    process.exitCode = 1;
  }
}
