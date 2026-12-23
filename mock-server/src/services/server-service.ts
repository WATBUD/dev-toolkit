import express, { Application, Request, Response, NextFunction } from "express";
import http, { Server } from "http";
import path from "path";
import cors from "cors";
import {
  createProxyMiddleware,
  responseInterceptor,
  fixRequestBody,
} from "http-proxy-middleware";
import { setupMiddleware, setupApiTracking, requestLogger } from "../middleware";
import { MainRoutes } from "../routes/main-routes";
import { SignalRService } from "./signalr-service";
import { SignalRRoutes } from "../routes/signalr-routes";
import { FileGenerator } from "../utils/file-generator";
import { createLogRouter } from "../routes/log-routes";
import { RecordingService } from "./recording-service";
import { loadProjectHandlers } from "../handlers";

export interface ServerServiceOptions {
  projectId: string;
  port: number;
  websocketPort: number;
  proxyPort: number;
  targetUrl?: string;
  config: any;
}

export class ServerService {
  private app: Application;
  private server: Server;
  private signalRApp: Application;
  private signalRServer: Server;
  private proxyApp: Application;
  private proxyServer: Server;
  private fileGenerator: FileGenerator;
  private recordingService: RecordingService;
  private recordEnabled: boolean;
  private projectId: string;
  private port: number;
  private websocketPort: number;
  private proxyPort: number;
  private targetUrl?: string;
  private mocksDir: string;
  private logTag: string;
  private config: any;

  constructor(opts: ServerServiceOptions) {
    this.projectId = opts.projectId;
    this.port = opts.port;
    this.websocketPort = opts.websocketPort;
    this.proxyPort = opts.proxyPort;
    this.targetUrl = opts.targetUrl;
    this.config = opts.config;
    this.logTag = `[${this.projectId}]`;
    this.mocksDir = path.join(__dirname, "..", "mocks", this.projectId);

    this.app = express();
    this.server = http.createServer(this.app);
    this.signalRApp = express();
    this.signalRServer = http.createServer(this.signalRApp);
    this.proxyApp = express();
    this.proxyServer = http.createServer(this.proxyApp);
    this.fileGenerator = new FileGenerator(this.mocksDir);
    this.recordingService = new RecordingService(this.mocksDir, this.config);
    this.recordEnabled = process.env.RECORD_RESPONSES !== "false";

    this.setupMainServer();
    this.setupSignalRServer();
    this.setupProxyServer();
    this.setupRecordingFallback();
    if (this.targetUrl) {
      this.setupProxyFallback();
    } else {
      this.setup404Handler();
    }
  }

  private setupMainServer(): void {
    setupMiddleware(this.app);
    setupApiTracking(this.app, this.logTag);
    this.app.use(this.stripApiPrefix);
    this.setupRecordingAdminRoutes();

    // 預設每支 API 都轉給真正的後端（TARGET_URL）；
    // useMockResponse=true 時，project config 的 mockPaths 列出的 API 才掛 handler 回假資料；false = 一律轉後端。
    // 沒設 TARGET_URL 時沒有後端可問，全部 handler 都掛上（純 mock）。
    let handlers = loadProjectHandlers(this.projectId);
    if (this.targetUrl && !this.config.useMockResponse) {
      handlers = [];
      console.log(`${this.logTag} 🌐 useMockResponse=false：全部 API 轉真正的後端（不管 mockPaths）`);
    } else if (this.targetUrl) {
      const mock = this.mockPaths();
      handlers = handlers.filter((h) => mock.includes(h?.info?.path));
      console.log(
        mock.length
          ? `${this.logTag} 🎭 走假資料（其他全部轉真正的後端）: ${mock.join(", ")}`
          : `${this.logTag} 🌐 全部 API 轉真正的後端（_config 沒有指定假資料）`,
      );
      const missing = mock.filter((p) => !handlers.some((h) => h?.info?.path === p));
      if (missing.length) {
        console.warn(`${this.logTag} ⚠️  這些 API 指定走假資料，但找不到 handler，會照樣轉後端: ${missing.join(", ")}`);
      }
    } else {
      console.log(`${this.logTag} 🎭 沒設 TARGET_URL，全部 API 走假資料（${handlers.length} 個 handler）`);
    }
    if (handlers.length) {
      const mainRoutes = new MainRoutes(this.projectId, handlers);
      this.app.use(mainRoutes.getRouter());
    }
  }

