import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IBucketAccess extends Document {
  organizationId: mongoose.Types.ObjectId;
  bucketId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  accessType: 'role' | 'custom';
  roleId?: mongoose.Types.ObjectId;
  permissions: string[];
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const BucketAccessSchema = new Schema<IBucketAccess>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
    },
    bucketId: {
      type: Schema.Types.ObjectId,
      ref: 'Bucket',
      required: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    accessType: {
      type: String,
      enum: ['role', 'custom'],
      default: 'custom',
    },
    roleId: {
      type: Schema.Types.ObjectId,
      ref: 'Role',
    },
    permissions: {
      type: [String],
      required: true,
      default: [],
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

BucketAccessSchema.index({ organizationId: 1, bucketId: 1, userId: 1 }, { unique: true });
BucketAccessSchema.index({ organizationId: 1, userId: 1 });

export const BucketAccess: Model<IBucketAccess> = mongoose.model<IBucketAccess>(
  'BucketAccess',
  BucketAccessSchema
);

