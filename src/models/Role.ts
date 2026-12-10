import mongoose, { Schema, Document, Model } from 'mongoose';

export const PERMISSIONS = [
  // Organization
  'organization:read',
  'organization:update',
  // Members
  'member:read',
  'member:invite',
  'member:update',
  'member:remove',
  // Roles
  'role:create',
  'role:read',
  'role:update',
  'role:delete',
  // Buckets
  'bucket:create',
  'bucket:read',
  'bucket:update',
  'bucket:delete',
  // Objects
  'object:upload',
  'object:read',
  'object:download',
  'object:delete',
  // Metadata
  'metadata:read',
  'metadata:update',
  // Search
  'search:read',
  // Versions
  'version:read',
  'version:download',
  // Credentials
  'credential:create',
  'credential:read',
  'credential:revoke',
  // Audit
  'audit:read',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export interface IRole extends Document {
  organizationId?: mongoose.Types.ObjectId;
  name: string;
  description?: string;
  permissions: Permission[];
  isSystemRole: boolean;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const RoleSchema = new Schema<IRole>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      default: null,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      trim: true,
    },
    permissions: {
      type: [String],
      required: true,
    },
    isSystemRole: {
      type: Boolean,
      default: false,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
  }
);

RoleSchema.index({ organizationId: 1, name: 1 }, { unique: true });
RoleSchema.index({ isSystemRole: 1 });

export const Role: Model<IRole> = mongoose.model<IRole>('Role', RoleSchema);

export const SYSTEM_ROLE_DEFINITIONS: Record<string, { description: string; permissions: Permission[] }> = {
  Owner: {
    description: 'Full organization control and all resource privileges',
    permissions: [...PERMISSIONS],
  },
  Admin: {
    description: 'Manage members, buckets, and settings according to policy',
    permissions: [
      'organization:read',
      'member:read',
      'member:invite',
      'member:update',
      'member:remove',
      'role:read',
      'role:create',
      'role:update',
      'bucket:create',
      'bucket:read',
      'bucket:update',
      'bucket:delete',
      'object:upload',
      'object:read',
      'object:download',
      'object:delete',
      'metadata:read',
      'metadata:update',
      'search:read',
      'version:read',
      'version:download',
      'credential:create',
      'credential:read',
      'credential:revoke',
      'audit:read',
    ],
  },
  Developer: {
    description: 'Access explicitly assigned buckets with upload, download, and search capabilities',
    permissions: [
      'organization:read',
      'member:read',
      'bucket:read',
      'object:upload',
      'object:read',
      'object:download',
      'metadata:read',
      'metadata:update',
      'search:read',
      'version:read',
      'version:download',
    ],
  },
  Viewer: {
    description: 'Read-only access to assigned buckets',
    permissions: [
      'organization:read',
      'member:read',
      'bucket:read',
      'object:read',
      'object:download',
      'metadata:read',
      'search:read',
      'version:read',
      'version:download',
    ],
  },
};

export async function ensureSystemRoles(): Promise<Record<string, IRole>> {
  const result: Record<string, IRole> = {};

  for (const [name, def] of Object.entries(SYSTEM_ROLE_DEFINITIONS)) {
    let role = await Role.findOne({ organizationId: null, name });
    if (!role) {
      role = await Role.create({
        organizationId: null,
        name,
        description: def.description,
        permissions: def.permissions,
        isSystemRole: true,
      });
    }
    result[name] = role;
  }
  return result;
}

