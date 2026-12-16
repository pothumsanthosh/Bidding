import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ELECTRONIC_AUCTION_CONFIG } from '@auction-hub/shared';
import { hashPassword } from '../auth/crypto.js';
import { runInTransaction } from './schema.js';
import { insertElectronicAuction40Pack } from '../data/electronicAuction40.js';
import type { BootstrapCreatorConfig } from '../config.js';

export interface SeedOptions {
  includeDemoData?: boolean;
  bootstrapCreator?: BootstrapCreatorConfig;
}

export function seedInitialData(db: DatabaseSync, mediaDir?: string, options?: SeedOptions) {
  if (mediaDir) {
    (db as unknown as { __mediaDir?: string }).__mediaDir = mediaDir;
  }
  const now = new Date().toISOString();
  const isProduction = process.env.NODE_ENV === 'production';
  // Guarantee demo credentials are never seeded when running in production.
  const shouldSeedDemo =
    !isProduction && (options?.includeDemoData ?? process.env.SEED_DEMO_DATA !== 'false');

  runInTransaction(db, () => {
    db.prepare(
      `INSERT OR IGNORE INTO platform_settings (id, platform_name, tagline, primary_accent, allow_public_signup, updated_at)
       VALUES ('default', 'AUCTION HUB', 'CREATE. COMPETE. CONQUER.', '#43D9C5', 1, ?)`,
    ).run(now);

    if (options?.bootstrapCreator) {
      const existingRoleCreator = db
        .prepare(`SELECT id FROM users WHERE platform_role = 'CREATOR' LIMIT 1`)
        .get() as { id: string } | undefined;
      const normalizedEmail = options.bootstrapCreator.email.trim().toLowerCase();
      const existingEmail = db
        .prepare(`SELECT id FROM users WHERE LOWER(email) = ?`)
        .get(normalizedEmail) as { id: string } | undefined;
      if (!existingRoleCreator && !existingEmail) {
        db.prepare(
          `INSERT INTO users (id, email, password_hash, display_name, platform_role, status, preferred_theme, reduced_motion, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'CREATOR', 'ACTIVE', 'dark', 0, ?, ?)`,
        ).run(
          `usr_creator_${crypto.randomUUID()}`,
          normalizedEmail,
          hashPassword(options.bootstrapCreator.password),
          options.bootstrapCreator.displayName,
          now,
          now,
        );
      }
    }

    if (!shouldSeedDemo) {
      return;
    }

    const existingCreator = db
      .prepare(`SELECT id, firebase_uid FROM users WHERE platform_role = 'CREATOR' LIMIT 1`)
      .get() as { id: string; firebase_uid: string | null } | undefined;

    if (existingCreator) {
      // Ensure Creator is Platform Owner only and Organizer owns seeded IETE organization & event
      const existingOrganizer = db
        .prepare(`SELECT id FROM users WHERE email = 'organizer@college.edu'`)
        .get() as { id: string } | undefined;
      if (existingOrganizer) {
        if (!existingCreator.firebase_uid) {
          db.prepare(`UPDATE users SET display_name = 'Platform Owner' WHERE id = ?`).run(
            existingCreator.id,
          );
        }
        db.prepare(`UPDATE organizations SET owner_user_id = ? WHERE id = 'org_iete_forum'`).run(
          existingOrganizer.id,
        );
        db.prepare(`UPDATE events SET owner_user_id = ? WHERE id = 'evt_iete_electronic_auction'`).run(
          existingOrganizer.id,
        );
        db.prepare(
          `INSERT OR IGNORE INTO event_members (id, event_id, user_id, role, permissions_json, joined_at)
           VALUES (?, 'evt_iete_electronic_auction', ?, 'EVENT_ORGANIZER', '{}', ?)`,
        ).run(`em_${crypto.randomUUID()}`, existingOrganizer.id, now);
      }

      // Upgrade built-in Electronic Auction event once to official 3-round 40-question pack
      const has40Pack =
        (
          db
            .prepare(
              `SELECT COUNT(*) as cnt FROM questions WHERE event_id = 'evt_iete_electronic_auction' AND id LIKE 'ea40_q%'`,
            )
            .get() as { cnt: number }
        ).cnt >= 40;

      if (!has40Pack && existingOrganizer) {
        db.prepare(`DELETE FROM bids WHERE event_id = 'evt_iete_electronic_auction'`).run();
        db.prepare(`DELETE FROM transactions WHERE event_id = 'evt_iete_electronic_auction'`).run();
        db.prepare(`DELETE FROM leaderboard_snapshots WHERE event_id = 'evt_iete_electronic_auction'`).run();
        db.prepare(`DELETE FROM recovery_sessions WHERE event_id = 'evt_iete_electronic_auction'`).run();
        db.prepare(`DELETE FROM auction_rounds WHERE event_id = 'evt_iete_electronic_auction'`).run();
        db.prepare(`DELETE FROM media_assets WHERE event_id = 'evt_iete_electronic_auction' AND kind = 'QUESTION_IMAGE'`).run();
        db.prepare(`DELETE FROM questions WHERE event_id = 'evt_iete_electronic_auction'`).run();
        db.prepare(
          `UPDATE events
           SET config_json = ?, active_stage_round = 1, status = 'REGISTRATION_OPEN', offline_mode_active = 0, updated_at = ?
           WHERE id = 'evt_iete_electronic_auction'`,
        ).run(JSON.stringify(ELECTRONIC_AUCTION_CONFIG), now);
        db.prepare(
          `UPDATE teams SET balance = 5000, correct_answers = 0, incorrect_answers = 0, recovery_used = 0
           WHERE event_id = 'evt_iete_electronic_auction'`,
        ).run();
        insertElectronicAuction40Pack(db, {
          eventId: 'evt_iete_electronic_auction',
          ownerUserId: existingOrganizer.id,
          mediaDir,
          useFixedQuestionIds: true,
          includeRecoveryPool: true,
        });
      } else {
        const evtRow = db
          .prepare(`SELECT config_json FROM events WHERE id = 'evt_iete_electronic_auction'`)
          .get() as { config_json: string } | undefined;
        if (evtRow?.config_json.includes('"EXPERT"')) {
          db.prepare(
            `UPDATE events SET config_json = ?, updated_at = ? WHERE id = 'evt_iete_electronic_auction'`,
          ).run(JSON.stringify(ELECTRONIC_AUCTION_CONFIG), now);
        }
      }
      return;
    }

    // Check if an older DB exists with owner@auctionhub.io / iete@college.edu / captain.*
    const legacyOwner = db
      .prepare(`SELECT id FROM users WHERE email = 'owner@auctionhub.io'`)
      .get() as { id: string } | undefined;

    if (legacyOwner) {
      db.prepare(
        `UPDATE users SET email = 'creator@auctionhub.io', password_hash = ?, display_name = 'Platform Owner', platform_role = 'CREATOR', updated_at = ? WHERE id = ?`,
      ).run(hashPassword('CreatorPass123!'), now, legacyOwner.id);

      db.prepare(
        `UPDATE users SET email = 'organizer@college.edu', password_hash = ?, display_name = 'IETE Event Organizer', platform_role = 'ORGANIZER', updated_at = ? WHERE email = 'iete@college.edu'`,
      ).run(hashPassword('OrganizerPass123!'), now);

      db.prepare(
        `UPDATE users SET email = 'user.alpha@college.edu', password_hash = ?, display_name = 'Arjun Mehta', platform_role = 'USER', updated_at = ? WHERE email = 'captain.alpha@college.edu'`,
      ).run(hashPassword('UserPass123!'), now);

      db.prepare(
        `UPDATE users SET email = 'user.beta@college.edu', password_hash = ?, display_name = 'Priya Nair', platform_role = 'USER', updated_at = ? WHERE email = 'captain.beta@college.edu'`,
      ).run(hashPassword('UserPass123!'), now);

      const migratedOrg = db
        .prepare(`SELECT id FROM users WHERE email = 'organizer@college.edu'`)
        .get() as { id: string } | undefined;
      if (migratedOrg) {
        db.prepare(`UPDATE organizations SET owner_user_id = ? WHERE id = 'org_iete_forum'`).run(
          migratedOrg.id,
        );
        db.prepare(
          `UPDATE events SET owner_user_id = ? WHERE id = 'evt_iete_electronic_auction'`,
        ).run(migratedOrg.id);
      }
      return;
    }

    const creatorId = 'usr_creator_main';
    const organizerId = 'usr_iete_organizer';
    const user1Id = 'usr_participant_alpha';
    const user2Id = 'usr_participant_beta';
    const orgId = 'org_iete_forum';
    const eventId = 'evt_iete_electronic_auction';

    db.prepare(
      `INSERT INTO users (id, email, password_hash, display_name, platform_role, status, preferred_theme, reduced_motion, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'CREATOR', 'ACTIVE', 'dark', 0, ?, ?)`,
    ).run(creatorId, 'creator@auctionhub.io', hashPassword('CreatorPass123!'), 'Platform Owner', now, now);

    db.prepare(
      `INSERT INTO users (id, email, password_hash, display_name, platform_role, status, preferred_theme, reduced_motion, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'ORGANIZER', 'ACTIVE', 'dark', 0, ?, ?)`,
    ).run(
      organizerId,
      'organizer@college.edu',
      hashPassword('OrganizerPass123!'),
      'IETE Event Organizer',
      now,
      now,
    );

    db.prepare(
      `INSERT INTO users (id, email, password_hash, display_name, platform_role, status, preferred_theme, reduced_motion, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'USER', 'ACTIVE', 'dark', 0, ?, ?)`,
    ).run(user1Id, 'user.alpha@college.edu', hashPassword('UserPass123!'), 'Arjun Mehta', now, now);

    db.prepare(
      `INSERT INTO users (id, email, password_hash, display_name, platform_role, status, preferred_theme, reduced_motion, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'USER', 'ACTIVE', 'dark', 0, ?, ?)`,
    ).run(user2Id, 'user.beta@college.edu', hashPassword('UserPass123!'), 'Priya Nair', now, now);

    db.prepare(
      `INSERT INTO organizations (id, name, slug, type, owner_user_id, description, created_at)
       VALUES (?, 'IETE Student Forum', 'iete-student-forum', 'CLUB', ?, 'Official technical chapter hosting engineering competitions.', ?)`,
    ).run(orgId, organizerId, now);

    const startsAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 3).toISOString();
    db.prepare(
      `INSERT INTO events (
        id, organization_id, owner_user_id, template_id, name, subtitle, tagline, description,
        category, mode, venue, starts_at, status, visibility, invite_code, theme_color,
        offline_mode_active, config_json, created_at, updated_at
      ) VALUES (?, ?, ?, 'electronic-auction-iete', 'ELECTRONIC AUCTION', 'THE BLIND BIDDING CHALLENGE', 'THINK SMART. BID BLIND. WIN BIG.',
        'Flagship IETE Student Forum blind bidding electronics engineering challenge for teams of 4.',
        'Engineering & Electronics', 'HYBRID', 'Main Auditorium & Live Arena', ?, 'REGISTRATION_OPEN', 'PUBLIC',
        'IETE-EA26', '#43D9C5', 0, ?, ?, ?)`,
    ).run(eventId, orgId, organizerId, startsAt, JSON.stringify(ELECTRONIC_AUCTION_CONFIG), now, now);

    // Organizer independently owns and operates their event (no Creator assignment needed)
    db.prepare(
      `INSERT INTO event_members (id, event_id, user_id, role, permissions_json, joined_at)
       VALUES (?, ?, ?, 'EVENT_ORGANIZER', '{}', ?)`,
    ).run(
      crypto.randomUUID(),
      eventId,
      organizerId,
      now,
    );

    const team1Id = 'team_silicon_titans';
    const team2Id = 'team_pulse_pioneers';

    db.prepare(
      `INSERT INTO teams (id, event_id, name, captain_user_id, invite_code, balance, correct_answers, incorrect_answers, recovery_used, status, created_at)
       VALUES (?, ?, 'Silicon Titans', ?, 'TM-SILICON', 5000, 0, 0, 0, 'ACTIVE', ?)`,
    ).run(team1Id, eventId, user1Id, now);

    db.prepare(
      `INSERT INTO teams (id, event_id, name, captain_user_id, invite_code, balance, correct_answers, incorrect_answers, recovery_used, status, created_at)
       VALUES (?, ?, 'Pulse Pioneers', ?, 'TM-PULSE', 5000, 0, 0, 0, 'ACTIVE', ?)`,
    ).run(team2Id, eventId, user2Id, now);

    db.prepare(
      `INSERT INTO event_members (id, event_id, user_id, role, permissions_json, joined_at)
       VALUES (?, ?, ?, 'TEAM_LEAD', '{}', ?), (?, ?, ?, 'TEAM_LEAD', '{}', ?)`,
    ).run(crypto.randomUUID(), eventId, user1Id, now, crypto.randomUUID(), eventId, user2Id, now);

    db.prepare(
      `INSERT INTO team_members (id, event_id, team_id, user_id, role, joined_at)
       VALUES (?, ?, ?, ?, 'TEAM_LEAD', ?), (?, ?, ?, ?, 'TEAM_LEAD', ?)`,
    ).run(crypto.randomUUID(), eventId, team1Id, user1Id, now, crypto.randomUUID(), eventId, team2Id, user2Id, now);

    db.prepare(
      `INSERT INTO transactions (id, idempotency_key, event_id, team_id, round_id, previous_balance, amount, new_balance, type, reason, admin_user_id, created_at)
       VALUES (?, ?, ?, ?, NULL, 0, 5000, 5000, 'STARTING_BALANCE', 'Initial Electronic Auction credit allocation', ?, ?),
              (?, ?, ?, ?, NULL, 0, 5000, 5000, 'STARTING_BALANCE', 'Initial Electronic Auction credit allocation', ?, ?)`,
    ).run(
      crypto.randomUUID(),
      `seed-start-${team1Id}`,
      eventId,
      team1Id,
      organizerId,
      now,
      crypto.randomUUID(),
      `seed-start-${team2Id}`,
      eventId,
      team2Id,
      organizerId,
      now,
    );

    insertElectronicAuction40Pack(db, {
      eventId,
      ownerUserId: organizerId,
      mediaDir,
      useFixedQuestionIds: true,
      includeRecoveryPool: true,
    });
  });
}
