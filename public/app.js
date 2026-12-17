(() => {
  const TOKEN_KEY = 'natureplant_token';

  const state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    user: null,
    machines: [],
    companyStats: null,
    investments: [],
    transactions: [],
    inquiries: [],
    referralSummary: null,
    activeNav: 'home',
    activeFilter: 'all',
    ledgerFilter: 'all',
    selectedMachine: null,
    tickerTimerId: null,
    withdrawTimerId: null
  };

  const PAYOUT_FIRST_NAMES = [
    'Rohan', 'Sneha', 'Vikram', 'Ananya', 'Karan', 'Pooja', 'Arjun', 'Neha',
    'Siddharth', 'Meera', 'Rahul', 'Divya', 'Aditya', 'Kavita', 'Nikhil', 'Riya',
    'Manish', 'Shruti', 'Deepak', 'Tanvi', 'Gaurav', 'Swati', 'Harsh', 'Komal'
  ];

  const PAYOUT_LAST_NAMES = [
    'Verma', 'Iyer', 'Patel', 'Nair', 'Malhotra', 'Deshmukh', 'Reddy', 'Kulkarni',
    'Sharma', 'Gupta', 'Joshi', 'Mehta', 'Kapoor', 'Bansal', 'Chauhan', 'Rao'
  ];

  const PAYOUT_CHANNELS = [
    'via UPI', 'to HDFC Bank', 'via IMPS', 'to ICICI Bank', 'to SBI Bank', 'to Axis Bank'
  ];

  function generateWithdrawalFeed(count = 8) {
    const usedNames = new Set();
    const items = [];
    const timeLabels = ['Just now', '1m ago', '2m ago', '3m ago', '5m ago', '6m ago', '8m ago', '10m ago'];

    while (items.length < count) {
      const first = PAYOUT_FIRST_NAMES[Math.floor(Math.random() * PAYOUT_FIRST_NAMES.length)];
      const last = PAYOUT_LAST_NAMES[Math.floor(Math.random() * PAYOUT_LAST_NAMES.length)];
      const fullName = `${first} ${last}`;
      if (usedNames.has(fullName)) continue;
      usedNames.add(fullName);

      // Realistic INR withdrawal between ₹450 and ₹18,500 in clean ₹50 steps
      const step50 = Math.floor(Math.random() * 362) + 9; // 9..370 -> ₹450..₹18,500
      const amount = step50 * 50;
      const channel = PAYOUT_CHANNELS[Math.floor(Math.random() * PAYOUT_CHANNELS.length)];
      const time = timeLabels[items.length] || `${items.length + 2}m ago`;

      items.push({ fullName, amount, channel, time });
    }
    return items;
  }

  function renderWithdrawalTicker() {
    const track = $('payout-ticker-track');
    if (!track) return;
    const feed = generateWithdrawalFeed(8);
    const itemsHtml = feed
      .map(
        (entry) => `
          <div class="ticker-item">
            <strong>${escapeHtml(entry.fullName)}</strong>
            <span>withdrew</span>
            <span class="ticker-amount">${fmtWhole(entry.amount)}</span>
            <span>${escapeHtml(entry.channel)}</span>
            <span class="ticker-time">&bull; ${escapeHtml(entry.time)}</span>
          </div>
        `
      )
      .join('');
    // Duplicate items so CSS translateX(-50%) loops seamlessly
    track.innerHTML = itemsHtml + itemsHtml;
  }

  function startWithdrawalTicker() {
    renderWithdrawalTicker();
    if (state.tickerTimerId) {
      clearInterval(state.tickerTimerId);
    }
    state.tickerTimerId = setInterval(renderWithdrawalTicker, 60000);
  }

  function stopWithdrawalTicker() {
    if (state.tickerTimerId) {
      clearInterval(state.tickerTimerId);
      state.tickerTimerId = null;
    }
  }

  // DOM helpers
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

  function fmtWhole(amount) {
    return '₹' + Math.round(Number(amount || 0)).toLocaleString('en-IN');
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
    setTimeout(() => {
      toast.remove();
    }, 4200);
  }

  async function api(path, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (state.token) {
      headers.Authorization = `Bearer ${state.token}`;
    }
    const res = await fetch(path, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || 'Request failed');
      err.code = data.code;
      err.data = data;
      throw err;
    }
    return data;
  }

  // Auth tab switching
  function switchAuthTab(tabName) {
    const isLogin = tabName === 'login';
    $('tab-login').classList.toggle('active', isLogin);
    $('tab-register').classList.toggle('active', !isLogin);
    $('login-form').classList.toggle('hidden', !isLogin);
    $('register-form').classList.toggle('hidden', isLogin);
    $('login-error').classList.add('hidden');
    $('register-error').classList.add('hidden');
  }

  document.querySelectorAll('[data-auth-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchAuthTab(btn.getAttribute('data-auth-tab'));
    });
  });

  // Auth actions (Login & Register without OTP)
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('login-error');
    errBox.classList.add('hidden');

    const email = $('login-email').value.trim();
    const phone = $('login-phone').value.trim();

    try {
      const data = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, phone })
      });
      onAuthenticated(data);
      showToast('Signed in! Welcome to NaturePlant Capital.');
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  $('register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('register-error');
    errBox.classList.add('hidden');

    const fullName = $('reg-name').value.trim();
    const email = $('reg-email').value.trim();
    const phone = $('reg-phone').value.trim();
    const referralCode = $('reg-referral-code').value.trim().toUpperCase();

    try {
      const data = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ fullName, email, phone, referralCode })
      });
      onAuthenticated(data);
      showToast(data.message || 'Account registered! Welcome credit added to your wallet.');
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  $('logout-btn').addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch (_) {
      // ignore
    }
    state.token = '';
    state.user = null;
    localStorage.removeItem(TOKEN_KEY);
    stopWithdrawalTicker();
    stopWithdrawalTimer();
    renderAuthOrApp();
    showToast('You have been signed out.');
  });

  function applyUserPayload(data) {
    if (data.user) state.user = data.user;
    if (data.investments) state.investments = data.investments;
    if (data.transactions) state.transactions = data.transactions;
    if (data.inquiries) state.inquiries = data.inquiries;
    if (data.referralSummary) state.referralSummary = data.referralSummary;
    if (data.machines) state.machines = data.machines;
  }

  async function onAuthenticated(data) {
    state.token = data.token;
    localStorage.setItem(TOKEN_KEY, data.token);
    applyUserPayload(data);
    await loadMachines();
    state.activeNav = 'home';
    renderAuthOrApp();
  }

  async function loadMachines() {
    const data = await api('/api/machines');
    state.machines = data.machines || [];
    state.companyStats = data.companyStats || null;
  }

  function renderAuthOrApp() {
    const isLoggedIn = Boolean(state.token && state.user);
    $('auth-view').classList.toggle('hidden', isLoggedIn);
    $('app-view').classList.toggle('hidden', !isLoggedIn);
    if (isLoggedIn) {
      renderAll();
      if (!state.tickerTimerId) {
        startWithdrawalTicker();
      }
    } else {
      stopWithdrawalTicker();
    stopWithdrawalTimer();
    }
  }

  // Navigation
  function setActiveNav(navName) {
    state.activeNav = navName;
    document.querySelectorAll('.nav-link').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-nav') === navName);
    });
    $('section-home').classList.toggle('hidden', navName !== 'home');
    $('section-portfolio').classList.toggle('hidden', navName !== 'portfolio');
    $('section-referrals').classList.toggle('hidden', navName !== 'referrals');
    $('section-ledger').classList.toggle('hidden', navName !== 'ledger');
    $('section-support').classList.toggle('hidden', navName !== 'support');
  }

  document.querySelectorAll('.nav-link').forEach((btn) => {
    btn.addEventListener('click', () => {
      setActiveNav(btn.getAttribute('data-nav'));
    });
  });

  $('hero-my-machines-btn').addEventListener('click', () => setActiveNav('portfolio'));
  $('go-to-plans-btn').addEventListener('click', () => {
    setActiveNav('home');
    document.getElementById('machine-plans-anchor').scrollIntoView({ behavior: 'smooth' });
  });

  // Category filters
  document.querySelectorAll('#category-filters .filter-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeFilter = btn.getAttribute('data-filter');
      document.querySelectorAll('#category-filters .filter-pill').forEach((p) => {
        p.classList.toggle('active', p === btn);
      });
      renderMachines();
    });
  });

  function getMachineIconSvg(category) {
    if (category.includes('Agri') || category.includes('Hydro')) {
      return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M12 22V12" />
        <path d="M12 12C12 7 7 4 3 4c0 5 3 8 9 8z" />
        <path d="M12 14c0-4 4-7 9-7 0 4-3 7-9 7z" />
      </svg>`;
    }
    if (category.includes('Energy') || category.includes('Power')) {
      return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
      </svg>`;
    }
    return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="2" y="6" width="20" height="12" rx="2" />
      <path d="M6 12h4" />
      <path d="M14 12h4" />
      <path d="M12 2v4" />
      <path d="M12 18v4" />
    </svg>`;
  }

  function matchesFilter(machine, filter) {
    if (filter === 'all') return true;
    if (filter === 'Agri-Tech') {
      return machine.category.includes('Agri') || machine.category.includes('Hydro');
    }
    if (filter === 'Clean Energy') {
      return machine.category.includes('Biomass') || machine.category.includes('Renewable');
    }
    if (filter === 'Industrial') {
      return machine.category.includes('Cold') || machine.category.includes('Precision');
    }
    return true;
  }

  function formatCountdownMs(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const days = Math.floor(totalSec / 86400);
    const hours = Math.floor((totalSec % 86400) / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    return `${days}d ${String(hours).padStart(2, '0')}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }

  function stopWithdrawalTimer() {
    if (state.withdrawTimerId) {
      clearInterval(state.withdrawTimerId);
      state.withdrawTimerId = null;
    }
  }

  function updateWithdrawalCountdownUi() {
    const u = state.user;
    if (!u) return;
    const lock = u.withdrawalLock;
    const isLocked = Boolean(lock && lock.locked && lock.unlockAt && lock.unlockAt > Date.now());
    const remainingMs = isLocked ? Math.max(0, lock.unlockAt - Date.now()) : 0;

    if (!isLocked && lock && lock.locked && lock.reason === 'cooldown') {
      lock.locked = false;
      stopWithdrawalTimer();
    }

    const hintEl = $('stat-claimable-hint');
    if (hintEl) {
      if (isLocked) {
        hintEl.textContent = `Next withdrawal unlocks in ${formatCountdownMs(remainingMs)}`;
      } else {
        hintEl.textContent =
          u.pendingClaimable > 0
            ? `Withdrawable: ${fmtMoney(u.withdrawableBalance)} • ${fmtMoney(u.pendingClaimable)} ready to claim`
            : `Withdrawable Returns: ${fmtMoney(u.withdrawableBalance)} (Min ₹100 • 1/week)`;
      }
    }

    const timerBox = $('withdraw-weekly-timer-box');
    const countdownEl = $('withdraw-weekly-countdown');
    const reasonEl = $('withdraw-weekly-reason');
    const submitBtn = $('withdraw-submit-btn');
    if (timerBox && countdownEl && reasonEl && submitBtn) {
      if (isLocked) {
        timerBox.classList.remove('hidden');
        countdownEl.textContent = formatCountdownMs(remainingMs);
        reasonEl.textContent =
          lock.reason === 'pending'
            ? 'Your withdrawal request is pending Admin approval. Only 1 withdrawal is allowed every week.'
            : 'Weekly withdrawal completed. Next withdrawal unlocks automatically when this 7-day timer finishes.';
        submitBtn.disabled = true;
      } else {
        timerBox.classList.add('hidden');
        submitBtn.disabled = false;
      }
    }
  }

  function syncWithdrawalTimer() {
    updateWithdrawalCountdownUi();
    const lock = state.user && state.user.withdrawalLock;
    const shouldTick = Boolean(lock && lock.locked && lock.unlockAt && lock.unlockAt > Date.now());
    if (shouldTick) {
      if (!state.withdrawTimerId) {
        state.withdrawTimerId = setInterval(updateWithdrawalCountdownUi, 1000);
      }
    } else {
      stopWithdrawalTimer();
    }
  }

  function renderHeaderAndStats() {
    const u = state.user;
    if (!u) return;
    $('header-wallet-balance').textContent = fmtMoney(u.walletBalance);
    $('user-avatar').textContent = (u.fullName || 'I').charAt(0).toUpperCase();
    $('user-name-display').textContent = u.fullName;
    $('user-contact-display').textContent = `${u.email} • ${u.phone}`;

    $('stat-wallet').textContent = fmtMoney(u.walletBalance);
    $('stat-capital').textContent = fmtMoney(u.activeCapital);
    $('stat-daily').textContent = `+${fmtMoney(u.dailyProjectedIncome)} / day`;
    $('stat-earned').textContent = fmtMoney(u.totalEarned);
    syncWithdrawalTimer();

    const activeCount = state.investments.filter((i) => i.status === 'active').length;
    $('nav-active-count').textContent = String(activeCount);
    $('nav-team-count').textContent = String((state.referralSummary && state.referralSummary.teamCount) || 0);

    if (state.companyStats) {
      $('company-aum').textContent = fmtWhole(state.companyStats.totalAum);
      $('company-units').textContent = `${state.companyStats.activeMachines} Machines`;
      $('company-investors').textContent = `${state.companyStats.verifiedInvestors.toLocaleString()}+`;
      $('company-uptime').textContent = `${state.companyStats.avgUptime} SLA`;
    }
  }

  function renderMachines() {
    const grid = $('machines-grid');
    const filtered = state.machines
      .filter((m) => matchesFilter(m, state.activeFilter))
      .sort((a, b) => a.minInvest - b.minInvest);

    grid.innerHTML = filtered
      .map((m) => {
        const dailySample = Math.round(m.minInvest * m.dailyRatePercent) / 100;
        const profitSample = Math.round(dailySample * m.durationDays * 100) / 100;
        const totalReturnSample = Math.round((m.minInvest + profitSample) * 100) / 100;
        const multiplier = Math.round((totalReturnSample / m.minInvest) * 100) / 100;
        const fundedPct = Math.min(100, Math.round((m.fundedAmount / m.totalCapacity) * 100));

        return `
          <article class="machine-card">
            <div class="machine-media">
              <img src="${escapeHtml(m.image || '/images/plan-1-sprout.jpg')}" alt="${escapeHtml(m.name)}" loading="lazy" />
              <div class="machine-media-overlay">
                <span class="scale-pill">${escapeHtml(m.scaleLabel || m.category)}</span>
                <span class="machine-badge">${escapeHtml(m.badge)}</span>
              </div>
            </div>

            <div>
              <h3 class="machine-title">${escapeHtml(m.name)}</h3>
              <p class="machine-meta">${escapeHtml(m.category)} &bull; ${escapeHtml(m.location)}</p>
            </div>

            <p class="machine-desc">${escapeHtml(m.description)}</p>

            <div class="plan-return-banner">
              <div class="banner-col">
                <span>Invest Amount</span>
                <strong>${fmtMoney(m.minInvest)}</strong>
              </div>
              <div class="banner-arrow">&rarr;</div>
              <div class="banner-col" style="text-align: right;">
                <span>Total Return (${multiplier}x)</span>
                <strong class="text-emerald">${fmtMoney(totalReturnSample)}</strong>
              </div>
            </div>

            <div class="machine-yield-box">
              <div class="yield-item">
                <span>Daily Return</span>
                <strong class="text-emerald">${fmtMoney(dailySample)} / day (${m.dailyRatePercent}%)</strong>
              </div>
              <div class="yield-item">
                <span>Plan Duration</span>
                <strong>${m.durationDays} Days</strong>
              </div>
              <div class="yield-item">
                <span>Net Profit</span>
                <strong class="text-emerald">+${fmtMoney(profitSample)}</strong>
              </div>
              <div class="yield-item">
                <span>Total Return</span>
                <strong class="text-emerald">${fmtMoney(totalReturnSample)}</strong>
              </div>
            </div>

            <ul class="machine-specs">
              ${m.specs.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}
            </ul>

            <div class="funding-bar-wrap">
              <div class="funding-bar-labels">
                <span>Pool Funded (${fundedPct}%)</span>
                <span>Uptime ${escapeHtml(m.uptime)}</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill" style="width: ${fundedPct}%"></div>
              </div>
            </div>

            <div class="machine-footer">
              <div class="min-invest-tag">
                <span>Starts From</span>
                <strong>${fmtWhole(m.minInvest)}</strong>
              </div>
              <button type="button" class="btn btn-primary btn-sm" data-invest-id="${escapeHtml(m.id)}">
                Invest Now
              </button>
            </div>
          </article>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-invest-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openInvestModal(btn.getAttribute('data-invest-id'));
      });
    });
  }

  function renderInvestments() {
    const container = $('investments-list');
    if (state.investments.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <h3>No Active Machine Investments Yet</h3>
          <p>Select one of NaturePlant Capital's industrial machines to begin earning daily returns.</p>
          <button type="button" class="btn btn-primary" id="empty-browse-btn">Browse Machine Plans</button>
        </div>
      `;
      $('empty-browse-btn').addEventListener('click', () => setActiveNav('home'));
      return;
    }

    container.innerHTML = state.investments
      .map((inv) => {
        const isCompleted = inv.status === 'completed';
        const isInactive = inv.status !== 'active';
        const statusCls =
          inv.status === 'active'
            ? 'status-active'
            : inv.status === 'paused'
              ? 'status-pending'
              : inv.status === 'cancelled'
                ? 'status-rejected'
                : 'status-completed';
        const canClaim = inv.status === 'active' && inv.claimableDays > 0;
        const machineInfo = state.machines.find((m) => m.id === inv.machineId);
        const thumbSrc = (machineInfo && machineInfo.image) || '/images/plan-1-sprout.jpg';

        return `
          <article class="inv-card">
            <div class="inv-header">
              <div class="inv-title-group">
                <img class="inv-thumb" src="${escapeHtml(thumbSrc)}" alt="${escapeHtml(inv.machineName)}" />
                <div>
                  <span class="badge-soft">${escapeHtml(inv.category)}</span>
                  <h3>${escapeHtml(inv.machineName)}</h3>
                </div>
              </div>
              <span class="status-pill ${statusCls}">${escapeHtml(inv.status)}</span>
            </div>

            <div class="inv-metrics">
              <div>
                <span>Invested Amount</span>
                <strong>${fmtMoney(inv.amount)}</strong>
              </div>
              <div>
                <span>Daily Return (${inv.dailyRatePercent}%)</span>
                <strong class="text-emerald">+${fmtMoney(inv.dailyReturn)} / day</strong>
              </div>
              <div>
                <span>Total Return Amount</span>
                <strong class="text-emerald">${fmtMoney(inv.totalPayoutAtMaturity)}</strong>
              </div>
            </div>

            <div class="funding-bar-wrap">
              <div class="funding-bar-labels">
                <span>Days Claimed: ${inv.claimedDays} / ${inv.durationDays} days</span>
                <span>Earned So Far: ${fmtMoney(inv.totalClaimed)}</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill" style="width: ${inv.progressPercent}%"></div>
              </div>
            </div>

            <div class="inv-footer">
              <div>
                ${
                  isCompleted
                    ? '<span class="text-emerald">Cycle completed &amp; 100% principal returned</span>'
                    : inv.status === 'paused'
                      ? '<span style="color: var(--amber); font-size: 0.84rem;">Paused by Admin</span>'
                      : inv.status === 'cancelled'
                        ? '<span style="color: #fca5a5; font-size: 0.84rem;">Cancelled &amp; refunded</span>'
                        : canClaim
                          ? `<strong class="text-emerald">${inv.claimableDays}d yield ready: ${fmtMoney(inv.claimableAmount)}</strong>`
                          : '<span style="color: var(--text-soft); font-size: 0.84rem;">Daily yield accrues automatically every 24 hours</span>'
                }
              </div>
              ${
                !isInactive
                  ? `<button type="button" class="btn ${canClaim ? 'btn-primary' : 'btn-outline'} btn-sm" ${
                      canClaim ? '' : 'disabled'
                    } data-claim-id="${escapeHtml(inv.id)}">
                      ${canClaim ? `Claim ${fmtMoney(inv.claimableAmount)}` : 'Up to Date'}
                    </button>`
                  : ''
              }
            </div>
          </article>
        `;
      })
      .join('');

    container.querySelectorAll('[data-claim-id]').forEach((btn) => {
      btn.addEventListener('click', () => claimInvestment(btn.getAttribute('data-claim-id')));
    });
  }

  document.querySelectorAll('#ledger-filters .filter-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.ledgerFilter = btn.getAttribute('data-ledger-filter');
      document.querySelectorAll('#ledger-filters .filter-pill').forEach((p) => {
        p.classList.toggle('active', p === btn);
      });
      renderLedger();
    });
  });

  function renderLedger() {
    const tbody = $('ledger-tbody');
    const allowedTypes = ['deposit', 'withdrawal', 'investment'];
    const filtered = state.transactions.filter(
      (t) =>
        allowedTypes.includes(t.type) &&
        (state.ledgerFilter === 'all' || t.type === state.ledgerFilter)
    );

    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" style="text-align:center; color: var(--text-muted); padding: 28px;">
            No deposit, withdrawal, or investment transactions found.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = filtered
      .map((t) => {
        const isPositive = t.amount >= 0;
        const dateStr = new Date(t.createdAt).toLocaleString('en-US', {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit'
        });

        const statusCls =
          t.status === 'completed'
            ? 'status-active'
            : t.status === 'pending'
              ? 'status-pending'
              : 'status-rejected';

        const amtCls =
          t.type === 'deposit'
            ? 'amt-deposit'
            : t.type === 'investment'
              ? 'amt-invest'
              : t.type === 'withdrawal'
                ? 'amt-withdraw'
                : isPositive
                  ? 'amt-pos'
                  : 'amt-neg';

        return `
          <tr>
            <td>${escapeHtml(dateStr)}</td>
            <td>${escapeHtml(t.title)}</td>
            <td><span class="txn-type">${escapeHtml(t.type)}</span></td>
            <td><span class="status-pill ${statusCls}">${escapeHtml(t.status)}</span></td>
            <td class="text-right ${amtCls}">
              ${isPositive ? '+' : '-'}${fmtMoney(Math.abs(t.amount))}
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function renderSupportTickets() {
    const container = $('support-tickets-list');
    if (!container) return;

    if (!state.inquiries || state.inquiries.length === 0) {
      container.innerHTML = `
        <p style="color: var(--text-muted); font-size: 0.86rem;">
          No inquiries submitted yet. Use the form to ask any question.
        </p>
      `;
      return;
    }

    container.innerHTML = state.inquiries
      .map((inq) => {
        const dateStr = new Date(inq.createdAt).toLocaleString('en-US', {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit'
        });
        const statusCls = inq.status === 'Answered' ? 'status-active' : 'status-completed';
        return `
          <div class="ticket-item">
            <div class="ticket-top">
              <span class="ticket-id">#${escapeHtml(inq.id)} &bull; ${escapeHtml(inq.category)}</span>
              <span class="status-pill ${statusCls}">${escapeHtml(inq.status)}</span>
            </div>
            <div class="ticket-subject">${escapeHtml(inq.subject)}</div>
            <div class="ticket-msg">${escapeHtml(inq.message)}</div>
            ${
              inq.reply
                ? `<div class="ticket-reply"><strong>Customer Care:</strong> ${escapeHtml(inq.reply)}</div>`
                : ''
            }
            <span class="stat-sub">Submitted ${escapeHtml(dateStr)} via ${escapeHtml(inq.contactPreference || 'Email & Phone')}</span>
          </div>
        `;
      })
      .join('');
  }

  function renderReferrals() {
    const r = state.referralSummary;
    const u = state.user;
    if (!r || !u) return;

    const inviteUrl = `${window.location.origin}/?ref=${encodeURIComponent(r.referralCode)}`;
    $('ref-my-code').textContent = r.referralCode;
    $('ref-invite-link').value = inviteUrl;
    $('ref-stat-team-count').textContent = String(r.teamCount);
    $('ref-stat-team-invest').textContent = fmtMoney(r.totalTeamInvestment);
    $('ref-stat-earned').textContent = fmtMoney(r.referralEarned);
    $('ref-stat-withdrawable').textContent = fmtMoney(u.withdrawableBalance);

    const teamTbody = $('ref-team-tbody');
    if (!r.teamMembers || r.teamMembers.length === 0) {
      teamTbody.innerHTML =
        '<tr><td colspan="4" style="text-align:center;color:var(--text-muted);padding:24px;">No team members yet. Share your referral code to invite your team!</td></tr>';
    } else {
      teamTbody.innerHTML = r.teamMembers
        .map(
          (m) => `
            <tr>
              <td><strong>${escapeHtml(m.fullName)}</strong><br><span class="stat-sub">${escapeHtml(m.email)}</span></td>
              <td>${new Date(m.joinedAt).toLocaleDateString()}</td>
              <td><strong>${fmtMoney(m.totalInvested)}</strong><br><span class="stat-sub">${m.investmentsCount} plan(s)</span></td>
              <td class="text-right amt-pos">+${fmtMoney(m.commissionEarned)}</td>
            </tr>
          `
        )
        .join('');
    }

    const rewardsTbody = $('ref-rewards-tbody');
    if (!r.rewards || r.rewards.length === 0) {
      rewardsTbody.innerHTML =
        '<tr><td colspan="3" style="text-align:center;color:var(--text-muted);padding:24px;">No referral income earned yet.</td></tr>';
    } else {
      rewardsTbody.innerHTML = r.rewards
        .map(
          (rw) => `
            <tr>
              <td>${new Date(rw.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
              <td>${escapeHtml(rw.description)}</td>
              <td class="text-right amt-pos">+${fmtMoney(rw.rewardAmount)}</td>
            </tr>
          `
        )
        .join('');
    }
  }

  $('copy-ref-code-btn').addEventListener('click', async () => {
    const code = $('ref-my-code').textContent.trim();
    try {
      await navigator.clipboard.writeText(code);
      showToast(`Copied referral code: ${code}`);
    } catch (_) {
      showToast(`Your referral code: ${code}`);
    }
  });

  $('copy-ref-link-btn').addEventListener('click', async () => {
    const link = $('ref-invite-link').value;
    try {
      await navigator.clipboard.writeText(link);
      showToast('Copied referral invite link!');
    } catch (_) {
      showToast(link);
    }
  });

  function renderAll() {
    setActiveNav(state.activeNav);
    renderHeaderAndStats();
    renderMachines();
    renderInvestments();
    renderReferrals();
    renderLedger();
    renderSupportTickets();
  }

  // Modals helpers
  function openModal(id) {
    $(id).classList.remove('hidden');
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
  }

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        backdrop.classList.add('hidden');
      }
    });
  });

  // Invest Modal logic
  function updateRoiCalculator() {
    const m = state.selectedMachine;
    if (!m) return;
    const amount = Number($('invest-amount').value) || 0;
    const dailyEarn = Math.round(amount * m.dailyRatePercent) / 100;
    const netProfit = Math.round(dailyEarn * m.durationDays * 100) / 100;
    const totalPayout = Math.round((amount + netProfit) * 100) / 100;

    $('calc-invest-amount').textContent = fmtMoney(amount);
    $('calc-daily-rate').textContent = `${m.dailyRatePercent}% / day`;
    $('calc-daily-earn').textContent = `+${fmtMoney(dailyEarn)} / day`;
    $('calc-duration').textContent = `${m.durationDays} days`;
    $('calc-net-profit').textContent = `+${fmtMoney(netProfit)}`;
    $('calc-total-payout').textContent = fmtMoney(totalPayout);
  }

  function openInvestModal(machineId) {
    const m = state.machines.find((item) => item.id === machineId);
    if (!m) return;
    state.selectedMachine = m;

    $('invest-error').classList.add('hidden');
    $('invest-machine-id').value = m.id;
    $('invest-modal-img').src = m.image || '/images/plan-1-sprout.jpg';
    $('invest-modal-img').alt = m.name;
    $('invest-modal-cat').textContent = m.scaleLabel || m.category;
    $('invest-modal-title').textContent = m.name;
    $('invest-modal-wallet').textContent = fmtMoney(state.user.walletBalance);

    const amountInput = $('invest-amount');
    amountInput.min = m.minInvest;
    amountInput.max = m.maxInvest;
    amountInput.value = m.minInvest;

    $('invest-range-hint').textContent = `Allowed range: ${fmtWhole(m.minInvest)} – ${fmtWhole(m.maxInvest)} (100% principal returned at maturity)`;

    const presets = [
      m.minInvest,
      m.minInvest === 299 ? 599 : m.minInvest * 2,
      m.minInvest === 299 ? 1299 : m.minInvest * 4,
      Math.min(m.maxInvest, m.minInvest === 299 ? 2499 : m.minInvest * 8)
    ].filter((v, idx, arr) => v >= m.minInvest && v <= m.maxInvest && arr.indexOf(v) === idx);

    $('invest-presets').innerHTML = presets
      .map((val) => `<button type="button" class="preset-chip" data-invest-preset="${val}">${fmtWhole(val)}</button>`)
      .join('');

    $('invest-presets')
      .querySelectorAll('[data-invest-preset]')
      .forEach((chip) => {
        chip.addEventListener('click', () => {
          amountInput.value = chip.getAttribute('data-invest-preset');
          updateRoiCalculator();
        });
      });

    updateRoiCalculator();
    openModal('invest-modal');
  }

  $('invest-amount').addEventListener('input', updateRoiCalculator);

  $('invest-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('invest-error');
    errBox.classList.add('hidden');

    const machineId = $('invest-machine-id').value;
    const amount = Number($('invest-amount').value);

    try {
      const data = await api('/api/investments', {
        method: 'POST',
        body: JSON.stringify({ machineId, amount })
      });
      applyUserPayload(data);
      closeModal('invest-modal');
      setActiveNav('portfolio');
      renderAll();
      showToast(data.message);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  // Deposit Modal logic (Step 1: Enter Amount -> Next -> Step 2: QR Payment + Required UTR)
  let currentPaymentInfo = {
    upiId: 'natureplant@upi',
    merchantName: 'NaturePlant Capital',
    qrImageUrl: '/images/payment-qr.jpeg'
  };

  function setDepositStep(stepNumber) {
    const isStep1 = stepNumber === 1;
    $('deposit-step-1').classList.toggle('hidden', !isStep1);
    $('deposit-step-2').classList.toggle('hidden', isStep1);
    $('deposit-step1-error').classList.add('hidden');
    $('deposit-error').classList.add('hidden');
  }

  async function refreshDepositQrBox() {
    const amount = Number($('deposit-amount').value) || 0;
    $('deposit-pay-preview').textContent = fmtMoney(amount);
    $('deposit-step2-amount').textContent = fmtMoney(amount);

    try {
      const info = await api('/api/payment-info');
      currentPaymentInfo = info;
    } catch (_) {
      // fallback to defaults
    }

    $('deposit-merchant-name').textContent = currentPaymentInfo.merchantName;
    if ($('deposit-upi-id')) {
      $('deposit-upi-id').textContent = currentPaymentInfo.upiId;
    }

    if (currentPaymentInfo.qrImageUrl && currentPaymentInfo.qrImageUrl.startsWith('data:')) {
      $('deposit-qr-img').src = currentPaymentInfo.qrImageUrl;
    } else if (currentPaymentInfo.qrImageUrl) {
      $('deposit-qr-img').src = currentPaymentInfo.qrImageUrl;
    }
  }

  $('open-deposit-btn').addEventListener('click', () => {
    setDepositStep(1);
    openModal('deposit-modal');
  });

  document.querySelectorAll('[data-deposit-preset]').forEach((chip) => {
    chip.addEventListener('click', () => {
      $('deposit-amount').value = chip.getAttribute('data-deposit-preset');
      $('deposit-step1-error').classList.add('hidden');
    });
  });

  async function goToDepositStep2() {
    const step1Err = $('deposit-step1-error');
    step1Err.classList.add('hidden');
    const amount = Number($('deposit-amount').value);
    if (!Number.isFinite(amount) || amount < 500 || amount > 100000) {
      step1Err.textContent = 'Please enter a valid amount between ₹500 (minimum) and ₹1,00,000 (maximum).';
      step1Err.classList.remove('hidden');
      return;
    }
    await refreshDepositQrBox();
    setDepositStep(2);
    $('deposit-reference').focus();
  }

  $('deposit-next-btn').addEventListener('click', goToDepositStep2);

  // If user presses Enter on Step 1 amount input, advance to Step 2 instead of submitting prematurely
  $('deposit-amount').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      goToDepositStep2();
    }
  });

  $('deposit-back-btn').addEventListener('click', () => setDepositStep(1));
  $('deposit-change-amount-btn').addEventListener('click', () => setDepositStep(1));

  if ($('copy-upi-btn')) {
    $('copy-upi-btn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(currentPaymentInfo.upiId);
        showToast(`Copied UPI ID: ${currentPaymentInfo.upiId}`);
      } catch (_) {
        showToast(`UPI ID: ${currentPaymentInfo.upiId}`);
      }
    });
  }

  $('deposit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('deposit-error');
    errBox.classList.add('hidden');

    const amount = Number($('deposit-amount').value);
    const reference = $('deposit-reference').value.trim().toUpperCase();

    if (!Number.isFinite(amount) || amount < 500 || amount > 100000) {
      setDepositStep(1);
      $('deposit-step1-error').textContent = 'Add Money amount must be between ₹500 and ₹1,00,000.';
      $('deposit-step1-error').classList.remove('hidden');
      return;
    }

    if (!/^[A-Z0-9]{8,22}$/.test(reference)) {
      errBox.textContent = 'Please enter a valid 8–22 character UTR / Transaction Reference ID after payment.';
      errBox.classList.remove('hidden');
      return;
    }

    try {
      const data = await api('/api/wallet/deposit', {
        method: 'POST',
        body: JSON.stringify({ amount, reference })
      });
      applyUserPayload(data);
      $('deposit-reference').value = '';
      setDepositStep(1);
      closeModal('deposit-modal');
      renderAll();
      showToast(data.message);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  // Withdraw Modal logic (Return balance only, Min ₹100 – Max available withdrawable balance)
  $('open-withdraw-btn').addEventListener('click', () => {
    $('withdraw-error').classList.add('hidden');
    const withdrawable = Number(state.user.withdrawableBalance || 0);
    $('withdraw-modal-wallet').textContent = fmtMoney(withdrawable);
    $('withdraw-modal-total-wallet').textContent = fmtMoney(state.user.walletBalance);

    const amountInput = $('withdraw-amount');
    if (withdrawable >= 100) {
      amountInput.max = String(withdrawable);
    } else {
      amountInput.removeAttribute('max');
    }

    const hintEl = $('withdraw-eligibility-hint');
    const reqRefs = Number((state.referralSummary && state.referralSummary.requiredReferredCount) || 1);
    if (withdrawable < 100) {
      hintEl.textContent =
        'You need at least ₹100 in earned returns to withdraw. Invest in a machine and collect returns first.';
      hintEl.style.color = 'var(--amber)';
    } else {
      hintEl.textContent = `Eligible to withdraw ₹100 up to ${fmtMoney(withdrawable)} (once per week • requires ${reqRefs} referred friend investment${reqRefs > 1 ? 's' : ''}).`;
      hintEl.style.color = 'var(--text-soft)';
    }
    syncWithdrawalTimer();
    openModal('withdraw-modal');
  });

  document.querySelectorAll('[data-withdraw-preset]').forEach((chip) => {
    chip.addEventListener('click', () => {
      $('withdraw-amount').value = chip.getAttribute('data-withdraw-preset');
    });
  });

  $('withdraw-max-btn').addEventListener('click', () => {
    const withdrawable = Math.round(Number(state.user.withdrawableBalance || 0) * 100) / 100;
    $('withdraw-amount').value = withdrawable > 0 ? String(withdrawable) : '';
  });

  function openReferralRequiredPopup(customMessage, customReqCount) {
    const r = state.referralSummary || {};
    const totalReferred = Number(r.teamCount || 0);
    const investedReferred = Number(r.investedTeamCount || 0);
    const reqCount = Number(customReqCount || r.requiredReferredCount || 1);

    $('ref-req-title').textContent = `${reqCount} Referred Friend Investment${reqCount > 1 ? 's' : ''} Required`;
    const defaultMsg =
      reqCount >= 2
        ? `Big investment plans (1.8x–2.0x) require 2 referred friends to invest before withdrawal (${investedReferred}/2 invested so far).`
        : totalReferred > 0
          ? 'Your referred friend has created an account, but has not invested in a machine yet. At least 1 referred friend must complete an investment before you can withdraw.'
          : 'You have not referred any friend yet. At least 1 referred friend must join using your referral code and invest in a machine plan before you can withdraw.';

    $('ref-req-message').textContent = customMessage || defaultMsg;
    $('ref-req-code').textContent = r.referralCode || (state.user && state.user.referralCode) || 'NP------';
    closeModal('withdraw-modal');
    openModal('referral-required-modal');
  }

  $('ref-req-copy-btn').addEventListener('click', async () => {
    const code = $('ref-req-code').textContent.trim();
    const link = `${window.location.origin}/?ref=${encodeURIComponent(code)}`;
    try {
      await navigator.clipboard.writeText(link);
      showToast('Copied invite link! Share it with a friend.');
    } catch (_) {
      showToast(link);
    }
  });

  $('ref-req-goto-btn').addEventListener('click', () => {
    closeModal('referral-required-modal');
    setActiveNav('referrals');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  $('withdraw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('withdraw-error');
    errBox.classList.add('hidden');

    const amount = Number($('withdraw-amount').value);
    const destination = $('withdraw-destination').value.trim();
    const withdrawable = Number(state.user.withdrawableBalance || 0);

    // 1. Check weekly cooldown lock first
    const lock = state.user && state.user.withdrawalLock;
    if (lock && lock.locked && lock.unlockAt && lock.unlockAt > Date.now()) {
      syncWithdrawalTimer();
      errBox.textContent = `Weekly withdrawal limit active. Next withdrawal unlocks in ${formatCountdownMs(lock.unlockAt - Date.now())}.`;
      errBox.classList.remove('hidden');
      return;
    }

    // 2. Check amount & withdrawable balance (do not show referral popup if user lacks required amount)
    if (!Number.isFinite(amount) || amount < 100) {
      errBox.textContent = 'Minimum withdrawal amount is ₹100.';
      errBox.classList.remove('hidden');
      return;
    }
    if (amount > withdrawable) {
      errBox.textContent =
        withdrawable < 100
          ? `You can only withdraw earned returns (current return balance: ${fmtMoney(withdrawable)}). Invest and collect at least ₹100 in returns first.`
          : `Insufficient earned return balance. You can withdraw up to ${fmtMoney(withdrawable)}.`;
      errBox.classList.remove('hidden');
      return;
    }

    // 3. Only when user HAS the required withdrawable amount, check if required referred friends (1 or 2) invested
    const investedTeamCount = Number((state.referralSummary && state.referralSummary.investedTeamCount) || 0);
    const requiredTeamCount = Number((state.referralSummary && state.referralSummary.requiredReferredCount) || 1);
    if (investedTeamCount < requiredTeamCount) {
      openReferralRequiredPopup(null, requiredTeamCount);
      return;
    }

    try {
      const data = await api('/api/wallet/withdraw', {
        method: 'POST',
        body: JSON.stringify({ amount, destination })
      });
      applyUserPayload(data);
      closeModal('withdraw-modal');
      renderAll();
      showToast(data.message);
    } catch (err) {
      if (err.code === 'REFERRAL_INVESTMENT_REQUIRED') {
        openReferralRequiredPopup(err.message, err.data && err.data.requiredReferredCount);
        return;
      }
      if (err.code === 'WITHDRAWAL_WEEKLY_LOCKED' && err.data && err.data.withdrawalLock) {
        state.user.withdrawalLock = err.data.withdrawalLock;
        syncWithdrawalTimer();
      }
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  // Portfolio yield claim
  async function claimInvestment(investmentId) {
    try {
      const data = await api(`/api/investments/${investmentId}/claim`, { method: 'POST' });
      applyUserPayload(data);
      renderAll();
      showToast(data.message);
    } catch (err) {
      showToast(err.message, true);
    }
  }

  // Customer Care navigation & inquiry submission
  function goToSupportDesk() {
    setActiveNav('support');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  $('floating-care-btn').addEventListener('click', goToSupportDesk);
  $('footer-care-link').addEventListener('click', goToSupportDesk);

  $('support-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('support-error');
    errBox.classList.add('hidden');

    const category = $('support-category').value;
    const subject = $('support-subject').value.trim();
    const message = $('support-message').value.trim();
    const contactPreference = $('support-preference').value;

    try {
      const data = await api('/api/support/inquiries', {
        method: 'POST',
        body: JSON.stringify({ category, subject, message, contactPreference })
      });
      applyUserPayload(data);
      $('support-subject').value = '';
      $('support-message').value = '';
      renderAll();
      showToast(data.message);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  // Public Customer Care modal (from login/register page)
  $('open-public-support-btn').addEventListener('click', () => {
    $('public-support-error').classList.add('hidden');
    $('public-support-reply').classList.add('hidden');
    openModal('public-support-modal');
  });

  $('public-support-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('public-support-error');
    const replyBox = $('public-support-reply');
    errBox.classList.add('hidden');
    replyBox.classList.add('hidden');

    const name = $('pub-sup-name').value.trim();
    const email = $('pub-sup-email').value.trim();
    const phone = $('pub-sup-phone').value.trim();
    const category = $('pub-sup-category').value;
    const subject = $('pub-sup-subject').value.trim();
    const message = $('pub-sup-message').value.trim();

    try {
      const data = await api('/api/support/public-inquiry', {
        method: 'POST',
        body: JSON.stringify({ name, email, phone, category, subject, message })
      });
      replyBox.textContent = `Ticket #${data.inquiry.id}: ${data.inquiry.reply}`;
      replyBox.classList.remove('hidden');
      $('pub-sup-subject').value = '';
      $('pub-sup-message').value = '';
      showToast(data.message);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  // Bootstrap on load
  async function init() {
    const params = new URLSearchParams(window.location.search);
    const refParam = params.get('ref');
    if (refParam) {
      $('reg-referral-code').value = refParam.trim().toUpperCase();
      switchAuthTab('register');
    }

    if (state.token) {
      try {
        const [meData] = await Promise.all([api('/api/auth/me'), loadMachines()]);
        applyUserPayload(meData);
      } catch (_) {
        state.token = '';
        state.user = null;
        localStorage.removeItem(TOKEN_KEY);
      }
    }
    renderAuthOrApp();
  }

  init();
})();
