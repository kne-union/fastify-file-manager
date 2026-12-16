const FORM_OVERHEAD = 64 * 1024;
const MIN_PART_SIZE = 5 * 1024 * 1024;
const DEFAULT_PART_SIZE = 8 * 1024 * 1024;
const DEFAULT_MULTIPART_THRESHOLD = 100 * 1024 * 1024;

const normalizeMultipartOptions = directUpload => {
  let partSize = Math.floor(Number(directUpload.partSize));
  if (!(partSize >= MIN_PART_SIZE)) {
    partSize = DEFAULT_PART_SIZE;
  }
  let multipartThreshold = Math.floor(Number(directUpload.multipartThreshold));
  if (!(multipartThreshold > 0)) {
    multipartThreshold = DEFAULT_MULTIPART_THRESHOLD;
  }
  if (multipartThreshold < partSize) {
    multipartThreshold = partSize;
  }
  return { partSize, multipartThreshold };
};

const stsDuration = expiresIn => Math.min(3600, Math.max(900, Math.floor(Number(expiresIn) || 900)));

const joinKey = (baseDir, filename) => {
  const base = String(baseDir || '').replace(/^\/+|\/+$/g, '');
  const name = String(filename || '').replace(/^\/+/, '');
  return base ? `${base}/${name}` : name;
};

const hexMd5ToBase64 = hex => Buffer.from(String(hex), 'hex').toString('base64');

const normalizeEtag = etag =>
  String(etag || '')
    .replace(/^W\//i, '')
    .replace(/"/g, '')
    .trim()
    .toLowerCase();

const normalizeContentType = value =>
  String(value || '')
    .split(';')[0]
    .trim()
    .toLowerCase();

// PostObject 的 content-length-range 限制的是整个 multipart 请求体，不是文件本身。
// 上界留出表单开销；对象的精确大小在 complete 时用 HEAD 核对。
const buildPolicyConditions = ({ key, contentType, contentLength, contentMd5Base64 }) => {
  const conditions = [
    ['eq', '$key', key],
    ['eq', '$Content-Type', contentType],
    ['content-length-range', contentLength, contentLength + FORM_OVERHEAD]
  ];
  if (contentMd5Base64) {
    conditions.push(['eq', '$Content-MD5', contentMd5Base64]);
  }
  return conditions;
};

const resolveRemoteRead = (options = {}) => {
  const adapter = typeof options.ossAdapter === 'function' ? options.ossAdapter() || {} : {};
  const plugin = options.directUpload?.plugin;
  const pick = name => {
    if (typeof adapter[name] === 'function') {
      return adapter[name].bind(adapter);
    }
    if (plugin && typeof plugin[name] === 'function') {
      return plugin[name].bind(plugin);
    }
    return null;
  };
  return {
    getFileLink: pick('getFileLink'),
    downloadFile: pick('downloadFile'),
    getFileStream: pick('getFileStream')
  };
};

module.exports = {
  FORM_OVERHEAD,
  MIN_PART_SIZE,
  DEFAULT_PART_SIZE,
  DEFAULT_MULTIPART_THRESHOLD,
  normalizeMultipartOptions,
  stsDuration,
  joinKey,
  hexMd5ToBase64,
  normalizeEtag,
  normalizeContentType,
  buildPolicyConditions,
  resolveRemoteRead
};
