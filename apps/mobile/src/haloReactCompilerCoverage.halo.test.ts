import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const mobileRoot = NodePath.resolve(__dirname, "..");
const requireFromMobile = NodeModule.createRequire(NodePath.join(mobileRoot, "package.json"));
const babel: {
  transformFileSync: (file: string, options: Record<string, unknown>) => unknown;
} = requireFromMobile("@babel/core");

interface AstNode {
  readonly type: string;
  readonly [key: string]: unknown;
}

const isAstNode = (value: unknown): value is AstNode =>
  typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";

function walkAst(
  value: unknown,
  visit: (node: AstNode, ancestors: readonly AstNode[]) => void,
  ancestors: readonly AstNode[] = [],
) {
  if (typeof value !== "object" || value === null) return;
  const node = isAstNode(value) ? value : null;
  if (node) visit(node, ancestors);
  const childAncestors = node ? [...ancestors, node] : ancestors;
  for (const child of Object.values(value)) walkAst(child, visit, childAncestors);
}

// Same Babel config and iOS release flags as reactCompilerCoverage.test.ts.
function compileLikeMetro(file: string): AstNode {
  const babelConfig = requireFromMobile("./babel.config.js")({ cache: () => {} });
  const presets = babelConfig.presets.map(([name, options]: [string, object]) =>
    name === "babel-preset-expo" ? [requireFromMobile.resolve(name), options] : [name, options],
  );
  const result = babel.transformFileSync(NodePath.join(mobileRoot, file), {
    babelrc: false,
    configFile: false,
    cwd: mobileRoot,
    plugins: babelConfig.plugins,
    presets,
    caller: {
      name: "metro",
      bundler: "metro",
      platform: "ios",
      isDev: false,
      isServer: false,
      isNodeModule: false,
      supportsStaticESM: true,
      supportsReactCompiler: true,
    },
    code: false,
    ast: true,
  });
  if (typeof result !== "object" || result === null || !("ast" in result) || !isAstNode(result.ast))
    throw new Error(`No AST for ${file}`);
  return result.ast;
}

const isNamed = (value: unknown, name: string) =>
  isAstNode(value) && value.type === "Identifier" && value.name === name;

// The compiled function opens its cache with `var $ = _c(n)`.
function allocatesCompilerCache(ast: AstNode, functionName: string): boolean {
  let allocates = false;
  walkAst(ast, (node, ancestors) => {
    if (node.type !== "VariableDeclarator" || !isNamed(node.id, "$")) return;
    if (!isAstNode(node.init) || node.init.type !== "CallExpression") return;
    const owner = ancestors.findLast((ancestor) => ancestor.type === "FunctionDeclaration");
    if (owner && isNamed(owner.id, functionName)) allocates = true;
  });
  return allocates;
}

// For each call to `callee`, whether it runs only on the cache-miss branch of
// an `if ($[n] !== dep)` block rather than on every render.
function cachedCalls(ast: AstNode, callee: string): boolean[] {
  const cached: boolean[] = [];
  walkAst(ast, (node, ancestors) => {
    if (node.type !== "CallExpression" || !isNamed(node.callee, callee)) return;
    cached.push(
      ancestors.some(
        (ancestor, index) =>
          ancestor.type === "IfStatement" &&
          ancestors[index + 1] === ancestor.consequent &&
          JSON.stringify(ancestor.test).includes('"name":"$"'),
      ),
    );
  });
  return cached;
}

describe("Halo React Compiler coverage", () => {
  // An uncached style set re-renders every mounted feed row on each streamed update.
  it("caches the chat text styles", () => {
    const feed = compileLikeMetro("src/features/threads/ThreadFeed.tsx");
    const halo = compileLikeMetro("src/features/threads/ThreadFeed.halo.tsx");
    expect(allocatesCompilerCache(feed, "useMarkdownStyles")).toBe(true);
    expect(allocatesCompilerCache(halo, "useHaloMarkdownStyles")).toBe(true);
    expect(cachedCalls(halo, "withHaloMarkdownStyles")).toEqual([true]);
  });
});
