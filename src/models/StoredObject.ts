import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IStoredObjectFile {
  originalName: string;
  mimeType: string;
  extension?: string;
  sizeBytes: number;
  checksum: string;
}

export interface IStoredObjectStorage {
  provider: string;
  bucket: string;
  key: string;
}

export interface IStoredObject extends Document {
  organizationId: mongoose.Types.ObjectId;
  bucketId: mongoose.Types.ObjectId;
  name: string;
  path: string;
  storage: IStoredObjectStorage;
  file: IStoredObjectFile;
  metadata: Record<string, any>;
  currentVersionId?: string;
  versionCount: number;
  fileStatus: 'active' | 'deleted';
  createdBy: {
    actorType: 'dashboard_user' | 'api_credential' | 'system';
    actorId: string;
  };
  updatedBy: {
    actorType: 'dashboard_user' | 'api_credential' | 'system';
    actorId: string;
  };
  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date;
}

const StoredObjectSchema = new Schema<IStoredObject>(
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
    name: {
      type: String,
      required: true,
      trim: true,
    },
    path: {
      type: String,
      required: true,
      trim: true,
    },
    storage: {
      provider: { type: String, required: true },
      bucket: { type: String, required: true },
      key: { type: String, required: true },
    },
    file: {
      originalName: { type: String, required: true },
      mimeType: { type: String, required: true },
      extension: { type: String },
      sizeBytes: { type: Number, required: true },
      checksum: { type: String, required: true },
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
    currentVersionId: {
      type: String,
    },
    versionCount: {
      type: Number,
      default: 1,
    },
    fileStatus: {
      type: String,
      enum: ['active', 'deleted'],
      default: 'active',
    },
    createdBy: {
      actorType: { type: String, required: true },
      actorId: { type: String, required: true },
    },
    updatedBy: {
      actorType: { type: String, required: true },
      actorId: { type: String, required: true },
    },
    deletedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
  }
);

// Compound unique partial index: organizationId + bucketId + path where fileStatus == 'active'
StoredObjectSchema.index(
  { organizationId: 1, bucketId: 1, path: 1, fileStatus: 1 },
  { unique: true }
);

StoredObjectSchema.index({ organizationId: 1, bucketId: 1, fileStatus: 1 });
StoredObjectSchema.index({ organizationId: 1, bucketId: 1, createdAt: -1 });

export const StoredObject: Model<IStoredObject> = mongoose.model<IStoredObject>(
  'StoredObject',
  StoredObjectSchema
);

