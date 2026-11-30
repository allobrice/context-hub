-- Défense en profondeur : les versions publiées sont immuables et le journal des missions est
-- append-only. Aucune méthode d'écriture ne fait d'UPDATE ni de DELETE sur ces tables ; ces triggers
-- refusent aussi une requête écrite à la main. (TRUNCATE n'est pas concerné : seul l'outil d'import
-- l'emploie, avec `--force`, dans sa transaction.)
CREATE FUNCTION "context_hub_reject_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION '%', TG_ARGV[0] USING ERRCODE = 'restrict_violation';
END
$$;
--> statement-breakpoint
CREATE TRIGGER "context_versions_immutable" BEFORE UPDATE ON "context_versions"
	FOR EACH ROW EXECUTE FUNCTION "context_hub_reject_change"('context_versions est immuable');
--> statement-breakpoint
CREATE TRIGGER "context_versions_undeletable" BEFORE DELETE ON "context_versions"
	FOR EACH ROW EXECUTE FUNCTION "context_hub_reject_change"('context_versions est immuable');
--> statement-breakpoint
CREATE TRIGGER "mission_events_no_update" BEFORE UPDATE ON "mission_events"
	FOR EACH ROW EXECUTE FUNCTION "context_hub_reject_change"('mission_events est append-only');
--> statement-breakpoint
CREATE TRIGGER "mission_events_no_delete" BEFORE DELETE ON "mission_events"
	FOR EACH ROW EXECUTE FUNCTION "context_hub_reject_change"('mission_events est append-only');
