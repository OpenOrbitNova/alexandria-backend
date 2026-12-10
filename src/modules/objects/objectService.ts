import crypto from 'crypto';
import mongoose from 'mongoose';
import { StoredObject, IStoredObject } from '../../models/StoredObject';
import { ObjectVersion, IObjectVersion } from '../../models/ObjectVersion';
import { Bucket, IBucket } from '../../models/Bucket';
import { getStorageProvider, StorageDownloadResult } from '../../services/storage';
import { normalizeObjectPath, extractFilenameAndExtension } from '../../utils/pathHelper';
import { validateMetadataAgainstSchema } from '../../utils/metadataValidator';
import { createAuditRecord } from '../../models/AuditLog';
import { logger } from '../../utils/logger';
import { env } from '../../config/env';
import {
  BadRequestError,
  NotFoundError,
  ForbiddenError,
  ObjectDeletionNotAllowedError,
} from '../../utils/errors';

export interface UploadObjectDTO {
  organizationId: string;
  bucket: IBucket;
  path: string;
  fileBuffer: Buffer;
  originalName: string;
  mimeType: string;
  metadata?: Record<string, any>;
  actor: {
    actorType: 'dashboard_user' | 'api_credential' | 'system';
    actorId: string;
    credentialId?: string;
  };
  ipAddress?: string;
  userAgent?: string;
}

export interface UploadResult {
  objectId: string;
  path: string;
  name: string;
  versionId?: string;
  versionNumber?: number;
  isVersioned: boolean;
  sizeBytes: number;
  checksum: string;
  metadata: Record<string, any>;
  createdAt: Date;
}

