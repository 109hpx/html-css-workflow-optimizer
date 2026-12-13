import type { Schema } from '../sql/sqlText';
import { closestNames, editDistance } from './jsRules';
import type { FixPlan, PageProblem } from './pageRules';

const words = (s: string): string[] => s.trim().split(/\s+/);

const STATEMENTS = new Set(words('SELECT INSERT UPDATE DELETE CREATE ALTER DROP GRANT REVOKE SHOW USE DESCRIBE DESC TRUNCATE REPLACE SET START BEGIN COMMIT ROLLBACK WITH EXPLAIN RENAME LOCK UNLOCK FLUSH CALL'));
const KEYWORDS = new Set(words(`
SELECT FROM WHERE AND OR NOT NULL IS IN LIKE BETWEEN AS ON JOIN INNER LEFT RIGHT OUTER FULL CROSS NATURAL USING ORDER GROUP
BY HAVING LIMIT OFFSET ASC DESC DISTINCT ALL UNION INSERT INTO VALUES VALUE UPDATE SET DELETE CREATE TABLE ALTER DROP ADD
COLUMN MODIFY CHANGE PRIMARY KEY FOREIGN REFERENCES INDEX UNIQUE DEFAULT AUTO_INCREMENT CONSTRAINT CHECK IF EXISTS TRUE
FALSE CASE WHEN THEN ELSE END INT INTEGER VARCHAR CHAR TEXT DATE DATETIME TIME DECIMAL NUMERIC FLOAT DOUBLE BOOLEAN BOOL
TINYINT SMALLINT MEDIUMINT BIGINT UNSIGNED ZEROFILL ENUM YEAR TIMESTAMP BLOB TINYTEXT MEDIUMTEXT LONGTEXT GRANT REVOKE TO
USER IDENTIFIED PRIVILEGES WITH OPTION SHOW DATABASES TABLES USE DATABASE DESCRIBE ENGINE CHARSET CHARACTER COLLATE
CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP INTERVAL DAY MONTH WEEK HOUR MINUTE SECOND DIV MOD XOR REGEXP ESCAPE ANY SOME
ROLLUP CASCADE RESTRICT NO ACTION COMMENT AFTER FIRST TEMPORARY VIEW REPLACE IGNORE DUPLICATE LOW_PRIORITY HIGH_PRIORITY
INNODB MYISAM UTF8 UTF8MB4 LOCALHOST PASSWORD EXCEPT INTERSECT OVER PARTITION WINDOW ROWS ROW RENAME TRUNCATE SCHEMA
`));
/** Misspelled keywords students type, and what they meant. */
const TYPOS: Readonly<Record<string, string>> = {
  form: 'FROM', fomr: 'FROM', frmo: 'FROM', from_: 'FROM',
  wher: 'WHERE', whre: 'WHERE', wehre: 'WHERE', wheer: 'WHERE', whrere: 'WHERE',
  oder: 'ORDER', odrer: 'ORDER', ordre: 'ORDER', gruop: 'GROUP', gropu: 'GROUP', goup: 'GROUP',
  vaules: 'VALUES', valuse: 'VALUES', vales: 'VALUES', valeus: 'VALUES', vlaues: 'VALUES', valus: 'VALUES',
  inot: 'INTO', itno: 'INTO', intp: 'INTO', slect: 'SELECT', selct: 'SELECT', seletc: 'SELECT', sleect: 'SELECT', selet: 'SELECT', selcet: 'SELECT',
  delte: 'DELETE', deleet: 'DELETE', delet: 'DELETE', udpate: 'UPDATE', updte: 'UPDATE', upadte: 'UPDATE', updat: 'UPDATE',
  isnert: 'INSERT', insrt: 'INSERT', insret: 'INSERT', inser: 'INSERT', craete: 'CREATE', creat: 'CREATE', tabel: 'TABLE', talbe: 'TABLE',
  distict: 'DISTINCT', distinc: 'DISTINCT', limt: 'LIMIT', lmit: 'LIMIT', betwen: 'BETWEEN', beetween: 'BETWEEN',
  jion: 'JOIN', joni: 'JOIN', innner: 'INNER', havin: 'HAVING', haveing: 'HAVING', adn: 'AND', likee: 'LIKE',
  orderby: 'ORDER BY', groupby: 'GROUP BY',
};
const TEXT_TYPES = /^(?:char|varchar|text|tinytext|mediumtext|longtext|date|datetime|time|timestamp|year|enum|set)$/;

