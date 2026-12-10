import { Router, Response, NextFunction } from 'express';
import { authenticateDashboardUser, AuthenticatedDashboardRequest } from '../middleware/dashboardAuth';
import { requireOrgPermission } from '../middleware/authorization';
import { authService } from '../modules/authentication/authService';
import { membershipService } from '../modules/memberships/membershipService';
import { Role, IRole, ensureSystemRoles } from '../models/Role';
import { Organization } from '../models/Organization';
import { validateRequest } from '../middleware/validate';
import { logger } from '../utils/logger';
import { z } from 'zod';

const router = Router();

// Protect all routes with dashboard authentication
router.use(authenticateDashboardUser);

const createOrgSchema = z.object({
  name: z.string().min(2).max(100),
  contactEmail: z.string().email().optional(),
});

const inviteMemberSchema = z.object({
  email: z.string().email(),
  roleId: z.string().min(1),
});

const updateRoleSchema = z.object({
  roleId: z.string().min(1),
});

const createCustomRoleSchema = z.object({
  name: z.string().min(2).max(50),
  description: z.string().optional(),
  permissions: z.array(z.string()).min(1),
});

// Create new business organization
router.post(
  '/organizations',
  validateRequest({ body: createOrgSchema }),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardOrgController', 'createOrganization');
    try {
      routeLog.info('Creating new business organization', { name: req.body.name, userId: req.user!.id });
      const org = await authService.createOrganization(req.user!.id, {
        ...req.body,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });
      routeLog.info('Business organization created successfully', { orgId: org._id.toString(), slug: org.slug });
      res.status(201).json({ success: true, data: org });
    } catch (error) {
      routeLog.error('Failed to create organization', error);
      next(error);
    }
  }
);

// Get current organization details
router.get(
  '/organization/current',
  requireOrgPermission('organization:read'),
  async (req: AuthenticatedDashboardRequest, res: Response) => {
    const routeLog = logger.scoped('dashboardOrgController', 'getCurrentOrganization');
    routeLog.info('Fetching current organization details', { orgId: req.organization!.id });
    res.status(200).json({ success: true, data: req.organization!.orgDoc });
  }
);

// List organization members
router.get(
  '/members',
  requireOrgPermission('member:read'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardOrgController', 'listMembers');
    try {
      routeLog.info('Listing organization members', { orgId: req.organization!.id });
      const members = await membershipService.getMembers(req.organization!.id);
      routeLog.info('Organization members retrieved count', { count: members.length });
      res.status(200).json({ success: true, data: members });
    } catch (error) {
      routeLog.error('Failed to list organization members', error);
      next(error);
    }
  }
);

// Invite a new member
router.post(
  '/members/invite',
  requireOrgPermission('member:invite'),
  validateRequest({ body: inviteMemberSchema }),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardOrgController', 'inviteMember');
    try {
      routeLog.info('Inviting new organization member', { orgId: req.organization!.id, email: req.body.email });
      const result = await membershipService.inviteMember({
        organizationId: req.organization!.id,
        invitedByUserId: req.user!.id,
        email: req.body.email,
        roleId: req.body.roleId,
      });
      routeLog.info('Member invitation processed', { email: req.body.email });
      res.status(201).json({ success: true, data: result });
    } catch (error) {
      routeLog.error('Failed to invite member', error);
      next(error);
    }
  }
);

// Update member's role
router.patch(
  '/members/:targetUserId/role',
  requireOrgPermission('member:update'),
  validateRequest({ body: updateRoleSchema }),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardOrgController', 'updateMemberRole');
    try {
      routeLog.info('Updating member role', { targetUserId: req.params.targetUserId, newRoleId: req.body.roleId });
      await membershipService.updateMemberRole({
        organizationId: req.organization!.id,
        targetUserId: req.params.targetUserId,
        newRoleId: req.body.roleId,
        actorUserId: req.user!.id,
      });
      routeLog.info('Member role updated successfully', { targetUserId: req.params.targetUserId });
      res.status(200).json({ success: true, message: 'Member role updated successfully' });
    } catch (error) {
      routeLog.error('Failed to update member role', error);
      next(error);
    }
  }
);

// Remove a member
router.delete(
  '/members/:targetUserId',
  requireOrgPermission('member:remove'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardOrgController', 'removeMember');
    try {
      routeLog.info('Removing member from organization', { targetUserId: req.params.targetUserId, orgId: req.organization!.id });
      await membershipService.removeMember({
        organizationId: req.organization!.id,
        targetUserId: req.params.targetUserId,
        actorUserId: req.user!.id,
      });
      routeLog.info('Member removed successfully', { targetUserId: req.params.targetUserId });
      res.status(200).json({ success: true, message: 'Member removed successfully' });
    } catch (error) {
      routeLog.error('Failed to remove member', error);
      next(error);
    }
  }
);

// List roles (system + custom)
router.get(
  '/roles',
  requireOrgPermission('role:read'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardOrgController', 'listRoles');
    try {
      routeLog.info('Listing workspace roles', { orgId: req.organization!.id });
      await ensureSystemRoles();
      const roles = await Role.find({
        $or: [{ organizationId: null }, { organizationId: req.organization!.id }],
      }).sort({ isSystemRole: -1, name: 1 });

      routeLog.info('Roles retrieved count', { count: roles.length });
      res.status(200).json({ success: true, data: roles });
    } catch (error) {
      routeLog.error('Failed to list roles', error);
      next(error);
    }
  }
);

// Create custom role
router.post(
  '/roles',
  requireOrgPermission('role:create'),
  validateRequest({ body: createCustomRoleSchema }),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardOrgController', 'createCustomRole');
    try {
      routeLog.info('Creating custom role', { orgId: req.organization!.id, name: req.body.name });
      const role = await Role.create({
        organizationId: req.organization!.id,
        name: req.body.name,
        description: req.body.description,
        permissions: req.body.permissions,
        isSystemRole: false,
        createdBy: req.user!.id,
      });
      routeLog.info('Custom role created', { roleId: role._id.toString(), name: role.name });
      res.status(201).json({ success: true, data: role });
    } catch (error) {
      routeLog.error('Failed to create custom role', error);
      next(error);
    }
  }
);

export default router;

