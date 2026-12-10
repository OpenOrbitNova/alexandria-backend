import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IOrganizationSettings {
  maxBuckets: number;
  maxStorageBytes: number;
  allowedFileTypes: string[];
  maxFileSizeBytes: number;
}

export interface IOrganization extends Document {
  name: string;
  slug: string;
  type: 'individual' | 'business';
  status: 'active' | 'suspended' | 'disabled';
  contactEmail: string;
  ownerUserId: mongoose.Types.ObjectId;
  settings: IOrganizationSettings;
  createdAt: Date;
  updatedAt: Date;
}

const OrganizationSchema = new Schema<IOrganization>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 100,
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
    },
    type: {
      type: String,
      enum: ['individual', 'business'],
      default: 'individual',
    },
    status: {
      type: String,
      enum: ['active', 'suspended', 'disabled'],
      default: 'active',
    },
    contactEmail: {
      type: String,
      required: true,
      trim: true,
    },
    ownerUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    settings: {
      maxBuckets: { type: Number, default: 50 },
      maxStorageBytes: { type: Number, default: 53687091200 }, // 50 GB
      allowedFileTypes: { type: [String], default: [] },
      maxFileSizeBytes: { type: Number, default: 5368709120 }, // 5 GB
    },
  },
  {
    timestamps: true,
  }
);

OrganizationSchema.index({ ownerUserId: 1 });
OrganizationSchema.index({ status: 1 });

export const Organization: Model<IOrganization> = mongoose.model<IOrganization>(
  'Organization',
  OrganizationSchema
);
