const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const createOssPlugin = require('../libs/storage/oss');
const createCosPlugin = require('../libs/storage/cos');
const { signCosPost } = require('../libs/storage/cos');
const createS3Plugin = require('../libs/storage/s3');
const { FORM_OVERHEAD } = require('../libs/storage/shared');

const contentMd5 = crypto.createHash('md5').update('hello').digest('hex');

describe('storage plugins', () => {
  it('oss policy locks key, content type, md5 and size range', async () => {
    let policy;
    const plugin = createOssPlugin(
      {
        region: 'oss-cn-hangzhou',
        accessKeyId: 'id',
        accessKeySecret: 'secret',
        bucket: 'bucket',
        baseDir: 'files'
      },
      {
        createClient: () => ({
          calculatePostSignature(value) {
            policy = value;
            return { OSSAccessKeyId: 'id', Signature: 'sig', policy: 'encoded' };
          }
        })
      }
    );
    const issued = await plugin.issueToken({
      filename: `${contentMd5}.txt`,
      contentType: 'text/plain',
      contentLength: 5,
      contentMd5,
      expiresIn: 60
    });
    assert.equal(issued.sdk, 'oss');
    assert.equal(issued.upload.url, 'https://bucket.oss-cn-hangzhou.aliyuncs.com');
    assert.equal(issued.upload.fields.key, `files/${contentMd5}.txt`);
    assert.equal(issued.upload.fields['Content-Type'], 'text/plain');
    assert.ok(policy.conditions.some(item => item[0] === 'eq' && item[1] === '$Content-Type' && item[2] === 'text/plain'));
    assert.ok(policy.conditions.some(item => item[0] === 'content-length-range' && item[1] === 5 && item[2] === 5 + FORM_OVERHEAD));
    assert.ok(policy.conditions.some(item => item[0] === 'eq' && item[1] === '$key' && item[2] === `files/${contentMd5}.txt`));
  });

  it('cos policy signature includes content type and size range', () => {
    const signed = signCosPost({
      secretId: 'sid',
      secretKey: 'skey',
      bucket: 'bucket-125000',
      key: `files/${contentMd5}.txt`,
      contentType: 'text/plain',
      contentLength: 5,
      expiresIn: 60,
      now: 1_700_000_000_000
    });
    const policy = JSON.parse(Buffer.from(signed.fields.policy, 'base64').toString());
    assert.equal(signed.fields['Content-Type'], 'text/plain');
    assert.equal(signed.fields['q-ak'], 'sid');
    assert.match(signed.fields['q-signature'], /^[a-f0-9]{40}$/);
    assert.ok(policy.conditions.some(item => Array.isArray(item) && item[0] === 'eq' && item[1] === '$Content-Type'));
    assert.ok(policy.conditions.some(item => Array.isArray(item) && item[0] === 'content-length-range' && item[1] === 5 && item[2] === 5 + FORM_OVERHEAD));
  });

  it('s3 presign receives content type, md5 and size range', async () => {
    let params;
    const plugin = createS3Plugin(
      {
        region: 'ap-southeast-1',
        accessKeyId: 'id',
        accessKeySecret: 'secret',
        bucket: 'bucket',
        baseDir: 'files'
      },
      {
        createClient: () => ({ send: async () => ({}) }),
        createPresignedPost: async (_client, input) => {
          params = input;
          return { url: 'https://s3.example/bucket', fields: { key: input.Key } };
        },
        getSignedUrl: async () => 'https://s3.example/get'
      }
    );
    const issued = await plugin.issueToken({
      filename: `${contentMd5}.txt`,
      contentType: 'text/plain',
      contentLength: 5,
      contentMd5,
      expiresIn: 60
    });
    assert.equal(issued.sdk, 's3');
    assert.equal(params.Key, `files/${contentMd5}.txt`);
    assert.equal(params.Fields['Content-Type'], 'text/plain');
    assert.ok(params.Conditions.some(item => item[0] === 'content-length-range' && item[1] === 5));
    assert.equal(issued.upload.fields.key, params.Key);
  });

  it('oss multipart credential is limited to the object key', async () => {
    let request;
    const plugin = createOssPlugin(
      {
        region: 'cn-hangzhou',
        accessKeyId: 'id',
        accessKeySecret: 'secret',
        bucket: 'bucket',
        baseDir: 'files',
        roleArn: 'acs:ram::1:role/upload'
      },
      {
        createClient: () => ({}),
        assumeRole: async input => {
          request = input;
          return { accessKeyId: 'tmp-id', accessKeySecret: 'tmp-secret', securityToken: 'token' };
        }
      }
    );
    const issued = await plugin.issueMultipart({
      filename: `${contentMd5}.txt`,
      contentType: 'text/plain',
      expiresIn: 900,
      partSize: 8 * 1024 * 1024
    });
    const policy = JSON.parse(request.policy);
    assert.equal(issued.upload.region, 'oss-cn-hangzhou');
    assert.equal(issued.upload.key, `files/${contentMd5}.txt`);
    assert.equal(issued.upload.securityToken, 'token');
    assert.equal(issued.upload.partSize, 8 * 1024 * 1024);
    assert.equal(issued.upload.mime, 'text/plain');
    assert.ok(policy.Statement[0].Action.includes('oss:UploadPart'));
    assert.equal(policy.Statement[0].Resource[0], `acs:oss:*:*:bucket/files/${contentMd5}.txt`);
  });

  it('cos multipart policy allows slice actions on the object', async () => {
    let request;
    const plugin = createCosPlugin(
      {
        region: 'ap-guangzhou',
        accessKeyId: 'id',
        accessKeySecret: 'secret',
        bucket: 'bucket-1250000000'
      },
      {
        createClient: () => ({}),
        assumeRole: async input => {
          request = input;
          return { accessKeyId: 'tmp-id', accessKeySecret: 'tmp-secret', securityToken: 'token' };
        }
      }
    );
    const issued = await plugin.issueMultipart({
      filename: `${contentMd5}.txt`,
      contentType: 'text/plain',
      expiresIn: 900,
      partSize: 8 * 1024 * 1024
    });
    assert.equal(issued.upload.key, `${contentMd5}.txt`);
    assert.equal(issued.upload.securityToken, 'token');
    assert.ok(request.policy.statement.some(item => item.action === 'name/cos:UploadPart'));
    assert.match(request.policy.statement[0].resource, new RegExp(`${contentMd5}\\.txt`));
  });

  it('s3 multipart credential is limited to the object key', async () => {
    let request;
    const plugin = createS3Plugin(
      {
        region: 'ap-southeast-1',
        accessKeyId: 'id',
        accessKeySecret: 'secret',
        bucket: 'bucket',
        baseDir: 'files',
        roleArn: 'arn:aws:iam::1:role/upload',
        endpoint: 'https://s3.example',
        forcePathStyle: true
      },
      {
        createClient: () => ({ send: async () => ({}) }),
        createPresignedPost: async () => ({ url: '', fields: {} }),
        getSignedUrl: async () => '',
        assumeRole: async input => {
          request = input;
          return { accessKeyId: 'tmp-id', accessKeySecret: 'tmp-secret', securityToken: 'token' };
        }
      }
    );
    const issued = await plugin.issueMultipart({
      filename: `${contentMd5}.txt`,
      contentType: 'text/plain',
      expiresIn: 900,
      partSize: 8 * 1024 * 1024
    });
    const policy = JSON.parse(request.policy);
    assert.equal(issued.upload.key, `files/${contentMd5}.txt`);
    assert.equal(issued.upload.endpoint, 'https://s3.example');
    assert.equal(issued.upload.forcePathStyle, true);
    assert.equal(policy.Statement[0].Resource[0], `arn:aws:s3:::bucket/files/${contentMd5}.txt`);
    assert.ok(policy.Statement[0].Action.includes('s3:AbortMultipartUpload'));
  });

  it('createCosPlugin can be constructed with an injected client', () => {
    const plugin = createCosPlugin(
      { region: 'ap-guangzhou', accessKeyId: 'id', accessKeySecret: 'secret', bucket: 'b' },
      { createClient: () => ({}) }
    );
    assert.equal(plugin.sdk, 'cos');
  });
});
