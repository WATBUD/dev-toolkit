import path from 'path';
import fs from 'fs';
import { urlToFolderName, stripQuery } from '../utils/path-utils';

// 側錄：每次 API 回應都存成一個新檔
//   <API 資料夾>/YYYY-MM-DD/HHmmss.json   （本機時間；同一秒有第二筆時加 -2、-3…）
// 檔案內容 = 請求（method / url / headers / payload）+ 回應 body（見 RecordingFile）。mock 模式在 _config.ts 的 scenarios
// 填 "2026-12-22/153012" 就會回這個檔的 body。
// <API 資料夾>/mock.json 是你指定的假資料（useMockResponse=true 時 handler 回它），側錄不會覆蓋它；
// 只有它還不存在或還是空的占位 {} 時，才用第一筆成功（HTTP < 400）的回應當初始內容。
// 要換內容：直接改 mock.json，或在 /__logs 點開側錄檔按「設為 mock」。

export const RECORDING_MARK = '__recording';

export interface RecordingRequest {
  url?: string; // 含 query 的原始 URL
  headers?: Record<string, unknown>;
  body?: unknown;
}

// header 裡的 token / cookie 只留長度（終端機 / log 頁面顯示用；側錄檔存原樣）
const SECRET_HEADER = /authorization|cookie|token|secret|session|api-?key|signature|password/i;
export function maskHeaders(h: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(h)) {
    out[k] = SECRET_HEADER.test(k) && v ? `***（${String(v).length} 字）` : v;
  }
  return out;
}

export interface RecordingFile {
  [RECORDING_MARK]: 1;
  recordedAt: string; // ISO
  request: { method: string; url: string; headers?: Record<string, unknown>; payload?: unknown };
  response: { status: number; contentType?: string; headers?: Record<string, unknown> };
  body: unknown;
}

/** 讀檔時用：側錄檔回 body，一般 mock json 原樣回 */
export function unwrapRecording(json: any): any {
  return json && typeof json === 'object' && json[RECORDING_MARK] === 1 && 'body' in json ? json.body : json;
}

