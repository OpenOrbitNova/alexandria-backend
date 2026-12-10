import { Response, NextFunction } from 'express';
import { AuthenticatedDashboardRequest } from './dashboardAuth';
import { authorizationService } from '../services/authorization/authorizationService';
import { Permission } from '../models/Role';
import { ForbiddenError, NotFoundError } from '../utils/errors';
import { Bucket } from '../models/Bucket';

export function requireOrgPermission(permission: Permission) {
  return async (req: AuthenticatedDashboardRequest, _res: Response, next: NextFunction) => {
    try {
      if (!req.user || !req.organization) {
        throw new ForbiddenError('Authentication context required');
      }

      const hasPermission = await authorizationService.checkOrganizationPermission(
        req.user.id,
        req.organization.id,
        permission
      );

      if (!hasPermission) {
        throw new ForbiddenError(`Missing required organization permission: ${permission}`);
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}

export function requireBucketPermission(permission: Permission) {
  return async (req: AuthenticatedDashboardRequest, _res: Response, next: NextFunction) => {
    try {
      if (!req.user || !req.organization) {
        throw new ForbiddenError('Authentication context required');
      }

      const bucketIdentifier = req.params.bucketId || req.params.bucketName;
      if (!bucketIdentifier) {
        throw new ForbiddenError('Bucket parameter required');
      }

      // Find bucket scoped to organization
      const bucket = await Bucket.findOne({
        organizationId: req.organization.id,
        $or: [{ _id: bucketIdentifier.match(/^[0-9a-fA-F]{24}$/) ? bucketIdentifier : null }, { name: bucketIdentifier }],
      });

      if (!bucket) {
        throw new NotFoundError(`Bucket '${bucketIdentifier}' not found`);
      }

      const hasAccess = await authorizationService.checkBucketPermission(
        req.user.id,
        req.organization.id,
        bucket._id.toString(),
        permission
      );

      if (!hasAccess) {
        throw new ForbiddenError(`Access denied to bucket '${bucket.name}' for permission: ${permission}`);
      }

      // Attach resolved bucket
      (req as any).bucket = bucket;

      next();
    } catch (error) {
      next(error);
    }
  };
}

