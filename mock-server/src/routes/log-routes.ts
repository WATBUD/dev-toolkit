import fs from "fs";
import path from "path";
import express, { Router, Request, Response, NextFunction } from "express";
import { recentLogs, subscribeLogs, clearLogs } from "../services/log-service";
import { unwrapRecording } from "../services/recording-service";

// /__logs           即時 log 網頁
// /__logs/stream    SSE：先送最近的 log，之後每行即時推送
// /__recordings/file?project=&path=   看某個側錄檔（網頁上點 log 裡的檔名）
// POST /__recordings/pin { project, path }   把側錄檔的 body 存成該 API 的 mock.json，並重啟讓 handler 讀到
//
// server 綁在所有網卡上（手機要連），但 log 和側錄檔可能含 token / 個資，所以只准本機開。

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
function localOnly(req: Request, res: Response, next: NextFunction): void {
  if (LOOPBACK.has(req.socket.remoteAddress || "")) return next();
  res.status(403).send("只允許從本機開啟");
}

const PAGE = path.join(__dirname, "log-page.html");
const RELOAD_TRIGGER = path.join(__dirname, "..", "..", "reload-trigger");
const SAFE_NAME = /^[\w-]+$/;
const SAFE_PATH = /^[\w.-]+(\/[\w.-]+)*$/;

export function createLogRouter(mocksRoot: string): Router {
  const router = Router();

  // 瀏覽器開 log 頁會自動要 favicon，別轉到 upstream
  router.get("/favicon.ico", (_req, res) => {
    res.status(204).end();
  });

  router.get("/__logs", localOnly, (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(PAGE);
  });

  router.get("/__logs/stream", localOnly, (req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
    });
    const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    for (const e of recentLogs()) send(e);
    const off = subscribeLogs(send);
    const ping = setInterval(() => res.write(": ping\n\n"), 15000);
    req.on("close", () => {
      off();
      clearInterval(ping);
    });
  });

  router.post("/__logs/clear", localOnly, (_req, res) => {
    clearLogs();
    res.json({ ok: true });
  });

  router.post("/__recordings/pin", localOnly, express.json(), (req, res) => {
    const project = String(req.body?.project || "");
    const rel = String(req.body?.path || "").replace(/\.json$/, "");
    if (!SAFE_NAME.test(project) || !SAFE_PATH.test(rel) || rel.split("/").includes("..")) {
      res.status(400).json({ error: "參數不合法" });
      return;
    }
    const projectDir = path.join(mocksRoot, project);
    const file = path.join(projectDir, `${rel}.json`);
    const apiDir = path.join(projectDir, rel.split("/")[0]);
    if (!file.startsWith(projectDir + path.sep) || !fs.existsSync(file)) {
      res.status(404).json({ error: "找不到檔案" });
      return;
    }
    try {
      const body = unwrapRecording(JSON.parse(fs.readFileSync(file, "utf8")));
      fs.writeFileSync(path.join(apiDir, "mock.json"), JSON.stringify(body, null, 2));
      console.log(`[${project}] 📌 已設為 mock：${rel} → ${path.basename(apiDir)}/mock.json（重啟中）`);
      // handler 用靜態 import 讀 mock.json，要重啟才會讀到新內容
      setTimeout(() => fs.writeFileSync(RELOAD_TRIGGER, String(Date.now())), 200);
      res.json({ ok: true, mock: `${path.basename(apiDir)}/mock.json` });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get("/__recordings/file", localOnly, (req, res) => {
    const project = String(req.query.project || "");
    const rel = String(req.query.path || "").replace(/\.json$/, "");
    if (!SAFE_NAME.test(project) || !SAFE_PATH.test(rel) || rel.split("/").includes("..")) {
      res.status(400).json({ error: "參數不合法" });
      return;
    }
    const file = path.join(mocksRoot, project, `${rel}.json`);
    if (!file.startsWith(path.join(mocksRoot, project) + path.sep) || !fs.existsSync(file)) {
      res.status(404).json({ error: "找不到檔案" });
      return;
    }
    try {
      const json = JSON.parse(fs.readFileSync(file, "utf8"));
      res.json(req.query.body === "1" ? unwrapRecording(json) : json);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  return router;
}
