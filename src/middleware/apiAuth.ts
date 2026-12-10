import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { UnauthorizedError, ForbiddenError, NotFoundError, BadRequestError } from '../utils/errors';
import { ApiCredential, IApiCredential } from '../models/ApiCredential';
import { Organization, IOrganization } from '../models/Organization';
import { Bucket, IBucket } from '../models/Bucket';
import { logger } from '../utils/logger';

export interface StorageTokenPayload {
  sub: string;
  clientId: string;
  orgId: string;
  tokenVersion: number;
  aud: string;
}

export interface AuthenticatedApiRequest extends Request {
  apiClient?: {
    credentialId: string;
    clientId: string;
    organizationId: string;
    allowedBuckets: string[];
    scopes: string[];
    credentialDoc: IApiCredential;
    orgDoc: IOrganization;
  };
  bucket?: IBucket;
}

export async function authenticateApiClient(
  req: AuthenticatedApiRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const log = logger.scoped('apiAuthMiddleware', 'authenticateApiClient');
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      log.warn('Authentication rejected: Missing or invalid Authorization header');
      throw new UnauthorizedError('Missing or invalid Authorization header. Programmatic storage calls require Bearer token.');
    }

    const token = authHeader.split(' ')[1];
    let payload: StorageTokenPayload;

    try {
      payload = jwt.verify(token, env.JWT_STORAGE_SECRET) as StorageTokenPayload;
    } catch (err: any) {
      if (err.name === 'TokenExpiredError') {
        log.warn('Authentication rejected: Storage token expired');
        throw new UnauthorizedError('Storage token has expired', 'TOKEN_EXPIRED');
      }
      log.warn('Authentication rejected: Invalid storage token signature', err);
      throw new UnauthorizedError('Invalid storage token signature', 'INVALID_TOKEN');
    }

    // Strictly enforce audience: REJECT dashboard tokens!
    if (payload.aud !== 'alexandria-storage') {
      log.warn('Authentication rejected: Invalid token audience', { aud: payload.aud });
      throw new UnauthorizedError(
        'Invalid token audience. Dashboard session tokens cannot access storage APIs.',
        'INVALID_AUDIENCE'
      );
    }

    const credential = await ApiCredential.findById(payload.sub);
    if (!credential) {
      log.warn('Authentication rejected: Credential record not found', { credentialId: payload.sub });
      throw new UnauthorizedError('API Credential no longer exists', 'CREDENTIAL_NOT_FOUND');
    }

    if (credential.status !== 'active') {
      log.warn('Authentication rejected: Credential revoked', { clientId: credential.clientId });
      throw new UnauthorizedError('API Credential has been revoked', 'CREDENTIAL_REVOKED');
    }

    // Instant revocation verification via tokenVersion
    if (credential.tokenVersion !== payload.tokenVersion) {
      log.warn('Authentication rejected: Token version mismatch', { credVersion: credential.tokenVersion, tokenVersion: payload.tokenVersion });
      throw new UnauthorizedError(
        'Token has been invalidated due to credential revocation or secret rotation',
        'TOKEN_REVOKED'
      );
    }

    const organization = await Organization.findById(payload.orgId);
    if (!organization || organization.status !== 'active') {
      log.warn('Authentication rejected: Organization inactive', { orgId: payload.orgId });
      throw new ForbiddenError('Organization is suspended or disabled');
    }

    req.apiClient = {
      credentialId: credential._id.toString(),
      clientId: credential.clientId,
      organizationId: organization._id.toString(),
      allowedBuckets: credential.allowedBuckets.map((b) => b.toString()),
      scopes: credential.scopes,
      credentialDoc: credential,
      orgDoc: organization,
    };

    log.debug('Client API token verified successfully', { clientId: credential.clientId, orgId: organization._id.toString() });
    next();
  } catch (error) {
    next(error);
  }
}

export function requireApiScope(requiredScope: string) {
  return (req: AuthenticatedApiRequest, _res: Response, next: NextFunction) => {
    const log = logger.scoped('apiAuthMiddleware', 'requireApiScope');
    try {
      if (!req.apiClient) {
        log.warn('Scope check failed: No authenticated API client');
        throw new UnauthorizedError('API Client authentication required');
      }

      if (!req.apiClient.scopes.includes(requiredScope)) {
        log.warn('Scope check failed: Missing required scope', { requiredScope, availableScopes: req.apiClient.scopes });
        throw new ForbiddenError(
          `Insufficient scope: Credential lacks required '${requiredScope}' scope`,
          'INSUFFICIENT_SCOPE'
        );
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}

export function resolveAndAuthorizeApiBucket(requiredScope?: string) {
  return async (req: AuthenticatedApiRequest, _res: Response, next: NextFunction) => {
    const log = logger.scoped('apiAuthMiddleware', 'resolveAndAuthorizeApiBucket');
    try {
      if (!req.apiClient) {
        log.warn('Bucket authorization failed: No authenticated API client');
        throw new UnauthorizedError('API Client authentication required');
      }

      if (requiredScope && !req.apiClient.scopes.includes(requiredScope)) {
        log.warn('Bucket authorization failed: Missing required scope', { requiredScope, availableScopes: req.apiClient.scopes });
        throw new ForbiddenError(
          `Insufficient scope: Credential lacks required '${requiredScope}' scope`,
          'INSUFFICIENT_SCOPE'
        );
      }

      const bucketName = req.params.bucketName;
      if (!bucketName) {
        log.warn('Bucket authorization failed: No bucketName in request params');
        throw new BadRequestError('Bucket parameter required in path');
      }

      const bucket = await Bucket.findOne({
        name: bucketName.toLowerCase(),
        organizationId: req.apiClient.organizationId,
        status: 'active',
      });

      if (!bucket) {
        log.warn('Bucket lookup failed: Bucket not found', { bucketName, orgId: req.apiClient.organizationId });
        throw new NotFoundError(`Bucket '${bucketName}' not found`);
      }

      // Check allowed buckets restriction (if allowedBuckets is non-empty, bucket must be in it)
      if (req.apiClient.allowedBuckets.length > 0) {
        const isAllowed = req.apiClient.allowedBuckets.includes(bucket._id.toString());
        if (!isAllowed) {
          log.warn('Bucket authorization failed: Bucket restricted by API credential', { bucketName, bucketId: bucket._id.toString(), allowedBuckets: req.apiClient.allowedBuckets });
          throw new ForbiddenError(
            `API Credential is not authorized to access bucket '${bucketName}'`,
            'BUCKET_ACCESS_DENIED'
          );
        }
      }

      req.bucket = bucket;
      log.debug('Bucket authorized for API client', { bucketName, bucketId: bucket._id.toString() });
      next();
    } catch (error) {
      next(error);
    }
  };
}