  // project config 的 mockPaths：要走假資料的 API（MSW 比對用的 path，不含 /api）
  private mockPaths(): string[] {
    const v = this.config.mockPaths;
    return Array.isArray(v) ? v.filter((x: unknown) => typeof x === "string") : [];
  }

  private stripApiPrefix(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): void {
    if (req.url.startsWith("/api/")) {
      req.url = req.url.substring(4);
    } else if (req.url === "/api") {
      req.url = "/";
    }
    next();
  }

  // 轉發到 upstream 的結果一行印完：[<專案 id>] POST /api/X -> http://upstream/X [200]
  private logUpstream(req: any, status: number, note = ""): void {
    const line = `${this.logTag} ${req.method} ${req.originalUrl || req.url} -> ${this.targetUrl}${req.url} [${status}]${note ? ` ${note}` : ""}`;
    if (note && note !== "未錄製") console.warn(line);
    else console.log(line);
  }

  // 側錄檔裡的請求資訊：原始 URL（含 query）+ headers（token 只留長度）+ payload（express.json 已解析）
  private requestInfo(req: any): { url: string; headers: Record<string, unknown>; body: unknown } {
    return { url: req.originalUrl || req.url || "/", headers: { ...req.headers }, body: req.body };
  }

  // 資料夾名一律用帶 /api 的原始 URL（stripApiPrefix 之前），
  // msw 比對則用去掉 /api 的 path，兩者不能混。
  private folderUrlOf(req: any): string {
    return req.originalUrl || req.url || "/";
  }

  private setupRecordingAdminRoutes(): void {
    const router = express.Router();
    // 即時 log 網頁 /__logs、側錄檔檢視 /__recordings/file（只准本機開）
    this.app.use(createLogRouter(path.dirname(this.mocksDir)));

    router.get("/__recordings", (_req, res) => {
      res.json({
        project: this.projectId,
        enabled: this.recordEnabled,
        items: this.recordingService.listPaths(),
      });
    });

    this.app.use(router);
  }

  // 錄到還沒有 handler 的 endpoint 時，順手生一份 <kebab>/<kebab>.ts + normal.json，
  // 之後就能離線回放、也能直接在上面加分支邏輯。已存在的 handler 不會被覆蓋。
  private maybeGenerateHandler(
    method: string,
    folderUrl: string,
    routePath: string,
    status: number,
    body: any,
  ): void {
    // 只用成功的回應當種子，避免把 401 / 500 寫成預設 mock。
    if (status >= 400) return;
    try {
      const result = this.fileGenerator.generateHandler({
        method,
        folderUrl,
        routePath,
        body,
      });
      if (result.created) {
        console.log(
          `${this.logTag} [Generator] 新 endpoint ${method} ${routePath} -> 已生成 ${result.handlerFile} + mock.json`,
        );
      }
    } catch (err) {
      console.warn(
        `${this.logTag} [Generator] 生成 handler 失敗 ${method} ${routePath}:`,
        (err as Error).message,
      );
    }
  }

  private setupRecordingFallback(): void {
    this.app.use((req: Request, res: Response, next: NextFunction) => {
      // 有後端時一律問後端；沒後端（純 mock）時，沒 handler 的 API 回 mock.json
      if (this.targetUrl) {
        next();
        return;
      }
      const body = this.recordingService.getActiveResponse(
        req.method,
        this.folderUrlOf(req),
      );
      if (body === null) {
        next();
        return;
      }
      console.log(`${this.logTag} [Recording] 回放 ${req.method} ${req.path}`);
      res.json(body);
    });
  }

