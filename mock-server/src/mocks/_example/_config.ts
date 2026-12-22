// 範例專案設定。每個 project 自管設定，shape 不必跟其他 project 一致。
export const apiExperimentConfig = {
  // 走假資料的 handler 要回錄到的 latest.json（true）還是手做的 normal.json（false）
  useLatestResponse: false,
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
