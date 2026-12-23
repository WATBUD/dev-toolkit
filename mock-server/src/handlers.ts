import fs from "fs";
import path from "path";

// 新專案第一次啟動時自動產生的設定檔
const NEW_PROJECT_CONFIG = `// 專案設定（第一次啟動時自動產生，之後自己改）。存檔後 mock-server 會自動重啟。
export const apiExperimentConfig = {
  // 假資料總開關：true = mockPaths 裡的 API 回你指定的 mock.json；false = 全部轉給真正的後端。
  // 沒設 TARGET_URL 時沒有後端可問，true 會讓全部 API 都回 mock.json。
  useMockResponse: true,
  // 預設每支 API 都轉給真正的後端（TARGET_URL）；只有這裡列出的才走假資料。
  // 寫法 "/AppService/BankList"（不含 /api）；該 API 資料夾要有 handler（打過一次 upstream 就會自動產生）。
  mockPaths: [] as string[],
  // 側錄：每次打 upstream 都存成 <API 資料夾>/YYYY-MM-DD/HHmmss.json；要清舊的到 /__logs 頁面按「清除側錄」
  // 不側錄的 API（寫法同 mockPaths）
  recordingBlacklist: [] as string[],
};
`;

// 載入 src/mocks/<projectId>/_config.ts 拿到該 project 的設定；沒有就用範本建一份。
// 每個 project 的 config shape 由自己決定,這裡只負責動態載入。
export function loadProjectConfig(projectId: string): any {
  const configPath = path.join(__dirname, "mocks", projectId, "_config.ts");
  if (!fs.existsSync(configPath)) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, NEW_PROJECT_CONFIG);
    console.log(`[Bootstrap] 新專案 ${projectId}：已建立 src/mocks/${projectId}/_config.ts`);
  }
  const mod = require(configPath);
  if (!mod.apiExperimentConfig) {
    throw new Error(`[Config] ${configPath} 沒有 export apiExperimentConfig`);
  }
  return mod.apiExperimentConfig;
}

// 動態載入 src/mocks/<projectId>/<kebab>/<kebab>.ts，
// 把每個 module 裡所有 Array export 攤平成 handler 列表。
// 新增 endpoint 不用再回頭改這支檔案。
export function loadProjectHandlers(projectId: string): any[] {
  const projectDir = path.join(__dirname, "mocks", projectId);
  if (!fs.existsSync(projectDir)) {
    console.warn(`[Handlers] 找不到 project 目錄: ${projectDir}`);
    return [];
  }
  const handlers: any[] = [];
  for (const entry of fs.readdirSync(projectDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const handlerFile = path.join(projectDir, entry.name, `${entry.name}.ts`);
    if (!fs.existsSync(handlerFile)) continue;
    try {
      const mod = require(handlerFile);
      for (const value of Object.values(mod)) {
        if (Array.isArray(value)) handlers.push(...value);
      }
    } catch (err) {
      console.error(`[Handlers] 載入失敗 ${handlerFile}:`, (err as Error).message);
    }
  }
  console.log(`[Handlers] project=${projectId} 載入 ${handlers.length} 個 handler`);
  return handlers;
}
