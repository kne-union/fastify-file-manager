const fp = require('fastify-plugin');

module.exports = fp(async (fastify, fastifyOptions) => {
  if (fastifyOptions.enableFolder === false) {
    return;
  }

  const groupName = fastifyOptions.groupName || 'file-manager-folder';
  const group = fastify[groupName];
  if (!group?.services) {
    throw new Error(`文件夹功能未就绪：缺少内部 group 命名空间 fastify['${groupName}']`);
  }

  const { services } = fastify.fileManager;
  const groupServices = group.services;

  const getNodeKind = node => {
    const kind = node?.options?.kind;
    if (kind === 'file' || kind === 'folder') {
      return kind;
    }
    return node?.options?.fileId ? 'file' : 'folder';
  };

  const isUuidLike = value =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));

  const resolveRecordFileId = record => {
    if (!record) {
      return '';
    }
    const uuid = typeof record.getDataValue === 'function' ? record.getDataValue('uuid') : record.uuid;
    if (uuid) {
      return String(uuid);
    }
    const id = typeof record.getDataValue === 'function' ? record.getDataValue('id') : record.id;
    return String(id || '');
  };

  const findChildByName = async ({ type, parentId, name, language, tenantId }) => {
    const where = Object.assign(
      { type, parentId: parentId || null, name },
      language ? { language } : {},
      tenantId != null ? { tenantId } : {}
    );
    // 并发创建产生同名脏数据时，稳定取最早一条
    const node = await group.models.tag.findOne({ where, order: [['id', 'ASC']] });
    return node ? (typeof node.get === 'function' ? node.get({ plain: true }) : node) : null;
  };

  /** 重名时在扩展名前加 [_时间戳]，如 avatar.png → avatar[_1712345678901].png */
  const withTimestampSuffix = name => {
    const str = String(name || 'file');
    const lastDot = str.lastIndexOf('.');
    const hasExt = lastDot > 0 && lastDot < str.length - 1;
    const base = hasExt ? str.slice(0, lastDot) : str;
    const ext = hasExt ? str.slice(lastDot) : '';
    return `${base}[_${Date.now()}]${ext}`;
  };

  const allocateUniqueSiblingName = async ({ type, parentId, name, language, tenantId, existingNames }) => {
    const taken = async candidate => {
      if (existingNames && existingNames.has(String(candidate))) {
        return true;
      }
      const existing = await findChildByName({
        type,
        parentId: parentId || null,
        name: candidate,
        language,
        tenantId
      });
      return !!existing;
    };

    let candidate = String(name || 'file');
    if (!(await taken(candidate))) {
      return candidate;
    }
    for (let i = 0; i < 5; i++) {
      candidate = withTimestampSuffix(name);
      if (!(await taken(candidate))) {
        return candidate;
      }
    }
    return withTimestampSuffix(`${name}_${Math.random().toString(36).slice(2, 8)}`);
  };

  const assertUniqueSiblingName = async ({ type, parentId, name, language, tenantId, excludeId }) => {
    const existing = await findChildByName({ type, parentId: parentId || null, name, language, tenantId });
    if (existing && String(existing.id) !== String(excludeId || '')) {
      throw new Error(`同一文件夹下已存在同名文件或文件夹：${name}`);
    }
  };

  const collectFileIds = nodes => {
    const ids = [];
    const walk = list => {
      (list || []).forEach(node => {
        const plain = typeof node.get === 'function' ? node.get({ plain: true }) : node;
        if (getNodeKind(plain) === 'file' && plain.options?.fileId) {
          ids.push(plain.options.fileId);
        }
        if (plain.children?.length) {
          walk(plain.children);
        }
      });
    };
    walk(nodes);
    return ids;
  };

  const loadFileMap = async fileIds => {
    const uniqueIds = [...new Set((fileIds || []).map(String).filter(Boolean))];
    const fileMap = new Map();
    await Promise.all(
      uniqueIds.map(async id => {
        try {
          const file = await services.fileRecord.getFileInstance({ id });
          fileMap.set(String(id), file);
        } catch (e) {
          // 文件记录缺失时仍返回节点
        }
      })
    );
    return fileMap;
  };

  const applyFileMeta = (node, fileMap) => {
    const plain = { ...node };
    const kind = getNodeKind(plain);
    plain.options = Object.assign({}, plain.options, { kind });
    if (kind === 'file' && plain.options.fileId) {
      const file = fileMap.get(String(plain.options.fileId));
      if (file) {
        plain.options = Object.assign({}, plain.options, {
          size: file.size,
          mimetype: file.mimetype,
          filename: file.filename
        });
        if (file.createdAt) {
          plain.createdAt = file.createdAt;
        }
        if (file.updatedAt) {
          plain.updatedAt = file.updatedAt;
        }
      }
    }
    return plain;
  };

  const enrichTree = async tree => {
    const fileIds = collectFileIds(tree);
    const fileMap = fileIds.length === 0 ? new Map() : await loadFileMap(fileIds);

    const mapNode = node => {
      const plain = applyFileMeta(node, fileMap);
      if (node.children?.length) {
        plain.children = node.children.map(mapNode);
      }
      return plain;
    };

    return (tree || []).map(mapNode);
  };

  const enrichNodes = async nodes => {
    const list = nodes || [];
    const fileIds = list
      .filter(node => getNodeKind(node) === 'file' && node.options?.fileId)
      .map(node => node.options.fileId);
    const fileMap = await loadFileMap(fileIds);
    return list.map(node => applyFileMeta(node, fileMap));
  };

  const filterFoldersOnly = tree =>
    (tree || [])
      .filter(node => getNodeKind(node) === 'folder')
      .map(node => {
        const plain = { ...node };
        plain.options = Object.assign({}, plain.options, { kind: 'folder' });
        plain.children = filterFoldersOnly(node.children);
        return plain;
      });

  const sortSiblingNodes = (left, right) => {
    const leftIsFolder = getNodeKind(left) === 'folder' ? 0 : 1;
    const rightIsFolder = getNodeKind(right) === 'folder' ? 0 : 1;
    if (leftIsFolder !== rightIsFolder) {
      return leftIsFolder - rightIsFolder;
    }
    return String(left.name || '').localeCompare(String(right.name || ''), undefined, {
      numeric: true,
      sensitivity: 'base'
    });
  };

  const getTree = async ({ type, language, tenantId, kind }) => {
    if (!type) {
      throw new Error('必须传入类型');
    }
    const tree = await groupServices.groupList({ type, language, output: 'tree', tenantId });
    const enriched = await enrichTree(tree);
    if (kind === 'folder' || kind === 'foldersOnly') {
      return filterFoldersOnly(enriched);
    }
    return enriched;
  };

  const getList = async ({ type, parentId, currentPage = 1, perPage = 20, keyword, language, tenantId }) => {
    if (!type) {
      throw new Error('必须传入类型');
    }
    const { Op } = fastify.sequelize.Sequelize;
    const page = Math.max(1, Number(currentPage) || 1);
    const size = Math.min(200, Math.max(1, Number(perPage) || 20));
    const where = Object.assign(
      { type, parentId: parentId || null },
      language ? { language } : {},
      tenantId != null ? { tenantId } : {}
    );
    const trimmedKeyword = String(keyword || '').trim();
    if (trimmedKeyword) {
      where.name = { [Op.like]: `%${trimmedKeyword}%` };
    }

    const rows = await group.models.tag.findAll({ where });
    const plainRows = rows
      .map(item => (typeof item.get === 'function' ? item.get({ plain: true }) : item))
      .sort(sortSiblingNodes);
    const totalCount = plainRows.length;
    const start = (page - 1) * size;
    const pageRows = plainRows.slice(start, start + size);
    const pageData = await enrichNodes(pageRows);
    return { pageData, totalCount };
  };

  const mkdir = async ({ type, name, parentId, language, tenantId }) => {
    if (!type) {
      throw new Error('必须传入类型');
    }
    if (!name) {
      throw new Error('必须传入文件夹名称');
    }
    await assertUniqueSiblingName({ type, parentId: parentId || null, name, language, tenantId });
    const tag = await groupServices.save({
      type,
      name,
      parentId: parentId || null,
      language,
      tenantId,
      options: { kind: 'folder' }
    });
    return typeof tag.get === 'function' ? tag.get({ plain: true }) : tag;
  };

  const upload = async ({ type, path: folderPath = '', file, namespace, language, tenantId }) => {
    if (!type) {
      throw new Error('必须传入类型');
    }
    if (!file) {
      throw new Error('不能获取到上传文件');
    }

    const targetParentId = await ensurePath({ type, path: folderPath, language, tenantId });

    const uniqueName = await allocateUniqueSiblingName({
      type,
      parentId: targetParentId,
      name: file.filename,
      language,
      tenantId
    });

    const record = await services.fileRecord.uploadToFileSystem({
      file: Object.assign({}, file, { filename: uniqueName }),
      namespace: namespace || fastifyOptions.namespace
    });

    const tag = await groupServices.save({
      type,
      name: record.filename,
      parentId: targetParentId,
      language,
      tenantId,
      options: {
        kind: 'file',
        fileId: resolveRecordFileId(record),
        size: record.size,
        mimetype: record.mimetype
      }
    });

    const plain = typeof tag.get === 'function' ? tag.get({ plain: true }) : tag;
    return Object.assign({}, plain, { file: record });
  };

  // 移除所有业务域中引用该文件的 linked 文件节点，不删文件实体；非 linked 节点保留
  const detachFile = async ({ fileId }) => {
    if (!fileId) {
      return 0;
    }
    const rows = await group.models.tag.findAll({ where: { options: { fileId: String(fileId) } } });
    let count = 0;
    for (const row of rows) {
      const plain = typeof row.get === 'function' ? row.get({ plain: true }) : row;
      if (getNodeKind(plain) !== 'file' || plain.options?.linked !== true) {
        continue;
      }
      await row.destroy();
      count += 1;
    }
    return count;
  };

  const remove = async ({ type, id, language, tenantId }) => {
    if (!type) {
      throw new Error('必须传入类型');
    }
    if (!id) {
      throw new Error('必须传入节点 id');
    }

    const root = await groupServices.detail({ id, type, language, tenantId });
    if (!root) {
      throw new Error('节点不存在');
    }

    const descendantIds = await groupServices.getDescendantIds({ id, type, language, tenantId });
    const fileIds = [];

    for (const nodeId of descendantIds) {
      const node = await groupServices.detail({ id: nodeId, type, language, tenantId });
      if (!node) {
        continue;
      }
      const plain = typeof node.get === 'function' ? node.get({ plain: true }) : node;
      // linked 节点只删树，不删文件库实体
      if (getNodeKind(plain) === 'file' && plain.options?.fileId && plain.options?.linked !== true) {
        fileIds.push(plain.options.fileId);
      }
    }

    if (fileIds.length > 0) {
      await services.fileRecord.deleteFiles({ ids: [...new Set(fileIds)] });
    }

    // 先删子孙再删根，避免残留
    const orderedIds = descendantIds.slice().reverse();
    for (const nodeId of orderedIds) {
      await groupServices.remove({ id: nodeId, type, language, tenantId });
    }

    return {};
  };

  const move = async ({ type, ids, parentId, language, tenantId }) => {
    if (!type) {
      throw new Error('必须传入类型');
    }
    const idList = Array.isArray(ids) ? ids.filter(Boolean) : ids ? [ids] : [];
    if (idList.length === 0) {
      throw new Error('必须传入节点 id');
    }

    const targetParentId = parentId || null;
    if (targetParentId) {
      const parent = await groupServices.detail({ id: targetParentId, type, language, tenantId });
      if (!parent) {
        throw new Error('目标文件夹不存在');
      }
      const parentPlain = typeof parent.get === 'function' ? parent.get({ plain: true }) : parent;
      if (getNodeKind(parentPlain) !== 'folder') {
        throw new Error('只能移动到文件夹');
      }
    }

    const results = [];
    for (const id of idList) {
      const node = await groupServices.detail({ id, type, language, tenantId });
      if (!node) {
        throw new Error(`节点不存在: ${id}`);
      }
      const plain = typeof node.get === 'function' ? node.get({ plain: true }) : node;
      await assertUniqueSiblingName({
        type,
        parentId: targetParentId,
        name: plain.name,
        language,
        tenantId,
        excludeId: plain.id
      });
      const tag = await groupServices.save({
        id,
        type,
        parentId: targetParentId,
        language,
        tenantId
      });
      results.push(typeof tag.get === 'function' ? tag.get({ plain: true }) : tag);
    }
    return results;
  };

  const listDirectChildren = async ({ type, parentId, language, tenantId }) => {
    const where = Object.assign(
      { type, parentId: parentId || null },
      language ? { language } : {},
      tenantId != null ? { tenantId } : {}
    );
    const rows = await group.models.tag.findAll({ where });
    return rows.map(item => (typeof item.get === 'function' ? item.get({ plain: true }) : item));
  };

  const copyNodeRecursive = async ({ type, sourceId, parentId, language, tenantId }) => {
    const node = await groupServices.detail({ id: String(sourceId), type, language, tenantId });
    if (!node) {
      throw new Error(`节点不存在: ${sourceId}`);
    }
    const plain = typeof node.get === 'function' ? node.get({ plain: true }) : node;
    await assertUniqueSiblingName({
      type,
      parentId: parentId || null,
      name: plain.name,
      language,
      tenantId
    });

    if (getNodeKind(plain) === 'folder') {
      const created = await mkdir({
        type,
        name: plain.name,
        parentId: parentId || null,
        language,
        tenantId
      });
      const children = await listDirectChildren({ type, parentId: plain.id, language, tenantId });
      for (const child of children) {
        await copyNodeRecursive({
          type,
          sourceId: child.id,
          parentId: created.id,
          language,
          tenantId
        });
      }
      return created;
    }

    const fileId = plain.options?.fileId;
    if (!fileId) {
      throw new Error(`文件节点缺少 fileId: ${plain.name}`);
    }
    const tag = await groupServices.save({
      type,
      name: plain.name,
      parentId: parentId || null,
      language,
      tenantId,
      options: {
        kind: 'file',
        fileId,
        size: plain.options?.size,
        mimetype: plain.options?.mimetype,
        linked: true
      }
    });
    return typeof tag.get === 'function' ? tag.get({ plain: true }) : tag;
  };

  const copy = async ({ type, ids, parentId, language, tenantId }) => {
    if (!type) {
      throw new Error('必须传入类型');
    }
    const idList = Array.isArray(ids) ? ids.filter(Boolean) : ids ? [ids] : [];
    if (idList.length === 0) {
      throw new Error('必须传入节点 id');
    }

    const targetParentId = parentId || null;
    if (targetParentId) {
      const parent = await groupServices.detail({ id: targetParentId, type, language, tenantId });
      if (!parent) {
        throw new Error('目标文件夹不存在');
      }
      const parentPlain = typeof parent.get === 'function' ? parent.get({ plain: true }) : parent;
      if (getNodeKind(parentPlain) !== 'folder') {
        throw new Error('只能复制到文件夹');
      }
    }

    const results = [];
    for (const id of idList) {
      if (targetParentId) {
        const descendantIds = await groupServices.getDescendantIds({
          id: String(id),
          type,
          language,
          tenantId
        });
        if (descendantIds.map(String).includes(String(targetParentId))) {
          throw new Error('不能复制到自身或其子文件夹');
        }
      }
      results.push(
        await copyNodeRecursive({
          type,
          sourceId: id,
          parentId: targetParentId,
          language,
          tenantId
        })
      );
    }
    return results;
  };

  const rename = async ({ type, id, name, language, tenantId }) => {
    if (!type) {
      throw new Error('必须传入类型');
    }
    if (!id) {
      throw new Error('必须传入节点 id');
    }
    if (!name) {
      throw new Error('必须传入名称');
    }

    const node = await groupServices.detail({ id: String(id), type, language, tenantId });
    if (!node) {
      throw new Error('节点不存在');
    }
    const plain = typeof node.get === 'function' ? node.get({ plain: true }) : node;
    await assertUniqueSiblingName({
      type,
      parentId: plain.parentId || null,
      name,
      language,
      tenantId,
      excludeId: plain.id
    });
    // 直接 update，避免 group.save 在查不到 id 时误走创建
    await node.update({ name });
    const tag = await groupServices.detail({ id: String(id), type, language, tenantId });

    // linked 节点只改树显示名，不改文件库实体
    if (getNodeKind(plain) === 'file' && plain.options?.fileId && plain.options?.linked !== true) {
      try {
        await services.fileRecord.renameFile({ id: plain.options.fileId, filename: name });
      } catch (e) {
        // 树节点已改名；文件记录缺失时不阻断
      }
    }

    return typeof tag.get === 'function' ? tag.get({ plain: true }) : tag || Object.assign({}, plain, { name });
  };

  const normalizePathSegments = folderPath =>
    String(folderPath || '')
      .replace(/\\/g, '/')
      .split('/')
      .map(segment => segment.trim())
      .filter(segment => segment && segment !== '.' && segment !== '..');

  // 同进程并发 ensurePath 串行化（如数字人横竖屏同时上传），跨进程仍靠下方 catch + 回查
  const ensurePathChains = new Map();

  /**
   * 按路径逐级确保文件夹存在（不存在则创建），返回叶子文件夹 id；空路径返回 null（根目录）
   * 并发 ensurePath 同一路径时，mkdir 可能撞同名；捕获后重新 find，保证幂等
   */
  const ensurePath = async ({ type, path: folderPath, language, tenantId }) => {
    if (!type) {
      throw new Error('必须传入类型');
    }
    const lockKey = `${type}:${tenantId ?? ''}:${language ?? ''}:${normalizePathSegments(folderPath).join('/')}`;
    const previous = ensurePathChains.get(lockKey) || Promise.resolve();
    let release;
    const gate = new Promise(resolve => {
      release = resolve;
    });
    const tail = previous.catch(() => {}).then(() => gate);
    ensurePathChains.set(lockKey, tail);

    await previous.catch(() => {});
    try {
      const segments = normalizePathSegments(folderPath);
      let parentId = null;
      for (const name of segments) {
        let existing = await findChildByName({ type, parentId, name, language, tenantId });
        if (!existing) {
          try {
            await mkdir({ type, name, parentId, language, tenantId });
          } catch (e) {
            if (!String((e && e.message) || '').includes('同一文件夹下已存在同名')) {
              throw e;
            }
          }
          existing = await findChildByName({ type, parentId, name, language, tenantId });
        }
        if (!existing) {
          throw new Error(`创建文件夹失败：${name}`);
        }
        if (getNodeKind(existing) !== 'folder') {
          throw new Error(`路径冲突：${name} 不是文件夹`);
        }
        parentId = existing.id;
      }
      return parentId;
    } finally {
      release();
      if (ensurePathChains.get(lockKey) === tail) {
        ensurePathChains.delete(lockKey);
      }
    }
  };

  /**
   * 将已上传的文件记录挂到文件夹树（默认 linked，删除树节点不删文件实体）
   */
  const attachRecord = async ({ type, parentId, record, language, tenantId, linked = true }) => {
    if (!type) {
      throw new Error('必须传入类型');
    }
    if (!record) {
      throw new Error('必须传入文件记录');
    }
    const targetParentId = parentId || null;
    if (targetParentId) {
      const parent = await groupServices.detail({ id: targetParentId, type, language, tenantId });
      if (!parent) {
        throw new Error('目标文件夹不存在');
      }
      const parentPlain = typeof parent.get === 'function' ? parent.get({ plain: true }) : parent;
      if (getNodeKind(parentPlain) !== 'folder') {
        throw new Error('只能加入到文件夹');
      }
    }

    const linkedFileId = resolveRecordFileId(record);
    const siblingWhere = Object.assign(
      { type, parentId: targetParentId },
      language ? { language } : {},
      tenantId != null ? { tenantId } : {}
    );
    const siblings = await group.models.tag.findAll({ where: siblingWhere });
    const alreadyMounted = siblings.some(item => {
      const plain = typeof item.get === 'function' ? item.get({ plain: true }) : item;
      return getNodeKind(plain) === 'file' && String(plain.options?.fileId) === linkedFileId;
    });
    if (alreadyMounted) {
      return null;
    }

    const uniqueName = await allocateUniqueSiblingName({
      type,
      parentId: targetParentId,
      name: record.filename,
      language,
      tenantId
    });

    const tag = await groupServices.save({
      type,
      name: uniqueName,
      parentId: targetParentId,
      language,
      tenantId,
      options: {
        kind: 'file',
        fileId: linkedFileId,
        size: record.size,
        mimetype: record.mimetype,
        ...(linked ? { linked: true } : {})
      }
    });
    return typeof tag.get === 'function' ? tag.get({ plain: true }) : tag;
  };

  const addFiles = async ({ type, parentId, ids, language, tenantId }) => {
    if (!type) {
      throw new Error('必须传入类型');
    }
    const idList = [...new Set((Array.isArray(ids) ? ids : ids ? [ids] : []).filter(Boolean).map(String))];
    if (idList.length === 0) {
      throw new Error('必须传入文件 id');
    }

    const targetParentId = parentId || null;
    if (targetParentId) {
      const parent = await groupServices.detail({ id: targetParentId, type, language, tenantId });
      if (!parent) {
        throw new Error('目标文件夹不存在');
      }
      const parentPlain = typeof parent.get === 'function' ? parent.get({ plain: true }) : parent;
      if (getNodeKind(parentPlain) !== 'folder') {
        throw new Error('只能加入到文件夹');
      }
    }

    // 同目录下已挂载的 fileId（兼容历史存主键的数据）
    const siblingWhere = Object.assign(
      { type, parentId: targetParentId },
      language ? { language } : {},
      tenantId != null ? { tenantId } : {}
    );
    const siblings = await group.models.tag.findAll({ where: siblingWhere });
    const existingFileIds = new Set();
    const existingNames = new Set();
    siblings.forEach(item => {
      const plain = typeof item.get === 'function' ? item.get({ plain: true }) : item;
      if (plain.name) {
        existingNames.add(String(plain.name));
      }
      if (getNodeKind(plain) === 'file' && plain.options?.fileId != null) {
        existingFileIds.add(String(plain.options.fileId));
      }
    });

    const results = [];
    for (const fileId of idList) {
      const record = await services.fileRecord.getFileInstance({ id: fileId });
      // 列表入参多为 uuid；若是历史主键则从记录上取 uuid，禁止把雪花主键写入 options.fileId
      const linkedFileId = isUuidLike(fileId) ? String(fileId) : resolveRecordFileId(record);
      // 已在目标目录则跳过，避免重复挂载
      if (existingFileIds.has(linkedFileId) || existingFileIds.has(String(record.id)) || existingFileIds.has(String(fileId))) {
        continue;
      }
      const uniqueName = await allocateUniqueSiblingName({
        type,
        parentId: targetParentId,
        name: record.filename,
        language,
        tenantId,
        existingNames
      });
      const tag = await groupServices.save({
        type,
        name: uniqueName,
        parentId: targetParentId,
        language,
        tenantId,
        options: {
          kind: 'file',
          fileId: linkedFileId,
          size: record.size,
          mimetype: record.mimetype,
          linked: true
        }
      });
      existingFileIds.add(linkedFileId);
      existingNames.add(String(uniqueName));
      results.push(typeof tag.get === 'function' ? tag.get({ plain: true }) : tag);
    }
    return results;
  };

  Object.assign(services, {
    folder: {
      getTree,
      getList,
      mkdir,
      upload,
      remove,
      move,
      copy,
      rename,
      addFiles,
      ensurePath,
      attachRecord,
      detachFile
    }
  });
});
