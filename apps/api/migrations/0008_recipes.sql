CREATE TABLE "recipes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"household_id" uuid NOT NULL REFERENCES "households"("id") ON DELETE cascade,
	"name" text NOT NULL,
	"servings" integer NOT NULL,
	"steps" text DEFAULT '' NOT NULL,
	"prep_minutes" integer,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"created_by" uuid REFERENCES "users"("id") ON DELETE set null,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recipe_ingredients" (
	"recipe_id" uuid NOT NULL REFERENCES "recipes"("id") ON DELETE cascade,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"quantity" numeric(10, 3),
	"unit" text NOT NULL,
	CONSTRAINT "recipe_ingredients_pk" PRIMARY KEY("recipe_id","position")
);
--> statement-breakpoint
CREATE INDEX "recipes_household_idx" ON "recipes" USING btree ("household_id");
