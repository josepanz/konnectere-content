-- CreateEnum
CREATE TYPE "Channel" AS ENUM ('EMAIL', 'SMS', 'PUSH', 'INBOX');

-- CreateEnum
CREATE TYPE "MessageStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'UNAVAILABLE');

-- CreateEnum
CREATE TYPE "ContentPolicy" AS ENUM ('NONE', 'AUDIT');

-- CreateEnum
CREATE TYPE "Severity" AS ENUM ('INFO', 'SUCCESS', 'WARNING', 'ERROR');

-- CreateEnum
CREATE TYPE "PushKind" AS ENUM ('WEBPUSH', 'FCM');

-- CreateTable
CREATE TABLE "layout" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "brandId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "headerHtml" TEXT NOT NULL DEFAULT '',
    "footerHtml" TEXT NOT NULL DEFAULT '',
    "primaryColor" TEXT NOT NULL DEFAULT '#2563eb',
    "backgroundColor" TEXT NOT NULL DEFAULT '#f4f4f5',
    "textColor" TEXT NOT NULL DEFAULT '#18181b',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "layout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "template" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "key" TEXT NOT NULL,
    "channel" "Channel" NOT NULL,
    "locale" TEXT NOT NULL,
    "subject" TEXT,
    "bodyHtml" TEXT,
    "bodyText" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "template_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "channel" "Channel" NOT NULL,
    "provider" TEXT,
    "status" "MessageStatus" NOT NULL DEFAULT 'PENDING',
    "callerId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "sourceService" TEXT NOT NULL,
    "userReference" TEXT,
    "requestId" TEXT,
    "recipient" TEXT,
    "templateKey" TEXT,
    "contentHash" TEXT NOT NULL,
    "contentPolicy" "ContentPolicy" NOT NULL DEFAULT 'NONE',
    "contentEnc" TEXT,
    "contentKeyId" TEXT,
    "contentExpiresAt" TIMESTAMPTZ(3),
    "error" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'general',
    "severity" "Severity" NOT NULL DEFAULT 'INFO',
    "link" TEXT,
    "data" JSONB,
    "messageId" UUID,
    "readAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "push_subscription" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "userId" TEXT NOT NULL,
    "kind" "PushKind" NOT NULL,
    "target" TEXT NOT NULL,
    "subscription" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_subscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "known_user" (
    "userId" TEXT NOT NULL,
    "permissions" TEXT[],
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "known_user_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE UNIQUE INDEX "layout_brandId_key" ON "layout"("brandId");

-- CreateIndex
CREATE INDEX "template_key_channel_locale_active_idx" ON "template"("key", "channel", "locale", "active");

-- CreateIndex
CREATE UNIQUE INDEX "template_key_channel_locale_version_key" ON "template"("key", "channel", "locale", "version");

-- CreateIndex
CREATE INDEX "message_createdAt_id_idx" ON "message"("createdAt" DESC, "id");

-- CreateIndex
CREATE INDEX "message_status_channel_idx" ON "message"("status", "channel");

-- CreateIndex
CREATE INDEX "message_contentExpiresAt_idx" ON "message"("contentExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "message_callerId_idempotencyKey_key" ON "message"("callerId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "notification_userId_createdAt_id_idx" ON "notification"("userId", "createdAt" DESC, "id");

-- CreateIndex
CREATE INDEX "notification_userId_readAt_idx" ON "notification"("userId", "readAt");

-- CreateIndex
CREATE INDEX "notification_readAt_idx" ON "notification"("readAt");

-- CreateIndex
CREATE INDEX "push_subscription_userId_idx" ON "push_subscription"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "push_subscription_userId_target_key" ON "push_subscription"("userId", "target");
