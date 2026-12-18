const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');
const store = require('./lib/store');
const db = require('./lib/db');

const ADMIN_PORT = process.env.PORT || process.env.ADMIN_PORT || 4000;
const ADMIN_PUBLIC_DIR = path.join(__dirname, 'admin-panel', 'public');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@natureplant.io';
const ADMIN_PASSCODE = process.env.ADMIN_PASSCODE || 'admin123';

function getAdminSession(sqlDb, req) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return null;
  const row = db.queryOne(sqlDb, 'SELECT * FROM admin_sessions WHERE token = ?', [token]);
  if (!row) return null;
  return { token: row.token, adminEmail: row.admin_email };
}

function buildAdminPayloadSql(sqlDb) {
  const users = db.queryAll(sqlDb, 'SELECT * FROM users ORDER BY created_at DESC').map(db.mapUserRow);
  const userMap = new Map(users.map((u) => [u.id, u]));

  const enrichTxn = (t) => {
    const u = userMap.get(t.userId);
    return {
      ...t,
      userName: u ? u.fullName : 'Unknown User',
      userEmail: u ? u.email : '',
      userPhone: u ? u.phone : ''
    };
  };

  const allTransactions = db
    .queryAll(sqlDb, 'SELECT * FROM transactions ORDER BY created_at DESC')
    .map(db.mapTransactionRow)
    .map(enrichTxn);

  const pendingDeposits = allTransactions.filter((t) => t.type === 'deposit' && t.status === 'pending');
  const pendingWithdrawals = allTransactions.filter(
    (t) => t.type === 'withdrawal' && t.status === 'pending'
  );

  const allInvestments = db
    .queryAll(sqlDb, 'SELECT * FROM investments ORDER BY created_at DESC')
    .map(db.mapInvestmentRow)
    .map((inv) => {
      const u = userMap.get(inv.userId);
      return {
        ...store.computeInvestmentState(inv),
        userName: u ? u.fullName : 'Unknown User',
        userEmail: u ? u.email : '',
        userPhone: u ? u.phone : ''
      };
    });

  const usersSummary = users.map((u) => {
    const userInvestments = allInvestments.filter((i) => i.userId === u.id);
    const activeInvs = userInvestments.filter((i) => i.status === 'active');
    const userTxns = allTransactions.filter((t) => t.userId === u.id);
    const teamMembersCount = users.filter((member) => member.referredBy === u.id).length;
    return {
      ...u,
      activeInvestmentsCount: activeInvs.length,
      totalInvestmentsCount: userInvestments.length,
      activeCapital: store.roundMoney(activeInvs.reduce((s, i) => s + i.amount, 0)),
      totalInvestedAllTime: store.roundMoney(userInvestments.reduce((s, i) => s + i.amount, 0)),
      teamMembersCount,
      storedInvestments: userInvestments,
      pendingRequestsCount: userTxns.filter((t) => t.status === 'pending').length,
      withdrawalLock: db.computeWithdrawalLock(sqlDb, u.id)
    };
  });

  const machines = db.queryAll(sqlDb, 'SELECT * FROM machines ORDER BY min_invest ASC').map(db.mapMachineRow);
  const inquiries = db.queryAll(sqlDb, 'SELECT * FROM inquiries ORDER BY created_at DESC').map(db.mapInquiryRow);

  const totalActiveCapital = store.roundMoney(
    allInvestments.filter((i) => i.status === 'active').reduce((s, i) => s + i.amount, 0)
  );
  const totalApprovedDeposits = store.roundMoney(
    allTransactions
      .filter((t) => t.type === 'deposit' && t.status === 'completed')
      .reduce((s, t) => s + t.amount, 0)
  );
  const totalApprovedWithdrawals = store.roundMoney(
    allTransactions
      .filter((t) => t.type === 'withdrawal' && t.status === 'completed')
      .reduce((s, t) => s + Math.abs(t.amount), 0)
  );

  return {
    stats: {
      totalUsers: users.length,
      activeUsersCount: users.filter((u) => u.accountStatus !== 'suspended').length,
      pendingDepositsCount: pendingDeposits.length,
      pendingDepositsAmount: store.roundMoney(pendingDeposits.reduce((s, t) => s + t.amount, 0)),
      pendingWithdrawalsCount: pendingWithdrawals.length,
      pendingWithdrawalsAmount: store.roundMoney(
        pendingWithdrawals.reduce((s, t) => s + Math.abs(t.amount), 0)
      ),
      activeInvestmentsCount: allInvestments.filter((i) => i.status === 'active').length,
      totalStoredInvestmentsCount: allInvestments.length,
      totalActiveCapital,
      totalApprovedDeposits,
      totalApprovedWithdrawals,
      openInquiriesCount: inquiries.filter((i) => i.status !== 'Answered').length
    },
    pendingDeposits,
    pendingWithdrawals,
    investments: allInvestments,
    transactions: allTransactions,
    users: usersSummary,
    machines,
    inquiries,
    paymentSettings: db.getPaymentSettings(sqlDb)
  };
}

