const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const createTestApp = require('./helper');

const createFakePlugin = () => {
  const objects = new Map();
  const calls = [];
  return {
    objects,
    calls,
    async issueToken({ filename, contentType, contentLength, contentMd5 }) {
      calls.push({ filename, contentType, contentLength, contentMd5 });
      return {
        sdk: 'oss',
        upload: {
          url: 'https://bucket.example/upload',
          fields: {
            key: filename,
            'Content-Type': contentType,
            policy: 'signed-policy'
          }
        }
      };
    },
    async statObject({ filename }) {
      if (!objects.has(filename)) {
        throw new Error('missing');
      }
      return objects.get(filename);
    },
    async deleteObject({ filename }) {
      objects.delete(filename);
    },
    async getFileLink({ filename }) {
      return `https://oss.test/${filename}`;
    }
  };
};

const prepareBody = (overrides = {}) =>
  Object.assign(
    {
      filename: 'hello.txt',
      mimetype: 'text/plain',
      size: 5,
      contentMd5: crypto.createHash('md5').update('hello').digest('hex')
    },
    overrides
  );

describe('direct upload', () => {
  it('does not register routes without a plugin', async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-direct/prepare',
        payload: prepareBody()
      });
      assert.equal(response.statusCode, 404);
    } finally {
      await close();
    }
  });

  it('rejects size and type before issuing a token', async () => {
    const plugin = createFakePlugin();
    const { app, close } = await createTestApp({
      directUpload: {
        plugin,
        maxBytes: 10,
        allowedMimeTypes: ['text/plain'],
        allowedExtensions: ['.txt']
      }
    });
    try {
      const tooBig = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-direct/prepare',
        payload: prepareBody({ size: 11 })
      });
      assert.equal(tooBig.statusCode, 400);
      assert.match(tooBig.json().message, /文件大小超过限制/);

      const badType = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-direct/prepare',
        payload: prepareBody({ mimetype: 'image/png' })
      });
      assert.equal(badType.statusCode, 400);
      assert.match(badType.json().message, /文件类型不允许/);

      const badExt = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-direct/prepare',
        payload: prepareBody({ filename: 'hello.png' })
      });
      assert.equal(badExt.statusCode, 400);
      assert.match(badExt.json().message, /文件扩展名不允许/);
      assert.equal(plugin.calls.length, 0);
    } finally {
      await close();
    }
  });

  it('issues sdk token, confirms the object, and mounts the file', async () => {
    const plugin = createFakePlugin();
    const { app, services, close } = await createTestApp({
      directUpload: { plugin }
    });
    try {
      const body = prepareBody({ path: 'inbox', filename: 'Hello.TXT' });
      const prepared = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-direct/prepare',
        payload: body
      });
      assert.equal(prepared.statusCode, 200);
      const issued = prepared.json();
      assert.equal(issued.sdk, 'oss');
      assert.equal(issued.upload.fields['Content-Type'], 'text/plain');
      assert.equal(issued.upload.fields.key, `${body.contentMd5}.TXT`);
      assert.equal(plugin.calls[0].contentLength, 5);

      const missing = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-direct/complete',
        payload: { ticket: issued.ticket }
      });
      assert.equal(missing.statusCode, 400);

      plugin.objects.set(issued.upload.fields.key, {
        size: 5,
        contentType: 'text/plain',
        etag: `"${body.contentMd5.toUpperCase()}"`
      });
      const completed = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-direct/complete',
        payload: { ticket: issued.ticket }
      });
      assert.equal(completed.statusCode, 200);
      const record = completed.json();
      assert.equal(record.storageType, 'oss');
      assert.equal(record.hash, body.contentMd5);
      assert.equal(record.filename, 'Hello.TXT');
      assert.equal(record.folder.name, 'Hello.TXT');
      assert.equal(record.folder.options.kind, 'file');

      const url = await services.fileRecord.getFileUrl({ id: record.id });
      assert.equal(url, `https://oss.test/${body.contentMd5}.TXT`);

      const again = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-direct/complete',
        payload: { ticket: issued.ticket }
      });
      assert.equal(again.statusCode, 401);
    } finally {
      await close();
    }
  });

  it('deletes the object when size or etag does not match', async () => {
    const plugin = createFakePlugin();
    const { app, models, close } = await createTestApp({
      directUpload: { plugin }
    });
    try {
      const body = prepareBody();
      const prepared = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-direct/prepare',
        payload: body
      });
      const issued = prepared.json();
      plugin.objects.set(issued.upload.fields.key, {
        size: 4,
        contentType: 'text/plain',
        etag: body.contentMd5
      });
      const completed = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-direct/complete',
        payload: { ticket: issued.ticket }
      });
      assert.equal(completed.statusCode, 400);
      assert.match(completed.json().message, /不一致/);
      assert.equal(plugin.objects.has(issued.upload.fields.key), false);
      assert.equal(await models.fileRecord.count(), 0);
    } finally {
      await close();
    }
  });

  it('uses multipart credentials when the file is larger than the threshold', async () => {
    const plugin = createFakePlugin();
    plugin.issueMultipart = async ({ filename, contentType, contentLength, partSize }) => {
      plugin.calls.push({ multipart: true, filename, contentType, contentLength, partSize });
      return {
        sdk: 'oss',
        upload: {
          key: filename,
          partSize,
          mime: contentType,
          securityToken: 'token'
        }
      };
    };
    const threshold = 8 * 1024 * 1024;
    const { app, close } = await createTestApp({
      directUpload: { plugin, multipartThreshold: threshold }
    });
    try {
      const body = prepareBody({ size: threshold + 1 });
      const prepared = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-direct/prepare',
        payload: body
      });
      assert.equal(prepared.statusCode, 200);
      const issued = prepared.json();
      assert.equal(issued.mode, 'multipart');
      assert.equal(issued.upload.key, `${body.contentMd5}.txt`);
      assert.equal(issued.upload.partSize, threshold);
      assert.equal(plugin.calls.filter(item => item.multipart).length, 1);

      plugin.objects.set(issued.upload.key, {
        size: body.size,
        contentType: 'text/plain',
        etag: '"abc-2"'
      });
      const completed = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-direct/complete',
        payload: { ticket: issued.ticket }
      });
      assert.equal(completed.statusCode, 200);

      const again = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-direct/prepare',
        payload: body
      });
      const wrong = again.json();
      plugin.objects.set(wrong.upload.key, {
        size: body.size,
        contentType: 'text/plain',
        etag: body.contentMd5
      });
      const rejected = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-direct/complete',
        payload: { ticket: wrong.ticket }
      });
      assert.equal(rejected.statusCode, 400);
      assert.equal(plugin.objects.has(wrong.upload.key), false);
    } finally {
      await close();
    }
  });

  it('rejects a large file when the plugin cannot multipart', async () => {
    const plugin = createFakePlugin();
    const threshold = 8 * 1024 * 1024;
    const { app, close } = await createTestApp({
      directUpload: { plugin, multipartThreshold: threshold }
    });
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-direct/prepare',
        payload: prepareBody({ size: threshold + 1 })
      });
      assert.equal(response.statusCode, 400);
      assert.match(response.json().message, /不支持分片上传/);
      assert.equal(plugin.calls.length, 0);
    } finally {
      await close();
    }
  });
});
