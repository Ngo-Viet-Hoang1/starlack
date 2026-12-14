-- CreateEnum
CREATE TYPE "channel_type" AS ENUM ('public', 'private', 'dm');

-- CreateEnum
CREATE TYPE "channel_role" AS ENUM ('owner', 'admin', 'member');

-- CreateTable
CREATE TABLE "channels" (
    "id" UUID NOT NULL,
    "type" "channel_type" NOT NULL,
    "name" VARCHAR(100),
    "description" VARCHAR(500),
    "dm_key" VARCHAR(73),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_members" (
    "channel_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "channel_role" NOT NULL DEFAULT 'member',
    "last_read_message_id" UUID,
    "last_read_at" TIMESTAMPTZ(6),
    "joined_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_members_pkey" PRIMARY KEY ("channel_id","user_id")
);

-- CreateTable
CREATE TABLE "messages" (
    "id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "sender_id" UUID NOT NULL,
    "content" TEXT NOT NULL,
    "client_message_id" VARCHAR(64),
    "parent_message_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "edited_at" TIMESTAMPTZ(6),
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "channels_dm_key_key" ON "channels"("dm_key");

-- CreateIndex
CREATE INDEX "channel_members_user_id_idx" ON "channel_members"("user_id");

-- CreateIndex
CREATE INDEX "messages_channel_created_at_id_idx" ON "messages"("channel_id", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "messages_parent_message_id_idx" ON "messages"("parent_message_id");

-- CreateIndex
CREATE UNIQUE INDEX "messages_sender_client_message_id_key" ON "messages"("sender_id", "client_message_id");

-- AddForeignKey
ALTER TABLE "channels" ADD CONSTRAINT "channels_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_members" ADD CONSTRAINT "channel_members_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_members" ADD CONSTRAINT "channel_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_parent_message_id_fkey" FOREIGN KEY ("parent_message_id") REFERENCES "messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Enable trigram search extension before creating GIN index.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Partial GIN index on active messages for trigram full-text search (B4).
CREATE INDEX "messages_content_trgm_idx"
    ON "messages" USING GIN ("content" gin_trgm_ops)
    WHERE "deleted_at" IS NULL;

-- Enforce at most one OWNER per channel at the database layer.
CREATE UNIQUE INDEX "channel_members_single_owner_idx"
    ON "channel_members" ("channel_id")
    WHERE "role" = 'owner';

-- Enforce shape invariants: public/private channels have a valid name and no dm_key;
-- dm channels have no name and must have a dm_key.
ALTER TABLE "channels" ADD CONSTRAINT "channels_named_channel_check"
    CHECK ("type" = 'dm' OR ("name" IS NOT NULL AND char_length(btrim("name")) BETWEEN 2 AND 100 AND "dm_key" IS NULL));

ALTER TABLE "channels" ADD CONSTRAINT "channels_dm_shape_check"
    CHECK ("type" <> 'dm' OR ("name" IS NULL AND "dm_key" IS NOT NULL));

-- Disallow blank/whitespace-only message content.
ALTER TABLE "messages" ADD CONSTRAINT "messages_content_not_blank_check"
    CHECK (char_length(btrim("content")) > 0);
