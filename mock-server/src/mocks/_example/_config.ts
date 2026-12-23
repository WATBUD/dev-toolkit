// 範例專案設定。每個 project 自管設定，shape 不必跟其他 project 一致。
export const apiExperimentConfig = {
  // 假資料總開關：true = mockPaths 裡的 API 回你指定的 mock.json；false = 全部轉給真正的後端。
  // 這個範例專案沒設 TARGET_URL（沒有後端可問），所以 true 時全部 API 都回 mock.json。
  useMockResponse: true,
  // 有設 TARGET_URL 時才用得到：只有這裡列出的 API 走假資料，其他轉給真正的後端
  mockPaths: [] as string[],
  // 側錄：每次打 upstream 的回應都存成 <API 資料夾>/YYYY-MM-DD/HHmmss.json（請求資訊 + body）
  // 要清舊的側錄到 /__logs 頁面按「清除側錄」
  recordingBlacklist: [] as string[],
};
