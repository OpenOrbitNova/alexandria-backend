import { Router, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { authenticateDashboardUser, AuthenticatedDashboardRequest } from '../middleware/dashboardAuth';
import { requireOrgPermission } from '../middleware/authorization';
import { Bucket } from '../models/Bucket';
import { BucketAccess } from '../models/BucketAccess';
import { StoredObject } from '../models/StoredObject';
import { ObjectVersion } from '../models/ObjectVersion';
import { Role } from '../models/Role';
import { createAuditRecord } from '../models/AuditLog';
import { validateRequest } from '../middleware/validate';
import { BadRequestError, ConflictError, NotFoundError } from '../utils/errors';
import { logger } from '../utils/logger';
import { z } from 'zod';

const router = Router();
router.use(authenticateDashboardUser);

const createBucketSchema = z.object({
  name: z.string().min(3).max(63).regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, {
    message: 'Bucket name must be 3-63 characters, lowercase letters, numbers, dots or hyphens.',
  }),
  description: z.string().optional(),
  versioning: z.boolean().default(false),
  metadataSchema: z
    .array(
      z.object({
        name: z.string().min(1),
        type: z.enum(['string', 'number', 'boolean', 'date', 'array', 'object']),
        required: z.boolean().optional(),
        searchable: z.boolean().optional(),
        filterable: z.boolean().optional(),
        sortable: z.boolean().optional(),
        description: z.string().optional(),
        defaultValue: z.any().optional(),
        validation: z.any().optional(),
      })
    )
    .optional(),
});

const updateBucketSchema = z.object({
  description: z.string().optional(),
  versioning: z.boolean().optional(),
  metadataSchema: z
    .array(
      z.object({
        name: z.string().min(1),
        type: z.enum(['string', 'number', 'boolean', 'date', 'array', 'object']),
        required: z.boolean().optional(),
        searchable: z.boolean().optional(),
        filterable: z.boolean().optional(),
        sortable: z.boolean().optional(),
        description: z.string().optional(),
        defaultValue: z.any().optional(),
        validation: z.any().optional(),
      })
    )
    .optional(),
});

const grantAccessSchema = z.object({
  userId: z.string().min(1),
  accessType: z.enum(['role', 'custom']),
  roleId: z.string().optional(),
  permissions: z.array(z.string()).optional(),
});

// List buckets for active workspace
router.get(
  '/buckets',
  requireOrgPermission('bucket:read'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardBucketController', 'listBuckets');
    try {
      const orgId = new mongoose.Types.ObjectId(req.organization!.id);
      routeLog.info('Listing buckets for workspace', { orgId: req.organization!.id, userId: req.user!.id });
      let query: any = { organizationId: orgId, status: { $ne: 'deleted' } };

      // Non-owners/admins can only see assigned buckets
      if (req.organization!.role.name !== 'Owner' && req.organization!.role.name !== 'Admin') {
        const allowedAccess = await BucketAccess.find({
          organizationId: orgId,
          userId: new mongoose.Types.ObjectId(req.user!.id),
        });
        const allowedBucketIds = allowedAccess.map((a) => a.bucketId);
        query._id = { $in: allowedBucketIds };
      }

      const buckets = await Bucket.find(query).sort({ createdAt: -1 });
      routeLog.info('Retrieved buckets count', { count: buckets.length });
      res.status(200).json({ success: true, data: buckets });
    } catch (error) {
      routeLog.error('Failed to list workspace buckets', error);
      next(error);
    }
  }
);

// Create bucket
router.post(
  '/buckets',
  requireOrgPermission('bucket:create'),
  validateRequest({ body: createBucketSchema }),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardBucketController', 'createBucket');
    try {
      const orgId = new mongoose.Types.ObjectId(req.organization!.id);
      const name = req.body.name.toLowerCase().trim();
      routeLog.info('Creating bucket in workspace', { bucketName: name, orgId: req.organization!.id });

      const existing = await Bucket.findOne({ organizationId: orgId, name, status: { $ne: 'deleted' } });
      if (existing) {
        routeLog.warn('Bucket creation conflict: name already exists', { bucketName: name });
        throw new ConflictError(`Bucket with name '${name}' already exists in this organization`);
      }

      const bucket = await Bucket.create({
        organizationId: orgId,
        name,
        description: req.body.description,
        status: 'active',
        settings: {
          versioning: {
            enabled: req.body.versioning ?? false,
          },
          allowedFileTypes: [],
        },
        metadataSchema: req.body.metadataSchema || [],
        createdBy: req.user!.id,
      });

      await createAuditRecord({
        organizationId: orgId,
        actorType: 'dashboard_user',
        actorId: req.user!.id,
        bucketId: bucket._id,
        action: 'bucket:create',
        resourceType: 'bucket',
        resourceId: bucket._id.toString(),
        status: 'success',
        details: { name: bucket.name, versioning: bucket.settings.versioning.enabled },
      });

      routeLog.info('Bucket successfully created', { bucketId: bucket._id.toString(), bucketName: bucket.name });
      res.status(201).json({ success: true, data: bucket });
    } catch (error) {
      routeLog.error('Failed to create bucket', error);
      next(error);
    }
  }
);

