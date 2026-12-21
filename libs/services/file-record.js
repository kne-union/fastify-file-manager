const fp = require('fastify-plugin');
const fs = require('fs-extra');
const crypto = require('node:crypto');
const path = require('node:path');
const { NotFound } = require('http-errors');
const os = require('node:os');
const { Readable } = require('node:stream');
const compressing = require('compressing');
const { glob } = require('glob');
const MimeTypes = require('mime-types');
const { resolveRemoteRead } = require('../storage/shared');

module.exports = fp(async (fastify, fastifyOptions) => {
  const { models, services } = fastify.fileManager;
  const { Op } = fastify.sequelize.Sequelize;

  const sanitizeFilename = filename => filename.replace(/[\\/:*?"<>|\0]/g, '_');

  const isUuid = value =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));

  const detail = async ({ id, uuid, namespace }) => {
    const key = String(id || uuid || '')
      .split('?')[0]
      .trim();
    if (!key) {
      throw new Error('文件不存在');
    }

    let file = null;
    // uuid 列是 UUID 类型：非 uuid 字符串会直接抛 invalid input syntax，不能先查再 fallback
    if (isUuid(key)) {
      file = await models.fileRecord.findOne({
        where: { uuid: key }
      });
    } else {
      // 兼容历史节点把主键写进 options.fileId / 接口传主键；UUID 未命中时禁止 findByPk(uuid)（bigint 列会 500）
      file = await models.fileRecord.findByPk(key);
    }

    if (!file) {
      throw new Error('文件不存在');
    }

    return file;
  };
  const uploadToFileSystem = async ({ id, file, namespace, options }) => {
    const { encoding, mimetype } = file;
    const filename = sanitizeFilename(file.filename);
    const hash = crypto.createHash('md5');
    const extension = path.extname(filename);
    const tmpPath = path.resolve(os.tmpdir(), `temp_${filename}_${crypto.randomBytes(6).toString('hex')}`);
    let fileSize = 0;
    if (file.file) {
      const writeStream = fs.createWriteStream(tmpPath);
      await new Promise((resolve, reject) => {
        const cleanup = () => {
          file.file.removeAllListeners();
          writeStream.removeAllListeners();
        };

        const handleError = err => {
          cleanup();
          reject(err);
        };

        writeStream.on('error', handleError);
        writeStream.on('drain', () => {
          file.file.resume();
        });

        file.file.on('data', chunk => {
          hash.update(chunk);
          const canWrite = writeStream.write(chunk);
          if (!canWrite) {
            file.file.pause();
          }
          fileSize += chunk.length;
        });

        file.file.on('end', () => {
          writeStream.end();
        });

        file.file.on('error', handleError);
        writeStream.on('finish', () => {
          cleanup();
          resolve();
        });
      });
    } else if (file.toBuffer || file.buffer) {
      const buffer = file.toBuffer ? await file.toBuffer() : file.buffer;
      hash.update(buffer);
      await fs.writeFile(tmpPath, buffer);
      fileSize = buffer.byteLength;
    } else if (file.filepath) {
      const readStream = fs.createReadStream(file.filepath);
      await new Promise((resolve, reject) => {
        readStream.on('data', chunk => hash.update(chunk));
        readStream.on('end', resolve);
        readStream.on('error', reject);
      });
      await fs.copy(file.filepath, tmpPath);
      const stat = await fs.stat(tmpPath);

      fileSize = stat.size;
    } else {
      throw new Error('文件类型不支持');
    }

    const digest = hash.digest('hex');

    let storageType;
    const ossServices = fastifyOptions.ossAdapter();
    if (typeof ossServices.uploadFile === 'function') {
      // 使用流上传到OSS
      const readStream = fs.createReadStream(tmpPath);
      await ossServices.uploadFileStream({ stream: readStream, filename: `${digest}${extension}` });
      storageType = 'oss';
    } else {
      // 使用流写入本地文件
      const filepath = path.resolve(fastifyOptions.root, `${digest}${extension}`);
      const writeStream = fs.createWriteStream(filepath);
      const readStream = fs.createReadStream(tmpPath);
      await new Promise((resolve, reject) => {
        readStream.pipe(writeStream).on('finish', resolve).on('error', reject);
      });
      storageType = 'local';
    }

    //清除临时文件
    fs.remove(tmpPath).catch(console.error);

    const outputFile = await (async create => {
      if (!id) {
        return await create();
      }
      const file = await detail({ id });
      file.filename = filename;
      file.encoding = encoding;
      file.mimetype = mimetype;
      file.hash = digest;
      file.size = fileSize;
      file.storageType = storageType;
      file.options = options;
      await file.save();
      return file;
    })(() =>
      models.fileRecord.create({
        filename,
        namespace: namespace || fastifyOptions.namespace,
        encoding,
        mimetype,
        hash: digest,
        size: fileSize,
        storageType,
        options
      })
    );
    return Object.assign({}, outputFile.get({ plain: true }), { id: outputFile.uuid });
  };

  const uploadFromUrl = async ({ id, url, filename: originFilename, namespace, options }) => {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error('下载文件失败');
    }

    const nodeStream = new Readable({
      read() {
        // 空实现，数据通过push方法手动添加
      }
    });

    const reader = response.body.getReader();
    const readChunk = async () => {
      try {
        const { done, value } = await reader.read();
        if (done) {
          nodeStream.push(null);
          return;
        }
        nodeStream.push(value);
        readChunk();
      } catch (err) {
        nodeStream.emit('error', err);
      }
    };
    readChunk().catch(err => {
      throw err;
    });

    let filename = path.basename(url).split('?')[0];

    const contentDisposition = response.headers.get('content-disposition');

    if (contentDisposition) {
      const filenameMatch = contentDisposition.match(/filename="?(.+)"?/i);
      if (filenameMatch && filenameMatch[1]) {
        filename = filenameMatch[1];
      }
    }

    if (originFilename) {
      filename = originFilename;
    }

    const searchParams = new URLSearchParams(url.split('?')[1]);
    if (searchParams.get('filename')) {
      filename = searchParams.get('filename');
    }

    const tempFile = {
      filename: sanitizeFilename(filename),
      mimetype: response.headers.get('content-type'),
      encoding: 'binary',
      file: nodeStream
    };
    return await uploadToFileSystem({ id, file: tempFile, namespace, options });
  };

  const getFileUrl = async ({ id, namespace }) => {
    const file = await detail({ id, namespace });
    const extension = path.extname(file.filename);
    const remote = resolveRemoteRead(fastifyOptions);
    if (file.storageType === 'oss' && typeof remote.getFileLink !== 'function') {
      throw new Error('ossAdapter未正确配置无法读取oss类型存储文件');
    }
    if (file.storageType === 'oss') {
      return await remote.getFileLink({ filename: `${file.hash}${extension}` });
    }

    if (!(await fs.exists(`${fastifyOptions.root}/${file.hash}${extension}`))) {
      throw new NotFound();
    }
    return `${fastifyOptions.prefix}/file/${file.hash}${extension}?filename=${file.filename}`;
  };

  const getFileInfo = async ({ id, namespace }) => {
    const file = await detail({ id, namespace });
    const extension = path.extname(file.filename);
    const targetFileName = `${file.hash}${extension}`;
    const remote = resolveRemoteRead(fastifyOptions);
    if (file.storageType === 'oss' && typeof remote.downloadFile !== 'function') {
      throw new Error('ossAdapter未正确配置无法读取oss类型存储文件');
    }
    let targetFile;
    if (file.storageType === 'oss') {
      targetFile = await remote.downloadFile({ filename: targetFileName });
    }
    return Object.assign({}, file.get({ pain: true }), {
      id: file.uuid,
      filePath: targetFileName,
      targetFile
    });
  };

  const getFileList = async ({ filter = {}, namespace, currentPage, perPage }) => {
    const queryFilter = {};

    if (filter?.filename) {
      queryFilter.filename = {
        [Op.like]: `%${filter.filename}%`
      };
    }
    if (filter?.size && filter.size.length > 0) {
      queryFilter.size = {};
      if (filter.size[0]) {
        queryFilter.size[Op.gt] = filter.size[0] * 1024;
      }
      if (filter.size[1]) {
        queryFilter.size[Op.lt] = filter.size[1] * 1024;
      }
    }
    if (filter?.namespace) {
      queryFilter.namespace = {
        [Op.like]: `%${filter.namespace}%`
      };
    }
    if (namespace) {
      queryFilter.namespace = namespace;
    }

    if (filter?.id) {
      queryFilter.uuid = filter.id;
    }

    ['createdAt', 'updatedAt'].forEach(name => {
      if (filter?.[name]) {
        if (filter[name].startTime && filter[name].endTime) {
          queryFilter[name] = {
            [Op.between]: [filter[name].startTime, filter[name].endTime]
          };
        }
        if (filter[name].startTime && !filter[name].endTime) {
          queryFilter[name] = {
            [Op.gte]: filter[name].startTime
          };
        }
        if (!filter[name].startTime && filter[name].endTime) {
          queryFilter[name] = {
            [Op.lte]: filter[name].endTime
          };
        }
      }
    });

    const { count, rows } = await models.fileRecord.findAndCountAll({
      where: queryFilter,
      offset: perPage * (currentPage - 1),
      limit: perPage,
      order: [['createdAt', 'desc']]
    });
    return {
      pageData: rows.map(item => Object.assign({}, item.get({ plain: true }), { id: item.uuid })),
      totalCount: count
    };
  };

  const deleteFiles = async ({ ids }) => {
    await models.fileRecord.destroy({
      where: {
        uuid: {
          [Op.in]: ids.map(str => str.split('?')[0])
        }
      }
    });
  };

  const renameFile = async ({ id, filename }) => {
    const file = await detail({ id });
    filename = sanitizeFilename(filename);
    if (!path.extname(filename) && path.extname(file.filename)) {
      filename += path.extname(file.filename);
    }
    file.filename = filename;
    await file.save();
  };

  // 用已上传的 source 文件覆盖 id 文件的内容（id 不变），随后移除 source 记录及上传时自动挂载的 linked 节点；
  // 存储对象按 hash + 扩展名定位且删除为软删除，source 记录移除后对象仍由 id 文件引用
  const replaceByFile = async ({ id, sourceId }) => {
    const file = await detail({ id });
    const source = await detail({ id: sourceId });
    if (String(file.uuid) === String(source.uuid)) {
      throw new Error('替换文件不能与原文件相同');
    }
    file.filename = source.filename;
    file.encoding = source.encoding;
    file.mimetype = source.mimetype;
    file.hash = source.hash;
    file.size = source.size;
    file.storageType = source.storageType;
    file.options = source.options;
    await file.save();
    await source.destroy();
    if (services.folder?.detachFile) {
      await services.folder.detachFile({ fileId: source.uuid });
    }
    return Object.assign({}, file.get({ plain: true }), { id: file.uuid });
  };

  const getFileBlob = async ({ id, namespace }) => {
    const file = await detail({ id, namespace });
    if (!file) {
      throw new Error('文件不存在');
    }

    const extension = path.extname(file.filename);
    const targetFileName = `${file.hash}${extension}`;
    const remote = resolveRemoteRead(fastifyOptions);

    let buffer;
    if (file.storageType === 'oss') {
      if (typeof remote.downloadFile !== 'function') {
        throw new Error('ossAdapter未正确配置无法读取oss类型存储文件');
      }
      buffer = await remote.downloadFile({ filename: targetFileName });
    } else {
      const filePath = path.resolve(fastifyOptions.root, targetFileName);
      if (!(await fs.exists(filePath))) {
        throw new NotFound();
      }
      buffer = await fs.readFile(filePath);
    }

    return Object.assign({}, file.get({ plain: true }), {
      id: file.uuid,
      buffer
    });
  };

  const getFileReadStream = file => {
    const extension = path.extname(file.filename);
    const targetFileName = `${file.hash}${extension}`;
    const remote = resolveRemoteRead(fastifyOptions);
    if (file.storageType === 'oss') {
      if (typeof remote.getFileStream !== 'function') {
        throw new Error('ossAdapter未正确配置无法读取oss类型存储文件');
      }
      return remote.getFileStream({ filename: targetFileName });
    } else {
      const filePath = path.resolve(fastifyOptions.root, targetFileName);
      return fs.createReadStream(filePath);
    }
  };

  const getFileStream = async ({ id }) => {
    const file = await detail({ id });
    return getFileReadStream(file);
  };

  const getCompressFileStream = async ({ ids, type = 'zip' }) => {
    const fileList = await models.fileRecord.findAll({
      where: {
        uuid: {
          [Op.in]: ids.map(str => str.split('?')[0])
        }
      }
    });
    const tmpPath = path.resolve(os.tmpdir(), `temp_compress_file_${crypto.randomBytes(6).toString('hex')}`);
    await fs.mkdir(tmpPath);
    const files = [];
    for (const file of fileList) {
      try {
        const fileStream = await getFileReadStream(file);
        const filepath = path.resolve(tmpPath, file.filename);
        const writeStream = fs.createWriteStream(filepath);
        fileStream.pipe(writeStream);
        await new Promise((resolve, reject) => {
          writeStream.on('finish', resolve);
          writeStream.on('error', reject);
        });
        files.push(filepath);
      } catch (error) {
        console.warn(`skip invalid file: ${file.uuid}`, error.message);
      }
    }
    if (files.length === 0) {
      throw new Error('No valid files to compress');
    }
    const compressStream = new compressing[type].Stream();
    files.forEach(filepath => {
      compressStream.addEntry(path.resolve(filepath));
    });
    compressStream.on('error', () => {
      fs.remove(tmpPath).catch(console.error);
    });
    compressStream.on('end', () => {
      fs.remove(tmpPath).catch(console.error);
    });
    return compressStream;
  };

  const getCompressFileBlob = async (...args) => {
    const compressStream = await getCompressFileStream(...args);
    const chunks = [];
    return new Promise((resolve, reject) => {
      compressStream.on('data', chunk => chunks.push(chunk));
      compressStream.on('end', () => resolve(Buffer.concat(chunks)));
      compressStream.on('error', reject);
    });
  };

  //文件解压缩
  const uncompressFile = async ({ id, type = 'zip', namespace, globOptions = '**/*' }) => {
    const file = await detail({ id });
    const fileStream = await getFileReadStream(file);
    const tmpPath = path.resolve(os.tmpdir(), `temp_${id}_${crypto.randomBytes(6).toString('hex')}`);
    await compressing[type].uncompress(fileStream, tmpPath);
    const files = await glob(globOptions, {
      cwd: tmpPath,
      nodir: true
    });
    //将文件上传到文件系统
    const fileList = [];
    for (let dir of files) {
      const filepath = path.resolve(tmpPath, dir);
      const filename = path.basename(dir);
      const mimetype = MimeTypes.lookup(filepath) || 'application/octet-stream';
      const file = await uploadToFileSystem({
        file: {
          filename,
          mimetype,
          encoding: 'binary',
          filepath
        },
        filename,
        namespace
      });
      fileList.push({
        dir,
        file
      });
    }
    fs.remove(tmpPath).catch(console.error);
    return fileList;
  };

  const getFileInstance = async ({ id, uuid }) => {
    return detail({ id, uuid });
  };

  Object.assign(services, {
    uploadToFileSystem,
    uploadFromUrl,
    getFileUrl,
    getFileInfo,
    getFileList,
    deleteFiles,
    renameFile,
    replaceByFile,
    getFileBlob,
    getFileStream,
    getFileReadStream,
    getCompressFileStream,
    getCompressFileBlob,
    uncompressFile,
    getFileInstance, // 兼容之前api，后面可能会删掉
    fileRecord: {
      uploadToFileSystem,
      uploadFromUrl,
      getFileUrl,
      getFileInfo,
      getFileList,
      deleteFiles,
      renameFile,
      replaceByFile,
      getFileBlob,
      getFileStream,
      getFileReadStream,
      getCompressFileStream,
      getCompressFileBlob,
      uncompressFile,
      getFileInstance
    }
  });
});
