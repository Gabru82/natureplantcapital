const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');
const store = require('./store');

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');
const SQLITE_PATH = path.join(DATA_DIR, 'natureplant.db');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

let sqlPromise = null;
let initDbPromise = null;
let pgPool = null;
let customPgPool = null;
let dbMutationQueue = Promise.resolve();

function isPostgresEnabled() {
  return Boolean(customPgPool || (process.env.DATABASE_URL || '').trim());
}

function getPgPool() {
  if (customPgPool) return customPgPool;
  const dbUrl = (process.env.DATABASE_URL || '').trim();
  if (!dbUrl) return null;
  if (!pgPool) {
    const { Pool } = require('pg');
    const isLocal = /localhost|127\.0\.0\.1/i.test(dbUrl) || /sslmode=disable/i.test(dbUrl);
    pgPool = new Pool({
      connectionString: dbUrl,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 5
    });
  }
  return pgPool;
}

function enqueueDbTask(task) {
  const next = dbMutationQueue.then(task, task);
  dbMutationQueue = next.catch(() => {});
  return next;
}

function getSql() {
  if (!sqlPromise) {
    sqlPromise = initSqlJs();
  }
  return sqlPromise;
}

function queryAll(db, sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function queryOne(db, sql, params = []) {
  const rows = queryAll(db, sql, params);
  return rows.length > 0 ? rows[0] : null;
}

function runSql(db, sql, params = []) {
  db.run(sql, params);
}

function writeSqliteAtomic(db) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const binary = Buffer.from(db.export());
  const tmpPath = `${SQLITE_PATH}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, binary);
  fs.renameSync(tmpPath, SQLITE_PATH);
}

function generateUniqueReferralCode(db, fullName) {
  const letters = String(fullName || 'USER')
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 3)
    .padEnd(3, 'X');
  for (let i = 0; i < 20; i++) {
    const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
    const candidate = `NP${letters}${suffix}`;
    const exists = queryOne(db, 'SELECT id FROM users WHERE referral_code = ?', [candidate]);
    if (!exists) return candidate;
  }
  return `NP${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function ensureReferralSchema(db) {
  const cols = queryAll(db, 'PRAGMA table_info(users)').map((c) => c.name);
  let changed = false;
  if (!cols.includes('referral_code')) {
    db.exec('ALTER TABLE users ADD COLUMN referral_code TEXT;');
    changed = true;
  }
  if (!cols.includes('referred_by')) {
    db.exec('ALTER TABLE users ADD COLUMN referred_by TEXT;');
    changed = true;
  }
  if (!cols.includes('referral_earned')) {
    db.exec('ALTER TABLE users ADD COLUMN referral_earned REAL NOT NULL DEFAULT 0;');
    changed = true;
  }
  if (!cols.includes('withdrawal_unlocked_at')) {
    db.exec('ALTER TABLE users ADD COLUMN withdrawal_unlocked_at INTEGER NOT NULL DEFAULT 0;');
    changed = true;
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS referral_rewards (
      id TEXT PRIMARY KEY,
      referrer_id TEXT NOT NULL,
      referred_user_id TEXT NOT NULL,
      reward_type TEXT NOT NULL,
      investment_id TEXT,
      invested_amount REAL NOT NULL DEFAULT 0,
      reward_amount REAL NOT NULL,
      description TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_referral_rewards_referrer ON referral_rewards(referrer_id);
  `);

  const missingCodeUsers = queryAll(db, "SELECT id, full_name FROM users WHERE referral_code IS NULL OR referral_code = ''");
  missingCodeUsers.forEach((u) => {
    const code = u.id === 'usr_demo_001' ? 'NPAARAV01' : generateUniqueReferralCode(db, u.full_name);
    runSql(db, 'UPDATE users SET referral_code = ? WHERE id = ?', [code, u.id]);
    changed = true;
  });
  return changed;
}

function seedFromState(db, seed) {
  db.run('BEGIN TRANSACTION;');
  try {
    (seed.machines || store.MACHINE_CATALOG).forEach((m) => {
      runSql(
        db,
        `INSERT OR REPLACE INTO machines (
          id, name, category, location, image, scale_label, min_invest, max_invest,
          daily_rate_percent, duration_days, total_capacity, funded_amount, uptime, badge, description, specs_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          m.id,
          m.name,
          m.category,
          m.location,
          m.image,
          m.scaleLabel,
          m.minInvest,
          m.maxInvest,
          m.dailyRatePercent,
          m.durationDays,
          m.totalCapacity,
          m.fundedAmount,
          m.uptime,
          m.badge,
          m.description,
          JSON.stringify(m.specs || [])
        ]
      );
    });

    (seed.users || []).forEach((u) => {
      const refCode = u.referralCode || (u.id === 'usr_demo_001' ? 'NPAARAV01' : generateUniqueReferralCode(db, u.fullName));
      runSql(
        db,
        `INSERT OR IGNORE INTO users (
          id, full_name, email, phone, wallet_balance, total_deposited, total_earned, total_withdrawn, account_status, referral_code, referred_by, referral_earned, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          u.id,
          u.fullName,
          u.email,
          u.phone,
          u.walletBalance || 0,
          u.totalDeposited || 0,
          u.totalEarned || 0,
          u.totalWithdrawn || 0,
          u.accountStatus || 'active',
          refCode,
          u.referredBy || null,
          u.referralEarned || 0,
          u.createdAt || Date.now()
        ]
      );
    });

    (seed.investments || []).forEach((inv) => {
      runSql(
        db,
        `INSERT OR IGNORE INTO investments (
          id, user_id, machine_id, machine_name, category, amount, daily_rate_percent, daily_return,
          duration_days, claimed_days, simulated_days, total_claimed, principal_returned, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          inv.id,
          inv.userId,
          inv.machineId,
          inv.machineName,
          inv.category,
          inv.amount,
          inv.dailyRatePercent,
          inv.dailyReturn,
          inv.durationDays,
          inv.claimedDays || 0,
          inv.simulatedDays || 0,
          inv.totalClaimed || 0,
          inv.principalReturned ? 1 : 0,
          inv.status || 'active',
          inv.createdAt || Date.now()
        ]
      );
    });

    (seed.transactions || []).forEach((t) => {
      runSql(
        db,
        `INSERT OR IGNORE INTO transactions (
          id, user_id, type, title, method, reference, destination, amount, status, created_at, reviewed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          t.id,
          t.userId,
          t.type,
          t.title,
          t.method || null,
          t.reference || null,
          t.destination || null,
          t.amount,
          t.status || 'completed',
          t.createdAt || Date.now(),
          t.reviewedAt || null
        ]
      );
    });

    (seed.inquiries || []).forEach((inq) => {
      runSql(
        db,
        `INSERT OR IGNORE INTO inquiries (
          id, user_id, name, email, phone, category, subject, message, contact_preference, status, reply, created_at, answered_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          inq.id,
          inq.userId || null,
          inq.name,
          inq.email,
          inq.phone || null,
          inq.category,
          inq.subject,
          inq.message,
          inq.contactPreference || null,
          inq.status || 'Open',
          inq.reply || null,
          inq.createdAt || Date.now(),
          inq.answeredAt || null
        ]
      );
    });

    Object.entries(seed.sessions || {}).forEach(([token, userId]) => {
      runSql(
        db,
        'INSERT OR IGNORE INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)',
        [token, userId, Date.now()]
      );
    });

    Object.entries(seed.adminSessions || {}).forEach(([token, adminEmail]) => {
      runSql(
        db,
        'INSERT OR IGNORE INTO admin_sessions (token, admin_email, created_at) VALUES (?, ?, ?)',
        [token, adminEmail, Date.now()]
      );
    });

    db.run('COMMIT;');
  } catch (err) {
    db.run('ROLLBACK;');
    throw err;
  }
}

