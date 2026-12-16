const fp = require('fastify-plugin');
const path = require('node:path');
const crypto = require('node:crypto');
const { BadRequest, Unauthorized, ServiceUnavailable } = require('http-errors');
const { normalizeEtag, normalizeContentType } = require('../storage/shared');

const KIND = 'fm-direct-upload';
const ACTION = 'direct-upload';
const MAX_INT = 2147483647;
const MD5_RE = /^[a-f0-9]{32}$/i;

const sanitizeFilename = filename => String(filename).replace(/[\\/:*?"<>|\0]/g, '_');

const asList = value => (Array.isArray(value) ? value : []).map(item => String(item).trim().toLowerCase()).filter(Boolean);

module.exports = fp(async (fastify, fastifyOptions) => {
  const { models, services } = fastify.fileManager;
  const directUpload = fastifyOptions.directUpload || {};
  const plugin = directUpload.plugin;

  if (!plugin || typeof plugin.issueToken !== 'function' || typeof plugin.statObject !== 'function') {
    services.directUpload = { enabled: () => false };
    return;
  }

  const backend = () => {
    const resolved = services.uploadShorten?.resolveBackend?.();
    if (!resolved) {
      throw new ServiceUnavailable('直传票据后端未启用');
    }
    return resolved;
  };

  const limits = () => ({
    maxBytes: Number(directUpload.maxBytes) > 0 ? Number(directUpload.maxBytes) : 500 * 1024 * 1024,
    allowedMimeTypes: asList(directUpload.allowedMimeTypes),
    allowedExtensions: asList(directUpload.allowedExtensions).map(item => (item.startsWith('.') ? item : `.${item}`))
  });

  const assertDeclaration = body => {
    const rule = limits();
    const filename = sanitizeFilename(body.filename || '');
    if (!filename.trim()) {
      throw new BadRequest('filename 不能为空');
    }
    const extension = path.extname(filename);
    const size = Number(body.size);
    if (!Number.isInteger(size) || size <= 0) {
      throw new BadRequest('size 无效');
    }
    if (size > MAX_INT) {
      throw new BadRequest('size 超过 2GB');
    }
    if (size > rule.maxBytes) {
      throw new BadRequest(`文件大小超过限制（${rule.maxBytes}）`);
    }
    const mimetype = normalizeContentType(body.mimetype);
    if (!mimetype) {
      throw new BadRequest('mimetype 不能为空');
    }
    if (rule.allowedMimeTypes.length > 0 && !rule.allowedMimeTypes.includes(mimetype)) {
      throw new BadRequest('文件类型不允许');
    }
    if (rule.allowedExtensions.length > 0 && !rule.allowedExtensions.includes(extension.toLowerCase())) {
      throw new BadRequest('文件扩展名不允许');
    }
    const contentMd5 = String(body.contentMd5 || '')
      .trim()
      .toLowerCase();
    if (!MD5_RE.test(contentMd5)) {
      throw new BadRequest('contentMd5 无效');
    }
    return { filename, extension, size, mimetype, contentMd5 };
  };

  const decodeTicket = async ticket => {
    let raw;
    try {
      raw = await backend().decode(ticket);
    } catch (error) {
      throw new Unauthorized('直传票据无效或已过期');
    }
    let payload;
    try {
      payload = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (error) {
      throw new Unauthorized('直传票据载荷无效');
    }
    if (!payload || payload.k !== KIND || payload.action !== ACTION) {
      throw new Unauthorized('直传票据与当前接口不匹配');
    }
    return payload;
  };

  const prepare = async (body = {}) => {
    const declared = assertDeclaration(body);
    const requestedTtl = Number(directUpload.expiresIn) > 0 ? Math.floor(Number(directUpload.expiresIn)) : 900;
    const useMultipart = declared.size > Number(directUpload.multipartThreshold);
    const expiresIn = useMultipart ? Math.min(3600, Math.max(requestedTtl, 900)) : requestedTtl;
    const expiresAt = Date.now() + expiresIn * 1000;
    const objectFilename = `${declared.contentMd5}${declared.extension}`;
    const namespace = body.namespace || fastifyOptions.namespace;
    const mountPath = body.path !== undefined && body.path !== null ? String(body.path) : '';
    const type = body.type || fastifyOptions.defaultFolderType || 'admin-file-system';
    const language = body.language != null && body.language !== '' ? String(body.language) : undefined;
    let issued;
    if (useMultipart) {
      if (typeof plugin.issueMultipart !== 'function') {
        throw new BadRequest('当前存储不支持分片上传');
      }
      issued = await plugin.issueMultipart({
        filename: objectFilename,
        contentType: declared.mimetype,
        contentLength: declared.size,
        contentMd5: declared.contentMd5,
        expiresIn,
        partSize: Math.floor(Number(directUpload.partSize))
      });
    } else {
      issued = await plugin.issueToken({
        filename: objectFilename,
        contentType: declared.mimetype,
        contentLength: declared.size,
        contentMd5: declared.contentMd5,
        expiresIn
      });
    }
    const payload = {
      k: KIND,
      action: ACTION,
      jti: crypto.randomUUID(),
      filename: declared.filename,
      mimetype: declared.mimetype,
      size: declared.size,
      contentMd5: declared.contentMd5,
      namespace,
      path: mountPath,
      type,
      objectFilename,
      multipart: useMultipart
    };
    if (language) {
      payload.language = language;
    }
    const ticket = await backend().sign(JSON.stringify(payload), expiresAt);
    return {
      ticket,
      expiresAt,
      sdk: issued.sdk,
      mode: useMultipart ? 'multipart' : 'post',
      upload: issued.upload
    };
  };

  const complete = async ({ ticket } = {}) => {
    if (!ticket) {
      throw new BadRequest('ticket 不能为空');
    }
    const payload = await decodeTicket(String(ticket));
    let stat;
    try {
      stat = await plugin.statObject({ filename: payload.objectFilename });
    } catch (error) {
      throw new BadRequest('文件尚未上传完成');
    }
    const etag = normalizeEtag(stat.etag);
    const etagMatched = payload.multipart ? /-[1-9]\d*$/.test(etag) : etag === payload.contentMd5;
    const matched = Number(stat.size) === Number(payload.size) && normalizeContentType(stat.contentType) === payload.mimetype && etagMatched;
    if (!matched) {
      await plugin.deleteObject({ filename: payload.objectFilename }).catch(() => {});
      throw new BadRequest('上传内容与签发时不一致');
    }
    await backend().remove(String(ticket));
    const record = await models.fileRecord.create({
      filename: payload.filename,
      namespace: payload.namespace || fastifyOptions.namespace,
      encoding: 'binary',
      mimetype: payload.mimetype,
      hash: payload.contentMd5,
      size: payload.size,
      storageType: 'oss',
      options: {}
    });
    return {
      record: Object.assign({}, record.get({ plain: true }), { id: record.uuid }),
      mount: {
        path: payload.path != null ? String(payload.path) : '',
        type: payload.type,
        language: payload.language
      }
    };
  };

  services.directUpload = {
    enabled: () => true,
    prepare,
    complete
  };
});
