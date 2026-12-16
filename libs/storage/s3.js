const { BadRequest } = require('http-errors');
const { joinKey, hexMd5ToBase64, buildPolicyConditions, stsDuration } = require('./shared');

const createS3Plugin = (config, deps = {}) => {
  if (!deps.createClient || !deps.createPresignedPost || !deps.getSignedUrl) {
    require('@aws-sdk/client-s3');
    require('@aws-sdk/s3-presigned-post');
    require('@aws-sdk/s3-request-presigner');
  }

  const loadSdk = () => require('@aws-sdk/client-s3');

  const createClient =
    deps.createClient ||
    (() => {
      const { S3Client } = loadSdk();
      return new S3Client({
        region: config.region,
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.accessKeySecret
        },
        endpoint: config.endpoint || undefined,
        forcePathStyle: !!config.forcePathStyle
      });
    });

  const presignPost =
    deps.createPresignedPost ||
    (async (client, params) => {
      const { createPresignedPost } = require('@aws-sdk/s3-presigned-post');
      return createPresignedPost(client, params);
    });

  const signGet =
    deps.getSignedUrl ||
    (async (client, command, options) => {
      const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
      return getSignedUrl(client, command, options);
    });

  const keyOf = filename => joinKey(config.baseDir, filename);

  const assumeRole =
    deps.assumeRole ||
    (async request => {
      const { STSClient, AssumeRoleCommand } = require('@aws-sdk/client-sts');
      const client = new STSClient({
        region: config.region,
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.accessKeySecret
        }
      });
      const result = await client.send(
        new AssumeRoleCommand({
          RoleArn: request.roleArn,
          RoleSessionName: request.roleSessionName,
          DurationSeconds: request.durationSeconds,
          Policy: request.policy
        })
      );
      return {
        accessKeyId: result.Credentials.AccessKeyId,
        accessKeySecret: result.Credentials.SecretAccessKey,
        securityToken: result.Credentials.SessionToken
      };
    });

  return {
    name: 's3',
    sdk: 's3',
    async issueToken({ filename, contentType, contentLength, contentMd5, expiresIn }) {
      const key = keyOf(filename);
      const contentMd5Base64 = hexMd5ToBase64(contentMd5);
      const signed = await presignPost(createClient(), {
        Bucket: config.bucket,
        Key: key,
        Expires: expiresIn,
        Fields: {
          'Content-Type': contentType,
          'Content-MD5': contentMd5Base64
        },
        Conditions: buildPolicyConditions({
          key,
          contentType,
          contentLength,
          contentMd5Base64
        })
      });
      return {
        sdk: 's3',
        upload: {
          url: signed.url,
          fields: signed.fields
        }
      };
    },
    async issueMultipart({ filename, contentType, expiresIn, partSize }) {
      if (!config.roleArn) {
        throw new BadRequest('分片上传需要配置 directUpload.s3.roleArn');
      }
      const key = keyOf(filename);
      const policy = {
        Version: '2012-10-17',
        Statement: [
          {
            Effect: 'Allow',
            Action: ['s3:PutObject', 's3:AbortMultipartUpload', 's3:ListMultipartUploadParts'],
            Resource: [`arn:aws:s3:::${config.bucket}/${key}`]
          }
        ]
      };
      const credentials = await assumeRole({
        roleArn: config.roleArn,
        roleSessionName: 'fm-direct-upload',
        durationSeconds: stsDuration(expiresIn),
        policy: JSON.stringify(policy)
      });
      return {
        sdk: 's3',
        upload: {
          region: config.region,
          bucket: config.bucket,
          endpoint: config.endpoint || undefined,
          forcePathStyle: !!config.forcePathStyle,
          key,
          partSize,
          mime: contentType,
          accessKeyId: credentials.accessKeyId,
          accessKeySecret: credentials.accessKeySecret,
          securityToken: credentials.securityToken
        }
      };
    },
    async statObject({ filename }) {
      const { HeadObjectCommand } = loadSdk();
      const result = await createClient().send(new HeadObjectCommand({ Bucket: config.bucket, Key: keyOf(filename) }));
      return {
        size: Number(result.ContentLength),
        contentType: result.ContentType || '',
        etag: result.ETag
      };
    },
    async deleteObject({ filename }) {
      const { DeleteObjectCommand } = loadSdk();
      await createClient().send(new DeleteObjectCommand({ Bucket: config.bucket, Key: keyOf(filename) }));
    },
    async uploadFile({ file, filename }) {
      const { PutObjectCommand } = loadSdk();
      await createClient().send(new PutObjectCommand({ Bucket: config.bucket, Key: keyOf(filename), Body: file }));
    },
    async uploadFileStream({ stream, filename }) {
      const { PutObjectCommand } = loadSdk();
      await createClient().send(new PutObjectCommand({ Bucket: config.bucket, Key: keyOf(filename), Body: stream }));
    },
    async getFileLink({ filename, expires }) {
      const { GetObjectCommand } = loadSdk();
      return signGet(createClient(), new GetObjectCommand({ Bucket: config.bucket, Key: keyOf(filename) }), {
        expiresIn: expires || 3600
      });
    },
    async downloadFile({ filename }) {
      const { GetObjectCommand } = loadSdk();
      const result = await createClient().send(new GetObjectCommand({ Bucket: config.bucket, Key: keyOf(filename) }));
      return Buffer.from(await result.Body.transformToByteArray());
    },
    async getFileStream({ filename }) {
      const { GetObjectCommand } = loadSdk();
      const result = await createClient().send(new GetObjectCommand({ Bucket: config.bucket, Key: keyOf(filename) }));
      return result.Body;
    }
  };
};

module.exports = createS3Plugin;