function ensureDatabaseMigrations(db) {
  let modified = false;
  db.exec(`
    CREATE TABLE IF NOT EXISTS payment_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      upi_id TEXT NOT NULL,
      merchant_name TEXT NOT NULL,
      custom_qr_data TEXT,
      updated_at INTEGER NOT NULL
    );
  `);
  const existingPay = queryOne(db, 'SELECT id FROM payment_settings WHERE id = 1');
  if (!existingPay) {
    runSql(
      db,
      `INSERT INTO payment_settings (id, upi_id, merchant_name, custom_qr_data, updated_at)
       VALUES (1, 'natureplant@upi', 'NaturePlant Capital', NULL, ?)`,
      [Date.now()]
    );
    modified = true;
  }
  if (ensureReferralSchema(db)) {
    modified = true;
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  const catVerRow = queryOne(db, "SELECT value FROM app_meta WHERE key = 'catalog_version'");
  if (!catVerRow || catVerRow.value !== '6') {
    store.MACHINE_CATALOG.forEach((m) => {
      runSql(
        db,
        `UPDATE machines
         SET scale_label = ?, min_invest = ?, max_invest = ?, daily_rate_percent = ?, duration_days = ?, badge = ?, specs_json = ?
         WHERE id = ?`,
        [
          m.scaleLabel,
          m.minInvest,
          m.maxInvest,
          m.dailyRatePercent,
          m.durationDays,
          m.badge,
          JSON.stringify(m.specs || []),
          m.id
        ]
      );
    });
    runSql(db, "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('catalog_version', '6')");
    modified = true;
  }
  return modified;
}

function createSeededSqliteDatabase(SQL) {
  const db = new SQL.Database();
  const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  db.exec(schemaSql);

  // Migrate existing db.json if present & compatible, else seed initial INR catalog
  let seedData = null;
  if (fs.existsSync(store.DB_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(store.DB_PATH, 'utf8'));
      if (parsed && parsed.currency === 'INR' && parsed.catalogVersion === 4) {
        seedData = parsed;
      }
    } catch (_) {
      seedData = null;
    }
  }
  if (!seedData) {
    seedData = store.createInitialDb();
  }
  seedFromState(db, seedData);
  ensureDatabaseMigrations(db);
  return db;
}

