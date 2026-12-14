import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { buildCatSvg, stateById } from "./cat-studio/cat-icons.js";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

/**
 * Content-Security-Policy for the packaged app (the dev server needs inline
 * scripts and a websocket for hot reload, so it runs without one).
 * - no remote scripts, no inline scripts or handlers, no plugins
 * - the page itself can't reach the network: every request goes through the
 *   main process, which owns the keys
 * - 'unsafe-eval' only because the Data tab's SQL engine (alasql) compiles
 *   queries with new Function
 * - frames: the agent browser panel shows web pages in a sandboxed iframe
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src https: http:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

function contentSecurityPolicy(): Plugin {
  return {
    name: "clowder-csp",
    apply: "build",
    transformIndexHtml: () => [
      { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: CSP }, injectTo: "head-prepend" },
    ],
  };
}

/**
 * The boot splash's first frame: the mascot asleep, inlined into index.html
 * so it paints before any script runs (src/lib/boot.ts wakes it up).
 */
function bootCat(): Plugin {
  return {
    name: "clowder-boot-cat",
    transformIndexHtml: (html) =>
      html.replace("<!--boot-cat-->", `<div class="boot-layer">${buildCatSvg(stateById.sleeping, "bootsleep", { size: null })}</div>`),
  };
}

/**
 * Excalidraw's fonts, served from the app itself: by default it downloads them
 * from a CDN, which the CSP (and offline use) rules out. The page sets
 * window.EXCALIDRAW_ASSET_PATH to "./excalidraw-assets/". Xiaolai (13 MB, CJK)
 * is left out; those characters fall back to a system font.
 */
const EXCALIDRAW_FONTS = "node_modules/@excalidraw/excalidraw/dist/prod/fonts";
const SKIP_FONTS = new Set(["Xiaolai"]);
const FONT_TYPES: Record<string, string> = { ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf" };

function fontFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return SKIP_FONTS.has(name) ? [] : fontFiles(full);
    return FONT_TYPES[extname(name)] ? [full] : [];
  });
}

function excalidrawAssets(): Plugin {
  const root = new URL(`./${EXCALIDRAW_FONTS}/`, import.meta.url);
  return {
    name: "clowder-excalidraw-assets",
    configureServer(server) {
      server.middlewares.use("/excalidraw-assets/fonts/", (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? "").split("?")[0]!).replace(/^\/+/, "");
        if (!rel || rel.includes("..") || SKIP_FONTS.has(rel.split("/")[0]!) || !FONT_TYPES[extname(rel)]) return next();
        try {
          res.setHeader("Content-Type", FONT_TYPES[extname(rel)]!);
          res.end(readFileSync(new URL(rel, root)));
        } catch {
          next();
        }
      });
    },
    generateBundle() {
      const dir = EXCALIDRAW_FONTS;
      for (const file of fontFiles(dir)) {
        const rel = relative(dir, file).split("\\").join("/");
        this.emitFile({ type: "asset", fileName: `excalidraw-assets/fonts/${rel}`, source: readFileSync(file) });
      }
    },
  };
}

export default defineConfig({
  // the app shows its own version (Settings → Updates, the update modal)
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    // alasql's bundled parser ends with `require.main === module` (its CLI
    // entry); in the built page `module` exists but `require` doesn't, so the
    // Data tab threw "require is not defined" in packaged builds
    "require.main": "undefined",
  },
  // relative asset paths so the built bundle also loads from file:// in Electron
  base: "./",
  plugins: [react(), tailwindcss(), contentSecurityPolicy(), excalidrawAssets(), bootCat()],
  build: {
    // Electron 38 runs a current Chromium, so no syntax lowering is needed.
    // With no transpile and no esbuild minify, Vite skips esbuild's chunk pass,
    // which sends chunks over 1 MB through a temp file that some Windows
    // setups (antivirus scanning) refuse to delete, failing the build.
    // The bundle loads from local disk, so unminified costs nothing noticeable.
    target: "esnext",
    minify: false,
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      output: {
        // Whole-package vendor chunks only: splitting one package across chunks
        // (the Anthropic SDK's modules import each other) breaks init order.
        manualChunks(id) {
          if (id.includes("node_modules/@anthropic-ai")) return "vendor-anthropic";
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "vendor-react";
          if (id.includes("node_modules/lucide-react")) return "vendor-icons";
          return undefined;
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5211,
    strictPort: true,
  },
  preview: {
    host: "127.0.0.1",
    port: 5212,
    strictPort: true,
  },
});
