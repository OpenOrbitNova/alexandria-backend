import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IObjectVersionFile {
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  checksum: string;
}

export interface IObjectVersionStorage {
  provider: string;
  bucket: string;
  key: string;
}

export interface IObjectVersion extends Document {
  organizationId: mongoose.Types.ObjectId;
  bucketId: mongoose.Types.ObjectId;
  objectId: mongoose.Types.ObjectId;
  versionId: string;
  versionNumber: number;
  storage: IObjectVersionStorage;
  file: IObjectVersionFile;
  metadata: Record<string, any>;
  uploadedBy: {
    actorType: 'dashboard_user' | 'api_credential' | 'system';
    actorId: string;
  };
  createdAt: Date;
}

const ObjectVersionSchema = new Schema<IObjectVersion>(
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
    objectId: {
      type: Schema.Types.ObjectId,
      ref: 'StoredObject',
      required: true,
    },
    versionId: {
      type: String,
      required: true,
      unique: true,
    },
    versionNumber: {
      type: Number,
      required: true,
    },
    storage: {
      provider: { type: String, required: true },
      bucket: { type: String, required: true },
      key: { type: String, required: true },
    },
    file: {
      originalName: { type: String, required: true },
      mimeType: { type: String, required: true },
      sizeBytes: { type: Number, required: true },
      checksum: { type: String, required: true },
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
    uploadedBy: {
      actorType: { type: String, required: true },
      actorId: { type: String, required: true },
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

ObjectVersionSchema.index(
  { organizationId: 1, bucketId: 1, objectId: 1, versionNumber: 1 },
  { unique: true }
);
ObjectVersionSchema.index({ organizationId: 1, bucketId: 1, objectId: 1, createdAt: -1 });

export const ObjectVersion: Model<IObjectVersion> = mongoose.model<IObjectVersion>(
  'ObjectVersion',
  ObjectVersionSchema
);
