CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL UNIQUE,
  wallet_balance REAL NOT NULL DEFAULT 0,
  total_deposited REAL NOT NULL DEFAULT 0,
  total_earned REAL NOT NULL DEFAULT 0,
  total_withdrawn REAL NOT NULL DEFAULT 0,
  account_status TEXT NOT NULL DEFAULT 'active',
  referral_code TEXT UNIQUE,
  referred_by TEXT,
  referral_earned REAL NOT NULL DEFAULT 0,
  withdrawal_unlocked_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS machines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  location TEXT NOT NULL,
  image TEXT NOT NULL,
  scale_label TEXT NOT NULL,
  min_invest REAL NOT NULL,
  max_invest REAL NOT NULL,
  daily_rate_percent REAL NOT NULL,
  duration_days INTEGER NOT NULL,
  total_capacity REAL NOT NULL,
  funded_amount REAL NOT NULL,
  uptime TEXT NOT NULL,
  badge TEXT NOT NULL,
  description TEXT NOT NULL,
  specs_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS investments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  machine_id TEXT NOT NULL,
  machine_name TEXT NOT NULL,
  category TEXT NOT NULL,
  amount REAL NOT NULL,
  daily_rate_percent REAL NOT NULL,
  daily_return REAL NOT NULL,
  duration_days INTEGER NOT NULL,
  claimed_days INTEGER NOT NULL DEFAULT 0,
  simulated_days INTEGER NOT NULL DEFAULT 0,
  total_claimed REAL NOT NULL DEFAULT 0,
  principal_returned INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  method TEXT,
  reference TEXT,
  destination TEXT,
  amount REAL NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS inquiries (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  category TEXT NOT NULL,
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  contact_preference TEXT,
  status TEXT NOT NULL,
  reply TEXT,
  created_at INTEGER NOT NULL,
  answered_at INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token TEXT PRIMARY KEY,
  admin_email TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  upi_id TEXT NOT NULL,
  merchant_name TEXT NOT NULL,
  custom_qr_data TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS referral_rewards (
  id TEXT PRIMARY KEY,
  referrer_id TEXT NOT NULL,
  referred_user_id TEXT NOT NULL,
  reward_type TEXT NOT NULL,
  investment_id TEXT,
  invested_amount REAL NOT NULL DEFAULT 0,
  reward_amount REAL NOT NULL,
  description TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (referrer_id) REFERENCES users(id),
  FOREIGN KEY (referred_user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_investments_user ON investments(user_id);
CREATE INDEX IF NOT EXISTS idx_transactions_user_status ON transactions(user_id, status);
CREATE INDEX IF NOT EXISTS idx_inquiries_user ON inquiries(user_id);
CREATE INDEX IF NOT EXISTS idx_referral_rewards_referrer ON referral_rewards(referrer_id);
