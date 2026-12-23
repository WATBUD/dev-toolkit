// 多專案設定。專案清單完全由環境變數決定（.env，不進版控），程式碼裡沒有任何專案代號。
//
// 每個專案一個編號（1～6），變數名稱後面接編號：
//   PROJECT_ID_<n>   對應 src/mocks/<id>/ 資料夾名；有值才會啟用（必填）
//   TARGET_URL_<n>   上游 API 網址；不填就純 mock，不做 shadow 錄製（選填）
//   PORT_<n> / WS_PORT_<n> / PROXY_PORT_<n>   主伺服器 / SignalR / 純代理（選填）
// 預設 port：1 號為 3200 / 8080 / 3201，之後每個編號往上 +10（2 號為 3210 / 8090 / 3211）。
//
// 一個專案都沒設時，使用版控內的範例專案（預設 id 為 `_example`，可用 EXAMPLE_PROJECT_ID 覆寫；
// 對應的 src/mocks/<id>/ 資料夾必須存在）。
export interface ProjectConfig {
  id: string;
  port: number; // 主伺服器
  wsPort: number; // SignalR / WebSocket
  proxyPort: number; // 純代理伺服器（可選）
  targetUrl?: string; // 上游 API，不填就純 mock，不做 shadow 錄製
}

const MAX_PROJECTS = 6;

// id 會拿來組檔案路徑，只允許安全字元，避免 ../ 之類的路徑跳脫。
const assertSafeId = (id: string, name: string): string => {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new Error(`[Config] ${name}="${id}" 只能包含英數、底線、連字號`);
  }
  return id;
};

const toPort = (raw: string | undefined, fallback: number, name: string): number => {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`[Config] ${name}="${raw}" 不是合法的 port`);
  }
  return n;
};

// 讀 <KEY>_<n>
function env(key: string, n: number): { name: string; value: string | undefined } {
  const name = `${key}_${n}`;
  return { name, value: process.env[name] };
}

function fromEnv(): ProjectConfig[] {
  const list: ProjectConfig[] = [];
  for (let n = 1; n <= MAX_PROJECTS; n++) {
    const idVar = env("PROJECT_ID", n);
    const id = idVar.value?.trim();
    if (!id) continue;
    const port = env("PORT", n);
    const wsPort = env("WS_PORT", n);
    const proxyPort = env("PROXY_PORT", n);
    const step = (n - 1) * 10;
    list.push({
      id: assertSafeId(id, idVar.name),
      port: toPort(port.value, 3200 + step, port.name),
      wsPort: toPort(wsPort.value, 8080 + step, wsPort.name),
      proxyPort: toPort(proxyPort.value, 3201 + step, proxyPort.name),
      targetUrl: env("TARGET_URL", n).value?.trim() || undefined,
    });
  }
  return list;
}

function validate(list: ProjectConfig[]): ProjectConfig[] {
  const ids = new Set<string>();
  const ports = new Map<number, string>();
  for (const p of list) {
    if (ids.has(p.id)) throw new Error(`[Config] 專案 id 重複: ${p.id}`);
    ids.add(p.id);
    for (const port of [p.port, p.wsPort, p.proxyPort]) {
      const owner = ports.get(port);
      if (owner) throw new Error(`[Config] port ${port} 被 ${owner} 與 ${p.id} 重複使用`);
      ports.set(port, p.id);
    }
  }
  return list;
}

const defaults: ProjectConfig[] = [
  {
    id: assertSafeId(process.env.EXAMPLE_PROJECT_ID?.trim() || "_example", "EXAMPLE_PROJECT_ID"),
    port: toPort(process.env.EXAMPLE_PORT, 3200, "EXAMPLE_PORT"),
    wsPort: toPort(process.env.EXAMPLE_WS_PORT, 8080, "EXAMPLE_WS_PORT"),
    proxyPort: toPort(process.env.EXAMPLE_PROXY_PORT, 3201, "EXAMPLE_PROXY_PORT"),
    targetUrl: process.env.EXAMPLE_TARGET_URL?.trim() || undefined,
  },
];

const fromEnvList = fromEnv();
export const projects: ProjectConfig[] = validate(fromEnvList.length ? fromEnvList : defaults);
