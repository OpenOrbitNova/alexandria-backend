import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IAuditLog extends Document {
  organizationId: mongoose.Types.ObjectId;
  actorType: 'dashboard_user' | 'api_credential' | 'system';
  actorId: string;
  credentialId?: mongoose.Types.ObjectId;
  action: string;
  resourceType: string;
  resourceId: string;
  bucketId?: mongoose.Types.ObjectId;
  ipAddress?: string;
  userAgent?: string;
  status: 'success' | 'failure';
  details?: Record<string, any>;
  createdAt: Date;
}

const AuditLogSchema = new Schema<IAuditLog>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
    },
    actorType: {
      type: String,
      enum: ['dashboard_user', 'api_credential', 'system'],
      required: true,
    },
    actorId: {
      type: String,
      required: true,
    },
    credentialId: {
      type: Schema.Types.ObjectId,
      ref: 'ApiCredential',
    },
    action: {
      type: String,
      required: true,
    },
    resourceType: {
      type: String,
      required: true,
    },
    resourceId: {
      type: String,
      required: true,
    },
    bucketId: {
      type: Schema.Types.ObjectId,
      ref: 'Bucket',
    },
    ipAddress: {
      type: String,
    },
    userAgent: {
      type: String,
    },
    status: {
      type: String,
      enum: ['success', 'failure'],
      required: true,
    },
    details: {
      type: Schema.Types.Mixed,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

AuditLogSchema.index({ organizationId: 1, createdAt: -1 });
AuditLogSchema.index({ organizationId: 1, resourceType: 1, resourceId: 1 });
AuditLogSchema.index({ organizationId: 1, actorType: 1, actorId: 1 });

export const AuditLog: Model<IAuditLog> = mongoose.model<IAuditLog>('AuditLog', AuditLogSchema);

export async function createAuditRecord(params: {
  organizationId: string | mongoose.Types.ObjectId;
  actorType: 'dashboard_user' | 'api_credential' | 'system';
  actorId: string;
  credentialId?: string | mongoose.Types.ObjectId;
  action: string;
  resourceType: string;
  resourceId: string;
  bucketId?: string | mongoose.Types.ObjectId;
  ipAddress?: string;
  userAgent?: string;
  status: 'success' | 'failure';
  details?: Record<string, any>;
}): Promise<void> {
  try {
    await AuditLog.create(params);
  } catch (err) {
    // Non-blocking for primary transaction, log error
    console.error('AuditLog write failure:', err);
  }
}

