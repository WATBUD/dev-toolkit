import cors from 'cors';
import express, { Application, RequestHandler } from 'express';
import { redact, maskHeaders } from '../services/recording-service';

export function setupMiddleware(app: Application): void {
  // CORS 設定
  app.use(cors());
  
  // JSON 和文字解析
  app.use(express.json());
  app.use(express.text());
}

// 每個請求用分隔線包起來：收到時印 ---- #編號 方法 URL ---- + headers + payload，回完印 ---- #編號 end <- 狀態碼 (耗時) ----
// Authorization / Cookie 之類只印長度，payload 裡的密碼 / token 換成 ***。
const QUIET_PATH = /^\/(__logs|__recordings|favicon\.ico)/;
const MAX_PAYLOAD = 4000;
const RULE = "-".repeat(16);

let reqSeq = 0;

export function requestLogger(logTag = ""): RequestHandler {
  const prefix = logTag ? `${logTag} ` : "";
  return (req, res, next) => {
    const url = req.originalUrl || req.url;
    if (req.method === "OPTIONS" || QUIET_PATH.test(url)) return next();
    const id = ++reqSeq;
    const start = Date.now();

    // 開頭：這之後到 end 之間印出來的（Fallback Proxy、HPM、Recording…）都屬於這個請求。
    // 同時有好幾個請求時段落會交錯，用 #編號 對照開頭和結尾。
    const lines = [`${prefix}${RULE} #${id} ${req.method} ${url} ${RULE}`];
    lines.push(`  headers: ${JSON.stringify(maskHeaders(req.headers as Record<string, unknown>))}`);
    const body = req.body;
    const hasBody = body !== undefined && body !== null && body !== "" &&
      !(typeof body === "object" && Object.keys(body).length === 0);
    if (hasBody) {
      let text = typeof body === "string" ? body : JSON.stringify(redact(body));
      if (text.length > MAX_PAYLOAD) text = `${text.slice(0, MAX_PAYLOAD)}…（共 ${text.length} 字）`;
      lines.push(`  payload: ${text}`);
    }
    console.log(lines.join("\n"));

    let done = false;
    const end = (note: string) => {
      if (done) return;
      done = true;
      console.log(`${prefix}${RULE} #${id} end ${note} (${Date.now() - start}ms) ${RULE}`);
    };
    res.on("finish", () => end(`<- ${res.statusCode}`));
    res.on("close", () => end("連線中斷"));
    next();
  };
}
