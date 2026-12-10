import mongoose from 'mongoose';
import { OrganizationMember } from '../../models/OrganizationMember';
import { Role, Permission } from '../../models/Role';
import { BucketAccess } from '../../models/BucketAccess';
import { Bucket } from '../../models/Bucket';

export class AuthorizationService {
  async getUserOrganizationRole(userId: string, organizationId: string): Promise<any | null> {
    const membership = await OrganizationMember.findOne({
      userId: new mongoose.Types.ObjectId(userId),
      organizationId: new mongoose.Types.ObjectId(organizationId),
      status: 'active',
    }).populate('roleId');

    if (!membership || !membership.roleId) return null;
    return membership.roleId;
  }

  async checkOrganizationPermission(
    userId: string,
    organizationId: string,
    permission: Permission
  ): Promise<boolean> {
    const role: any = await this.getUserOrganizationRole(userId, organizationId);
    if (!role) return false;

    // Owner has all permissions
    if (role.name === 'Owner') return true;

    return role.permissions.includes(permission);
  }

  async checkBucketPermission(
    userId: string,
    organizationId: string,
    bucketId: string,
    permission: Permission
  ): Promise<boolean> {
    const orgRole: any = await this.getUserOrganizationRole(userId, organizationId);
    if (!orgRole) return false;

    // Owners have full access to all buckets in their organization
    if (orgRole.name === 'Owner') return true;

    // Admins have access according to admin policy (all buckets by default)
    if (orgRole.name === 'Admin' && orgRole.permissions.includes(permission)) {
      return true;
    }

    // Check explicit BucketAccess
    const access = await BucketAccess.findOne({
      organizationId: new mongoose.Types.ObjectId(organizationId),
      bucketId: new mongoose.Types.ObjectId(bucketId),
      userId: new mongoose.Types.ObjectId(userId),
    }).populate('roleId');

    if (!access) {
      // Default behavior is DENY
      return false;
    }

    if (access.accessType === 'role' && access.roleId) {
      const assignedRole: any = access.roleId;
      return assignedRole.permissions.includes(permission);
    }

    return access.permissions.includes(permission);
  }

  async getAccessibleBucketIdsForUser(userId: string, organizationId: string): Promise<string[] | 'ALL'> {
    const orgRole: any = await this.getUserOrganizationRole(userId, organizationId);
    if (!orgRole) return [];

    if (orgRole.name === 'Owner' || orgRole.name === 'Admin') {
      return 'ALL';
    }

    const accesses = await BucketAccess.find({
      organizationId: new mongoose.Types.ObjectId(organizationId),
      userId: new mongoose.Types.ObjectId(userId),
    });

    return accesses.map((a) => a.bucketId.toString());
  }
}

export const authorizationService = new AuthorizationService();