async function initDatabase() {
  if (!initDbPromise) {
    initDbPromise = (async () => {
      const SQL = await getSql();
      if (isPostgresEnabled()) {
        const pool = getPgPool();
        await pool.query(`
          CREATE TABLE IF NOT EXISTS natureplant_state (
            id INTEGER PRIMARY KEY,
            db_bytes BYTEA NOT NULL,
            updated_at BIGINT NOT NULL
          );
        `);
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query('SELECT pg_advisory_xact_lock(9702026)');
          const res = await client.query('SELECT db_bytes FROM natureplant_state WHERE id = 1 FOR UPDATE');
          if (res.rows.length === 0) {
            const db = createSeededSqliteDatabase(SQL);
            const bytes = Buffer.from(db.export());
            db.close();
            await client.query(
              'INSERT INTO natureplant_state (id, db_bytes, updated_at) VALUES (1, $1, $2)',
              [bytes, Date.now()]
            );
          } else {
            const rawBytes = res.rows[0].db_bytes;
            const buf = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes);
            const db = new SQL.Database(buf);
            const modified = ensureDatabaseMigrations(db);
            if (modified) {
              const updatedBytes = Buffer.from(db.export());
              await client.query(
                'UPDATE natureplant_state SET db_bytes = $1, updated_at = $2 WHERE id = 1',
                [updatedBytes, Date.now()]
              );
            }
            db.close();
          }
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
        return;
      }

      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      if (!fs.existsSync(SQLITE_PATH)) {
        const db = createSeededSqliteDatabase(SQL);
        writeSqliteAtomic(db);
        db.close();
      } else {
        const db = new SQL.Database(fs.readFileSync(SQLITE_PATH));
        if (ensureDatabaseMigrations(db)) {
          writeSqliteAtomic(db);
        }
        db.close();
      }
    })();
  }
  return initDbPromise;
}

async function readDb(fn) {
  await initDatabase();
  const SQL = await getSql();
  if (isPostgresEnabled()) {
    const pool = getPgPool();
    const res = await pool.query('SELECT db_bytes FROM natureplant_state WHERE id = 1');
    if (res.rows.length === 0) {
      throw new Error('PostgreSQL database state is not initialized.');
    }
    const rawBytes = res.rows[0].db_bytes;
    const fileBuffer = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes);
    const db = new SQL.Database(fileBuffer);
    try {
      return fn(db);
    } finally {
      db.close();
    }
  }

  const fileBuffer = fs.readFileSync(SQLITE_PATH);
  const db = new SQL.Database(fileBuffer);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

