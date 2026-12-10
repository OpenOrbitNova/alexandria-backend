import { Router, Response, NextFunction } from 'express';
import multer from 'multer';
import { authenticateDashboardUser, AuthenticatedDashboardRequest } from '../middleware/dashboardAuth';
import { requireBucketPermission } from '../middleware/authorization';
import { objectService } from '../modules/objects/objectService';
import { folderService } from '../modules/folders/folderService';
import { searchService } from '../modules/search/searchService';
import { BadRequestError } from '../utils/errors';
import { logger } from '../utils/logger';
import { env } from '../config/env';
import { formatContentDisposition, extractFilenameAndExtension } from '../utils/pathHelper';

const router = Router();

const fileFilter: multer.Options['fileFilter'] = (_req, file, cb) => {
  if (env.ALLOWED_FILE_EXTENSIONS && env.ALLOWED_FILE_EXTENSIONS.length > 0) {
    const { extension } = extractFilenameAndExtension(file.originalname);
    const fileExt = extension?.toLowerCase();
    if (!fileExt || !env.ALLOWED_FILE_EXTENSIONS.includes(fileExt)) {
      return cb(
        new BadRequestError(
          `File extension '${fileExt ? `.${fileExt}` : 'unknown'}' is not allowed. Allowed extensions: ${env.ALLOWED_FILE_EXTENSIONS.map((e) => `.${e}`).join(', ')}`,
          'INVALID_FILE_EXTENSION'
        )
      );
    }
  }
  cb(null, true);
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_UPLOAD_SIZE_MB * 1024 * 1024 },
  fileFilter,
});

router.use(authenticateDashboardUser);

// List folder contents
router.get(
  '/buckets/:bucketId/files',
  requireBucketPermission('object:read'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    try {
      const bucket = (req as any).bucket;
      const listing = await folderService.listContents({
        organizationId: req.organization!.id,
        bucket,
        prefix: (req.query.prefix as string) || '',
        delimiter: (req.query.delimiter as string) || '/',
        search: (req.query.search as string) || '',
      });
      res.status(200).json({ success: true, data: listing });
    } catch (error) {
      next(error);
    }
  }
);

// Upload file from dashboard
router.post(
  '/buckets/:bucketId/files/upload',
  requireBucketPermission('object:upload'),
  upload.single('file'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const log = logger.scoped('dashboardFileController', 'uploadObject');
    try {
      const bucket = (req as any).bucket;
      if (!req.file) {
        log.warn('Upload rejected: missing file binary');
        throw new BadRequestError('File binary required');
      }

      const path = req.body.path || req.file.originalname;

      // Check file extension against configured allowed extensions
      if (env.ALLOWED_FILE_EXTENSIONS && env.ALLOWED_FILE_EXTENSIONS.length > 0) {
        const { extension } = extractFilenameAndExtension(path);
        const fileExt = extension?.toLowerCase();
        if (!fileExt || !env.ALLOWED_FILE_EXTENSIONS.includes(fileExt)) {
          log.warn(`Dashboard upload rejected: extension '.${fileExt || 'unknown'}' not allowed for '${path}'`);
          throw new BadRequestError(
            `File extension '${fileExt ? `.${fileExt}` : 'unknown'}' is not allowed. Allowed extensions: ${env.ALLOWED_FILE_EXTENSIONS.map((e) => `.${e}`).join(', ')}`,
            'INVALID_FILE_EXTENSION'
          );
        }
      }

      log.info(`Dashboard upload initiated for '${path}' into '${bucket.name}' by user '${req.user?.email}'`, {
        sizeBytes: req.file.size,
        mimeType: req.file.mimetype,
      });

      let metadata: Record<string, any> = {};
      if (req.body.metadata) {
        try {
          metadata = typeof req.body.metadata === 'string' ? JSON.parse(req.body.metadata) : req.body.metadata;
        } catch (e) {
          log.warn(`Invalid JSON metadata supplied for '${path}'`);
          throw new BadRequestError('Invalid JSON in metadata field');
        }
      }

      const result = await objectService.uploadObject({
        organizationId: req.organization!.id,
        bucket,
        path,
        fileBuffer: req.file.buffer,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        metadata,
        actor: {
          actorType: 'dashboard_user',
          actorId: req.user!.id,
        },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });

      log.info(`Dashboard upload completed successfully for '${path}'`, {
        objectId: result.objectId,
        versionId: result.versionId,
      });

      res.status(201).json({ success: true, data: result });
    } catch (error: any) {
      log.error(`Dashboard upload failed: ${error.message}`, error);
      next(error);
    }
  }
);

