import fs from "node:fs";
import path from "node:path";

interface CommandManifest {
  name: string;
  title: string;
  mode: string;
}

interface ExtensionManifest {
  name: string;
  title: string;
  icon: string;
  commands: CommandManifest[];
}

const rootDir = path.resolve(import.meta.dir, "..");
const distDir = path.join(rootDir, "dist");
const manifestPath = path.join(rootDir, "package.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as ExtensionManifest;

const iconPath = path.join(rootDir, "assets", manifest.icon);
if (!fs.existsSync(iconPath)) {
  throw new Error(`Missing extension icon at ${iconPath}`);
}

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

for (const command of manifest.commands) {
  const candidates = [
    path.join(rootDir, "src", `${command.name}.tsx`),
    path.join(rootDir, "src", `${command.name}.ts`),
  ];
  const entry = candidates.find((candidate) => fs.existsSync(candidate));
  if (!entry) {
    throw new Error(`Missing entry file for command "${command.name}"`);
  }

  const result = await Bun.build({
    entrypoints: [entry],
    outdir: distDir,
    target: "bun",
    format: "cjs",
    naming: `${command.name}.js`,
    external: ["@raycast/api", "react", "react/jsx-runtime", "react/jsx-dev-runtime"],
  });

  if (!result.success) {
    const details = result.logs.map((log) => String(log)).join("\n");
    throw new Error(`Failed to build command "${command.name}":\n${details}`);
  }
}

console.log(`Built ${manifest.commands.length} commands into ${path.relative(rootDir, distDir)}/`);
