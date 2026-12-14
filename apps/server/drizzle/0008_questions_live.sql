-- Signal temps réel « questions » (refonte UX) : une question posée ou une réponse (`reply_to`)
-- change les questions ouvertes et le compteur « À traiter ». Le domaine `journal` ne relit plus la
-- vue d'ensemble : sans ce signal, chaque entrée (hooks, claims, notes des sessions) la relirait.
-- Idempotente, comme 0004. Même canal, charge utile `workspace_questions` (`LIVE_SIGNALS`).
CREATE OR REPLACE FUNCTION context_hub_notify_questions() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('context_hub_changes', 'workspace_questions');
  RETURN NULL;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "workspace_entries_notify_questions" ON "workspace_entries";--> statement-breakpoint
CREATE TRIGGER "workspace_entries_notify_questions" AFTER INSERT ON "workspace_entries"
  FOR EACH ROW WHEN (NEW.kind = 'question' OR NEW.reply_to IS NOT NULL)
  EXECUTE FUNCTION context_hub_notify_questions();