async function mutateDb(fn) {
  return enqueueDbTask(async () => {
    await initDatabase();
    const SQL = await getSql();

    if (isPostgresEnabled()) {
      const pool = getPgPool();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const res = await client.query('SELECT db_bytes FROM natureplant_state WHERE id = 1 FOR UPDATE');
        if (res.rows.length === 0) {
          throw new Error('PostgreSQL database state is not initialized.');
        }
        const rawBytes = res.rows[0].db_bytes;
        const fileBuffer = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes);
        const db = new SQL.Database(fileBuffer);
        try {
          db.run('BEGIN TRANSACTION;');
          const result = fn(db);
          db.run('COMMIT;');
          const nextBytes = Buffer.from(db.export());
          await client.query(
            'UPDATE natureplant_state SET db_bytes = $1, updated_at = $2 WHERE id = 1',
            [nextBytes, Date.now()]
          );
          await client.query('COMMIT');
          return result;
        } catch (err) {
          try {
            db.run('ROLLBACK;');
          } catch (_) {
            // ignore sqlite rollback errors
          }
          throw err;
        } finally {
          db.close();
        }
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    const fileBuffer = fs.readFileSync(SQLITE_PATH);
    const db = new SQL.Database(fileBuffer);
    try {
      db.run('BEGIN TRANSACTION;');
      const result = fn(db);
      db.run('COMMIT;');
      writeSqliteAtomic(db);
      return result;
    } catch (err) {
      try {
        db.run('ROLLBACK;');
      } catch (_) {
        // ignore rollback errors
      }
      throw err;
    } finally {
      db.close();
    }
  });
}

function mapUserRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    walletBalance: store.roundMoney(row.wallet_balance),
    totalDeposited: store.roundMoney(row.total_deposited),
    totalEarned: store.roundMoney(row.total_earned),
    totalWithdrawn: store.roundMoney(row.total_withdrawn),
    accountStatus: row.account_status || 'active',
    referralCode: row.referral_code || '',
    referredBy: row.referred_by || null,
    referralEarned: store.roundMoney(row.referral_earned || 0),
    withdrawalUnlockedAt: Number(row.withdrawal_unlocked_at || 0),
    createdAt: row.created_at
  };
}

function mapMachineRow(row) {
  let specs = [];
  try {
    specs = JSON.parse(row.specs_json || '[]');
  } catch (_) {
    specs = [];
  }
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    location: row.location,
    image: row.image,
    scaleLabel: row.scale_label,
    minInvest: store.roundMoney(row.min_invest),
    maxInvest: store.roundMoney(row.max_invest),
    dailyRatePercent: Number(row.daily_rate_percent),
    durationDays: Number(row.duration_days),
    totalCapacity: store.roundMoney(row.total_capacity),
    fundedAmount: store.roundMoney(row.funded_amount),
    uptime: row.uptime,
    badge: row.badge,
    description: row.description,
    specs
  };
}

function mapInvestmentRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    machineId: row.machine_id,
    machineName: row.machine_name,
    category: row.category,
    amount: store.roundMoney(row.amount),
    dailyRatePercent: Number(row.daily_rate_percent),
    dailyReturn: store.roundMoney(row.daily_return),
    durationDays: Number(row.duration_days),
    claimedDays: Number(row.claimed_days),
    simulatedDays: Number(row.simulated_days),
    totalClaimed: store.roundMoney(row.total_claimed),
    principalReturned: Boolean(row.principal_returned),
    status: row.status,
    createdAt: row.created_at
  };
}

function mapTransactionRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    type: row.type,
    title: row.title,
    method: row.method || undefined,
    reference: row.reference || undefined,
    destination: row.destination || undefined,
    amount: store.roundMoney(row.amount),
    status: row.status,
    createdAt: row.created_at,
    reviewedAt: row.reviewed_at || undefined
  };
}

function mapInquiryRow(row) {
  return {
    id: row.id,
    userId: row.user_id || null,
    name: row.name,
    email: row.email,
    phone: row.phone || '',
    category: row.category,
    subject: row.subject,
    message: row.message,
    contactPreference: row.contact_preference || 'Email & Phone',
    status: row.status,
    reply: row.reply || '',
    createdAt: row.created_at,
    answeredAt: row.answered_at || undefined
  };
}

function computeWithdrawableBalance(db, user) {
  const pendingRow = queryOne(
    db,
    "SELECT COALESCE(SUM(ABS(amount)), 0) AS pending_sum FROM transactions WHERE user_id = ? AND type = 'withdrawal' AND status = 'pending'",
    [user.id]
  );
  const pendingWithdrawalAmount = store.roundMoney((pendingRow && pendingRow.pending_sum) || 0);
  const totalWithdrawableEarned = store.roundMoney(
    (user.totalEarned || 0) + (user.referralEarned || 0)
  );
  const remainingEarned = store.roundMoney(
    totalWithdrawableEarned - (user.totalWithdrawn || 0) - pendingWithdrawalAmount
  );
  const withdrawableBalance = store.roundMoney(
    Math.max(0, Math.min(user.walletBalance, remainingEarned))
  );
  return { withdrawableBalance, pendingWithdrawalAmount };
}

