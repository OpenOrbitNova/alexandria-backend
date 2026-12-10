import { IMetadataFieldDefinition } from '../models/Bucket';
import { BadRequestError } from './errors';

const RESERVED_METADATA_KEYS = new Set([
  '_id',
  'id',
  'organizationId',
  'bucketId',
  'path',
  'name',
  'storage',
  'file',
  'currentVersionId',
  'versionCount',
  'fileStatus',
  'createdBy',
  'updatedBy',
  'createdAt',
  'updatedAt',
  'deletedAt',
  '$where',
  '$regex',
  '$gt',
  '$lt',
  '$in',
]);

export function validateMetadataAgainstSchema(
  metadata: Record<string, any> | undefined,
  schema: IMetadataFieldDefinition[]
): Record<string, any> {
  if (!metadata) return {};

  if (typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new BadRequestError('Metadata must be a JSON object');
  }

  // Check reserved keys
  for (const key of Object.keys(metadata)) {
    if (RESERVED_METADATA_KEYS.has(key) || key.startsWith('$') || key.includes('.')) {
      throw new BadRequestError(`Metadata key '${key}' is reserved or contains illegal characters`);
    }
  }

  const schemaMap = new Map<string, IMetadataFieldDefinition>();
  for (const field of schema) {
    schemaMap.set(field.name, field);
  }

  const sanitized: Record<string, any> = {};

  // Check required fields
  for (const field of schema) {
    const val = metadata[field.name];
    if (field.required && (val === undefined || val === null || val === '')) {
      throw new BadRequestError(`Missing required metadata field '${field.name}'`);
    }
  }

  // Validate types and constraints
  for (const [key, value] of Object.entries(metadata)) {
    const fieldDef = schemaMap.get(key);
    if (!fieldDef) {
      // If no schema definition, allow arbitrary clean key or keep it
      sanitized[key] = value;
      continue;
    }

    if (value === undefined || value === null) {
      sanitized[key] = fieldDef.defaultValue !== undefined ? fieldDef.defaultValue : null;
      continue;
    }

    switch (fieldDef.type) {
      case 'string':
        if (typeof value !== 'string') {
          throw new BadRequestError(`Metadata field '${key}' must be a string`);
        }
        if (fieldDef.validation?.min && value.length < fieldDef.validation.min) {
          throw new BadRequestError(`Metadata field '${key}' length must be >= ${fieldDef.validation.min}`);
        }
        if (fieldDef.validation?.max && value.length > fieldDef.validation.max) {
          throw new BadRequestError(`Metadata field '${key}' length must be <= ${fieldDef.validation.max}`);
        }
        if (fieldDef.validation?.regex && !new RegExp(fieldDef.validation.regex).test(value)) {
          throw new BadRequestError(`Metadata field '${key}' does not match pattern ${fieldDef.validation.regex}`);
        }
        if (fieldDef.validation?.enum && fieldDef.validation.enum.length > 0 && !fieldDef.validation.enum.includes(value)) {
          throw new BadRequestError(`Metadata field '${key}' must be one of: ${fieldDef.validation.enum.join(', ')}`);
        }
        sanitized[key] = value;
        break;

      case 'number':
        const num = Number(value);
        if (isNaN(num)) {
          throw new BadRequestError(`Metadata field '${key}' must be a valid number`);
        }
        if (fieldDef.validation?.min !== undefined && num < fieldDef.validation.min) {
          throw new BadRequestError(`Metadata field '${key}' must be >= ${fieldDef.validation.min}`);
        }
        if (fieldDef.validation?.max !== undefined && num > fieldDef.validation.max) {
          throw new BadRequestError(`Metadata field '${key}' must be <= ${fieldDef.validation.max}`);
        }
        sanitized[key] = num;
        break;

      case 'boolean':
        if (typeof value === 'boolean') {
          sanitized[key] = value;
        } else if (value === 'true' || value === '1') {
          sanitized[key] = true;
        } else if (value === 'false' || value === '0') {
          sanitized[key] = false;
        } else {
          throw new BadRequestError(`Metadata field '${key}' must be a boolean`);
        }
        break;

      case 'date':
        const date = new Date(value);
        if (isNaN(date.getTime())) {
          throw new BadRequestError(`Metadata field '${key}' must be a valid ISO date`);
        }
        sanitized[key] = date;
        break;

      case 'array':
        if (!Array.isArray(value)) {
          throw new BadRequestError(`Metadata field '${key}' must be an array`);
        }
        sanitized[key] = value;
        break;

      case 'object':
        if (typeof value !== 'object' || Array.isArray(value)) {
          throw new BadRequestError(`Metadata field '${key}' must be an object`);
        }
        sanitized[key] = value;
        break;

      default:
        sanitized[key] = value;
    }
  }

  return sanitized;
}
