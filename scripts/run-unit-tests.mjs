import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliArgs = process.argv.slice(2);
const onlyOriginal = cliArgs.includes("--original");
const onlyOffline = cliArgs.includes("--offline");
const passthroughArgs = cliArgs.filter(
  (arg) => arg !== "--original" && arg !== "--offline",
);

function collectTests(dirPath, results = []) {
  if (!fs.existsSync(dirPath)) return results;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      collectTests(fullPath, results);
    } else if (entry.isFile() && /\.test\.tsx?$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

const offlinePrefix = path.join(rootDir, "src", "lib", "offline") + path.sep;
let files = [
  ...collectTests(path.join(rootDir, "src")),
  ...collectTests(path.join(rootDir, "scripts")),
].sort();

if (onlyOffline) {
  files = files.filter((f) => f.startsWith(offlinePrefix));
} else if (onlyOriginal) {
  files = files.filter((f) => !f.startsWith(offlinePrefix));
}

if (files.length === 0) {
  console.error("No unit test files matched.");
  process.exit(1);
}

const tsxCli = path.join(rootDir, "node_modules", "tsx", "dist", "cli.mjs");
const result = spawnSync(
  process.execPath,
  [tsxCli, "--test", ...passthroughArgs, ...files],
  {
    cwd: rootDir,
    stdio: "inherit",
  },
);

if (result.error) {
  console.error(result.error);
  process.exit(1);
}

process.exit(result.status ?? 1);
