import { readFileSync } from "node:fs";
const lock = JSON.parse(
  readFileSync(new URL("./package-lock.json", import.meta.url), "utf8"),
);
for (const [path, item] of Object.entries(lock.packages)) {
  if (!path) continue;
  const name = path.slice("node_modules/".length);
  const response = await fetch(
    `https://registry.npmjs.org/${encodeURIComponent(name)}`,
    { signal: AbortSignal.timeout(20000) },
  );
  if (!response.ok) throw new Error(`Missing registry metadata for ${name}`);
  const published = (await response.json()).time?.[item.version];
  if (!published || Date.now() - Date.parse(published) < 7 * 86400000)
    throw new Error(`Release age cannot be accepted: ${name}@${item.version}`);
  console.log(`${name}@${item.version}: ${published}`);
}