// Download file or specific version
router.get(
  '/buckets/:bucketId/files/download',
  requireBucketPermission('object:download'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    try {
      const bucket = (req as any).bucket;
      const path = req.query.path as string;
      const versionId = req.query.versionId as string | undefined;

      if (!path) {
        throw new BadRequestError('Object path query parameter required');
      }

      const download = await objectService.downloadObject({
        organizationId: req.organization!.id,
        bucket,
        path,
        versionId,
      });

      const disposition = req.query.inline === 'true' ? 'inline' : 'attachment';
      res.setHeader('Content-Type', download.contentType);
      res.setHeader('Content-Length', download.sizeBytes);
      res.setHeader('ETag', `"${download.checksum}"`);
      res.setHeader('Content-Disposition', formatContentDisposition(disposition, download.name));
      download.stream.pipe(res);
    } catch (error) {
      next(error);
    }
  }
);

// Preview file inline (PDFs, images, etc.)
router.get(
  '/buckets/:bucketId/files/preview',
  requireBucketPermission('object:read'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    try {
      const bucket = (req as any).bucket;
      const path = req.query.path as string;
      const versionId = req.query.versionId as string | undefined;

      if (!path) {
        throw new BadRequestError('Object path query parameter required');
      }

      const download = await objectService.downloadObject({
        organizationId: req.organization!.id,
        bucket,
        path,
        versionId,
      });

      res.setHeader('Content-Type', download.contentType);
      res.setHeader('Content-Length', download.sizeBytes);
      res.setHeader('ETag', `"${download.checksum}"`);
      res.setHeader('Content-Disposition', formatContentDisposition('inline', download.name));
      download.stream.pipe(res);
    } catch (error) {
      next(error);
    }
  }
);

// Delete file
router.delete(
  '/buckets/:bucketId/files',
  requireBucketPermission('object:delete'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    try {
      const bucket = (req as any).bucket;
      const path = (req.query.path || req.body.path) as string;

      if (!path) {
        throw new BadRequestError('Object path required');
      }

      await objectService.deleteObject({
        organizationId: req.organization!.id,
        bucket,
        path,
        actor: {
          actorType: 'dashboard_user',
          actorId: req.user!.id,
        },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });

      res.status(200).json({ success: true, message: 'Object deleted successfully' });
    } catch (error) {
      next(error);
    }
  }
);

// Get file info & metadata
router.get(
  '/buckets/:bucketId/files/info',
  requireBucketPermission('object:read'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    try {
      const bucket = (req as any).bucket;
      const path = req.query.path as string;
      if (!path) throw new BadRequestError('Path required');

      const info = await objectService.getObjectInfo({
        organizationId: req.organization!.id,
        bucket,
        path,
      });
      res.status(200).json({ success: true, data: info });
    } catch (error) {
      next(error);
    }
  }
);

// Get version history
router.get(
  '/buckets/:bucketId/files/versions',
  requireBucketPermission('version:read'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    try {
      const bucket = (req as any).bucket;
      const path = req.query.path as string;
      if (!path) throw new BadRequestError('Path required');

      const versions = await objectService.listObjectVersions({
        organizationId: req.organization!.id,
        bucket,
        path,
      });
      res.status(200).json({ success: true, data: versions });
    } catch (error) {
      next(error);
    }
  }
);

// Update file metadata
router.patch(
  '/buckets/:bucketId/files/metadata',
  requireBucketPermission('metadata:update'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    try {
      const bucket = (req as any).bucket;
      const path = req.body.path;
      if (!path) throw new BadRequestError('Path required');

      const updated = await objectService.updateMetadata({
        organizationId: req.organization!.id,
        bucket,
        path,
        metadata: req.body.metadata,
        actor: {
          actorType: 'dashboard_user',
          actorId: req.user!.id,
        },
      });
      res.status(200).json({ success: true, data: updated });
    } catch (error) {
      next(error);
    }
  }
);

// Search files in bucket from dashboard
router.post(
  '/buckets/:bucketId/search',
  requireBucketPermission('search:read'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    try {
      const bucket = (req as any).bucket;
      const results = await searchService.search({
        organizationId: req.organization!.id,
        bucket,
        filters: req.body.filters || [],
        logicalOperator: req.body.logicalOperator || 'AND',
        sort: req.body.sort,
        pagination: req.body.pagination,
      });
      res.status(200).json({ success: true, data: results });
    } catch (error) {
      next(error);
    }
  }
);

export default router;

