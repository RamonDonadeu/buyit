CREATE TABLE "category_map" (
	"store_id" text NOT NULL,
	"source_category" text NOT NULL,
	"cat1" text NOT NULL,
	"cat2" text,
	"votes" integer DEFAULT 0 NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"manual" boolean DEFAULT false NOT NULL,
	CONSTRAINT "category_map_store_id_source_category_pk" PRIMARY KEY("store_id","source_category")
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "cat1" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "cat2" text;--> statement-breakpoint
ALTER TABLE "category_map" ADD CONSTRAINT "category_map_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "products_cat_idx" ON "products" USING btree ("cat1","cat2");--> statement-breakpoint
-- Nearest-name lookups against Mercadona's catalog, used to map other stores' categories.
CREATE INDEX IF NOT EXISTS products_name_trgm_gist ON products USING gist (f_unaccent(lower(name)) gist_trgm_ops) WHERE store_id = 'mercadona';
