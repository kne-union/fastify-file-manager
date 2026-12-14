const fp = require('fastify-plugin');
const crypto = require('node:crypto');
const { Unauthorized, Forbidden, BadRequest, ServiceUnavailable } = require('http-errors');

const KIND = 'fm-upload';
const ACTION = 'upload';

const asHooks = value => {
  if (!value) {
    return [];
  }
  return (Array.isArray(value) ? value : [value]).filter(fn => typeof fn === 'function');
};

const resolveBackend = (fastify, uploadShorten = {}) => {
  if (typeof uploadShorten.sign === 'function' && typeof uploadShorten.decode === 'function') {
    return {
      sign: uploadShorten.sign,
      decode: uploadShorten.decode,
      remove: typeof uploadShorten.remove === 'function' ? uploadShorten.remove : async () => {}
    };
  }
  const name = uploadShorten.shortenName || 'shorten';
  if (fastify.hasDecorator(name) && fastify[name]?.services?.sign && fastify[name]?.services?.decode) {
    const services = fastify[name].services;
    return {
      sign: (target, expires) => services.sign(target, expires),
      decode: code => services.decode(code),
      remove: typeof services.remove === 'function' ? code => services.remove(code) : async () => {}
    };
  }
  return null;
};

const isFeatureEnabled = (uploadShorten = {}, backend) => {
  const enabled = uploadShorten.enabled ?? 'auto';
  if (enabled === false) {
    return false;
  }
  if (enabled === true) {
    return true;
  }
  return !!backend;
};

module.exports = fp(async (fastify, fastifyOptions) => {
  const { services } = fastify.fileManager;
  const uploadShorten = Object.assign(
    {
      enabled: 'auto',
      shortenName: 'shorten',
      headerName: 'x-upload-shorten',
      queryName: 'shorten',
      ttlMs: 15 * 60 * 1000,
      once: true,
      issueAuthenticate: null
    },
    fastifyOptions.uploadShorten || {}
  );

  const backend = resolveBackend(fastify, uploadShorten);
  if (uploadShorten.enabled === true && !backend) {
    throw new Error(
      'uploadShorten.enabled=true 但未找到签发后端：请先注册 fastify.shorten（或 options.uploadShorten.shortenName），或传入自定义 sign/decode/remove'
    );
  }

  const enabled = isFeatureEnabled(uploadShorten, backend);
  const headerName = String(uploadShorten.headerName || 'x-upload-shorten').toLowerCase();
  const queryName = String(uploadShorten.queryName || 'shorten');

  const pickShorten = request => {
    const fromHeader = request.headers?.[headerName];
    if (fromHeader != null && String(fromHeader).trim()) {
      return String(fromHeader).trim();
    }
    const fromQuery = request.query?.[queryName];
    if (fromQuery != null && String(fromQuery).trim()) {
      return String(fromQuery).trim();
    }
    return '';
  };

  const runHooks = async (hooks, request, reply) => {
    for (const hook of asHooks(hooks)) {
      await hook(request, reply);
    }
  };

  const issue = async (body = {}) => {
    if (!enabled || !backend) {
      throw new ServiceUnavailable('上传短码未启用：请注册 @kne/fastify-shorten 或配置 uploadShorten.sign/decode');
    }
    const ttlMs =
      body.expiresIn != null && Number(body.expiresIn) > 0
        ? Math.floor(Number(body.expiresIn) * 1000)
        : uploadShorten.ttlMs;
    const expiresAt = Date.now() + ttlMs;
    const once = body.once != null ? !!body.once : uploadShorten.once !== false;
    const payload = {
      k: KIND,
      action: ACTION,
      jti: crypto.randomUUID(),
      once
    };
    if (body.namespace != null && body.namespace !== '') {
      payload.namespace = String(body.namespace);
    }
    if (body.path != null) {
      payload.path = String(body.path);
    }
    if (body.type != null && body.type !== '') {
      payload.type = String(body.type);
    }
    if (body.maxBytes != null && Number(body.maxBytes) > 0) {
      payload.maxBytes = Math.floor(Number(body.maxBytes));
    }
    const shorten = await backend.sign(JSON.stringify(payload), expiresAt);
    return {
      shorten,
      headerName,
      queryName,
      expiresAt,
      action: ACTION,
      once
    };
  };

  const decodePayload = async code => {
    let raw;
    try {
      raw = await backend.decode(code);
    } catch (e) {
      throw new Unauthorized('上传短码无效或已过期');
    }
    let payload;
    try {
      payload = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (e) {
      throw new Unauthorized('上传短码载荷无效');
    }
    if (!payload || payload.k !== KIND || payload.action !== ACTION) {
      throw new Forbidden('上传短码与当前接口不匹配');
    }
    return payload;
  };

  const assertBindings = ({ payload, namespace, path, type, size }) => {
    if (!payload) {
      return;
    }
    if (payload.namespace != null && String(namespace || '') !== String(payload.namespace)) {
      throw new Forbidden('上传短码绑定的 namespace 与请求不一致');
    }
    if (payload.path != null && String(path ?? '') !== String(payload.path)) {
      throw new Forbidden('上传短码绑定的 path 与请求不一致');
    }
    if (payload.type != null && String(type || '') !== String(payload.type)) {
      throw new Forbidden('上传短码绑定的 type 与请求不一致');
    }
    if (payload.maxBytes != null && size != null && Number(size) > Number(payload.maxBytes)) {
      throw new BadRequest(`文件大小超过短码允许的 maxBytes（${payload.maxBytes}）`);
    }
  };

  const authenticateOrFallback = ({ fallbackAuthenticate } = {}) => {
    return async (request, reply) => {
      const code = pickShorten(request);
      if (code) {
        if (!enabled || !backend) {
          throw new Unauthorized('上传短码未启用，请使用常规鉴权或配置 uploadShorten');
        }
        const payload = await decodePayload(code);
        if (payload.once !== false) {
          await backend.remove(code);
        }
        request.uploadShorten = payload;
        request.uploadShortenCode = code;
        return;
      }
      await runHooks(fallbackAuthenticate, request, reply);
    };
  };

  Object.assign(services, {
    uploadShorten: {
      enabled: () => enabled,
      config: () => ({
        headerName,
        queryName,
        ttlMs: uploadShorten.ttlMs,
        once: uploadShorten.once !== false,
        issueAuthenticate: uploadShorten.issueAuthenticate
      }),
      resolveBackend: () => backend,
      issue,
      decodePayload,
      assertBindings,
      authenticateOrFallback,
      pickShorten
    }
  });
});