  private setupProxyFallback(): void {
    if (!this.targetUrl) return;

    console.log(
      `${this.logTag} 🪝 主伺服器 fallback 代理目標: ${this.targetUrl}`,
    );
    console.log(
      `${this.logTag} 📼 主伺服器自動錄製: ${this.recordEnabled ? "開啟" : "關閉"}`,
    );

    this.app.use(
      createProxyMiddleware({
        target: this.targetUrl,
        changeOrigin: true,
        selfHandleResponse: this.recordEnabled,
        on: {
          proxyReq: (proxyReq, req, _res) => {
            // Force uncompressed upstream responses.
            // responseInterceptor may not handle all encodings (e.g. zstd),
            // causing compressed bytes to be returned as plain text.
            proxyReq.setHeader("accept-encoding", "identity");
            fixRequestBody(proxyReq, req as any);
          },
          proxyRes: this.recordEnabled
            ? responseInterceptor(async (buffer, proxyRes, req, _res) => {
                const status = proxyRes.statusCode || 200;
                const contentType = (
                  proxyRes.headers["content-type"] || ""
                ).toString();
                const isJson = contentType.includes("application/json");

                this.logUpstream(req, status, isJson ? "" : `非 JSON (${contentType})，不錄製`);

                if (isJson && buffer && buffer.length > 0) {
                  try {
                    const body = JSON.parse(buffer.toString("utf8"));
                    const saved = this.recordingService.save(
                      req.method || "GET",
                      this.folderUrlOf(req),
                      status,
                      body,
                      contentType,
                      this.requestInfo(req),
                      proxyRes.headers as Record<string, unknown>,
                    );
                    if (saved) {
                      console.log(
                        `${this.logTag} [Recording] 已保存 ${req.method} ${req.url} -> ${saved}`,
                      );
                      this.maybeGenerateHandler(
                        req.method || "GET",
                        this.folderUrlOf(req),
                        req.url || "/",
                        status,
                        body,
                      );
                    }
                  } catch (err) {
                    console.warn(
                      `${this.logTag} [Recording] 無法解析 JSON ${req.url}:`,
                      (err as Error).message,
                    );
                  }
                }
                return buffer;
              })
            : (proxyRes, req, _res) => {
                this.logUpstream(req, proxyRes.statusCode || 0, "未錄製");
              },
          error: (err, req, res) => {
            console.error(
              `${this.logTag} [Fallback Proxy Error] ${req.method} ${req.url}:`,
              err.message,
            );
            if (
              res &&
              "writeHead" in res &&
              "headersSent" in res &&
              !res.headersSent
            ) {
              res.writeHead(502, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  error: "Upstream error",
                  message: err.message,
                }),
              );
            }
          },
        },
      }),
    );
  }

  private setupSignalRServer(): void {
    this.signalRApp.use(
      cors({
        origin: [
          "http://localhost:4200",
          "http://localhost:4201",
          "http://localhost:5000",
        ],
        methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allowedHeaders: [
          "Content-Type",
          "Authorization",
          "x-requested-with",
          "x-signalr-user-agent",
        ],
        credentials: true,
      }),
    );
    this.signalRApp.use(express.json());
    this.signalRApp.use(express.text());

    const signalRService = new SignalRService(this.signalRServer, "/chat");
    const signalRRoutes = new SignalRRoutes(signalRService);
    this.signalRApp.use(signalRRoutes.getRouter());
  }

  private setupProxyServer(): void {
    this.proxyApp.use(this.stripApiPrefix);
    this.proxyApp.use(
      cors({
        origin: "*",
        methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
        allowedHeaders: ["Content-Type", "Authorization", "x-requested-with"],
        credentials: true,
      }),
    );
    // 解析 JSON 請求 body 讓側錄檔帶得到請求內容；轉發時由 fixRequestBody 寫回
    this.proxyApp.use(express.json({ limit: "50mb" }));
    this.proxyApp.use(requestLogger(`${this.logTag} [純代理]`));

    if (this.targetUrl) {
      this.proxyApp.use(
        "/",
        createProxyMiddleware({
          target: this.targetUrl,
          changeOrigin: true,
          selfHandleResponse: this.recordEnabled,
          on: {
            proxyReq: (proxyReq, req, _res) => {
              proxyReq.setHeader("accept-encoding", "identity");
              fixRequestBody(proxyReq, req as any);
            },
            proxyRes: this.recordEnabled
              ? responseInterceptor(async (buffer, proxyRes, req, _res) => {
                  const status = proxyRes.statusCode || 200;
                  const contentType = (
                    proxyRes.headers["content-type"] || ""
                  ).toString();
                  const isJson = contentType.includes("application/json");
                  this.logUpstream(req, status, isJson ? "" : `非 JSON (${contentType})，不錄製`);
                  // 側錄所有 JSON 回應（含錯誤）；mock.json 只在還是空的時候才用它填（RecordingService 處理）
                  if (isJson && buffer && buffer.length > 0) {
                    try {
                      const body = JSON.parse(buffer.toString("utf8"));
                      const saved = this.recordingService.save(
                        req.method || "GET",
                        this.folderUrlOf(req),
                        status,
                        body,
                        contentType,
                        this.requestInfo(req),
                        proxyRes.headers as Record<string, unknown>,
                      );
                      if (saved) {
                        console.log(
                          `${this.logTag} [Recording] 已保存 ${req.method} ${req.url} -> ${saved}`,
                        );
                      }
                    } catch (err) {
                      console.warn(
                        `${this.logTag} [Recording] 無法解析 JSON ${req.url}:`,
                        (err as Error).message,
                      );
                    }
                  }
                  return buffer;
                })
              : (proxyRes, req, _res) => {
                  this.logUpstream(req, proxyRes.statusCode || 0, "未錄製");
                },
            error: (err, req, res) => {
              console.error(
                `${this.logTag} [Proxy Error] ${req.method} ${req.url}:`,
                err.message,
              );
              if (
                res &&
                "writeHead" in res &&
                "headersSent" in res &&
                !res.headersSent
              ) {
                res.writeHead(500, { "Content-Type": "application/json" });
                res.end(
                  JSON.stringify({
                    error: "Proxy error",
                    message: err.message,
                  }),
                );
              }
            },
          },
        }),
      );
    } else {
      this.proxyApp.use("/", (_req, res) => {
        res.status(200).json({
          project: this.projectId,
          message: "反向代理伺服器已啟動",
          note: `請設定 ${this.projectId.toUpperCase()}_TARGET_URL 環境變數來指定代理目標`,
          example: `${this.projectId.toUpperCase()}_TARGET_URL=https://api.example.com`,
        });
      });
    }
  }

  private setup404Handler(): void {
    this.app.use((req, res, _next) => {
      try {
        const response = this.fileGenerator.generateMockFiles(req);
        res.status(404).send(response);
      } catch (error) {
        console.error(`${this.logTag} 檔案生成錯誤:`, error);
        res.status(500).send("無法生成檔案");
      }
    });
  }

  public start(): void {
    const onError = (port: number, what: string) => (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        console.error(`${this.logTag} ❌ ${what} port ${port} 已被其他程式占用。請關掉占用的程式，或在 .env 改這個專案的 port。`);
      } else {
        console.error(`${this.logTag} ❌ ${what} 啟動失敗:`, err.message);
      }
      process.exit(1);
    };
    this.server.on("error", onError(this.port, "主伺服器"));
    this.signalRServer.on("error", onError(this.websocketPort, "SignalR"));
    this.proxyServer.on("error", onError(this.proxyPort, "純代理"));
    this.server.listen(this.port, () => {
      console.log(
        `${this.logTag} ⚡️ 主伺服器執行於 http://localhost:${this.port}`,
      );
      console.log(
        `${this.logTag} 📼 錄製管理: GET http://localhost:${this.port}/__recordings`,
      );
      console.log(
        `${this.logTag} 📜 即時 log: http://localhost:${this.port}/__logs`,
      );
      if (this.targetUrl) {
        console.log(
          `${this.logTag} 💡 對 ${this.port} 打沒處理過的 API 會自動 forward + 錄製，下次直接回放`,
        );
      }
    });

    this.signalRServer.listen(this.websocketPort, () => {
      console.log(
        `${this.logTag} 🔗 SignalR 伺服器執行於 http://localhost:${this.websocketPort}`,
      );
      console.log(
        `${this.logTag} 🔗 SignalR WebSocket 端點: ws://localhost:${this.websocketPort}/chat`,
      );
    });

    this.proxyServer.listen(this.proxyPort, () => {
      console.log(
        `${this.logTag} 🔄 純代理伺服器執行於 http://localhost:${this.proxyPort}（可選）`,
      );
      if (this.targetUrl) {
        console.log(`${this.logTag} 🎯 代理目標: ${this.targetUrl}`);
      }
    });
  }

  public stop(): void {
    this.server.close(() => {
      console.log(`${this.logTag} 主伺服器已關閉`);
    });
    this.signalRServer.close(() => {
      console.log(`${this.logTag} SignalR 伺服器已關閉`);
    });
    this.proxyServer.close(() => {
      console.log(`${this.logTag} 反向代理伺服器已關閉`);
    });
  }
}
