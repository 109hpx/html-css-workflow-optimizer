/** Tables of a database and their columns, as CREATE TABLE (and ALTER TABLE … ADD) statements define them. */
export type Schema = Map<string, string[]>;

const unquote = (s: string): string => s.replace(/^[`"[]|[`"\]]$/g, '');
const NOT_A_COLUMN = /^(?:PRIMARY|KEY|INDEX|UNIQUE|CONSTRAINT|FOREIGN|FULLTEXT|SPATIAL|CHECK)\b/i;

/**
 * Tables and columns defined in SQL text (a phpMyAdmin export or a hand-written script). `types` gets the type of each
 * column, keyed "table.column" in lower case.
 */
export function parseSchema(sql: string, into: Schema = new Map(), types?: Map<string, string>): Schema {
  const clean = sql.replace(/\/\*[\s\S]*?\*\/|--[^\n]*|#[^\n]*/g, m => ' '.repeat(m.length));
  const add = (table: string, column: string, type?: string): void => {
    if (type) types?.set(`${table}.${column}`.toLowerCase(), type.toLowerCase());
    const columns = into.get(table) ?? [];
    if (!columns.includes(column)) columns.push(column);
    into.set(table, columns);
  };
  for (const m of clean.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:`[^`]+`|"[^"]+"|\w+)(?:\s*\.\s*(?:`[^`]+`|"[^"]+"|\w+))?)\s*\(/gi)) {
    const table = unquote(m[1].split('.').pop()!.trim());
    if (!into.has(table)) into.set(table, []);
    let depth = 0;
    let item = '';
    for (let i = m.index! + m[0].length - 1; i < clean.length; i++) {
      const c = clean[i];
      if (c === '(') {
        if (depth++ === 0) continue;
      } else if (c === ')') {
        if (--depth === 0) break;
      }
      if (c === ',' && depth === 1) {
        const col = /^\s*(`[^`]+`|"[^"]+"|\w+)\s*(\w+)?/.exec(item);
        if (col && !NOT_A_COLUMN.test(item.trim())) add(table, unquote(col[1]), col[2]);
        item = '';
      } else {
        item += c;
      }
    }
    const col = /^\s*(`[^`]+`|"[^"]+"|\w+)\s*(\w+)?/.exec(item);
    if (col && !NOT_A_COLUMN.test(item.trim())) add(table, unquote(col[1]), col[2]);
  }
  for (const m of clean.matchAll(/ALTER\s+TABLE\s+(`[^`]+`|\w+)\s+ADD\s+(?:COLUMN\s+)?(`[^`]+`|\w+)\s*(\w+)?/gi)) {
    if (!NOT_A_COLUMN.test(m[2])) add(unquote(m[1]), unquote(m[2]), m[3]);
  }
  return into;
}

/** Tables named in a statement (after FROM, JOIN, INTO, UPDATE, TABLE). */
export function tablesIn(statement: string, schema: Schema): string[] {
  const out: string[] = [];
  for (const m of statement.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+(`[^`]+`|\w+)(?:\s*,\s*(`[^`]+`|\w+))*/gi)) {
    for (const part of m[0].replace(/^\w+\s+/, '').split(',')) {
      const name = unquote(part.trim());
      const real = [...schema.keys()].find(t => t.toLowerCase() === name.toLowerCase());
      if (real && !out.includes(real)) out.push(real);
    }
  }
  return out;
}

export type SqlWant = { kind: 'statement' } | { kind: 'tables' } | { kind: 'columns'; tables: string[] } | { kind: 'both'; tables: string[] };

/**
 * What to suggest in SQL text: `before` is the statement up to the cursor, `statement` the whole statement.
 * A word at the start gets statement templates; after FROM / JOIN / INTO / UPDATE tables; after "t." the columns of t;
 * elsewhere the columns of the tables the statement names (or everything when it names none).
 */
export function sqlWants(before: string, statement: string, schema: Schema): SqlWant {
  if (/^\s*\w*$/.test(before)) return { kind: 'statement' };
  if (/\b(?:FROM|JOIN|INTO|UPDATE|TABLE|DESCRIBE)\s+[\w`]*$/i.test(before) || /\bFROM\s+[\w`]+\s*,\s*[\w`]*$/i.test(before)) return { kind: 'tables' };
  const dotted = /(`?)(\w+)\1\.\s*`?\w*$/.exec(before);
  if (dotted) {
    const real = [...schema.keys()].find(t => t.toLowerCase() === dotted[2].toLowerCase());
    return { kind: 'columns', tables: real ? [real] : [] };
  }
  const tables = tablesIn(statement, schema);
  return tables.length ? { kind: 'columns', tables } : { kind: 'both', tables: [...schema.keys()] };
}

export interface Template {
  label: string;
  detail: string;
  body: string;
}

/** SQL statements of INF.03 tasks; ${n:…} are Tab stops. In PHP strings they are inserted without the ";". */
export const SQL_TEMPLATES: readonly Template[] = [
  { label: 'SELECT', detail: 'SELECT … FROM …', body: 'SELECT ${1:*} FROM ${2:table};' },
  { label: 'SELECT WHERE', detail: 'rows that meet a condition', body: 'SELECT ${1:*} FROM ${2:table} WHERE ${3:condition};' },
  { label: 'SELECT ORDER BY', detail: 'sorted rows', body: 'SELECT ${1:*} FROM ${2:table} ORDER BY ${3:column} ${4|ASC,DESC|};' },
  { label: 'SELECT JOIN', detail: 'rows of two related tables', body: 'SELECT ${1:*} FROM ${2:table1} JOIN ${3:table2} ON ${2:table1}.${4:id} = ${3:table2}.${5:table1_id};' },
  { label: 'SELECT COUNT GROUP BY', detail: 'how many rows per value', body: 'SELECT ${1:column}, COUNT(*) FROM ${2:table} GROUP BY ${1:column};' },
  { label: 'SELECT AVG / SUM / MIN / MAX', detail: 'an aggregate of a column', body: 'SELECT ${1|AVG,SUM,MIN,MAX,COUNT|}(${2:column}) FROM ${3:table};' },
  { label: 'INSERT INTO', detail: 'add a row', body: 'INSERT INTO ${1:table} (${2:columns}) VALUES (${3:values});' },
  { label: 'UPDATE', detail: 'change rows', body: 'UPDATE ${1:table} SET ${2:column} = ${3:value} WHERE ${4:condition};' },
  { label: 'DELETE', detail: 'remove rows', body: 'DELETE FROM ${1:table} WHERE ${2:condition};' },
  { label: 'CREATE TABLE', detail: 'a table with an id key', body: 'CREATE TABLE ${1:table} (\n\tid INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,\n\t${2:name} VARCHAR(${3:50}) NOT NULL$0\n);' },
  { label: 'ALTER TABLE ADD', detail: 'add a column', body: 'ALTER TABLE ${1:table} ADD ${2:column} ${3:INT};' },
  { label: 'ALTER TABLE FOREIGN KEY', detail: 'relate two tables', body: 'ALTER TABLE ${1:table} ADD FOREIGN KEY (${2:other_id}) REFERENCES ${3:other}(${4:id});' },
  { label: 'CREATE USER', detail: 'a database user', body: "CREATE USER '${1:user}'@'localhost' IDENTIFIED BY '${2:password}';" },
  { label: 'GRANT', detail: 'give a user rights', body: "GRANT ${1:SELECT, INSERT} ON ${2:database}.${3:*} TO '${4:user}'@'localhost';" },
];

const php = (s: string): string => s.replace(/\$(?=[a-zA-Z_])/g, '\\$');

/** PHP + mysqli templates; PHP variables are escaped so the snippet keeps them. */
export const PHP_TEMPLATES: readonly Template[] = [
  {
    label: 'mysqli', detail: 'connect, query, rows in a while loop, close',
    body: php("$conn = mysqli_connect('localhost', 'root', '', '${1:database}');\n$sql = \"${2:SELECT * FROM table}\";\n$wynik = mysqli_query($conn, $sql);\nwhile ($wiersz = mysqli_fetch_assoc($wynik)) {\n\techo $wiersz['${3:column}'];$0\n}\nmysqli_close($conn);"),
  },
  {
    label: 'mysqliInsert', detail: 'connect, INSERT the form values, close',
    body: php("$conn = mysqli_connect('localhost', 'root', '', '${1:database}');\n$sql = \"INSERT INTO ${2:table} (${3:column}) VALUES ('\\$${4:value}')\";\nmysqli_query($conn, $sql);$0\nmysqli_close($conn);"),
  },
  {
    label: 'mysqliRow', detail: 'connect, one row of a query, close',
    body: php("$conn = mysqli_connect('localhost', 'root', '', '${1:database}');\n$wynik = mysqli_query($conn, \"${2:SELECT COUNT(*) FROM table}\");\n$wiersz = mysqli_fetch_row($wynik);\necho $wiersz[0];$0\nmysqli_close($conn);"),
  },
  { label: 'postValue', detail: "$name = $_POST['name'];", body: php("\\$${1:name} = $_POST['${1:name}'];$0") },
  { label: 'issetPost', detail: 'run code after the form is sent', body: php("if (isset($_POST['${1:submit}'])) {\n\t$0\n}") },
];
