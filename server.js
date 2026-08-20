/**
 * 拼豆工作台 - 全栈后端服务器 v3
 * 
 * 数据库模式（自动选择）：
 *   - 设置了 DATABASE_URL 环境变量 → PostgreSQL 云数据库（neon.tech / Render 等）
 *   - 未设置 → 本地 JSON 文件 (db.json) 降级模式
 * 
 * API 接口（两种模式完全一致）：
 *   GET  /api/state   → { orders: [...], tasks: [...], updatedAt: "..." }
 *   PUT  /api/state   → { success: true, updatedAt: "..." }
 *   GET  /api/health  → { ok: true, db: "postgresql" | "json-file", ... }
 * 
 * 启动方式：node server.js
 * 本地访问：http://localhost:3000
 * 手机访问：http://电脑IP:3000（同一 WiFi）
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DB_FILE = path.join(__dirname, 'db.json');
const DATABASE_URL = process.env.DATABASE_URL;

// ====== PostgreSQL 连接 ======

let pgPool = null;

async function initPgPool() {
  if (!DATABASE_URL) return null;
  
  const { Pool } = require('pg');
  pgPool = new Pool({
    connectionString: DATABASE_URL,
    // neon.tech 要求 SSL
    ssl: { rejectUnauthorized: true },
    // 连接池配置
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });

  // 创建表（如果不存在）
  try {
    await pgPool.query(`
      CREATE TABLE IF NOT EXISTS app_state (
        id TEXT PRIMARY KEY,
        data JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    console.log('  ✅ PostgreSQL 表已就绪');
  } catch (e) {
    console.error('  ⚠️ 创建表失败:', e.message);
    throw e;
  }

  return pgPool;
}

// ====== 数据库操作 ======

async function loadDb() {
  // PostgreSQL 模式
  if (pgPool) {
    try {
      const result = await pgPool.query(
        'SELECT data FROM app_state WHERE id = $1',
        ['main']
      );
      if (result.rows.length > 0) {
        const data = result.rows[0].data;
        return {
          orders: data.orders || [],
          tasks: data.tasks || [],
          updatedAt: data.updatedAt || new Date().toISOString()
        };
      }
      // 没有数据，返回空状态
      return { orders: [], tasks: [], updatedAt: new Date().toISOString() };
    } catch (e) {
      console.error('  ⚠️ PostgreSQL 读取失败，降级到 JSON 文件:', e.message);
      // 降级到 JSON 文件
      return loadDbJson();
    }
  }

  // JSON 文件模式
  return loadDbJson();
}

function loadDbJson() {
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf-8');
    const data = JSON.parse(raw);
    return {
      orders: data.orders || [],
      tasks: data.tasks || [],
      updatedAt: data.updatedAt || new Date().toISOString()
    };
  } catch (e) {
    return { orders: [], tasks: [], updatedAt: new Date().toISOString() };
  }
}

async function saveDb(data) {
  const db = {
    orders: data.orders || [],
    tasks: data.tasks || [],
    updatedAt: new Date().toISOString()
  };

  // PostgreSQL 模式
  if (pgPool) {
    try {
      await pgPool.query(
        `INSERT INTO app_state (id, data, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (id)
         DO UPDATE SET data = $2, updated_at = NOW()`,
        ['main', JSON.stringify(db)]
      );
      return db;
    } catch (e) {
      console.error('  ⚠️ PostgreSQL 写入失败，降级到 JSON 文件:', e.message);
      // 降级到 JSON 文件
    }
  }

  // JSON 文件模式（降级或默认）
  const tmpFile = DB_FILE + '.tmp';
  fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf-8');
  fs.renameSync(tmpFile, DB_FILE);
  return db;
}

function getDbType() {
  return pgPool ? 'postgresql' : 'json-file';
}

// ====== 工具函数 ======

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalSize = 0;
    const MAX_BODY = 100 * 1024 * 1024; // 100MB 上限（base64 图片可能较大）

    req.on('data', chunk => {
      totalSize += chunk.length;
      if (totalSize > MAX_BODY) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const body = Buffer.concat(chunks).toString('utf-8');
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(new Error('Invalid JSON: ' + e.message));
      }
    });

    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const json = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(json)
  });
  res.end(json);
}

// ====== HTTP 服务器 ======

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf',
};

const server = http.createServer(async (req, res) => {
  setCors(res);

  // 处理预检请求
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname;

  // ====== API 路由 ======

  // 健康检查
  if (pathname === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      db: getDbType(),
      pgConfigured: !!DATABASE_URL,
      time: new Date().toISOString()
    });
    return;
  }

  // 获取全部数据
  if (pathname === '/api/state' && req.method === 'GET') {
    const db = await loadDb();
    sendJson(res, 200, db);
    return;
  }

  // 保存全部数据
  if (pathname === '/api/state' && (req.method === 'PUT' || req.method === 'POST')) {
    try {
      const body = await parseBody(req);
      const db = await saveDb(body);
      sendJson(res, 200, { success: true, updatedAt: db.updatedAt, db: getDbType() });
    } catch (e) {
      sendJson(res, 400, { error: e.message });
    }
    return;
  }

  // ====== 静态文件 ======

  let filePath = pathname === '/' ? '/index.html' : pathname;

  // 防止目录穿越攻击
  const fullPath = path.resolve(__dirname, '.' + filePath);
  if (!fullPath.startsWith(__dirname)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  fs.readFile(fullPath, (err, data) => {
    if (err) {
      if (err.code === 'ENOENT') {
        fs.readFile(path.join(__dirname, 'index.html'), (e2, html) => {
          if (e2) {
            sendJson(res, 404, { error: 'Not Found' });
          } else {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(html);
          }
        });
      } else {
        sendJson(res, 500, { error: 'Internal Server Error' });
      }
      return;
    }
    const ext = path.extname(fullPath);
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime });
    res.end(data);
  });
});

// ====== 启动 ======

async function start() {
  // 初始化 PostgreSQL 连接（如果配置了 DATABASE_URL）
  if (DATABASE_URL) {
    console.log('  🔍 检测到 DATABASE_URL，正在连接 PostgreSQL...');
    try {
      await initPgPool();
    } catch (e) {
      console.error('  ⚠️ PostgreSQL 连接失败，将使用 JSON 文件降级模式:', e.message);
      pgPool = null;
    }
  } else {
    console.log('  ℹ️ 未设置 DATABASE_URL，使用 JSON 文件模式（本地开发）');
  }

  server.listen(PORT, '0.0.0.0', () => {
    const nets = require('os').networkInterfaces();
    let lanIP = 'localhost';
    for (const name of Object.keys(nets)) {
      for (const net of nets[name]) {
        if (net.family === 'IPv4' && !net.internal) {
          lanIP = net.address;
          break;
        }
      }
    }

    const dbLabel = getDbType() === 'postgresql' ? 'PostgreSQL 云数据库' : 'JSON 文件（本地）';

    console.log('');
    console.log('  ╔════════════════════════════════════════════════╗');
    console.log('  ║         拼豆工作台 服务器已启动  🧩           ║');
    console.log('  ╠════════════════════════════════════════════════╣');
    console.log(`  ║  本机访问： http://localhost:${PORT}              ║`);
    console.log(`  ║  局域网：   http://${lanIP}:${PORT}                 ║`);
    console.log('  ╠════════════════════════════════════════════════╣');
    console.log(`  ║  数据库：   ${dbLabel}`);
    console.log('  ║  手机和电脑在同一WiFi下即可同步访问            ║');
    console.log('  ║  数据自动同步，多设备实时共享                  ║');
    if (getDbType() === 'postgresql') {
      console.log('  ║  ✅ 云端数据库，重启不丢数据                    ║');
    } else {
      console.log('  ║  数据库文件：db.json（可随时备份）              ║');
    }
    console.log('  ╚════════════════════════════════════════════════╝');
    console.log('');
    console.log('  按 Ctrl+C 停止服务器');
    console.log('');
  });
}

// 优雅退出
process.on('SIGINT', () => {
  if (pgPool) {
    pgPool.end().then(() => {
      console.log('\n  PostgreSQL 连接已关闭');
      console.log('  服务器已停止\n');
      process.exit(0);
    });
  } else {
    console.log('\n  服务器已停止\n');
    process.exit(0);
  }
});

start();
