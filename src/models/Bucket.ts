import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IMetadataFieldDefinition {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'date' | 'array' | 'object';
  required?: boolean;
  searchable?: boolean;
  filterable?: boolean;
  sortable?: boolean;
  description?: string;
  defaultValue?: any;
  validation?: {
    min?: number;
    max?: number;
    regex?: string;
    enum?: any[];
  };
}

export interface IBucketSettings {
  versioning: {
    enabled: boolean;
  };
  maxFileSizeBytes?: number;
  allowedFileTypes?: string[];
}

export interface IBucketStats {
  objectCount: number;
  totalSizeBytes: number;
}

export interface IBucket extends Document {
  organizationId: mongoose.Types.ObjectId;
  name: string;
  description?: string;
  status: 'active' | 'suspended' | 'deleted';
  settings: IBucketSettings;
  metadataSchema: IMetadataFieldDefinition[];
  stats: IBucketStats;
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const MetadataFieldSchema = new Schema<IMetadataFieldDefinition>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      match: /^[a-zA-Z0-9_-]+$/,
    },
    type: {
      type: String,
      enum: ['string', 'number', 'boolean', 'date', 'array', 'object'],
      required: true,
    },
    required: {
      type: Boolean,
      default: false,
    },
    searchable: {
      type: Boolean,
      default: true,
    },
    filterable: {
      type: Boolean,
      default: true,
    },
    sortable: {
      type: Boolean,
      default: true,
    },
    description: {
      type: String,
    },
    defaultValue: {
      type: Schema.Types.Mixed,
    },
    validation: {
      min: Number,
      max: Number,
      regex: String,
      enum: [Schema.Types.Mixed],
    },
  },
  { _id: false }
);

const BucketSchema = new Schema<IBucket>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      match: /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
    },
    description: {
      type: String,
      trim: true,
    },
    status: {
      type: String,
      enum: ['active', 'suspended', 'deleted'],
      default: 'active',
    },
    settings: {
      versioning: {
        enabled: { type: Boolean, default: false },
      },
      maxFileSizeBytes: { type: Number },
      allowedFileTypes: { type: [String], default: [] },
    },
    metadataSchema: {
      type: [MetadataFieldSchema],
      default: [],
    },
    stats: {
      objectCount: { type: Number, default: 0 },
      totalSizeBytes: { type: Number, default: 0 },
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

// Unique bucket name per organization
BucketSchema.index({ organizationId: 1, name: 1 }, { unique: true });
BucketSchema.index({ organizationId: 1, status: 1 });

export const Bucket: Model<IBucket> = mongoose.model<IBucket>('Bucket', BucketSchema);