export class ObjectService {
  async uploadObject(dto: UploadObjectDTO): Promise<UploadResult> {
    const log = logger.scoped('objectService', 'uploadObject');
    const normalizedPath = normalizeObjectPath(dto.path);
    const { name, extension } = extractFilenameAndExtension(normalizedPath);
    const storageProvider = getStorageProvider();

    log.info(`Initiating upload for '${normalizedPath}' into bucket '${dto.bucket.name}'`, {
      organizationId: dto.organizationId,
      sizeBytes: dto.fileBuffer.length,
      mimeType: dto.mimeType,
      isVersioned: dto.bucket.settings.versioning?.enabled === true,
      actor: dto.actor,
    });

    // Check upload size limit (enforced via env MAX_UPLOAD_SIZE_MB, default 25MB)
    const globalMaxBytes = (env.MAX_UPLOAD_SIZE_MB || 25) * 1024 * 1024;
    const maxFileSize = dto.bucket.settings.maxFileSizeBytes
      ? Math.min(dto.bucket.settings.maxFileSizeBytes, globalMaxBytes)
      : globalMaxBytes;

    if (dto.fileBuffer.length > maxFileSize) {
      log.warn(`File size exceeds limit: ${dto.fileBuffer.length} > ${maxFileSize}`);
      throw new BadRequestError(
        `File size (${(dto.fileBuffer.length / (1024 * 1024)).toFixed(2)}MB) exceeds maximum limit of ${(maxFileSize / (1024 * 1024)).toFixed(0)}MB`,
        'FILE_TOO_LARGE'
      );
    }

    // Check allowed file extensions from environment configuration
    if (name !== '.folder' && env.ALLOWED_FILE_EXTENSIONS && env.ALLOWED_FILE_EXTENSIONS.length > 0) {
      const fileExt = extension?.toLowerCase();
      if (!fileExt || !env.ALLOWED_FILE_EXTENSIONS.includes(fileExt)) {
        log.warn(`File extension '${fileExt || 'none'}' is not allowed for file '${normalizedPath}'`);
        throw new BadRequestError(
          `File extension '${fileExt ? `.${fileExt}` : 'unknown'}' is not allowed. Allowed extensions: ${env.ALLOWED_FILE_EXTENSIONS.map((e) => `.${e}`).join(', ')}`,
          'INVALID_FILE_EXTENSION'
        );
      }
    }

    if (dto.bucket.settings.allowedFileTypes && dto.bucket.settings.allowedFileTypes.length > 0) {
      const isAllowed = dto.bucket.settings.allowedFileTypes.includes(dto.mimeType);
      if (!isAllowed) {
        log.warn(`File MIME type '${dto.mimeType}' not in allowed types: ${dto.bucket.settings.allowedFileTypes.join(', ')}`);
        throw new BadRequestError(`File type '${dto.mimeType}' is not permitted in this bucket`);
      }
    }

    // Validate metadata against bucket schema
    const validatedMetadata = validateMetadataAgainstSchema(dto.metadata, dto.bucket.metadataSchema);

    // Compute checksum
    const checksum = crypto.createHash('sha256').update(dto.fileBuffer).digest('hex');

    const orgId = new mongoose.Types.ObjectId(dto.organizationId);
    const bucketId = dto.bucket._id;
    const isVersioningEnabled = dto.bucket.settings.versioning?.enabled === true;

    // Check for existing active object
    let existingObject = await StoredObject.findOne({
      organizationId: orgId,
      bucketId,
      path: normalizedPath,
      fileStatus: 'active',
    });

    if (isVersioningEnabled) {
      // VERSIONING ENABLED FLOW
      let objectId: mongoose.Types.ObjectId;
      let nextVersionNumber = 1;

      if (existingObject) {
        objectId = existingObject._id;
        nextVersionNumber = existingObject.versionCount + 1;
      } else {
        objectId = new mongoose.Types.ObjectId();
      }

      const versionId = `ver_${crypto.randomBytes(8).toString('hex')}`;
      const physicalKey = `${dto.organizationId}/${bucketId.toString()}/${objectId.toString()}/v${nextVersionNumber}_${name}`;

      // Upload binary to storage
      await storageProvider.uploadObject({
        bucket: dto.bucket.name,
        key: physicalKey,
        body: dto.fileBuffer,
        contentType: dto.mimeType,
        sizeBytes: dto.fileBuffer.length,
        checksum,
      });

      // Create ObjectVersion record
      const versionRecord = await ObjectVersion.create({
        organizationId: orgId,
        bucketId,
        objectId,
        versionId,
        versionNumber: nextVersionNumber,
        storage: {
          provider: 'storage',
          bucket: dto.bucket.name,
          key: physicalKey,
        },
        file: {
          originalName: dto.originalName,
          mimeType: dto.mimeType,
          sizeBytes: dto.fileBuffer.length,
          checksum,
        },
        metadata: validatedMetadata,
        uploadedBy: {
          actorType: dto.actor.actorType,
          actorId: dto.actor.actorId,
        },
      });

      // Update or create logical object
      let storedObj: IStoredObject;
      if (existingObject) {
        existingObject.storage = {
          provider: 'storage',
          bucket: dto.bucket.name,
          key: physicalKey,
        };
        existingObject.file = {
          originalName: dto.originalName,
          mimeType: dto.mimeType,
          extension,
          sizeBytes: dto.fileBuffer.length,
          checksum,
        };
        existingObject.metadata = validatedMetadata;
        existingObject.currentVersionId = versionId;
        existingObject.versionCount = nextVersionNumber;
        existingObject.updatedBy = {
          actorType: dto.actor.actorType,
          actorId: dto.actor.actorId,
        };
        await existingObject.save();
        storedObj = existingObject;
      } else {
        storedObj = await StoredObject.create({
          _id: objectId,
          organizationId: orgId,
          bucketId,
          name,
          path: normalizedPath,
          storage: {
            provider: 'storage',
            bucket: dto.bucket.name,
            key: physicalKey,
          },
          file: {
            originalName: dto.originalName,
            mimeType: dto.mimeType,
            extension,
            sizeBytes: dto.fileBuffer.length,
            checksum,
          },
          metadata: validatedMetadata,
          currentVersionId: versionId,
          versionCount: 1,
          fileStatus: 'active',
          createdBy: {
            actorType: dto.actor.actorType,
            actorId: dto.actor.actorId,
          },
          updatedBy: {
            actorType: dto.actor.actorType,
            actorId: dto.actor.actorId,
          },
        });

        // Increment bucket objectCount
        await Bucket.updateOne(
          { _id: bucketId },
          { $inc: { 'stats.objectCount': 1, 'stats.totalSizeBytes': dto.fileBuffer.length } }
        );
      }

      await createAuditRecord({
        organizationId: orgId,
        actorType: dto.actor.actorType,
        actorId: dto.actor.actorId,
        credentialId: dto.actor.credentialId,
        action: 'object:upload',
        resourceType: 'object',
        resourceId: storedObj._id.toString(),
        bucketId,
        ipAddress: dto.ipAddress,
        userAgent: dto.userAgent,
        status: 'success',
        details: { path: normalizedPath, versionId, versionNumber: nextVersionNumber },
      });

      log.info(`Committed versioned object '${normalizedPath}' (v${nextVersionNumber})`, {
        objectId: storedObj._id.toString(),
        versionId,
        versionNumber: nextVersionNumber,
        sizeBytes: dto.fileBuffer.length,
      });

      return {
        objectId: storedObj._id.toString(),
        path: storedObj.path,
        name: storedObj.name,
        versionId,
        versionNumber: nextVersionNumber,
        isVersioned: true,
        sizeBytes: dto.fileBuffer.length,
        checksum,
        metadata: validatedMetadata,
        createdAt: storedObj.createdAt,
      };
    } else {
      // NON-VERSIONED FLOW
      let objectId: mongoose.Types.ObjectId;
      let oldPhysicalKey: string | null = null;

      if (existingObject) {
        objectId = existingObject._id;
        oldPhysicalKey = existingObject.storage.key;
      } else {
        objectId = new mongoose.Types.ObjectId();
      }

      const physicalKey = `${dto.organizationId}/${bucketId.toString()}/${objectId.toString()}/${name}`;

      await storageProvider.uploadObject({
        bucket: dto.bucket.name,
        key: physicalKey,
        body: dto.fileBuffer,
        contentType: dto.mimeType,
        sizeBytes: dto.fileBuffer.length,
        checksum,
      });

      let storedObj: IStoredObject;
      if (existingObject) {
        const sizeDelta = dto.fileBuffer.length - existingObject.file.sizeBytes;
        existingObject.storage = {
          provider: 'storage',
          bucket: dto.bucket.name,
          key: physicalKey,
        };
        existingObject.file = {
          originalName: dto.originalName,
          mimeType: dto.mimeType,
          extension,
          sizeBytes: dto.fileBuffer.length,
          checksum,
        };
        existingObject.metadata = validatedMetadata;
        existingObject.updatedBy = {
          actorType: dto.actor.actorType,
          actorId: dto.actor.actorId,
        };
        await existingObject.save();
        storedObj = existingObject;

        await Bucket.updateOne(
          { _id: bucketId },
          { $inc: { 'stats.totalSizeBytes': sizeDelta } }
        );
      } else {
        storedObj = await StoredObject.create({
          _id: objectId,
          organizationId: orgId,
          bucketId,
          name,
          path: normalizedPath,
          storage: {
            provider: 'storage',
            bucket: dto.bucket.name,
            key: physicalKey,
          },
          file: {
            originalName: dto.originalName,
            mimeType: dto.mimeType,
            extension,
            sizeBytes: dto.fileBuffer.length,
            checksum,
          },
          metadata: validatedMetadata,
          versionCount: 1,
          fileStatus: 'active',
          createdBy: {
            actorType: dto.actor.actorType,
            actorId: dto.actor.actorId,
          },
          updatedBy: {
            actorType: dto.actor.actorType,
            actorId: dto.actor.actorId,
          },
        });

        await Bucket.updateOne(
          { _id: bucketId },
          { $inc: { 'stats.objectCount': 1, 'stats.totalSizeBytes': dto.fileBuffer.length } }
        );
      }

      await createAuditRecord({
        organizationId: orgId,
        actorType: dto.actor.actorType,
        actorId: dto.actor.actorId,
        credentialId: dto.actor.credentialId,
        action: 'object:upload',
        resourceType: 'object',
        resourceId: storedObj._id.toString(),
        bucketId,
        ipAddress: dto.ipAddress,
        userAgent: dto.userAgent,
        status: 'success',
        details: { path: normalizedPath, isVersioned: false },
      });

      log.info(`Committed unversioned object '${normalizedPath}'`, {
        objectId: storedObj._id.toString(),
        sizeBytes: dto.fileBuffer.length,
      });

      return {
        objectId: storedObj._id.toString(),
        path: storedObj.path,
        name: storedObj.name,
        isVersioned: false,
        sizeBytes: dto.fileBuffer.length,
        checksum,
        metadata: validatedMetadata,
        createdAt: storedObj.createdAt,
      };
    }
  }

