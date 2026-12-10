CREATE TABLE "user_repos" (
	"user_id" text NOT NULL,
	"repo" text NOT NULL,
	CONSTRAINT "user_repos_user_id_repo_pk" PRIMARY KEY("user_id","repo")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "repo_owners" text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "repos_checked_at" text;--> statement-breakpoint
ALTER TABLE "user_repos" ADD CONSTRAINT "user_repos_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;