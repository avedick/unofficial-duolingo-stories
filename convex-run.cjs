const { spawnSync } = require("node:child_process");
const path = require("node:path");

const identity = process.env.CONVEX_IDENTITY;
const fn = process.env.CONVEX_FUNCTION;
const args = process.env.CONVEX_ARGS || "{}";

if (!identity || !fn) {
  console.error("Не заданы CONVEX_IDENTITY или CONVEX_FUNCTION");
  process.exit(1);
}

const cli = path.resolve("node_modules/convex/bin/main.js");

const result = spawnSync(
  process.execPath,
  [cli, "run", "--identity", identity, fn, args],
  { stdio: "inherit", shell: false }
);

process.exit(result.status ?? 1);
