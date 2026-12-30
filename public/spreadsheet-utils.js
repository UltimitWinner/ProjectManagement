const cellPattern = /^([A-Z]{1,3})([1-9]\d{0,4})$/;

export function columnName(index) {
  let value = index + 1;
  let result = '';
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + (value % 26)) + result;
    value = Math.floor(value / 26);
  }
  return result;
}

export function columnIndex(name) {
  let result = 0;
  for (const char of String(name).toUpperCase()) result = result * 26 + char.charCodeAt(0) - 64;
  return result - 1;
}

export function spreadsheetSuggestions(cells, ref, sheetNames = [], customFunctionNames = []) {
  const match = cellPattern.exec(String(ref).toUpperCase());
  if (!match) return [];
  const col = match[1];
  const values = Object.entries(cells || {})
    .filter(([key, value]) => cellPattern.exec(key)?.[1] === col && value !== '' && !String(value).startsWith('=') && key !== ref)
    .map(([, value]) => String(value));
  const refs = Object.keys(cells || {}).filter(key => key !== ref).slice(0, 80);
  return [...new Set([
    ...values,
    ...['SUM', 'PRODUCT', 'SUMPRODUCT', 'AVERAGE', 'MEDIAN', 'MIN', 'MAX', 'COUNT', 'COUNTA', 'COUNTBLANK', 'COUNTUNIQUE', 'COUNTIF', 'COUNTIFS', 'SUMIF', 'SUMIFS', 'AVERAGEIF', 'AVERAGEIFS', 'MAXIFS', 'MINIFS', 'LARGE', 'SMALL', 'RANK', 'STDEV', 'STDEVP', 'VAR', 'VARP', 'PERCENTILE', 'QUARTILE', 'IF', 'IFS', 'IFERROR', 'AND', 'OR', 'XOR', 'NOT', 'SWITCH', 'ISBLANK', 'ISNUMBER', 'ISTEXT', 'ISERROR', 'ROUND', 'ROUNDUP', 'ROUNDDOWN', 'INT', 'TRUNC', 'ABS', 'MOD', 'POWER', 'SQRT', 'SIGN', 'CEILING', 'FLOOR', 'PI', 'CONCAT', 'CONCATENATE', 'TEXTJOIN', 'SUBSTITUTE', 'REPLACE', 'FIND', 'SEARCH', 'LEN', 'LEFT', 'RIGHT', 'MID', 'UPPER', 'LOWER', 'PROPER', 'TRIM', 'REGEXMATCH', 'REGEXEXTRACT', 'REGEXREPLACE', 'DATE', 'TIME', 'TODAY', 'NOW', 'YEAR', 'MONTH', 'DAY', 'HOUR', 'MINUTE', 'SECOND', 'WEEKDAY', 'EOMONTH', 'EDATE', 'DAYS', 'WORKDAY', 'NETWORKDAYS', 'VLOOKUP', 'HLOOKUP', 'XLOOKUP', 'INDEX', 'MATCH', 'CHOOSE', 'FILTER', 'SORT', 'SORTN', 'UNIQUE', 'TRANSPOSE', 'SEQUENCE', 'FLATTEN', 'TOCOL', 'TOROW', 'PMT', 'PV', 'FV', 'NPV'].map(name => `=${name}(`),
    ...customFunctionNames.map(name => `=${String(name).toUpperCase()}(`),
    ...refs.map(key => `=${key}`),
    ...sheetNames.map(name => `='${String(name).replace(/'/g, "''")}'!A1`),
    ...(refs.length ? [`=SUM(${refs[0]}:${refs.at(-1)})`] : [])
  ])].slice(0, 120);
}