function applyTransactionDecisionSql(sqlDb, txnRow, decision) {
  if (!txnRow || txnRow.status !== 'pending') {
    return { error: 'Request is not pending.' };
  }
  const userRow = db.queryOne(sqlDb, 'SELECT * FROM users WHERE id = ?', [txnRow.user_id]);
  if (!userRow) {
    return { error: 'Associated user account not found.' };
  }
  const user = db.mapUserRow(userRow);
  const now = Date.now();

  if (decision === 'approve') {
    if (txnRow.type === 'deposit') {
      const newBal = store.roundMoney(user.walletBalance + txnRow.amount);
      const newDep = store.roundMoney(user.totalDeposited + txnRow.amount);
      db.runSql(sqlDb, 'UPDATE users SET wallet_balance = ?, total_deposited = ? WHERE id = ?', [
        newBal,
        newDep,
        user.id
      ]);
      db.runSql(sqlDb, "UPDATE transactions SET status = 'completed', reviewed_at = ? WHERE id = ?", [
        now,
        txnRow.id
      ]);

      // Award ₹25 one-time referral bonus to referrer when a referred friend adds money for the first time
      if (user.referredBy) {
        const refRow = db.queryOne(sqlDb, 'SELECT * FROM users WHERE id = ?', [user.referredBy]);
        const alreadyGotDepositBonus = db.queryOne(
          sqlDb,
          "SELECT id FROM referral_rewards WHERE referrer_id = ? AND referred_user_id = ? AND reward_type IN ('deposit_bonus', 'signup_bonus')",
          [user.referredBy, user.id]
        );
        if (refRow && !alreadyGotDepositBonus) {
          const referrer = db.mapUserRow(refRow);
          const depositBonus = 25;
          const newRefWallet = store.roundMoney(referrer.walletBalance + depositBonus);
          const newRefEarned = store.roundMoney((referrer.referralEarned || 0) + depositBonus);
          db.runSql(sqlDb, 'UPDATE users SET wallet_balance = ?, referral_earned = ? WHERE id = ?', [
            newRefWallet,
            newRefEarned,
            referrer.id
          ]);
          db.runSql(
            sqlDb,
            `INSERT INTO referral_rewards (
              id, referrer_id, referred_user_id, reward_type, investment_id, invested_amount, reward_amount, description, created_at
            ) VALUES (?, ?, ?, 'deposit_bonus', NULL, ?, ?, ?, ?)`,
            [
              'ref_' + crypto.randomBytes(6).toString('hex'),
              referrer.id,
              user.id,
              txnRow.amount,
              depositBonus,
              `One-time ₹25 bonus for ${user.fullName}'s first add money (${store.formatINR(txnRow.amount)})`,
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
              `Referral First Deposit Bonus — ${user.fullName}`,
              depositBonus,
              now
            ]
          );
        }
      }

      return { ok: true, message: `Approved ${store.formatINR(txnRow.amount)} deposit for ${user.fullName}.` };
    }
    if (txnRow.type === 'withdrawal') {
      const wdAmt = Math.abs(txnRow.amount);
      const newWithdrawn = store.roundMoney(user.totalWithdrawn + wdAmt);
      db.runSql(sqlDb, 'UPDATE users SET total_withdrawn = ? WHERE id = ?', [newWithdrawn, user.id]);
      db.runSql(sqlDb, "UPDATE transactions SET status = 'completed', reviewed_at = ? WHERE id = ?", [
        now,
        txnRow.id
      ]);
      return { ok: true, message: `Approved ${store.formatINR(wdAmt)} withdrawal for ${user.fullName}.` };
    }
  } else if (decision === 'reject') {
    if (txnRow.type === 'deposit') {
      db.runSql(sqlDb, "UPDATE transactions SET status = 'rejected', reviewed_at = ? WHERE id = ?", [
        now,
        txnRow.id
      ]);
      return { ok: true, message: `Rejected ${store.formatINR(txnRow.amount)} deposit request.` };
    }
    if (txnRow.type === 'withdrawal') {
      const wdAmt = Math.abs(txnRow.amount);
      const refundedBal = store.roundMoney(user.walletBalance + wdAmt);
      db.runSql(sqlDb, 'UPDATE users SET wallet_balance = ? WHERE id = ?', [refundedBal, user.id]);
      db.runSql(sqlDb, "UPDATE transactions SET status = 'rejected', reviewed_at = ? WHERE id = ?", [
        now,
        txnRow.id
      ]);
      return {
        ok: true,
        message: `Rejected withdrawal and refunded ${store.formatINR(wdAmt)} back to ${user.fullName}'s wallet.`
      };
    }
  }
  return { error: 'Unsupported request type or decision.' };
}

