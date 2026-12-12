// Encode with the installed production SDK before evaluating test documents.
// This covers field-level OR/exists and pagination without requiring a cloud DB.
const { Command } = require('../../cloudfunctions/yzym_submissions/node_modules/@cloudbase/database/dist/commonjs/command');
const { QuerySerializer } = require('../../cloudfunctions/yzym_submissions/node_modules/@cloudbase/database/dist/commonjs/serializer/query');
function matchesQuery(record, query) {
  function objectMatches(value, expression) {
    return Object.entries(expression).every(([key, condition]) => {
      if (key === '$and') return condition.every(part => objectMatches(value, part));
      if (key === '$or') return condition.some(part => objectMatches(value, part));
      const actual = value[key];
      if (condition && typeof condition === 'object' && !Array.isArray(condition)) return Object.entries(condition).every(([op, expected]) => {
        if (op === '$eq') return actual === expected;
        if (op === '$exists') return Object.prototype.hasOwnProperty.call(value, key) === expected;
        if (op === '$in') return expected.includes(actual);
        throw new Error('Unsupported test query operator: ' + op);
      });
      return actual === condition;
    });
  }
  return objectMatches(record, QuerySerializer.encode(query));
}
module.exports = { Command, matchesQuery };