// 請求 body 裡的密碼 / token 之類換成 ***（給終端機 / log 頁面顯示用；側錄檔存原樣）
const SECRET_KEY = /pass|pwd|token|secret|captcha|^otp$|^pin$/i;
export function redact(v: unknown, depth = 0): unknown {
  if (depth > 8 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => redact(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    out[k] = SECRET_KEY.test(k) && x !== null && x !== '' ? '***' : redact(x, depth + 1);
  }
  return out;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const DAY_DIR = /^\d{4}-\d{2}-\d{2}$/;

export class RecordingService {
  private mocksDir: string;

  constructor(baseDir: string, private config: any) {
    this.mocksDir = baseDir;
    this.ensureDir(this.mocksDir);
  }

  private ensureDir(dir: string): void {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  private folderOf(urlPath: string): string {
    return urlToFolderName(urlPath) || 'root';
  }

  private dirFor(urlPath: string): string {
    return path.join(this.mocksDir, this.folderOf(urlPath));
  }

  // 黑名單比對:大小寫不分,三種寫法都吃 ——
  //   "/api/AppService/Content"、"/AppService/Content"（沒帶 /api）、"apiAppServiceContent"
  private isBlacklisted(urlPath: string): boolean {
    const list = this.config.recordingBlacklist;
    if (!list || list.length === 0) return false;
    const cleaned = stripQuery(urlPath).toLowerCase();
    const folder = this.folderOf(urlPath).toLowerCase();
    return list.some((entry: string) => {
      const e = entry.trim().toLowerCase();
      if (!e) return false;
      const eFolder = urlToFolderName(e).toLowerCase();
      if (!eFolder) return false;
      // endsWith 讓沒帶 /api 前綴的舊寫法繼續有效。
      return e === cleaned || folder === eFolder || folder.endsWith(eFolder);
    });
  }

  /** 寫一筆側錄；回傳 <API 資料夾>/<日期>/<名稱>（不含 .json，例：apiExampleLogin/2026-12-22/153012），失敗回 null。
   *  填進 _config.ts scenarios 的是 API 資料夾之後那段（2026-12-22/153012） */
  public save(
    method: string,
    urlPath: string,
    status: number,
    body: any,
    contentType?: string,
    request: RecordingRequest = {},
    responseHeaders?: Record<string, unknown>,
  ): string | null {
    if (this.isBlacklisted(urlPath)) {
      console.log(`[Recording] 黑名單命中,不錄製: ${method} ${urlPath}`);
      return null;
    }
    try {
      const apiDir = this.dirFor(urlPath);
      const now = new Date();
      const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      const dayDir = path.join(apiDir, day);
      this.ensureDir(dayDir);
      const stem = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      let name = stem;
      for (let i = 2; fs.existsSync(path.join(dayDir, `${name}.json`)); i++) name = `${stem}-${i}`;

      const file: RecordingFile = {
        [RECORDING_MARK]: 1,
        recordedAt: now.toISOString(),
        request: {
          method: method.toUpperCase(),
          url: request.url || urlPath,
          // 請求 headers / payload 原樣保存（含 Authorization、Cookie、密碼欄位），給後端當證據。
          // 這些檔案等同登入憑證：只在本機，不進 git，不要外流。終端機和 /__logs 頁面仍只顯示遮掉的版本。
          ...(request.headers ? { headers: { ...request.headers } } : {}),
          ...(request.body !== undefined && request.body !== null && !(typeof request.body === 'object' && Object.keys(request.body as object).length === 0)
            ? { payload: request.body }
            : {}),
        },
        // 後端回應的 headers（x-trace-id 之類是給後端查 log 的關鍵）原樣保存
        response: { status, ...(contentType ? { contentType } : {}), ...(responseHeaders ? { headers: { ...responseHeaders } } : {}) },
        body,
      };
      fs.writeFileSync(path.join(dayDir, `${name}.json`), JSON.stringify(file, null, 2));
      if (status < 400 && this.isEmptyMock(path.join(apiDir, 'mock.json'))) {
        fs.writeFileSync(path.join(apiDir, 'mock.json'), JSON.stringify(body, null, 2));
      }
      return `${this.folderOf(urlPath)}/${day}/${name}`;
    } catch (err) {
      console.error(`[Recording] 儲存失敗 ${method} ${urlPath}:`, err);
      return null;
    }
  }

  // mock.json 不存在或還是占位的 {} → 可以用側錄填初始內容
  private isEmptyMock(file: string): boolean {
    if (!fs.existsSync(file)) return true;
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf-8'));
      return v === null || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);
    } catch {
      return false; // 格式壞掉的不要動，留給人修
    }
  }

  // Fallback when no MSW handler matched: serve <folder>/mock.json if it exists.
  public getActiveResponse(_method: string, urlPath: string): any | null {
    const filePath = path.join(this.dirFor(urlPath), 'mock.json');
    if (!fs.existsSync(filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    } catch (err) {
      console.error(`[Recording] 讀取失敗 ${filePath}:`, err);
      return null;
    }
  }

  // GET /__recordings：每個 API 的側錄數量與最新一筆（填進 scenarios 用的名稱）
  public listPaths(): Array<{ folder: string; count: number; newest: string | null; hasMock: boolean }> {
    if (!fs.existsSync(this.mocksDir)) return [];
    const items: Array<{ folder: string; count: number; newest: string | null; hasMock: boolean }> = [];
    for (const entry of fs.readdirSync(this.mocksDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('_')) continue;
      const apiDir = path.join(this.mocksDir, entry.name);
      const names: string[] = [];
      for (const day of fs.readdirSync(apiDir).filter((n) => DAY_DIR.test(n))) {
        for (const f of fs.readdirSync(path.join(apiDir, day))) {
          if (f.endsWith('.json')) names.push(`${day}/${f.slice(0, -5)}`);
        }
      }
      const hasMock = fs.existsSync(path.join(apiDir, 'mock.json'));
      if (!names.length && !hasMock) continue;
      names.sort();
      items.push({ folder: entry.name, count: names.length, newest: names[names.length - 1] ?? null, hasMock });
    }
    return items;
  }
}

/**
 * 清除側錄：保留最近 keepDays 天（含今天），更早的日期資料夾整個刪掉；keepDays=0 = 全部刪。
 * dryRun=true 只算會刪幾個，不動檔案。給 /__logs 頁面的「清除側錄」用。
 */
export function cleanupRecordings(projectDir: string, keepDays: number, dryRun: boolean): { days: number; files: number } {
  const result = { days: 0, files: 0 };
  if (!fs.existsSync(projectDir)) return result;
  const cutoff = new Date();
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - Math.max(keepDays - 1, 0));
  const deleteAll = keepDays <= 0;
  for (const api of fs.readdirSync(projectDir, { withFileTypes: true })) {
    if (!api.isDirectory() || api.name.startsWith('_')) continue;
    const apiDir = path.join(projectDir, api.name);
    for (const day of fs.readdirSync(apiDir).filter((n) => DAY_DIR.test(n))) {
      const [y, m, d] = day.split('-').map(Number);
      const date = new Date(y, m - 1, d);
      if (Number.isNaN(date.getTime()) || (!deleteAll && date >= cutoff)) continue;
      const dayDir = path.join(apiDir, day);
      result.days++;
      result.files += fs.readdirSync(dayDir).filter((f) => f.endsWith('.json')).length;
      if (!dryRun) fs.rmSync(dayDir, { recursive: true, force: true });
    }
  }
  return result;
}
