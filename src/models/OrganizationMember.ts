import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IOrganizationMember extends Document {
  organizationId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  roleId: mongoose.Types.ObjectId;
  status: 'invited' | 'active' | 'suspended' | 'removed';
  invitedBy?: mongoose.Types.ObjectId;
  invitationToken?: string;
  invitationExpiresAt?: Date;
  joinedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const OrganizationMemberSchema = new Schema<IOrganizationMember>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    roleId: {
      type: Schema.Types.ObjectId,
      ref: 'Role',
      required: true,
    },
    status: {
      type: String,
      enum: ['invited', 'active', 'suspended', 'removed'],
      default: 'active',
    },
    invitedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    invitationToken: {
      type: String,
    },
    invitationExpiresAt: {
      type: Date,
    },
    joinedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
  }
);

// Compound unique index: organizationId + userId
OrganizationMemberSchema.index({ organizationId: 1, userId: 1 }, { unique: true });
OrganizationMemberSchema.index({ userId: 1, status: 1 });
OrganizationMemberSchema.index({ organizationId: 1, status: 1 });
OrganizationMemberSchema.index({ invitationToken: 1 }, { sparse: true });

export const OrganizationMember: Model<IOrganizationMember> = mongoose.model<IOrganizationMember>(
  'OrganizationMember',
  OrganizationMemberSchema
);

