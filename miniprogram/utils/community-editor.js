// 编辑草稿只携带当前区块的可保存字段；展示字段不进入提交内容。
const teamFields = ['developers', 'maintainers', 'initialResearchers', 'sourceText', 'sourceUrl'];
const supportFields = ['supportText', 'qrImage'];

function pick(source, keys) {
  const result = {};
  keys.forEach(key => {
    if (source[key] !== undefined) result[key] = source[key];
  });
  return result;
}

function releaseRows(rows) {
  return rows.map(row => Object.assign(pick(row, ['version', 'date', 'status']), {
    changes: (row.changes || []).slice()
  }));
}

function supportRows(rows) {
  return rows.map(row => pick(row, ['date', 'nickname', 'amountCents']));
}

function saveContent(team, draft) {
  if (team) {
    return Object.assign(pick(draft, teamFields), { releaseItems: releaseRows(draft.releaseItems) });
  }
  return Object.assign(pick(draft, supportFields), {
    supportItems: supportRows(draft.supportItems),
    supportLegacyLines: draft.supportLegacyLines.slice()
  });
}

function createDraft(team, content, updates, rows, legacyLines) {
  return saveContent(team, Object.assign({}, content, {
    releaseItems: updates, supportItems: rows, supportLegacyLines: legacyLines
  }));
}

module.exports = { createDraft, saveContent };
