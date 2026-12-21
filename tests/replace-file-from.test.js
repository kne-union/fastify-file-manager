const assert = require('node:assert/strict');
const createTestApp = require('./helper');

const prefix = '/api/v3/static';

const multipartUpload = async (app, { filename, content, query = '' }) => {
  const boundary = '----ReplaceFromBoundary';
  const payload = [
    `--${boundary}`,
    `Content-Disposition: form-data; name="file"; filename="${filename}"`,
    'Content-Type: text/plain',
    '',
    content,
    `--${boundary}--`,
    ''
  ].join('\r\n');
  const res = await app.inject({
    method: 'POST',
    url: `${prefix}/upload${query}`,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload
  });
  assert.equal(res.statusCode, 200);
  return res.json();
};

describe('replace-file-from：先上传再替换', () => {
  let app, services, close;

  beforeEach(async () => {
    const testApp = await createTestApp();
    app = testApp.app;
    services = testApp.services;
    close = testApp.close;
  });

  afterEach(async () => {
    await close();
  });

  it('用已上传文件覆盖原文件，id 不变，并清理临时记录与自动挂载节点', async () => {
    const original = await services.fileRecord.uploadToFileSystem({
      file: { filename: 'old.txt', mimetype: 'text/plain', encoding: 'utf-8', buffer: Buffer.from('old-content') }
    });
    const keepNode = await services.folder.attachRecord({ type: 'fs-keep', record: original });
    const source = await multipartUpload(app, { filename: 'new.txt', content: 'new-content' });
    assert.equal(source.folder.options.fileId, source.id);

    const res = await app.inject({
      method: 'POST',
      url: `${prefix}/replace-file-from`,
      payload: { id: original.id, sourceId: source.id }
    });
    assert.equal(res.statusCode, 200);
    const replaced = res.json();
    assert.equal(replaced.id, original.id);
    assert.equal(replaced.filename, 'new.txt');
    assert.equal(replaced.hash, source.hash);
    assert.equal(replaced.size, source.size);

    const blob = await services.fileRecord.getFileBlob({ id: original.id });
    assert.equal(blob.buffer.toString(), 'new-content');

    await assert.rejects(() => services.fileRecord.getFileInstance({ id: source.id }), { message: '文件不存在' });
    const rootTree = await services.folder.getTree({ type: 'admin-file-system' });
    assert.ok(!rootTree.some(item => item.options?.fileId === source.id));
    const keepTree = await services.folder.getTree({ type: 'fs-keep' });
    assert.ok(keepTree.some(item => item.id === keepNode.id && item.options?.fileId === original.id));
  });

  it('缺少参数时返回 400', async () => {
    const res = await app.inject({ method: 'POST', url: `${prefix}/replace-file-from`, payload: { id: 'x' } });
    assert.equal(res.statusCode, 400);
  });

  it('源文件不存在或与原文件相同时不修改原文件', async () => {
    const original = await services.fileRecord.uploadToFileSystem({
      file: { filename: 'keep.txt', mimetype: 'text/plain', encoding: 'utf-8', buffer: Buffer.from('keep') }
    });

    await assert.rejects(() => services.fileRecord.replaceByFile({ id: original.id, sourceId: 'not-exists' }), { message: '文件不存在' });
    await assert.rejects(() => services.fileRecord.replaceByFile({ id: original.id, sourceId: original.id }), {
      message: '替换文件不能与原文件相同'
    });

    const blob = await services.fileRecord.getFileBlob({ id: original.id });
    assert.equal(blob.buffer.toString(), 'keep');
    assert.equal(blob.filename, 'keep.txt');
  });
});

describe('folder.detachFile', () => {
  let services, close;

  beforeEach(async () => {
    const testApp = await createTestApp();
    services = testApp.services;
    close = testApp.close;
  });

  afterEach(async () => {
    await close();
  });

  it('只移除 linked 文件节点，跨业务域生效，非 linked 节点保留', async () => {
    const record = await services.fileRecord.uploadToFileSystem({
      file: { filename: 'a.txt', mimetype: 'text/plain', encoding: 'utf-8', buffer: Buffer.from('a') }
    });
    await services.folder.attachRecord({ type: 'fs-a', record });
    await services.folder.attachRecord({ type: 'fs-b', record });

    const owned = await services.folder.upload({
      type: 'fs-a',
      file: { filename: 'owned.txt', mimetype: 'text/plain', encoding: 'utf-8', buffer: Buffer.from('owned') }
    });

    assert.equal(await services.folder.detachFile({ fileId: record.id }), 2);
    assert.equal(await services.folder.detachFile({ fileId: owned.options.fileId }), 0);
    assert.equal(await services.folder.detachFile({}), 0);

    const treeA = await services.folder.getTree({ type: 'fs-a' });
    const treeB = await services.folder.getTree({ type: 'fs-b' });
    assert.ok(!treeA.some(item => item.options?.fileId === record.id));
    assert.equal(treeB.length, 0);
    assert.ok(treeA.some(item => item.options?.fileId === owned.options.fileId));
  });
});
