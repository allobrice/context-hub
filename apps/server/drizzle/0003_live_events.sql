-- Notification des changements (spec « mises à jour en temps réel », section 1) : chaque écriture
-- committée sur une table métier émet `pg_notify('context_hub_changes', <table>)`. La charge utile est
-- le nom de la table seulement : ni contenu ni identifiant. Postgres fusionne les doublons d'une
-- transaction et ne livre qu'au COMMIT. `context_search`, `users`, `api_tokens` et `mcp_reads` ne sont
-- pas surveillées. Les colonnes de présence (heartbeat, renouvellement de réservation) sont ignorées :
-- un UPDATE qui ne les change que ne notifie pas.
CREATE FUNCTION "context_hub_notify_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	PERFORM pg_notify('context_hub_changes', TG_TABLE_NAME);
	RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "contexts_notify_change" AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON "contexts"
	FOR EACH STATEMENT EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "context_versions_notify_change" AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON "context_versions"
	FOR EACH STATEMENT EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "context_drafts_notify_change" AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON "context_drafts"
	FOR EACH STATEMENT EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "context_tags_notify_change" AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON "context_tags"
	FOR EACH STATEMENT EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "tags_notify_change" AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON "tags"
	FOR EACH STATEMENT EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "collections_notify_change" AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON "collections"
	FOR EACH STATEMENT EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "workspaces_notify_change" AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON "workspaces"
	FOR EACH STATEMENT EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "workspace_members_notify_change" AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON "workspace_members"
	FOR EACH STATEMENT EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "workspace_linked_contexts_notify_change" AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON "workspace_linked_contexts"
	FOR EACH STATEMENT EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "workspace_entries_notify_change" AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON "workspace_entries"
	FOR EACH STATEMENT EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "mission_tags_notify_change" AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON "mission_tags"
	FOR EACH STATEMENT EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "mission_events_notify_change" AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON "mission_events"
	FOR EACH STATEMENT EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "workspace_participants_notify_change" AFTER INSERT OR DELETE OR TRUNCATE ON "workspace_participants"
	FOR EACH STATEMENT EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "workspace_participants_notify_update" AFTER UPDATE ON "workspace_participants"
	FOR EACH ROW WHEN ((to_jsonb(OLD) - 'last_seen_at' - 'cursor') IS DISTINCT FROM (to_jsonb(NEW) - 'last_seen_at' - 'cursor'))
	EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "workspace_claims_notify_change" AFTER INSERT OR DELETE OR TRUNCATE ON "workspace_claims"
	FOR EACH STATEMENT EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "workspace_claims_notify_update" AFTER UPDATE ON "workspace_claims"
	FOR EACH ROW WHEN ((to_jsonb(OLD) - 'expires_at') IS DISTINCT FROM (to_jsonb(NEW) - 'expires_at'))
	EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "missions_notify_change" AFTER INSERT OR DELETE OR TRUNCATE ON "missions"
	FOR EACH STATEMENT EXECUTE FUNCTION "context_hub_notify_change"();
--> statement-breakpoint
CREATE TRIGGER "missions_notify_update" AFTER UPDATE ON "missions"
	FOR EACH ROW WHEN ((to_jsonb(OLD) - 'claim_expires_at') IS DISTINCT FROM (to_jsonb(NEW) - 'claim_expires_at'))
	EXECUTE FUNCTION "context_hub_notify_change"();
