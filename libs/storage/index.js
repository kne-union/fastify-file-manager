const createOssPlugin = require('./oss');
const createCosPlugin = require('./cos');
const createS3Plugin = require('./s3');

const creators = {
  oss: createOssPlugin,
  cos: createCosPlugin,
  s3: createS3Plugin
};

const createStoragePlugin = (provider, config, deps) => {
  const create = creators[provider];
  if (!create) {
    throw new Error(`不支持的 directUpload.provider: ${provider}`);
  }
  if (!config || typeof config !== 'object') {
    throw new Error(`directUpload.${provider} 配置缺失`);
  }
  return create(config, deps);
};

module.exports = {
  createStoragePlugin,
  createOssPlugin,
  createCosPlugin,
  createS3Plugin
};
