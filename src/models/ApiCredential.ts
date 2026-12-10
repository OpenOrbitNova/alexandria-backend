import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IApiCredential extends Document {
  organizationId: mongoose.Types.ObjectId;
  clientId: string;
  clientSecretHash: string;
  name: string;
  status: 'active' | 'revoked';
  allowedBuckets: mongoose.Types.ObjectId[];
  scopes: string[];
  tokenVersion: number;
  lastUsedAt?: Date;
  expiresAt?: Date;
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
  compareSecret(secret: string): Promise<boolean>;
}

const ApiCredentialSchema = new Schema<IApiCredential>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
    },
    clientId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    clientSecretHash: {
      type: String,
      required: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    status: {
      type: String,
      enum: ['active', 'revoked'],
      default: 'active',
    },
    allowedBuckets: [
      {
        type: Schema.Types.ObjectId,
        ref: 'Bucket',
      },
    ],
    scopes: {
      type: [String],
      required: true,
      default: ['object:read', 'object:upload', 'object:download', 'search:read', 'version:read'],
    },
    tokenVersion: {
      type: Number,
      default: 1,
    },
    lastUsedAt: {
      type: Date,
    },
    expiresAt: {
      type: Date,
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

ApiCredentialSchema.index({ organizationId: 1, status: 1 });

ApiCredentialSchema.methods.compareSecret = async function (candidate: string): Promise<boolean> {
  const bcrypt = await import('bcryptjs');
  return bcrypt.compare(candidate, this.clientSecretHash);
};

export const ApiCredential: Model<IApiCredential> = mongoose.model<IApiCredential>(
  'ApiCredential',
  ApiCredentialSchema
);
