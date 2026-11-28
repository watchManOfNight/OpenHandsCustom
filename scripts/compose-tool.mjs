import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { deploymentDirectory } from "./deployment-paths.mjs";

const quiet = { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" };
function working(command, args) {
  try {
    execFileSync(command, args, quiet);
    return true;
  } catch {
    return false;
  }
}
export function composeCommand(root) {
  if (working("docker", ["compose", "version"])) return ["docker", "compose"];
  if (working("docker-compose", ["version"])) return ["docker-compose"];
  const tools = join(deploymentDirectory(root), "tools");
  const candidates = [
    "usr/libexec/docker/cli-plugins/docker-compose",
    "usr/lib/docker/cli-plugins/docker-compose",
  ].map((path) => join(tools, path));
  const installed = candidates.find((path) => existsSync(path));
  if (installed) return [installed];
  console.log(
    "Installing project-local Docker Compose from Ubuntu package metadata; system packages are unchanged.",
  );
  const metadata = execFileSync(
    "apt-cache",
    ["show", "--no-all-versions", "docker-compose-v2"],
    quiet,
  );
  const field = (name) =>
    metadata.match(new RegExp(`^${name}: (.+)$`, "m"))?.[1];
  const version = field("Version"),
    checksum = field("SHA256"),
    filename = field("Filename")?.split("/").at(-1);
  if (!version || !checksum || !filename)
    throw new Error(
      "Docker Compose v2 is required; install the Docker Compose plugin for this OS",
    );
  const downloads = join(tools, "downloads");
  mkdirSync(downloads, { recursive: true, mode: 0o700 });
  execFileSync("apt-get", ["download", `docker-compose-v2=${version}`], {
    cwd: downloads,
    stdio: "inherit",
  });
  const archive = join(downloads, filename);
  if (
    createHash("sha256").update(readFileSync(archive)).digest("hex") !==
    checksum
  )
    throw new Error("Compose package checksum mismatch");
  execFileSync("dpkg-deb", ["-x", archive, tools], { stdio: "inherit" });
  const binary = candidates.find((path) => existsSync(path));
  if (!binary || !working(binary, ["version"]))
    throw new Error("Project-local Compose could not start");
  return [binary];
}
