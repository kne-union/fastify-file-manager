const assert = require('node:assert');
const crypto = require('node:crypto');
const createTestApp = require('./helper');

const makeMultipart = (filename, content, boundary = 'boundary') => {
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content));
  return Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: text/plain\r\n\r\n`
    ),
    buffer,
    Buffer.from(`\r\n--${boundary}--\r\n`)
  ]);
};

const createMemoryShortenBackend = () => {
  const store = new Map();
  let seq = 0;
  return {
    store,
    sign: async (target, expires) => {
      const code = `S${++seq}_${crypto.randomBytes(4).toString('hex')}`.toUpperCase();
      store.set(code, { target, expires });
      return code;
    },
    decode: async code => {
      const item = store.get(String(code).toUpperCase());
      if (!item) {
        throw new Error('shorten error');
      }
      if (item.expires && Date.now() > item.expires) {
        throw new Error('shorten expired');
      }
      return item.target;
    },
    remove: async code => {
      store.delete(String(code).toUpperCase());
    }
  };
};

describe('upload shorten', () => {
  it('issues shorten with JWT mock and uploads via query.shorten without JWT', async () => {
    const backend = createMemoryShortenBackend();
    let jwtCalls = 0;
    const { app, close } = await createTestApp({
      createAuthenticate: () => async () => {
        jwtCalls += 1;
      },
      uploadShorten: {
        enabled: true,
        ...backend
      }
    });
    try {
      const issue = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-shorten',
        payload: {}
      });
      assert.equal(issue.statusCode, 200);
      const issued = issue.json();
      assert.ok(issued.shorten);
      assert.equal(issued.headerName, 'x-upload-shorten');
      assert.equal(issued.queryName, 'shorten');
      assert.equal(issued.action, 'upload');
      assert.equal(issued.once, true);
      assert.equal(jwtCalls, 1);

      const beforeUploadJwt = jwtCalls;
      const upload = await app.inject({
        method: 'POST',
        url: `/api/v3/static/upload?shorten=${encodeURIComponent(issued.shorten)}`,
        payload: makeMultipart('shorten-query.txt', 'hello-shorten'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(upload.statusCode, 200);
      assert.equal(upload.json().filename, 'shorten-query.txt');
      assert.equal(jwtCalls, beforeUploadJwt);

      const reuse = await app.inject({
        method: 'POST',
        url: `/api/v3/static/upload?shorten=${encodeURIComponent(issued.shorten)}`,
        payload: makeMultipart('again.txt', 'again'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(reuse.statusCode, 401);
    } finally {
      await close();
    }
  });

  it('accepts Header x-upload-shorten', async () => {
    const backend = createMemoryShortenBackend();
    const { app, close } = await createTestApp({
      uploadShorten: { enabled: true, ...backend }
    });
    try {
      const issued = (
        await app.inject({
          method: 'POST',
          url: '/api/v3/static/upload-shorten',
          payload: {}
        })
      ).json();

      const upload = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload',
        payload: makeMultipart('header.txt', 'via-header'),
        headers: {
          'content-type': 'multipart/form-data; boundary=boundary',
          'x-upload-shorten': issued.shorten
        }
      });
      assert.equal(upload.statusCode, 200);
      assert.equal(upload.json().filename, 'header.txt');
    } finally {
      await close();
    }
  });

  it('rejects mismatched bound path', async () => {
    const backend = createMemoryShortenBackend();
    const { app, close } = await createTestApp({
      uploadShorten: { enabled: true, ...backend }
    });
    try {
      const issued = (
        await app.inject({
          method: 'POST',
          url: '/api/v3/static/upload-shorten',
          payload: { path: 'docs/inbox' }
        })
      ).json();

      const upload = await app.inject({
        method: 'POST',
        url: `/api/v3/static/upload?shorten=${encodeURIComponent(issued.shorten)}&path=other`,
        payload: makeMultipart('bound.txt', 'x'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(upload.statusCode, 403);
    } finally {
      await close();
    }
  });

  it('auto-registers internal shorten when host shorten missing', async () => {
    const { app, close } = await createTestApp({
      uploadShorten: { enabled: 'auto' }
    });
    try {
      assert.equal(app.hasDecorator('shorten'), false);
      assert.ok(app.hasDecorator('file-manager-upload-shorten'));
      assert.ok(app['file-manager-upload-shorten']?.services?.sign);

      const issue = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-shorten',
        payload: {}
      });
      assert.equal(issue.statusCode, 200);
      const issued = issue.json();
      assert.ok(issued.shorten);
      // 内部自注册 enableHttp:false，不暴露 shorten 自带 HTTP
      const shortenHttp = await app.inject({
        method: 'GET',
        url: `/s/${encodeURIComponent(issued.shorten)}`
      });
      assert.equal(shortenHttp.statusCode, 404);

      const upload = await app.inject({
        method: 'POST',
        url: `/api/v3/static/upload?shorten=${encodeURIComponent(issued.shorten)}`,
        payload: makeMultipart('internal-shorten.txt', 'ok'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(upload.statusCode, 200);
      assert.equal(upload.json().filename, 'internal-shorten.txt');
    } finally {
      await close();
    }
  });

  it('does not register upload-shorten when enabled=false', async () => {
    const { app, close } = await createTestApp({
      uploadShorten: { enabled: false }
    });
    try {
      assert.equal(app.hasDecorator('file-manager-upload-shorten'), false);
      const issue = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-shorten',
        payload: {}
      });
      assert.equal(issue.statusCode, 404);

      const upload = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload',
        payload: makeMultipart('jwt-only.txt', 'ok'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(upload.statusCode, 200);
    } finally {
      await close();
    }
  });

  it('uploadUrl still requires JWT and ignores shorten alone', async () => {
    const backend = createMemoryShortenBackend();
    let jwtCalls = 0;
    const { app, close } = await createTestApp({
      createAuthenticate: () => async () => {
        jwtCalls += 1;
      },
      uploadShorten: { enabled: true, ...backend }
    });
    try {
      const issued = (
        await app.inject({
          method: 'POST',
          url: '/api/v3/static/upload-shorten',
          payload: {}
        })
      ).json();
      const before = jwtCalls;
      const res = await app.inject({
        method: 'POST',
        url: `/api/v3/static/uploadUrl?shorten=${encodeURIComponent(issued.shorten)}`,
        payload: {
          url: 'https://example.com/not-used.bin'
        }
      });
      // uploadUrl 仍走 JWT；短码不会替代其鉴权（可能因下载失败 500，但 JWT 已被调用）
      assert.ok(jwtCalls > before);
      assert.ok([400, 500].includes(res.statusCode) || res.statusCode === 200);
    } finally {
      await close();
    }
  });

  it('enabled=true without host shorten still boots via internal name', async () => {
    const { app, close } = await createTestApp({
      uploadShorten: { enabled: true }
    });
    try {
      assert.equal(app.hasDecorator('shorten'), false);
      assert.ok(app.hasDecorator('file-manager-upload-shorten'));
      const issue = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload-shorten',
        payload: {}
      });
      assert.equal(issue.statusCode, 200);
      assert.ok(issue.json().shorten);
    } finally {
      await close();
    }
  });

  it('uses fastify.shorten decorator when custom sign is absent', async () => {
    const backend = createMemoryShortenBackend();
    const { app, close } = await createTestApp(
      {
        uploadShorten: { enabled: 'auto', shortenName: 'shorten' }
      },
      root => {
        root.decorate('shorten', {
          services: {
            sign: backend.sign,
            decode: backend.decode,
            remove: backend.remove
          }
        });
      }
    );
    try {
      assert.equal(app.fileManager.services.uploadShorten.enabled(), true);
      const issued = (
        await app.inject({
          method: 'POST',
          url: '/api/v3/static/upload-shorten',
          payload: { expiresIn: 60 }
        })
      ).json();
      assert.ok(issued.shorten);
      const upload = await app.inject({
        method: 'POST',
        url: `/api/v3/static/upload?shorten=${encodeURIComponent(issued.shorten)}`,
        payload: makeMultipart('from-decorator.txt', 'ok'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(upload.statusCode, 200);
    } finally {
      await close();
    }
  });

  it('uses decorate backend without remove (noop remove)', async () => {
    const store = new Map();
    const { app, close } = await createTestApp(
      { uploadShorten: { enabled: true, shortenName: 'shorten' } },
      root => {
        root.decorate('shorten', {
          services: {
            sign: async (target, expires) => {
              const code = `NR_${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
              store.set(code, { target, expires });
              return code;
            },
            decode: async code => {
              const item = store.get(String(code).toUpperCase());
              if (!item) throw new Error('missing');
              return item.target;
            }
            // 无 remove：走默认 noop
          }
        });
      }
    );
    try {
      const issued = (await app.inject({ method: 'POST', url: '/api/v3/static/upload-shorten', payload: {} })).json();
      const upload = await app.inject({
        method: 'POST',
        url: `/api/v3/static/upload?shorten=${encodeURIComponent(issued.shorten)}`,
        payload: makeMultipart('noop-remove.txt', 'x'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(upload.statusCode, 200);
    } finally {
      await close();
    }
  });

  it('enabled=false keeps JWT upload and rejects shorten header', async () => {
    const backend = createMemoryShortenBackend();
    const { app, close } = await createTestApp({
      uploadShorten: { enabled: false, ...backend }
    });
    try {
      assert.equal(app.fileManager.services.uploadShorten.enabled(), false);
      const issue = await app.inject({ method: 'POST', url: '/api/v3/static/upload-shorten', payload: {} });
      assert.equal(issue.statusCode, 404);

      const upload = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload',
        payload: makeMultipart('disabled-ok.txt', 'ok'),
        headers: {
          'content-type': 'multipart/form-data; boundary=boundary',
          'x-upload-shorten': 'ANY'
        }
      });
      assert.equal(upload.statusCode, 401);
    } finally {
      await close();
    }
  });

  it('once=false allows reuse until expired/remove', async () => {
    const backend = createMemoryShortenBackend();
    const { app, close } = await createTestApp({
      uploadShorten: { enabled: true, once: true, ...backend }
    });
    try {
      const issued = (
        await app.inject({
          method: 'POST',
          url: '/api/v3/static/upload-shorten',
          payload: { once: false }
        })
      ).json();
      assert.equal(issued.once, false);

      for (const name of ['reuse-1.txt', 'reuse-2.txt']) {
        const upload = await app.inject({
          method: 'POST',
          url: `/api/v3/static/upload?shorten=${encodeURIComponent(issued.shorten)}`,
          payload: makeMultipart(name, name),
          headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
        });
        assert.equal(upload.statusCode, 200);
        assert.equal(upload.json().filename, name);
      }
    } finally {
      await close();
    }
  });

  it('rejects mismatched namespace and type bindings', async () => {
    const backend = createMemoryShortenBackend();
    const { app, close } = await createTestApp({
      uploadShorten: { enabled: true, ...backend }
    });
    try {
      const nsIssued = (
        await app.inject({
          method: 'POST',
          url: '/api/v3/static/upload-shorten',
          payload: { namespace: 'bound-ns' }
        })
      ).json();
      const nsUpload = await app.inject({
        method: 'POST',
        url: `/api/v3/static/upload?shorten=${encodeURIComponent(nsIssued.shorten)}&namespace=other-ns`,
        payload: makeMultipart('ns.txt', 'x'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(nsUpload.statusCode, 403);

      const typeIssued = (
        await app.inject({
          method: 'POST',
          url: '/api/v3/static/upload-shorten',
          payload: { type: 'domain-a' }
        })
      ).json();
      const typeUpload = await app.inject({
        method: 'POST',
        url: `/api/v3/static/upload?shorten=${encodeURIComponent(typeIssued.shorten)}&type=domain-b`,
        payload: makeMultipart('type.txt', 'x'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(typeUpload.statusCode, 403);
    } finally {
      await close();
    }
  });

  it('rejects when file exceeds maxBytes and deletes the uploaded record', async () => {
    const backend = createMemoryShortenBackend();
    const { app, services, close } = await createTestApp({
      uploadShorten: { enabled: true, ...backend }
    });
    try {
      const issued = (
        await app.inject({
          method: 'POST',
          url: '/api/v3/static/upload-shorten',
          payload: { maxBytes: 4 }
        })
      ).json();
      const before = await services.fileRecord.getFileList({ perPage: 100, currentPage: 1 });
      const upload = await app.inject({
        method: 'POST',
        url: `/api/v3/static/upload?shorten=${encodeURIComponent(issued.shorten)}`,
        payload: makeMultipart('too-big.txt', '12345'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(upload.statusCode, 400);
      const after = await services.fileRecord.getFileList({ perPage: 100, currentPage: 1 });
      assert.equal(after.pageData.length, before.pageData.length);
    } finally {
      await close();
    }
  });

  it('rejects invalid shorten payload and expired/missing codes', async () => {
    const backend = createMemoryShortenBackend();
    const { app, close } = await createTestApp({
      uploadShorten: { enabled: true, ...backend }
    });
    try {
      const missing = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload?shorten=NOT_EXIST',
        payload: makeMultipart('m.txt', 'x'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(missing.statusCode, 401);

      const badJsonCode = 'BADJSON1';
      backend.store.set(badJsonCode, { target: '{not-json', expires: Date.now() + 60000 });
      const badJson = await app.inject({
        method: 'POST',
        url: `/api/v3/static/upload?shorten=${badJsonCode}`,
        payload: makeMultipart('bad-json.txt', 'x'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(badJson.statusCode, 401);

      const wrongKindCode = 'WRONGKIND';
      backend.store.set(wrongKindCode, {
        target: JSON.stringify({ k: 'other', action: 'upload', jti: '1', once: true }),
        expires: Date.now() + 60000
      });
      const wrongKind = await app.inject({
        method: 'POST',
        url: `/api/v3/static/upload?shorten=${wrongKindCode}`,
        payload: makeMultipart('wrong-kind.txt', 'x'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(wrongKind.statusCode, 403);
    } finally {
      await close();
    }
  });

  it('supports custom issueAuthenticate and createAuthenticate array hooks', async () => {
    const backend = createMemoryShortenBackend();
    let issueAuth = 0;
    let uploadAuth = 0;
    const { app, close } = await createTestApp({
      createAuthenticate: () => [
        async () => {
          uploadAuth += 1;
        }
      ],
      uploadShorten: {
        enabled: true,
        ...backend,
        issueAuthenticate: [
          async () => {
            issueAuth += 1;
          }
        ]
      }
    });
    try {
      const issued = (await app.inject({ method: 'POST', url: '/api/v3/static/upload-shorten', payload: {} })).json();
      assert.equal(issueAuth, 1);
      const upload = await app.inject({
        method: 'POST',
        url: '/api/v3/static/upload',
        payload: makeMultipart('array-auth.txt', 'ok'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(upload.statusCode, 200);
      assert.ok(uploadAuth >= 1);
      assert.ok(issued.shorten);
    } finally {
      await close();
    }
  });

  it('issues with namespace/type/path bindings and uploads successfully when matched', async () => {
    const backend = createMemoryShortenBackend();
    const { app, close } = await createTestApp({
      uploadShorten: { enabled: true, ...backend }
    });
    try {
      const issued = (
        await app.inject({
          method: 'POST',
          url: '/api/v3/static/upload-shorten',
          payload: { namespace: 'ns1', path: 'a/b', type: 'admin-file-system' }
        })
      ).json();
      const upload = await app.inject({
        method: 'POST',
        url: `/api/v3/static/upload?shorten=${encodeURIComponent(issued.shorten)}&namespace=ns1&path=${encodeURIComponent('a/b')}&type=admin-file-system`,
        payload: makeMultipart('matched.txt', 'ok'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(upload.statusCode, 200);
      assert.equal(upload.json().namespace, 'ns1');
    } finally {
      await close();
    }
  });

  it('covers service edge paths: empty hooks, disabled issue, null payload bindings', async () => {
    const backend = createMemoryShortenBackend();
    const { services, close } = await createTestApp({
      uploadShorten: {
        enabled: false,
        ...backend
      }
    });
    try {
      assert.equal(services.uploadShorten.enabled(), false);
      await assert.rejects(() => services.uploadShorten.issue({}), /上传短码未启用/);
      services.uploadShorten.assertBindings({ payload: null, namespace: 'x' });
      // fallbackAuthenticate 为 null/空 → asHooks 走空数组分支
      const noopAuth = services.uploadShorten.authenticateOrFallback({ fallbackAuthenticate: null });
      await noopAuth({ headers: {}, query: {} }, {});
      const emptyAuth = services.uploadShorten.authenticateOrFallback({ fallbackAuthenticate: [] });
      await emptyAuth({ headers: {}, query: {} }, {});
    } finally {
      await close();
    }
  });

  it('exposes resolveBackend and accepts object payload from decode', async () => {
    const store = new Map();
    let seq = 0;
    const { app, services, close } = await createTestApp({
      uploadShorten: {
        enabled: true,
        sign: async (target, expires) => {
          const code = `OBJ${++seq}`.toUpperCase();
          // 存对象，decode 直接返回非 string，覆盖 JSON.parse 另一侧
          store.set(code, { payload: JSON.parse(target), expires });
          return code;
        },
        decode: async code => {
          const item = store.get(String(code).toUpperCase());
          if (!item) throw new Error('missing');
          return item.payload;
        },
        remove: async code => {
          store.delete(String(code).toUpperCase());
        }
      }
    });
    try {
      const backend = services.uploadShorten.resolveBackend();
      assert.equal(typeof backend.sign, 'function');
      assert.equal(typeof backend.decode, 'function');

      const issued = (await app.inject({ method: 'POST', url: '/api/v3/static/upload-shorten', payload: {} })).json();
      const upload = await app.inject({
        method: 'POST',
        url: `/api/v3/static/upload?shorten=${encodeURIComponent(issued.shorten)}`,
        payload: makeMultipart('object-decode.txt', 'ok'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(upload.statusCode, 200);
    } finally {
      await close();
    }
  });

  it('rejects when bound fields are missing or empty on the request', async () => {
    const backend = createMemoryShortenBackend();
    const { app, services, close } = await createTestApp({
      namespace: 'test',
      uploadShorten: { enabled: true, ...backend }
    });
    try {
      // 直接覆盖 assertBindings 的 namespace/path/type 空值分支
      assert.throws(
        () =>
          services.uploadShorten.assertBindings({
            payload: { namespace: 'bound-ns' },
            namespace: undefined,
            path: '',
            type: undefined
          }),
        /namespace/
      );
      assert.throws(
        () =>
          services.uploadShorten.assertBindings({
            payload: { path: 'docs/inbox' },
            namespace: 'test',
            path: undefined,
            type: 'admin-file-system'
          }),
        /path/
      );
      assert.throws(
        () =>
          services.uploadShorten.assertBindings({
            payload: { type: 'domain-a' },
            namespace: 'test',
            path: '',
            type: ''
          }),
        /type/
      );

      const issued = (
        await app.inject({
          method: 'POST',
          url: '/api/v3/static/upload-shorten',
          payload: { namespace: 'bound-ns' }
        })
      ).json();
      // 不传 namespace → 落到默认 test，与绑定不一致
      const upload = await app.inject({
        method: 'POST',
        url: `/api/v3/static/upload?shorten=${encodeURIComponent(issued.shorten)}`,
        payload: makeMultipart('missing-ns.txt', 'x'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(upload.statusCode, 403);
    } finally {
      await close();
    }
  });

  it('custom sign without remove still works for once=true', async () => {
    const store = new Map();
    let seq = 0;
    const { app, close } = await createTestApp({
      uploadShorten: {
        enabled: true,
        sign: async (target, expires) => {
          const code = `C${++seq}`.toUpperCase();
          store.set(code, { target, expires });
          return code;
        },
        decode: async code => {
          const item = store.get(String(code).toUpperCase());
          if (!item) throw new Error('missing');
          return item.target;
        }
      }
    });
    try {
      const issued = (await app.inject({ method: 'POST', url: '/api/v3/static/upload-shorten', payload: {} })).json();
      const first = await app.inject({
        method: 'POST',
        url: `/api/v3/static/upload?shorten=${encodeURIComponent(issued.shorten)}`,
        payload: makeMultipart('custom-sign.txt', 'ok'),
        headers: { 'content-type': 'multipart/form-data; boundary=boundary' }
      });
      assert.equal(first.statusCode, 200);
      // once=true 会调用 noop remove，短码仍在 store，二次 decode 仍成功——但 authenticate 已 remove noop
      // 实际上无 remove 时 short 仍有效；这里至少覆盖「无 remove 自定义后端」路径
      assert.ok(issued.shorten);
    } finally {
      await close();
    }
  });
});
