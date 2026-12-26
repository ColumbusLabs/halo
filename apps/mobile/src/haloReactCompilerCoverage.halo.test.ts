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

// Names of functions called directly inside `ownerName`.
function callsInside(ast: AstNode, ownerName: string): Set<string> {
  const names = new Set<string>();
  walkAst(ast, (node, ancestors) => {
    if (
      node.type !== "CallExpression" ||
      !isAstNode(node.callee) ||
      node.callee.type !== "Identifier"
    )
      return;
    const owner = ancestors.findLast((ancestor) => ancestor.type === "FunctionDeclaration");
    if (owner && isNamed(owner.id, ownerName) && typeof node.callee.name === "string") {
      names.add(node.callee.name);
    }
  });
  return names;
}

describe("Halo React Compiler coverage", () => {
  // Rebuilt options change the new-task context on every provider render and re-render every consumer.
  it("caches the new-task model options", () => {
    const flow = compileLikeMetro("src/features/threads/new-task-flow-provider.tsx");
    expect(allocatesCompilerCache(flow, "NewTaskFlowProvider")).toBe(true);
    expect(cachedCalls(flow, "buildModelOptions")).toEqual([true]);
  });

  // An uncached style set re-renders every mounted feed row on each streamed update.
  it("caches the chat text styles", () => {
    const feed = compileLikeMetro("src/features/threads/ThreadFeed.tsx");
    const halo = compileLikeMetro("src/features/threads/ThreadFeed.halo.tsx");
    expect(allocatesCompilerCache(feed, "useMarkdownStyles")).toBe(true);
    expect(allocatesCompilerCache(halo, "useHaloMarkdownStyles")).toBe(true);
    expect(cachedCalls(halo, "withHaloMarkdownStyles")).toEqual([true]);
  });

  it("isolates keyboard/project subscriptions out of HaloChatsScreen and caches drawer & reveal hooks", () => {
    const chats = compileLikeMetro("src/features/chats/HaloChatsScreen.tsx");
    const sidebar = compileLikeMetro("src/features/threads/ThreadNavigationSidebar.halo.tsx");
    const history = compileLikeMetro("src/features/threads/use-drawer-history.ts");
    const paced = compileLikeMetro("src/native/PacedEnrichedMarkdown.halo.tsx");
    expect(allocatesCompilerCache(chats, "HaloChatsScreen")).toBe(true);
    expect(allocatesCompilerCache(chats, "HaloChatsBottomBar")).toBe(true);
    const chatsScreenCalls = callsInside(chats, "HaloChatsScreen");
    expect(chatsScreenCalls.has("useKeyboardState")).toBe(false);
    expect(chatsScreenCalls.has("useProjects")).toBe(false);
    expect(callsInside(chats, "HaloChatsBottomBar").has("useKeyboardState")).toBe(true);

    expect(allocatesCompilerCache(sidebar, "useHaloThreadNavigationDrawer")).toBe(true);
    expect(cachedCalls(sidebar, "sortHomeProjectScopes")).toEqual([true]);
    expect(cachedCalls(sidebar, "drawerProjectItems")).toEqual([true]);
    expect(cachedCalls(sidebar, "chronologicalDrawerItems")).toEqual([true]);
    expect(allocatesCompilerCache(history, "useDrawerHistory")).toBe(true);
    const reveal = compileLikeMetro("src/native/useMarkdownReveal.halo.ts");
    expect(allocatesCompilerCache(reveal, "useJsMarkdownReveal")).toBe(true);
    expect(allocatesCompilerCache(reveal, "useNativeMarkdownReveal")).toBe(true);
    expect(allocatesCompilerCache(paced, "NativePacedEnrichedMarkdown")).toBe(true);
    expect(allocatesCompilerCache(paced, "JsPacedEnrichedMarkdown")).toBe(true);
  });
});
