import { randomUUID } from 'node:crypto';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { requiredEnv } from './config.js';

const allowedTypes = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp']
]);

export async function createBannerUpload(eventId, contentType) {
  const extension = allowedTypes.get(contentType);
  if (!extension) {
    const error = new Error('Banner must be JPEG, PNG, or WebP');
    error.status = 400;
    throw error;
  }
  const bucket = requiredEnv('S3_BUCKET');
  const region = requiredEnv('AWS_REGION');
  const key = `events/${eventId}/${randomUUID()}.${extension}`;
  const client = new S3Client({ region });
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    ContentType: contentType
  });
  const uploadUrl = await getSignedUrl(client, command, { expiresIn: 300 });
  return { key, uploadUrl };
}