  async downloadObject(params: {
    organizationId: string;
    bucket: IBucket;
    path: string;
    versionId?: string;
  }): Promise<{ stream: NodeJS.ReadableStream; contentType: string; sizeBytes: number; checksum: string; name: string }> {
    const log = logger.scoped('objectService', 'downloadObject');
    const normalizedPath = normalizeObjectPath(params.path);
    const storageProvider = getStorageProvider();

    log.info(`Resolving download for '${normalizedPath}' (version: ${params.versionId || 'latest'}) in '${params.bucket.name}'`);

    const storedObj = await StoredObject.findOne({
      organizationId: new mongoose.Types.ObjectId(params.organizationId),
      bucketId: params.bucket._id,
      path: normalizedPath,
      fileStatus: 'active',
    });

    if (!storedObj) {
      log.warn(`Object '${normalizedPath}' not found in bucket '${params.bucket.name}'`);
      throw new NotFoundError(`Object '${normalizedPath}' not found in bucket '${params.bucket.name}'`);
    }

    if (params.versionId) {
      const versionDoc = await ObjectVersion.findOne({
        organizationId: new mongoose.Types.ObjectId(params.organizationId),
        bucketId: params.bucket._id,
        objectId: storedObj._id,
        versionId: params.versionId,
      });

      if (!versionDoc) {
        log.warn(`Version '${params.versionId}' not found for '${normalizedPath}'`);
        throw new NotFoundError(`Version '${params.versionId}' not found for object '${normalizedPath}'`);
      }

      const download = await storageProvider.downloadObject({
        bucket: params.bucket.name,
        key: versionDoc.storage.key,
      });

      return {
        stream: download.stream,
        contentType: versionDoc.file.mimeType,
        sizeBytes: versionDoc.file.sizeBytes,
        checksum: versionDoc.file.checksum,
        name: versionDoc.file.originalName,
      };
    }

    // Default: Download latest committed version
    const download = await storageProvider.downloadObject({
      bucket: params.bucket.name,
      key: storedObj.storage.key,
    });

    return {
      stream: download.stream,
      contentType: storedObj.file.mimeType,
      sizeBytes: storedObj.file.sizeBytes,
      checksum: storedObj.file.checksum,
      name: storedObj.file.originalName,
    };
  }

