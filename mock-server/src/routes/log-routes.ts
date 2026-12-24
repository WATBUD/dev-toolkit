import fs from "fs";
import path from "path";
import express, { Router, Request, Response, NextFunction } from "express";
import { recentLogs, subscribeLogs, clearLogs, getKnownProjects } from "../services/log-service";
import { bodyOf, isRecordingPath, cleanupRecordings } from "../services/recording-service";
import { buildQuery, searchRecordings } from "../services/recording-search";

// /__logs           即時 log 網頁
// /__logs/stream    SSE：先送最近的 log，之後每行即時推送
// /__recordings/file?project=&path=   看某個側錄檔（網頁上點 log 裡的檔名）
// POST /__recordings/cleanup { project, keepDays, dryRun }   清除側錄（保留最近 N 天；project 空字串 = 全部專案）
// /__recordings/search?q=&project=&regex=1&case=1   搜尋所有側錄檔的回應內容（body + 回應 headers）；q 可寫 key:value
// POST /__recordings/delete { project, path }   刪除一個側錄檔（只接受日期資料夾裡的側錄檔；資料夾空了一起刪）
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

  router.get("/__recordings/search", localOnly, (req, res) => {
    const q = String(req.query.q || "");
    const project = String(req.query.project || "");
    const known = getKnownProjects();
    if (!q || q.length > 500 || (project && !known.includes(project))) {
      res.status(400).json({ error: "參數不合法" });
      return;
    }
    let query: ReturnType<typeof buildQuery>;
    try {
      query = buildQuery(q, { regex: req.query.regex === "1", caseSensitive: req.query.case === "1" });
    } catch (err) {
      res.status(400).json({ error: `正規表示式錯誤：${(err as Error).message}` });
      return;
    }
    const ids = project ? [project] : known;
    const started = Date.now();
    const result = searchRecordings(ids.map((id) => [id, path.join(mocksRoot, id)] as [string, string]), query);
    res.json({ ...result, ms: Date.now() - started });
  });

  router.get("/__recordings/projects", localOnly, (_req, res) => {
    res.json(getKnownProjects());
  });

  router.post("/__recordings/cleanup", localOnly, express.json(), (req, res) => {
    const project = String(req.body?.project || "");
    const keepDays = Number(req.body?.keepDays);
    const dryRun = req.body?.dryRun !== false;
    const known = getKnownProjects();
    if (!Number.isInteger(keepDays) || keepDays < 0 || (project && !known.includes(project))) {
      res.status(400).json({ error: "參數不合法" });
      return;
    }
    const targets = project ? [project] : known;
    let days = 0, files = 0;
    for (const id of targets) {
      const r = cleanupRecordings(path.join(mocksRoot, id), keepDays, dryRun);
      days += r.days; files += r.files;
    }
    if (!dryRun) {
      console.log(`[Recording] 🧹 清除側錄（${project || "全部專案"}，保留最近 ${keepDays} 天）：刪掉 ${files} 個檔、${days} 個日期資料夾`);
    }
    res.json({ dryRun, days, files });
  });

  router.post("/__recordings/delete", localOnly, express.json(), (req, res) => {
    const project = String(req.body?.project || "");
    const rel = String(req.body?.path || "").replace(/\.json$/, "");
    if (!getKnownProjects().includes(project) || !SAFE_PATH.test(rel) || rel.split("/").includes("..") || !isRecordingPath(rel)) {
      res.status(400).json({ error: "參數不合法" });
      return;
    }
    const projectDir = path.join(mocksRoot, project);
    const file = path.join(projectDir, `${rel}.json`);
    if (!file.startsWith(projectDir + path.sep) || !fs.existsSync(file)) {
      res.status(404).json({ error: "找不到檔案" });
      return;
    }
    try {
      fs.unlinkSync(file);
      const dayDir = path.dirname(file);
      if (fs.readdirSync(dayDir).length === 0) fs.rmdirSync(dayDir);
      console.log(`[${project}] 🗑️ 已刪除側錄檔：${rel}`);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/__recordings/pin", localOnly, express.json(), (req, res) => {
    const project = String(req.body?.project || "");
    const rel = String(req.body?.path || "").replace(/\.json$/, "");
    if (!SAFE_NAME.test(project) || !SAFE_PATH.test(rel) || rel.split("/").includes("..") || !isRecordingPath(rel)) {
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
      const body = bodyOf(rel, JSON.parse(fs.readFileSync(file, "utf8")));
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
      res.json(req.query.body === "1" ? bodyOf(rel, json) : json);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  return router;
}
