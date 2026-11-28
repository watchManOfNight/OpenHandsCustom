const fs = require("fs");
const path = require("path");
const i18n = require("../src/i18n/translation.json");

const namespace = "openhands";

// { [lang]: { [key]: content } }
const translationMap = {};

Object.entries(i18n).forEach(([key, transMap]) => {
  Object.entries(transMap).forEach(([lang, content]) => {
    if (!translationMap[lang]) {
      translationMap[lang] = {};
    }
    translationMap[lang][key] = content;
  });
});

// Write through a per-process temp file so a concurrent reader never sees a
// half-written locale. The name carries the pid, because two invocations may
// legitimately write the same file at the same time.
function writeAtomically(filePath, content) {
  const temporary = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, content);
    fs.renameSync(temporary, filePath);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

const localesPath = path.join(__dirname, "../public/locales");
const languages = Object.keys(translationMap);
fs.mkdirSync(localesPath, { recursive: true });

// Only the directories of languages that left translation.json are removed.
// Deleting the whole tree instead would race with every other invocation of
// this script, and it is invoked from several places at once in practice:
// `prelint` and `test:coverage` both run it, so two npm scripts started
// together would each delete files the other had just written (ENOENT).
for (const entry of fs.readdirSync(localesPath, { withFileTypes: true })) {
  if (!entry.isDirectory() || languages.includes(entry.name)) continue;
  // force: another invocation may have removed the same stale directory already.
  fs.rmSync(path.join(localesPath, entry.name), { recursive: true, force: true });
}

// write translation files
for (const lang of languages) {
  const directory = path.join(localesPath, lang);
  fs.mkdirSync(directory, { recursive: true });
  writeAtomically(
    path.join(directory, `${namespace}.json`),
    JSON.stringify(translationMap[lang], null, 2),
  );
}

// write translation key enum
const transKeys = Object.keys(translationMap.en);
const transKeyDeclareFilePath = path.join(
  __dirname,
  "../src/i18n/declaration.ts",
);
fs.mkdirSync(path.dirname(transKeyDeclareFilePath), { recursive: true });
writeAtomically(
  transKeyDeclareFilePath,
  `
// this file generate by script, don't modify it manually!!!
export enum I18nKey {
${transKeys.map((key) => `  ${key} = "${key}",`).join("\n")}
}`.trim() + "\n",
);
