import { Router, Response, NextFunction } from 'express';
import multer from 'multer';
import {
  authenticateApiClient,
  AuthenticatedApiRequest,
  resolveAndAuthorizeApiBucket,
  requireApiScope,
} from '../middleware/apiAuth';
import { objectService } from '../modules/objects/objectService';
import { folderService } from '../modules/folders/folderService';
import { searchService } from '../modules/search/searchService';
import { BadRequestError, NotFoundError } from '../utils/errors';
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

// Protect all storage APIs with M2M machine authentication
router.use(authenticateApiClient);

// ==========================================
// SEARCH ENDPOINTS
// ==========================================
router.get(
  '/:bucketName/search',
  resolveAndAuthorizeApiBucket('search:read'),
  async (req: AuthenticatedApiRequest, res: Response, next: NextFunction) => {
    try {
      const results = await searchService.simpleSearch({
        organizationId: req.apiClient!.organizationId,
        bucket: req.bucket!,
        queryParams: req.query,
      });
      res.status(200).json({ success: true, data: results });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/:bucketName/search/advanced',
  resolveAndAuthorizeApiBucket('search:read'),
  async (req: AuthenticatedApiRequest, res: Response, next: NextFunction) => {
    try {
      const results = await searchService.search({
        organizationId: req.apiClient!.organizationId,
        bucket: req.bucket!,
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

// ==========================================
// VIRTUAL FOLDERS ENDPOINTS
// ==========================================
router.get(
  '/:bucketName/folders',
  resolveAndAuthorizeApiBucket('object:read'),
  async (req: AuthenticatedApiRequest, res: Response, next: NextFunction) => {
    try {
      const listing = await folderService.listContents({
        organizationId: req.apiClient!.organizationId,
        bucket: req.bucket!,
        prefix: (req.query.prefix as string) || '',
        delimiter: (req.query.delimiter as string) || '/',
      });
      res.status(200).json({ success: true, data: listing });
    } catch (error) {
      next(error);
    }
  }
);

router.get(
  '/:bucketName/folders/*',
  resolveAndAuthorizeApiBucket('object:read'),
  async (req: AuthenticatedApiRequest, res: Response, next: NextFunction) => {
    try {
      const folderPath = req.params[0];
      const listing = await folderService.listContents({
        organizationId: req.apiClient!.organizationId,
        bucket: req.bucket!,
        prefix: folderPath,
        delimiter: (req.query.delimiter as string) || '/',
      });
      res.status(200).json({ success: true, data: listing });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/:bucketName/folders/*',
  resolveAndAuthorizeApiBucket('object:upload'),
  async (req: AuthenticatedApiRequest, res: Response, next: NextFunction) => {
    try {
      const folderPath = req.params[0];
      await folderService.createFolderMarker({
        organizationId: req.apiClient!.organizationId,
        bucket: req.bucket!,
        path: folderPath,
        actor: {
          actorType: 'api_credential',
          actorId: req.apiClient!.clientId,
        },
      });
      res.status(201).json({ success: true, message: 'Folder marker created' });
    } catch (error) {
      next(error);
    }
  }
);

router.delete(
  '/:bucketName/folders/*',
  resolveAndAuthorizeApiBucket('object:delete'),
  async (req: AuthenticatedApiRequest, res: Response, next: NextFunction) => {
    try {
      const folderPath = req.params[0];
      await folderService.deleteFolder({
        organizationId: req.apiClient!.organizationId,
        bucket: req.bucket!,
        path: folderPath,
      });
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  }
);

// ==========================================
// OBJECT & VERSION ENDPOINTS
// ==========================================

// Multipart form upload convenience endpoint
router.post(
  '/:bucketName/upload',
  resolveAndAuthorizeApiBucket('object:upload'),
  upload.single('file'),
  async (req: AuthenticatedApiRequest, res: Response, next: NextFunction) => {
    const log = logger.scoped('storageObjectController', 'uploadEndpoint');
    try {
      if (!req.file) {
        throw new BadRequestError("File binary required in 'file' multipart field");
      }
      const path = req.body.path || req.file.originalname;
      log.info(`API multipart upload initiated for '${path}' into '${req.params.bucketName}'`, {
        sizeBytes: req.file.size,
        clientId: req.apiClient?.clientId,
      });

      let metadata: Record<string, any> = {};
      if (req.body.metadata) {
        try {
          metadata = typeof req.body.metadata === 'string' ? JSON.parse(req.body.metadata) : req.body.metadata;
        } catch {
          throw new BadRequestError('Invalid JSON in metadata field');
        }
      }

      const result = await objectService.uploadObject({
        organizationId: req.apiClient!.organizationId,
        bucket: req.bucket!,
        path,
        fileBuffer: req.file.buffer,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        metadata,
        actor: {
          actorType: 'api_credential',
          actorId: req.apiClient!.clientId,
          credentialId: req.apiClient!.credentialId,
        },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });

      res.status(201).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }
);

router.all(
  '/:bucketName/object/*',
  resolveAndAuthorizeApiBucket(),
  upload.single('file'),
  async (req: AuthenticatedApiRequest, res: Response, next: NextFunction) => {
    try {
      const rawSubPath = req.params[0];
      if (!rawSubPath) {
        throw new BadRequestError('Object path cannot be empty');
      }

      // Check for sub-resource suffixes:
      // 1. /info (GET object metadata and stats)
      if (req.method === 'GET' && rawSubPath.endsWith('/info')) {
        requireApiScope('object:read')(req, res, () => {});
        const targetPath = rawSubPath.slice(0, -5);
        const info = await objectService.getObjectInfo({
          organizationId: req.apiClient!.organizationId,
          bucket: req.bucket!,
          path: targetPath,
        });
        res.status(200).json({ success: true, data: info });
        return;
      }

      // 2. /metadata (PATCH custom metadata)
      if (req.method === 'PATCH' && rawSubPath.endsWith('/metadata')) {
        requireApiScope('metadata:update')(req, res, () => {});
        const targetPath = rawSubPath.slice(0, -9);
        const updated = await objectService.updateMetadata({
          organizationId: req.apiClient!.organizationId,
          bucket: req.bucket!,
          path: targetPath,
          metadata: req.body.metadata || req.body,
          actor: {
            actorType: 'api_credential',
            actorId: req.apiClient!.clientId,
            credentialId: req.apiClient!.credentialId,
          },
        });
        res.status(200).json({ success: true, data: updated });
        return;
      }

      // 3. /versions (GET version history listing)
      if (req.method === 'GET' && rawSubPath.endsWith('/versions')) {
        requireApiScope('version:read')(req, res, () => {});
        const targetPath = rawSubPath.slice(0, -9);
        const history = await objectService.listObjectVersions({
          organizationId: req.apiClient!.organizationId,
          bucket: req.bucket!,
          path: targetPath,
        });
        res.status(200).json({ success: true, data: history });
        return;
      }

      // 4. /versions/:versionId (GET download specific historical version)
      const versionMatch = rawSubPath.match(/^(.*)\/versions\/([a-zA-Z0-9_-]+)$/);
      if (req.method === 'GET' && versionMatch) {
        requireApiScope('version:download')(req, res, () => {});
        const targetPath = versionMatch[1];
        const versionId = versionMatch[2];

        const download = await objectService.downloadObject({
          organizationId: req.apiClient!.organizationId,
          bucket: req.bucket!,
          path: targetPath,
          versionId,
        });

        res.setHeader('Content-Type', download.contentType);
        res.setHeader('Content-Length', download.sizeBytes);
        res.setHeader('ETag', `"${download.checksum}"`);
        res.setHeader('Content-Disposition', formatContentDisposition('attachment', download.name));
        download.stream.pipe(res);
        return;
      }

      // Standard Object Operations
      switch (req.method) {
        case 'PUT': {
          const log = logger.scoped('storageObjectController', 'uploadObject');
          requireApiScope('object:upload')(req, res, () => {});

          let fileBuffer: Buffer;
          let originalName = 'unnamed';
          let mimeType = 'application/octet-stream';

          if (req.file) {
            fileBuffer = req.file.buffer;
            originalName = req.file.originalname;
            mimeType = req.file.mimetype;
          } else if (Buffer.isBuffer(req.body)) {
            fileBuffer = req.body;
            originalName = rawSubPath.split('/').pop() || 'unnamed';
            mimeType = (req.headers['content-type'] as string) || mimeType;
          } else {
            log.warn(`Upload missing file binary for path '${rawSubPath}'`);
            throw new BadRequestError("File binary required (multipart 'file' field or binary body)");
          }

          log.info(`Processing PUT object '${rawSubPath}' (${fileBuffer.length} bytes)`, {
            bucket: req.params.bucketName,
            clientId: req.apiClient?.clientId,
            mimeType,
          });

          let metadata: Record<string, any> = {};
          if (req.body && req.body.metadata) {
            try {
              metadata = typeof req.body.metadata === 'string' ? JSON.parse(req.body.metadata) : req.body.metadata;
            } catch (e) {
              log.warn(`Invalid JSON in metadata payload for '${rawSubPath}'`);
              throw new BadRequestError('Invalid JSON in metadata field');
            }
          }

          try {
            const result = await objectService.uploadObject({
              organizationId: req.apiClient!.organizationId,
              bucket: req.bucket!,
              path: rawSubPath,
              fileBuffer,
              originalName,
              mimeType,
              metadata,
              actor: {
                actorType: 'api_credential',
                actorId: req.apiClient!.clientId,
                credentialId: req.apiClient!.credentialId,
              },
              ipAddress: req.ip,
              userAgent: req.headers['user-agent'],
            });

            log.info(`PUT object '${rawSubPath}' completed successfully`, {
              objectId: result.objectId,
              versionId: result.versionId,
              versionNumber: result.versionNumber,
            });

            res.status(201).json({ success: true, data: result });
          } catch (uploadErr: any) {
            log.error(`Upload failed for '${rawSubPath}': ${uploadErr.message}`, uploadErr);
            throw uploadErr;
          }
          break;
        }

        case 'GET': {
          requireApiScope('object:download')(req, res, () => {});

          const download = await objectService.downloadObject({
            organizationId: req.apiClient!.organizationId,
            bucket: req.bucket!,
            path: rawSubPath,
          });

          res.setHeader('Content-Type', download.contentType);
          res.setHeader('Content-Length', download.sizeBytes);
          res.setHeader('ETag', `"${download.checksum}"`);
          res.setHeader('Content-Disposition', formatContentDisposition('inline', download.name));
          download.stream.pipe(res);
          break;
        }

        case 'HEAD': {
          requireApiScope('object:read')(req, res, () => {});

          const info = await objectService.getObjectInfo({
            organizationId: req.apiClient!.organizationId,
            bucket: req.bucket!,
            path: rawSubPath,
          });

          res.setHeader('Content-Type', info.file.mimeType);
          res.setHeader('Content-Length', info.file.sizeBytes);
          res.setHeader('ETag', `"${info.file.checksum}"`);
          if (info.currentVersionId) {
            res.setHeader('x-alexandria-version-id', info.currentVersionId);
          }
          res.status(200).end();
          break;
        }

        case 'DELETE': {
          requireApiScope('object:delete')(req, res, () => {});

          await objectService.deleteObject({
            organizationId: req.apiClient!.organizationId,
            bucket: req.bucket!,
            path: rawSubPath,
            actor: {
              actorType: 'api_credential',
              actorId: req.apiClient!.clientId,
              credentialId: req.apiClient!.credentialId,
            },
            ipAddress: req.ip,
            userAgent: req.headers['user-agent'],
          });

          res.status(204).send();
          break;
        }

        default:
          res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: `Method ${req.method} not allowed` } });
      }
    } catch (error) {
      next(error);
    }
  }
);

export default router;

