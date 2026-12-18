const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { server } = require('./server');
const { adminServer } = require('./admin-server');
const { renderServer, getAdminPath } = require('./render-server');
const db = require('./lib/db');

const SQLITE_PATH = db.SQLITE_PATH;

async function runTests() {
  const hadSqlite = fs.existsSync(SQLITE_PATH);
  const prevSqlite = hadSqlite ? fs.readFileSync(SQLITE_PATH) : null;
  if (hadSqlite) {
    fs.unlinkSync(SQLITE_PATH);
  }
  db.resetInitForTests();
  await db.initDatabase();

  await new Promise((resolve) => server.listen(0, resolve));
  await new Promise((resolve) => adminServer.listen(0, resolve));
  await new Promise((resolve) => renderServer.listen(0, resolve));

  const userBaseUrl = `http://127.0.0.1:${server.address().port}`;
  const adminBaseUrl = `http://127.0.0.1:${adminServer.address().port}`;
  const renderBaseUrl = `http://127.0.0.1:${renderServer.address().port}`;

  try {
    // 1. User Website serves cleanly and has NO admin UI or admin API routes
    const htmlRes = await fetch(`${userBaseUrl}/`);
    assert.strictEqual(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('NaturePlant Capital'));
    assert.ok(html.includes('No OTP'));
    assert.ok(!html.includes('admin-login-form'));
    assert.ok(!html.includes('admin123'));
    assert.ok(!html.includes('fill-demo-btn'));
    assert.ok(!html.includes('Try Demo Investor Account'));
    assert.ok(!html.includes('simulate-day-btn'));
    assert.ok(!html.includes('+1 Operating Day'));
    assert.ok(html.includes('referral-required-modal'));
    assert.ok(!html.includes('1 referred friend investment needed'));
    assert.ok(!html.includes('2 referred friend investments'));

    // Demo account removed: logging in without registering first fails with 401
    const demoLoginRes = await fetch(`${userBaseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'investor@natureplant.io', phone: '+919876543210' })
    });
    assert.strictEqual(demoLoginRes.status, 401);

    const userAdminApiRes = await fetch(`${userBaseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@natureplant.io', passcode: 'admin123' })
    });
    assert.strictEqual(userAdminApiRes.status, 404);

    // 1b. Standalone Admin Server serves its own admin UI cleanly
    const adminHtmlRes = await fetch(`${adminBaseUrl}/`);
    assert.strictEqual(adminHtmlRes.status, 200);
    const adminHtml = await adminHtmlRes.text();
    assert.ok(adminHtml.includes('NaturePlant Admin'));
    assert.ok(!adminHtml.includes('admin123'));
    const adminJsRes = await fetch(`${adminBaseUrl}/admin.js`);
    assert.strictEqual(adminJsRes.status, 200);

    // 2. Register with name, email, and phone (no OTP)
    const testEmail = `test_${Date.now()}@example.com`;
    const testPhone = '+91 99887 76655';
    const regRes = await fetch(`${userBaseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Test Investor',
        email: testEmail,
        phone: testPhone
      })
    });
    assert.strictEqual(regRes.status, 201);
    const regData = await regRes.json();
    assert.ok(regData.token);
    assert.strictEqual(regData.user.walletBalance, 0);
    const userId = regData.user.id;

    // 3. Login with email + phone without OTP
    const loginRes = await fetch(`${userBaseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: testEmail.toUpperCase(),
        phone: '+919988776655'
      })
    });
    assert.strictEqual(loginRes.status, 200);
    const loginData = await loginRes.json();
    const token = loginData.token;

    // 4. Reject mismatched phone login
    const badLoginRes = await fetch(`${userBaseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, phone: '+911111111111' })
    });
    assert.strictEqual(badLoginRes.status, 401);

    // 5. Fetch machines catalog and verify plant images
    const machRes = await fetch(`${userBaseUrl}/api/machines`);
    assert.strictEqual(machRes.status, 200);
    const machData = await machRes.json();
    assert.strictEqual(machData.machines.length, 6);
    assert.strictEqual(machData.machines[0].minInvest, 299);
    assert.strictEqual(machData.machines[0].durationDays, 10);
    const expectedPayouts = [478.4, 1018.3, 2338.2, 4623.15, 9498.1, 19998];
    for (let idx = 0; idx < machData.machines.length; idx++) {
      const m = machData.machines[idx];
      if (idx > 0) assert.ok(m.minInvest > machData.machines[idx - 1].minInvest);
      const sampleDaily = Math.round((m.minInvest * (m.dailyRatePercent / 100) + Number.EPSILON) * 100) / 100;
      const samplePayout = Math.round((m.minInvest + sampleDaily * m.durationDays + Number.EPSILON) * 100) / 100;
      assert.strictEqual(samplePayout, expectedPayouts[idx]);
      assert.ok(!String(m.scaleLabel || '').includes('Ref'));
      assert.ok(!JSON.stringify(m.specs || []).toLowerCase().includes('friend investment'));
      const imgRes = await fetch(`${userBaseUrl}${m.image}`);
      assert.strictEqual(imgRes.status, 200);
    }

    // 5b. Verify Payment QR info & QR image serves cleanly
    const payInfoRes = await fetch(`${userBaseUrl}/api/payment-info`);
    assert.strictEqual(payInfoRes.status, 200);
    const payInfo = await payInfoRes.json();
    assert.ok(payInfo.upiId);
    const qrRes = await fetch(`${userBaseUrl}/api/payment-info/qr?am=1`);
    assert.strictEqual(qrRes.status, 200);
    assert.ok(qrRes.headers.get('content-type').startsWith('image/'));

    // 6. UTR is strictly required and unique; ₹500 min, ₹1,00,000 max (QR-only)
    const belowMinRes = await fetch(`${userBaseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ amount: 499, reference: '435109283000' })
    });
    assert.strictEqual(belowMinRes.status, 400);

    const aboveMaxRes = await fetch(`${userBaseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ amount: 100001, reference: '435109283001' })
    });
    assert.strictEqual(aboveMaxRes.status, 400);

    const minDepositRes = await fetch(`${userBaseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ amount: 500, reference: '435109283002' })
    });
    assert.strictEqual(minDepositRes.status, 201);

    const missingUtrRes = await fetch(`${userBaseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ amount: 500, method: 'UPI / Instant Pay' })
    });
    assert.strictEqual(missingUtrRes.status, 400);

    const depRes = await fetch(`${userBaseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ amount: 1000, method: 'UPI / Instant Pay', reference: '435109283746' })
    });
    assert.strictEqual(depRes.status, 201);
    const depData = await depRes.json();
    assert.strictEqual(depData.user.walletBalance, 0);
    const pendingDepTxn = depData.transactions.find(
      (t) => t.type === 'deposit' && t.status === 'pending' && t.amount === 1000
    );
    assert.ok(pendingDepTxn);
    assert.strictEqual(pendingDepTxn.reference, '435109283746');

    // Duplicate UTR rejected
    const dupUtrRes = await fetch(`${userBaseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ amount: 500, method: 'UPI / Instant Pay', reference: '435109283746' })
    });
    assert.strictEqual(dupUtrRes.status, 409);

    const admLoginRes = await fetch(`${adminBaseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@natureplant.io', passcode: 'admin123' })
    });
    assert.strictEqual(admLoginRes.status, 200);
    const admData = await admLoginRes.json();
    const adminToken = admData.token;

    // Admin updates Payment UPI settings and user site reflects it
    const admPayRes = await fetch(`${adminBaseUrl}/api/admin/payment-settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ upiId: 'natureplant.pay@okaxis', merchantName: 'NaturePlant Desk' })
    });
    assert.strictEqual(admPayRes.status, 200);
    const updatedPayInfo = await (await fetch(`${userBaseUrl}/api/payment-info`)).json();
    assert.strictEqual(updatedPayInfo.upiId, 'natureplant.pay@okaxis');

    const admApproveDepRes = await fetch(`${adminBaseUrl}/api/admin/requests/${pendingDepTxn.id}/approve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.strictEqual(admApproveDepRes.status, 200);

    const meAfterDep = await (
      await fetch(`${userBaseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })
    ).json();
    assert.strictEqual(meAfterDep.user.walletBalance, 1000);
    assert.strictEqual(meAfterDep.user.withdrawableBalance, 0);

    // 6b. User CANNOT withdraw added/welcome money when earned return balance is ₹0
    const addedWdFailRes = await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ amount: 100, destination: 'Primary Bank' })
    });
    assert.strictEqual(addedWdFailRes.status, 400);

    // 7. User invests ₹299 in starter plan (2.5x in 10 days -> ₹44.85/day)
    const invRes = await fetch(`${userBaseUrl}/api/investments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ machineId: 'agro-solar-x400', amount: 299 })
    });
    assert.strictEqual(invRes.status, 201);
    const invData = await invRes.json();
    assert.strictEqual(invData.user.walletBalance, 701);
    assert.strictEqual(invData.investment.dailyReturn, 17.94);
    assert.strictEqual(invData.investment.totalPayoutAtMaturity, 478.4);
    const invId = invData.investment.id;

    // Verify Standalone Admin Panel stores and lists this user's stored investment under All Users
    const admOverview = await (
      await fetch(`${adminBaseUrl}/api/admin/overview`, {
        headers: { Authorization: `Bearer ${adminToken}` }
      })
    ).json();
    const storedUser = admOverview.users.find((u) => u.id === userId);
    assert.ok(storedUser);
    assert.strictEqual(storedUser.storedInvestments.length, 1);
    assert.strictEqual(storedUser.storedInvestments[0].id, invId);
    assert.strictEqual(storedUser.storedInvestments[0].amount, 299);

    // 8. User-side /api/investments/simulate-day is removed (404); Admin-only simulate-day advances days for testing
    assert.strictEqual(
      (
        await fetch(`${userBaseUrl}/api/investments/simulate-day`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` }
        })
      ).status,
      404
    );
    assert.strictEqual(
      (
        await fetch(`${adminBaseUrl}/api/admin/investments/${invId}/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ action: 'simulate-day' })
        })
      ).status,
      200
    );

    const claimRes = await fetch(`${userBaseUrl}/api/investments/${invId}/claim`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.strictEqual(claimRes.status, 200);
    const claimData = await claimRes.json();
    assert.strictEqual(claimData.user.walletBalance, 718.94);
    assert.strictEqual(claimData.user.withdrawableBalance, 17.94);

    // Cannot withdraw yet because return balance (₹17.94) is below ₹100 minimum (NO referral popup code returned)
    const lowReturnWdRes = await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ amount: 100, destination: 'Primary Bank' })
    });
    assert.strictEqual(lowReturnWdRes.status, 400);
    const lowReturnErr = await lowReturnWdRes.json();
    assert.notStrictEqual(lowReturnErr.code, 'REFERRAL_INVESTMENT_REQUIRED');

    // Collect 5 more days of returns via Admin (6 days total -> ₹107.64 earned returns)
    for (let d = 0; d < 5; d++) {
      await fetch(`${adminBaseUrl}/api/admin/investments/${invId}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ action: 'simulate-day' })
      });
    }
    const claimMoreRes = await fetch(`${userBaseUrl}/api/investments/${invId}/claim`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.strictEqual(claimMoreRes.status, 200);
    const claimMoreData = await claimMoreRes.json();
    assert.strictEqual(claimMoreData.user.walletBalance, 808.64);
    assert.strictEqual(claimMoreData.user.withdrawableBalance, 107.64);

    // 9. Enforce ₹100 min and full available return-balance-only max withdrawal rules (no ₹300 cap)
    assert.strictEqual(
      (
        await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ amount: 50, destination: 'Primary Bank' })
        })
      ).status,
      400
    );
    // Cannot withdraw ₹250 when return balance is ₹192 (even though total wallet is ₹893)
    assert.strictEqual(
      (
        await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ amount: 250, destination: 'Primary Bank' })
        })
      ).status,
      400
    );

    // 9b. User HAS withdrawable balance (₹107.64), but 0 referrals -> blocked at withdraw submit with REFERRAL_INVESTMENT_REQUIRED
    const noRefWdRes = await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ amount: 100, destination: 'Primary Bank' })
    });
    assert.strictEqual(noRefWdRes.status, 403);
    const noRefWdData = await noRefWdRes.json();
    assert.strictEqual(noRefWdData.code, 'REFERRAL_INVESTMENT_REQUIRED');
    assert.strictEqual(noRefWdData.totalReferredCount, 0);

    // 9c. Friend creates account with user's referral code, but has NOT invested yet -> still blocked!
    const userRefCode = regData.user.referralCode;
    const friendRegRes = await fetch(`${userBaseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Uninvested Friend',
        email: `friend_${Date.now()}@example.com`,
        phone: '+91 95555 11111',
        referralCode: userRefCode
      })
    });
    assert.strictEqual(friendRegRes.status, 201);
    const friendData = await friendRegRes.json();

    const uninvestedFriendWdRes = await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ amount: 100, destination: 'Primary Bank' })
    });
    assert.strictEqual(uninvestedFriendWdRes.status, 403);
    const uninvestedFriendWdData = await uninvestedFriendWdRes.json();
    assert.strictEqual(uninvestedFriendWdData.code, 'REFERRAL_INVESTMENT_REQUIRED');
    assert.strictEqual(uninvestedFriendWdData.totalReferredCount, 1);
    assert.strictEqual(uninvestedFriendWdData.investedReferredCount, 0);

    // 9d. Friend adds ₹500 + Admin approves (+₹25) + friend invests ₹299 (+₹25 one-time) -> user unlocks withdrawal (₹157.64 withdrawable)
    const meBeforeFriendDep = await (
      await fetch(`${userBaseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })
    ).json();
    assert.strictEqual(meBeforeFriendDep.user.withdrawableBalance, 107.64); // No bonus just for creating ID

    const fDepData = await (
      await fetch(`${userBaseUrl}/api/wallet/deposit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${friendData.token}` },
        body: JSON.stringify({ amount: 500, reference: 'FRNDUTR001' })
      })
    ).json();
    const fDepTxn = fDepData.transactions.find((t) => t.status === 'pending');
    await fetch(`${adminBaseUrl}/api/admin/requests/${fDepTxn.id}/approve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.strictEqual(
      (
        await fetch(`${userBaseUrl}/api/investments`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${friendData.token}` },
          body: JSON.stringify({ machineId: 'agro-solar-x400', amount: 299 })
        })
      ).status,
      201
    );

    // Withdrawal #1 succeeds (₹120); immediate 2nd withdrawal is blocked by 1-week cooldown!
    const wd1Data = await (
      await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ amount: 120, destination: 'Primary Bank' })
      })
    ).json();
    assert.strictEqual(wd1Data.user.walletBalance, 738.64); // 808.64 + 25 + 25 - 120
    assert.strictEqual(wd1Data.user.withdrawableBalance, 37.64);
    assert.strictEqual(wd1Data.user.withdrawalLock.locked, true);
    const pendingWd1 = wd1Data.transactions.find((t) => t.type === 'withdrawal' && t.status === 'pending');

    // Immediate 2nd withdrawal attempt fails with WITHDRAWAL_WEEKLY_LOCKED
    const lockedWhilePendingRes = await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ amount: 100, destination: 'UPI Test' })
    });
    assert.strictEqual(lockedWhilePendingRes.status, 400);
    const lockedWhilePendingErr = await lockedWhilePendingRes.json();
    assert.strictEqual(lockedWhilePendingErr.code, 'WITHDRAWAL_WEEKLY_LOCKED');

    // If Admin rejects wd1, weekly lock clears & user can withdraw again
    assert.strictEqual(
      (
        await fetch(`${adminBaseUrl}/api/admin/requests/${pendingWd1.id}/reject`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` }
        })
      ).status,
      200
    );

    const wdRetryRes = await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ amount: 120, destination: 'Primary Bank' })
    });
    assert.strictEqual(wdRetryRes.status, 201);
    const wdRetryData = await wdRetryRes.json();
    const pendingWdRetry = wdRetryData.transactions.find((t) => t.type === 'withdrawal' && t.status === 'pending');

    assert.strictEqual(
      (
        await fetch(`${adminBaseUrl}/api/admin/requests/${pendingWdRetry.id}/approve`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` }
        })
      ).status,
      200
    );

    const meAfterWd = await (
      await fetch(`${userBaseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })
    ).json();
    assert.strictEqual(meAfterWd.user.walletBalance, 738.64);
    assert.strictEqual(meAfterWd.user.totalWithdrawn, 120);
    assert.strictEqual(meAfterWd.user.withdrawableBalance, 37.64);
    assert.strictEqual(meAfterWd.user.withdrawalLock.locked, true);
    assert.strictEqual(meAfterWd.user.withdrawalLock.reason, 'cooldown');
    assert.ok(meAfterWd.user.withdrawalLock.unlockAt > Date.now() + 6 * 24 * 60 * 60 * 1000);

    // 10. Admin pauses, resumes, and completes investment
    assert.strictEqual(
      (
        await fetch(`${adminBaseUrl}/api/admin/investments/${invId}/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ action: 'pause' })
        })
      ).status,
      200
    );
    assert.strictEqual(
      (
        await fetch(`${adminBaseUrl}/api/admin/investments/${invId}/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ action: 'complete' })
        })
      ).status,
      200
    );

    const meAfterComp = await (
      await fetch(`${userBaseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })
    ).json();
    assert.strictEqual(meAfterComp.user.walletBalance, 1037.64);

    // 10b. Verify Big Plan (1.8x-2.0x) requires 2 referred friend investments at withdrawal submit & user can withdraw full balance > ₹300
    const bigEmail = `bigplan_${Date.now()}@example.com`;
    const bigReg = await (
      await fetch(`${userBaseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Big Plan Investor', email: bigEmail, phone: '+91 96111 22222' })
      })
    ).json();
    const bigToken = bigReg.token;
    const bigCode = bigReg.user.referralCode;
    await fetch(`${adminBaseUrl}/api/admin/users/${bigReg.user.id}/adjust-wallet`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ amount: 2000 })
    });
    const bigInvData = await (
      await fetch(`${userBaseUrl}/api/investments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bigToken}` },
        body: JSON.stringify({ machineId: 'biopellet-m2200', amount: 1299 })
      })
    ).json();
    for (let d = 0; d < 6; d++) {
      await fetch(`${adminBaseUrl}/api/admin/investments/${bigInvData.investment.id}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ action: 'simulate-day' })
      });
    }
    const bigClaimData = await (
      await fetch(`${userBaseUrl}/api/investments/${bigInvData.investment.id}/claim`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bigToken}` }
      })
    ).json();
    assert.strictEqual(bigClaimData.user.withdrawableBalance, 389.7); // 6 * 64.95

    // Refer 1 friend who invests -> still blocked because Big Plan needs 2 referred friends invested!
    const bf1 = await (
      await fetch(`${userBaseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Big Ref 1',
          email: `bref1_${Date.now()}@example.com`,
          phone: '+91 96111 33333',
          referralCode: bigCode
        })
      })
    ).json();
    await fetch(`${adminBaseUrl}/api/admin/users/${bf1.user.id}/adjust-wallet`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ amount: 500 })
    });
    await fetch(`${userBaseUrl}/api/investments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bf1.token}` },
      body: JSON.stringify({ machineId: 'agro-solar-x400', amount: 299 })
    });
    const oneRefBigWdRes = await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bigToken}` },
      body: JSON.stringify({ amount: 350, destination: 'Big Plan UPI' })
    });
    assert.strictEqual(oneRefBigWdRes.status, 403);
    const oneRefBigWdErr = await oneRefBigWdRes.json();
    assert.strictEqual(oneRefBigWdErr.code, 'REFERRAL_INVESTMENT_REQUIRED');
    assert.strictEqual(oneRefBigWdErr.requiredReferredCount, 2);
    assert.strictEqual(oneRefBigWdErr.investedReferredCount, 1);

    // Refer 2nd friend who invests -> now unlocks & withdraws full ₹439.70 (> ₹300)!
    const bf2 = await (
      await fetch(`${userBaseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Big Ref 2',
          email: `bref2_${Date.now()}@example.com`,
          phone: '+91 96111 44444',
          referralCode: bigCode
        })
      })
    ).json();
    await fetch(`${adminBaseUrl}/api/admin/users/${bf2.user.id}/adjust-wallet`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ amount: 500 })
    });
    await fetch(`${userBaseUrl}/api/investments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bf2.token}` },
      body: JSON.stringify({ machineId: 'agro-solar-x400', amount: 299 })
    });

    // 389.70 + 25 (bf1) + 25 (bf2) = 439.70 full withdrawable
    const fullMaxWdRes = await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bigToken}` },
      body: JSON.stringify({ amount: 439.7, destination: 'Full Max UPI' })
    });
    assert.strictEqual(fullMaxWdRes.status, 201);
    const fullMaxWdData = await fullMaxWdRes.json();
    assert.strictEqual(fullMaxWdData.user.withdrawableBalance, 0);
    assert.strictEqual(fullMaxWdData.user.withdrawalLock.locked, true);

    // 10c. Admin Unlock Withdrawal multiple times in the same week
    const fullMaxWdTxn = fullMaxWdData.transactions.find((t) => t.type === 'withdrawal' && t.status === 'pending');
    // Cannot unlock while still pending review
    assert.strictEqual(
      (
        await fetch(`${adminBaseUrl}/api/admin/users/${bigReg.user.id}/unlock-withdrawal`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` }
        })
      ).status,
      400
    );
    // Admin approves 1st withdrawal -> user is in 1-week cooldown
    assert.strictEqual(
      (
        await fetch(`${adminBaseUrl}/api/admin/requests/${fullMaxWdTxn.id}/approve`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` }
        })
      ).status,
      200
    );

    // User earns 4 more days = 4 * 64.95 = ₹259.80 withdrawable, but blocked by 1-week cooldown
    for (let d = 0; d < 4; d++) {
      await fetch(`${adminBaseUrl}/api/admin/investments/${bigInvData.investment.id}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ action: 'simulate-day' })
      });
    }
    await fetch(`${userBaseUrl}/api/investments/${bigInvData.investment.id}/claim`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bigToken}` }
    });
    const blockedSameWeekRes = await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bigToken}` },
      body: JSON.stringify({ amount: 120, destination: 'Blocked Same Week UPI' })
    });
    assert.strictEqual(blockedSameWeekRes.status, 400);
    assert.strictEqual((await blockedSameWeekRes.json()).code, 'WITHDRAWAL_WEEKLY_LOCKED');

    // Admin unlocks withdrawal #1 -> user can withdraw ₹120 in the same week
    const admUnlock1Res = await fetch(`${adminBaseUrl}/api/admin/users/${bigReg.user.id}/unlock-withdrawal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.strictEqual(admUnlock1Res.status, 200);
    const admUnlock1Data = await admUnlock1Res.json();
    assert.strictEqual(admUnlock1Data.users.find((u) => u.id === bigReg.user.id).withdrawalLock.locked, false);

    const sameWeekWd2Res = await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bigToken}` },
      body: JSON.stringify({ amount: 120, destination: 'Admin Unlocked #1 UPI' })
    });
    assert.strictEqual(sameWeekWd2Res.status, 201);
    const sameWeekWd2Data = await sameWeekWd2Res.json();
    assert.strictEqual(sameWeekWd2Data.user.withdrawalLock.locked, true);
    const wd2Txn = sameWeekWd2Data.transactions.find((t) => t.type === 'withdrawal' && t.status === 'pending');
    await fetch(`${adminBaseUrl}/api/admin/requests/${wd2Txn.id}/approve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    });

    // Without another Admin unlock, 3rd withdrawal is blocked again
    const blockedBeforeUnlock2Res = await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bigToken}` },
      body: JSON.stringify({ amount: 139.8, destination: 'Blocked Before Unlock 2' })
    });
    assert.strictEqual(blockedBeforeUnlock2Res.status, 400);
    assert.strictEqual((await blockedBeforeUnlock2Res.json()).code, 'WITHDRAWAL_WEEKLY_LOCKED');

    // Admin unlocks withdrawal a 2nd time in the same week -> user withdraws remaining ₹139.80!
    assert.strictEqual(
      (
        await fetch(`${adminBaseUrl}/api/admin/users/${bigReg.user.id}/unlock-withdrawal`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` }
        })
      ).status,
      200
    );
    const sameWeekWd3Res = await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bigToken}` },
      body: JSON.stringify({ amount: 139.8, destination: 'Admin Unlocked #2 UPI' })
    });
    assert.strictEqual(sameWeekWd3Res.status, 201);
    assert.strictEqual((await sameWeekWd3Res.json()).user.withdrawableBalance, 0);

    // 11. Customer care inquiry + Admin reply on standalone Admin server
    const supData = await (
      await fetch(`${userBaseUrl}/api/support/inquiries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          category: 'Machine Plan Information',
          subject: 'Question on 10-day cycle',
          message: 'When will my ₹299 principal return?'
        })
      })
    ).json();
    assert.ok(supData.inquiry.id.startsWith('NP-SUP-'));

    const admReplyRes = await fetch(`${adminBaseUrl}/api/admin/inquiries/${supData.inquiry.id}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ reply: 'Returned automatically on day 10.' })
    });
    assert.strictEqual(admReplyRes.status, 200);

    // 12. Admin suspends and re-activates user account in SQLite database
    const suspRes = await fetch(`${adminBaseUrl}/api/admin/users/${userId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ accountStatus: 'suspended' })
    });
    assert.strictEqual(suspRes.status, 200);

    const suspLoginRes = await fetch(`${userBaseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, phone: '+919988776655' })
    });
    assert.strictEqual(suspLoginRes.status, 403);

    const reactivateRes = await fetch(`${adminBaseUrl}/api/admin/users/${userId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ accountStatus: 'active' })
    });
    assert.strictEqual(reactivateRes.status, 200);

    const activeLoginRes = await fetch(`${userBaseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, phone: '+919988776655' })
    });
    assert.strictEqual(activeLoginRes.status, 200);

    // 12b. Admin custom amount give/cut (non-500) & permanent Delete Account
    const tempEmail = `todelete_${Date.now()}@example.com`;
    const tempReg = await (
      await fetch(`${userBaseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Delete Target',
          email: tempEmail,
          phone: '+91 97777 88888',
          referralCode: userRefCode
        })
      })
    ).json();
    const tempUserId = tempReg.user.id;
    assert.strictEqual(tempReg.user.walletBalance, 50);

    // Admin gives ₹275 custom amount
    const giveRes = await fetch(`${adminBaseUrl}/api/admin/users/${tempUserId}/adjust-wallet`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ amount: 275, note: 'Admin Added ₹275' })
    });
    assert.strictEqual(giveRes.status, 200);
    const giveData = await giveRes.json();
    assert.strictEqual(giveData.users.find((u) => u.id === tempUserId).walletBalance, 325);

    // Admin cuts ₹125 custom amount
    const cutRes = await fetch(`${adminBaseUrl}/api/admin/users/${tempUserId}/adjust-wallet`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ amount: -125, note: 'Admin Deducted ₹125' })
    });
    assert.strictEqual(cutRes.status, 200);
    const cutData = await cutRes.json();
    assert.strictEqual(cutData.users.find((u) => u.id === tempUserId).walletBalance, 200);

    // Cannot cut more than user wallet balance
    const overCutRes = await fetch(`${adminBaseUrl}/api/admin/users/${tempUserId}/adjust-wallet`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ amount: -999 })
    });
    assert.strictEqual(overCutRes.status, 400);

    // Admin deletes user account permanently
    const delUserRes = await fetch(`${adminBaseUrl}/api/admin/users/${tempUserId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.strictEqual(delUserRes.status, 200);
    const delUserData = await delUserRes.json();
    assert.ok(!delUserData.users.some((u) => u.id === tempUserId));

    const deletedLoginRes = await fetch(`${userBaseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: tempEmail, phone: '+919777788888' })
    });
    assert.strictEqual(deletedLoginRes.status, 401);

    const adminJsText = fs.readFileSync(path.join(__dirname, 'admin-panel', 'public', 'admin.js'), 'utf8');
    assert.ok(adminJsText.includes('data-adm-wallet-input') && adminJsText.includes('data-adm-delete-user'));
    assert.ok(!adminJsText.includes('data-adm-delta="500"'));

    // 13. Referral & Team system: unique code, signup bonus, 10% team investment commission, and withdrawable income
    const refLeaderRes = await fetch(`${userBaseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Leader User',
        email: `leader_${Date.now()}@example.com`,
        phone: '+91 91111 22222'
      })
    });
    assert.strictEqual(refLeaderRes.status, 201);
    const leaderData = await refLeaderRes.json();
    const leaderToken = leaderData.token;
    const leaderCode = leaderData.user.referralCode;
    assert.ok(leaderCode && leaderCode.startsWith('NP'));
    assert.strictEqual(leaderData.user.walletBalance, 0);
    assert.strictEqual(leaderData.user.withdrawableBalance, 0);

    // Invalid referral code rejected
    const badRefReg = await fetch(`${userBaseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Bad Ref',
        email: `badref_${Date.now()}@example.com`,
        phone: '+91 91111 33333',
        referralCode: 'INVALIDCODE99'
      })
    });
    assert.strictEqual(badRefReg.status, 400);

    // Helper: register member with leaderCode (gets ₹100 free), add ₹500 + approve (+₹25), invest ₹299 (+₹25 one-time)
    async function registerFundAndInvest(name, phone, utr, verifyOneTimeOnly = false) {
      const mRes = await fetch(`${userBaseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: name,
          email: `${utr}_${Date.now()}@example.com`,
          phone,
          referralCode: leaderCode
        })
      });
      assert.strictEqual(mRes.status, 201);
      const mData = await mRes.json();
      assert.strictEqual(mData.user.walletBalance, 50);
      assert.strictEqual(mData.user.withdrawableBalance, 0);

      if (verifyOneTimeOnly) {
        const l0 = await (await fetch(`${userBaseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${leaderToken}` } })).json();
        assert.strictEqual(l0.referralSummary.referralEarned, 0);
      }

      const mDepData = await (
        await fetch(`${userBaseUrl}/api/wallet/deposit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mData.token}` },
          body: JSON.stringify({ amount: 500, reference: utr })
        })
      ).json();
      const mDepTxn = mDepData.transactions.find((t) => t.status === 'pending');
      await fetch(`${adminBaseUrl}/api/admin/requests/${mDepTxn.id}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` }
      });

      if (verifyOneTimeOnly) {
        const l1 = await (await fetch(`${userBaseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${leaderToken}` } })).json();
        assert.strictEqual(l1.referralSummary.referralEarned, 25);

        // Second deposit by same friend must NOT award another ₹25
        const mDep2Data = await (
          await fetch(`${userBaseUrl}/api/wallet/deposit`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mData.token}` },
            body: JSON.stringify({ amount: 500, reference: `${utr}B` })
          })
        ).json();
        const mDep2Txn = mDep2Data.transactions.find((t) => t.status === 'pending');
        await fetch(`${adminBaseUrl}/api/admin/requests/${mDep2Txn.id}/approve`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` }
        });
        const l1b = await (await fetch(`${userBaseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${leaderToken}` } })).json();
        assert.strictEqual(l1b.referralSummary.referralEarned, 25);
      }

      const mInvRes = await fetch(`${userBaseUrl}/api/investments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mData.token}` },
        body: JSON.stringify({ machineId: 'agro-solar-x400', amount: 299 })
      });
      assert.strictEqual(mInvRes.status, 201);

      if (verifyOneTimeOnly) {
        const l2 = await (await fetch(`${userBaseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${leaderToken}` } })).json();
        assert.strictEqual(l2.referralSummary.referralEarned, 50);

        // Second investment & daily yield by same friend must NOT award another ₹25
        const mInv2Res = await fetch(`${userBaseUrl}/api/investments`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mData.token}` },
          body: JSON.stringify({ machineId: 'agro-solar-x400', amount: 299 })
        });
        assert.strictEqual(mInv2Res.status, 201);
        const mInv2Data = await mInv2Res.json();
        await fetch(`${adminBaseUrl}/api/admin/investments/${mInv2Data.investment.id}/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ action: 'simulate-day' })
        });
        const l2b = await (await fetch(`${userBaseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${leaderToken}` } })).json();
        assert.strictEqual(l2b.referralSummary.referralEarned, 50);
      }
    }

    await registerFundAndInvest('Team Member One', '+91 92222 11111', 'REFUTR00001', true);
    await registerFundAndInvest('Team Member Two', '+91 93333 11111', 'REFUTR00002');
    await registerFundAndInvest('Team Member Three', '+91 94444 11111', 'REFUTR00003');

    const leaderMe = await (
      await fetch(`${userBaseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${leaderToken}` } })
    ).json();
    assert.strictEqual(leaderMe.referralSummary.teamCount, 3);
    assert.strictEqual(leaderMe.referralSummary.totalTeamInvestment, 1196);
    assert.strictEqual(leaderMe.referralSummary.referralEarned, 150);
    assert.strictEqual(leaderMe.user.withdrawableBalance, 150);

    // Leader withdraws ₹120 purely from referral extra income!
    const leaderWdRes = await fetch(`${userBaseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leaderToken}` },
      body: JSON.stringify({ amount: 120, destination: 'Leader UPI' })
    });
    assert.strictEqual(leaderWdRes.status, 201);
    const leaderWdData = await leaderWdRes.json();
    assert.strictEqual(leaderWdData.user.withdrawableBalance, 30);

    // Verify ledger amount color classes (deposit=white, investment=red, withdrawal=green)
    const appJs = fs.readFileSync(path.join(__dirname, 'public', 'app.js'), 'utf8');
    const stylesCss = fs.readFileSync(path.join(__dirname, 'public', 'styles.css'), 'utf8');
    assert.ok(appJs.includes("'amt-deposit'") && appJs.includes("'amt-invest'") && appJs.includes("'amt-withdraw'"));
    assert.ok(stylesCss.includes('.amt-deposit') && stylesCss.includes('.amt-invest') && stylesCss.includes('.amt-withdraw'));

    // Verify SQLite database file exists and starts with SQLite magic header
    assert.ok(fs.existsSync(SQLITE_PATH));
    const headerStr = fs.readFileSync(SQLITE_PATH).subarray(0, 15).toString('utf8');
    assert.strictEqual(headerStr, 'SQLite format 3');

    // Verify Render combined single-service server keeps root admin blocked & mounts ADMIN_PATH cleanly
    const adminPath = getAdminPath();
    const renderUserRes = await fetch(`${renderBaseUrl}/`);
    assert.strictEqual(renderUserRes.status, 200);
    const renderRootAdminApi = await fetch(`${renderBaseUrl}/api/admin/login`, { method: 'POST' });
    assert.strictEqual(renderRootAdminApi.status, 404);
    const renderAdminRedirect = await fetch(`${renderBaseUrl}${adminPath}`, { redirect: 'manual' });
    assert.strictEqual(renderAdminRedirect.status, 302);
    const renderAdminHtmlRes = await fetch(`${renderBaseUrl}${adminPath}/`);
    assert.strictEqual(renderAdminHtmlRes.status, 200);
    const renderAdminHtml = await renderAdminHtmlRes.text();
    assert.ok(renderAdminHtml.includes('NaturePlant Admin Server'));
    assert.strictEqual((await fetch(`${renderBaseUrl}${adminPath}/styles.css`)).status, 200);
    assert.strictEqual((await fetch(`${renderBaseUrl}${adminPath}/admin.js`)).status, 200);
    const renderAdminLoginRes = await fetch(`${renderBaseUrl}${adminPath}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@natureplant.io', passcode: 'admin123' })
    });
    assert.strictEqual(renderAdminLoginRes.status, 200);

    // 14. Verify PostgreSQL persistent storage mode survives simulated container restarts (no local disk needed)
    let storedPgBytes = null;
    const mockPgPool = {
      async query(sql, params = []) {
        if (/SELECT db_bytes FROM natureplant_state/i.test(sql)) {
          return { rows: storedPgBytes ? [{ db_bytes: storedPgBytes }] : [] };
        }
        return { rows: [] };
      },
      async connect() {
        return {
          async query(sql, params = []) {
            if (/SELECT db_bytes FROM natureplant_state/i.test(sql)) {
              return { rows: storedPgBytes ? [{ db_bytes: storedPgBytes }] : [] };
            }
            if (/INSERT INTO natureplant_state/i.test(sql) || /UPDATE natureplant_state/i.test(sql)) {
              storedPgBytes = Buffer.from(params[0]);
            }
            return { rows: [] };
          },
          release() {}
        };
      }
    };

    db.setPgPoolForTests(mockPgPool);
    const pgHealth = await (await fetch(`${renderBaseUrl}/api/health`)).json();
    assert.strictEqual(pgHealth.storage, 'postgresql');

    const pgEmail = `pgpersist_${Date.now()}@example.com`;
    const pgRegRes = await fetch(`${renderBaseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Persist User', email: pgEmail, phone: '+91 96666 55555' })
    });
    assert.strictEqual(pgRegRes.status, 201);

    // Simulate container restart by resetting in-memory DB init promise while keeping storedPgBytes
    db.resetInitForTests();
    const pgLoginRes = await fetch(`${renderBaseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: pgEmail, phone: '+919666655555' })
    });
    assert.strictEqual(pgLoginRes.status, 200);
    const pgLoginData = await pgLoginRes.json();
    assert.strictEqual(pgLoginData.user.fullName, 'Persist User');

    console.log('ALL SQLITE DUAL-SERVER TESTS PASSED (User Server + Standalone Admin Server + Render Server + SQLite/Postgres persistence verified).');
  } finally {
    db.setPgPoolForTests(null);
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => adminServer.close(resolve));
    await new Promise((resolve) => renderServer.close(resolve));
    if (hadSqlite && prevSqlite !== null) {
      fs.writeFileSync(SQLITE_PATH, prevSqlite);
    } else if (!hadSqlite && fs.existsSync(SQLITE_PATH)) {
      fs.unlinkSync(SQLITE_PATH);
    }
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
