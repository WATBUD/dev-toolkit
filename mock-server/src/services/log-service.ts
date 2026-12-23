import { format } from "util";

// 把 console 輸出留一份在記憶體，給 /__logs 網頁看（終端機照常印）。
// 所有 project 共用同一份；網頁可依 [projectId] 篩選。重啟就清空。

export type LogLevel = "log" | "info" | "warn" | "error";
export interface LogEntry {
  id: number;
  t: number; // ms
  level: LogLevel;
  project: string | null; // 行首的 [<專案 id>] 標籤
  text: string;
}

const MAX_ENTRIES = 3000;
const buffer: LogEntry[] = [];
const listeners = new Set<(e: LogEntry) => void>();
let seq = 0;
let installed = false;
let knownProjects = new Set<string>();

/** 只有這些 id 會被當成專案（[Handlers]、[HPM] 之類的標籤不算） */
export function setKnownProjects(ids: string[]): void {
  knownProjects = new Set(ids);
}

export function getKnownProjects(): string[] {
  return [...knownProjects];
}

const ANSI = /\x1b\[[0-9;]*m/g;

function push(level: LogLevel, args: unknown[]): void {
  const text = format(...args).replace(ANSI, "");
  const m = text.match(/^\[([\w-]+)\]/);
  const project = m && knownProjects.has(m[1]) ? m[1] : null;
  const e: LogEntry = { id: ++seq, t: Date.now(), level, project, text };
  buffer.push(e);
  if (buffer.length > MAX_ENTRIES) buffer.splice(0, buffer.length - MAX_ENTRIES);
  for (const fn of listeners) {
    try { fn(e); } catch { /* 單一連線出錯不影響其他人 */ }
  }
}

/** 在程式最開頭呼叫一次 */
export function installConsoleCapture(): void {
  if (installed) return;
  installed = true;
  for (const level of ["log", "info", "warn", "error"] as LogLevel[]) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
      push(level, args);
    };
  }
}

export function recentLogs(): LogEntry[] {
  return buffer.slice();
}

export function subscribeLogs(fn: (e: LogEntry) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function clearLogs(): void {
  buffer.length = 0;
}