function tokenize(source) {
  const tokens = [];
  const pattern = /\s*(?:(\d+(?:\.\d*)?(?:e[+-]?\d+)?)|("(?:[^"]|"")*")|(\$?[A-Z]{1,3}\$?[1-9]\d{0,4})|([A-Z_][A-Z0-9_.]*)|(<=|>=|<>|=|<|>)|([+\-*/(),:&]))/igy;
  let offset = 0;
  while (offset < source.length) {
    const leadingSpace = source.slice(offset).match(/^\s*/)?.[0].length || 0;
    const wholeRange = /^(?:(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_.]*))!)?([A-Za-z]{1,3}:[A-Za-z]{1,3}|[1-9]\d{0,4}:[1-9]\d{0,4})/.exec(source.slice(offset + leadingSpace));
    if (wholeRange) {
      const [, quotedName, plainName, value] = wholeRange;
      tokens.push({ type: 'range', value: value.toUpperCase(), sheet: (quotedName || plainName || '').replace(/''/g, "'") });
      offset += leadingSpace + wholeRange[0].length;
      continue;
    }
    const sheetMatch = /^(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_.]*))!(\$?[A-Za-z]{1,3}\$?[1-9]\d{0,4})/.exec(source.slice(offset + leadingSpace));
    if (sheetMatch) {
      const [, quotedName, plainName, ref] = sheetMatch;
      tokens.push({ type: 'sheetcell', value: ref.replaceAll('$', '').toUpperCase(), sheet: (quotedName || plainName).replace(/''/g, "'") });
      offset += leadingSpace + sheetMatch[0].length;
      continue;
    }
    pattern.lastIndex = offset;
    const match = pattern.exec(source);
    if (!match) throw new Error('PARSE');
    offset = pattern.lastIndex;
    const [, number, quoted, cell, identifier, comparison, punctuation] = match;
    if (number) tokens.push({ type: 'number', value: Number(number) });
    else if (quoted) tokens.push({ type: 'string', value: quoted.slice(1, -1).replace(/""/g, '"') });
    else if (cell) tokens.push({ type: 'cell', value: cell.replaceAll('$', '').toUpperCase() });
    else if (identifier) tokens.push({ type: 'identifier', value: identifier.toUpperCase() });
    else tokens.push({ type: 'symbol', value: comparison || punctuation });
  }
  tokens.push({ type: 'end', value: '' });
  return tokens;
}

