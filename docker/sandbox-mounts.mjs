// Deployment-side Docker configuration, not an Agent Server API contract.
import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { DEFAULT_WORKING_DIR } from "../src/api/agent-server-config.ts";

// Call only with issuer and subject obtained from a verified identity token.
// Hash both so subjects from separate identity providers never share a folder.
export function tenantDirectoryId(issuer, subject) {
  if (
    typeof issuer !== "string" ||
    !issuer.trim() ||
    typeof subject !== "string" ||
    !subject.trim()
  ) {
    throw new Error("Verified issuer and subject are required");
  }
  return createHash("sha256")
    .update(JSON.stringify([issuer, subject]))
    .digest("hex");
}

function realDirectory(directory) {
  if (
    !lstatSync(directory).isDirectory() ||
    realpathSync(directory) !== directory
  ) {
    throw new Error(
      "Sandbox bind sources must be real directories without symlink ancestors",
    );
  }
  return directory;
}

/**
 * Sandbox process identity.
 *
 * `sandbox` (default) runs every sandbox as the unprivileged image user with no
 * capabilities and no setuid elevation: `sudo` cannot work, and installing
 * system packages means rebuilding the image.
 *
 * `root` runs the sandbox as uid 0 with the minimum capability set package
 * management needs, so `apt-get install` works inside the sandbox. Container
 * root is host root (no user-namespace remapping), and setuid elevation is
 * allowed, so this is a deliberate loosening for single-operator deployments.
 * `CAP_SYS_ADMIN` is intentionally NOT granted: without it the read-only shared
 * root cannot be remounted and the empty tmpfs masking `users/` cannot be
 * unmounted, so one tenant still cannot read another tenant's directory.
 */
export const SANDBOX_ROOT_ACCESS = process.env.SANDBOX_ROOT_ACCESS === "root";

/**
 * Capabilities `apt-get`/`dpkg` need, plus `AUDIT_WRITE` so `sudo` can log its
 * use instead of warning about a dropped audit message. Anything broader (in
 * particular `SYS_ADMIN`) is deliberately not requested.
 */
export const SANDBOX_ROOT_CAPABILITIES = [
  "CHOWN",
  "DAC_OVERRIDE",
  "FOWNER",
  "SETUID",
  "SETGID",
  "AUDIT_WRITE",
];

/**
 * Shared, cross-tenant analysis artifact volume. Every sandbox mounts the same
 * named volume read-write, so this is a deliberate collaboration area rather
 * than a tamper-proof evidence store. The name is a fixed deployment contract:
 * callers must never be able to redirect a sandbox to a different volume, and
 * the mount point sits outside the read-only `/opt/openhands` tree.
 */
export const CI_ARTIFACTS_VOLUME = "openhands-ci-artifacts";
export const CI_ARTIFACTS_MOUNT_POINT = "/mnt/ci-artifacts";

export function createSandboxContainerConfig({
  root = "/opt/openhands",
  tenantId,
  rootAccess = SANDBOX_ROOT_ACCESS,
}) {
  if (!isAbsolute(root) || !/^[a-f0-9]{64}$/.test(tenantId ?? "")) {
    throw new Error(
      "An absolute shared root and a server-owned tenant ID are required",
    );
  }
  const shared = realDirectory(resolve(root));
  const workspace = realDirectory(join(shared, "users", tenantId, "workspace"));
  return {
    // The masked users subtree must remain inaccessible to the executing user.
    User: rootAccess ? "0:0" : "10001:10001",
    WorkingDir: resolve("/", DEFAULT_WORKING_DIR),
    HostConfig: {
      CapDrop: ["ALL"],
      CapAdd: rootAccess ? [...SANDBOX_ROOT_CAPABILITIES] : [],
      SecurityOpt: rootAccess ? [] : ["no-new-privileges:true"],
      Mounts: [
        {
          Type: "bind",
          Source: shared,
          Target: "/opt/openhands",
          ReadOnly: true,
        },
        {
          Type: "bind",
          Source: workspace,
          Target: resolve("/", DEFAULT_WORKING_DIR),
          ReadOnly: false,
        },
        {
          Type: "volume",
          Source: CI_ARTIFACTS_VOLUME,
          Target: CI_ARTIFACTS_MOUNT_POINT,
          ReadOnly: false,
        },
      ],
      Tmpfs: {
        "/opt/openhands/users":
          "rw,noexec,nosuid,nodev,size=64k,mode=0700,uid=0,gid=0",
      },
    },
  };
}