  async deleteObject(params: {
    organizationId: string;
    bucket: IBucket;
    path: string;
    actor: { actorType: 'dashboard_user' | 'api_credential' | 'system'; actorId: string; credentialId?: string };
    ipAddress?: string;
    userAgent?: string;
  }): Promise<void> {
    const log = logger.scoped('objectService', 'deleteObject');
    const normalizedPath = normalizeObjectPath(params.path);

    log.info(`Request to delete '${normalizedPath}' in bucket '${params.bucket.name}'`, { actor: params.actor });

    // CRITICAL REQUIREMENT: For version-enabled buckets, object deletion MUST BE FORBIDDEN
    if (params.bucket.settings.versioning?.enabled) {
      log.warn(`Object deletion rejected: bucket '${params.bucket.name}' has versioning enabled`);
      throw new ObjectDeletionNotAllowedError();
    }

    const storedObj = await StoredObject.findOne({
      organizationId: new mongoose.Types.ObjectId(params.organizationId),
      bucketId: params.bucket._id,
      path: normalizedPath,
      fileStatus: 'active',
    });

    if (!storedObj) {
      throw new NotFoundError(`Object '${normalizedPath}' not found`);
    }

    const storageProvider = getStorageProvider();
    await storageProvider.deleteObject({
      bucket: params.bucket.name,
      key: storedObj.storage.key,
    });

    storedObj.fileStatus = 'deleted';
    storedObj.deletedAt = new Date();
    await storedObj.save();

    await Bucket.updateOne(
      { _id: params.bucket._id },
      { $inc: { 'stats.objectCount': -1, 'stats.totalSizeBytes': -storedObj.file.sizeBytes } }
    );

    await createAuditRecord({
      organizationId: new mongoose.Types.ObjectId(params.organizationId),
      actorType: params.actor.actorType,
      actorId: params.actor.actorId,
      credentialId: params.actor.credentialId,
      action: 'object:delete',
      resourceType: 'object',
      resourceId: storedObj._id.toString(),
      bucketId: params.bucket._id,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
      status: 'success',
      details: { path: normalizedPath },
    });
  }

