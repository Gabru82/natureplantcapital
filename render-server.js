const http = require('http');
const db = require('./lib/db');
const { handleUserRequest } = require('./server');
const { handleAdminRequest } = require('./admin-server');

const PORT = process.env.PORT || 3000;

function getAdminPath() {
  const raw = String(process.env.ADMIN_PATH || '/np-admin').trim();
  const normalized = '/' + raw.replace(/^\/+|\/+$/g, '');
  return normalized === '/' ? '/np-admin' : normalized;
}

const renderServer = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;
  const adminPath = getAdminPath();

  if (pathname === adminPath) {
    res.writeHead(302, { Location: `${adminPath}/` });
    res.end();
    return;
  }

  if (pathname.startsWith(`${adminPath}/`)) {
    const adminSubPath = pathname.slice(adminPath.length) || '/';
    await handleAdminRequest(req, res, adminSubPath);
    return;
  }

  await handleUserRequest(req, res, pathname);
});

if (require.main === module) {
  db.initDatabase().then(() => {
    renderServer.listen(PORT, '0.0.0.0', () => {
      console.log(`NaturePlant Render Server running on port ${PORT}`);
      console.log(`User Website: /`);
      console.log(`Private Admin Panel: ${getAdminPath()}/`);
      console.log(
        db.isPostgresEnabled()
          ? 'Connected to PostgreSQL persistent store (DATABASE_URL).'
          : `Connected to SQLite database: ${db.SQLITE_PATH}`
      );
    });
  });
}

module.exports = { renderServer, getAdminPath };
