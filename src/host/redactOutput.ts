/// <reference types="node" />
/**
 * Keys out of what the host writes and sends: every console.* line goes through redact (src/lib/redact.ts) once,
 * here, and an error a page request ends in reaches the page with its text redacted.
 */
import { format } from "node:util";
import type { IpcMain } from "electron";
import { redact } from "../lib/redact";

const METHODS = ["log", "info", "warn", "error", "debug"] as const;
let installed = false;

/** Route console.log/info/warn/error/debug through redact. Safe to call twice. */
export function redactConsole(target: Console = console): void {
  if (installed && target === console) return;
  if (target === console) installed = true;
  for (const m of METHODS) {
    const original = target[m].bind(target);
    // one formatted line, as console would print it, then masked
    target[m] = (...args: unknown[]) => original(redact(format(...args)));
  }
}

/** An Error (or anything thrown) with its message and stack redacted, for sending to the page. */
export function redactedError(error: unknown): Error {
  if (!(error instanceof Error)) return new Error(redact(String(error)));
  const out = new Error(redact(error.message));
  out.name = error.name;
  if (error.stack) out.stack = redact(error.stack);
  return out;
}

/** The same ipcMain, except that a handler's error reaches the page redacted. */
export function redactingIpc(ipc: IpcMain): IpcMain {
  return new Proxy(ipc, {
    get(target, prop, receiver) {
      if (prop !== "handle" && prop !== "handleOnce") return Reflect.get(target, prop, receiver);
      const handle = Reflect.get(target, prop, receiver) as IpcMain["handle"];
      return (channel: string, listener: Parameters<IpcMain["handle"]>[1]) =>
        handle.call(target, channel, async (event, ...args) => {
          try {
            return await listener(event, ...args);
          } catch (error) {
            throw redactedError(error);
          }
        });
    },
  });
}
