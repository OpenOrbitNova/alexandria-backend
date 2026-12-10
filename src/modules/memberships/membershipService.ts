import crypto from 'crypto';
import mongoose from 'mongoose';
import { OrganizationMember, IOrganizationMember } from '../../models/OrganizationMember';
import { User } from '../../models/User';
import { Role } from '../../models/Role';
import { createAuditRecord } from '../../models/AuditLog';
import { logger } from '../../utils/logger';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../utils/errors';

export class MembershipService {
  async getMembers(organizationId: string): Promise<any[]> {
    const log = logger.scoped('membershipService', 'getMembers');
    log.info('Fetching organization members', { organizationId });
    const members = await OrganizationMember.find({
      organizationId: new mongoose.Types.ObjectId(organizationId),
      status: { $in: ['active', 'invited', 'suspended'] },
    }).populate<{ userId: typeof User.prototype; roleId: typeof Role.prototype }>([
      'userId',
      'roleId',
    ]);

    return members.map((m) => ({
      membershipId: m._id.toString(),
      user: m.userId ? m.userId.toSafeJSON() : null,
      role: m.roleId
        ? {
            id: m.roleId._id.toString(),
            name: m.roleId.name,
            permissions: m.roleId.permissions,
          }
        : null,
      status: m.status,
      joinedAt: m.joinedAt,
      createdAt: m.createdAt,
    }));
  }

  async inviteMember(params: {
    organizationId: string;
    invitedByUserId: string;
    email: string;
    roleId: string;
  }): Promise<{ invitationToken: string; member: any }> {
    const log = logger.scoped('membershipService', 'inviteMember');
    log.info('Inviting member to organization', { orgId: params.organizationId, email: params.email });
    const normalizedEmail = params.email.trim().toLowerCase();
    const orgObjectId = new mongoose.Types.ObjectId(params.organizationId);

    // Verify role exists
    const role = await Role.findById(params.roleId);
    if (!role) {
      log.warn('Invite failed: Role not found', { roleId: params.roleId });
      throw new NotFoundError('Specified role not found');
    }

    // Find or create placeholder user
    let user = await User.findOne({ normalizedEmail });
    if (!user) {
      // Create user placeholder for invited member
      const tempUsername = `user_${crypto.randomBytes(4).toString('hex')}`;
      const tempHash = await crypto.randomBytes(16).toString('hex');
      user = await User.create({
        username: tempUsername,
        normalizedUsername: tempUsername.toLowerCase(),
        email: params.email.trim(),
        normalizedEmail,
        passwordHash: tempHash,
        status: 'active',
        emailVerified: false,
      });
    }

    // Check if membership already exists
    const existing = await OrganizationMember.findOne({
      organizationId: orgObjectId,
      userId: user._id,
    });

    if (existing && existing.status === 'active') {
      log.warn('Invite failed: User is already an active member', { email: params.email });
      throw new ConflictError('User is already an active member of this organization');
    }

    const invitationToken = crypto.randomBytes(32).toString('hex');
    const invitationExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

    let membership: IOrganizationMember;

    if (existing) {
      existing.status = 'invited';
      existing.roleId = role._id;
      existing.invitedBy = new mongoose.Types.ObjectId(params.invitedByUserId);
      existing.invitationToken = invitationToken;
      existing.invitationExpiresAt = invitationExpiresAt;
      await existing.save();
      membership = existing;
    } else {
      membership = await OrganizationMember.create({
        organizationId: orgObjectId,
        userId: user._id,
        roleId: role._id,
        status: 'invited',
        invitedBy: new mongoose.Types.ObjectId(params.invitedByUserId),
        invitationToken,
        invitationExpiresAt,
      });
    }

    await createAuditRecord({
      organizationId: orgObjectId,
      actorType: 'dashboard_user',
      actorId: params.invitedByUserId,
      action: 'member:invite',
      resourceType: 'member',
      resourceId: membership._id.toString(),
      status: 'success',
      details: { email: normalizedEmail, roleName: role.name },
    });

    log.info('Member invitation generated', { membershipId: membership._id.toString(), email: normalizedEmail });
    return {
      invitationToken,
      member: {
        membershipId: membership._id.toString(),
        email: normalizedEmail,
        roleName: role.name,
        expiresAt: invitationExpiresAt,
      },
    };
  }

