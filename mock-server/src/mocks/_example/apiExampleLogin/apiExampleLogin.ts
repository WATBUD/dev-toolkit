import { http, HttpResponse } from 'msw'
import mockResponse from './mock.json';
import { apiExperimentConfig } from '../_config';

// POST /api/Example/Login：回 mock.json（登入成功）。要測失敗就把 unauthenticated.json 的內容貼進 mock.json。
// 這裡不驗證帳密；token 是假字串，不是真的 JWT。
export const apiExampleLoginHandler = [
  http.post('/Example/Login', async () => {
    if (apiExperimentConfig.useMockResponse) {
      return HttpResponse.json(mockResponse);
    }
  })
]