  async getObjectInfo(params: {
    organizationId: string;
    bucket: IBucket;
    path: string;
  }): Promise<any> {
    const normalizedPath = normalizeObjectPath(params.path);

    const storedObj = await StoredObject.findOne({
      organizationId: new mongoose.Types.ObjectId(params.organizationId),
      bucketId: params.bucket._id,
      path: normalizedPath,
      fileStatus: 'active',
    });

    if (!storedObj) {
      throw new NotFoundError(`Object '${normalizedPath}' not found`);
    }

    return {
      id: storedObj._id.toString(),
      name: storedObj.name,
      path: storedObj.path,
      file: storedObj.file,
      metadata: storedObj.metadata,
      currentVersionId: storedObj.currentVersionId,
      versionCount: storedObj.versionCount,
      fileStatus: storedObj.fileStatus,
      createdAt: storedObj.createdAt,
      updatedAt: storedObj.updatedAt,
    };
  }

  async listObjectVersions(params: {
    organizationId: string;
    bucket: IBucket;
    path: string;
  }): Promise<any> {
    const normalizedPath = normalizeObjectPath(params.path);

    const storedObj = await StoredObject.findOne({
      organizationId: new mongoose.Types.ObjectId(params.organizationId),
      bucketId: params.bucket._id,
      path: normalizedPath,
      fileStatus: 'active',
    });

    if (!storedObj) {
      throw new NotFoundError(`Object '${normalizedPath}' not found`);
    }

    const versions = await ObjectVersion.find({
      organizationId: new mongoose.Types.ObjectId(params.organizationId),
      bucketId: params.bucket._id,
      objectId: storedObj._id,
    }).sort({ versionNumber: -1 });

    return {
      objectId: storedObj._id.toString(),
      currentVersionId: storedObj.currentVersionId,
      versionCount: storedObj.versionCount,
      versions: versions.map((v) => ({
        versionId: v.versionId,
        versionNumber: v.versionNumber,
        isLatest: v.versionId === storedObj.currentVersionId,
        sizeBytes: v.file.sizeBytes,
        mimeType: v.file.mimeType,
        checksum: v.file.checksum,
        metadata: v.metadata,
        createdAt: v.createdAt,
      })),
    };
  }

  async updateMetadata(params: {
    organizationId: string;
    bucket: IBucket;
    path: string;
    metadata: Record<string, any>;
    actor: { actorType: 'dashboard_user' | 'api_credential' | 'system'; actorId: string; credentialId?: string };
  }): Promise<any> {
    const normalizedPath = normalizeObjectPath(params.path);

    const storedObj = await StoredObject.findOne({
      organizationId: new mongoose.Types.ObjectId(params.organizationId),
      bucketId: params.bucket._id,
      path: normalizedPath,
      fileStatus: 'active',
    });

    if (!storedObj) {
      throw new NotFoundError(`Object '${normalizedPath}' not found`);
    }

    const validatedMetadata = validateMetadataAgainstSchema(params.metadata, params.bucket.metadataSchema);
    storedObj.metadata = { ...storedObj.metadata, ...validatedMetadata };
    storedObj.updatedBy = {
      actorType: params.actor.actorType,
      actorId: params.actor.actorId,
    };
    await storedObj.save();

    await createAuditRecord({
      organizationId: new mongoose.Types.ObjectId(params.organizationId),
      actorType: params.actor.actorType,
      actorId: params.actor.actorId,
      credentialId: params.actor.credentialId,
      action: 'metadata:update',
      resourceType: 'object',
      resourceId: storedObj._id.toString(),
      bucketId: params.bucket._id,
      status: 'success',
      details: { path: normalizedPath, updatedKeys: Object.keys(validatedMetadata) },
    });

    return storedObj.metadata;
  }
}

export const objectService = new ObjectService();

