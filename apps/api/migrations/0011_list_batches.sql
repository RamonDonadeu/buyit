-- Batches of items already added to a list, so a retried request does not add them twice.
CREATE TABLE "list_batches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"list_id" uuid NOT NULL REFERENCES "lists"("id") ON DELETE cascade,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