function flatten(value) { return Array.isArray(value) ? value.flat(Infinity) : [value]; }
function asNumber(value) {
  if (typeof value === 'number') return value;
  if (value === '' || value === null || value === false) return 0;
  if (value === true) return 1;
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function spreadsheetTruth(value) {
  if (value === '' || value === null || value === false || value === 0) return false;
  if (typeof value === 'string' && value.toUpperCase() === 'FALSE') return false;
  return true;
}

function criteriaPredicate(criterion) {
  const raw = criterion === null ? '' : criterion;
  const match = typeof raw === 'string' ? /^(>=|<=|<>|>|<|=)(.*)$/.exec(raw) : null;
  const operator = match?.[1] || '=';
  const expectedRaw = match ? match[2] : raw;
  const expected = typeof expectedRaw === 'string' && expectedRaw.trim() !== '' && Number.isFinite(Number(expectedRaw)) ? Number(expectedRaw) : expectedRaw;
  return actual => {
    const value = actual ?? '';
    const numericValue = typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : value;
    const left = typeof numericValue === 'string' ? numericValue.toLocaleLowerCase() : numericValue;
    const right = typeof expected === 'string' ? expected.toLocaleLowerCase() : expected;
    if (operator === '=') {
      if (typeof right === 'string' && /[*?]/.test(right)) {
        const pattern = right.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
        return new RegExp(`^${pattern}$`, 'i').test(String(value));
      }
      return left === right || String(left) === String(right);
    }
    if (operator === '<>') return !(left === right || String(left) === String(right));
    const a = Number(left), b = Number(right);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    if (operator === '>') return a > b;
    if (operator === '<') return a < b;
    if (operator === '>=') return a >= b;
    return a <= b;
  };
}

function criteriaAggregate(name, args) {
  const arrays = args.map(flatten);
  let source, criteria;
  if (name === 'COUNTIF' || name === 'SUMIF' || name === 'AVERAGEIF') {
    if (args.length < 2 || args.length > 3) return '#VALUE!';
    source = arrays[0]; criteria = [{ values: arrays[0], matches: criteriaPredicate(args[1]) }];
  } else if (name === 'COUNTIFS' || name === 'SUMIFS' || name === 'AVERAGEIFS' || name === 'MAXIFS' || name === 'MINIFS') {
    const needsSum = name !== 'COUNTIFS';
    if (args.length < (needsSum ? 3 : 2) || (args.length - (needsSum ? 1 : 0)) % 2 !== 0) return '#VALUE!';
    source = needsSum ? arrays[0] : arrays[0];
    const offset = needsSum ? 1 : 0;
    criteria = [];
    for (let i = offset; i < args.length; i += 2) criteria.push({ values: arrays[i], matches: criteriaPredicate(args[i + 1]) });
  } else return '#NAME?';
  if (name === 'SUMIF' || name === 'AVERAGEIF') source = args.length === 3 ? arrays[2] : arrays[0];
  const firstRangeLength = criteria[0]?.values.length ?? source.length;
  if (criteria.some(item => item.values.length !== firstRangeLength) || source.length !== firstRangeLength) return '#VALUE!';
  const matched = source.filter((_, index) => criteria.every(item => item.matches(item.values[index])));
  if (name === 'COUNTIF' || name === 'COUNTIFS') return matched.length;
  const numeric = matched.map(asNumber);
  if (name === 'AVERAGEIF' || name === 'AVERAGEIFS') return numeric.length ? numeric.reduce((a, b) => a + b, 0) / numeric.length : '#DIV/0!';
  if (name === 'MINIFS') return numeric.length ? Math.min(...numeric) : 0;
  if (name === 'MAXIFS') return numeric.length ? Math.max(...numeric) : 0;
  return numeric.reduce((a, b) => a + b, 0);
}

function resolveFunction(name, args) {
  if (['COUNTIF', 'COUNTIFS', 'SUMIF', 'SUMIFS', 'AVERAGEIF', 'AVERAGEIFS', 'MAXIFS', 'MINIFS'].includes(name)) return criteriaAggregate(name, args);
  const values = args.flatMap(flatten);
  const numeric = values.map(asNumber).filter(Number.isFinite);
  const serial = date => Math.floor((date.getTime() - Date.UTC(1899, 11, 30)) / 86400000);
  const fromSerial = value => new Date(Date.UTC(1899, 11, 30) + asNumber(value) * 86400000);
  const dateValue = value => value instanceof Date ? value : (typeof value === 'number' ? fromSerial(value) : new Date(value));
  switch (name) {
    case 'SUM': return numeric.reduce((sum, value) => sum + value, 0);
    case 'PRODUCT': return numeric.reduce((product, value) => product * value, 1);
    case 'SUMPRODUCT': { const arrays = args.map(flatten); if (!arrays.length || arrays.some(array => array.length !== arrays[0].length)) return '#VALUE!'; return arrays[0].reduce((sum, _, index) => sum + arrays.reduce((product, array) => product * asNumber(array[index]), 1), 0); }
    case 'AVERAGE': return numeric.length ? numeric.reduce((sum, value) => sum + value, 0) / numeric.length : '#DIV/0!';
    case 'MEDIAN': { const sorted = [...numeric].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2); return sorted.length ? (sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2) : '#NUM!'; }
    case 'LARGE': case 'SMALL': { const sorted = [...numeric].sort((a, b) => a - b), rank = Math.trunc(asNumber(args[1])); return rank < 1 || rank > sorted.length ? '#NUM!' : sorted[name === 'LARGE' ? sorted.length - rank : rank - 1]; }
    case 'RANK': { const sorted = flatten(args[1]).map(asNumber).sort((a, b) => asNumber(args[2] ?? 0) ? a - b : b - a); const index = sorted.findIndex(value => value === asNumber(args[0])); return index < 0 ? '#N/A' : index + 1; }
    case 'STDEV': case 'STDEVP': case 'VAR': case 'VARP': { if (!numeric.length) return '#DIV/0!'; const mean = numeric.reduce((a, b) => a + b, 0) / numeric.length, divisor = name.endsWith('P') ? numeric.length : numeric.length - 1; if (divisor <= 0) return '#DIV/0!'; const variance = numeric.reduce((sum, value) => sum + (value - mean) ** 2, 0) / divisor; return name.startsWith('STDEV') ? Math.sqrt(variance) : variance; }
    case 'PERCENTILE': case 'QUARTILE': { const sorted = [...numeric].sort((a, b) => a - b), p = name === 'QUARTILE' ? asNumber(args[1]) / 4 : asNumber(args[1]); if (!sorted.length || p < 0 || p > 1) return '#NUM!'; const position = (sorted.length - 1) * p, lower = Math.floor(position), fraction = position - lower; return sorted[lower] + ((sorted[Math.min(lower + 1, sorted.length - 1)] - sorted[lower]) * fraction); }
    case 'MIN': return numeric.length ? Math.min(...numeric) : 0;
    case 'MAX': return numeric.length ? Math.max(...numeric) : 0;
    case 'COUNT': return values.filter(value => value !== '' && value !== null && value !== false && Number.isFinite(Number(value))).length;
    case 'COUNTA': return values.filter(value => value !== '' && value !== null).length;
    case 'COUNTBLANK': return values.filter(value => value === '' || value === null).length;
    case 'COUNTUNIQUE': return new Set(values.map(value => `${typeof value}:${String(value)}`)).size;
    case 'IF': return args.length >= 2 ? (spreadsheetTruth(args[0]) ? args[1] : (args[2] ?? false)) : '#VALUE!';
    case 'IFS': { for (let i = 0; i + 1 < args.length; i += 2) if (spreadsheetTruth(args[i])) return args[i + 1]; return '#N/A'; }
    case 'IFERROR': return args.length >= 2 && typeof args[0] === 'string' && args[0].startsWith('#') ? args[1] : (args[0] ?? '#VALUE!');
    case 'AND': return values.every(spreadsheetTruth);
    case 'OR': return values.some(spreadsheetTruth);
    case 'XOR': return values.filter(spreadsheetTruth).length % 2 === 1;
    case 'NOT': return !spreadsheetTruth(args[0]);
    case 'SWITCH': { for (let i = 1; i + 1 < args.length; i += 2) if (args[0] === args[i]) return args[i + 1]; return (args.length - 1) % 2 === 1 ? args.at(-1) : '#N/A'; }
    case 'ISBLANK': return args[0] === '' || args[0] === null || args[0] === undefined;
    case 'ISNUMBER': return typeof args[0] === 'number' && Number.isFinite(args[0]);
    case 'ISTEXT': return typeof args[0] === 'string';
    case 'ISERROR': return typeof args[0] === 'string' && args[0].startsWith('#');
    case 'ROUND': { const digits = Math.max(-10, Math.min(10, Math.trunc(asNumber(args[1] ?? 0)))); const factor = 10 ** digits; return Math.round(asNumber(args[0]) * factor) / factor; }
    case 'ROUNDUP': case 'ROUNDDOWN': { const digits = Math.max(-10, Math.min(10, Math.trunc(asNumber(args[1] ?? 0)))), factor = 10 ** digits, value = asNumber(args[0]) * factor; return (name === 'ROUNDUP' ? Math.sign(value) * Math.ceil(Math.abs(value)) : Math.trunc(value)) / factor; }
    case 'INT': return Math.floor(asNumber(args[0]));
    case 'TRUNC': { const digits = Math.max(-10, Math.min(10, Math.trunc(asNumber(args[1] ?? 0)))), factor = 10 ** digits; return Math.trunc(asNumber(args[0]) * factor) / factor; }
    case 'ABS': return Math.abs(asNumber(args[0]));
    case 'SIGN': return Math.sign(asNumber(args[0]));
    case 'CEILING': return asNumber(args[1] ?? 1) === 0 ? 0 : Math.ceil(asNumber(args[0]) / asNumber(args[1] ?? 1)) * asNumber(args[1] ?? 1);
    case 'FLOOR': return asNumber(args[1] ?? 1) === 0 ? 0 : Math.floor(asNumber(args[0]) / asNumber(args[1] ?? 1)) * asNumber(args[1] ?? 1);
    case 'PI': return Math.PI;
    case 'MOD': return asNumber(args[1]) === 0 ? '#DIV/0!' : ((asNumber(args[0]) % asNumber(args[1])) + asNumber(args[1])) % asNumber(args[1]);
    case 'POWER': return asNumber(args[0]) ** asNumber(args[1]);
    case 'SQRT': return asNumber(args[0]) < 0 ? '#NUM!' : Math.sqrt(asNumber(args[0]));
    case 'CONCAT': case 'CONCATENATE': return values.map(value => value ?? '').join('');
    case 'TEXTJOIN': { const delimiter = String(args[0] ?? ''), ignoreEmpty = spreadsheetTruth(args[1]); return flatten(args.slice(2)).filter(value => !ignoreEmpty || (value !== '' && value !== null)).join(delimiter); }
    case 'SUBSTITUTE': { const source = String(args[0] ?? ''), oldText = String(args[1] ?? ''), newText = String(args[2] ?? ''); if (!oldText) return source; const instance = Math.trunc(asNumber(args[3] ?? 0)); let seen = 0; return source.replaceAll(oldText, match => { seen += 1; return !instance || seen === instance ? newText : match; }); }
    case 'REPLACE': { const source = String(args[0] ?? ''), start = Math.max(1, Math.trunc(asNumber(args[1]))), count = Math.max(0, Math.trunc(asNumber(args[2]))); return source.slice(0, start - 1) + String(args[3] ?? '') + source.slice(start - 1 + count); }
    case 'FIND': case 'SEARCH': { const source = String(args[1] ?? ''), needle = String(args[0] ?? ''), offset = Math.max(0, Math.trunc(asNumber(args[2] ?? 1)) - 1); const found = (name === 'SEARCH' ? source.toLocaleLowerCase().indexOf(needle.toLocaleLowerCase(), offset) : source.indexOf(needle, offset)); return found < 0 ? '#VALUE!' : found + 1; }
    case 'LEN': return String(args[0] ?? '').length;
    case 'LEFT': return String(args[0] ?? '').slice(0, Math.max(0, Math.trunc(asNumber(args[1] ?? 1))));
    case 'RIGHT': { const text = String(args[0] ?? ''), count = Math.max(0, Math.trunc(asNumber(args[1] ?? 1))); return count ? text.slice(-count) : ''; }
    case 'MID': { const text = String(args[0] ?? ''), start = Math.max(1, Math.trunc(asNumber(args[1]))); return text.slice(start - 1, start - 1 + Math.max(0, Math.trunc(asNumber(args[2])))); }
    case 'UPPER': return String(args[0] ?? '').toLocaleUpperCase();
    case 'LOWER': return String(args[0] ?? '').toLocaleLowerCase();
    case 'PROPER': return String(args[0] ?? '').toLocaleLowerCase().replace(/\b\p{L}/gu, char => char.toLocaleUpperCase());
    case 'TRIM': return String(args[0] ?? '').trim().replace(/\s+/g, ' ');
    case 'REGEXMATCH': case 'REGEXEXTRACT': case 'REGEXREPLACE': { try { const source = String(args[0] ?? ''), pattern = String(args[1] ?? ''); if (source.length > 5000 || pattern.length > 128 || /\([^)]*[+*][^)]*\)[+*{]|(?:\*|\+){2}|\\[1-9]/.test(pattern)) return '#VALUE!'; const expression = new RegExp(pattern, 'u'); if (name === 'REGEXMATCH') return expression.test(source); if (name === 'REGEXEXTRACT') return source.match(expression)?.[0] ?? '#N/A'; return source.replace(expression, String(args[2] ?? '')); } catch { return '#VALUE!'; } }
    case 'DATE': { const year = Math.trunc(asNumber(args[0])), month = Math.trunc(asNumber(args[1])), day = Math.trunc(asNumber(args[2])); return serial(new Date(Date.UTC(year < 1900 ? year + 1900 : year, month - 1, day))); }
    case 'TIME': return (asNumber(args[0]) * 3600 + asNumber(args[1]) * 60 + asNumber(args[2])) / 86400;
    case 'TODAY': return serial(new Date());
    case 'NOW': return (Date.now() - Date.UTC(1899, 11, 30)) / 86400000;
    case 'YEAR': return dateValue(args[0]).getUTCFullYear();
    case 'MONTH': return dateValue(args[0]).getUTCMonth() + 1;
    case 'DAY': return dateValue(args[0]).getUTCDate();
    case 'HOUR': return dateValue(args[0]).getUTCHours();
    case 'MINUTE': return dateValue(args[0]).getUTCMinutes();
    case 'SECOND': return dateValue(args[0]).getUTCSeconds();
    case 'WEEKDAY': { const day = dateValue(args[0]).getUTCDay(); return args[1] === 2 ? (day || 7) : (day + 1); }
    case 'EOMONTH': { const date = dateValue(args[0]); return serial(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + Math.trunc(asNumber(args[1])) + 1, 0))); }
    case 'EDATE': { const date = dateValue(args[0]); return serial(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + Math.trunc(asNumber(args[1])), date.getUTCDate()))); }
    case 'DAYS': return Math.trunc(asNumber(args[0]) - asNumber(args[1]));
    case 'NETWORKDAYS': case 'WORKDAY': { const holidays = new Set(flatten(args[2] || []).map(value => Math.trunc(asNumber(value)))); const start = Math.trunc(asNumber(args[0])), end = Math.trunc(asNumber(args[1])); if (name === 'WORKDAY') { const direction = Math.sign(end || 1), wanted = Math.abs(end); if (wanted > 10000) return '#NUM!'; let date = start, count = 0; while (count < wanted) { date += direction; const weekday = fromSerial(date).getUTCDay(); if (weekday !== 0 && weekday !== 6 && !holidays.has(date)) count += 1; } return date; } if (Math.abs(end - start) > 10000) return '#NUM!'; let count = 0; for (let date = Math.min(start, end); date <= Math.max(start, end); date++) { const weekday = fromSerial(date).getUTCDay(); if (weekday !== 0 && weekday !== 6 && !holidays.has(date)) count += 1; } return start <= end ? count : -count; }
    case 'CHOOSE': return args[Math.trunc(asNumber(args[0]))] ?? '#VALUE!';
    case 'FLATTEN': case 'TOCOL': return flatten(args[0]);
    case 'TOROW': return [flatten(args[0])];
    case 'TRANSPOSE': { const matrix = Array.isArray(args[0]) ? args[0] : [[args[0]]], rows = Array.isArray(matrix[0]) ? matrix : [matrix]; return rows[0].map((_, col) => rows.map(row => row[col] ?? '')); }
    case 'SEQUENCE': { const rowCount = Math.min(1000, Math.max(1, Math.trunc(asNumber(args[0] ?? 1)))), colCount = Math.min(52, Math.max(1, Math.trunc(asNumber(args[1] ?? 1)))), start = asNumber(args[2] ?? 1), step = asNumber(args[3] ?? 1); if (rowCount * colCount > 5000) return '#NUM!'; return Array.from({ length: rowCount }, (_, row) => Array.from({ length: colCount }, (_, col) => start + (row * colCount + col) * step)); }
    case 'UNIQUE': { const matrix = Array.isArray(args[0]) ? args[0] : [[args[0]]], rows = Array.isArray(matrix[0]) ? matrix : [matrix], seen = new Set(); return rows.filter(row => { const key = JSON.stringify(row); if (seen.has(key)) return false; seen.add(key); return true; }); }
    case 'SORT': case 'SORTN': { const matrix = Array.isArray(args[0]) ? args[0] : [[args[0]]], rows = Array.isArray(matrix[0]) ? matrix : [matrix], col = Math.max(0, Math.trunc(asNumber(args[1] ?? 1)) - 1), direction = args[2] === false ? -1 : 1, sorted = [...rows].sort((a, b) => (typeof a[col] === 'number' && typeof b[col] === 'number' ? a[col] - b[col] : String(a[col] ?? '').localeCompare(String(b[col] ?? ''))) * direction); return name === 'SORTN' ? sorted.slice(0, Math.max(1, Math.trunc(asNumber(args[3] ?? 1)))) : sorted; }
    case 'FILTER': { const matrix = Array.isArray(args[0]) ? args[0] : [[args[0]]], rows = Array.isArray(matrix[0]) ? matrix : [matrix], conditions = args.slice(1).map(condition => flatten(condition)); if (!conditions.length || conditions.some(condition => condition.length !== rows.length)) return '#VALUE!'; const filtered = rows.filter((_, index) => conditions.every(condition => spreadsheetTruth(condition[index]))); return filtered.length ? filtered : '#N/A'; }
    case 'INDEX': {
      const matrix = args[0]; if (!Array.isArray(matrix)) return args[1] === 1 ? matrix : '#REF!';
      const rows = matrix.length && Array.isArray(matrix[0]) ? matrix : [matrix];
      return rows[Math.trunc(asNumber(args[1]) - 1)]?.[Math.trunc(asNumber(args[2] ?? 1) - 1)] ?? '#REF!';
    }
    case 'MATCH': {
      const list = flatten(args[0]);
      const sought = args[1], mode = Math.trunc(asNumber(args[2] ?? 0));
      const index = list.findIndex(value => mode === 0 ? String(value).toLocaleLowerCase() === String(sought).toLocaleLowerCase() : (mode > 0 ? asNumber(value) <= asNumber(sought) : asNumber(value) >= asNumber(sought)));
      return index < 0 ? '#N/A' : index + 1;
    }
    case 'VLOOKUP': case 'HLOOKUP': {
      const matrix = args[1]; if (!Array.isArray(matrix) || !matrix.length) return '#N/A';
      const rows = Array.isArray(matrix[0]) ? matrix : [matrix];
      const vertical = name === 'VLOOKUP', lines = vertical ? rows : rows[0].map((_, col) => rows.map(row => row[col]));
      const key = args[0], line = lines.find(item => String(item[0]).toLocaleLowerCase() === String(key).toLocaleLowerCase());
      return line?.[Math.trunc(asNumber(args[2]) - 1)] ?? '#N/A';
    }
    case 'XLOOKUP': {
      const keys = flatten(args[1]), results = flatten(args[2]);
      const index = keys.findIndex(value => value === args[0] || String(value).toLocaleLowerCase() === String(args[0]).toLocaleLowerCase());
      return index < 0 ? (args[3] ?? '#N/A') : (results[index] ?? '#N/A');
    }
    case 'PMT': { const rate = asNumber(args[0]), periods = asNumber(args[1]), present = asNumber(args[2]), future = asNumber(args[3] ?? 0), due = spreadsheetTruth(args[4]); return rate === 0 ? -(present + future) / periods : -(rate * (future + present * (1 + rate) ** periods)) / ((1 + rate * Number(due)) * ((1 + rate) ** periods - 1)); }
    case 'PV': { const rate = asNumber(args[0]), periods = asNumber(args[1]), payment = asNumber(args[2]), future = asNumber(args[3] ?? 0), due = spreadsheetTruth(args[4]); return rate === 0 ? -future - payment * periods : -(future + payment * (1 + rate * Number(due)) * (((1 + rate) ** periods - 1) / rate)) / ((1 + rate) ** periods); }
    case 'FV': { const rate = asNumber(args[0]), periods = asNumber(args[1]), payment = asNumber(args[2]), present = asNumber(args[3] ?? 0), due = spreadsheetTruth(args[4]); return rate === 0 ? -present - payment * periods : -present * (1 + rate) ** periods - payment * (1 + rate * Number(due)) * (((1 + rate) ** periods - 1) / rate); }
    case 'NPV': { const rate = asNumber(args[0]); return flatten(args.slice(1)).reduce((sum, value, index) => sum + asNumber(value) / (1 + rate) ** (index + 1), 0); }
    default: return '#NAME?';
  }
}