  async acceptInvitation(invitationToken: string, userId: string): Promise<void> {
    const log = logger.scoped('membershipService', 'acceptInvitation');
    log.info('Accepting invitation token', { userId });
    const membership = await OrganizationMember.findOne({
      invitationToken,
      status: 'invited',
    });

    if (!membership) {
      log.warn('Accept invite failed: token not found or invalid');
      throw new NotFoundError('Invalid or expired invitation token');
    }

    if (membership.invitationExpiresAt && membership.invitationExpiresAt < new Date()) {
      log.warn('Accept invite failed: token expired', { expiresAt: membership.invitationExpiresAt });
      throw new BadRequestError('Invitation token has expired');
    }

    // Link to accepting user
    membership.userId = new mongoose.Types.ObjectId(userId);
    membership.status = 'active';
    membership.joinedAt = new Date();
    membership.invitationToken = undefined;
    membership.invitationExpiresAt = undefined;
    await membership.save();

    await createAuditRecord({
      organizationId: membership.organizationId,
      actorType: 'dashboard_user',
      actorId: userId,
      action: 'member:accept_invitation',
      resourceType: 'member',
      resourceId: membership._id.toString(),
      status: 'success',
    });
    log.info('Invitation accepted successfully', { membershipId: membership._id.toString(), userId });
  }

  async updateMemberRole(params: {
    organizationId: string;
    targetUserId: string;
    newRoleId: string;
    actorUserId: string;
  }): Promise<void> {
    const log = logger.scoped('membershipService', 'updateMemberRole');
    log.info('Updating member role', { orgId: params.organizationId, targetUserId: params.targetUserId, newRoleId: params.newRoleId });
    const orgId = new mongoose.Types.ObjectId(params.organizationId);
    const targetUserId = new mongoose.Types.ObjectId(params.targetUserId);

    const membership = await OrganizationMember.findOne({
      organizationId: orgId,
      userId: targetUserId,
      status: 'active',
    });

    if (!membership) {
      log.warn('Update role failed: member not found', { targetUserId: params.targetUserId });
      throw new NotFoundError('Member not found');
    }

    const currentRole = await Role.findById(membership.roleId);
    const newRole = await Role.findById(params.newRoleId);
    if (!newRole) {
      log.warn('Update role failed: new role not found', { newRoleId: params.newRoleId });
      throw new NotFoundError('New role not found');
    }

    // Guard: Prevent demoting the last owner
    if (currentRole?.name === 'Owner' && newRole.name !== 'Owner') {
      const ownerRole = await Role.findOne({ organizationId: null, name: 'Owner' });
      if (ownerRole) {
        const ownerCount = await OrganizationMember.countDocuments({
          organizationId: orgId,
          roleId: ownerRole._id,
          status: 'active',
        });
        if (ownerCount <= 1) {
          log.warn('Update role rejected: Cannot demote the last organization owner');
          throw new ForbiddenError('Cannot demote the last organization owner without appointing another owner');
        }
      }
    }

    membership.roleId = newRole._id;
    await membership.save();

    await createAuditRecord({
      organizationId: orgId,
      actorType: 'dashboard_user',
      actorId: params.actorUserId,
      action: 'member:update_role',
      resourceType: 'member',
      resourceId: membership._id.toString(),
      status: 'success',
      details: { newRole: newRole.name },
    });
    log.info('Member role updated successfully', { targetUserId: params.targetUserId, newRole: newRole.name });
  }

  async removeMember(params: {
    organizationId: string;
    targetUserId: string;
    actorUserId: string;
  }): Promise<void> {
    const log = logger.scoped('membershipService', 'removeMember');
    log.info('Removing member from organization', { orgId: params.organizationId, targetUserId: params.targetUserId });
    const orgId = new mongoose.Types.ObjectId(params.organizationId);
    const targetUserId = new mongoose.Types.ObjectId(params.targetUserId);

    const membership = await OrganizationMember.findOne({
      organizationId: orgId,
      userId: targetUserId,
      status: 'active',
    });

    if (!membership) {
      log.warn('Remove member failed: member not found', { targetUserId: params.targetUserId });
      throw new NotFoundError('Member not found');
    }

    // Guard: Prevent removing the last owner
    const role = await Role.findById(membership.roleId);
    if (role?.name === 'Owner') {
      const ownerCount = await OrganizationMember.countDocuments({
        organizationId: orgId,
        roleId: role._id,
        status: 'active',
      });
      if (ownerCount <= 1) {
        log.warn('Remove member rejected: Cannot remove the last organization owner');
        throw new ForbiddenError('Cannot remove the last organization owner');
      }
    }

    membership.status = 'removed';
    await membership.save();

    await createAuditRecord({
      organizationId: orgId,
      actorType: 'dashboard_user',
      actorId: params.actorUserId,
      action: 'member:remove',
      resourceType: 'member',
      resourceId: membership._id.toString(),
      status: 'success',
      details: { removedUserId: targetUserId.toString() },
    });
    log.info('Member removed successfully', { targetUserId: params.targetUserId });
  }
}

export const membershipService = new MembershipService();

