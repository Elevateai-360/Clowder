/**
 * Where Excalidraw loads its fonts from: the app itself (vite.config.ts serves
 * them in dev and copies them into the build), never its default CDN, which the
 * packaged app's CSP blocks. Imported before Excalidraw so it's set in time.
 */
(window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = new URL("./excalidraw-assets/", window.location.href).href;

export {};
