import { buildXtermSource } from "./scripts/build-xterm.ts";
import { compressedAssets } from "./scripts/compressed-assets.ts";
import { serviceWorkerBuild } from "./scripts/service-worker-build.ts";
import { defineConfig, normalizePath, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const xtermSource = normalizePath(buildXtermSource(fileURLToPath(new URL(".", import.meta.url))));

const approvedCompanyRevision = process.env["OVIS_COMPANY_REVISION"];
const companyGit = approvedCompanyRevision !== undefined;
const nullFile = process.platform === "win32" ? "NUL" : "/dev/null";
const gitEnv = companyGit ? {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_"))),
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: nullFile, GIT_ATTR_NOSYSTEM: "1",
  GIT_ALLOW_PROTOCOL: ":", GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0",
} : undefined;
const gitArgs = companyGit ? [
  "-c", "protocol.allow=never", "-c", "core.fsmonitor=false", "-c", `core.hooksPath=${nullFile}`,
  "-c", `core.attributesFile=${nullFile}`,
] : [];
let revision: string | null = null;
try {
  revision = execFileSync(companyGit ? process.env["OVIS_COMPANY_GIT"] ?? "git" : "git", [...gitArgs, "rev-parse", "HEAD"], {
    env: gitEnv, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"],
  }).trim();
} catch { /* non-Git build */ }

if (approvedCompanyRevision !== undefined && (!/^[a-f0-9]{40}$/.test(approvedCompanyRevision) || revision !== approvedCompanyRevision)) {
  throw new Error("Company build revision does not match Git HEAD");
}

// agentSvgMarks.ts carries LobeHub Icons paths (MIT): their notice ships with every built client
const thirdPartyNotices: Plugin = {
  name: "third-party-notices",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "THIRD_PARTY_NOTICES.md", source: readFileSync("THIRD_PARTY_NOTICES.md", "utf8") });
  },
};

// The artifact identifies its source revision. The company installer records completion separately.
// The commit this client was built from is read by the managed bridge (server/update-api.ts):
// a checkout rebuilt under a running server serves this build before the server runs it
const buildRevision: Plugin = {
  name: "build-revision",
  generateBundle() {
    if (revision !== null) this.emitFile({ type: "asset", fileName: "build.json", source: `${JSON.stringify({ revision, ...(approvedCompanyRevision !== undefined ? { company: true } : {}) })}\n` });
  },
};

export default defineConfig({
  plugins: [react(), thirdPartyNotices, buildRevision, compressedAssets(), serviceWorkerBuild()],
  define: {
    __APP_REVISION__: JSON.stringify(revision),
    __APP_VERSION__: JSON.stringify((JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version),
    // test hooks (src/lib/crashProbe.ts): on only in the browser lane's demo build (scripts/demo-build.ts)
    __HERDR_TEST_HOOKS__: JSON.stringify(process.env["HERDR_TEST_HOOKS"] === "1"),
  },
  server: {
    port: 5173,
    proxy: {
      // not the string shorthand: Vite gives that changeOrigin, and the server's same-origin check
      // compares the browser's Origin (:5173) with the Host it was sent, which must stay :5173
      "/api": { target: "http://localhost:7317", changeOrigin: false },
      "/ws": { target: "ws://localhost:7317", ws: true },
    },
  },
  // Keep Vite 6's syntax targets when changing the bundler, including installed mobile clients.
  build: { outDir: "dist", target: ["es2020", "edge88", "firefox78", "chrome87", "safari14"] },
  // The Bun patch targets xterm's readable source, not its minified distribution. Build that
  // source so dev, production and the website use the same reviewed IME backport.
  resolve: { alias: [
    { find: /^@xterm\/xterm$/, replacement: `${xtermSource}/browser/public/Terminal.js` },
    { find: /^browser\//, replacement: `${xtermSource}/browser/` },
    { find: /^common\//, replacement: `${xtermSource}/common/` },
    { find: "@shared", replacement: new URL("./shared", import.meta.url).pathname },
  ] },
});
