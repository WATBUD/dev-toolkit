import fs from "fs";
import path from "path";

// 搜尋側錄檔的「回應」內容（response.body + response.headers），像 DevTools Network 的全域搜尋。
// 刻意不搜 request headers / payload：那裡有原始 token 和密碼，搜尋結果會把片段秀在頁面上。

const DAY_DIR = /^\d{4}-\d{2}-\d{2}$/;
const MAX_FILES_SCANNED = 3000;
const MAX_FILES_MATCHED = 200;
const MAX_MATCHES_PER_FILE = 30;
const SNIPPET = 60; // 命中位置前後各保留幾個字

export interface SearchMatch {
  path: (string | number)[]; // 從側錄檔根開始的路徑，例如 ["response","body","data","items",0,"name"]
  key: boolean;              // 命中的是 key 名稱（不是值）
  text: string;              // 片段
  at: [number, number];      // 片段裡命中的起訖
}
export interface SearchHit {
  project: string;
  file: string;              // <API 資料夾>/YYYY-MM-DD/HHmmss
  method: string;
  url: string;
  status: number;
  matches: SearchMatch[];
  more: boolean;             // 命中超過 MAX_MATCHES_PER_FILE
}
export interface SearchResult {
  hits: SearchHit[];
  scanned: number;
  truncated: boolean;        // 檔案太多沒掃完，或命中檔案太多
}

// 查詢有兩種：
//   一般文字 / 正規表示式：比對所有 key 名稱和值
//   key:value 或 key=value（非正規表示式模式）：找「這個欄位等於某個值」，例如 success:true、code=0、message:"OK"
//     key 要完全相同；value 是包含比對，加雙引號 = 完全相同；value 留空 = 只要有這個欄位就算
export type Query =
  | { kind: "text"; re: RegExp }
  | { kind: "kv"; key: string; value: string; exact: boolean; caseSensitive: boolean };

export function buildQuery(q: string, opts: { regex: boolean; caseSensitive: boolean }): Query {
  if (!opts.regex) {
    const kv = q.match(/^\s*([^\s:=]+)\s*[:=]\s*(.*?)\s*$/);
    if (kv) {
      const quoted = kv[2].length >= 2 && kv[2].startsWith('"') && kv[2].endsWith('"');
      return { kind: "kv", key: kv[1], value: quoted ? kv[2].slice(1, -1) : kv[2], exact: quoted, caseSensitive: opts.caseSensitive };
    }
  }
  const src = opts.regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return { kind: "text", re: new RegExp(src, opts.caseSensitive ? "g" : "gi") };
}

const short = (v: unknown) => {
  const t = typeof v === "string" ? JSON.stringify(v) : v !== null && typeof v === "object" ? JSON.stringify(v) : String(v);
  return t.length > 100 ? t.slice(0, 100) + "…" : t;
};

function snippet(s: string, start: number, end: number): { text: string; at: [number, number] } {
  const a = Math.max(0, start - SNIPPET);
  const b = Math.min(s.length, end + SNIPPET);
  const pre = a > 0 ? "…" : "";
  const text = pre + s.slice(a, b) + (b < s.length ? "…" : "");
  return { text, at: [pre.length + start - a, pre.length + end - a] };
}

function scan(v: unknown, p: (string | number)[], q: Query, out: SearchMatch[]): boolean {
  if (out.length > MAX_MATCHES_PER_FILE) return true;
  if (v !== null && typeof v === "object") {
    const entries: [string | number, unknown][] = Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.entries(v as object);
    for (const [k, x] of entries) {
      if (typeof k === "string") matchKey(k, x, p.concat([k]), q, out);
      if (scan(x, p.concat([k]), q, out)) return true;
    }
  } else if (q.kind === "text") {
    const s = v === null ? "null" : String(v);
    q.re.lastIndex = 0;
    const m = q.re.exec(s);
    if (m && m[0].length) out.push({ path: p, key: false, ...snippet(s, m.index, m.index + m[0].length) });
  }
  return out.length > MAX_MATCHES_PER_FILE;
}

// 命中 key 時，片段顯示「key: 值」，看得到這個欄位的值
function matchKey(k: string, x: unknown, p: (string | number)[], q: Query, out: SearchMatch[]): void {
  const val = short(x);
  if (q.kind === "text") {
    q.re.lastIndex = 0;
    const m = q.re.exec(k);
    if (m && m[0].length) out.push({ path: p, key: true, text: `${k}: ${val}`, at: [m.index, m.index + m[0].length] });
    return;
  }
  const norm = (t: string) => (q.caseSensitive ? t : t.toLowerCase());
  if (norm(k) !== norm(q.key)) return;
  if (q.value !== "") {
    if (x !== null && typeof x === "object") return; // 物件 / 陣列不比值
    const raw = x === null ? "null" : String(x);
    if (q.exact ? norm(raw) !== norm(q.value) : !norm(raw).includes(norm(q.value))) return;
  }
  out.push({ path: p, key: true, text: `${k}: ${val}`, at: [k.length + 2, k.length + 2 + val.length] });
}

/** projectDirs: [專案 id, 專案資料夾]；新的側錄先搜 */
export function searchRecordings(projectDirs: [string, string][], q: Query): SearchResult {
  const files: { project: string; file: string; abs: string; sortKey: string }[] = [];
  for (const [project, dir] of projectDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const api of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!api.isDirectory() || api.name.startsWith("_")) continue;
      const apiDir = path.join(dir, api.name);
      for (const day of fs.readdirSync(apiDir).filter((n) => DAY_DIR.test(n))) {
        for (const f of fs.readdirSync(path.join(apiDir, day))) {
          if (!f.endsWith(".json")) continue;
          const stem = f.slice(0, -5);
          files.push({ project, file: `${api.name}/${day}/${stem}`, abs: path.join(apiDir, day, f), sortKey: `${day}/${stem.padEnd(12, " ")}` });
        }
      }
    }
  }
  files.sort((a, b) => (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : 0));
  const hits: SearchHit[] = [];
  let scanned = 0, truncated = files.length > MAX_FILES_SCANNED;
  for (const f of files.slice(0, MAX_FILES_SCANNED)) {
    scanned++;
    let json: any;
    try { json = JSON.parse(fs.readFileSync(f.abs, "utf8")); } catch { continue; }
    const res = json?.response;
    if (!res) continue;
    const matches: SearchMatch[] = [];
    scan(res.headers ?? {}, ["response", "headers"], q, matches);
    scan(res.body, ["response", "body"], q, matches);
    if (!matches.length) continue;
    hits.push({
      project: f.project,
      file: f.file,
      method: String(json.request?.method || ""),
      url: String(json.request?.url || ""),
      status: Number(res.status) || 0,
      matches: matches.slice(0, MAX_MATCHES_PER_FILE),
      more: matches.length > MAX_MATCHES_PER_FILE,
    });
    if (hits.length >= MAX_FILES_MATCHED) { truncated = true; break; }
  }
  return { hits, scanned, truncated };
}
