import fs from "node:fs";
import os from "node:os";
import path from "node:path";

interface ExtensionManifest {
  name: string;
}

const rootDir = path.resolve(import.meta.dir, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8")) as ExtensionManifest;

const floeExtensionsDir = path.join(os.homedir(), "Library", "Application Support", "Floe", "Extensions");
const targetDir = path.join(floeExtensionsDir, manifest.name);

const useSymlink = process.argv.includes("--symlink");

fs.mkdirSync(floeExtensionsDir, { recursive: true });

// Remove existing symlink or previous installation cleanly without touching sibling extensions.
const existing = fs.lstatSync(targetDir, { throwIfNoEntry: false });
if (existing) {
  fs.rmSync(targetDir, { recursive: true, force: true });
}

if (useSymlink) {
  fs.symlinkSync(rootDir, targetDir, "dir");
  console.log(`Symlinked ${targetDir} -> ${rootDir}`);
} else {
  fs.mkdirSync(targetDir, { recursive: true });
  const copyEntries = ["package.json", "tsconfig.json", "README.md", "assets", "src"];
  for (const entry of copyEntries) {
    const from = path.join(rootDir, entry);
    if (!fs.existsSync(from)) continue;
    fs.cpSync(from, path.join(targetDir, entry), { recursive: true });
  }
  console.log(`Installed ${manifest.name} into ${targetDir}`);
}
