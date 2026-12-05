CREATE TABLE "menu_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL REFERENCES "households"("id") ON DELETE cascade,
	"day" date NOT NULL,
	"meal" text NOT NULL,
	"position" integer NOT NULL,
	"recipe_id" uuid REFERENCES "recipes"("id"),
	"text" text,
	"created_by" uuid REFERENCES "users"("id") ON DELETE set null,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "menu_entries_recipe_or_text" CHECK (("recipe_id" IS NULL) <> ("text" IS NULL))
);
--> statement-breakpoint
CREATE INDEX "menu_entries_day_idx" ON "menu_entries" USING btree ("household_id","day");
--> statement-breakpoint
CREATE INDEX "menu_entries_recipe_idx" ON "menu_entries" USING btree ("recipe_id");
--> statement-breakpoint
CREATE TABLE "menu_diners" (
	"household_id" uuid NOT NULL REFERENCES "households"("id") ON DELETE cascade,
	"day" date NOT NULL,
	"meal" text NOT NULL,
	"diners" integer NOT NULL,
	CONSTRAINT "menu_diners_pk" PRIMARY KEY("household_id","day","meal")
);
