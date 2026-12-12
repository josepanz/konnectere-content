-- CreateIndex
CREATE INDEX "message_userReference_createdAt_id_idx" ON "message"("userReference", "createdAt" DESC, "id");
