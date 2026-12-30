// Writes the hash of the application files into sw.js. Run it before each release:
// installed apps only look for new code when this version changes.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function shellVersion(worker) {
  const list = worker.match(/const SHELL_FILES = \[([^\]]*)\]/)[1];
  const hash = createHash("sha256");
  for (const [, file] of list.matchAll(/"([^"]+)"/g))
    hash.update(readFileSync(file === "./" ? "index.html" : file));
  return hash.digest("hex");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const worker = readFileSync("sw.js", "utf8");
  const version = shellVersion(worker);
  writeFileSync("sw.js", worker.replace(/(const SHELL_VERSION = ")[^"]*/, "$1" + version));
  console.log("SHELL_VERSION", version);
}
