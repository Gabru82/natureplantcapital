const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'db.json');

const MACHINE_CATALOG = [
  {
    id: 'agro-solar-x400',
    name: 'AgroSolar Dehydrator X400',
    category: 'Agri-Tech Processing',
    location: 'Pune Solar Industrial Park, IN',
    image: '/images/plan-1-sprout.jpg',
    scaleLabel: 'Tier 1 • 1.6x in 10 Days • 1 Ref',
    minInvest: 299,
    maxInvest: 2500,
    dailyRatePercent: 6.0,
    durationDays: 10,
    totalCapacity: 300000,
    fundedAmount: 225000,
    uptime: '99.4%',
    badge: '₹299 → ₹478.40 (1.6x)',
    description:
      'Solar-thermal crop dehydrator leased to spice and fruit cooperatives with fixed daily processing payouts.',
    specs: ['400 kg/cycle throughput', '1.6x return in 10 days', 'Needs 1 friend investment to withdraw']
  },
  {
    id: 'hydrogrow-v8',
    name: 'HydroGrow Vertical Pod V8',
    category: 'Automated Hydroponics',
    location: 'Bengaluru Agri-Zone, IN',
    image: '/images/plan-2-hydro.jpg',
    scaleLabel: 'Tier 2 • 1.7x in 10 Days • 1 Ref',
    minInvest: 599,
    maxInvest: 5000,
    dailyRatePercent: 7.0,
    durationDays: 10,
    totalCapacity: 600000,
    fundedAmount: 456000,
    uptime: '99.7%',
    badge: '₹599 → ₹1,018.30 (1.7x)',
    description:
      'Climate-controlled hydroponic tower supplying culinary greens and botanicals to Tier-1 hospitality chains.',
    specs: ['Automated nutrient dosing', '1.7x return in 10 days', 'Needs 1 friend investment to withdraw']
  },
  {
    id: 'biopellet-m2200',
    name: 'BioPellet Press M-2200',
    category: 'Biomass Clean Energy',
    location: 'Nagpur Bio-Cluster, IN',
    image: '/images/plan-3-pellet.jpg',
    scaleLabel: 'Tier 3 • 1.8x in 16 Days • 2 Refs',
    minInvest: 1299,
    maxInvest: 15000,
    dailyRatePercent: 5.0,
    durationDays: 16,
    totalCapacity: 1200000,
    fundedAmount: 876000,
    uptime: '99.1%',
    badge: '₹1,299 → ₹2,338.20 (1.8x)',
    description:
      'High-tonnage agricultural waste pelletizer turning rice husk and bagasse into industrial boiler fuel.',
    specs: ['2.2 tons/hour output', '1.8x return in 16 days', 'Needs 2 friend investments to withdraw']
  },
  {
    id: 'cryofresh-c9',
    name: 'CryoFresh Cold-Chain Unit C9',
    category: 'Cold Storage Logistics',
    location: 'Nashik Logistics Hub, IN',
    image: '/images/plan-4-coldhub.jpg',
    scaleLabel: 'Tier 4 • 1.85x in 17 Days • 2 Refs',
    minInvest: 2499,
    maxInvest: 30000,
    dailyRatePercent: 5.0,
    durationDays: 17,
    totalCapacity: 2500000,
    fundedAmount: 1850000,
    uptime: '99.8%',
    badge: '₹2,499 → ₹4,623.15 (1.85x)',
    description:
      'Solar cold-storage unit leased to pharmaceutical distributors and perishable food exporters.',
    specs: ['-20°C to +8°C dual zone', '1.85x return in 17 days', 'Needs 2 friend investments to withdraw']
  },
  {
    id: 'cnc-mill-5x',
    name: 'CNC Precision Mill Pro-5X',
    category: 'Precision Manufacturing',
    location: 'Chennai Auto Corridor, IN',
    image: '/images/plan-5-cnc.jpg',
    scaleLabel: 'Tier 5 • 1.9x in 18 Days • 2 Refs',
    minInvest: 4999,
    maxInvest: 60000,
    dailyRatePercent: 5.0,
    durationDays: 18,
    totalCapacity: 5000000,
    fundedAmount: 3650000,
    uptime: '99.5%',
    badge: '₹4,999 → ₹9,498.10 (1.9x)',
    description:
      '5-axis industrial CNC machining center producing EV drivetrain parts under multi-year factory leases.',
    specs: ['0.002mm precision tolerance', '1.9x return in 18 days', 'Needs 2 friend investments to withdraw']
  },
  {
    id: 'wind-microgrid-w12',
    name: 'WindTurbine Micro-Grid W12',
    category: 'Renewable Power Asset',
    location: 'Kutch Wind Corridor, IN',
    image: '/images/plan-6-megaplant.jpg',
    scaleLabel: 'Tier 6 • 2.0x in 20 Days • 2 Refs',
    minInvest: 9999,
    maxInvest: 150000,
    dailyRatePercent: 5.0,
    durationDays: 20,
    totalCapacity: 9000000,
    fundedAmount: 6840000,
    uptime: '99.9%',
    badge: '₹9,999 → ₹19,998 (2.0x)',
    description:
      'Utility-grade micro-wind array selling clean power directly to industrial data centers and factories.',
    specs: ['120 kW peak generation', '2.0x return in 20 days', 'Needs 2 friend investments to withdraw']
  }
];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function normalizePhone(phone) {
  return String(phone || '').replace(/[\s\-().]/g, '').trim();
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isValidPhone(phone) {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

function roundMoney(num) {
  return Math.round((Number(num) + Number.EPSILON) * 100) / 100;
}

function formatINR(amount) {
  return '₹' + Number(amount || 0).toLocaleString('en-IN');
}

function createInitialDb() {
  return {
    currency: 'INR',
    catalogVersion: 4,
    machines: MACHINE_CATALOG,
    users: [],
    sessions: {},
    adminSessions: {},
    investments: [],
    transactions: [],
    inquiries: []
  };
}

function loadDb() {
  ensureDataDir();
  if (!fs.existsSync(DB_PATH)) {
    const initialDb = createInitialDb();
    fs.writeFileSync(DB_PATH, JSON.stringify(initialDb, null, 2));
    return initialDb;
  }
  try {
    const raw = fs.readFileSync(DB_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed.currency !== 'INR' || parsed.catalogVersion !== 4) {
      const migrated = createInitialDb();
      fs.writeFileSync(DB_PATH, JSON.stringify(migrated, null, 2));
      return migrated;
    }
    if (!parsed.machines || parsed.machines.length === 0) {
      parsed.machines = MACHINE_CATALOG;
    } else {
      parsed.machines = parsed.machines.map((m) => {
        const def = MACHINE_CATALOG.find((c) => c.id === m.id);
        return def ? { ...m, image: def.image, scaleLabel: def.scaleLabel } : m;
      });
    }
    parsed.users = parsed.users || [];
    parsed.sessions = parsed.sessions || {};
    parsed.adminSessions = parsed.adminSessions || {};
    parsed.investments = parsed.investments || [];
    parsed.transactions = parsed.transactions || [];
    parsed.inquiries = parsed.inquiries || [];
    return parsed;
  } catch (err) {
    const fallback = createInitialDb();
    fs.writeFileSync(DB_PATH, JSON.stringify(fallback, null, 2));
    return fallback;
  }
}

function saveDb(db) {
  ensureDataDir();
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}

function computeInvestmentState(inv) {
  const realElapsedDays = Math.floor((Date.now() - inv.createdAt) / (24 * 60 * 60 * 1000));
  const totalElapsedDays = Math.min(
    inv.durationDays,
    Math.max(realElapsedDays, inv.simulatedDays || 0)
  );
  const claimableDays = Math.max(0, totalElapsedDays - inv.claimedDays);
  const claimableAmount = roundMoney(claimableDays * inv.dailyReturn);
  const totalProfitAtMaturity = roundMoney(inv.dailyReturn * inv.durationDays);
  const totalPayoutAtMaturity = roundMoney(inv.amount + totalProfitAtMaturity);

  return {
    ...inv,
    elapsedDays: totalElapsedDays,
    claimableDays,
    claimableAmount,
    totalProfitAtMaturity,
    totalPayoutAtMaturity,
    progressPercent: Math.min(100, Math.round((inv.claimedDays / inv.durationDays) * 100))
  };
}

function buildUserPayload(db, user) {
  const userInvestments = db.investments
    .filter((i) => i.userId === user.id)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(computeInvestmentState);

  const userTransactions = db.transactions
    .filter((t) => t.userId === user.id)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 50);

  const userInquiries = (db.inquiries || [])
    .filter((inq) => inq.userId === user.id)
    .sort((a, b) => b.createdAt - a.createdAt);

  const activeCapital = roundMoney(
    userInvestments
      .filter((i) => i.status === 'active')
      .reduce((sum, i) => sum + i.amount, 0)
  );
  const dailyProjectedIncome = roundMoney(
    userInvestments
      .filter((i) => i.status === 'active')
      .reduce((sum, i) => sum + i.dailyReturn, 0)
  );
  const pendingClaimable = roundMoney(
    userInvestments.reduce((sum, i) => sum + i.claimableAmount, 0)
  );

  return {
    user: {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      walletBalance: roundMoney(user.walletBalance),
      totalDeposited: roundMoney(user.totalDeposited),
      totalEarned: roundMoney(user.totalEarned),
      totalWithdrawn: roundMoney(user.totalWithdrawn || 0),
      activeCapital,
      dailyProjectedIncome,
      pendingClaimable,
      createdAt: user.createdAt
    },
    investments: userInvestments,
    transactions: userTransactions,
    inquiries: userInquiries
  };
}

function generateSupportReply(category) {
  const map = {
    'Machine Plan Information':
      'Tier 1 (₹299 -> ₹478.40, 1.6x) & Tier 2 (₹599 -> ₹1,018.30, 1.7x) complete in 10 days and require 1 referred friend investment to withdraw. Larger plans (₹1,299 to ₹9,999) earn 1.8x to 2.0x and require 2 referred friends invested to withdraw.',
    'Deposit / Add Money Help':
      'You can submit an Add Money request between ₹500 (minimum) and ₹1,00,000 (maximum) by scanning our Payment QR code and entering your UTR number. Once verified by Admin, your wallet is credited immediately.',
    'Withdrawal / Payout Status':
      'Only earned machine returns and referral income can be withdrawn (minimum ₹100, up to your full available withdrawable balance). Users can withdraw once every week (7-day unlock timer after withdrawal). Tier 1-2 plans require 1 referred friend investment; larger plans (1.8x-2.0x) require 2 referred friend investments.',
    'Daily Return / Yield Query':
      'Daily returns accrue in "My Machines" and can be claimed directly to your wallet. At plan completion, 100% of your invested principal is returned automatically.',
    'Account & Login Help':
      'NaturePlant Capital uses direct Email + Phone login with no OTP required. Our support desk is reviewing your account inquiry.'
  };
  return (
    map[category] ||
    'Thank you for contacting NaturePlant Customer Care. A dedicated advisor has received your inquiry and will respond within 15 minutes.'
  );
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString();
      if (body.length > 1e6) {
        reject(new Error('Request payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(payload));
}

function serveStaticDir(publicDir, req, res, pathname, fallbackFile = 'index.html') {
  const cleanPath = pathname === '/' ? `/${fallbackFile}` : pathname;
  const safePath = path.normalize(cleanPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(publicDir, safePath);

  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      if (err.code === 'ENOENT') {
        fs.readFile(path.join(publicDir, fallbackFile), (idxErr, idxContent) => {
          if (idxErr) {
            res.writeHead(404);
            res.end('Not Found');
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(idxContent);
        });
        return;
      }
      res.writeHead(500);
      res.end('Server Error');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(content);
  });
}

module.exports = {
  DB_PATH,
  MACHINE_CATALOG,
  normalizePhone,
  normalizeEmail,
  isValidEmail,
  isValidPhone,
  roundMoney,
  formatINR,
  createInitialDb,
  loadDb,
  saveDb,
  computeInvestmentState,
  buildUserPayload,
  generateSupportReply,
  readJsonBody,
  sendJson,
  serveStaticDir
};
