import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import path from 'path';
import fs from 'fs';
import { setStorageProvider, LocalStorageProvider } from '../src/services/storage';

let mongoServer: MongoMemoryServer;
const testStorageDir = path.resolve(__dirname, '../test_storage_data');

export async function setupTestEnvironment(): Promise<void> {
  mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri();

  await mongoose.connect(uri);

  // Set isolated local storage for tests
  if (!fs.existsSync(testStorageDir)) {
    fs.mkdirSync(testStorageDir, { recursive: true });
  }
  setStorageProvider(new LocalStorageProvider(testStorageDir));
}

export async function teardownTestEnvironment(): Promise<void> {
  await mongoose.disconnect();
  if (mongoServer) {
    await mongoServer.stop();
  }
  if (fs.existsSync(testStorageDir)) {
    await fs.promises.rm(testStorageDir, { recursive: true, force: true });
  }
}

export async function clearDatabase(): Promise<void> {
  if (mongoose.connection.db) {
    const collections = await mongoose.connection.db.collections();
    for (const collection of collections) {
      await collection.deleteMany({});
    }
  }
}