function parseFormula(source, getCell, customFunctions = {}, parameters = {}, depth = 0) {
  if (depth > 20) throw new Error('RECURSION');
  const tokens = tokenize(source.startsWith('=') ? source.slice(1) : source);
  let index = 0;
  const peek = () => tokens[index];
  const take = value => {
    if (peek().value !== value) return false;
    index += 1;
    return true;
  };
  const require = value => { if (!take(value)) throw new Error('PARSE'); };
  const range = (from, to) => {
    const a = cellPattern.exec(from.ref), b = cellPattern.exec(to.ref);
    if (!a || !b) throw new Error('REF');
    if (from.sheet && to.sheet && from.sheet.toLocaleLowerCase() !== to.sheet.toLocaleLowerCase()) throw new Error('REF');
    const sheetName = from.sheet || to.sheet || '';
    const c1 = columnIndex(a[1]), c2 = columnIndex(b[1]), r1 = Number(a[2]), r2 = Number(b[2]);
    if (Math.abs(c2 - c1) > 100 || Math.abs(r2 - r1) > 1000
      || (Math.abs(c2 - c1) + 1) * (Math.abs(r2 - r1) + 1) > 5000) throw new Error('RANGE');
    const rows = [];
    for (let row = Math.min(r1, r2); row <= Math.max(r1, r2); row++) {
      const cells = [];
      for (let col = Math.min(c1, c2); col <= Math.max(c1, c2); col++) cells.push(getCell(`${columnName(col)}${row}`, sheetName));
      rows.push(cells);
    }
    return rows;
  };
  const wholeRange = (value, sheet) => {
    const [first, last] = value.split(':');
    if (/^[A-Z]{1,3}$/.test(first) && /^[A-Z]{1,3}$/.test(last)) return range({ ref: `${first}1`, sheet }, { ref: `${last}1000`, sheet });
    if (/^[1-9]\d{0,4}$/.test(first) && /^[1-9]\d{0,4}$/.test(last)) return range({ ref: `A${first}`, sheet }, { ref: `AZ${last}`, sheet });
    throw new Error('REF');
  };
  const primary = () => {
    if (take('(')) { const value = comparison(); require(')'); return value; }
    if (peek().type === 'number' || peek().type === 'string') return tokens[index++].value;
    if (peek().type === 'range') { const token = tokens[index++]; return wholeRange(token.value, token.sheet); }
    if (peek().type === 'cell' || peek().type === 'sheetcell') {
      const fromToken = tokens[index++], from = { ref: fromToken.value, sheet: fromToken.sheet || '' };
      if (take(':')) {
        const toToken = peek();
        if (toToken.type !== 'cell' && toToken.type !== 'sheetcell') throw new Error('PARSE');
        index += 1;
        return range(from, { ref: toToken.value, sheet: toToken.sheet || from.sheet });
      }
      return getCell(from.ref, from.sheet);
    }
    if (peek().type === 'identifier') {
      const name = tokens[index++].value;
      if (name === 'TRUE' || name === 'FALSE') return name === 'TRUE';
      if (Object.hasOwn(parameters, name)) return parameters[name];
      require('(');
      const args = [];
      if (!take(')')) {
        do { args.push(comparison()); } while (take(','));
        require(')');
      }
      const custom = customFunctions[name];
      if (custom) {
        if (args.length !== custom.arguments.length) return '#VALUE!';
        const bindings = Object.fromEntries(custom.arguments.map((argument, argumentIndex) => [argument.toUpperCase(), args[argumentIndex]]));
        return parseFormula(custom.formula, getCell, customFunctions, bindings, depth + 1);
      }
      return resolveFunction(name, args);
    }
    throw new Error('PARSE');
  };
  const unary = () => take('-') ? -asNumber(unary()) : take('+') ? asNumber(unary()) : primary();
  const product = () => {
    let value = unary();
    while (peek().value === '*' || peek().value === '/') {
      const op = tokens[index++].value, next = asNumber(unary());
      if (op === '/' && next === 0) return '#DIV/0!';
      value = op === '*' ? asNumber(value) * next : asNumber(value) / next;
    }
    return value;
  };
  const sum = () => {
    let value = product();
    while (peek().value === '+' || peek().value === '-') {
      const op = tokens[index++].value, next = product();
      value = op === '+' ? asNumber(value) + asNumber(next) : asNumber(value) - asNumber(next);
    }
    return value;
  };
  const concat = () => {
    let value = sum();
    while (take('&')) value = `${value ?? ''}${sum() ?? ''}`;
    return value;
  };
  const comparison = () => {
    const left = concat();
    if (!['=', '<>', '<', '>', '<=', '>='].includes(peek().value)) return left;
    const op = tokens[index++].value, right = concat();
    if (op === '=') return left === right;
    if (op === '<>') return left !== right;
    if (op === '<') return left < right;
    if (op === '>') return left > right;
    if (op === '<=') return left <= right;
    return left >= right;
  };
  const result = comparison();
  if (peek().type !== 'end') throw new Error('PARSE');
  return result;
}

