const crypto = require('node:crypto');
const { PassThrough } = require('node:stream');
const { BadRequest } = require('http-errors');
const { joinKey, FORM_OVERHEAD, stsDuration } = require('./shared');

const cosCall = (client, method, params) =>
  new Promise((resolve, reject) => {
    client[method](params, (err, data) => (err ? reject(err) : resolve(data)));
  });

const signCosPost = ({ secretId, secretKey, bucket, key, contentType, contentLength, expiresIn, now = Date.now() }) => {
  const start = Math.floor(now / 1000);
  const end = start + expiresIn;
  const keyTime = `${start};${end}`;
  const policyObj = {
    expiration: new Date(end * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    conditions: [
      { 'q-sign-algorithm': 'sha1' },
      { 'q-ak': secretId },
      { 'q-sign-time': keyTime },
      { bucket },
      { key },
      ['eq', '$Content-Type', contentType],
      ['content-length-range', contentLength, contentLength + FORM_OVERHEAD]
    ]
  };
  const policy = Buffer.from(JSON.stringify(policyObj)).toString('base64');
  const signKey = crypto.createHmac('sha1', secretKey).update(keyTime).digest('hex');
  const stringToSign = crypto.createHash('sha1').update(policy).digest('hex');
  const signature = crypto.createHmac('sha1', signKey).update(stringToSign).digest('hex');
  return {
    policy,
    fields: {
      key,
      policy,
      'q-sign-algorithm': 'sha1',
      'q-ak': secretId,
      'q-key-time': keyTime,
      'q-signature': signature,
      'Content-Type': contentType
    }
  };
};

const createCosPlugin = (config, deps = {}) => {
  if (!deps.createClient) {
    require('cos-nodejs-sdk-v5');
  }

  const createClient =
    deps.createClient ||
    (() => {
      const COS = require('cos-nodejs-sdk-v5');
      return new COS({
        SecretId: config.accessKeyId,
        SecretKey: config.accessKeySecret,
        Protocol: 'https:'
      });
    });

  const keyOf = filename => joinKey(config.baseDir, filename);

  const assumeRole =
    deps.assumeRole ||
    (async request => {
      const STS = require('qcloud-cos-sts');
      const data = await STS.getCredential({
        secretId: config.accessKeyId,
        secretKey: config.accessKeySecret,
        region: config.region,
        durationSeconds: request.durationSeconds,
        policy: request.policy
      });
      return {
        accessKeyId: data.credentials.tmpSecretId,
        accessKeySecret: data.credentials.tmpSecretKey,
        securityToken: data.credentials.sessionToken
      };
    });
  const location = filename => ({
    Bucket: config.bucket,
    Region: config.region,
    Key: keyOf(filename)
  });

  return {
    name: 'cos',
    sdk: 'cos',
    async issueToken({ filename, contentType, contentLength, contentMd5, expiresIn }) {
      const key = keyOf(filename);
      const signed = signCosPost({
        secretId: config.accessKeyId,
        secretKey: config.accessKeySecret,
        bucket: config.bucket,
        key,
        contentType,
        contentLength,
        expiresIn
      });
      return {
        sdk: 'cos',
        upload: {
          url: `https://${config.bucket}.cos.${config.region}.myqcloud.com`,
          fields: signed.fields
        }
      };
    },
    async issueMultipart({ filename, contentType, expiresIn, partSize }) {
      if (!/-\d+$/.test(String(config.bucket || ''))) {
        throw new BadRequest('分片上传需要 COS bucket 以 APPID 结尾，例如 example-1250000000');
      }
      const key = keyOf(filename);
      const STS = require('qcloud-cos-sts');
      const actions = ['name/cos:InitiateMultipartUpload', 'name/cos:ListParts', 'name/cos:UploadPart', 'name/cos:CompleteMultipartUpload', 'name/cos:AbortMultipartUpload'];
      const credentials = await assumeRole({
        durationSeconds: stsDuration(expiresIn),
        policy: STS.getPolicy(
          actions.map(action => ({
            action,
            bucket: config.bucket,
            region: config.region,
            prefix: key
          }))
        )
      });
      return {
        sdk: 'cos',
        upload: {
          region: config.region,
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
      const data = await cosCall(createClient(), 'headObject', Object.assign({ Headers: {} }, location(filename)));
      const headers = data.headers || {};
      return {
        size: Number(headers['content-length']),
        contentType: headers['content-type'] || '',
        etag: data.ETag || headers.etag
      };
    },
    async deleteObject({ filename }) {
      await cosCall(createClient(), 'deleteObject', location(filename));
    },
    async uploadFile({ file, filename }) {
      await cosCall(createClient(), 'putObject', Object.assign({ Body: file }, location(filename)));
    },
    async uploadFileStream({ stream, filename }) {
      await cosCall(createClient(), 'putObject', Object.assign({ Body: stream }, location(filename)));
    },
    async getFileLink({ filename, expires }) {
      const data = await cosCall(
        createClient(),
        'getObjectUrl',
        Object.assign({ Sign: true, Expires: expires || 3600, Method: 'GET' }, location(filename))
      );
      return data.Url;
    },
    async downloadFile({ filename }) {
      const data = await cosCall(createClient(), 'getObject', location(filename));
      return data.Body;
    },
    getFileStream({ filename }) {
      const stream = new PassThrough();
      createClient().getObject(Object.assign({ Output: stream }, location(filename)), err => {
        if (err) {
          stream.destroy(err);
        }
      });
      return stream;
    }
  };
};

module.exports = createCosPlugin;
module.exports.signCosPost = signCosPost;