export interface SqlContext {
  schema: Schema;
  /** Column types keyed "table.column" (lower case). */
  types?: Map<string, string>;
  /** The SQL is a PHP string: $variables are values, and it may be only a piece of a concatenated query. */
  inPhp?: boolean;
  eol: string;
}

const blank = (s: string): string => s.replace(/[^\n]/g, ' ');
const sameCase = (typed: string, keyword: string): string => (typed === typed.toLowerCase() ? keyword.toLowerCase() : keyword);
const change = (title: string, start: number, end: number, text: string, preferred = false): FixPlan => ({ title, preferred, changes: [{ start, end, text }] });

/** Comments and string contents blanked (quotes kept); in PHP strings $variables become a run of "0" (a value). */
export function maskSql(sql: string, inPhp: boolean): string {
  let s = sql.replace(/\/\*[\s\S]*?(?:\*\/|$)|--[ \t][^\n]*|--$|#[^\n]*/gm, blank);
  if (inPhp) s = s.replace(/\{\$[^}]*\}|\$\w+(?:\[[^\]]*\])?/g, m => '0'.repeat(m.length));
  return s.replace(/(['"])((?:\\.|(?!\1)[^\\])*)\1?/g, (m, q: string, body: string) => q + blank(body) + m.slice(1 + body.length));
}

interface Word {
  text: string;
  upper: string;
  start: number;
  end: number;
}

/** Problems of SQL text (a .sql file, or a SQL string of PHP code); `base` is its offset in the checked document. */
export function checkSql(sql: string, base: number, ctx: SqlContext): PageProblem[] {
  const problems: PageProblem[] = [];
  const masked = maskSql(sql, !!ctx.inPhp);
  const at = (s: number, e: number): { start: number; end: number } => ({ start: base + s, end: base + e });
  const tableOf = (name: string): string | undefined => [...ctx.schema.keys()].find(t => t.toLowerCase() === name.toLowerCase());
  const known = ctx.schema.size > 0;

  // Statements, split at ";" outside strings.
  const statements: [number, number][] = [];
  let from = 0;
  for (let i = 0; i <= masked.length; i++) {
    if (i === masked.length || masked[i] === ';') {
      if (masked.slice(from, i).trim()) statements.push([from, i]);
      from = i + 1;
    }
  }

  // .sql files: a new statement on a line of its own after one that was not ended with ";".
  const splits: number[] = [];
  if (!ctx.inPhp) {
    for (const [s, e] of statements) {
      const body = masked.slice(s, e);
      let depth = 0;
      const lines = body.split('\n');
      let offset = s;
      let prevEnd = -1;
      let prevText = '';
      for (const line of lines) {
        const m = /^(\s*)(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|GRANT|SHOW|USE|DESCRIBE|TRUNCATE)\b/i.exec(line);
        const first = /^\s*(\w+)/.exec(masked.slice(s, e))?.[1].toUpperCase();
        if (m && depth === 0 && prevEnd >= 0 && !/(?:\b(?:UNION|ALL|AS|INTO|EXISTS|IN|THEN|ELSE|BEGIN|AND|OR|NOT|TABLE)|[(,=])\s*$/i.test(prevText)
          && !(m[2].toUpperCase() === 'SELECT' && (first === 'INSERT' || first === 'CREATE') && !/\bVALUES\b/i.test(masked.slice(s, offset)))) {
          problems.push({
            code: 'sql-semicolon', ...at(prevEnd - 1, prevEnd), severity: 'error',
            message: `";" is missing here: the ${m[2].toUpperCase()} on the next line is read as part of this statement.`,
            fixes: [change('Add ";"', base + prevEnd, base + prevEnd, ';', true)],
          });
          splits.push(prevEnd);
        }
        for (const c of line) depth += c === '(' ? 1 : c === ')' ? -1 : 0;
        if (line.trim()) {
          prevEnd = offset + line.trimEnd().length;
          prevText = line;
        }
        offset += line.length + 1;
      }
    }
  }

  // Check each statement on its own, also those a missing ";" ran together.
  const pieces = statements.flatMap(([s, e]): [number, number][] => {
    const cuts = [s, ...splits.filter(x => x > s && x < e), e];
    return cuts.slice(1).map((c, k): [number, number] => [cuts[k], c]);
  });
  for (const [s, e] of pieces) {
    const text = masked.slice(s, e);
    const ws: Word[] = [...text.matchAll(/`[^`]*`|[A-Za-z_][\w$]*/g)].map(m => ({ text: m[0], upper: m[0].replace(/`/g, '').toUpperCase(), start: s + m.index!, end: s + m.index! + m[0].length }));
    if (!ws.length) continue;
    let kind = ws[0].upper;
    const fix = (w: Word, to: string, title = `Change to "${to}"`): FixPlan => change(title, base + w.start, base + w.end, to, true);
    const isName = (w: Word): boolean => w.text.startsWith('`') || !!tableOf(w.text) || [...ctx.schema.values()].some(c => c.some(x => x.toLowerCase() === w.text.toLowerCase()));

    // The statement keyword.
    if (!STATEMENTS.has(kind) && /^[A-Za-z]+$/.test(ws[0].text) && masked.slice(s, ws[0].start).trim() === '') {
      // Only near misses: END, DECLARE, LOOP… of stored routines are SQL too.
      const near = TYPOS[kind.toLowerCase()] ? [TYPOS[kind.toLowerCase()]] : kind.length < 4 ? [] : closestNames(kind, STATEMENTS).filter(n => editDistance(n, kind) <= 1).slice(0, 2);
      if (near.length && !(ctx.inPhp && !TYPOS[kind.toLowerCase()])) {
        problems.push({
          code: 'sql-keyword', ...at(ws[0].start, ws[0].end), severity: 'error', message: `"${ws[0].text}" is not a SQL statement: did you mean ${near[0]}?`,
          fixes: near.map((n, k) => change(`Change to "${sameCase(ws[0].text, n)}"`, base + ws[0].start, base + ws[0].end, sameCase(ws[0].text, n), k === 0)),
        });
        kind = near[0];
        ws[0].upper = near[0];
      }
    }

    // Misspelled keywords inside the statement.
    let hasFrom = false;
    for (const w of ws.slice(1)) {
      if (w.upper === 'FROM') hasFrom = true;
      const meant = TYPOS[w.text.toLowerCase()];
      if (!meant || isName(w)) continue;
      if (meant === 'FROM' && (hasFrom || !/^(?:SELECT|DELETE)$/.test(kind))) continue;
      if (meant === 'FROM') hasFrom = true;
      w.upper = meant.split(' ').pop()!;
      problems.push({
        code: 'sql-keyword', ...at(w.start, w.end), severity: 'error', message: `"${w.text}" is not a SQL keyword: did you mean ${meant}?`,
        fixes: [fix(w, sameCase(w.text, meant))],
      });
    }

    // Tables and aliases.
    const aliases = new Map<string, string>(); // alias or table name (lower) → table
    const tables: string[] = [];
    let unknownTable = false;
    for (let i = 0; i < ws.length; i++) {
      const prev = ws[i - 1]?.upper;
      const prev2 = ws[i - 2]?.upper;
      const isTablePlace = prev === 'FROM' || prev === 'JOIN' || prev === 'INTO' || (prev === 'UPDATE' && i === 1)
        || (prev === 'TABLE' && kind !== 'CREATE' && prev2 !== 'EXISTS') || (masked.slice(ws[i - 1]?.end ?? 0, ws[i].start).trim() === ',' && aliases.size > 0 && /^(?:SELECT|DELETE)$/.test(kind) && !hasClauseBetween(ws, i));
      if (!isTablePlace || KEYWORDS.has(ws[i].upper) && !ws[i].text.startsWith('`')) continue;
      const name = ws[i].text.replace(/`/g, '');
      const real = tableOf(name);
      if (real) {
        tables.push(real);
        aliases.set(real.toLowerCase(), real);
        const next = ws[i + 1];
        const alias = next?.upper === 'AS' ? ws[i + 2] : next && !KEYWORDS.has(next.upper) && masked.slice(ws[i].end, next.start).trim() === '' ? next : undefined;
        if (alias) aliases.set(alias.text.replace(/`/g, '').toLowerCase(), real);
      } else {
        unknownTable = true;
        if (known && kind !== 'CREATE') {
          const near = closestNames(name, ctx.schema.keys());
          if (near.length) {
            problems.push({
              code: 'sql-table', ...at(ws[i].start, ws[i].end), severity: 'warning',
              message: `There is no table "${name}" in the .sql files: did you mean "${near[0]}"?`,
              fixes: near.map((n, k) => change(`Change to "${n}"`, base + ws[i].start, base + ws[i].end, n, k === 0)),
            });
          }
        }
      }
    }

    // Columns: "t.col", and plain names when every table of the statement is known.
    const columnsOf = (t: string): string[] => ctx.schema.get(t) ?? [];
    const all = [...new Set(tables.flatMap(columnsOf))];
    const selectAliases = new Set<string>();
    let clause = kind;
    let inValues = false;
    let parens = 0;
    for (let i = 1; i < ws.length; i++) {
      const w = ws[i];
      const before = masked.slice(ws[i - 1].end, w.start);
      const after = masked.slice(w.end, ws[i + 1]?.start ?? e);
      parens += (before.match(/\(/g)?.length ?? 0) - (before.match(/\)/g)?.length ?? 0);
      if (/^(?:SELECT|FROM|WHERE|SET|ON|HAVING|BY|VALUES|VALUE|INTO|JOIN|LIMIT|USING)$/.test(w.upper)) {
        clause = w.upper;
        inValues = w.upper === 'VALUES' || w.upper === 'VALUE';
        continue;
      }
      if (KEYWORDS.has(w.upper) && !w.text.startsWith('`')) continue;
      if (/^\s*\(/.test(after)) continue; // a function
      if (/[@:]$/.test(before)) continue; // @variable, :parameter
      if (ws[i - 1]?.upper === 'AS') {
        if (clause === 'SELECT') selectAliases.add(w.text.toLowerCase());
        continue;
      }
      // In a SELECT list, a name right after another name or ")" is an alias.
      if (clause === 'SELECT' && /^\s*$/.test(before) && i > 1 && !KEYWORDS.has(ws[i - 1].upper)) {
        selectAliases.add(w.text.toLowerCase());
        continue;
      }
      if (clause === 'SELECT' && /\)\s*$/.test(before)) {
        selectAliases.add(w.text.toLowerCase());
        continue;
      }
      // VALUES (Jan, Kowalski): text without quotes is read as a column name.
      if (inValues && parens > 0 && !ctx.inPhp && !/^\s*\./.test(after)) {
        problems.push({
          code: 'sql-text-quotes', ...at(w.start, w.end), severity: 'error', message: `Text values need quotes: '${w.text}' (without them it is read as a column name).`,
          fixes: [change(`Change to '${w.text}'`, base + w.start, base + w.end, `'${w.text}'`, true)],
        });
        continue;
      }
      if (inValues || !known || unknownTable || !tables.length) continue;
      const dotted = /^\s*\.\s*$/.test(after) && ws[i + 1];
      if (dotted) {
        const t = aliases.get(w.text.replace(/`/g, '').toLowerCase());
        const col = ws[i + 1];
        const cname = col.text.replace(/`/g, '');
        if (t && cname !== '*' && !columnsOf(t).some(c => c.toLowerCase() === cname.toLowerCase())) {
          const near = closestNames(cname, columnsOf(t));
          problems.push({
            code: 'sql-column', ...at(col.start, col.end), severity: 'warning',
            message: `Table "${t}" has no column "${cname}"${near.length ? `: did you mean "${near[0]}"?` : ` (${columnsOf(t).join(', ')}).`}`,
            fixes: near.map((n, k) => change(`Change to "${n}"`, base + col.start, base + col.end, n, k === 0)),
          });
        }
        i++;
        continue;
      }
      if (/\.\s*$/.test(before)) continue;
      const name = w.text.replace(/`/g, '');
      if (aliases.has(name.toLowerCase()) || selectAliases.has(name.toLowerCase()) || all.some(c => c.toLowerCase() === name.toLowerCase())) continue;
      if (clause === 'FROM' || clause === 'JOIN' || clause === 'INTO' && parens === 0 || clause === 'LIMIT' || clause === 'USING') continue;
      const near = closestNames(name, all);
      // imie = Jan: a word after a comparison that is no column is text without quotes.
      const cmp = /(?:=|<>|!=|<|>|\bLIKE)\s*$/i.exec(before);
      const left = cmp ? ws[i - 1]?.text.replace(/`/g, '') : undefined;
      const leftType = left ? tables.map(t => ctx.types?.get(`${t}.${left}`.toLowerCase())).find(Boolean) : undefined;
      const isText = cmp && !ctx.inPhp && (!near.length || (leftType !== undefined && TEXT_TYPES.test(leftType)));
      const quote = change(`Change to '${w.text}'`, base + w.start, base + w.end, `'${w.text}'`, true);
      problems.push({
        code: isText ? 'sql-text-quotes' : 'sql-column', ...at(w.start, w.end), severity: isText ? 'error' : 'warning',
        message: isText
          ? `"${name}" is not a column of ${tables.join(', ')}: text values need quotes, '${name}'.`
          : `No column "${name}" in ${tables.join(', ')}${near.length ? `: did you mean "${near[0]}"?` : ` (${all.slice(0, 8).join(', ')}${all.length > 8 ? '…' : ''}).`}`,
        fixes: isText ? [quote, ...near.filter(n => n.toLowerCase() !== left?.toLowerCase()).map(n => change(`Change to "${n}" (a column)`, base + w.start, base + w.end, n))] : near.map((n, k) => change(`Change to "${n}"`, base + w.start, base + w.end, n, k === 0)),
      });
    }

    // == is not SQL: one "=" compares.
    for (const m of text.matchAll(/==/g)) {
      const pos = s + m.index!;
      problems.push({
        code: 'sql-equals', ...at(pos, pos + 2), severity: 'error', message: 'SQL compares with one "=", not "==".',
        fixes: [change('Change to "="', base + pos, base + pos + 2, '=', true)],
      });
    }

    // LIKE 'A*': the wildcards of SQL are % (any text) and _ (one character).
    for (const m of text.matchAll(/\bLIKE\s+(['"])/gi)) {
      const open = s + m.index! + m[0].length;
      const close = masked.indexOf(m[1], open);
      if (close < 0) continue;
      const pattern = sql.slice(open, close);
      if (!pattern.includes('*') || pattern.includes('%')) continue;
      const fixed = pattern.replace(/\*/g, '%');
      problems.push({
        code: 'sql-like', ...at(open, close), severity: 'error', message: `In LIKE "*" is an ordinary character: any text is "%" ('${fixed}').`,
        fixes: [change(`Change to '${fixed}'`, base + open, base + close, fixed, true)],
      });
    }

    // ORDER imie / GROUP klasa: BY is missing.
    for (const m of text.matchAll(/\b(ORDER|GROUP)(\s+)(?!BY\b)(?=[A-Za-z_`])/gi)) {
      const pos = s + m.index! + m[1].length;
      if (/^\s*(?:CREATE|ALTER)\b/i.test(text)) break;
      const by = m[1] === m[1].toLowerCase() ? ' by' : ' BY';
      problems.push({
        code: 'sql-keyword', ...at(s + m.index!, pos), severity: 'error', message: `${m[1].toUpperCase()} needs BY: ${m[1].toUpperCase()} BY column.`,
        fixes: [change(`Add "${by.trim()}"`, base + pos, base + pos, by, true)],
      });
    }

    // A "," right before ")" or FROM: one comma too many.
    for (const m of text.matchAll(/,(\s*)(?=\)|\bFROM\b)/gi)) {
      const pos = s + m.index!;
      const next = /^\s*(\)|FROM)/i.exec(text.slice(m.index! + 1))![1];
      problems.push({
        code: 'sql-comma', ...at(pos, pos + 1), severity: 'error', message: `There is nothing after this "," before ${next.toUpperCase()}: remove it.`,
        fixes: [change('Remove ","', base + pos, base + pos + 1, '', true)],
      });
    }

    // WHERE x = NULL is never true.
    for (const m of text.matchAll(/(!=|<>|=)\s*NULL\b/gi)) {
      const pos = s + m.index!;
      const lastClause = [...masked.slice(s, pos).matchAll(/\b(SET|WHERE|ON|HAVING)\b/gi)].pop()?.[1].toUpperCase();
      if (!lastClause || lastClause === 'SET') continue;
      const to = m[1] === '=' ? 'IS NULL' : 'IS NOT NULL';
      problems.push({
        code: 'sql-null', ...at(pos, pos + m[0].length), severity: 'error', message: `"${m[0]}" is never true in SQL: write ${to}.`,
        fixes: [change(`Change to "${to}"`, base + pos, base + pos + m[0].length, to, true)],
      });
    }

    // INSERT: as many values as columns.
    if (kind === 'INSERT' || kind === 'REPLACE') {
      const into = /\bINTO\s+(`[^`]+`|\w+)\s*(\(([^()]*)\))?\s*VALUES?\s*/i.exec(text);
      if (into) {
        const listed = into[3]?.split(',').map(x => x.trim().replace(/`/g, '')).filter(Boolean);
        const table = tableOf(into[1].replace(/`/g, ''));
        const columns = listed ?? (table ? columnsOf(table) : undefined);
        let i = into.index + into[0].length;
        while (columns && text[i] === '(') {
          let depth = 0;
          let j = i;
          const commas: number[] = [];
          for (; j < text.length; j++) {
            if (text[j] === '(') depth++;
            else if (text[j] === ')' && --depth === 0) break;
            else if (text[j] === ',' && depth === 1) commas.push(j);
          }
          if (j >= text.length) break;
          const count = text.slice(i + 1, j).trim() ? commas.length + 1 : 0;
          if (count !== columns.length) {
            problems.push({
              code: 'sql-insert-count', ...at(s + i, s + j + 1), severity: 'error',
              message: `${count} value${count === 1 ? '' : 's'} for ${columns.length} column${columns.length === 1 ? '' : 's'} (${columns.join(', ')}).`,
              fixes: [],
            });
          } else if (ctx.inPhp && table) {
            // '$imie' needs quotes in SQL when the column holds text.
            const starts = [i + 1, ...commas.map(c => c + 1)];
            const ends = [...commas, j];
            starts.forEach((v, k) => {
              const raw = sql.slice(s + v, s + ends[k]);
              const lead = raw.length - raw.trimStart().length;
              const value = raw.trim();
              const type = ctx.types?.get(`${table}.${columns[k]}`.toLowerCase());
              if (/^(?:\{\$[^}]*\}|\$\w+(?:\[[^\]]*\])?)$/.test(value) && type && TEXT_TYPES.test(type)) {
                const p = s + v + lead;
                problems.push({
                  code: 'sql-text-quotes', ...at(p, p + value.length), severity: 'warning',
                  message: `${columns[k]} holds text (${type}): ${value} needs quotes in the SQL, '${value}'.`,
                  fixes: [change(`Change to '${value}'`, base + p, base + p + value.length, `'${value}'`, true)],
                });
              }
            });
          }
          i = j + 1;
          while (/[\s,]/.test(text[i] ?? '')) i++;
        }
      }
    }

    // PHP: WHERE imie = $imie for a text column.
    if (ctx.inPhp && tables.length === 1) {
      for (const m of sql.slice(s, e).matchAll(/(`?)(\w+)\1\s*(=|<>|!=|LIKE)\s*(\{\$[^}]*\}|\$\w+(?:\[[^\]]*\])?)/gi)) {
        const p = s + m.index! + m[0].length - m[4].length;
        if (masked[p - 1] === "'" || masked[p - 1] === '"') continue;
        const type = ctx.types?.get(`${tables[0]}.${m[2]}`.toLowerCase());
        if (!type || !TEXT_TYPES.test(type)) continue;
        problems.push({
          code: 'sql-text-quotes', ...at(p, p + m[4].length), severity: 'warning',
          message: `${m[2]} holds text (${type}): ${m[4]} needs quotes in the SQL, '${m[4]}'.`,
          fixes: [change(`Change to '${m[4]}'`, base + p, base + p + m[4].length, `'${m[4]}'`, true)],
        });
      }
    }
  }
  return problems.sort((a, b) => a.start - b.start);
}

/** True when a clause keyword (WHERE, ON…) lies between the FROM list and the word at `i`. */
function hasClauseBetween(ws: Word[], i: number): boolean {
  for (let k = i - 1; k >= 0; k--) {
    if (ws[k].upper === 'FROM') return false;
    if (/^(?:WHERE|ON|SET|HAVING|BY|SELECT|VALUES|LIMIT)$/.test(ws[k].upper)) return true;
  }
  return true;
}
