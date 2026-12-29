/**
 * 格式化 DSH WorkspaceView 的展示文字：使用真实的 title 与主目录 path；
 * 当多个工作区标题与路径完全相同时，用最短无冲突的工作区标识后缀区分身份，避免在同目录多工作区下误选。
 */
function disambiguateIds(ids) {
  const distinct = fn => {
    const mapped = ids.map(fn);
    return new Set(mapped).size === ids.length ? mapped : null;
  };
  for (const len of [6, 8, 12]) {
    const prefix = distinct(id => id.length <= len ? id : id.slice(0, len));
    if (prefix) return prefix;
    const suffix = distinct(id => id.length <= len ? id : id.slice(-len));
    if (suffix) return suffix;
  }
  return ids;
}

export function formatWorkspaceItems(items = []) {
  const rows = items.map(item => {
    const rawTitle = typeof item?.title === 'string' ? item.title.trim() : '';
    const rawPath = typeof item?.path === 'string' ? item.path.trim() : '';
    const id = typeof item?.workspaceId === 'string' ? item.workspaceId : '';
    const baseTitle = rawTitle || rawPath || id;
    const detail = rawTitle && rawPath && rawTitle !== rawPath ? rawPath : '';
    return { item, id, baseTitle, detail, key: `${baseTitle}\0${detail}` };
  });
  const groups = new Map();
  for (const row of rows) {
    const list = groups.get(row.key) ?? [];
    list.push(row);
    groups.set(row.key, list);
  }
  const tags = new Map();
  for (const group of groups.values()) {
    if (group.length <= 1) continue;
    const ids = disambiguateIds(group.map(row => row.id));
    group.forEach((row, index) => tags.set(row, ids[index]));
  }
  return rows.map(row => {
    const tag = tags.get(row);
    const title = tag && row.baseTitle !== row.id ? `${row.baseTitle} (#${tag})` : row.baseTitle;
    const optionLabel = row.detail ? `${title} · ${row.detail}` : title;
    return { workspaceId: row.id, title, detail: row.detail, optionLabel, item: row.item };
  });
}