export function evaluateSpreadsheet(cells = {}, workbookSheets = {}, customFunctions = {}) {
  const sheets = { ...workbookSheets, '': cells };
  const values = new Map();
  const active = new Set();
  const read = (ref, sheetName = '') => {
    const key = String(ref).toUpperCase();
    const cacheKey = `${sheetName.toLocaleLowerCase()}!${key}`;
    if (values.has(cacheKey)) return values.get(cacheKey);
    if (active.has(cacheKey)) return '#CYCLE!';
    active.add(cacheKey);
    const sourceCells = sheets[sheetName] || sheets[Object.keys(sheets).find(name => name.toLocaleLowerCase() === sheetName.toLocaleLowerCase())] || null;
    if (!sourceCells) { active.delete(cacheKey); return '#REF!'; }
    const raw = sourceCells[key] ?? '';
    let value = raw;
    if (typeof raw === 'string' && raw.startsWith('=')) {
      try { value = parseFormula(raw, (targetRef, targetSheet = '') => read(targetRef, targetSheet || sheetName), customFunctions); } catch (error) { value = error.message === 'REF' || error.message === 'RANGE' ? '#REF!' : '#ERROR'; }
    } else if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))) value = Number(raw);
    active.delete(cacheKey);
    values.set(cacheKey, value);
    return value;
  };
  Object.keys(cells).forEach(ref => read(ref));
  return Object.fromEntries([...values].filter(([key]) => key.startsWith('!')).map(([key, value]) => [key.slice(1), value]));
}
