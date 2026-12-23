const https = require('https');
const http = require('http');
const fs = require('fs');

const LOCAL_HTTP_TARGET = 3002; // 本地服務 port
const HTTPS_PORT = 443; // 本地 https port
// 客戶伺服器位址放在同資料夾的 .env（EXTERNAL_HOST=...），不要寫死在程式裡
try { process.loadEnvFile(require('path').join(__dirname, '.env')); } catch {}
const EXTERNAL_HOST = process.env.EXTERNAL_HOST;
if (!EXTERNAL_HOST) {
  console.error('缺少 EXTERNAL_HOST：請在 toolkit-cli/node/proxy-server/.env 寫 EXTERNAL_HOST=<客戶伺服器 IP>');
  process.exit(1);
}
const EXTERNAL_PORT = Number(process.env.EXTERNAL_PORT) || 80; // 客戶伺服器 port

const options = {
  key: fs.readFileSync('C:/mkcert/app.example.com-key.pem'),
  cert: fs.readFileSync('C:/mkcert/app.example.com.pem'),
};

https.createServer(options, (req, res) => {
  const isExternal = req.url.includes('exchangeToken');

  const targetHost = isExternal ? EXTERNAL_HOST : 'localhost';
  const targetPort = isExternal ? EXTERNAL_PORT : LOCAL_HTTP_TARGET;

  const targetHeaders = { ...req.headers };
  // 如果要打客戶端，Host 必須是 app.example.com
  if (isExternal) targetHeaders['host'] = 'app.example.com';

  console.log(`[${new Date().toLocaleTimeString()}] ${isExternal ? 'External' : 'Local'} proxy: ${req.url} → http://${targetHost}:${targetPort}`);

  const proxyReq = http.request({
    hostname: targetHost,
    port: targetPort,
    path: req.url,
    method: req.method,
    headers: targetHeaders,
  }, proxyRes => {
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res, { end: true });
  });

  proxyReq.on('error', err => {
    console.error('Proxy error:', err);
    res.writeHead(502);
    res.end('Bad Gateway');
  });

  req.pipe(proxyReq, { end: true });

}).listen(HTTPS_PORT, () => {
  console.log(`Conditional HTTPS proxy running on https://app.example.com`);
  console.log(`- All requests → local (${LOCAL_HTTP_TARGET})`);
  console.log(`- Only exchangeToken requests → external (${EXTERNAL_HOST})`);
});
