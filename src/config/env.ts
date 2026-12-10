import dotenv from 'dotenv';
import path from 'path';
import { z } from 'zod';

// Load .env from backend repo root, cwd, or workspace root 
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(4000),

  // Database
  MONGODB_URI: z.string().default('mongodb://localhost:27017/alexandria'),

  // Dashboard Authentication
  JWT_DASHBOARD_SECRET: z.string().min(16).default('alexandria_dashboard_secret_key_32_characters_minimum'),
  DASHBOARD_ACCESS_TOKEN_TTL: z.coerce.number().default(900), // 15 mins
  DASHBOARD_REFRESH_TOKEN_TTL: z.coerce.number().default(604800), // 7 days
  COOKIE_SECRET: z.string().min(16).default('alexandria_cookie_secret_key_32_characters_minimum'),

  // Storage M2M Authentication
  JWT_STORAGE_SECRET: z.string().min(16).default('alexandria_storage_secret_key_32_characters_minimum'),
  STORAGE_ACCESS_TOKEN_TTL: z.coerce.number().default(1800), // exactly 30 mins

  // Storage Provider
  STORAGE_PROVIDER: z.enum(['local', 's3']).default('local'),
  LOCAL_STORAGE_PATH: z.string().default(path.resolve(__dirname, '../../data/storage')),

  // S3 Compatible Storage
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  S3_BUCKET_NAME: z.string().default('alexandria-data'),
  S3_FORCE_PATH_STYLE: z.preprocess((val) => val === 'true' || val === true, z.boolean()).default(true),

  // URLs & Security
  FRONTEND_URL: z.string().default('http://localhost:5173'),
  API_BASE_URL: z.string().default('http://localhost:4000/v1'),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().default(900000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().default(1000),

  // File Upload Limits
  MAX_UPLOAD_SIZE_MB: z.coerce.number().default(25),
  ALLOWED_FILE_EXTENSIONS: z
    .preprocess((val) => {
      if (Array.isArray(val)) {
        return val.map((s) => String(s).trim().toLowerCase().replace(/^\./, '')).filter(Boolean);
      }
      if (typeof val === 'string' && val.trim()) {
        try {
          const parsed = JSON.parse(val);
          if (Array.isArray(parsed)) {
            return parsed.map((s) => String(s).trim().toLowerCase().replace(/^\./, '')).filter(Boolean);
          }
        } catch {
          // Fallback to comma-separated string
        }
        return val
          .split(',')
          .map((s) => s.trim().toLowerCase().replace(/^\./, ''))
          .filter(Boolean);
      }
      return [
        'jpg',
        'jpeg',
        'png',
        'gif',
        'webp',
        'svg',
        'pdf',
        'doc',
        'docx',
        'txt',
        'json',
        'csv',
        'xlsx',
        'zip',
      ];
    }, z.array(z.string()))
    .default([
      'jpg',
      'jpeg',
      'png',
      'gif',
      'webp',
      'svg',
      'pdf',
      'doc',
      'docx',
      'txt',
      'json',
      'csv',
      'xlsx',
      'zip',
    ]),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:');
  console.error(JSON.stringify(parsed.error.format(), null, 2));
  throw new Error('Invalid environment configuration. Fix .env file.');
}

export const env = parsed.data;

