import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { relative, resolve } from "node:path";
import ts from "typescript";

const root = resolve(import.meta.dirname, "..");

const DIRS = {
  shared: resolve(root, "shared"),
  drivers: resolve(root, "drivers"),
  backend: resolve(root, "backend"),
  frontend: resolve(root, "frontend"),
} as const;

async function walk(dir: string, out: string[] = []): Promise<string[]> {
  if (!existsSync(dir)) return out;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

function isInside(parent: string, target: string): boolean {
  const rel = relative(parent, target);
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith("/");
}

function collectSpecifiers(file: string, content: string): string[] {
  const source = ts.createSourceFile(
    file,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const specifiers: string[] = [];
  function visit(node: ts.Node): void {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      specifiers.push(node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return specifiers;
}

interface BoundaryRule {
  sourceDir: string;
  forbiddenDirs: Array<{ name: string; dir: string; prefixes: string[] }>;
}

const rules: BoundaryRule[] = [
  {
    // shared/ is the dependency leaf: must never reach into frontend/, backend/, or drivers/.
    sourceDir: DIRS.shared,
    forbiddenDirs: [
      { name: "frontend", dir: DIRS.frontend, prefixes: ["src/", "frontend/"] },
      { name: "backend", dir: DIRS.backend, prefixes: ["@risuai/backend/"] },
      { name: "drivers", dir: DIRS.drivers, prefixes: ["@risuai/drivers/"] },
    ],
  },
  {
    // drivers/ implement shared contracts only: must never depend on frontend/ or backend/.
    sourceDir: DIRS.drivers,
    forbiddenDirs: [
      { name: "frontend", dir: DIRS.frontend, prefixes: ["src/", "frontend/"] },
      { name: "backend", dir: DIRS.backend, prefixes: ["@risuai/backend/"] },
    ],
  },
  {
    // frontend/ talks only through the API boundary: must never import drivers/ or Node runtime directly.
    sourceDir: DIRS.frontend,
    forbiddenDirs: [
      { name: "drivers", dir: DIRS.drivers, prefixes: ["@risuai/drivers/"] },
      {
        name: "backend/runtimes/node",
        dir: resolve(DIRS.backend, "runtimes/node"),
        prefixes: ["@risuai/backend/runtimes/node/"],
      },
    ],
  },
];

const offenders: string[] = [];

for (const rule of rules) {
  const files = await walk(rule.sourceDir);
  for (const file of files) {
    const content = await readFile(file, "utf8");
    for (const specifier of collectSpecifiers(file, content)) {
      let matched = false;
      for (const forbidden of rule.forbiddenDirs) {
        if (
          forbidden.prefixes.some(
            (prefix) =>
              specifier === prefix.replace(/\/$/, "") ||
              specifier.startsWith(prefix),
          )
        ) {
          offenders.push(
            `${relative(root, file)} -> ${specifier} (forbidden: ${forbidden.name})`,
          );
          matched = true;
          break;
        }
      }
      if (matched || !specifier.startsWith(".")) continue;
      const target = resolve(file, "..", specifier.split("?")[0]);
      for (const forbidden of rule.forbiddenDirs) {
        if (isInside(forbidden.dir, target)) {
          offenders.push(
            `${relative(root, file)} -> ${specifier} (forbidden: ${forbidden.name})`,
          );
          break;
        }
      }
    }
  }
}

if (offenders.length > 0) {
  console.error("Package boundary violations detected:");
  for (const offender of offenders) {
    console.error(`  - ${offender}`);
  }
  process.exit(1);
}

console.log(
  "Package boundary check passed (shared / drivers / backend / frontend).",
);
