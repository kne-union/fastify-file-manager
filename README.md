# fastify-file-manager

### 描述

用于管理静态文件上传查看等

### 安装

```shell
npm i --save @kne/fastify-file-manager
```

### 概述

#### 项目概述

Fastify File Manager 是一个基于 Fastify 框架构建的高性能文件管理服务，提供文件上传、存储、检索和管理功能。该项目采用模块化设计，支持多种存储后端，包括本地文件系统和云存储服务（如阿里云OSS、AWS S3等）。

##### 核心特性

- 🚀 **高性能文件处理**：基于 Fastify 的轻量级架构
- 🔒 **安全认证**：集成 JWT 认证和权限控制
- 📁 **多存储支持**：可配置本地存储或云存储
- ☁️ **浏览器直传**：签发带大小与类型约束的 OSS / COS / S3 上传票据，文件字节不经过服务端。超过阈值时用对应 SDK 分片；配合 `@kne/cloud-upload`
- 🏷️ **文件分类**：通过命名空间(namespace)组织文件
- 📂 **文件夹系统**：插件内部注册 `@kne/fastify-group`（命名空间 `file-manager-folder`），提供树形目录（`type` 域隔离，`options.kind` 区分文件/文件夹）
- 📊 **元数据管理**：记录文件大小、类型、上传时间等信息
- 🔍 **文件检索**：支持按命名空间查询文件列表
- 🖼️ **文件缩略图**：图片、PDF 首页、视频首帧生成 50x50 webp，本地缓存并限制并发、内存与缓存容量（依赖可选安装）



### 示例

### API