function buildReferralSummarySql(db, user) {
  const teamRows = queryAll(
    db,
    'SELECT id, full_name, email, account_status, created_at FROM users WHERE referred_by = ? ORDER BY created_at DESC',
    [user.id]
  );

  const rewardRows = queryAll(
    db,
    'SELECT * FROM referral_rewards WHERE referrer_id = ? ORDER BY created_at DESC',
    [user.id]
  );

  const teamMembers = teamRows.map((member) => {
    const invRow = queryOne(
      db,
      'SELECT COALESCE(SUM(amount), 0) AS total_invested, COUNT(*) AS inv_count FROM investments WHERE user_id = ?',
      [member.id]
    );
    const earnedFromMember = rewardRows
      .filter((r) => r.referred_user_id === member.id)
      .reduce((sum, r) => sum + Number(r.reward_amount || 0), 0);
    return {
      id: member.id,
      fullName: member.full_name,
      email: member.email,
      accountStatus: member.account_status || 'active',
      totalInvested: store.roundMoney((invRow && invRow.total_invested) || 0),
      investmentsCount: Number((invRow && invRow.inv_count) || 0),
      commissionEarned: store.roundMoney(earnedFromMember),
      joinedAt: member.created_at
    };
  });

  const totalTeamInvestment = store.roundMoney(
    teamMembers.reduce((sum, m) => sum + m.totalInvested, 0)
  );

  const rewards = rewardRows.map((r) => {
    const member = teamRows.find((t) => t.id === r.referred_user_id);
    return {
      id: r.id,
      rewardType: r.reward_type,
      referredUserName: member ? member.full_name : 'Team Member',
      investedAmount: store.roundMoney(r.invested_amount || 0),
      rewardAmount: store.roundMoney(r.reward_amount || 0),
      description: r.description,
      createdAt: r.created_at
    };
  });

  const investedTeamCount = teamMembers.filter((m) => m.investmentsCount > 0).length;
  const refStats = getInvestedReferralStats(db, user.id);

  return {
    referralCode: user.referralCode,
    referralEarned: store.roundMoney(user.referralEarned || 0),
    firstDepositBonusAmount: 25,
    firstInvestmentBonusAmount: 25,
    signupBonusAmount: 25,
    commissionPercent: 0,
    teamCount: teamMembers.length,
    investedTeamCount,
    hasBigPlanInvestment: refStats.hasBigPlanInvestment,
    requiredReferredCount: refStats.requiredReferredCount,
    totalTeamInvestment,
    teamMembers,
    rewards
  };
}

const BIG_PLAN_IDS = ['biopellet-m2200', 'cryofresh-c9', 'cnc-mill-5x', 'wind-microgrid-w12'];
const WITHDRAWAL_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function getInvestedReferralStats(db, userId) {
  const totalRow = queryOne(
    db,
    'SELECT COUNT(*) AS cnt FROM users WHERE referred_by = ?',
    [userId]
  );
  const investedRow = queryOne(
    db,
    `SELECT COUNT(DISTINCT u.id) AS cnt
     FROM users u
     INNER JOIN investments i ON i.user_id = u.id
     WHERE u.referred_by = ?`,
    [userId]
  );
  const bigPlanRow = queryOne(
    db,
    `SELECT COUNT(*) AS cnt
     FROM investments
     WHERE user_id = ? AND (machine_id IN ('biopellet-m2200', 'cryofresh-c9', 'cnc-mill-5x', 'wind-microgrid-w12') OR amount >= 1299)`,
    [userId]
  );
  const hasBigPlanInvestment = Number((bigPlanRow && bigPlanRow.cnt) || 0) > 0;
  return {
    totalReferredCount: Number((totalRow && totalRow.cnt) || 0),
    investedReferredCount: Number((investedRow && investedRow.cnt) || 0),
    hasBigPlanInvestment,
    requiredReferredCount: hasBigPlanInvestment ? 2 : 1
  };
}

