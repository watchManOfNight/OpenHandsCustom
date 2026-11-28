import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";

// Credentials are deployment state, not E2E scratch data. Preserve the first
// local setup when upgrading from the temporary deployment location.
export function deploymentDirectory(projectRoot) {
  const directory = join(projectRoot, ".openhands-deployment");
  const legacy = join(projectRoot, ".tmp", "openhands-deployment");
  if (!existsSync(directory) && existsSync(legacy))
    renameSync(legacy, directory);
  return directory;
}
