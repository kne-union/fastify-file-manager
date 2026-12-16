const { BadRequest } = require('http-errors');
const { joinKey, hexMd5ToBase64, buildPolicyConditions, stsDuration } = require('./shared');

const ossHostRegion = region => {
  const value = String(region || '').trim();
  return value.startsWith('oss-') ? value : `oss-${value}`;
};

const createOssPlugin = (config, deps = {}) => {
  if (!deps.createClient) {
    require('ali-oss');
  }

  const createClient =
    deps.createClient ||
    (() => {
      const OSS = require('ali-oss');
      return new OSS({
        region: config.region,
        accessKeyId: config.accessKeyId,
        accessKeySecret: config.accessKeySecret,
        bucket: config.bucket,
        secure: true
      });
    });

  const keyOf = filename => joinKey(config.baseDir, filename);

  const assumeRole =
    deps.assumeRole ||
    (async request => {
      const { Config } = require('@alicloud/openapi-core/dist/utils');
      const STS = require('@alicloud/sts20150401');
      const client = new STS.default(
        new Config({
          accessKeyId: config.accessKeyId,
          accessKeySecret: config.accessKeySecret,
          endpoint: 'sts.aliyuncs.com'
        })
      );
      const response = await client.assumeRole(
        new STS.AssumeRoleRequest({
          roleArn: request.roleArn,
          roleSessionName: request.roleSessionName,
          durationSeconds: request.durationSeconds,
          policy: request.policy
        })
      );
      const credentials = response.body.credentials;
      return {
        accessKeyId: credentials.accessKeyId,
        accessKeySecret: credentials.accessKeySecret,
        securityToken: credentials.securityToken
      };
    });

  const headersOf = result => result?.res?.headers || result?.headers || {};

  return {
    name: 'oss',
    sdk: 'oss',
    async issueToken({ filename, contentType, contentLength, contentMd5, expiresIn }) {
      const key = keyOf(filename);
      const contentMd5Base64 = hexMd5ToBase64(contentMd5);
      const conditions = buildPolicyConditions({
        key,
        contentType,
        contentLength,
        contentMd5Base64
      });
      conditions.push(['eq', '$success_action_status', '200']);
      const policy = {
        expiration: new Date(Date.now() + expiresIn * 1000).toISOString(),
        conditions
      };
      const signed = createClient().calculatePostSignature(policy);
      return {
        sdk: 'oss',
        upload: {
          url: `https://${config.bucket}.${ossHostRegion(config.region)}.aliyuncs.com`,
          fields: Object.assign({}, signed, {
            key,
            'Content-Type': contentType,
            'Content-MD5': contentMd5Base64,
            success_action_status: '200'
          })
        }
      };
    },
    async issueMultipart({ filename, contentType, expiresIn, partSize }) {
      if (!config.roleArn) {
        throw new BadRequest('分片上传需要配置 directUpload.oss.roleArn');
      }
      const key = keyOf(filename);
      const policy = {
        Version: '1',
        Statement: [
          {
            Effect: 'Allow',
            Action: ['oss:InitiateMultipartUpload', 'oss:UploadPart', 'oss:CompleteMultipartUpload', 'oss:AbortMultipartUpload', 'oss:ListParts'],
            Resource: [`acs:oss:*:*:${config.bucket}/${key}`]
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
        sdk: 'oss',
        upload: {
          region: ossHostRegion(config.region),
          bucket: config.bucket,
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
      const result = await createClient().head(keyOf(filename));
      const headers = headersOf(result);
      return {
        size: Number(headers['content-length']),
        contentType: headers['content-type'] || '',
        etag: headers.etag
      };
    },
    async deleteObject({ filename }) {
      await createClient().delete(keyOf(filename));
    },
    async uploadFile({ file, filename }) {
      await createClient().put(keyOf(filename), file);
    },
    async uploadFileStream({ stream, filename }) {
      await createClient().putStream(keyOf(filename), stream);
    },
    getFileLink({ filename, expires }) {
      return createClient().signatureUrl(keyOf(filename), { expires: expires || 3600 });
    },
    async downloadFile({ filename }) {
      const result = await createClient().get(keyOf(filename));
      return result.content;
    },
    async getFileStream({ filename }) {
      const result = await createClient().getStream(keyOf(filename));
      return result.stream;
    }
  };
};

module.exports = createOssPlugin;
