/**
 * Single source of truth for the PostgreSQL schema.
 * Includes backward-compatible upgrades for existing databases.
 */

import { pgConfig } from '../../config/database/postgres.js';

const t = pgConfig.tables;

export const tableStatements = [
  `CREATE TABLE IF NOT EXISTS ${t.guilds} (
    id VARCHAR(20) PRIMARY KEY,
    config JSONB DEFAULT '{}',
    counters JSONB DEFAULT '[]',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`,

  `CREATE TABLE IF NOT EXISTS ${t.users} (
    id VARCHAR(20) PRIMARY KEY,
    username VARCHAR(100),
    discriminator VARCHAR(10),
    avatar VARCHAR(100),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`,

  `CREATE TABLE IF NOT EXISTS ${t.guild_users} (
    guild_id VARCHAR(20),
    user_id VARCHAR(20),
    joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (guild_id, user_id),
    FOREIGN KEY (guild_id) REFERENCES ${t.guilds}(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES ${t.users}(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS ${t.birthdays} (
    guild_id VARCHAR(20),
    user_id VARCHAR(20),
    month INTEGER NOT NULL,
    day INTEGER NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (guild_id, user_id),
    FOREIGN KEY (guild_id) REFERENCES ${t.guilds}(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES ${t.users}(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS ${t.giveaways} (
    id SERIAL PRIMARY KEY,
    guild_id VARCHAR(20),
    message_id VARCHAR(20) NOT NULL,
    data JSONB NOT NULL,
    ends_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (guild_id) REFERENCES ${t.guilds}(id) ON DELETE CASCADE,
    UNIQUE(guild_id, message_id)
  )`,

  `CREATE TABLE IF NOT EXISTS ${t.tickets} (
    guild_id VARCHAR(20),
    channel_id VARCHAR(20) PRIMARY KEY,
    data JSONB NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP,
    FOREIGN KEY (guild_id) REFERENCES ${t.guilds}(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS ${t.afk_status} (
    guild_id VARCHAR(20),
    user_id VARCHAR(20),
    reason TEXT,
    status_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP,
    PRIMARY KEY (guild_id, user_id),
    FOREIGN KEY (guild_id) REFERENCES ${t.guilds}(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES ${t.users}(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS ${t.welcome_configs} (
    guild_id VARCHAR(20) PRIMARY KEY,
    config JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (guild_id) REFERENCES ${t.guilds}(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS ${t.leveling_configs} (
    guild_id VARCHAR(20) PRIMARY KEY,
    config JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (guild_id) REFERENCES ${t.guilds}(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS ${t.user_levels} (
    guild_id VARCHAR(20),
    user_id VARCHAR(20),
    xp BIGINT NOT NULL DEFAULT 0,
    level INTEGER NOT NULL DEFAULT 0,
    total_xp BIGINT NOT NULL DEFAULT 0,
    weekly_xp BIGINT NOT NULL DEFAULT 0,
    monthly_xp BIGINT NOT NULL DEFAULT 0,
    last_message TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    rank INTEGER DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (guild_id, user_id),
    FOREIGN KEY (guild_id) REFERENCES ${t.guilds}(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES ${t.users}(id) ON DELETE CASCADE
  )`,

  `ALTER TABLE ${t.user_levels}
   ADD COLUMN IF NOT EXISTS weekly_xp BIGINT NOT NULL DEFAULT 0`,

  `ALTER TABLE ${t.user_levels}
   ADD COLUMN IF NOT EXISTS monthly_xp BIGINT NOT NULL DEFAULT 0`,

  `CREATE TABLE IF NOT EXISTS ${t.leveling_activity_stats} (
    guild_id VARCHAR(20) NOT NULL,
    user_id VARCHAR(20) NOT NULL,
    reaction_count BIGINT NOT NULL DEFAULT 0,
    voice_time_seconds BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (guild_id, user_id),
    FOREIGN KEY (guild_id) REFERENCES ${t.guilds}(id) ON DELETE CASCADE
  )`,

  // Legacy economy table retained during the migration.
  `CREATE TABLE IF NOT EXISTS ${t.economy} (
    guild_id VARCHAR(20),
    user_id VARCHAR(20),
    balance BIGINT DEFAULT 0,
    bank BIGINT DEFAULT 0,
    job_tier INTEGER DEFAULT 1,
    shifts_completed INTEGER DEFAULT 0,
    shift_days INTEGER DEFAULT 0,
    daily_streak INTEGER DEFAULT 0,
    data JSONB DEFAULT '{}',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (guild_id, user_id),
    FOREIGN KEY (guild_id) REFERENCES ${t.guilds}(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES ${t.users}(id) ON DELETE CASCADE
  )`,

  // Authoritative economy account table.
  `CREATE TABLE IF NOT EXISTS ${t.economy_accounts} (
    guild_id VARCHAR(20) NOT NULL,
    user_id VARCHAR(20) NOT NULL,
    pouch_balance BIGINT NOT NULL DEFAULT 0 CHECK (pouch_balance >= 0),
    bank_balance BIGINT NOT NULL DEFAULT 0 CHECK (bank_balance >= 0),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (guild_id, user_id),
    FOREIGN KEY (guild_id) REFERENCES ${t.guilds}(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES ${t.users}(id) ON DELETE CASCADE
  )`,

  // Normalized inventory ownership. Item definitions remain centrally
  // maintained in src/config/economy/itemCatalog.js.
  `CREATE TABLE IF NOT EXISTS ${t.economy_inventory} (
    guild_id VARCHAR(20) NOT NULL,
    user_id VARCHAR(20) NOT NULL,
    item_id VARCHAR(64) NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    item_state JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (guild_id, user_id, item_id),
    FOREIGN KEY (guild_id, user_id)
      REFERENCES ${t.economy_accounts}(guild_id, user_id) ON DELETE CASCADE
  )`,

  // Append-only economy transaction ledger.
  `CREATE TABLE IF NOT EXISTS ${t.economy_transactions} (
    id BIGSERIAL PRIMARY KEY,
    guild_id VARCHAR(20) NOT NULL,
    user_id VARCHAR(20) NOT NULL,
    transaction_type VARCHAR(64) NOT NULL,
    amount BIGINT NOT NULL CHECK (amount > 0),
    balance_type VARCHAR(32) NOT NULL,
    related_user_id VARCHAR(20),
    description TEXT,
    idempotency_key VARCHAR(128),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,

  `CREATE TABLE IF NOT EXISTS ${t.verification_audit} (
    id SERIAL PRIMARY KEY,
    guild_id VARCHAR(20) NOT NULL,
    user_id VARCHAR(20) NOT NULL,
    action VARCHAR(50) NOT NULL,
    source VARCHAR(50),
    moderator_id VARCHAR(20),
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`,

  `CREATE TABLE IF NOT EXISTS ${t.invite_tracking} (
    guild_id VARCHAR(20),
    inviter_id VARCHAR(20),
    invite_code VARCHAR(20),
    uses INTEGER DEFAULT 0,
    data JSONB DEFAULT '{}',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (guild_id, invite_code),
    FOREIGN KEY (guild_id) REFERENCES ${t.guilds}(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS ${t.application_roles} (
    guild_id VARCHAR(20),
    role_id VARCHAR(20),
    data JSONB DEFAULT '{}',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (guild_id, role_id),
    FOREIGN KEY (guild_id) REFERENCES ${t.guilds}(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS ${t.temp_data} (
    key VARCHAR(255) PRIMARY KEY,
    value JSONB NOT NULL,
    expires_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`,

  `CREATE TABLE IF NOT EXISTS ${t.cache_data} (
    key VARCHAR(255) PRIMARY KEY,
    value JSONB NOT NULL,
    expires_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`,
];

export const indexStatements = [
  `CREATE INDEX IF NOT EXISTS idx_guild_users_guild_id ON ${t.guild_users}(guild_id)`,
  `CREATE INDEX IF NOT EXISTS idx_guild_users_user_id ON ${t.guild_users}(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_birthdays_guild_id ON ${t.birthdays}(guild_id)`,
  `CREATE INDEX IF NOT EXISTS idx_birthdays_month_day ON ${t.birthdays}(month, day)`,
  `CREATE INDEX IF NOT EXISTS idx_giveaways_guild_id ON ${t.giveaways}(guild_id)`,
  `CREATE INDEX IF NOT EXISTS idx_giveaways_ends_at ON ${t.giveaways}(ends_at)`,
  `CREATE INDEX IF NOT EXISTS idx_tickets_guild_id ON ${t.tickets}(guild_id)`,
  `CREATE INDEX IF NOT EXISTS idx_tickets_expires_at ON ${t.tickets}(expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_afk_status_guild_id ON ${t.afk_status}(guild_id)`,
  `CREATE INDEX IF NOT EXISTS idx_afk_status_expires_at ON ${t.afk_status}(expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_user_levels_guild_id ON ${t.user_levels}(guild_id)`,
  `CREATE INDEX IF NOT EXISTS idx_user_levels_xp ON ${t.user_levels}(xp)`,
  `CREATE INDEX IF NOT EXISTS idx_user_levels_weekly ON ${t.user_levels}(guild_id, weekly_xp DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_user_levels_monthly ON ${t.user_levels}(guild_id, monthly_xp DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_leveling_activity_reactions ON ${t.leveling_activity_stats}(guild_id, reaction_count DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_leveling_activity_voice_time ON ${t.leveling_activity_stats}(guild_id, voice_time_seconds DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_economy_guild_id ON ${t.economy}(guild_id)`,
  `CREATE INDEX IF NOT EXISTS idx_economy_accounts_guild_user ON ${t.economy_accounts}(guild_id, user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_economy_inventory_item ON ${t.economy_inventory}(item_id)`,
  `CREATE INDEX IF NOT EXISTS idx_economy_inventory_member ON ${t.economy_inventory}(guild_id, user_id, item_id)`,

  `CREATE UNIQUE INDEX IF NOT EXISTS idx_economy_transactions_idempotency
   ON ${t.economy_transactions}(guild_id, idempotency_key)
   WHERE idempotency_key IS NOT NULL`,

  `CREATE INDEX IF NOT EXISTS idx_economy_transactions_member
   ON ${t.economy_transactions}(guild_id, user_id, created_at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_economy_transactions_related_member
   ON ${t.economy_transactions}(guild_id, related_user_id, created_at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_economy_transactions_created_at
   ON ${t.economy_transactions}(created_at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_verification_audit_guild_id ON ${t.verification_audit}(guild_id)`,
  `CREATE INDEX IF NOT EXISTS idx_verification_audit_user_id ON ${t.verification_audit}(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_verification_audit_created_at ON ${t.verification_audit}(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_temp_data_expires_at ON ${t.temp_data}(expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_cache_data_expires_at ON ${t.cache_data}(expires_at)`,
];

export const UPDATE_TIMESTAMP_FUNCTION = `
  CREATE OR REPLACE FUNCTION update_updated_at_column()
  RETURNS TRIGGER AS $$
  BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
  END;
  $$ language 'plpgsql';
`;

export const triggerDefinitions = [
  { name: 'update_guilds_updated_at', table: t.guilds },
  { name: 'update_users_updated_at', table: t.users },
  { name: 'update_welcome_configs_updated_at', table: t.welcome_configs },
  { name: 'update_leveling_configs_updated_at', table: t.leveling_configs },
  { name: 'update_user_levels_updated_at', table: t.user_levels },
  { name: 'update_leveling_activity_stats_updated_at', table: t.leveling_activity_stats },
  { name: 'update_economy_updated_at', table: t.economy },
  { name: 'update_economy_accounts_updated_at', table: t.economy_accounts },
  { name: 'update_economy_inventory_updated_at', table: t.economy_inventory },
  { name: 'update_application_roles_updated_at', table: t.application_roles },
  { name: 'update_invite_tracking_updated_at', table: t.invite_tracking },
  { name: 'update_guild_users_updated_at', table: t.guild_users },
  { name: 'update_birthdays_updated_at', table: t.birthdays },
  { name: 'update_giveaways_updated_at', table: t.giveaways },
  { name: 'update_tickets_updated_at', table: t.tickets },
  { name: 'update_afk_status_updated_at', table: t.afk_status },
];