async function handleAdminApi(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/health') {
    await db.initDatabase();
    return store.sendJson(res, 200, { ok: true, service: 'NaturePlant Admin Panel API (SQLite)' });
  }

  if (req.method === 'POST' && pathname === '/api/admin/login') {
    let body;
    try {
      body = await store.readJsonBody(req);
    } catch (e) {
      return store.sendJson(res, 400, { error: e.message });
    }

    const email = store.normalizeEmail(body.email);
    const passcode = String(body.passcode || '').trim();
    if (email !== ADMIN_EMAIL || passcode !== ADMIN_PASSCODE) {
      return store.sendJson(res, 401, { error: 'Invalid admin email or passcode.' });
    }

    const outcome = await db.mutateDb((sqlDb) => {
      const token = 'adm_' + crypto.randomBytes(24).toString('hex');
      db.runSql(sqlDb, 'INSERT INTO admin_sessions (token, admin_email, created_at) VALUES (?, ?, ?)', [
        token,
        email,
        Date.now()
      ]);
      return {
        token,
        admin: { email },
        message: 'Signed in to Admin Panel.',
        ...buildAdminPayloadSql(sqlDb)
      };
    });

    return store.sendJson(res, 200, outcome);
  }

  if (req.method === 'POST' && pathname === '/api/admin/logout') {
    const outcome = await db.mutateDb((sqlDb) => {
      const adm = getAdminSession(sqlDb, req);
      if (!adm) return { status: 401, payload: { error: 'Admin authentication required.' } };
      db.runSql(sqlDb, 'DELETE FROM admin_sessions WHERE token = ?', [adm.token]);
      return { status: 200, payload: { ok: true } };
    });
    return store.sendJson(res, outcome.status, outcome.payload);
  }

  if (req.method === 'GET' && pathname === '/api/admin/overview') {
    const outcome = await db.readDb((sqlDb) => {
      const adm = getAdminSession(sqlDb, req);
      if (!adm) return { status: 401, payload: { error: 'Admin authentication required.' } };
      return { status: 200, payload: buildAdminPayloadSql(sqlDb) };
    });
    return store.sendJson(res, outcome.status, outcome.payload);
  }

  if (req.method === 'POST' && pathname === '/api/admin/requests/approve-all') {
    let body;
    try {
      body = await store.readJsonBody(req);
    } catch (e) {
      return store.sendJson(res, 400, { error: e.message });
    }
    const targetType = String(body.type || 'all');

    const outcome = await db.mutateDb((sqlDb) => {
      const adm = getAdminSession(sqlDb, req);
      if (!adm) return { status: 401, payload: { error: 'Admin authentication required.' } };

      const pendingRows = db.queryAll(sqlDb, "SELECT * FROM transactions WHERE status = 'pending'");
      let approvedCount = 0;
      pendingRows.forEach((txn) => {
        if (targetType === 'all' || txn.type === targetType) {
          const resDecision = applyTransactionDecisionSql(sqlDb, txn, 'approve');
          if (resDecision.ok) approvedCount += 1;
        }
      });
      if (approvedCount === 0) {
        return { status: 400, payload: { error: 'No pending requests found to approve.' } };
      }
      return {
        status: 200,
        payload: {
          message: `Approved ${approvedCount} pending request(s).`,
          ...buildAdminPayloadSql(sqlDb)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  const reqMatch = pathname.match(/^\/api\/admin\/requests\/([^/]+)\/(approve|reject)$/);
  if (req.method === 'POST' && reqMatch) {
    const txnId = reqMatch[1];
    const decision = reqMatch[2];

    const outcome = await db.mutateDb((sqlDb) => {
      const adm = getAdminSession(sqlDb, req);
      if (!adm) return { status: 401, payload: { error: 'Admin authentication required.' } };

      const txn = db.queryOne(sqlDb, 'SELECT * FROM transactions WHERE id = ?', [txnId]);
      if (!txn) {
        return { status: 404, payload: { error: 'Request transaction not found.' } };
      }
      const resDecision = applyTransactionDecisionSql(sqlDb, txn, decision);
      if (resDecision.error) {
        return { status: 400, payload: { error: resDecision.error } };
      }
      return {
        status: 200,
        payload: {
          message: resDecision.message,
          ...buildAdminPayloadSql(sqlDb)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  const invActionMatch = pathname.match(/^\/api\/admin\/investments\/([^/]+)\/action$/);
  if (req.method === 'POST' && invActionMatch) {
    const invId = invActionMatch[1];
    let body;
    try {
      body = await store.readJsonBody(req);
    } catch (e) {
      return store.sendJson(res, 400, { error: e.message });
    }
    const action = String(body.action || '');

    const outcome = await db.mutateDb((sqlDb) => {
      const adm = getAdminSession(sqlDb, req);
      if (!adm) return { status: 401, payload: { error: 'Admin authentication required.' } };

      const invRow = db.queryOne(sqlDb, 'SELECT * FROM investments WHERE id = ?', [invId]);
      if (!invRow) {
        return { status: 404, payload: { error: 'Investment not found.' } };
      }
      const inv = db.mapInvestmentRow(invRow);
      const userRow = db.queryOne(sqlDb, 'SELECT * FROM users WHERE id = ?', [inv.userId]);
      const invUser = db.mapUserRow(userRow);
      let msg = '';

      if (action === 'pause' && inv.status === 'active') {
        db.runSql(sqlDb, "UPDATE investments SET status = 'paused' WHERE id = ?", [inv.id]);
        msg = `Paused ${inv.machineName} contract.`;
      } else if (action === 'resume' && inv.status === 'paused') {
        db.runSql(sqlDb, "UPDATE investments SET status = 'active' WHERE id = ?", [inv.id]);
        msg = `Resumed ${inv.machineName} contract.`;
      } else if (action === 'simulate-day' && inv.status === 'active') {
        const computed = store.computeInvestmentState(inv);
        if (computed.elapsedDays < inv.durationDays) {
          db.runSql(sqlDb, 'UPDATE investments SET simulated_days = ? WHERE id = ?', [
            computed.elapsedDays + 1,
            inv.id
          ]);
        }
        msg = `Advanced ${inv.machineName} by +1 operating day.`;
      } else if (action === 'complete' && (inv.status === 'active' || inv.status === 'paused')) {
        db.runSql(sqlDb, "UPDATE investments SET status = 'completed', principal_returned = 1 WHERE id = ?", [
          inv.id
        ]);
        if (!inv.principalReturned && invUser) {
          const newBal = store.roundMoney(invUser.walletBalance + inv.amount);
          db.runSql(sqlDb, 'UPDATE users SET wallet_balance = ? WHERE id = ?', [newBal, invUser.id]);
          db.runSql(
            sqlDb,
            `INSERT INTO transactions (id, user_id, type, title, amount, status, created_at)
             VALUES (?, ?, 'maturity', ?, ?, 'completed', ?)`,
            [
              'txn_' + crypto.randomBytes(6).toString('hex'),
              invUser.id,
              `Admin Completed & Returned Principal — ${inv.machineName}`,
              inv.amount,
              Date.now()
            ]
          );
        }
        msg = `Completed ${inv.machineName} and returned ${store.formatINR(inv.amount)} principal.`;
      } else if (action === 'cancel' && (inv.status === 'active' || inv.status === 'paused')) {
        db.runSql(sqlDb, "UPDATE investments SET status = 'cancelled', principal_returned = 1 WHERE id = ?", [
          inv.id
        ]);
        if (!inv.principalReturned && invUser) {
          const newBal = store.roundMoney(invUser.walletBalance + inv.amount);
          db.runSql(sqlDb, 'UPDATE users SET wallet_balance = ? WHERE id = ?', [newBal, invUser.id]);
          db.runSql(
            sqlDb,
            `INSERT INTO transactions (id, user_id, type, title, amount, status, created_at)
             VALUES (?, ?, 'maturity', ?, ?, 'completed', ?)`,
            [
              'txn_' + crypto.randomBytes(6).toString('hex'),
              invUser.id,
              `Admin Cancelled & Refunded — ${inv.machineName}`,
              inv.amount,
              Date.now()
            ]
          );
        }
        msg = `Cancelled ${inv.machineName} and refunded ${store.formatINR(inv.amount)}.`;
      } else {
        return { status: 400, payload: { error: 'Action cannot be applied to current investment status.' } };
      }

      return {
        status: 200,
        payload: { message: msg, ...buildAdminPayloadSql(sqlDb) }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  const machineMatch = pathname.match(/^\/api\/admin\/machines\/([^/]+)$/);
  if (req.method === 'PATCH' && machineMatch) {
    const mId = machineMatch[1];
    let body;
    try {
      body = await store.readJsonBody(req);
    } catch (e) {
      return store.sendJson(res, 400, { error: e.message });
    }

    const outcome = await db.mutateDb((sqlDb) => {
      const adm = getAdminSession(sqlDb, req);
      if (!adm) return { status: 401, payload: { error: 'Admin authentication required.' } };

      const machineRow = db.queryOne(sqlDb, 'SELECT * FROM machines WHERE id = ?', [mId]);
      if (!machineRow) return { status: 404, payload: { error: 'Machine plan not found.' } };
      const m = db.mapMachineRow(machineRow);

      const minInvest = body.minInvest !== undefined ? store.roundMoney(body.minInvest) : m.minInvest;
      const maxInvest = body.maxInvest !== undefined ? store.roundMoney(body.maxInvest) : m.maxInvest;
      const dailyRatePercent =
        body.dailyRatePercent !== undefined ? Number(body.dailyRatePercent) : m.dailyRatePercent;
      const durationDays =
        body.durationDays !== undefined ? parseInt(body.durationDays, 10) : m.durationDays;

      db.runSql(
        sqlDb,
        'UPDATE machines SET min_invest = ?, max_invest = ?, daily_rate_percent = ?, duration_days = ? WHERE id = ?',
        [minInvest, maxInvest, dailyRatePercent, durationDays, mId]
      );

      return {
        status: 200,
        payload: {
          message: `Updated plan parameters for ${m.name}.`,
          ...buildAdminPayloadSql(sqlDb)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  // Update user account details or suspend/activate account
  const userEditMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (req.method === 'PATCH' && userEditMatch) {
    const uId = userEditMatch[1];
    let body;
    try {
      body = await store.readJsonBody(req);
    } catch (e) {
      return store.sendJson(res, 400, { error: e.message });
    }

    const outcome = await db.mutateDb((sqlDb) => {
      const adm = getAdminSession(sqlDb, req);
      if (!adm) return { status: 401, payload: { error: 'Admin authentication required.' } };

      const row = db.queryOne(sqlDb, 'SELECT * FROM users WHERE id = ?', [uId]);
      if (!row) return { status: 404, payload: { error: 'User not found.' } };
      const u = db.mapUserRow(row);

      const fullName = body.fullName !== undefined ? String(body.fullName).trim() : u.fullName;
      const email = body.email !== undefined ? store.normalizeEmail(body.email) : u.email;
      const phone = body.phone !== undefined ? store.normalizePhone(body.phone) : u.phone;
      const accountStatus =
        body.accountStatus === 'suspended' || body.accountStatus === 'active'
          ? body.accountStatus
          : u.accountStatus;

      if (fullName.length < 2) return { status: 400, payload: { error: 'Invalid full name.' } };
      if (!store.isValidEmail(email)) return { status: 400, payload: { error: 'Invalid email address.' } };
      if (!store.isValidPhone(phone)) return { status: 400, payload: { error: 'Invalid phone number.' } };

      db.runSql(
        sqlDb,
        'UPDATE users SET full_name = ?, email = ?, phone = ?, account_status = ? WHERE id = ?',
        [fullName, email, phone, accountStatus, uId]
      );

      if (accountStatus === 'suspended') {
        db.runSql(sqlDb, 'DELETE FROM sessions WHERE user_id = ?', [uId]);
      }

      return {
        status: 200,
        payload: {
          message: `Updated account for ${fullName} (${accountStatus}).`,
          ...buildAdminPayloadSql(sqlDb)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  // Delete user account permanently along with all sessions, investments, transactions, and inquiries
  if (req.method === 'DELETE' && userEditMatch) {
    const uId = userEditMatch[1];
    const outcome = await db.mutateDb((sqlDb) => {
      const adm = getAdminSession(sqlDb, req);
      if (!adm) return { status: 401, payload: { error: 'Admin authentication required.' } };

      const row = db.queryOne(sqlDb, 'SELECT * FROM users WHERE id = ?', [uId]);
      if (!row) return { status: 404, payload: { error: 'User not found.' } };
      const u = db.mapUserRow(row);

      db.runSql(sqlDb, 'DELETE FROM sessions WHERE user_id = ?', [uId]);
      db.runSql(sqlDb, 'DELETE FROM referral_rewards WHERE referrer_id = ? OR referred_user_id = ?', [uId, uId]);
      db.runSql(sqlDb, 'UPDATE users SET referred_by = NULL WHERE referred_by = ?', [uId]);
      db.runSql(sqlDb, 'DELETE FROM investments WHERE user_id = ?', [uId]);
      db.runSql(sqlDb, 'DELETE FROM transactions WHERE user_id = ?', [uId]);
      db.runSql(sqlDb, 'DELETE FROM inquiries WHERE user_id = ?', [uId]);
      db.runSql(sqlDb, 'DELETE FROM users WHERE id = ?', [uId]);

      return {
        status: 200,
        payload: {
          message: `Permanently deleted user account "${u.fullName}" (${u.email}).`,
          ...buildAdminPayloadSql(sqlDb)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  const unlockWdMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/unlock-withdrawal$/);
  if (req.method === 'POST' && unlockWdMatch) {
    const uId = unlockWdMatch[1];
    const outcome = await db.mutateDb((sqlDb) => {
      const adm = getAdminSession(sqlDb, req);
      if (!adm) return { status: 401, payload: { error: 'Admin authentication required.' } };

      const row = db.queryOne(sqlDb, 'SELECT * FROM users WHERE id = ?', [uId]);
      if (!row) return { status: 404, payload: { error: 'User not found.' } };
      const targetUser = db.mapUserRow(row);
      const lock = db.computeWithdrawalLock(sqlDb, uId);

      if (lock.reason === 'pending') {
        return {
          status: 400,
          payload: { error: `Approve or reject ${targetUser.fullName}'s pending withdrawal request first.` }
        };
      }

      const unlockStamp = Math.max(Date.now(), (lock.lastWithdrawalAt || 0) + 1);
      db.runSql(sqlDb, 'UPDATE users SET withdrawal_unlocked_at = ? WHERE id = ?', [unlockStamp, uId]);

      return {
        status: 200,
        payload: {
          message: `Withdrawal unlocked for ${targetUser.fullName}! User can now withdraw again this week.`,
          ...buildAdminPayloadSql(sqlDb)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  const userWalletMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/adjust-wallet$/);
  if (req.method === 'POST' && userWalletMatch) {
    const uId = userWalletMatch[1];
    let body;
    try {
      body = await store.readJsonBody(req);
    } catch (e) {
      return store.sendJson(res, 400, { error: e.message });
    }
    const delta = store.roundMoney(body.amount);
    const defaultNote = delta > 0 ? 'Admin Wallet Credit' : 'Admin Wallet Deduction';
    const note = String(body.note || defaultNote).trim();
    if (!Number.isFinite(delta) || delta === 0) {
      return store.sendJson(res, 400, { error: 'Enter a non-zero adjustment amount.' });
    }

    const outcome = await db.mutateDb((sqlDb) => {
      const adm = getAdminSession(sqlDb, req);
      if (!adm) return { status: 401, payload: { error: 'Admin authentication required.' } };

      const row = db.queryOne(sqlDb, 'SELECT * FROM users WHERE id = ?', [uId]);
      if (!row) return { status: 404, payload: { error: 'User not found.' } };
      const targetUser = db.mapUserRow(row);

      if (targetUser.walletBalance + delta < 0) {
        return {
          status: 400,
          payload: {
            error: `Cannot deduct ${store.formatINR(Math.abs(delta))} because ${targetUser.fullName}'s wallet balance is only ${store.formatINR(targetUser.walletBalance)}.`
          }
        };
      }

      const newBal = store.roundMoney(targetUser.walletBalance + delta);
      const newDep =
        delta > 0 ? store.roundMoney(targetUser.totalDeposited + delta) : targetUser.totalDeposited;

      db.runSql(sqlDb, 'UPDATE users SET wallet_balance = ?, total_deposited = ? WHERE id = ?', [
        newBal,
        newDep,
        uId
      ]);
      db.runSql(
        sqlDb,
        `INSERT INTO transactions (id, user_id, type, title, amount, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'completed', ?)`,
        [
          'txn_' + crypto.randomBytes(6).toString('hex'),
          uId,
          delta > 0 ? 'deposit' : 'withdrawal',
          note,
          delta,
          Date.now()
        ]
      );

      return {
        status: 200,
        payload: {
          message: `Adjusted ${targetUser.fullName}'s wallet by ${store.formatINR(delta)}.`,
          ...buildAdminPayloadSql(sqlDb)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  const inqReplyMatch = pathname.match(/^\/api\/admin\/inquiries\/([^/]+)\/reply$/);
  if (req.method === 'POST' && inqReplyMatch) {
    const inqId = inqReplyMatch[1];
    let body;
    try {
      body = await store.readJsonBody(req);
    } catch (e) {
      return store.sendJson(res, 400, { error: e.message });
    }
    const replyText = String(body.reply || '').trim();
    if (replyText.length < 3) {
      return store.sendJson(res, 400, { error: 'Please enter a reply message.' });
    }

    const outcome = await db.mutateDb((sqlDb) => {
      const adm = getAdminSession(sqlDb, req);
      if (!adm) return { status: 401, payload: { error: 'Admin authentication required.' } };

      const row = db.queryOne(sqlDb, 'SELECT id FROM inquiries WHERE id = ?', [inqId]);
      if (!row) return { status: 404, payload: { error: 'Inquiry not found.' } };

      db.runSql(sqlDb, "UPDATE inquiries SET reply = ?, status = 'Answered', answered_at = ? WHERE id = ?", [
        replyText,
        Date.now(),
        inqId
      ]);

      return {
        status: 200,
        payload: {
          message: `Replied to inquiry #${inqId}.`,
          ...buildAdminPayloadSql(sqlDb)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  if (req.method === 'GET' && pathname === '/api/admin/payment-qr') {
    const info = await db.readDb((sqlDb) => db.getPaymentSettings(sqlDb));
    if (info.customQrData && info.customQrData.startsWith('data:image/')) {
      const match = info.customQrData.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (match) {
        res.writeHead(200, { 'Content-Type': match[1], 'Cache-Control': 'no-store' });
        res.end(Buffer.from(match[2], 'base64'));
        return;
      }
    }
    const userQrPath = path.join(__dirname, 'public', 'images', 'payment-qr.jpeg');
    if (fs.existsSync(userQrPath)) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
      res.end(fs.readFileSync(userQrPath));
      return;
    }
    const upiUri = `upi://pay?pa=${encodeURIComponent(info.upiId)}&pn=${encodeURIComponent(info.merchantName)}&cu=INR`;
    const pngBuffer = await QRCode.toBuffer(upiUri, { width: 420, margin: 2 });
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
    res.end(pngBuffer);
    return;
  }

  if (req.method === 'PUT' && pathname === '/api/admin/payment-settings') {
    let body;
    try {
      body = await store.readJsonBody(req);
    } catch (e) {
      return store.sendJson(res, 400, { error: e.message });
    }

    const outcome = await db.mutateDb((sqlDb) => {
      const adm = getAdminSession(sqlDb, req);
      if (!adm) return { status: 401, payload: { error: 'Admin authentication required.' } };

      const current = db.getPaymentSettings(sqlDb);
      const upiId = body.upiId !== undefined ? String(body.upiId).trim() : current.upiId;
      const merchantName =
        body.merchantName !== undefined ? String(body.merchantName).trim() : current.merchantName;
      let customQrData = current.customQrData;

      if (body.clearCustomQr) {
        customQrData = null;
      } else if (body.customQrData) {
        const rawData = String(body.customQrData).trim();
        if (!/^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,/i.test(rawData)) {
          return { status: 400, payload: { error: 'QR image must be a valid PNG, JPG, WEBP, or SVG image.' } };
        }
        customQrData = rawData;
      }

      if (!upiId || !upiId.includes('@')) {
        return { status: 400, payload: { error: 'Please enter a valid UPI ID (e.g. yourname@okaxis).' } };
      }
      if (merchantName.length < 2) {
        return { status: 400, payload: { error: 'Please enter a valid merchant display name.' } };
      }

      db.runSql(
        sqlDb,
        `INSERT OR REPLACE INTO payment_settings (id, upi_id, merchant_name, custom_qr_data, updated_at)
         VALUES (1, ?, ?, ?, ?)`,
        [upiId, merchantName, customQrData, Date.now()]
      );

      return {
        status: 200,
        payload: {
          message: 'Payment QR code & UPI settings updated for all users!',
          ...buildAdminPayloadSql(sqlDb)
        }
      };
    });

    return store.sendJson(res, outcome.status, outcome.payload);
  }

  return store.sendJson(res, 404, { error: 'Admin API endpoint not found.' });
}

async function handleAdminRequest(req, res, customPathname) {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = customPathname || urlObj.pathname;

  if (pathname.startsWith('/api/')) {
    await handleAdminApi(req, res, pathname);
    return;
  }

  store.serveStaticDir(ADMIN_PUBLIC_DIR, req, res, pathname, 'index.html');
}

const adminServer = http.createServer((req, res) => handleAdminRequest(req, res));

if (require.main === module) {
  db.initDatabase().then(() => {
    adminServer.listen(ADMIN_PORT, () => {
      console.log(`NaturePlant Standalone Admin Panel running at http://localhost:${ADMIN_PORT}`);
      console.log(`Connected to SQLite database: ${db.SQLITE_PATH}`);
    });
  });
}

module.exports = { adminServer, handleAdminRequest };
