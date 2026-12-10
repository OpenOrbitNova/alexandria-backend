import { Router, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import {
  authenticateApiClient,
  AuthenticatedApiRequest,
  requireApiScope,
} from '../middleware/apiAuth';
import { Bucket } from '../models/Bucket';
import { StoredObject } from '../models/StoredObject';
import { ObjectVersion } from '../models/ObjectVersion';
import { createAuditRecord } from '../models/AuditLog';
import { ConflictError, NotFoundError, ForbiddenError } from '../utils/errors';
import { validateRequest } from '../middleware/validate';
import { logger } from '../utils/logger';
import { z } from 'zod';

const router = Router();
router.use(authenticateApiClient);

const createBucketSchema = z.object({
  name: z.string().min(3).max(63).regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
  description: z.string().optional(),
  versioning: z.boolean().default(false),
  metadataSchema: z.array(z.any()).optional(),
});

// List accessible buckets for the API credential
router.get(
  '/buckets',
  requireApiScope('bucket:read'),
  async (req: AuthenticatedApiRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('storageBucketController', 'listBuckets');
    try {
      const orgId = new mongoose.Types.ObjectId(req.apiClient!.organizationId);
      routeLog.info('Listing buckets for API client', { clientId: req.apiClient!.clientId, orgId: req.apiClient!.organizationId });
      let query: any = { organizationId: orgId, status: { $ne: 'deleted' } };

      if (req.apiClient!.allowedBuckets.length > 0) {
        query._id = { $in: req.apiClient!.allowedBuckets.map((id) => new mongoose.Types.ObjectId(id)) };
      }

      const buckets = await Bucket.find(query).sort({ name: 1 });
      routeLog.info('Retrieved buckets count', { count: buckets.length });
      res.status(200).json({ success: true, data: buckets });
    } catch (error) {
      routeLog.error('Failed to list buckets', error);
      next(error);
    }
  }
);

// Create bucket (programmatic)
router.post(
  '/buckets',
  requireApiScope('bucket:create'),
  validateRequest({ body: createBucketSchema }),
  async (req: AuthenticatedApiRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('storageBucketController', 'createBucket');
    try {
      const orgId = new mongoose.Types.ObjectId(req.apiClient!.organizationId);
      const name = req.body.name.toLowerCase().trim();
      routeLog.info('Creating bucket via storage API', { bucketName: name, clientId: req.apiClient!.clientId });

      const existing = await Bucket.findOne({ organizationId: orgId, name, status: { $ne: 'deleted' } });
      if (existing) {
        routeLog.warn('Bucket creation failed: name already exists', { bucketName: name });
        throw new ConflictError(`Bucket with name '${name}' already exists in this organization`);
      }

      const bucket = await Bucket.create({
        organizationId: orgId,
        name,
        description: req.body.description,
        status: 'active',
        settings: {
          versioning: { enabled: req.body.versioning ?? false },
          allowedFileTypes: [],
        },
        metadataSchema: req.body.metadataSchema || [],
        createdBy: req.apiClient!.credentialDoc.createdBy,
      });

      await createAuditRecord({
        organizationId: orgId,
        actorType: 'api_credential',
        actorId: req.apiClient!.clientId,
        credentialId: req.apiClient!.credentialId,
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
  '/buckets/:bucketName',
  requireApiScope('bucket:read'),
  async (req: AuthenticatedApiRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('storageBucketController', 'getBucket');
    try {
      const orgId = new mongoose.Types.ObjectId(req.apiClient!.organizationId);
      const bucketName = req.params.bucketName.toLowerCase();
      routeLog.info('Fetching bucket details', { bucketName, clientId: req.apiClient!.clientId });

      const bucket = await Bucket.findOne({
        name: bucketName,
        organizationId: orgId,
        status: { $ne: 'deleted' },
      });

      if (!bucket) {
        routeLog.warn('Bucket not found', { bucketName });
        throw new NotFoundError(`Bucket '${bucketName}' not found`);
      }

      if (
        req.apiClient!.allowedBuckets.length > 0 &&
        !req.apiClient!.allowedBuckets.includes(bucket._id.toString())
      ) {
        routeLog.warn('Bucket access forbidden for API client', { bucketName, allowedBuckets: req.apiClient!.allowedBuckets });
        throw new ForbiddenError(`API Credential is not authorized to access bucket '${bucketName}'`);
      }

      res.status(200).json({ success: true, data: bucket });
    } catch (error) {
      routeLog.error('Failed to get bucket details', error);
      next(error);
    }
  }
);

// Delete empty bucket
router.delete(
  '/buckets/:bucketName',
  requireApiScope('bucket:delete'),
  async (req: AuthenticatedApiRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('storageBucketController', 'deleteBucket');
    try {
      const orgId = new mongoose.Types.ObjectId(req.apiClient!.organizationId);
      const bucketName = req.params.bucketName.toLowerCase();
      routeLog.info('Attempting bucket deletion', { bucketName, clientId: req.apiClient!.clientId });

      const bucket = await Bucket.findOne({
        name: bucketName,
        organizationId: orgId,
        status: { $ne: 'deleted' },
      });

      if (!bucket) {
        routeLog.warn('Bucket delete failed: not found', { bucketName });
        throw new NotFoundError(`Bucket '${bucketName}' not found`);
      }

      if (
        req.apiClient!.allowedBuckets.length > 0 &&
        !req.apiClient!.allowedBuckets.includes(bucket._id.toString())
      ) {
        routeLog.warn('Bucket delete forbidden', { bucketName });
        throw new ForbiddenError(`API Credential is not authorized to access bucket '${bucketName}'`);
      }

      const activeObjectCount = await StoredObject.countDocuments({
        bucketId: bucket._id,
        fileStatus: 'active',
      });
      if (activeObjectCount > 0) {
        routeLog.warn('Bucket delete failed: bucket contains active objects', { activeObjectCount });
        throw new ConflictError('Cannot delete bucket: bucket contains active objects', 'BUCKET_NOT_EMPTY');
      }

      const versionCount = await ObjectVersion.countDocuments({ bucketId: bucket._id });
      if (versionCount > 0) {
        routeLog.warn('Bucket delete failed: bucket contains historical versions', { versionCount });
        throw new ConflictError('Cannot delete bucket: bucket contains historical versions', 'BUCKET_HAS_VERSIONS');
      }

      bucket.status = 'deleted';
      await bucket.save();

      await createAuditRecord({
        organizationId: orgId,
        actorType: 'api_credential',
        actorId: req.apiClient!.clientId,
        credentialId: req.apiClient!.credentialId,
        bucketId: bucket._id,
        action: 'bucket:delete',
        resourceType: 'bucket',
        resourceId: bucket._id.toString(),
        status: 'success',
      });

      routeLog.info('Bucket deleted successfully', { bucketName, bucketId: bucket._id.toString() });
      res.status(204).send();
    } catch (error) {
      routeLog.error('Failed to delete bucket', error);
      next(error);
    }
  }
);

export default router;

