-- CreateEnum
CREATE TYPE "BroadcastStatus" AS ENUM ('SCHEDULED', 'SENDING', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "DeliveryState" AS ENUM ('PENDING', 'DELIVERED', 'FAILED');

-- AlterTable
ALTER TABLE "known_user" ADD COLUMN     "groupId" TEXT,
ADD COLUMN     "tenantId" TEXT,
ADD COLUMN     "unitId" TEXT;

-- AlterTable
ALTER TABLE "message" ADD COLUMN     "deliveredAt" TIMESTAMPTZ(3),
ADD COLUMN     "deliveryCheckedAt" TIMESTAMPTZ(3),
ADD COLUMN     "deliveryState" "DeliveryState",
ADD COLUMN     "providerMessageId" TEXT;

-- AlterTable
ALTER TABLE "notification" ADD COLUMN     "actionLabel" TEXT,
ADD COLUMN     "actionUrl" TEXT,
ADD COLUMN     "broadcastId" UUID,
ADD COLUMN     "expireAt" TIMESTAMPTZ(3),
ADD COLUMN     "hidden" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "imageKey" TEXT;

-- AlterTable
ALTER TABLE "push_subscription" ADD COLUMN     "deviceId" TEXT,
ADD COLUMN     "sessionHash" TEXT;

-- CreateTable
CREATE TABLE "broadcast" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'general',
    "severity" "Severity" NOT NULL DEFAULT 'INFO',
    "link" TEXT,
    "actionLabel" TEXT,
    "actionUrl" TEXT,
    "imageKey" TEXT,
    "targetType" TEXT NOT NULL DEFAULT 'ALL',
    "selectors" JSONB NOT NULL DEFAULT '[]',
    "permission" TEXT,
    "publishAt" TIMESTAMPTZ(3) NOT NULL,
    "expireAt" TIMESTAMPTZ(3),
    "status" "BroadcastStatus" NOT NULL DEFAULT 'SCHEDULED',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "recipients" INTEGER NOT NULL DEFAULT 0,
    "messageId" UUID,
    "sentAt" TIMESTAMPTZ(3),
    "error" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),
    "deletedBy" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "broadcast_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "announcement" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "imageKey" TEXT,
    "severity" "Severity" NOT NULL DEFAULT 'INFO',
    "link" TEXT,
    "actionLabel" TEXT,
    "actionUrl" TEXT,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "dailyCap" INTEGER NOT NULL DEFAULT 1,
    "targetType" TEXT NOT NULL DEFAULT 'ALL',
    "selectors" JSONB NOT NULL DEFAULT '[]',
    "permission" TEXT,
    "publishAt" TIMESTAMPTZ(3),
    "expireAt" TIMESTAMPTZ(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),
    "deletedBy" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "announcement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "announcement_view" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "announcementId" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "lastShownAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "announcement_view_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_definition" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "category" TEXT NOT NULL DEFAULT 'system',
    "severity" "Severity" NOT NULL DEFAULT 'INFO',
    "mandatory" BOOLEAN NOT NULL DEFAULT false,
    "system" BOOLEAN NOT NULL DEFAULT false,
    "defaultChannels" "Channel"[],
    "templates" JSONB NOT NULL DEFAULT '{}',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "event_definition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preference" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "userId" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "channel" "Channel" NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_preference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "known_device" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "userId" TEXT NOT NULL,
    "fingerprintHash" TEXT NOT NULL,
    "label" TEXT,
    "seenCount" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "known_device_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "broadcast_status_publishAt_idx" ON "broadcast"("status", "publishAt");

-- CreateIndex
CREATE INDEX "broadcast_deletedAt_createdAt_id_idx" ON "broadcast"("deletedAt", "createdAt" DESC, "id");

-- CreateIndex
CREATE INDEX "announcement_active_deletedAt_priority_idx" ON "announcement"("active", "deletedAt", "priority" DESC);

-- CreateIndex
CREATE INDEX "announcement_view_userId_day_idx" ON "announcement_view"("userId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "announcement_view_announcementId_userId_day_key" ON "announcement_view"("announcementId", "userId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "event_definition_key_key" ON "event_definition"("key");

-- CreateIndex
CREATE UNIQUE INDEX "notification_preference_userId_eventKey_channel_key" ON "notification_preference"("userId", "eventKey", "channel");

-- CreateIndex
CREATE INDEX "known_device_lastSeenAt_idx" ON "known_device"("lastSeenAt");

-- CreateIndex
CREATE UNIQUE INDEX "known_device_userId_fingerprintHash_key" ON "known_device"("userId", "fingerprintHash");

-- CreateIndex
CREATE INDEX "known_user_tenantId_groupId_unitId_idx" ON "known_user"("tenantId", "groupId", "unitId");

-- CreateIndex
CREATE INDEX "message_channel_deliveryState_createdAt_idx" ON "message"("channel", "deliveryState", "createdAt");

-- CreateIndex
CREATE INDEX "notification_broadcastId_idx" ON "notification"("broadcastId");

-- CreateIndex
CREATE UNIQUE INDEX "notification_broadcastId_userId_key" ON "notification"("broadcastId", "userId");

-- CreateIndex
CREATE INDEX "push_subscription_target_idx" ON "push_subscription"("target");

-- CreateIndex
CREATE INDEX "push_subscription_userId_sessionHash_idx" ON "push_subscription"("userId", "sessionHash");

-- CreateIndex
CREATE INDEX "push_subscription_userId_deviceId_idx" ON "push_subscription"("userId", "deviceId");