// Get bucket details
router.get(
  '/buckets/:bucketId',
  requireOrgPermission('bucket:read'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardBucketController', 'getBucket');
    try {
      const orgId = new mongoose.Types.ObjectId(req.organization!.id);
      const bucket = await Bucket.findOne({
        _id: new mongoose.Types.ObjectId(req.params.bucketId),
        organizationId: orgId,
        status: { $ne: 'deleted' },
      });

      if (!bucket) {
        routeLog.warn('Bucket not found', { bucketId: req.params.bucketId });
        throw new NotFoundError('Bucket not found');
      }

      routeLog.info('Retrieved bucket details', { bucketId: bucket._id.toString(), name: bucket.name });
      res.status(200).json({ success: true, data: bucket });
    } catch (error) {
      routeLog.error('Failed to get bucket details', error);
      next(error);
    }
  }
);

// Update bucket
router.patch(
  '/buckets/:bucketId',
  requireOrgPermission('bucket:update'),
  validateRequest({ body: updateBucketSchema }),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardBucketController', 'updateBucket');
    try {
      const orgId = new mongoose.Types.ObjectId(req.organization!.id);
      const bucket = await Bucket.findOne({
        _id: new mongoose.Types.ObjectId(req.params.bucketId),
        organizationId: orgId,
        status: { $ne: 'deleted' },
      });

      if (!bucket) {
        routeLog.warn('Bucket update failed: not found', { bucketId: req.params.bucketId });
        throw new NotFoundError('Bucket not found');
      }

      // Guard: Disabling versioning must be prohibited if bucket contains objects with multiple versions
      if (
        req.body.versioning === false &&
        bucket.settings.versioning.enabled === true
      ) {
        const versionedObjectsCount = await StoredObject.countDocuments({
          bucketId: bucket._id,
          versionCount: { $gt: 1 },
          fileStatus: 'active',
        });
        if (versionedObjectsCount > 0) {
          routeLog.warn('Versioning disable prohibited: bucket contains objects with versions', { versionedObjectsCount });
          throw new ConflictError(
            'Cannot disable versioning on a bucket that contains objects with version history',
            'VERSIONING_DISABLE_PROHIBITED'
          );
        }
      }

      if (req.body.description !== undefined) bucket.description = req.body.description;
      if (req.body.versioning !== undefined) bucket.settings.versioning.enabled = req.body.versioning;
      if (req.body.metadataSchema !== undefined) bucket.metadataSchema = req.body.metadataSchema;

      await bucket.save();

      await createAuditRecord({
        organizationId: orgId,
        actorType: 'dashboard_user',
        actorId: req.user!.id,
        bucketId: bucket._id,
        action: 'bucket:update',
        resourceType: 'bucket',
        resourceId: bucket._id.toString(),
        status: 'success',
        details: { versioning: bucket.settings.versioning.enabled },
      });

      routeLog.info('Bucket updated successfully', { bucketId: bucket._id.toString(), versioning: bucket.settings.versioning.enabled });
      res.status(200).json({ success: true, data: bucket });
    } catch (error) {
      routeLog.error('Failed to update bucket', error);
      next(error);
    }
  }
);

