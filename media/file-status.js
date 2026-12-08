'use strict';

const fileStatuses = new Map([
  ['A', ['新增', 'added']],
  ['M', ['修改', 'modified']],
  ['D', ['删除', 'deleted']],
  ['?', ['未跟踪', 'untracked']],
  ['R', ['重命名', 'modified']],
  ['C', ['复制', 'added']],
  ['T', ['类型变更', 'modified']],
  ['U', ['冲突', 'conflict']],
]);

function fileStatus(code) {
  return fileStatuses.get(code) || ['变更', 'modified'];
}

if (typeof module !== 'undefined') module.exports = { fileStatus };