| 参数                          | 类型       | 默认值                                  | 必填 | 描述                                                                  |
|-----------------------------|----------|--------------------------------------|----|---------------------------------------------------------------------|
| **基础配置**                    |          |                                      |    |                                                                     |
| `root`                      | string   | `path.join(process.cwd(), 'static')` | 否  | 文件存储根目录路径                                                           |
| `namespace`                 | string   | `'default'`                          | 否  | 默认文件分类命名空间                                                          |
| `prefix`                    | string   | `/api/v${majorVersion}/static`       | 否  | API路由前缀，自动从package.json提取主版本号                                       |
| `dbTableNamePrefix`         | string   | `'t_file_manager_'`                  | 否  | 数据库表名前缀                                                             |
| **文件上传**                    |          |                                      |    |                                                                     |
| `multipart.limits.fileSize` | number   | `524288000` (500MB)                  | 否  | 单个文件最大上传大小                                                          |
| **静态文件服务**                  |          |                                      |    |                                                                     |
| `static`                    | object   | `{}`                                 | 否  | 透传[@fastify/static](https://github.com/fastify/fastify-static)的所有配置 |
| **适配器配置**                   |          |                                      |    |                                                                     |
| `ossAdapter`                | function | `() => {}`                           | 否  | OSS适配器工厂函数，需返回OSS配置对象                                               |
| `directUpload`              | object   | -                                    | 否  | 浏览器直传。未设置 `provider` 且未传 `plugin` 时不注册路由                              |
| `directUpload.provider`     | string   | -                                    | 否  | `oss`、`cos` 或 `s3`，只动态加载对应的 Node SDK                                      |
| `directUpload.expiresIn`    | number   | `900`                                | 否  | 上传策略有效秒数                                                                  |
| `directUpload.maxBytes`     | number   | `multipart.limits.fileSize`          | 否  | 签发时允许的最大字节数                                                             |
| `directUpload.allowedMimeTypes` | string[] | `[]`                             | 否  | 非空时只允许这些 MIME。空数组不限制类型                                                |
| `directUpload.allowedExtensions` | string[] | `[]`                            | 否  | 非空时只允许这些扩展名                                                             |
| `directUpload.partSize`         | number   | `8388608` (8MB)                  | 否  | 分片大小。小于 5MB 时按 8MB。S3 单片最小 5MB                                          |
| `directUpload.multipartThreshold` | number | `104857600` (100MB)            | 否  | 文件大于该值时走 SDK 分片。小于 `partSize` 时提升到 `partSize`                         |
| `directUpload.oss` / `cos` / `s3` | object | -                              | 否  | 当前 provider 的 `region`、`accessKeyId`、`accessKeySecret`、`bucket`、`baseDir`。分片时 OSS、S3 还要 `roleArn`；COS 的 bucket 以 APPID 结尾 |
| `directUpload.plugin`       | object   | -                                    | 否  | 自定义插件。提供 `issueToken`、`statObject`、`deleteObject` 时优先于 `provider`         |
| `createAuthenticate`        | function | `() => []`                           | 否  | 扁平文件接口认证中间件工厂（`file:read` / `file:write` / `file:mange`）              |
| `enableFolder`              | boolean  | `true`                               | 否  | 是否启用文件夹能力（插件内部自动注册 `@kne/fastify-group`）                           |
| `groupName`                 | string   | `'file-manager-folder'`              | 否  | 内部 fastify-group 命名空间名（挂在 `fastify[groupName]`）                      |
| `groupPrefix`               | string   | `` `${prefix}/folder-group` ``       | 否  | 已废弃：内嵌 group 使用 registerHttp:false，不再挂 HTTP                 |
| `groupDbTableNamePrefix`    | string   | `'t_'`                               | 否  | 内部 group 表名前缀（最终表如 `t_file_manager_folder_tag`）                      |
| `defaultFolderType`         | string   | `'admin-file-system'`                | 否  | 文件夹相关默认业务域 type（上传自动挂载、`folder/tree`、`folder/add-files` 未传 type 时使用） |
| `getAuthenticate`           | function | `() => []`                           | 否  | 文件夹接口认证工厂，入参 `read` \| `write` \| `delete`，应在 hook 内按 `request.type` 鉴权 |
| **一次性上传短码**               |          |                                      |    |                                                                     |
| `uploadShorten`             | object   | 见下表                                 | 否  | 一次性上传短码；优先自定义 `sign/decode`，其次宿主 `shortenName`，否则内部自注册 |
| `uploadShorten.enabled`     | boolean \| `'auto'` | `'auto'`                    | 否  | `auto` / `true` / `false`；`false` 时关闭且不自注册 |
| `uploadShorten.shortenName` | string   | `'shorten'`                          | 否  | 优先复用的宿主装饰器名；自注册成功后会被改成 `internalShortenName` |
| `uploadShorten.internalShortenName` | string | `'file-manager-upload-shorten'` | 否 | 宿主无 shorten 时内部注册的 `@kne/fastify-shorten` 名（不占 `shorten`） |
| `uploadShorten.dbTableNamePrefix` | string | `'t_file_manager_upload_shorten_'` | 否 | 内部自注册 shorten 的表名前缀 |
| `uploadShorten.headerName`  | string   | `'x-upload-shorten'`                 | 否  | 上传时携带短码的 Header |
| `uploadShorten.queryName`   | string   | `'shorten'`                          | 否  | 上传时携带短码的 query 名 |
| `uploadShorten.ttlMs`       | number   | `900000` (15min)                     | 否  | 短码默认有效期（毫秒） |
| `uploadShorten.once`        | boolean  | `true`                               | 否  | 是否一次性（核验成功即 `remove`） |
| `uploadShorten.issueAuthenticate` | function \| array | `null`                    | 否  | 签发接口鉴权；默认 `createAuthenticate('file:write')` |
| `uploadShorten.sign` / `decode` / `remove` | function | -                          | 否  | 自定义存储层；优先于宿主/内部 shorten |
| **缩略图**                     |          |                                      |    |                                                                     |
| `thumbnailRoot`             | string   | `` `${root}-thumbnails` ``           | 否  | 缩略图本地缓存目录；不要放在 `root` 内（`root` 由静态文件服务公开，会绕过鉴权）               |
| `thumbnailConcurrency`      | number   | `max(1, min(4, CPU 核数 - 1))`         | 否  | 同时生成缩略图的任务数上限                                                       |
| `thumbnailHeavyConcurrency` | number   | `1`                                  | 否  | PDF / 视频任务同时运行上限（同时计入 `thumbnailConcurrency`）                      |
| `thumbnailMaxQueue`         | number   | `100`                                | 否  | 等待生成的任务数上限，超过返回 503 + `Retry-After: 1`                              |
| `thumbnailTimeout`          | number   | `15000`                              | 否  | 单个任务超时（毫秒），超时返回 404 并写失败标记                                         |
| `thumbnailBatchWait`        | number   | `8000`                               | 否  | 批量接口的整体等待上限（毫秒），没赶上的 id 返回 `pending`，生成任务继续在后台跑                      |
| `thumbnailMaxCacheSize`     | number   | `209715200` (200MB)                  | 否  | 缓存容量上限，超过后按最久未使用删到 80%；`0` 表示不限制                                  |
| `thumbnailMaxPixels`        | number   | `40000000`                           | 否  | 图片像素数上限（解码内存约为像素数 × 4 字节），超过不生成                                   |
| `thumbnailImageMaxFileSize` | number   | `52428800` (50MB)                    | 否  | 图片文件大小上限，超过不生成                                                      |
| `thumbnailPdfMaxFileSize`   | number   | `52428800` (50MB)                    | 否  | PDF 文件大小上限，超过不生成（视频只截一帧，不限制大小）                                    |

#### 配置示例

```javascript
const getAuthenticate = action => [
  async request => {
    const type = request.query?.type ?? request.body?.type;
    if (!type) {
      throw new Error('必须传入类型');
    }
    await assertTypePermission(request, { type, action });
  }
];

// 无需再单独注册 group，file-manager 会内部挂载 name=file-manager-folder 的 group
fastify.register(require('@kne/fastify-file-manager'), {
  root: '/data/uploads',
  namespace: 'user_files',
  prefix: `${apiPrefix}/static`,
  getAuthenticate,
  createAuthenticate: requiredPermission => [
    fastify.jwtVerify,
    checkPermission(requiredPermission)
  ]
});
```

#### 配置说明

1. **版本兼容性**  
   `prefix` 自动从 `package.json` 提取主版本号（如 `1.2.3` → `/api/v1/static`）

2. **存储目录**
    - 默认会在项目根目录创建 `static` 文件夹
    - 生产环境建议设置为绝对路径（如 `/var/www/uploads`）

3. **权限控制**  
   - 扁平文件接口使用 `createAuthenticate`
   - 文件夹接口使用 `getAuthenticate(action)`，请在 hook 内读取 `request.query.type` / `request.body.type` 做域鉴权
   - `POST /upload` 可用一次性短码代替 JWT（见「一次性上传短码」）；`uploadUrl` 等其它传文件接口不支持短码

4. **文件夹节点约定**（存于内部 `file-manager-folder` group）
    - 业务域：`type`（与请求参数一致）
    - 文件夹：`options.kind = 'folder'`
    - 文件：`options.kind = 'file'`，`options.fileId` 为 file-manager 文件 uuid
#### 文件夹接口

##### `GET {prefix}/folder/tree`

查询指定 `type` 的文件树。

- 鉴权：`getAuthenticate('read')`
- Query：`type`（可选，默认 `defaultFolderType`）、`language`

##### `POST {prefix}/folder/mkdir`

新建文件夹节点。

- 鉴权：`getAuthenticate('write')`
- Body：`type`、`name`（必填）、`parentId?`、`language?`

##### `POST {prefix}/folder/upload`

上传文件并创建文件节点（multipart）。

- 鉴权：`getAuthenticate('write')`
- Query：`type`（必填）、`path?`（目标文件夹路径，空字符串或不传为根目录）、`namespace?`、`language?`

##### `POST {prefix}/folder/remove`

递归删除节点及其子孙；文件节点同步删除 file-record。

- 鉴权：`getAuthenticate('delete')`
- Body：`type`、`id`（必填）、`language?`

##### `POST {prefix}/folder/move`

将一个或多个文件/文件夹节点移动到目标文件夹。

- 鉴权：`getAuthenticate('write')`
- Body：`type`、`ids`（必填，数组）、`parentId?`（空为根目录）、`language?`

##### `POST {prefix}/folder/copy`

将一个或多个文件/文件夹节点复制到目标文件夹；文件以 `linked` 节点挂载，文件夹递归复制。

- 鉴权：`getAuthenticate('write')`
- Body：`type`、`ids`（必填，数组）、`parentId?`（空为根目录）、`language?`

##### `POST {prefix}/folder/add-files`

将文件库已有文件以 `linked` 节点挂到文件夹（删除树节点不删文件实体）。

- 鉴权：`getAuthenticate('write')`
- Body：`ids`（必填）、`type?`（默认 `defaultFolderType`）、`parentId?`、`language?`

扁平上传 `POST {prefix}/upload` / `uploadUrl`：保存成功后默认挂到 `admin-file-system` 根目录（可用 `defaultFolderType` / 请求 `type` 覆盖）；传 `path` 则按路径 `ensurePath` 后挂载（`linked: true`）。

#### 一次性上传短码

无需宿主强绑 `@kne/fastify-shorten`：有宿主 `fastify.shorten`（或 `shortenName`）则复用；否则插件用内部名 `file-manager-upload-shorten` 自注册一份（`enableHttp: false`，只用作签发后端，不挂 shorten HTTP）。也可传入 `uploadShorten.sign` / `decode` / `remove`。上传短码和浏览器直传票据共用这份后端。典型链路：鉴权后 `POST upload-shorten` → 短码直传 `upload` multipart。

要复用宿主 shorten，必须在本插件之前 `register`。本插件执行时若还看不到 `fastify.shorten.services.sign`，会自注册一份。两份模型名都是 `shorten`，后注册的会占住这个名字，自注册表 `t_file_manager_upload_shorten_shorten` 不会被 `sequelize.sync` 建出来。

##### `POST {prefix}/upload-shorten`

签发仅用于 `POST {prefix}/upload` 的一次性短码。

###### 认证要求

- 默认 `createAuthenticate('file:write')`（可用 `uploadShorten.issueAuthenticate` 改写）

###### 请求 Body（均可选）

| 参数 | 类型 | 描述 |
|------|------|------|
| `namespace` | string | 绑定命名空间；上传时须一致 |
| `path` | string | 绑定文件夹路径；上传时须一致 |
| `type` | string | 绑定业务域；上传时须一致 |
| `maxBytes` | number | 允许的最大文件字节数 |
| `expiresIn` | number | 有效秒数；不传用 `ttlMs` |
| `once` | boolean | 是否一次性；默认 true |

###### 响应字段

`shorten`、`headerName`（默认 `x-upload-shorten`）、`queryName`（默认 `shorten`）、`expiresAt`、`action`（固定 `upload`）、`once`

###### MCP schema（`@kne/fastify-mcp`）

- `x-mcp-scenarios`: `['文件上传']`
- `x-mcp-confirm`: `false`

###### 请求示例

```bash
curl -X POST \
  -H "Authorization: Bearer <JWT_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"path":"docs/inbox","once":true}' \
  "http://localhost:3000/api/v1/static/upload-shorten"
```

##### MCP 字段约定

相关路由在 OpenAPI / Fastify `schema` 上声明：

| 路由 | `x-mcp-scenarios` | `x-mcp-confirm` |
|------|-------------------|-----------------|
| `POST {prefix}/upload-shorten` | `['文件上传']` | `false` |
| `POST {prefix}/upload` | `['文件上传']` | `true` |

二进制 multipart **不要**指望通用 `call_api` 传文件；Agent 应 `call_api` 签发短码后由客户端直传 multipart，或宿主用 `registerExtraTools`。

#### 浏览器直传

文件字节直接 POST 到对象存储。服务端只签发策略并在完成后建文件记录。浏览器使用 `@kne/cloud-upload`：

```js
import cloudUpload from '@kne/cloud-upload';

const record = await cloudUpload({
  file,
  prepare: body => request.post('/api/v3/static/upload-direct/prepare', body),
  complete: body => request.post('/api/v3/static/upload-direct/complete', body)
});
```

`cloudUpload` 不发出这两个 HTTP 请求。调用方把请求方法传给 `prepare` 和 `complete`，登录态放在该方法里。`prepare` 的入参就是申请接口的请求体，`complete` 的入参是 `{ ticket }`。浏览器会把文件直接 POST 到对象存储，桶的 CORS 要允许页面来源。

签发时的限制：

- `size` 必须大于 0，且不超过 `directUpload.maxBytes`（默认与 `multipart.limits.fileSize` 相同），也不超过 2GB-1
- `allowedMimeTypes`、`allowedExtensions` 非空时，MIME 与扩展名必须命中
- 文件不大于 `multipartThreshold` 时，Post Policy 写入精确 object key、精确 `Content-Type`，以及 `content-length-range`（下界为文件大小，上界另留 64KB 表单开销）。OSS 与 S3 同时签入 `Content-MD5`。响应 `mode` 为 `post`
- 文件大于 `multipartThreshold` 时，响应 `mode` 为 `multipart`。服务端用 STS 签发临时凭证，权限只到该对象的分片动作。OSS、S3 需要 `roleArn`。客户端按 `sdk` 调用 `ali-oss` 的 `multipartUpload`、`cos-js-sdk-v5` 的 `uploadFile`，或 `@aws-sdk/lib-storage` 的 `Upload`。分片大小为 `partSize`
- `complete` 用 HEAD 核对对象大小与 Content-Type。`post` 再核对 ETag 是否等于内容 MD5；`multipart` 核对 ETag 是否为分段形式（带 `-分片数`）。不一致则删除对象且不建记录

未配置 `directUpload.provider` 且未传入 `plugin` 时，下面两个路由不注册。

```js
const oss = require('@kne/fastify-file-manager/libs/storage/oss')({
  region, accessKeyId, accessKeySecret, bucket, baseDir
});

fastify.register(require('@kne/fastify-file-manager'), {
  ossAdapter: () => oss,
  directUpload: {
    provider: 'oss',
    maxBytes: 20 * 1024 * 1024,
    allowedMimeTypes: ['image/jpeg', 'image/png', 'application/pdf'],
    allowedExtensions: ['.jpg', '.jpeg', '.png', '.pdf'],
    oss: { region, accessKeyId, accessKeySecret, bucket, baseDir, roleArn }
  }
});
```

`provider` 为 `cos` 或 `s3` 时只读取同名配置块，并只加载那一家 Node SDK。浏览器端按响应里的 `sdk` 选择对应 SDK。

##### 对接接口规范

浏览器直传固定两个接口。成功时响应体是对象本身，直接包含 `ticket` 或文件 `id`，不要再包一层 `{ code, data }`。失败时 Fastify 错误体里的 `message` 会展示给调用方。

`@kne/cloud-upload` 不附加 token 或 Cookie。调用方在 `prepare`、`complete` 里请求本插件的 `prefix`（默认 `/api/v${主版本}/static`）下的两个路径，并自行带上登录态。成功响应体要直接 resolve 给这两个函数，不要再包一层 `{ code, data }`。

###### `POST {prefix}/upload-direct/prepare`

签发一次性上传许可。文件字节不经过本接口。

认证：`createAuthenticate('file:write')`。

| 参数 | 类型 | 必填 | 描述 |
|------|------|------|------|
| `filename` | string | 是 | 原始文件名。空文件名返回 400 `filename 不能为空` |
| `mimetype` | string | 是 | MIME。入库前去掉参数并转小写。空值返回 400 `mimetype 不能为空` |
| `size` | number | 是 | 字节数，必须是大于 0 的整数，且不超过 `maxBytes` 与 2GB-1 |
| `contentMd5` | string | 是 | 内容 MD5，32 位十六进制，比较前转为小写 |
| `namespace` | string | 否 | 命名空间。未传时用插件 `namespace` |
| `path` | string | 否 | 文件夹路径。未传时挂到该 `type` 的根目录 |
| `type` | string | 否 | 业务域。未传时用 `defaultFolderType`，默认 `admin-file-system` |
| `language` | string | 否 | 语言 |

`allowedMimeTypes`、`allowedExtensions` 非空时，未命中分别返回 400 `文件类型不允许`、`文件扩展名不允许`。`contentMd5` 格式不对返回 400 `contentMd5 无效`。`size` 不是正整数返回 400 `size 无效`；超过 2GB-1 返回 400 `size 超过 2GB`；超过 `maxBytes` 返回 400 `文件大小超过限制（{maxBytes}）`。

```bash
curl -X POST \
  -H "Authorization: Bearer <JWT_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"filename":"合同.pdf","mimetype":"application/pdf","size":204800,"contentMd5":"9e107d9d372bb6826bd81d3542a419d6","path":"contracts/2026"}' \
  "http://localhost:3000/api/v3/static/upload-direct/prepare"
```

响应字段：

| 字段 | 描述 |
|------|------|
| `ticket` | 一次性票据，`complete` 原样提交。登记成功后立即失效 |
| `expiresAt` | 过期时间，毫秒时间戳。表单直传使用 `expiresIn`（默认 900 秒）。分片票据夹在 900 到 3600 秒 |
| `sdk` | `oss`、`cos` 或 `s3`。客户端按这个值选择 SDK |
| `mode` | 文件不大于 `multipartThreshold` 时为 `post`，大于时为 `multipart` |
| `upload` | 上传参数 |

对象键为 `{contentMd5}{原始扩展名}`，扩展名保留文件名中的大小写。配置了 `baseDir` 时作为键前缀。

`mode` 为 `post` 时，`upload.url` 是表单地址，`upload.fields` 是策略字段。客户端按字段顺序写入表单，最后追加名为 `file` 的文件，不另行设置 `Content-Type`。策略锁住对象键、精确 `Content-Type`，以及 `content-length-range`（下界为文件大小，上界另留 64KB 表单开销）。OSS 与 S3 同时签入 `Content-MD5`（16 字节 MD5 的 Base64）。COS 的策略不放 `Content-MD5`。

```json
{
  "ticket": "<一次性票据>",
  "expiresAt": 1735689600000,
  "sdk": "oss",
  "mode": "post",
  "upload": {
    "url": "https://example-bucket.oss-cn-hangzhou.aliyuncs.com",
    "fields": {
      "key": "9e107d9d372bb6826bd81d3542a419d6.pdf",
      "policy": "<Base64 策略>",
      "OSSAccessKeyId": "<AccessKeyId>",
      "Signature": "<签名>",
      "Content-Type": "application/pdf",
      "Content-MD5": "<16 字节 MD5 的 Base64>",
      "success_action_status": "200"
    }
  }
}
```

COS 的 `fields` 为 `key`、`policy`、`q-sign-algorithm`、`q-ak`、`q-key-time`、`q-signature`、`Content-Type`，地址形如 `https://{bucket}.cos.{region}.myqcloud.com`。S3 的 `url` 与 `fields` 来自 Presigned POST，`fields` 含 `Content-Type` 与 `Content-MD5`。

`mode` 为 `multipart` 时签发只覆盖该对象键的临时凭证。OSS 允许 `InitiateMultipartUpload`、`UploadPart`、`CompleteMultipartUpload`、`AbortMultipartUpload`、`ListParts`。COS 允许同名的 `name/cos:*` 分片动作。S3 允许该键上的 `s3:PutObject`、`s3:AbortMultipartUpload`、`s3:ListMultipartUploadParts`。当前存储没有 `issueMultipart` 时返回 400 `当前存储不支持分片上传`。OSS、S3 未配置 `roleArn`，或 COS 桶名不以 APPID 结尾时，返回 400 并说明原因。

```json
{
  "ticket": "<一次性票据>",
  "expiresAt": 1735689600000,
  "sdk": "oss",
  "mode": "multipart",
  "upload": {
    "region": "oss-cn-hangzhou",
    "bucket": "example-bucket",
    "key": "9e107d9d372bb6826bd81d3542a419d6.pdf",
    "partSize": 8388608,
    "mime": "application/pdf",
    "accessKeyId": "<临时 AccessKeyId>",
    "accessKeySecret": "<临时 AccessKeySecret>",
    "securityToken": "<SecurityToken>"
  }
}
```

COS 的 `region` 使用存储配置里的地域，例如 `ap-guangzhou`。S3 在配置了自定义地址时额外返回 `endpoint`、`forcePathStyle`。

###### `POST {prefix}/upload-direct/complete`

认证：`createAuthenticate('file:write')`。

| 参数 | 类型 | 必填 | 描述 |
|------|------|------|------|
| `ticket` | string | 是 | `prepare` 返回的票据。空票据返回 400 `ticket 不能为空` |

```bash
curl -X POST \
  -H "Authorization: Bearer <JWT_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"ticket":"<一次性票据>"}' \
  "http://localhost:3000/api/v3/static/upload-direct/complete"
```

服务端用票据中的对象键做 HEAD，同时满足下面四项才写入文件记录：

| 核对项 | 规则 |
|--------|------|
| 对象存在 | 不存在返回 400 `文件尚未上传完成`，票据保留 |
| 大小 | 等于签发时的 `size` |
| Content-Type | 等于签发时的 `mimetype` |
| ETag | `post`：去掉引号和 `W/` 后的小写值等于 `contentMd5`。`multipart`：匹配 `-[1-9]\d*$`，例如 `abc-2` |

任一项不一致：删除对象、保留票据、返回 400 `上传内容与签发时不一致`。

通过后先作废票据，再创建 `storageType` 为 `oss` 的文件记录（COS、S3 也使用该值），并按票据里的 `path`、`type`、`language` 挂到文件系统。响应与 `POST {prefix}/upload` 相同。挂载成功时带 `folder`，其中 `options.kind` 为 `file`，`options.fileId` 为文件 uuid，`options.linked` 为 `true`。

票据无法解码、载荷无效或与本接口不匹配时返回 401，`message` 分别为 `直传票据无效或已过期`、`直传票据载荷无效`、`直传票据与当前接口不匹配`。登记成功后再次提交同一票据同样返回 401。票据后端不可用时返回 503 `直传票据后端未启用`。

#### 文件上传接口

##### `POST /api/v1/static/upload`

上传文件到服务器或配置的存储服务

###### 认证要求

- 需要 `file:write` 权限，通过 JWT 认证；**或**
- 携带一次性上传短码：Header `x-upload-shorten` 或 query `shorten`（需先调用 `upload-shorten`）

###### 请求参数

| 参数        | 位置    | 类型     | 必填 | 描述       | 示例             |
|-----------|-------|--------|----|----------|----------------|
| namespace | query / form | string | 否  | 文件分类命名空间 | `user-avatars` |
| path      | query / form | string | 否  | 文件系统文件夹路径（如 `a/b/c`）；**未传则挂到根目录**；路径不存在则逐级创建 | `docs/inbox` |
| type      | query / form | string | 否  | 文件系统业务域，默认 `admin-file-system` | `admin-file-system` |
| language  | query / form | string | 否  | 语言 | `zh-CN` |
| shorten   | query | string | 否  | 一次性上传短码（也可用 Header `x-upload-shorten`） | - |
| file      | body  | file   | 是  | 要上传的文件   | -              |

上传成功后会自动以 `linked` 节点挂到文件系统，响应额外返回 `folder`。

###### MCP schema（`@kne/fastify-mcp`）

- `x-mcp-scenarios`: `['文件上传']`
- `x-mcp-confirm`: `true`

###### 请求示例

```bash
curl -X POST \
  -H "Authorization: Bearer <JWT_TOKEN>" \
  -F "file=@test.jpg" \
  "http://localhost:3000/api/v1/static/upload?namespace=user-avatars"
```

指定子路径：

```bash
curl -X POST \
  -H "Authorization: Bearer <JWT_TOKEN>" \
  -F "file=@report.pdf" \
  "http://localhost:3000/api/v1/static/upload?path=docs/inbox&type=admin-file-system"
```

使用一次性短码（无需 JWT）：

```bash
curl -X POST \
  -H "x-upload-shorten: <SHORTEN>" \
  -F "file=@report.pdf" \
  "http://localhost:3000/api/v1/static/upload?path=docs/inbox"

# 或 query
curl -X POST \
  -F "file=@report.pdf" \
  "http://localhost:3000/api/v1/static/upload?shorten=<SHORTEN>&path=docs/inbox"
```

###### 响应状态码

| 状态码 | 描述        |
|-----|-----------|
| 200 | 文件上传成功    |
| 400 | 无效请求或缺少文件 |
| 401 | 未授权访问 / 短码无效 |
| 403 | 短码绑定字段不匹配 |
| 413 | 文件大小超过限制  |
| 500 | 服务器错误     |

---

#### 替换文件接口

##### `POST {prefix}/replace-file-from`

用已上传的文件替换指定文件，文件 id 不变。上传与替换分两步：先用任意上传方式（`upload`、`upload-direct` 等，即宿主统一的上传方法）上传新文件拿到 `sourceId`，再调用本接口。原 multipart 接口 `replace-file` 保持不变。

###### 认证要求

`file:mange`

###### 请求 Body（application/json）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| id | string | 是 | 要替换的文件 id（uuid，兼容主键） |
| sourceId | string | 是 | 新上传的文件 id（uuid，兼容主键），不能与 `id` 相同 |

###### 处理逻辑

| 步骤 | 说明 |
|---|---|
| 覆盖 | 用 `sourceId` 的 filename、encoding、mimetype、hash、size、storageType、options 覆盖 `id` 文件记录 |
| 清理记录 | 软删除 `sourceId` 文件记录；存储对象按 hash + 扩展名定位，保留并由 `id` 文件引用 |
| 清理挂载 | 移除所有业务域中引用 `sourceId` 的 linked 文件节点（上传时自动挂载的节点），非 linked 节点不动 |

###### 响应

替换后的文件记录（`id` 为原文件 id）。

###### 响应状态码

| 状态码 | 描述 |
|---|---|
| 200 | 替换成功 |
| 400 | 缺少 id 或 sourceId |
| 500 | 文件不存在，或 sourceId 与 id 相同 |

---

#### 文件缩略图接口

##### `GET {prefix}/thumbnail/:id`

返回 50x50 的 webp 缩略图（二进制，`Content-Type: image/webp`，`Cache-Control: private, max-age=86400`）。支持图片、PDF 首页、视频首帧，首次生成后按文件内容 hash 缓存到 `thumbnailRoot`。

- 鉴权：`createAuthenticate('file:read')`
- Params：`id`（文件 uuid，兼容主键）

##### `POST {prefix}/thumbnails`

一次获取最多 10 个文件的缩略图（JSON）。前端列表页推荐用这个接口：一屏只发少量请求，不支持缩略图的文件在结果里标记为 `none`，不会再在浏览器控制台留下大量 404。

- 鉴权：`createAuthenticate('file:read')`
- Body：`{ ids: string[] }`，`minItems: 1`、`maxItems: 10`

###### 响应结构

返回以文件 id 为 key 的对象（由宿主统一包装成 `{ code, data }`），每个 id 的 `status` 取值：

| status    | 含义                                                     | data           |
|-----------|--------------------------------------------------------|----------------|
| `ok`      | 生成成功                                                   | `data:image/webp;base64,...` |
| `none`    | 类型不支持、文件不存在、依赖未安装、超过大小/像素上限、生成失败或超时                    | 无              |
| `pending` | 生成队列已满，或超过 `thumbnailBatchWait` 仍未完成；任务仍在后台继续生成，稍后重试可直接命中缓存 | 无              |

```json
{
  "code": 0,
  "data": {
    "8f3c...": { "status": "ok", "data": "data:image/webp;base64,UklGR..." },
    "1a2b...": { "status": "none" },
    "5c6d...": { "status": "pending" }
  }
}
```

###### 响应状态码

| 状态码 | 描述                                                    |
|-----|-------------------------------------------------------|
| 200 | 已返回结果，单个文件的失败只体现在对应的 `status` 上                       |
| 400 | `ids` 缺失、为空或超过 10 个                                    |
| 401 | 未授权访问                                                 |

###### 与其他接口的关系

- 内部复用单文件缩略图的生成与缓存逻辑：同一文件（相同 hash）在一批内只生成一次，缓存、并发上限、失败标记全部共用
- 单个 `GET {prefix}/thumbnail/:id` 接口保留，供不需要批量能力的场景使用（如 `<img src>` + 自定义鉴权）

###### 依赖安装

生成依赖由宿主项目按需安装，没装的格式直接返回 404：

```bash
npm i sharp ffmpeg-static pdfjs-dist @napi-rs/canvas
```

| 缺少的依赖                               | 影响             |
|-------------------------------------|----------------|
| `sharp`                             | 所有格式都不生成缩略图    |
| `pdfjs-dist` 或 `@napi-rs/canvas`     | 只跳过 PDF        |
| `ffmpeg-static`                     | 只跳过视频          |

`pdfjs-dist` 6.x 要求 Node `>=22.13`，`sharp` 0.35 要求 Node `>=20.9`；Node 版本较低时请安装与之兼容的旧版本。

###### 响应状态码

| 状态码 | 描述                                           |
|-----|----------------------------------------------|
| 200 | 缩略图                                          |
| 404 | 类型不支持、依赖未安装、超过大小/像素上限、生成失败或超时（失败结果缓存 1 天）      |
| 503 | 生成队列已满，按 `Retry-After` 稍后重试                    |

###### 生成与缓存策略

- 同一文件（相同 hash）并发请求只生成一次
- 生成任务受 `thumbnailConcurrency` 限制，PDF / 视频额外受 `thumbnailHeavyConcurrency` 限制
- 缓存先写临时文件再 rename，多进程共享目录时不会读到写了一半的文件
- 每次准备生成前检查缓存容量，超过 `thumbnailMaxCacheSize` 时后台清理：按最久未使用删到上限的 80%，并清掉残留临时文件与过期失败标记
- OSS 文件：图片先落临时文件；PDF / 视频优先用 `ossAdapter.getFileLink` 的签名 URL 按需读取片段

###### 内存建议

- 默认配置下 Node 进程峰值额外占用约 600MB（3 个图片任务各约 160MB + 1 个 PDF 任务）；内存紧张时调小 `thumbnailConcurrency` 或 `thumbnailMaxPixels`
- Linux glibc 环境下 sharp 长期运行可能因内存碎片导致常驻内存只涨不降，生产环境建议使用 jemalloc（如 `LD_PRELOAD`）或 Alpine（musl）镜像

###### 前端用法

接口需要鉴权，若鉴权依赖请求头（token），`<img src>` 无法携带。改用批量接口：返回的 `ok` 结果本身就是 data URL，直接赋给 `src` 即可，不需要 objectURL 也就不需要 `revoke`。`@kne-components/components-file-manager` 的 `createThumbnailLoader` 就是这个策略——同一轮渲染内的 id 合并成一批，满 10 个或下一 tick 发送，最多 2 批在途：

```javascript
const fetchThumbnails = async (ids, headers) => {
  const res = await fetch(`${prefix}/thumbnails`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids: ids.slice(0, 10) })
  });
  // 旧版服务端（3.1.x）没有这个路由，返回 404；此时前端应整体停用缩略图，回退为类型图标
  if (!res.ok) return null;
  const { code, data } = await res.json();
  if (code !== 0) return null;
  // data[id].status：ok 直接用 data；none 回退类型图标且不再请求；pending 稍后重试
  return data;
};
```

---

#### 文件列表查询

##### `POST /api/v1/static/file-list`

查询指定条件下的文件列表（支持分页和筛选）

##### 认证要求

- 需要 `file:mange` 权限
- 通过 JWT 认证

##### 请求参数

###### Body 参数 (application/json)

| 参数                 | 类型       | 必填 | 描述                  | 默认值 | 示例                |
|--------------------|----------|----|---------------------|-----|-------------------|
| `perPage`          | number   | 否  | 每页显示数量              | 20  | `10`              |
| `currentPage`      | number   | 否  | 当前页码                | 1   | `2`               |
| `filter`           | object   | 否  | 筛选条件                | -   | -                 |
| `filter.namespace` | string   | 否  | 文件分类命名空间            | -   | `"user-docs"`     |
| `filter.size`      | number[] | 否  | 文件大小范围[min,max]（字节） | -   | `[1024, 1048576]` |
| `filter.filename`  | string   | 否  | 文件名模糊匹配             | -   | `"report.pdf"`    |

###### 请求示例

```bash
curl -X POST \
  -H "Authorization: Bearer <JWT_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "perPage": 10,
    "currentPage": 2,
    "filter": {
      "namespace": "project-files",
      "size": [1024, 1048576],
      "filename": "report"
    }
  }' \
  "http://localhost:3000/api/v1/static/file-list"
```

###### 响应状态码

| 状态码 | 描述      |
|-----|---------|
| 200 | 查询成功    |
| 400 | 参数验证失败  |
| 401 | 未授权访问   |
| 500 | 服务器内部错误 |

###### 筛选逻辑说明

1. **命名空间筛选**：精确匹配传入的 `namespace` 值
2. **文件大小筛选**：
    - 数组第一个元素为最小值
    - 数组第二个元素为最大值
3. **文件名筛选**：使用 `LIKE %value%` 模糊匹配

###### 分页说明

- 分页计算：`offset = (currentPage - 1) * perPage`
- 建议每页数量不超过 100 条
- 页码从 1 开始计数

---

#### 文件删除接口

##### `DELETE /api/v1/static/:fileId`

删除指定文件

###### 认证要求

- 需要 `file:write` 权限

###### 请求参数

| 参数     | 位置   | 类型     | 必填 | 描述       | 示例       |
|--------|------|--------|----|----------|----------|
| fileId | path | string | 是  | 要删除的文件ID | `abc123` |

###### 请求示例

```bash
curl -X DELETE \
  -H "Authorization: Bearer <JWT_TOKEN>" \
  "http://localhost:3000/api/v1/static/abc123"
```

###### 响应状态码

| 状态码 | 描述     |
|-----|--------|
| 204 | 文件删除成功 |
| 404 | 文件不存在  |
| 500 | 服务器错误  |

---

#### 文件信息接口

##### `GET /api/v1/static/:fileId`

获取文件详细信息

###### 认证要求

- 需要 `file:read` 权限

###### 请求参数

| 参数     | 位置   | 类型     | 必填 | 描述       | 示例       |
|--------|------|--------|----|----------|----------|
| fileId | path | string | 是  | 要查询的文件ID | `abc123` |

###### 请求示例

```bash
curl -X GET \
  -H "Authorization: Bearer <JWT_TOKEN>" \
  "http://localhost:3000/api/v1/static/abc123"
```

###### 响应示例

```json
{
  "id": "abc123",
  "name": "document.pdf",
  "size": 102400,
  "mimeType": "application/pdf",
  "createdAt": "2023-01-01T00:00:00Z",
  "url": "/api/v1/static/file/documents/abc123.pdf"
}
```

---

#### 接口使用说明

1. **认证方式**：
    - 所有接口都需要在 Header 中添加 `Authorization: Bearer <JWT_TOKEN>`
    - JWT 需要包含相应的权限声明

2. **命名空间规则**：
    - 命名空间支持字母、数字和下划线组合
    - 未指定时使用默认命名空间

3. **文件大小限制**：
    - 默认最大 500MB
    - 可在服务端配置中调整

4. **错误处理**：
    - 所有错误响应都包含标准格式的 error 字段
    - 客户端应检查状态码而非仅依赖响应体

> 注意：实际 API 路径前缀会根据配置的 `prefix` 参数变化