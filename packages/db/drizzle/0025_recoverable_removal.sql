-- Recoverable removal (issue #91; docs/governance/recoverable-removal-contract.md).
--
-- Additive only: nothing existing reads any of it, so this is safe to apply ahead of the code.
--
-- * assets.origin / assets.removal_id, videos.removal_id — provenance and the tombstone pointer. A removed row is
--   never deleted; it keeps removal_id so it can be restored.
-- * removal_ledger — the write-ahead record of every removal (one ACTIVE removal per subject, enforced by a
--   partial unique index, which is what makes concurrent removal safe and retries idempotent).
-- * removal_events — append-only audit trail.
-- * removal_purge_acks — append-only record that a HUMAN manually purged a file (Founder-only, after absence is verified).
--   It records a completed action; nothing in this system performs a deletion.
-- * Triggers make these tables structurally undeletable and immutable: a programming error or a careless script cannot
--   erase the evidence. Permanent deletion is a manual, human storage decision.

ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "origin" text;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "removal_id" text;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN IF NOT EXISTS "removal_id" text;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "removal_ledger" (
  "id" text PRIMARY KEY NOT NULL,
  "subject_type" text NOT NULL,
  "subject_id" text NOT NULL,
  "production_id" text,
  "outcome" text NOT NULL,
  "state" text NOT NULL,
  "reason" text NOT NULL,
  "reason_code" text,
  "actor" text NOT NULL,
  "actor_principal" text,
  "drive_file_id" text,
  "file_name" text,
  "mime_type" text,
  "size_bytes" bigint,
  "content_md5" text,
  "drive_owner" text,
  "original_parent_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "trash_folder_id" text,
  "permissions_snapshot" jsonb,
  "dependents" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "subject_snapshot" jsonb,
  "last_error" text,
  "requested_at" timestamp with time zone DEFAULT now() NOT NULL,
  "state_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
  "restored_at" timestamp with time zone,
  "restored_by" text,
  CONSTRAINT "removal_ledger_subject_type_check" CHECK ("subject_type" IN ('asset','video')),
  CONSTRAINT "removal_ledger_outcome_check" CHECK ("outcome" IN ('trash','detach','blocked')),
  CONSTRAINT "removal_ledger_state_check" CHECK ("state" IN
    ('requested','moving','pending_review','approved_for_purge','recovery_hold','restoring','restored','detached','failed','blocked','purge_acknowledged')),
  -- There is deliberately no 'purged'/'deleted'/'expired' state: nothing in this system can express that IT deleted
  -- anything. 'purge_acknowledged' records a completed human action.
  CONSTRAINT "removal_ledger_reason_present" CHECK (length(btrim("reason")) > 0)
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "removal_ledger_one_active_per_subject"
  ON "removal_ledger" ("subject_type","subject_id")
  WHERE state IN ('requested','moving','pending_review','approved_for_purge','recovery_hold','restoring','detached','purge_acknowledged');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "removal_ledger_state_idx" ON "removal_ledger" ("state","state_changed_at");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "removal_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "removal_id" text NOT NULL,
  "at" timestamp with time zone DEFAULT now() NOT NULL,
  "actor" text NOT NULL,
  "from_state" text,
  "to_state" text NOT NULL,
  "detail" jsonb DEFAULT '{}'::jsonb NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "removal_events_removal_idx" ON "removal_events" ("removal_id","at");--> statement-breakpoint

CREATE OR REPLACE FUNCTION removal_forbid_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'removal records are never deleted (recoverable-removal policy): % on %', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION removal_events_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'removal_events is append-only: % is not permitted', TG_OP
    USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS removal_ledger_no_delete ON "removal_ledger";--> statement-breakpoint
CREATE TRIGGER removal_ledger_no_delete BEFORE DELETE ON "removal_ledger"
  FOR EACH ROW EXECUTE FUNCTION removal_forbid_delete();--> statement-breakpoint
DROP TRIGGER IF EXISTS removal_events_no_change ON "removal_events";--> statement-breakpoint
CREATE TRIGGER removal_events_no_change BEFORE UPDATE OR DELETE ON "removal_events"
  FOR EACH ROW EXECUTE FUNCTION removal_events_immutable();--> statement-breakpoint

-- TRUNCATE bypasses row-level triggers, so it needs its own statement-level guard.
DROP TRIGGER IF EXISTS removal_ledger_no_truncate ON "removal_ledger";--> statement-breakpoint
CREATE TRIGGER removal_ledger_no_truncate BEFORE TRUNCATE ON "removal_ledger"
  FOR EACH STATEMENT EXECUTE FUNCTION removal_forbid_delete();--> statement-breakpoint
DROP TRIGGER IF EXISTS removal_events_no_truncate ON "removal_events";--> statement-breakpoint
CREATE TRIGGER removal_events_no_truncate BEFORE TRUNCATE ON "removal_events"
  FOR EACH STATEMENT EXECUTE FUNCTION removal_events_immutable();--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "removal_purge_acks" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "removal_id" text NOT NULL,
  "acknowledged_at" timestamp with time zone DEFAULT now() NOT NULL,
  "actor" text NOT NULL,
  "actor_principal" text,
  "reason" text NOT NULL,
  "drive_file_id" text,
  "file_name" text,
  "size_bytes_snapshot" bigint,
  "reclaimed_bytes_reported" bigint,
  "reference" text,
  "absence_evidence" jsonb NOT NULL,
  CONSTRAINT "removal_purge_acks_removal_id_unique" UNIQUE ("removal_id"),
  CONSTRAINT "removal_purge_acks_removal_fk" FOREIGN KEY ("removal_id") REFERENCES "removal_ledger" ("id"),
  CONSTRAINT "removal_purge_acks_reason_present" CHECK (length(btrim("reason")) > 0),
  CONSTRAINT "removal_purge_acks_bytes_nonneg" CHECK (("reclaimed_bytes_reported" IS NULL OR "reclaimed_bytes_reported" >= 0)
    AND ("size_bytes_snapshot" IS NULL OR "size_bytes_snapshot" >= 0))
);--> statement-breakpoint

CREATE OR REPLACE FUNCTION removal_purge_acks_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'removal_purge_acks is append-only: % is not permitted', TG_OP
    USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS removal_purge_acks_no_change ON "removal_purge_acks";--> statement-breakpoint
CREATE TRIGGER removal_purge_acks_no_change BEFORE UPDATE OR DELETE ON "removal_purge_acks"
  FOR EACH ROW EXECUTE FUNCTION removal_purge_acks_immutable();--> statement-breakpoint
DROP TRIGGER IF EXISTS removal_purge_acks_no_truncate ON "removal_purge_acks";--> statement-breakpoint
CREATE TRIGGER removal_purge_acks_no_truncate BEFORE TRUNCATE ON "removal_purge_acks"
  FOR EACH STATEMENT EXECUTE FUNCTION removal_purge_acks_immutable();--> statement-breakpoint

-- `purge_acknowledged` is reachable ONLY from `approved_for_purge`, is terminal, and exists only alongside an acknowledgement
-- row. Enforced by the database so that no code path (and no raw UPDATE) can mint or undo one.
CREATE OR REPLACE FUNCTION removal_ledger_guard_states() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state = 'purge_acknowledged' AND NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'purge_acknowledged is terminal (a recorded human action cannot be undone)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.state = 'purge_acknowledged' AND OLD.state IS DISTINCT FROM 'approved_for_purge' THEN
    RAISE EXCEPTION 'only an item approved for purge can be acknowledged as purged' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS removal_ledger_guard_states ON "removal_ledger";--> statement-breakpoint
CREATE TRIGGER removal_ledger_guard_states BEFORE UPDATE ON "removal_ledger"
  FOR EACH ROW EXECUTE FUNCTION removal_ledger_guard_states();--> statement-breakpoint

CREATE OR REPLACE FUNCTION removal_purge_acks_require_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM removal_ledger WHERE id = NEW.removal_id AND state = 'purge_acknowledged') THEN
    RAISE EXCEPTION 'an acknowledgement requires the ledger row to be purge_acknowledged in the same transaction' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS removal_purge_acks_require_state ON "removal_purge_acks";--> statement-breakpoint
CREATE TRIGGER removal_purge_acks_require_state BEFORE INSERT ON "removal_purge_acks"
  FOR EACH ROW EXECUTE FUNCTION removal_purge_acks_require_state();--> statement-breakpoint

-- A ledger row can only be INSERTED in a pre-effect state: no raw insert can fabricate a purge or any later state.
CREATE OR REPLACE FUNCTION removal_ledger_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state NOT IN ('requested', 'detached', 'blocked') THEN
    RAISE EXCEPTION 'a removal record may only be created as requested, detached or blocked (got %)', NEW.state USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS removal_ledger_guard_insert ON "removal_ledger";--> statement-breakpoint
CREATE TRIGGER removal_ledger_guard_insert BEFORE INSERT ON "removal_ledger"
  FOR EACH ROW EXECUTE FUNCTION removal_ledger_guard_insert();