function computeWithdrawalLock(db, userId) {
  const now = Date.now();
  const userRow = queryOne(db, 'SELECT withdrawal_unlocked_at FROM users WHERE id = ?', [userId]);
  const adminUnlockedAt = Number((userRow && userRow.withdrawal_unlocked_at) || 0);
  const latestWd = queryOne(
    db,
    `SELECT status, created_at, reviewed_at
     FROM transactions
     WHERE user_id = ?
       AND type = 'withdrawal'
       AND destination IS NOT NULL
       AND status IN ('pending', 'completed')
     ORDER BY created_at DESC
     LIMIT 1`,
    [userId]
  );
  if (!latestWd) {
    return {
      locked: false,
      reason: null,
      unlockAt: null,
      remainingMs: 0,
      lastWithdrawalAt: null,
      adminUnlocked: false
    };
  }
  const baseTime =
    latestWd.status === 'completed'
      ? Number(latestWd.reviewed_at || latestWd.created_at)
      : Number(latestWd.created_at);
  const unlockAt = baseTime + WITHDRAWAL_WEEK_MS;

  if (latestWd.status === 'pending') {
    return {
      locked: true,
      reason: 'pending',
      unlockAt,
      remainingMs: Math.max(0, unlockAt - now),
      lastWithdrawalAt: baseTime,
      adminUnlocked: false
    };
  }

  if (adminUnlockedAt > baseTime) {
    return {
      locked: false,
      reason: null,
      unlockAt: null,
      remainingMs: 0,
      lastWithdrawalAt: baseTime,
      adminUnlocked: true
    };
  }

  if (now < unlockAt) {
    return {
      locked: true,
      reason: 'cooldown',
      unlockAt,
      remainingMs: unlockAt - now,
      lastWithdrawalAt: baseTime,
      adminUnlocked: false
    };
  }

  return {
    locked: false,
    reason: null,
    unlockAt: null,
    remainingMs: 0,
    lastWithdrawalAt: baseTime,
    adminUnlocked: false
  };
}

function buildUserPayloadSql(db, userId) {
  const user = mapUserRow(queryOne(db, 'SELECT * FROM users WHERE id = ?', [userId]));
  if (!user) return null;

  const userInvestments = queryAll(
    db,
    'SELECT * FROM investments WHERE user_id = ? ORDER BY created_at DESC',
    [userId]
  )
    .map(mapInvestmentRow)
    .map(store.computeInvestmentState);

  const userTransactions = queryAll(
    db,
    'SELECT * FROM transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
    [userId]
  ).map(mapTransactionRow);

  const userInquiries = queryAll(
    db,
    'SELECT * FROM inquiries WHERE user_id = ? ORDER BY created_at DESC',
    [userId]
  ).map(mapInquiryRow);

  const activeCapital = store.roundMoney(
    userInvestments.filter((i) => i.status === 'active').reduce((sum, i) => sum + i.amount, 0)
  );
  const dailyProjectedIncome = store.roundMoney(
    userInvestments.filter((i) => i.status === 'active').reduce((sum, i) => sum + i.dailyReturn, 0)
  );
  const pendingClaimable = store.roundMoney(
    userInvestments.reduce((sum, i) => sum + i.claimableAmount, 0)
  );
  const { withdrawableBalance, pendingWithdrawalAmount } = computeWithdrawableBalance(db, user);
  const withdrawalLock = computeWithdrawalLock(db, user.id);
  const referralSummary = buildReferralSummarySql(db, user);

  return {
    user: {
      ...user,
      activeCapital,
      dailyProjectedIncome,
      pendingClaimable,
      withdrawableBalance,
      pendingWithdrawalAmount,
      withdrawalLock
    },
    investments: userInvestments,
    transactions: userTransactions,
    inquiries: userInquiries,
    referralSummary
  };
}

function getPaymentSettings(db) {
  const row = queryOne(db, 'SELECT * FROM payment_settings WHERE id = 1');
  if (!row) {
    return {
      upiId: 'natureplant@upi',
      merchantName: 'NaturePlant Capital',
      customQrData: null,
      updatedAt: Date.now()
    };
  }
  return {
    upiId: row.upi_id,
    merchantName: row.merchant_name,
    customQrData: row.custom_qr_data || null,
    updatedAt: row.updated_at
  };
}

function setPgPoolForTests(mockPool) {
  customPgPool = mockPool || null;
  initDbPromise = null;
}

function resetInitForTests() {
  initDbPromise = null;
}

module.exports = {
  SQLITE_PATH,
  isPostgresEnabled,
  setPgPoolForTests,
  initDatabase,
  resetInitForTests,
  readDb,
  mutateDb,
  queryAll,
  queryOne,
  runSql,
  mapUserRow,
  mapMachineRow,
  mapInvestmentRow,
  mapTransactionRow,
  mapInquiryRow,
  getPaymentSettings,
  generateUniqueReferralCode,
  getInvestedReferralStats,
  computeWithdrawableBalance,
  computeWithdrawalLock,
  buildUserPayloadSql
};
