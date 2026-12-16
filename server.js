const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');
const store = require('./lib/store');
const db = require('./lib/db');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

function getSessionRow(sqlDb, req) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return null;
  const session = db.queryOne(sqlDb, 'SELECT * FROM sessions WHERE token = ?', [token]);
  if (!session) return null;
  const userRow = db.queryOne(sqlDb, 'SELECT * FROM users WHERE id = ?', [session.user_id]);
  if (!userRow) return null;
  return { token, user: db.mapUserRow(userRow) };
}

async function handleApi(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/health') {
    await db.initDatabase();
    return store.sendJson(res, 200, { ok: true, service: 'NaturePlant Capital User API (SQLite)' });
  }

  if (pathname.startsWith('/api/admin/')) {
    return store.sendJson(res, 404, { error: 'API endpoint not found.' });
  }

  if (req.method === 'GET' && pathname === '/api/payment-info') {
    const info = await db.readDb((sqlDb) => db.getPaymentSettings(sqlDb));
    const userQrPath = path.join(PUBLIC_DIR, 'images', 'payment-qr.jpeg');
    const defaultQrUrl = fs.existsSync(userQrPath)
      ? `/images/payment-qr.jpeg?v=${info.updatedAt}`
      : `/api/payment-info/qr?v=${info.updatedAt}`;
    return store.sendJson(res, 200, {
      upiId: info.upiId,
      merchantName: info.merchantName,
      qrImageUrl: info.customQrData || defaultQrUrl
    });
  }

  if (req.method === 'GET' && pathname === '/api/payment-info/qr') {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const amountParam = Number(urlObj.searchParams.get('am'));
    const info = await db.readDb((sqlDb) => db.getPaymentSettings(sqlDb));
    if (info.customQrData && info.customQrData.startsWith('data:image/')) {
      const match = info.customQrData.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (match) {
        res.writeHead(200, { 'Content-Type': match[1], 'Cache-Control': 'no-store' });
        res.end(Buffer.from(match[2], 'base64'));
        return;
      }
    }
    const userQrPath = path.join(PUBLIC_DIR, 'images', 'payment-qr.jpeg');
    if (fs.existsSync(userQrPath)) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
      res.end(fs.readFileSync(userQrPath));
      return;
    }
    let upiUri = `upi://pay?pa=${encodeURIComponent(info.upiId)}&pn=${encodeURIComponent(info.merchantName)}&cu=INR`;
    if (Number.isFinite(amountParam) && amountParam >= 1) {
      upiUri += `&am=${amountParam}`;
    }
    const pngBuffer = await QRCode.toBuffer(upiUri, { width: 420, margin: 2 });
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
    res.end(pngBuffer);
    return;
  }

  if (req.method === 'GET' && pathname === '/api/machines') {
    const payload = await db.readDb((sqlDb) => {
      const machines = db
        .queryAll(sqlDb, 'SELECT * FROM machines ORDER BY min_invest ASC')
        .map(db.mapMachineRow);
      const userCountRow = db.queryOne(sqlDb, 'SELECT COUNT(*) AS cnt FROM users');
      const totalAum = machines.reduce((sum, m) => sum + m.fundedAmount, 0);
      return {
        machines,
        companyStats: {
          totalAum: store.roundMoney(totalAum),
          activeMachines: 148,
          verifiedInvestors: 12480 + Number((userCountRow && userCountRow.cnt) || 0),
          avgUptime: '99.6%'
        }
      };
    });
    return store.sendJson(res, 200, payload);
  }

  // Register (Email + Phone, NO OTP)
  if (req.method === 'POST' && pathname === '/api/auth/register') {
    let body;
    try {
      body = await store.readJsonBody(req);
    } catch (e) {
      return store.sendJson(res, 400, { error: e.message });
    }

    const fullName = String(body.fullName || '').trim();
    const email = store.normalizeEmail(body.email);
    const phone = store.normalizePhone(body.phone);
    const inputRefCode = String(body.referralCode || '').trim().toUpperCase();

    if (fullName.length < 2) {
      return store.sendJson(res, 400, { error: 'Please enter your full name (at least 2 characters).' });
    }
    if (!store.isValidEmail(email)) {
      return store.sendJson(res, 400, { error: 'Please enter a valid email address.' });
    }
    if (!store.isValidPhone(phone)) {
      return store.sendJson(res, 400, { error: 'Please enter a valid phone number (7 to 15 digits).' });
    }

    const outcome = await db.mutateDb((sqlDb) => {
      const existingEmail = db.queryOne(sqlDb, 'SELECT id FROM users WHERE email = ?', [email]);
      if (existingEmail) {
        return {
          status: 409,
          payload: { error: 'An account with this email already exists. Please log in with your email and phone.' }
        };
      }

      const allUsers = db.queryAll(sqlDb, 'SELECT id, phone FROM users');
      if (allUsers.some((u) => store.normalizePhone(u.phone) === phone)) {
        return {
          status: 409,
          payload: { error: 'An account with this phone number already exists. Please log in.' }
        };
      }

      let referrer = null;
      if (inputRefCode) {
        const refRow = db.queryOne(sqlDb, 'SELECT * FROM users WHERE UPPER(referral_code) = ?', [
          inputRefCode
        ]);
        if (!refRow) {
          return {
            status: 400,
            payload: { error: 'Invalid referral code. Leave it blank or enter a valid team referral code.' }
          };
        }
        referrer = db.mapUserRow(refRow);
      }

      const now = Date.now();
      const userId = 'usr_' + crypto.randomBytes(6).toString('hex');
      const ownRefCode = db.generateUniqueReferralCode(sqlDb, fullName);
      const welcomeBonus = referrer ? 100 : 0;

      db.runSql(
        sqlDb,
        `INSERT INTO users (
          id, full_name, email, phone, wallet_balance, total_deposited, total_earned, total_withdrawn, account_status, referral_code, referred_by, referral_earned, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          fullName,
          email,
          phone,
          welcomeBonus,
          welcomeBonus,
          0,
          0,
          'active',
          ownRefCode,
          referrer ? referrer.id : null,
          0,
          now
        ]
      );

      if (welcomeBonus > 0) {
        db.runSql(
          sqlDb,
          `INSERT INTO transactions (
            id, user_id, type, title, amount, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            'txn_' + crypto.randomBytes(6).toString('hex'),
            userId,
            'deposit',
            'Referral Welcome Bonus Credit',
            welcomeBonus,
            'completed',
            now
          ]
        );
      }

      // Award ₹25 instant referral signup bonus to referrer (added to wallet & withdrawable referral income)
      if (referrer) {
        const signupBonus = 25;
        const newRefWallet = store.roundMoney(referrer.walletBalance + signupBonus);
        const newRefEarned = store.roundMoney((referrer.referralEarned || 0) + signupBonus);
        db.runSql(sqlDb, 'UPDATE users SET wallet_balance = ?, referral_earned = ? WHERE id = ?', [
          newRefWallet,
          newRefEarned,
          referrer.id
        ]);
        db.runSql(
          sqlDb,
          `INSERT INTO referral_rewards (
            id, referrer_id, referred_user_id, reward_type, investment_id, invested_amount, reward_amount, description, created_at
          ) VALUES (?, ?, ?, 'signup_bonus', NULL, 0, ?, ?, ?)`,
          [
            'ref_' + crypto.randomBytes(6).toString('hex'),
            referrer.id,
            userId,
            signupBonus,
            `Team signup bonus for inviting ${fullName}`,
            now
          ]
        );
        db.runSql(
          sqlDb,
          `INSERT INTO transactions (
            id, user_id, type, title, amount, status, created_at
          ) VALUES (?, ?, 'referral', ?, ?, 'completed', ?)`,
          [
            'txn_' + crypto.randomBytes(6).toString('hex'),
            referrer.id,
            `Referral Signup Bonus — ${fullName}`,
            signupBonus,
            now
          ]
        );
      }

      const token = crypto.randomBytes(24).toString('hex');
      db.runSql(sqlDb, 'INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)', [token, userId, now]);

      return {
        status: 201,
        payload: {
          token,
          message: referrer
            ? 'Registered with referral code! ₹100 free credit added to your wallet.'
            : 'Account registered successfully without OTP.',
          ...db.buildUserPayloadSql(sqlDb, userId)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  // Login (Email + Phone directly, NO OTP)
  if (req.method === 'POST' && pathname === '/api/auth/login') {
    let body;
    try {
      body = await store.readJsonBody(req);
    } catch (e) {
      return store.sendJson(res, 400, { error: e.message });
    }

    const email = store.normalizeEmail(body.email);
    const phone = store.normalizePhone(body.phone);

    if (!store.isValidEmail(email)) {
      return store.sendJson(res, 400, { error: 'Please enter a valid email address.' });
    }
    if (!store.isValidPhone(phone)) {
      return store.sendJson(res, 400, { error: 'Please enter a valid phone number.' });
    }

    const outcome = await db.mutateDb((sqlDb) => {
      const candidates = db.queryAll(sqlDb, 'SELECT * FROM users WHERE email = ?', [email]);
      const match = candidates.find((u) => store.normalizePhone(u.phone) === phone);
      if (!match) {
        return {
          status: 401,
          payload: { error: 'No matching account found for this email and phone number. Please register first.' }
        };
      }
      if (match.account_status === 'suspended') {
        return {
          status: 403,
          payload: { error: 'Your account is currently suspended by Admin. Please contact Customer Care.' }
        };
      }

      const token = crypto.randomBytes(24).toString('hex');
      db.runSql(sqlDb, 'INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)', [token, match.id, Date.now()]);

      return {
        status: 200,
        payload: {
          token,
          message: 'Logged in instantly without OTP.',
          ...db.buildUserPayloadSql(sqlDb, match.id)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  // Public customer care inquiry
  if (req.method === 'POST' && pathname === '/api/support/public-inquiry') {
    let body;
    try {
      body = await store.readJsonBody(req);
    } catch (e) {
      return store.sendJson(res, 400, { error: e.message });
    }

    const name = String(body.name || '').trim();
    const email = store.normalizeEmail(body.email);
    const phone = store.normalizePhone(body.phone);
    const category = String(body.category || 'Machine Plan Information').trim();
    const subject = String(body.subject || '').trim();
    const message = String(body.message || '').trim();

    if (name.length < 2) {
      return store.sendJson(res, 400, { error: 'Please enter your name.' });
    }
    if (!store.isValidEmail(email)) {
      return store.sendJson(res, 400, { error: 'Please enter a valid email address.' });
    }
    if (subject.length < 3 || message.length < 5) {
      return store.sendJson(res, 400, { error: 'Please enter a subject and inquiry message.' });
    }

    const ticketId = 'NP-SUP-' + Math.floor(1000 + Math.random() * 9000);
    const reply = store.generateSupportReply(category);
    const now = Date.now();

    const inquiry = await db.mutateDb((sqlDb) => {
      db.runSql(
        sqlDb,
        `INSERT INTO inquiries (
          id, user_id, name, email, phone, category, subject, message, contact_preference, status, reply, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [ticketId, null, name, email, phone, category, subject, message, 'Email & Phone', 'Open', reply, now]
      );
      return db.mapInquiryRow(db.queryOne(sqlDb, 'SELECT * FROM inquiries WHERE id = ?', [ticketId]));
    });

    return store.sendJson(res, 201, {
      message: `Inquiry #${ticketId} submitted! Our Customer Care team will reach out shortly.`,
      inquiry
    });
  }

  // Protected user routes
  if (req.method === 'POST' && pathname === '/api/auth/logout') {
    const outcome = await db.mutateDb((sqlDb) => {
      const session = getSessionRow(sqlDb, req);
      if (!session) return { status: 401, payload: { error: 'Authentication required. Please log in.' } };
      db.runSql(sqlDb, 'DELETE FROM sessions WHERE token = ?', [session.token]);
      return { status: 200, payload: { ok: true } };
    });
    return store.sendJson(res, outcome.status, outcome.payload);
  }

  if (req.method === 'GET' && pathname === '/api/auth/me') {
    const outcome = await db.readDb((sqlDb) => {
      const session = getSessionRow(sqlDb, req);
      if (!session) return { status: 401, payload: { error: 'Authentication required. Please log in.' } };
      if (session.user.accountStatus === 'suspended') {
        return { status: 403, payload: { error: 'Account suspended by Admin.' } };
      }
      return { status: 200, payload: db.buildUserPayloadSql(sqlDb, session.user.id) };
    });
    return store.sendJson(res, outcome.status, outcome.payload);
  }

  if (req.method === 'POST' && pathname === '/api/wallet/deposit') {
    let body;
    try {
      body = await store.readJsonBody(req);
    } catch (e) {
      return store.sendJson(res, 400, { error: e.message });
    }

    const amount = store.roundMoney(body.amount);
    const method = 'QR Code';
    const reference = String(body.reference || '').trim().toUpperCase();
    if (!Number.isFinite(amount) || amount < 500 || amount > 100000) {
      return store.sendJson(res, 400, {
        error: 'Add Money amount must be between ₹500 (minimum) and ₹1,00,000 (maximum).'
      });
    }
    if (!/^[A-Z0-9]{8,22}$/.test(reference)) {
      return store.sendJson(res, 400, {
        error: 'UTR number is required! Complete your payment first and enter a valid 8–22 character UTR / Reference ID.'
      });
    }

    const outcome = await db.mutateDb((sqlDb) => {
      const session = getSessionRow(sqlDb, req);
      if (!session) return { status: 401, payload: { error: 'Authentication required. Please log in.' } };
      if (session.user.accountStatus === 'suspended') {
        return { status: 403, payload: { error: 'Account suspended by Admin.' } };
      }

      const duplicateUtr = db.queryOne(
        sqlDb,
        "SELECT id FROM transactions WHERE UPPER(reference) = ? AND status != 'rejected'",
        [reference]
      );
      if (duplicateUtr) {
        return {
          status: 409,
          payload: { error: 'This UTR number has already been submitted. Please enter a unique payment UTR.' }
        };
      }

      db.runSql(
        sqlDb,
        `INSERT INTO transactions (
          id, user_id, type, title, method, reference, amount, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          'txn_' + crypto.randomBytes(6).toString('hex'),
          session.user.id,
          'deposit',
          `Add Money Request (${method} • UTR: ${reference})`,
          method,
          reference,
          amount,
          'pending',
          Date.now()
        ]
      );

      return {
        status: 201,
        payload: {
          message: `Add Money request of ${store.formatINR(amount)} (UTR: ${reference}) submitted! Pending Admin approval.`,
          ...db.buildUserPayloadSql(sqlDb, session.user.id)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  if (req.method === 'POST' && pathname === '/api/wallet/withdraw') {
    let body;
    try {
      body = await store.readJsonBody(req);
    } catch (e) {
      return store.sendJson(res, 400, { error: e.message });
    }

    const amount = store.roundMoney(body.amount);
    const destination = String(body.destination || 'Linked Bank Account').trim();
    if (!Number.isFinite(amount) || amount < 100 || amount > 300) {
      return store.sendJson(res, 400, {
        error: 'Withdrawal amount must be between ₹100 (minimum) and ₹300 (maximum).'
      });
    }

    const outcome = await db.mutateDb((sqlDb) => {
      const session = getSessionRow(sqlDb, req);
      if (!session) return { status: 401, payload: { error: 'Authentication required. Please log in.' } };
      if (session.user.accountStatus === 'suspended') {
        return { status: 403, payload: { error: 'Account suspended by Admin.' } };
      }

      const { withdrawableBalance } = db.computeWithdrawableBalance(sqlDb, session.user);
      if (amount > withdrawableBalance) {
        if (withdrawableBalance < 100) {
          return {
            status: 400,
            payload: {
              error: `You can only withdraw earned machine returns (not added deposit money). Invest in a machine and collect at least ₹100 in returns first. Current return balance: ${store.formatINR(withdrawableBalance)}.`
            }
          };
        }
        return {
          status: 400,
          payload: {
            error: `Insufficient earned return balance. You can withdraw up to ${store.formatINR(withdrawableBalance)} (added money can only be invested).`
          }
        };
      }

      // Only checked AFTER verifying user has the required withdrawable amount
      const refStats = db.getInvestedReferralStats(sqlDb, session.user.id);
      if (refStats.investedReferredCount < 1) {
        return {
          status: 403,
          payload: {
            code: 'REFERRAL_INVESTMENT_REQUIRED',
            totalReferredCount: refStats.totalReferredCount,
            investedReferredCount: 0,
            error:
              refStats.totalReferredCount > 0
                ? 'Your referred friend created an account, but has not invested yet. At least 1 referred friend must complete a machine investment before you can withdraw.'
                : 'To withdraw, at least 1 referred friend must join using your referral code and invest in a machine plan.'
          }
        };
      }

      const newBalance = store.roundMoney(session.user.walletBalance - amount);
      db.runSql(sqlDb, 'UPDATE users SET wallet_balance = ? WHERE id = ?', [newBalance, session.user.id]);
      db.runSql(
        sqlDb,
        `INSERT INTO transactions (
          id, user_id, type, title, destination, amount, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          'txn_' + crypto.randomBytes(6).toString('hex'),
          session.user.id,
          'withdrawal',
          `Withdrawal Request to ${destination}`,
          destination,
          -amount,
          'pending',
          Date.now()
        ]
      );

      return {
        status: 201,
        payload: {
          message: `Withdrawal request of ${store.formatINR(amount)} submitted! Pending Admin approval.`,
          ...db.buildUserPayloadSql(sqlDb, session.user.id)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  if (req.method === 'POST' && pathname === '/api/investments') {
    let body;
    try {
      body = await store.readJsonBody(req);
    } catch (e) {
      return store.sendJson(res, 400, { error: e.message });
    }

    const machineId = String(body.machineId || '').trim();
    const amount = store.roundMoney(body.amount);

    const outcome = await db.mutateDb((sqlDb) => {
      const session = getSessionRow(sqlDb, req);
      if (!session) return { status: 401, payload: { error: 'Authentication required. Please log in.' } };
      if (session.user.accountStatus === 'suspended') {
        return { status: 403, payload: { error: 'Account suspended by Admin.' } };
      }

      const machineRow = db.queryOne(sqlDb, 'SELECT * FROM machines WHERE id = ?', [machineId]);
      if (!machineRow) {
        return { status: 404, payload: { error: 'Selected machine plan was not found.' } };
      }
      const machine = db.mapMachineRow(machineRow);

      if (!Number.isFinite(amount) || amount < machine.minInvest || amount > machine.maxInvest) {
        return {
          status: 400,
          payload: {
            error: `Investment for ${machine.name} must be between ${store.formatINR(machine.minInvest)} and ${store.formatINR(machine.maxInvest)}.`
          }
        };
      }
      if (amount > session.user.walletBalance) {
        return {
          status: 400,
          payload: { error: 'Insufficient wallet balance. Please deposit funds into your wallet first.' }
        };
      }

      const dailyReturn = store.roundMoney(amount * (machine.dailyRatePercent / 100));
      const now = Date.now();
      const newBalance = store.roundMoney(session.user.walletBalance - amount);
      const newFunded = Math.min(machine.totalCapacity, store.roundMoney(machine.fundedAmount + amount));
      const invId = 'inv_' + crypto.randomBytes(6).toString('hex');

      db.runSql(sqlDb, 'UPDATE users SET wallet_balance = ? WHERE id = ?', [newBalance, session.user.id]);
      db.runSql(sqlDb, 'UPDATE machines SET funded_amount = ? WHERE id = ?', [newFunded, machine.id]);
      db.runSql(
        sqlDb,
        `INSERT INTO investments (
          id, user_id, machine_id, machine_name, category, amount, daily_rate_percent, daily_return,
          duration_days, claimed_days, simulated_days, total_claimed, principal_returned, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 'active', ?)`,
        [
          invId,
          session.user.id,
          machine.id,
          machine.name,
          machine.category,
          amount,
          machine.dailyRatePercent,
          dailyReturn,
          machine.durationDays,
          now
        ]
      );
      db.runSql(
        sqlDb,
        `INSERT INTO transactions (
          id, user_id, type, title, amount, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ['txn_' + crypto.randomBytes(6).toString('hex'), session.user.id, 'investment', `Invested in ${machine.name}`, -amount, 'completed', now]
      );

      // Award 10% extra referral profit to referrer when a referred team member invests
      if (session.user.referredBy) {
        const refRow = db.queryOne(sqlDb, 'SELECT * FROM users WHERE id = ?', [session.user.referredBy]);
        if (refRow) {
          const referrer = db.mapUserRow(refRow);
          const commission = store.roundMoney(amount * 0.1);
          if (commission > 0) {
            const newRefWallet = store.roundMoney(referrer.walletBalance + commission);
            const newRefEarned = store.roundMoney((referrer.referralEarned || 0) + commission);
            db.runSql(sqlDb, 'UPDATE users SET wallet_balance = ?, referral_earned = ? WHERE id = ?', [
              newRefWallet,
              newRefEarned,
              referrer.id
            ]);
            db.runSql(
              sqlDb,
              `INSERT INTO referral_rewards (
                id, referrer_id, referred_user_id, reward_type, investment_id, invested_amount, reward_amount, description, created_at
              ) VALUES (?, ?, ?, 'investment_commission', ?, ?, ?, ?, ?)`,
              [
                'ref_' + crypto.randomBytes(6).toString('hex'),
                referrer.id,
                session.user.id,
                invId,
                amount,
                commission,
                `10% team profit on ${session.user.fullName}'s ${store.formatINR(amount)} investment in ${machine.name}`,
                now
              ]
            );
            db.runSql(
              sqlDb,
              `INSERT INTO transactions (
                id, user_id, type, title, amount, status, created_at
              ) VALUES (?, ?, 'referral', ?, ?, 'completed', ?)`,
              [
                'txn_' + crypto.randomBytes(6).toString('hex'),
                referrer.id,
                `10% Team Investment Profit — ${session.user.fullName}`,
                commission,
                now
              ]
            );
          }
        }
      }

      const createdInv = db.mapInvestmentRow(db.queryOne(sqlDb, 'SELECT * FROM investments WHERE id = ?', [invId]));
      const machines = db.queryAll(sqlDb, 'SELECT * FROM machines ORDER BY min_invest ASC').map(db.mapMachineRow);

      return {
        status: 201,
        payload: {
          message: `Successfully invested ${store.formatINR(amount)} in ${machine.name}.`,
          investment: store.computeInvestmentState(createdInv),
          machines,
          ...db.buildUserPayloadSql(sqlDb, session.user.id)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  if (req.method === 'POST' && pathname === '/api/investments/simulate-day') {
    const outcome = await db.mutateDb((sqlDb) => {
      const session = getSessionRow(sqlDb, req);
      if (!session) return { status: 401, payload: { error: 'Authentication required. Please log in.' } };

      const activeRows = db
        .queryAll(sqlDb, "SELECT * FROM investments WHERE user_id = ? AND status = 'active'", [session.user.id])
        .map(db.mapInvestmentRow);

      if (activeRows.length === 0) {
        return { status: 400, payload: { error: 'You have no active machine investments yet.' } };
      }

      activeRows.forEach((inv) => {
        const current = store.computeInvestmentState(inv);
        if (current.elapsedDays < inv.durationDays) {
          db.runSql(sqlDb, 'UPDATE investments SET simulated_days = ? WHERE id = ?', [
            current.elapsedDays + 1,
            inv.id
          ]);
        }
      });

      return {
        status: 200,
        payload: {
          message: 'Advanced active machines by +1 operating day. Claim your accrued returns!',
          ...db.buildUserPayloadSql(sqlDb, session.user.id)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  const claimMatch = pathname.match(/^\/api\/investments\/([^/]+)\/claim$/);
  if (req.method === 'POST' && claimMatch) {
    const invId = claimMatch[1];

    const outcome = await db.mutateDb((sqlDb) => {
      const session = getSessionRow(sqlDb, req);
      if (!session) return { status: 401, payload: { error: 'Authentication required. Please log in.' } };

      const invRow = db.queryOne(sqlDb, 'SELECT * FROM investments WHERE id = ? AND user_id = ?', [
        invId,
        session.user.id
      ]);
      if (!invRow) {
        return { status: 404, payload: { error: 'Investment not found.' } };
      }
      const inv = db.mapInvestmentRow(invRow);
      if (inv.status !== 'active') {
        return { status: 400, payload: { error: 'This machine contract is not currently active.' } };
      }

      const computed = store.computeInvestmentState(inv);
      if (computed.claimableDays <= 0) {
        return {
          status: 400,
          payload: { error: 'No new daily yield ready to claim yet. Click "+1 Operating Day" to test next-day payout.' }
        };
      }

      const payout = computed.claimableAmount;
      const now = Date.now();
      const newClaimedDays = inv.claimedDays + computed.claimableDays;
      const newTotalClaimed = store.roundMoney(inv.totalClaimed + payout);
      let newWallet = store.roundMoney(session.user.walletBalance + payout);
      const newEarned = store.roundMoney(session.user.totalEarned + payout);
      let newStatus = inv.status;
      let principalReturned = inv.principalReturned ? 1 : 0;

      db.runSql(
        sqlDb,
        `INSERT INTO transactions (
          id, user_id, type, title, amount, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          'txn_' + crypto.randomBytes(6).toString('hex'),
          session.user.id,
          'yield',
          `Claimed ${computed.claimableDays}d Yield — ${inv.machineName}`,
          payout,
          'completed',
          now
        ]
      );

      let maturityBonusMsg = '';
      if (newClaimedDays >= inv.durationDays && !inv.principalReturned) {
        principalReturned = 1;
        newStatus = 'completed';
        newWallet = store.roundMoney(newWallet + inv.amount);
        db.runSql(
          sqlDb,
          `INSERT INTO transactions (
            id, user_id, type, title, amount, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            'txn_' + crypto.randomBytes(6).toString('hex'),
            session.user.id,
            'maturity',
            `Principal Returned — ${inv.machineName}`,
            inv.amount,
            'completed',
            now + 1
          ]
        );
        maturityBonusMsg = ` Contract completed and ${store.formatINR(inv.amount)} principal returned!`;
      }

      db.runSql(
        sqlDb,
        `UPDATE investments SET claimed_days = ?, total_claimed = ?, principal_returned = ?, status = ? WHERE id = ?`,
        [newClaimedDays, newTotalClaimed, principalReturned, newStatus, inv.id]
      );
      db.runSql(sqlDb, 'UPDATE users SET wallet_balance = ?, total_earned = ? WHERE id = ?', [
        newWallet,
        newEarned,
        session.user.id
      ]);

      return {
        status: 200,
        payload: {
          message: `Claimed ${store.formatINR(payout)} in machine returns.${maturityBonusMsg}`,
          ...db.buildUserPayloadSql(sqlDb, session.user.id)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  if (req.method === 'GET' && pathname === '/api/support/inquiries') {
    const outcome = await db.readDb((sqlDb) => {
      const session = getSessionRow(sqlDb, req);
      if (!session) return { status: 401, payload: { error: 'Authentication required. Please log in.' } };
      const inquiries = db
        .queryAll(sqlDb, 'SELECT * FROM inquiries WHERE user_id = ? ORDER BY created_at DESC', [session.user.id])
        .map(db.mapInquiryRow);
      return { status: 200, payload: { inquiries } };
    });
    return store.sendJson(res, outcome.status, outcome.payload);
  }

  if (req.method === 'POST' && pathname === '/api/support/inquiries') {
    let body;
    try {
      body = await store.readJsonBody(req);
    } catch (e) {
      return store.sendJson(res, 400, { error: e.message });
    }

    const category = String(body.category || 'Machine Plan Information').trim();
    const subject = String(body.subject || '').trim();
    const message = String(body.message || '').trim();
    const contactPreference = String(body.contactPreference || 'Email & Phone').trim();

    if (subject.length < 3) {
      return store.sendJson(res, 400, { error: 'Please enter a short subject (at least 3 characters).' });
    }
    if (message.length < 5) {
      return store.sendJson(res, 400, { error: 'Please describe your question or inquiry.' });
    }

    const outcome = await db.mutateDb((sqlDb) => {
      const session = getSessionRow(sqlDb, req);
      if (!session) return { status: 401, payload: { error: 'Authentication required. Please log in.' } };

      const ticketId = 'NP-SUP-' + Math.floor(1000 + Math.random() * 9000);
      const reply = store.generateSupportReply(category);
      const now = Date.now();

      db.runSql(
        sqlDb,
        `INSERT INTO inquiries (
          id, user_id, name, email, phone, category, subject, message, contact_preference, status, reply, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Open', ?, ?)`,
        [
          ticketId,
          session.user.id,
          session.user.fullName,
          session.user.email,
          session.user.phone,
          category,
          subject,
          message,
          contactPreference,
          reply,
          now
        ]
      );

      const inquiry = db.mapInquiryRow(db.queryOne(sqlDb, 'SELECT * FROM inquiries WHERE id = ?', [ticketId]));
      return {
        status: 201,
        payload: {
          message: `Support ticket #${ticketId} created! Instant guidance added below.`,
          inquiry,
          ...db.buildUserPayloadSql(sqlDb, session.user.id)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  return store.sendJson(res, 404, { error: 'API endpoint not found.' });
}

async function handleUserRequest(req, res, customPathname) {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = customPathname || urlObj.pathname;

  if (pathname.startsWith('/api/')) {
    await handleApi(req, res, pathname);
    return;
  }

  store.serveStaticDir(PUBLIC_DIR, req, res, pathname, 'index.html');
}

const server = http.createServer((req, res) => handleUserRequest(req, res));

if (require.main === module) {
  db.initDatabase().then(() => {
    server.listen(PORT, () => {
      console.log(`NaturePlant User Website running at http://localhost:${PORT}`);
      console.log(`Connected to SQLite database: ${db.SQLITE_PATH}`);
    });
  });
}

module.exports = { server, handleUserRequest };
