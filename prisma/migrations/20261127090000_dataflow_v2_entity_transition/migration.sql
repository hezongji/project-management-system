-- CreateTable
CREATE TABLE "EntityTransition" (
    "id" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "field" TEXT NOT NULL DEFAULT 'status',
    "fromValue" TEXT,
    "toValue" TEXT NOT NULL,
    "projectId" TEXT,
    "actorId" TEXT NOT NULL,
    "reason" TEXT,
    "source" TEXT NOT NULL DEFAULT 'API',
    "meta" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EntityTransition_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EntityTransition_entityType_entityId_createdAt_idx" ON "EntityTransition"("entityType", "entityId", "createdAt");

-- CreateIndex
CREATE INDEX "EntityTransition_projectId_createdAt_idx" ON "EntityTransition"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "EntityTransition_actorId_createdAt_idx" ON "EntityTransition"("actorId", "createdAt");

