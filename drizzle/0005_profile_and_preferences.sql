CREATE TABLE "user_avatars" (
	"user_id" integer PRIMARY KEY NOT NULL,
	"version" text NOT NULL,
	"content_type" text NOT NULL,
	"data" "bytea" NOT NULL,
	"bytes" integer NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "brief_weekdays" integer DEFAULT 127 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "brief_topics" text[] DEFAULT '{local,partners,canada,vatican,world}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "alert_topics" text[];--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "avatar_version" text;--> statement-breakpoint
ALTER TABLE "user_avatars" ADD CONSTRAINT "user_avatars_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Carry existing choices over: "weekdays" becomes Monday to Friday, and "all monitored news" keeps every source.
UPDATE "users" SET "brief_weekdays" = 62 WHERE "digest_days" = 'weekdays';--> statement-breakpoint
UPDATE "users" SET "brief_topics" = '{local,partners,canada,vatican,world,other}'::text[] WHERE "digest_scope" = 'all';
