import { openSync, closeSync, writeFileSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export function writeCsv(path, names, rows) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  const file = openSync(temporary, 'wx');
  const line = values => values.map(value => '"' + String(value ?? '').replaceAll('"', '""') + '"').join(',') + '\r\n';
  try {
    writeFileSync(file, '\uFEFF' + line(names));
    let buffer = '';
    for (const row of rows) {
      buffer += line(names.map(name => row[name]));
      if (buffer.length > 65536) { writeFileSync(file, buffer); buffer = ''; }
    }
    writeFileSync(file, buffer);
  } finally { closeSync(file); }
  renameSync(temporary, path);
}
