import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS platform_settings (
  id TEXT PRIMARY KEY,
  platform_name TEXT NOT NULL DEFAULT 'AUCTION HUB',
  tagline TEXT NOT NULL DEFAULT 'CREATE. COMPETE. CONQUER.',
  logo_url TEXT,
  primary_accent TEXT NOT NULL DEFAULT '#43D9C5',
  allow_public_signup INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  firebase_uid TEXT,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  platform_role TEXT NOT NULL DEFAULT 'USER',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  preferred_theme TEXT NOT NULL DEFAULT 'dark',
  reduced_motion INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  logo_url TEXT,
  description TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  name TEXT NOT NULL,
  subtitle TEXT,
  tagline TEXT,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  mode TEXT NOT NULL,
  venue TEXT,
  starts_at TEXT NOT NULL,
  ends_at TEXT,
  registration_deadline TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  visibility TEXT NOT NULL DEFAULT 'PUBLIC',
  invite_code TEXT NOT NULL UNIQUE,
  theme_color TEXT NOT NULL DEFAULT '#43D9C5',
  logo_url TEXT,
  banner_url TEXT,
  offline_mode_active INTEGER NOT NULL DEFAULT 0,
  active_stage_round INTEGER NOT NULL DEFAULT 1,
  cover_url TEXT,
  poster_url TEXT,
  gallery_json TEXT NOT NULL DEFAULT '[]',
  config_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS event_members (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  permissions_json TEXT NOT NULL DEFAULT '{}',
  joined_at TEXT NOT NULL,
  UNIQUE(event_id, user_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  name TEXT NOT NULL,
  logo_url TEXT,
  avatar_url TEXT,
  captain_user_id TEXT NOT NULL,
  invite_code TEXT NOT NULL UNIQUE,
  balance INTEGER NOT NULL DEFAULT 0,
  correct_answers INTEGER NOT NULL DEFAULT 0,
  incorrect_answers INTEGER NOT NULL DEFAULT 0,
  recovery_used INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TEXT NOT NULL,
  UNIQUE(event_id, name),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (captain_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS team_members (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  joined_at TEXT NOT NULL,
  UNIQUE(event_id, user_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  category TEXT NOT NULL,
  difficulty TEXT NOT NULL,
  question_type TEXT NOT NULL DEFAULT 'MCQ',
  prompt TEXT NOT NULL,
  options_json TEXT NOT NULL,
  correct_answer TEXT NOT NULL,
  explanation TEXT,
  images_json TEXT NOT NULL DEFAULT '[]',
  used_in_round_id TEXT,
  skipped_at TEXT,
  skipped_in_stage INTEGER,
  is_recovery_pool INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS auction_rounds (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  round_number INTEGER NOT NULL,
  category TEXT NOT NULL,
  difficulty TEXT NOT NULL,
  question_id TEXT,
  opening_bid INTEGER NOT NULL,
  bid_increment INTEGER NOT NULL,
  reward_multiplier REAL NOT NULL,
  answer_time_seconds INTEGER NOT NULL,
  bidding_time_seconds INTEGER NOT NULL DEFAULT 45,
  max_answer_attempts INTEGER NOT NULL,
  status TEXT NOT NULL,
  ranked_bidders_json TEXT NOT NULL DEFAULT '[]',
  active_attempt_index INTEGER NOT NULL DEFAULT 0,
  bidding_started_at TEXT,
  bidding_deadline_at TEXT,
  attempt_started_at TEXT,
  attempt_deadline_at TEXT,
  paused_from_status TEXT,
  remaining_ms_on_pause INTEGER,
  answer_revealed INTEGER NOT NULL DEFAULT 0,
  winning_team_id TEXT,
  outcome_summary TEXT,
  bonuses_distributed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(event_id, round_number),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS recovery_sessions (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  chosen_topic TEXT NOT NULL,
  chosen_index INTEGER NOT NULL,
  topics_json TEXT NOT NULL,
  question_id TEXT,
  started_at TEXT NOT NULL,
  deadline_at TEXT NOT NULL,
  status TEXT NOT NULL,
  reward_awarded INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(event_id, team_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS bids (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  round_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  submitted_by_user_id TEXT NOT NULL,
  amount INTEGER NOT NULL DEFAULT 0,
  is_pass INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'SUBMITTED',
  rank INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(round_id, team_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (round_id) REFERENCES auction_rounds(id) ON DELETE CASCADE,
  FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  event_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  round_id TEXT,
  previous_balance INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  new_balance INTEGER NOT NULL,
  type TEXT NOT NULL,
  reason TEXT NOT NULL,
  admin_user_id TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS leaderboard_snapshots (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  round_id TEXT,
  rankings_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS event_activities (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  actor_user_id TEXT,
  actor_role TEXT NOT NULL,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS invitations (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  team_id TEXT,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'PENDING',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS offline_reconciliations (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  batch_reference TEXT NOT NULL UNIQUE,
  entries_json TEXT NOT NULL,
  preview_json TEXT NOT NULL,
  confirmed_by_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  event_id TEXT,
  question_id TEXT,
  team_id TEXT,
  kind TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  original_name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  focal_x REAL NOT NULL DEFAULT 50,
  focal_y REAL NOT NULL DEFAULT 50,
  storage_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_media_event ON media_assets(event_id, kind);
CREATE INDEX IF NOT EXISTS idx_media_owner ON media_assets(owner_user_id, kind);
CREATE INDEX IF NOT EXISTS idx_events_org ON events(organization_id);
CREATE INDEX IF NOT EXISTS idx_event_members_user ON event_members(user_id);
CREATE INDEX IF NOT EXISTS idx_teams_event ON teams(event_id);
CREATE INDEX IF NOT EXISTS idx_questions_event ON questions(event_id, category, difficulty);
CREATE INDEX IF NOT EXISTS idx_rounds_event ON auction_rounds(event_id, round_number);
CREATE INDEX IF NOT EXISTS idx_bids_round ON bids(round_id);
CREATE INDEX IF NOT EXISTS idx_transactions_event_team ON transactions(event_id, team_id, created_at);
CREATE INDEX IF NOT EXISTS idx_activities_event ON event_activities(event_id, created_at);
`;

export function createDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec(SCHEMA_SQL);
  // Safe column upgrades for existing SQLite databases
  const roundCols = db
    .prepare(`PRAGMA table_info(auction_rounds)`)
    .all() as Array<{ name: string }>;
  const colNames = new Set(roundCols.map((c) => c.name));
  if (!colNames.has('paused_from_status')) {
    db.exec(`ALTER TABLE auction_rounds ADD COLUMN paused_from_status TEXT;`);
  }
  if (!colNames.has('remaining_ms_on_pause')) {
    db.exec(`ALTER TABLE auction_rounds ADD COLUMN remaining_ms_on_pause INTEGER;`);
  }

  const ensureColumn = (table: string, col: string, ddl: string) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === col)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl};`);
    }
  };
  ensureColumn('users', 'firebase_uid', 'firebase_uid TEXT');
  ensureColumn('events', 'active_stage_round', 'active_stage_round INTEGER NOT NULL DEFAULT 1');
  ensureColumn('events', 'cover_url', 'cover_url TEXT');
  ensureColumn('events', 'poster_url', 'poster_url TEXT');
  ensureColumn('events', 'gallery_json', `gallery_json TEXT NOT NULL DEFAULT '[]'`);
  ensureColumn('teams', 'avatar_url', 'avatar_url TEXT');
  ensureColumn('questions', 'question_type', `question_type TEXT NOT NULL DEFAULT 'MCQ'`);
  ensureColumn('questions', 'images_json', `images_json TEXT NOT NULL DEFAULT '[]'`);
  ensureColumn('questions', 'skipped_at', 'skipped_at TEXT');
  ensureColumn('questions', 'skipped_in_stage', 'skipped_in_stage INTEGER');
  ensureColumn('auction_rounds', 'answer_revealed', 'answer_revealed INTEGER NOT NULL DEFAULT 0');
  ensureColumn('auction_rounds', 'bidding_time_seconds', 'bidding_time_seconds INTEGER NOT NULL DEFAULT 45');
  ensureColumn('auction_rounds', 'bidding_started_at', 'bidding_started_at TEXT');
  ensureColumn('auction_rounds', 'bidding_deadline_at', 'bidding_deadline_at TEXT');
  ensureColumn('media_assets', 'storage_provider', `storage_provider TEXT NOT NULL DEFAULT 'local'`);
  ensureColumn('media_assets', 'storage_path', 'storage_path TEXT');

  // Migrate legacy role values safely to the 3-portal model (CREATOR, ORGANIZER, USER) and remove Captain
  db.exec(`
    UPDATE users SET platform_role = 'CREATOR' WHERE platform_role = 'PLATFORM_OWNER';
    UPDATE event_members SET role = 'TEAM_LEAD' WHERE role = 'TEAM_CAPTAIN';
    UPDATE team_members SET role = 'TEAM_LEAD' WHERE role = 'TEAM_CAPTAIN';
    DELETE FROM event_members WHERE role = 'EVENT_CREATOR';
  `);

  // Non-destructively reconcile any legacy duplicate CREATOR rows before creating single-Creator unique index
  const legacyCreators = db
    .prepare(
      `SELECT id FROM users
       WHERE platform_role = 'CREATOR'
       ORDER BY
         CASE WHEN firebase_uid IS NOT NULL THEN 0 ELSE 1 END,
         CASE WHEN id IN ('usr_platform_owner', 'usr_creator_main') THEN 0 ELSE 1 END,
         created_at ASC`,
    )
    .all() as Array<{ id: string }>;

  if (legacyCreators.length > 1) {
    for (const extra of legacyCreators.slice(1)) {
      const ownsWorkspace = Boolean(
        db.prepare(`SELECT 1 FROM organizations WHERE owner_user_id = ? LIMIT 1`).get(extra.id) ||
          db.prepare(`SELECT 1 FROM events WHERE owner_user_id = ? LIMIT 1`).get(extra.id),
      );
      db.prepare(`UPDATE users SET platform_role = ? WHERE id = ?`).run(
        ownsWorkspace ? 'ORGANIZER' : 'USER',
        extra.id,
      );
    }
  }

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_firebase_uid
    ON users(firebase_uid)
    WHERE firebase_uid IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_single_creator_account
    ON users(platform_role)
    WHERE platform_role = 'CREATOR';
  `);
  return db;
}

export function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback errors if already closed
    }
    throw error;
  }
}

export function queryOne<T>(db: DatabaseSync, sql: string, ...params: unknown[]): T | undefined {
  return db.prepare(sql).get(...(params as never[])) as unknown as T | undefined;
}

export function queryAll<T>(db: DatabaseSync, sql: string, ...params: unknown[]): T[] {
  return db.prepare(sql).all(...(params as never[])) as unknown as T[];
}
