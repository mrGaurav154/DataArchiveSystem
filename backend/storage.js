const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, CreateBucketCommand, HeadBucketCommand } = require('@aws-sdk/client-s3');
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

let s3Client;
let isLocalFallback = false;
const uploadDir = path.join(__dirname, 'uploads');

// Ensure local directory exists in case of fallback
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

async function initStorage() {
  const endpoint = process.env.MINIO_ENDPOINT || 'localhost';
  const port = process.env.MINIO_PORT || 9000;
  const accessKey = process.env.MINIO_ACCESS_KEY || 'minioadmin';
  const secretKey = process.env.MINIO_SECRET_KEY || 'minioadmin';
  const bucketName = process.env.MINIO_BUCKET || 'documents';
  const useSSL = process.env.MINIO_USE_SSL === 'true';

  s3Client = new S3Client({
    endpoint: `http${useSSL ? 's' : ''}://${endpoint}:${port}`,
    credentials: {
      accessKeyId: accessKey,
      secretAccessKey: secretKey,
    },
    forcePathStyle: true, // Required for MinIO
    region: 'us-east-1', // Placeholder region
  });

  try {
    console.log('Attempting to connect to MinIO / S3...');
    // Check if bucket exists
    try {
      await s3Client.send(new HeadBucketCommand({ Bucket: bucketName }));
      console.log(`MinIO bucket "${bucketName}" is ready.`);
    } catch (headError) {
      if (headError.name === 'NotFound' || headError.$metadata?.httpStatusCode === 404) {
        console.log(`Bucket "${bucketName}" not found. Creating it...`);
        await s3Client.send(new CreateBucketCommand({ Bucket: bucketName }));
        console.log(`MinIO bucket "${bucketName}" created successfully.`);
      } else {
        throw headError;
      }
    }
  } catch (err) {
    console.warn('MinIO connection failed. Falling back to local disk storage.');
    isLocalFallback = true;
  }
}

async function uploadFile(fileId, fileBuffer, fileName, mimeType) {
  const bucketName = process.env.MINIO_BUCKET || 'documents';
  const key = `${fileId}_${fileName}`;

  if (isLocalFallback) {
    const localPath = path.join(uploadDir, key);
    fs.writeFileSync(localPath, fileBuffer);
    return `local://${key}`;
  } else {
    await s3Client.send(new PutObjectCommand({
      Bucket: bucketName,
      Key: key,
      Body: fileBuffer,
      ContentType: mimeType,
    }));
    return `s3://${bucketName}/${key}`;
  }
}

async function downloadFile(storagePath) {
  if (storagePath.startsWith('local://')) {
    const key = storagePath.replace('local://', '');
    const localPath = path.join(uploadDir, key);
    if (!fs.existsSync(localPath)) {
      throw new Error(`File not found: ${localPath}`);
    }
    return fs.readFileSync(localPath);
  } else {
    // Expected format: s3://bucket/key
    const parts = storagePath.replace('s3://', '').split('/');
    const bucket = parts[0];
    const key = parts.slice(1).join('/');

    const response = await s3Client.send(new GetObjectCommand({
      Bucket: bucket,
      Key: key,
    }));

    // Convert stream to buffer
    return new Promise((resolve, reject) => {
      const chunks = [];
      response.Body.on('data', (chunk) => chunks.push(chunk));
      response.Body.on('end', () => resolve(Buffer.concat(chunks)));
      response.Body.on('error', (err) => reject(err));
    });
  }
}

async function deleteFile(storagePath) {
  if (storagePath.startsWith('local://')) {
    const key = storagePath.replace('local://', '');
    const localPath = path.join(uploadDir, key);
    if (fs.existsSync(localPath)) {
      fs.unlinkSync(localPath);
    }
    return true;
  } else {
    const parts = storagePath.replace('s3://', '').split('/');
    const bucket = parts[0];
    const key = parts.slice(1).join('/');

    await s3Client.send(new DeleteObjectCommand({
      Bucket: bucket,
      Key: key,
    }));
    return true;
  }
}

module.exports = {
  initStorage,
  uploadFile,
  downloadFile,
  deleteFile,
  getIsLocalFallback: () => isLocalFallback
};