// Delete empty bucket
router.delete(
  '/buckets/:bucketId',
  requireOrgPermission('bucket:delete'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardBucketController', 'deleteBucket');
    try {
      const orgId = new mongoose.Types.ObjectId(req.organization!.id);
      const bucket = await Bucket.findOne({
        _id: new mongoose.Types.ObjectId(req.params.bucketId),
        organizationId: orgId,
        status: { $ne: 'deleted' },
      });

      if (!bucket) {
        routeLog.warn('Bucket delete failed: not found', { bucketId: req.params.bucketId });
        throw new NotFoundError('Bucket not found');
      }

      // Check if bucket has any active files or retained versions
      const activeObjectCount = await StoredObject.countDocuments({
        bucketId: bucket._id,
        fileStatus: 'active',
      });

      if (activeObjectCount > 0) {
        routeLog.warn('Bucket delete failed: contains active objects', { activeObjectCount });
        throw new ConflictError('Cannot delete bucket: bucket contains active objects', 'BUCKET_NOT_EMPTY');
      }

      const versionCount = await ObjectVersion.countDocuments({ bucketId: bucket._id });
      if (versionCount > 0) {
        routeLog.warn('Bucket delete failed: contains historical versions', { versionCount });
        throw new ConflictError('Cannot delete bucket: bucket contains historical versions', 'BUCKET_HAS_VERSIONS');
      }

      bucket.status = 'deleted';
      await bucket.save();

      await createAuditRecord({
        organizationId: orgId,
        actorType: 'dashboard_user',
        actorId: req.user!.id,
        bucketId: bucket._id,
        action: 'bucket:delete',
        resourceType: 'bucket',
        resourceId: bucket._id.toString(),
        status: 'success',
        details: { name: bucket.name },
      });

      routeLog.info('Bucket deleted successfully', { bucketId: bucket._id.toString(), bucketName: bucket.name });
      res.status(200).json({ success: true, message: 'Bucket deleted successfully' });
    } catch (error) {
      routeLog.error('Failed to delete bucket', error);
      next(error);
    }
  }
);

// List fine-grained access rules for bucket
router.get(
  '/buckets/:bucketId/access',
  requireOrgPermission('bucket:read'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardBucketController', 'listBucketAccess');
    try {
      routeLog.info('Listing access rules for bucket', { bucketId: req.params.bucketId });
      const accesses = await BucketAccess.find({
        organizationId: req.organization!.id,
        bucketId: req.params.bucketId,
      }).populate('userId', 'username email').populate('roleId');

      res.status(200).json({ success: true, data: accesses });
    } catch (error) {
      routeLog.error('Failed to list bucket access', error);
      next(error);
    }
  }
);

// Grant or update bucket access for a user
router.post(
  '/buckets/:bucketId/access',
  requireOrgPermission('member:update'),
  validateRequest({ body: grantAccessSchema }),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardBucketController', 'grantBucketAccess');
    try {
      const orgId = new mongoose.Types.ObjectId(req.organization!.id);
      const bucketId = new mongoose.Types.ObjectId(req.params.bucketId);
      const userId = new mongoose.Types.ObjectId(req.body.userId);
      routeLog.info('Granting bucket access', { bucketId: req.params.bucketId, targetUserId: req.body.userId });

      let permissions = req.body.permissions || [];
      let roleId: mongoose.Types.ObjectId | undefined;

      if (req.body.accessType === 'role' && req.body.roleId) {
        roleId = new mongoose.Types.ObjectId(req.body.roleId);
        const role = await Role.findById(roleId);
        if (role) permissions = role.permissions;
      }

      const access = await BucketAccess.findOneAndUpdate(
        { organizationId: orgId, bucketId, userId },
        {
          $set: {
            accessType: req.body.accessType,
            roleId,
            permissions,
            createdBy: req.user!.id,
          },
        },
        { upsert: true, new: true }
      );

      routeLog.info('Bucket access granted/updated', { bucketId: req.params.bucketId, targetUserId: req.body.userId });
      res.status(200).json({ success: true, data: access });
    } catch (error) {
      routeLog.error('Failed to grant bucket access', error);
      next(error);
    }
  }
);

// Revoke bucket access
router.delete(
  '/buckets/:bucketId/access/:userId',
  requireOrgPermission('member:update'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardBucketController', 'revokeBucketAccess');
    try {
      routeLog.info('Revoking bucket access', { bucketId: req.params.bucketId, targetUserId: req.params.userId });
      await BucketAccess.deleteOne({
        organizationId: req.organization!.id,
        bucketId: req.params.bucketId,
        userId: req.params.userId,
      });

      routeLog.info('Bucket access successfully revoked', { bucketId: req.params.bucketId, targetUserId: req.params.userId });
      res.status(200).json({ success: true, message: 'Bucket access revoked' });
    } catch (error) {
      routeLog.error('Failed to revoke bucket access', error);
      next(error);
    }
  }
);

export default router;

