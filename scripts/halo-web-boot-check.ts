// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- standalone script with no Effect runtime: serves files and prints the result
// Opens a production web client in headless Chromium and fails if it shows "Halo failed to
// start". The release runs it before publishing because upstream's packaged-app launch check
// shares the Electron profile of the Halo running on the Mac. No server answers here, so a
// client that gets past startup stops at its own connection error, which counts as a pass.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { chromium } from "playwright-core";

const TIMEOUT_MS = 30_000;
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
};

const { values } = NodeUtil.parseArgs({ options: { "client-dir": { type: "string" } } });
if (!values["client-dir"]) throw new Error("Usage: halo-web-boot-check.ts --client-dir <dir>");
const root = NodePath.resolve(values["client-dir"]);

const server = NodeHttp.createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://local").pathname);
  const file = NodePath.join(root, pathname === "/" ? "index.html" : pathname);
  if (!file.startsWith(root) || !NodeFS.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    "content-type": TYPES[NodePath.extname(file)] ?? "application/octet-stream",
  });
  NodeFS.createReadStream(file).pipe(response);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("The file server has no port.");

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  await page.goto(`http://127.0.0.1:${address.port}/`, { timeout: TIMEOUT_MS });
  const outcome = await page
    .waitForFunction(
      () =>
        document.getElementById("boot-error")
          ? "failed"
          : document.getElementById("boot-shell")
            ? null
            : "started",
      undefined,
      { timeout: TIMEOUT_MS },
    )
    .then((handle) => handle.jsonValue());
  if (outcome === "failed") {
    console.error("The web client showed its startup failure screen.");
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("Web boot check passed: the production client got past startup.");
  }
} finally {
  await browser.close();
  server.close();
}
