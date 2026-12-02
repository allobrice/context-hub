CREATE TABLE "mission_dependencies" (
	"mission_id" text NOT NULL,
	"prerequisite_id" text NOT NULL,
	CONSTRAINT "mission_dependencies_mission_id_prerequisite_id_pk" PRIMARY KEY("mission_id","prerequisite_id")
);
--> statement-breakpoint
ALTER TABLE "mission_dependencies" ADD CONSTRAINT "mission_dependencies_mission_id_missions_id_fk" FOREIGN KEY ("mission_id") REFERENCES "public"."missions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mission_dependencies" ADD CONSTRAINT "mission_dependencies_prerequisite_id_missions_id_fk" FOREIGN KEY ("prerequisite_id") REFERENCES "public"."missions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mission_dependencies_prerequisite_idx" ON "mission_dependencies" USING btree ("prerequisite_id");--> statement-breakpoint
CREATE INDEX "missions_workspace_idx" ON "missions" USING btree ("workspace_id");