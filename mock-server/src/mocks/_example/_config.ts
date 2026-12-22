// 範例專案設定。每個 project 自管設定，shape 不必跟其他 project 一致。
export const apiExperimentConfig = {
  // 假資料總開關（有設 TARGET_URL 時）：true = mockPaths 裡的 API 走假資料，預設回錄到的 last-real.json；
  //   false = 全部轉給真正的後端。
  // 沒設 TARGET_URL 時沒有後端可問，全部走假資料：true 回 last-real.json、false 回手做的 normal.json。
  useMockResponse: false,
  // 有設 TARGET_URL 時：預設每支 API 都轉給真正的後端，只有這裡列出的才走假資料。
  // 沒設 TARGET_URL 時：沒有後端可問，全部 API 走假資料。
  mockPaths: [] as string[],
  // 側錄：每次打 upstream 的回應都存成 <API 資料夾>/YYYY-MM-DD/HHmmss.json（請求資訊 + body）
  // 超過 N 天的日期資料夾自動刪掉；null = 全部保留
  recordingKeepDays: null as number | null,
  recordingBlacklist: [] as string[],
  user: {
    isAuthenticated: true, // 改成 false 可測登入失敗分支
  },
};
