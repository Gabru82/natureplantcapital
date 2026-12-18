(() => {
  const ADMIN_TOKEN_KEY = 'natureplant_standalone_admin_token';
  const ADMIN_BASE_PATH = (() => {
    const clean = window.location.pathname.replace(/\/+$/, '');
    if (!clean || clean === '/index.html') return '';
    return clean.endsWith('/index.html') ? clean.slice(0, -'/index.html'.length) : clean;
  })();

  const state = {
    adminToken: localStorage.getItem(ADMIN_TOKEN_KEY) || '',
    adminData: null,
    adminNav: 'approvals',
    userSearch: '',
    refreshTimerId: null
  };

  const $ = (id) => document.getElementById(id);

  function fmtMoney(amount) {
    const val = Number(amount || 0);
    const hasFraction = Math.abs(val - Math.round(val)) > 0.001;
    return (
      '₹' +
      val.toLocaleString('en-IN', {
        minimumFractionDigits: hasFraction ? 2 : 0,
        maximumFractionDigits: 2
      })
    );
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(message, isError = false) {
    const container = $('toast-container');
    const toast = document.createElement('div');
    toast.className = 'toast' + (isError ? ' toast-error' : '');
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 4200);
  }

  async function adminApi(path, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    };
    if (state.adminToken) {
      headers.Authorization = `Bearer ${state.adminToken}`;
    }
    const resolvedPath = path.startsWith('/') ? `${ADMIN_BASE_PATH}${path}` : path;
    const res = await fetch(resolvedPath, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Admin request failed');
    }
    return data;
  }

  function setAdminNav(navName) {
    state.adminNav = navName;
    document.querySelectorAll('.admin-nav-link').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-admin-nav') === navName);
    });
    $('admin-sec-approvals').classList.toggle('hidden', navName !== 'approvals');
    $('admin-sec-users').classList.toggle('hidden', navName !== 'users');
    $('admin-sec-investments').classList.toggle('hidden', navName !== 'investments');
    $('admin-sec-transactions').classList.toggle('hidden', navName !== 'transactions');
    $('admin-sec-plans').classList.toggle('hidden', navName !== 'plans');
    $('admin-sec-payment').classList.toggle('hidden', navName !== 'payment');
    $('admin-sec-inquiries').classList.toggle('hidden', navName !== 'inquiries');
  }

  document.querySelectorAll('.admin-nav-link').forEach((btn) => {
    btn.addEventListener('click', () => setAdminNav(btn.getAttribute('data-admin-nav')));
  });

  function renderView() {
    const isAdmin = Boolean(state.adminToken && state.adminData);
    $('admin-auth-view').classList.toggle('hidden', isAdmin);
    $('admin-view').classList.toggle('hidden', !isAdmin);
    if (isAdmin) {
      renderAdmin();
      startAutoRefresh();
    } else {
      stopAutoRefresh();
    }
  }

  $('admin-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('admin-login-error');
    errBox.classList.add('hidden');

    const email = $('admin-email').value.trim();
    const passcode = $('admin-passcode').value.trim();

    try {
      const data = await adminApi('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ email, passcode })
      });
      state.adminToken = data.token;
      localStorage.setItem(ADMIN_TOKEN_KEY, data.token);
      state.adminData = data;
      state.adminNav = 'approvals';
      renderView();
      showToast(data.message);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  $('admin-logout-btn').addEventListener('click', async () => {
    try {
      await adminApi('/api/admin/logout', { method: 'POST' });
    } catch (_) {
      // ignore
    }
    state.adminToken = '';
    state.adminData = null;
    localStorage.removeItem(ADMIN_TOKEN_KEY);
    renderView();
    showToast('Signed out from Admin Panel.');
  });

  $('admin-refresh-btn').addEventListener('click', async () => {
    try {
      state.adminData = await adminApi('/api/admin/overview');
      renderAdmin();
      showToast('Admin records refreshed.');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  async function handleAdminRequestDecision(txnId, decision) {
    try {
      const data = await adminApi(`/api/admin/requests/${txnId}/${decision}`, { method: 'POST' });
      state.adminData = data;
      renderAdmin();
      showToast(data.message);
    } catch (err) {
      showToast(err.message, true);
    }
  }

  $('adm-approve-all-dep').addEventListener('click', async () => {
    try {
      const data = await adminApi('/api/admin/requests/approve-all', {
        method: 'POST',
        body: JSON.stringify({ type: 'deposit' })
      });
      state.adminData = data;
      renderAdmin();
      showToast(data.message);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('adm-approve-all-wd').addEventListener('click', async () => {
    try {
      const data = await adminApi('/api/admin/requests/approve-all', {
        method: 'POST',
        body: JSON.stringify({ type: 'withdrawal' })
      });
      state.adminData = data;
      renderAdmin();
      showToast(data.message);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  async function handleAdminInvestmentAction(invId, action) {
    try {
      const data = await adminApi(`/api/admin/investments/${invId}/action`, {
        method: 'POST',
        body: JSON.stringify({ action })
      });
      state.adminData = data;
      renderAdmin();
      showToast(data.message);
    } catch (err) {
      showToast(err.message, true);
    }
  }

  function invStatusClass(status) {
    if (status === 'active') return 'status-active';
    if (status === 'paused') return 'status-pending';
    if (status === 'cancelled') return 'status-rejected';
    return 'status-completed';
  }

  function renderInvControls(inv) {
    const isActive = inv.status === 'active';
    const isPaused = inv.status === 'paused';
    return `
      <div class="admin-action-row">
        ${isActive ? `<button type="button" class="btn btn-outline btn-sm" data-adm-inv="${escapeHtml(inv.id)}" data-adm-act="simulate-day">+1 Day</button>` : ''}
        ${isActive ? `<button type="button" class="btn btn-ghost btn-sm" data-adm-inv="${escapeHtml(inv.id)}" data-adm-act="pause">Pause</button>` : ''}
        ${isPaused ? `<button type="button" class="btn btn-primary btn-sm" data-adm-inv="${escapeHtml(inv.id)}" data-adm-act="resume">Resume</button>` : ''}
        ${isActive || isPaused ? `<button type="button" class="btn btn-outline btn-sm" data-adm-inv="${escapeHtml(inv.id)}" data-adm-act="complete">Complete</button>` : ''}
        ${isActive || isPaused ? `<button type="button" class="btn btn-danger-soft btn-sm" data-adm-inv="${escapeHtml(inv.id)}" data-adm-act="cancel">Cancel</button>` : ''}
      </div>
    `;
  }

  function bindInvestmentActionButtons(rootEl) {
    rootEl.querySelectorAll('[data-adm-inv]').forEach((btn) => {
      btn.addEventListener('click', () => {
        handleAdminInvestmentAction(btn.getAttribute('data-adm-inv'), btn.getAttribute('data-adm-act'));
      });
    });
  }

  function renderAdminApprovals(d) {
    const depTbody = $('adm-pending-deposits-tbody');
    if (d.pendingDeposits.length === 0) {
      depTbody.innerHTML =
        '<tr><td colspan="4" style="text-align:center;color:var(--text-muted);padding:24px;">No pending add money requests.</td></tr>';
    } else {
      depTbody.innerHTML = d.pendingDeposits
        .map(
          (t) => `
            <tr>
              <td><strong>${escapeHtml(t.userName)}</strong><br><span class="stat-sub">${escapeHtml(t.userEmail)} &bull; ${escapeHtml(t.userPhone)}</span></td>
              <td>
                ${t.reference ? `<strong class="text-amber" style="font-family:var(--font-mono);">UTR: ${escapeHtml(t.reference)}</strong><br>` : ''}
                <span>${escapeHtml(t.title)}</span><br>
                <span class="stat-sub">${new Date(t.createdAt).toLocaleString()}</span>
              </td>
              <td class="amt-pos">+${fmtMoney(t.amount)}</td>
              <td class="text-right">
                <div class="admin-action-row">
                  <button type="button" class="btn btn-primary btn-sm" data-adm-req="${escapeHtml(t.id)}" data-adm-dec="approve">Approve</button>
                  <button type="button" class="btn btn-danger-soft btn-sm" data-adm-req="${escapeHtml(t.id)}" data-adm-dec="reject">Reject</button>
                </div>
              </td>
            </tr>
          `
        )
        .join('');
    }

    const wdTbody = $('adm-pending-withdrawals-tbody');
    if (d.pendingWithdrawals.length === 0) {
      wdTbody.innerHTML =
        '<tr><td colspan="4" style="text-align:center;color:var(--text-muted);padding:24px;">No pending withdrawal requests.</td></tr>';
    } else {
      wdTbody.innerHTML = d.pendingWithdrawals
        .map(
          (t) => `
            <tr>
              <td><strong>${escapeHtml(t.userName)}</strong><br><span class="stat-sub">${escapeHtml(t.userEmail)} &bull; ${escapeHtml(t.userPhone)}</span></td>
              <td>${escapeHtml(t.destination || t.title)}<br><span class="stat-sub">${new Date(t.createdAt).toLocaleString()}</span></td>
              <td class="amt-neg">${fmtMoney(Math.abs(t.amount))}</td>
              <td class="text-right">
                <div class="admin-action-row">
                  <button type="button" class="btn btn-primary btn-sm" data-adm-req="${escapeHtml(t.id)}" data-adm-dec="approve">Approve</button>
                  <button type="button" class="btn btn-danger-soft btn-sm" data-adm-req="${escapeHtml(t.id)}" data-adm-dec="reject">Reject &amp; Refund</button>
                </div>
              </td>
            </tr>
          `
        )
        .join('');
    }

    document.querySelectorAll('[data-adm-req]').forEach((btn) => {
      btn.addEventListener('click', () => {
        handleAdminRequestDecision(btn.getAttribute('data-adm-req'), btn.getAttribute('data-adm-dec'));
      });
    });
  }

  function renderAdminUsersVault(d) {
    const container = $('adm-users-cards');
    const q = state.userSearch.trim().toLowerCase();
    const filteredUsers = d.users.filter((u) => {
      if (!q) return true;
      return (
        u.fullName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.phone.toLowerCase().includes(q) ||
        u.id.toLowerCase().includes(q)
      );
    });

    if (filteredUsers.length === 0) {
      container.innerHTML =
        '<div class="ledger-card" style="padding:28px;text-align:center;color:var(--text-muted);">No matching users found.</div>';
      return;
    }

    container.innerHTML = filteredUsers
      .map((u) => {
        const storedRows =
          u.storedInvestments && u.storedInvestments.length > 0
            ? u.storedInvestments
                .map(
                  (inv) => `
                    <tr>
                      <td><strong>${escapeHtml(inv.machineName)}</strong><br><span class="stat-sub">${escapeHtml(inv.id)} &bull; ${new Date(inv.createdAt).toLocaleDateString()}</span></td>
                      <td><strong>${fmtMoney(inv.amount)}</strong></td>
                      <td><span class="text-emerald">+${fmtMoney(inv.dailyReturn)}/d</span> (${inv.dailyRatePercent}%)</td>
                      <td>${inv.claimedDays} / ${inv.durationDays} days<br><span class="stat-sub">Claimed: ${fmtMoney(inv.totalClaimed)}</span></td>
                      <td><span class="status-pill ${invStatusClass(inv.status)}">${escapeHtml(inv.status)}</span></td>
                      <td class="text-right">${renderInvControls(inv)}</td>
                    </tr>
                  `
                )
                .join('')
            : '<tr><td colspan="6" style="text-align:center;color:var(--text-soft);padding:16px;">No stored investments for this user yet.</td></tr>';

        const isSuspended = u.accountStatus === 'suspended';
        const acctBadgeCls = isSuspended ? 'status-rejected' : 'status-active';
        const wdLock = u.withdrawalLock || {};
        const wdCooldown = Boolean(wdLock.locked && wdLock.reason === 'cooldown');
        const wdPending = Boolean(wdLock.locked && wdLock.reason === 'pending');
        const wdHrsLeft = wdCooldown ? Math.max(1, Math.ceil((wdLock.remainingMs || 0) / 3600000)) : 0;
        const wdDaysLeft = Math.floor(wdHrsLeft / 24);
        const wdRemHrs = wdHrsLeft % 24;
        const wdStatusText = wdPending
          ? 'Pending Request'
          : wdCooldown
            ? `Weekly Locked (${wdDaysLeft}d ${wdRemHrs}h)`
            : 'Unlocked (Ready)';
        const wdStatusCls = wdPending || wdCooldown ? 'text-amber' : 'text-emerald';

        return `
          <article class="user-vault-card">
            <div class="user-vault-head">
              <div>
                <h3>
                  ${escapeHtml(u.fullName)}
                  <span class="status-pill ${acctBadgeCls}" style="margin-left:8px;">${escapeHtml(u.accountStatus || 'active')}</span>
                  <span class="stat-sub">(${escapeHtml(u.id)})</span>
                </h3>
                <div class="user-vault-meta">
                  <span>Email: <strong>${escapeHtml(u.email)}</strong></span>
                  <span>Phone: <strong>${escapeHtml(u.phone)}</strong></span>
                  <span>Ref Code: <strong class="text-emerald">${escapeHtml(u.referralCode || '-')}</strong></span>
                  <span>Team: <strong>${u.teamMembersCount || 0}</strong></span>
                  <span>Joined: ${new Date(u.createdAt).toLocaleDateString()}</span>
                </div>
              </div>
              <div class="admin-action-row">
                <div class="admin-wallet-adjust">
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    placeholder="Enter ₹ amount"
                    class="admin-wallet-input"
                    data-adm-wallet-input="${escapeHtml(u.id)}"
                  />
                  <button type="button" class="btn btn-primary btn-sm" data-adm-wallet-action="give" data-adm-user="${escapeHtml(u.id)}">+ Give Money</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-adm-wallet-action="cut" data-adm-user="${escapeHtml(u.id)}">- Cut Amount</button>
                </div>
                ${
                  wdCooldown
                    ? `<button type="button" class="btn btn-primary btn-sm" data-adm-unlock-wd="${escapeHtml(u.id)}" data-adm-user-name="${escapeHtml(u.fullName)}">Unlock Withdrawal</button>`
                    : `<button type="button" class="btn btn-outline btn-sm" data-adm-unlock-wd="${escapeHtml(u.id)}" data-adm-user-name="${escapeHtml(u.fullName)}">Unlock Withdrawal</button>`
                }
                <button type="button" class="btn ${isSuspended ? 'btn-primary' : 'btn-outline'} btn-sm" data-adm-toggle-user="${escapeHtml(u.id)}" data-adm-next-status="${isSuspended ? 'active' : 'suspended'}">
                  ${isSuspended ? 'Activate Account' : 'Suspend Account'}
                </button>
                <button type="button" class="btn btn-danger-soft btn-sm" data-adm-delete-user="${escapeHtml(u.id)}" data-adm-user-name="${escapeHtml(u.fullName)}">
                  Delete Account
                </button>
              </div>
            </div>

            <div class="user-vault-stats">
              <div>
                <span>Wallet Balance</span>
                <strong class="text-emerald">${fmtMoney(u.walletBalance)}</strong>
              </div>
              <div>
                <span>Total Deposited</span>
                <strong>${fmtMoney(u.totalDeposited)}</strong>
              </div>
              <div>
                <span>Total Invested (All-Time)</span>
                <strong class="text-amber">${fmtMoney(u.totalInvestedAllTime)}</strong>
              </div>
              <div>
                <span>Total Earned (Returns + Ref)</span>
                <strong class="text-emerald">${fmtMoney(u.totalEarned)} <span class="stat-sub">(+${fmtMoney(u.referralEarned || 0)} ref)</span></strong>
              </div>
              <div>
                <span>Total Withdrawn</span>
                <strong>${fmtMoney(u.totalWithdrawn)}</strong>
              </div>
              <div>
                <span>Withdrawal Access</span>
                <strong class="${wdStatusCls}">${wdStatusText}</strong>
              </div>
            </div>

            <div class="user-stored-head">
              Stored Investments (${u.totalInvestmentsCount} Total &bull; ${u.activeInvestmentsCount} Active)
            </div>
            <div class="table-wrap">
              <table class="ledger-table">
                <thead>
                  <tr>
                    <th>Machine Plan</th>
                    <th>Invested Amount</th>
                    <th>Daily Return</th>
                    <th>Progress</th>
                    <th>Status</th>
                    <th class="text-right">Controls</th>
                  </tr>
                </thead>
                <tbody>${storedRows}</tbody>
              </table>
            </div>
          </article>
        `;
      })
      .join('');

    container.querySelectorAll('[data-adm-wallet-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const userId = btn.getAttribute('data-adm-user');
        const mode = btn.getAttribute('data-adm-wallet-action');
        const input = container.querySelector(`[data-adm-wallet-input="${userId}"]`);
        const entered = Number(input ? input.value : '');
        if (!Number.isFinite(entered) || entered <= 0) {
          showToast('Please enter a valid amount greater than ₹0.', true);
          if (input) input.focus();
          return;
        }
        const amount = mode === 'cut' ? -Math.abs(entered) : Math.abs(entered);
        try {
          const data = await adminApi(`/api/admin/users/${userId}/adjust-wallet`, {
            method: 'POST',
            body: JSON.stringify({
              amount,
              note: mode === 'cut' ? `Admin Deducted ₹${Math.abs(entered)}` : `Admin Added ₹${Math.abs(entered)}`
            })
          });
          state.adminData = data;
          renderAdmin();
          showToast(data.message);
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });

    container.querySelectorAll('[data-adm-unlock-wd]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const userId = btn.getAttribute('data-adm-unlock-wd');
        try {
          const data = await adminApi(`/api/admin/users/${userId}/unlock-withdrawal`, {
            method: 'POST'
          });
          state.adminData = data;
          renderAdmin();
          showToast(data.message);
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });

    container.querySelectorAll('[data-adm-delete-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const userId = btn.getAttribute('data-adm-delete-user');
        const userName = btn.getAttribute('data-adm-user-name') || 'this user';
        if (!window.confirm(`Permanently delete "${userName}" and all their investments, transactions, and sessions? This cannot be undone.`)) {
          return;
        }
        try {
          const data = await adminApi(`/api/admin/users/${userId}`, {
            method: 'DELETE'
          });
          state.adminData = data;
          renderAdmin();
          showToast(data.message);
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });

    container.querySelectorAll('[data-adm-toggle-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const userId = btn.getAttribute('data-adm-toggle-user');
        const accountStatus = btn.getAttribute('data-adm-next-status');
        try {
          const data = await adminApi(`/api/admin/users/${userId}`, {
            method: 'PATCH',
            body: JSON.stringify({ accountStatus })
          });
          state.adminData = data;
          renderAdmin();
          showToast(data.message);
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });

    bindInvestmentActionButtons(container);
  }

  $('adm-user-search').addEventListener('input', (e) => {
    state.userSearch = e.target.value;
    if (state.adminData) renderAdminUsersVault(state.adminData);
  });

  function renderAdminInvestments(d) {
    const tbody = $('adm-investments-tbody');
    if (d.investments.length === 0) {
      tbody.innerHTML =
        '<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:24px;">No investments recorded yet.</td></tr>';
      return;
    }

    tbody.innerHTML = d.investments
      .map(
        (inv) => `
          <tr>
            <td><strong>${escapeHtml(inv.userName)}</strong><br><span class="stat-sub">${escapeHtml(inv.userEmail)}</span></td>
            <td><strong>${escapeHtml(inv.machineName)}</strong><br><span class="stat-sub">${escapeHtml(inv.category)}</span></td>
            <td><strong>${fmtMoney(inv.amount)}</strong></td>
            <td><span class="text-emerald">+${fmtMoney(inv.dailyReturn)}/d</span><br><span class="stat-sub">${inv.claimedDays}/${inv.durationDays} days claimed</span></td>
            <td><span class="status-pill ${invStatusClass(inv.status)}">${escapeHtml(inv.status)}</span></td>
            <td class="text-right">${renderInvControls(inv)}</td>
          </tr>
        `
      )
      .join('');

    bindInvestmentActionButtons(tbody);
  }

  function renderAdminTransactions(d) {
    const typeFilter = $('adm-txn-type-filter').value;
    const statusFilter = $('adm-txn-status-filter').value;
    const filteredTxns = d.transactions.filter(
      (t) => (typeFilter === 'all' || t.type === typeFilter) && (statusFilter === 'all' || t.status === statusFilter)
    );

    const txnTbody = $('adm-transactions-tbody');
    if (filteredTxns.length === 0) {
      txnTbody.innerHTML =
        '<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:24px;">No matching transactions.</td></tr>';
      return;
    }

    txnTbody.innerHTML = filteredTxns
      .map((t) => {
        const isPos = t.amount >= 0;
        const statusCls =
          t.status === 'completed'
            ? 'status-active'
            : t.status === 'pending'
              ? 'status-pending'
              : 'status-rejected';
        return `
          <tr>
            <td>${escapeHtml(new Date(t.createdAt).toLocaleString())}</td>
            <td><strong>${escapeHtml(t.userName)}</strong><br><span class="stat-sub">${escapeHtml(t.userEmail)}</span></td>
            <td>${escapeHtml(t.title)}</td>
            <td><span class="txn-type">${escapeHtml(t.type)}</span></td>
            <td><span class="status-pill ${statusCls}">${escapeHtml(t.status)}</span></td>
            <td class="text-right ${isPos ? 'amt-pos' : 'amt-neg'}">${isPos ? '+' : '-'}${fmtMoney(Math.abs(t.amount))}</td>
          </tr>
        `;
      })
      .join('');
  }

  $('adm-txn-type-filter').addEventListener('change', () => state.adminData && renderAdminTransactions(state.adminData));
  $('adm-txn-status-filter').addEventListener('change', () => state.adminData && renderAdminTransactions(state.adminData));

  function renderAdminPlans(d) {
    const grid = $('adm-plans-grid');
    grid.innerHTML = d.machines
      .map(
        (m) => `
          <form class="plan-card" data-adm-plan-form="${escapeHtml(m.id)}">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <div>
                <span class="stat-sub">${escapeHtml(m.category)}</span>
                <h3>${escapeHtml(m.name)}</h3>
              </div>
              <span class="status-pill status-active">${escapeHtml(m.badge)}</span>
            </div>
            <div class="plan-edit-grid">
              <div class="field-group">
                <label>Min Invest (₹)</label>
                <input type="number" name="minInvest" value="${m.minInvest}" required />
              </div>
              <div class="field-group">
                <label>Max Invest (₹)</label>
                <input type="number" name="maxInvest" value="${m.maxInvest}" required />
              </div>
              <div class="field-group">
                <label>Daily Rate (%)</label>
                <input type="number" step="0.1" name="dailyRatePercent" value="${m.dailyRatePercent}" required />
              </div>
              <div class="field-group">
                <label>Duration (Days)</label>
                <input type="number" name="durationDays" value="${m.durationDays}" required />
              </div>
            </div>
            <button type="submit" class="btn btn-primary btn-sm">Save Plan Settings</button>
          </form>
        `
      )
      .join('');

    grid.querySelectorAll('[data-adm-plan-form]').forEach((form) => {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const mId = form.getAttribute('data-adm-plan-form');
        const payload = {
          minInvest: Number(form.minInvest.value),
          maxInvest: Number(form.maxInvest.value),
          dailyRatePercent: Number(form.dailyRatePercent.value),
          durationDays: Number(form.durationDays.value)
        };
        try {
          const data = await adminApi(`/api/admin/machines/${mId}`, {
            method: 'PATCH',
            body: JSON.stringify(payload)
          });
          state.adminData = data;
          renderAdmin();
          showToast(data.message);
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });
  }

  function renderAdminInquiries(d) {
    const list = $('adm-inquiries-list');
    if (d.inquiries.length === 0) {
      list.innerHTML = '<p style="color:var(--text-muted);">No inquiries received yet.</p>';
      return;
    }

    list.innerHTML = d.inquiries
      .map((inq) => {
        const statusCls = inq.status === 'Answered' ? 'status-active' : 'status-pending';
        return `
          <form class="ticket-item" data-adm-inq-form="${escapeHtml(inq.id)}">
            <div class="ticket-top">
              <span class="ticket-id">#${escapeHtml(inq.id)} &bull; ${escapeHtml(inq.name)} (${escapeHtml(inq.email)})</span>
              <span class="status-pill ${statusCls}">${escapeHtml(inq.status)}</span>
            </div>
            <div><strong>${escapeHtml(inq.category)}:</strong> ${escapeHtml(inq.subject)}</div>
            <div class="ticket-msg">${escapeHtml(inq.message)}</div>
            <div class="field-group" style="margin-bottom:0;">
              <label>Customer Care Reply</label>
              <textarea name="reply" rows="2" required>${escapeHtml(inq.reply || '')}</textarea>
            </div>
            <div class="admin-action-row">
              <button type="submit" class="btn btn-primary btn-sm">Send / Update Reply</button>
            </div>
          </form>
        `;
      })
      .join('');

    list.querySelectorAll('[data-adm-inq-form]').forEach((form) => {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const inqId = form.getAttribute('data-adm-inq-form');
        try {
          const data = await adminApi(`/api/admin/inquiries/${inqId}/reply`, {
            method: 'POST',
            body: JSON.stringify({ reply: form.reply.value.trim() })
          });
          state.adminData = data;
          renderAdmin();
          showToast(data.message);
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });
  }

  function renderAdminPaymentSettings(d) {
    const p = d.paymentSettings;
    if (!p) return;
    $('adm-qr-upi-preview').textContent = `${p.merchantName} • ${p.upiId}`;
    $('adm-qr-preview').src = p.customQrData || `${ADMIN_BASE_PATH}/api/admin/payment-qr?v=${p.updatedAt}`;
    if (document.activeElement !== $('adm-pay-merchant')) {
      $('adm-pay-merchant').value = p.merchantName;
    }
    if (document.activeElement !== $('adm-pay-upi')) {
      $('adm-pay-upi').value = p.upiId;
    }
  }

  $('adm-payment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const merchantName = $('adm-pay-merchant').value.trim();
    const upiId = $('adm-pay-upi').value.trim();
    const fileInput = $('adm-pay-qr-file');

    let customQrData = undefined;
    if (fileInput.files && fileInput.files[0]) {
      customQrData = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Failed to read image file.'));
        reader.readAsDataURL(fileInput.files[0]);
      });
    }

    try {
      const data = await adminApi('/api/admin/payment-settings', {
        method: 'PUT',
        body: JSON.stringify({ merchantName, upiId, customQrData })
      });
      fileInput.value = '';
      state.adminData = data;
      renderAdmin();
      showToast(data.message);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('adm-reset-qr-btn').addEventListener('click', async () => {
    try {
      const data = await adminApi('/api/admin/payment-settings', {
        method: 'PUT',
        body: JSON.stringify({ clearCustomQr: true })
      });
      state.adminData = data;
      renderAdmin();
      showToast(data.message);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  function renderAdmin() {
    const d = state.adminData;
    if (!d) return;
    setAdminNav(state.adminNav);

    const s = d.stats;
    const totalPending = s.pendingDepositsCount + s.pendingWithdrawalsCount;
    $('admin-pending-badge').textContent = String(totalPending);
    $('admin-users-badge').textContent = String(s.totalUsers);
    $('adm-stat-dep-cnt').textContent = String(s.pendingDepositsCount);
    $('adm-stat-dep-amt').textContent = `${fmtMoney(s.pendingDepositsAmount)} waiting approval`;
    $('adm-stat-wd-cnt').textContent = String(s.pendingWithdrawalsCount);
    $('adm-stat-wd-amt').textContent = `${fmtMoney(s.pendingWithdrawalsAmount)} waiting payout`;
    $('adm-stat-inv-cnt').textContent = `${s.activeInvestmentsCount} Active`;
    $('adm-stat-inv-amt').textContent = `${fmtMoney(s.totalActiveCapital)} running • ${s.totalStoredInvestmentsCount} total stored`;
    $('adm-stat-users').textContent = `${s.totalUsers} Users`;
    $('adm-stat-flow').textContent = `Deposits ${fmtMoney(s.totalApprovedDeposits)} • Payouts ${fmtMoney(s.totalApprovedWithdrawals)}`;

    renderAdminApprovals(d);
    renderAdminUsersVault(d);
    renderAdminInvestments(d);
    renderAdminTransactions(d);
    renderAdminPlans(d);
    renderAdminPaymentSettings(d);
    renderAdminInquiries(d);
  }

  function stopAutoRefresh() {
    if (state.refreshTimerId) {
      clearInterval(state.refreshTimerId);
      state.refreshTimerId = null;
    }
  }

  function startAutoRefresh() {
    stopAutoRefresh();
    state.refreshTimerId = setInterval(async () => {
      if (!state.adminToken) return;
      const activeTag = document.activeElement && document.activeElement.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
      try {
        state.adminData = await adminApi('/api/admin/overview');
        renderAdmin();
      } catch (_) {
        // ignore transient refresh errors
      }
    }, 5000);
  }

  async function init() {
    if (state.adminToken) {
      try {
        state.adminData = await adminApi('/api/admin/overview');
      } catch (_) {
        state.adminToken = '';
        state.adminData = null;
        localStorage.removeItem(ADMIN_TOKEN_KEY);
      }
    }
    renderView();
  }

  init();
})();
