import mongoose from 'mongoose';
import { StoredObject, IStoredObject } from '../../models/StoredObject';
import { Bucket, IBucket } from '../../models/Bucket';
import { normalizeObjectPath } from '../../utils/pathHelper';
import { BadRequestError, NotFoundError, ConflictError } from '../../utils/errors';
import { getStorageProvider } from '../../services/storage';
import { logger } from '../../utils/logger';

export interface FolderListingResult {
  prefix: string;
  folders: string[];
  files: Array<{
    id: string;
    name: string;
    path: string;
    sizeBytes: number;
    mimeType: string;
    updatedAt: Date;
    metadata: Record<string, any>;
  }>;
}

export class FolderService {
  async listContents(params: {
    organizationId: string;
    bucket: IBucket;
    prefix?: string;
    delimiter?: string;
    search?: string;
  }): Promise<FolderListingResult> {
    const log = logger.scoped('folderService', 'listContents');
    const orgId = new mongoose.Types.ObjectId(params.organizationId);
    const bucketId = params.bucket._id;

    // Global file and folder search across entire bucket (similar/partial match)
    if (params.search && params.search.trim()) {
      const searchTerm = params.search.trim();
      log.info(`Executing global bucket file and folder search for '${searchTerm}' in '${params.bucket.name}'`);
      const searchRegex = new RegExp(searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

      // 1. Files matching name or path
      const searchObjects = await StoredObject.find({
        organizationId: orgId,
        bucketId,
        fileStatus: 'active',
        name: { $ne: '.folder' },
        $or: [
          { name: { $regex: searchRegex } },
          { path: { $regex: searchRegex } },
        ],
      }).sort({ updatedAt: -1 });

      const files = searchObjects.map((obj) => ({
        id: obj._id.toString(),
        name: obj.name,
        path: obj.path,
        sizeBytes: obj.file.sizeBytes,
        mimeType: obj.file.mimeType,
        updatedAt: obj.updatedAt,
        metadata: obj.metadata,
      }));

      // 2. Folders matching name or path
      const allBucketObjects = await StoredObject.find({
        organizationId: orgId,
        bucketId,
        fileStatus: 'active',
      }).select('path name');

      const allFolderPaths = new Set<string>();
      for (const obj of allBucketObjects) {
        let dirPath = '';
        if (obj.name === '.folder') {
          dirPath = obj.path.replace(/\/\.folder$/, '').replace(/^\/+/, '');
        } else {
          const lastSlash = obj.path.lastIndexOf('/');
          if (lastSlash !== -1) {
            dirPath = obj.path.slice(0, lastSlash).replace(/^\/+/, '');
          }
        }
        if (dirPath) {
          const segments = dirPath.split('/').filter(Boolean);
          let cumulative = '';
          for (const seg of segments) {
            cumulative = cumulative ? `${cumulative}/${seg}` : seg;
            allFolderPaths.add(cumulative);
          }
        }
      }

      const matchingFolders: string[] = [];
      for (const fPath of allFolderPaths) {
        const folderName = fPath.split('/').pop() || fPath;
        if (searchRegex.test(folderName) || searchRegex.test(fPath)) {
          matchingFolders.push(fPath);
        }
      }
      matchingFolders.sort();

      log.info(`Global bucket search complete`, {
        bucket: params.bucket.name,
        folderCount: matchingFolders.length,
        fileCount: files.length,
      });

      return {
        prefix: '',
        folders: matchingFolders,
        files,
      };
    }

    log.info('Listing folder contents', { bucket: params.bucket.name, prefix: params.prefix });
    const delimiter = params.delimiter || '/';

    let prefix = params.prefix ? params.prefix.trim().replace(/^\/+/, '') : '';
    if (prefix && !prefix.endsWith(delimiter)) {
      prefix = `${prefix}${delimiter}`;
    }

    // Query active objects starting with prefix
    const query: any = {
      organizationId: orgId,
      bucketId,
      fileStatus: 'active',
    };

    if (prefix) {
      query.path = { $regex: `^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` };
    }

    const objects = await StoredObject.find(query).sort({ path: 1 });

    const folderSet = new Set<string>();
    const files: any[] = [];

    for (const obj of objects) {
      // Exclude hidden system markers if present
      if (obj.name === '.folder') continue;

      const relativePath = prefix ? obj.path.slice(prefix.length) : obj.path;
      const delimiterIndex = relativePath.indexOf(delimiter);

      if (delimiterIndex !== -1) {
        // It's inside a subfolder
        const subfolderName = relativePath.slice(0, delimiterIndex);
        folderSet.add(subfolderName);
      } else {
        // Immediate child file
        files.push({
          id: obj._id.toString(),
          name: obj.name,
          path: obj.path,
          sizeBytes: obj.file.sizeBytes,
          mimeType: obj.file.mimeType,
          updatedAt: obj.updatedAt,
          metadata: obj.metadata,
        });
      }
    }

    log.info('Folder contents retrieved', { prefix, subfolderCount: folderSet.size, fileCount: files.length });
    return {
      prefix,
      folders: Array.from(folderSet).sort(),
      files,
    };
  }

  async createFolderMarker(params: {
    organizationId: string;
    bucket: IBucket;
    path: string;
    actor: { actorType: 'dashboard_user' | 'api_credential' | 'system'; actorId: string };
  }): Promise<void> {
    const log = logger.scoped('folderService', 'createFolderMarker');
    log.info('Creating directory marker', { bucket: params.bucket.name, path: params.path });
    const normalizedPath = normalizeObjectPath(params.path);
    const markerPath = `${normalizedPath}/.folder`;
    const orgId = new mongoose.Types.ObjectId(params.organizationId);
    const bucketId = params.bucket._id;

    const existing = await StoredObject.findOne({
      organizationId: orgId,
      bucketId,
      path: markerPath,
      fileStatus: 'active',
    });

    if (existing) {
      log.debug('Directory marker already exists', { markerPath });
      return;
    }

    const storageProvider = getStorageProvider();
    const key = `${params.organizationId}/${bucketId.toString()}/${markerPath}`;
    const emptyBuf = Buffer.alloc(0);

    await storageProvider.uploadObject({
      bucket: params.bucket.name,
      key,
      body: emptyBuf,
      contentType: 'application/x-directory',
      sizeBytes: 0,
      checksum: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    });

    await StoredObject.create({
      organizationId: orgId,
      bucketId,
      name: '.folder',
      path: markerPath,
      storage: {
        provider: 'storage',
        bucket: params.bucket.name,
        key,
      },
      file: {
        originalName: '.folder',
        mimeType: 'application/x-directory',
        sizeBytes: 0,
        checksum: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      },
      metadata: {},
      fileStatus: 'active',
      createdBy: params.actor,
      updatedBy: params.actor,
    });
    log.info('Directory marker created', { markerPath });
  }

  async deleteFolder(params: {
    organizationId: string;
    bucket: IBucket;
    path: string;
  }): Promise<void> {
    const log = logger.scoped('folderService', 'deleteFolder');
    log.info('Deleting folder', { bucket: params.bucket.name, path: params.path });
    const normalizedPath = normalizeObjectPath(params.path);
    const prefix = `${normalizedPath}/`;
    const orgId = new mongoose.Types.ObjectId(params.organizationId);
    const bucketId = params.bucket._id;

    // Check if folder contains any active objects (other than .folder marker)
    const containedFiles = await StoredObject.find({
      organizationId: orgId,
      bucketId,
      fileStatus: 'active',
      path: { $regex: `^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` },
      name: { $ne: '.folder' },
    });

    if (containedFiles.length > 0) {
      if (params.bucket.settings.versioning?.enabled) {
        log.warn('Cannot delete folder in version-enabled bucket containing files', { containedCount: containedFiles.length });
        throw new ConflictError(
          'Cannot delete folder containing files in a version-enabled bucket. Object deletion is disabled.',
          'OBJECT_DELETION_NOT_ALLOWED'
        );
      }
      log.warn('Cannot delete non-empty directory', { containedCount: containedFiles.length });
      throw new ConflictError('Cannot delete folder: directory is not empty', 'FOLDER_NOT_EMPTY');
    }

    // Remove marker if exists
    const marker = await StoredObject.findOne({
      organizationId: orgId,
      bucketId,
      path: `${normalizedPath}/.folder`,
      fileStatus: 'active',
    });

    if (marker) {
      const storageProvider = getStorageProvider();
      await storageProvider.deleteObject({ bucket: params.bucket.name, key: marker.storage.key });
      marker.fileStatus = 'deleted';
      marker.deletedAt = new Date();
      await marker.save();
    }
    log.info('Folder deleted successfully', { path: normalizedPath });
  }
}

export const folderService = new FolderService();

