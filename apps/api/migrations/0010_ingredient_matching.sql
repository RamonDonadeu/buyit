ALTER TABLE "households" ADD COLUMN "preferred_store_id" text REFERENCES "stores"("id") ON DELETE set null;
--> statement-breakpoint
CREATE TABLE "ingredient_prefs" (
	"household_id" uuid NOT NULL REFERENCES "households"("id") ON DELETE cascade,
	"ingredient_key" text NOT NULL,
	"pantry" boolean DEFAULT false NOT NULL,
	"text_only" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ingredient_prefs_pk" PRIMARY KEY("household_id","ingredient_key")
);
--> statement-breakpoint
CREATE TABLE "ingredient_choices" (
	"household_id" uuid NOT NULL REFERENCES "households"("id") ON DELETE cascade,
	"ingredient_key" text NOT NULL,
	"store_id" text NOT NULL,
	"product_id" uuid NOT NULL REFERENCES "products"("id") ON DELETE cascade,
	CONSTRAINT "ingredient_choices_pk" PRIMARY KEY("household_id","ingredient_key","store_id")
);
