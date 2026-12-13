import { phpBlocks } from '../sync/htmlParse';
import type { Schema } from '../sql/sqlText';
import { maskPhpCode } from './formRules';
import { closestNames, editDistance } from './jsRules';
import { removeTag } from './pageRules';
import type { FixPlan, PageProblem } from './pageRules';
import { checkSql } from './sqlRules';

const words = (s: string): string[] => s.trim().split(/\s+/);

/** Built-in functions students use, for "did you mean" on a misspelled call. */
const FUNCTIONS = words(`
echo print isset empty unset count strlen strtolower strtoupper ucfirst ucwords lcfirst trim ltrim rtrim str_replace
str_repeat str_pad str_split strrev strpos stripos strrpos substr substr_count str_contains str_starts_with str_ends_with
explode implode join sprintf printf number_format nl2br htmlspecialchars htmlentities strip_tags addslashes stripslashes
wordwrap similar_text levenshtein md5 sha1 hash password_hash password_verify crypt base64_encode base64_decode urlencode
urldecode rawurlencode json_encode json_decode serialize unserialize var_dump print_r var_export gettype settype intval
floatval boolval strval is_numeric is_int is_integer is_float is_string is_bool is_array is_null is_object array
array_push array_pop array_shift array_unshift array_merge array_slice array_splice array_keys array_values
array_key_exists array_search in_array array_sum array_product array_map array_filter array_reduce array_reverse
array_unique array_count_values array_fill array_flip array_rand array_column array_combine array_diff array_intersect
range compact extract list sort rsort asort arsort ksort krsort usort uasort uksort shuffle min max abs round floor ceil
sqrt pow intdiv fmod rand mt_rand random_int pi date time mktime strtotime checkdate date_default_timezone_set
microtime sleep usleep header setcookie session_start session_destroy session_unset session_id session_regenerate_id
file_exists file_get_contents file_put_contents fopen fclose fgets fgetcsv fputcsv fwrite fread feof file unlink mkdir
rmdir is_dir is_file scandir basename dirname pathinfo realpath move_uploaded_file filesize copy rename glob
preg_match preg_match_all preg_replace preg_split preg_quote filter_var filter_input mail exit die define defined
function_exists method_exists property_exists class_exists call_user_func func_get_args error_reporting ini_set
set_error_handler trigger_error http_response_code ob_start ob_get_clean uniqid ctype_digit ctype_alpha ctype_upper
ctype_lower mb_strlen mb_substr mb_strtolower mb_strtoupper iconv
mysqli_connect mysqli_close mysqli_query mysqli_fetch_assoc mysqli_fetch_array mysqli_fetch_row mysqli_fetch_all
mysqli_fetch_object mysqli_num_rows mysqli_affected_rows mysqli_insert_id mysqli_error mysqli_errno mysqli_connect_error
mysqli_connect_errno mysqli_real_escape_string mysqli_set_charset mysqli_select_db mysqli_prepare mysqli_stmt_bind_param
mysqli_stmt_execute mysqli_stmt_get_result mysqli_stmt_bind_result mysqli_stmt_fetch mysqli_stmt_close mysqli_free_result
mysqli_report mysqli_begin_transaction mysqli_commit mysqli_rollback mysqli_multi_query mysqli_data_seek mysqli_field_count
mysqli_num_fields mysqli_fetch_field
`);
const KNOWN = new Set(FUNCTIONS);
/** Words a statement can start with, followed by a value: "ehco $x" is echo. */
const VALUE_STATEMENTS = ['echo', 'print', 'return', 'include', 'require', 'include_once', 'require_once', 'global', 'unset'];
const KEYWORDS = new Set(words(`
abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty
enddeclare endfor endforeach endif endswitch endwhile enum extends final finally fn for foreach function global goto if
implements include include_once instanceof insteadof interface isset list match namespace new or print private protected
public readonly require require_once return static switch throw trait try unset use var while xor yield true false null
self parent int float string bool void mixed object iterable never exit die
`));
const SUPERGLOBALS = new Set(words('this _GET _POST _REQUEST _SESSION _COOKIE _SERVER _FILES _ENV GLOBALS argv argc php_errormsg http_response_header'));
/** Removed in PHP 7: the mysqli function each was replaced by. */
const MYSQL_OLD: Readonly<Record<string, string>> = {
  mysql_connect: 'mysqli_connect', mysql_query: 'mysqli_query', mysql_fetch_assoc: 'mysqli_fetch_assoc', mysql_fetch_array: 'mysqli_fetch_array',
  mysql_fetch_row: 'mysqli_fetch_row', mysql_num_rows: 'mysqli_num_rows', mysql_close: 'mysqli_close', mysql_error: 'mysqli_error',
  mysql_select_db: 'mysqli_select_db', mysql_real_escape_string: 'mysqli_real_escape_string', mysql_insert_id: 'mysqli_insert_id',
  mysql_affected_rows: 'mysqli_affected_rows', mysql_fetch_object: 'mysqli_fetch_object', mysql_free_result: 'mysqli_free_result',
};
/** Lines that need no ";": control statements, declarations, and what continues on the next line. */
const NO_SEMICOLON_START = /^\s*(?:if|elseif|else|while|for|foreach|switch|function|fn|class|interface|trait|enum|try|catch|finally|do|namespace|declare|match|case|default|abstract|final|public|private|protected|static\s+function|readonly)\b/i;
const STATEMENT_START = /^\s*(?:\$\w|echo\b|print\b|return\b|include(?:_once)?\b|require(?:_once)?\b|break\b|continue\b|unset\s*\(|exit\b|die\b|throw\b|global\b|\+\+|--|[a-z_]\w*\s*\()/i;

export interface PhpContext {
  eol: string;
  schema?: Schema;
  types?: Map<string, string>;
  /** PHP text of the files this one includes (variables and functions they define). */
  included?: string[];
}

const change = (title: string, start: number, end: number, text: string, preferred = false): FixPlan => ({ title, preferred, changes: [{ start, end, text }] });

/** Variables a PHP text gives a value to (assignments, loops, parameters, out-arguments…), and functions it defines. */
function definitions(code: string): { vars: Set<string>; functions: Set<string> } {
  const vars = new Set<string>();
  const functions = new Set<string>();
  for (const m of code.matchAll(/\$(\w+)\s*(?:\[[^\]]*\]\s*)*(?:[.+\-*/%]|\?\?|\*\*)?=(?![=>])/g)) vars.add(m[1]);
  for (const m of code.matchAll(/\bas\s+&?\$(\w+)(?:\s*=>\s*&?\$(\w+))?/g)) vars.add(m[1]).add(m[2] ?? m[1]);
  for (const m of code.matchAll(/\bfunction\s*&?\s*(\w*)\s*\(([^)]*)\)(?:\s*use\s*\(([^)]*)\))?/g)) {
    if (m[1]) functions.add(m[1].toLowerCase());
    for (const v of `${m[2]} ${m[3] ?? ''}`.matchAll(/\$(\w+)/g)) vars.add(v[1]);
  }
  for (const m of code.matchAll(/\bfn\s*\(([^)]*)\)/g)) for (const v of m[1].matchAll(/\$(\w+)/g)) vars.add(v[1]);
  for (const m of code.matchAll(/\b(?:global|static|catch\s*\([^$)]*)\s*((?:&?\$\w+\s*,?\s*)+)/g)) for (const v of m[1].matchAll(/\$(\w+)/g)) vars.add(v[1]);
  for (const m of code.matchAll(/(?:\blist\s*\(|\[)([^\]\)]*)[\])]\s*=(?!=)/g)) for (const v of m[1].matchAll(/\$(\w+)/g)) vars.add(v[1]);
  // Any argument of a call may be filled in by it (preg_match($p, $s, $m), mysqli_stmt_bind_result…).
  for (const m of code.matchAll(/\b\w+\s*\(([^()]*)\)/g)) for (const v of m[1].matchAll(/&?\$(\w+)/g)) if (m[0].includes('&') || /preg_match|bind_result|bind_param|parse_str|exec|similar_text|getimagesize/.test(m[0])) vars.add(v[1]);
  return { vars, functions };
}

/** Problems of the PHP code of a .php file: syntax mistakes PHP stops at, and slips that make it do something else. */
export function checkPhp(text: string, ctx: PhpContext): PageProblem[] {
  if (!text.includes('<?')) return [];
  const problems: PageProblem[] = [];
  const code = maskPhpCode(text);
  const blocks = phpBlocks(text);
  const included = (ctx.included ?? []).map(t => maskPhpCode(t));
  const own = definitions(code);
  const defs = { vars: new Set(own.vars), functions: new Set(own.functions) };
  for (const inc of included) {
    const d = definitions(inc);
    d.vars.forEach(v => defs.vars.add(v));
    d.functions.forEach(f => defs.functions.add(f));
  }
  const includesUnread = /\b(?:include|require)(?:_once)?\b/.test(code) && !included.length;
  const dynamicVars = /\$\$|\bextract\s*\(|\bcompact\s*\(|\$GLOBALS\b|\bparse_str\s*\(/.test(code) || includesUnread;
  const usedVars = new Set([...code.matchAll(/\$(\w+)/g)].map(m => m[1]));

  // Strings: their offsets, from the masked code (a quote, blanks, the same quote).
  const strings: { start: number; end: number; quote: string }[] = [];
  for (const m of code.matchAll(/(["'])[ \t\r\n]*\1/g)) strings.push({ start: m.index!, end: m.index! + m[0].length, quote: m[1] });

  const lines: { start: number; text: string; code: string }[] = [];
  for (const [bs, be] of blocks) {
    let offset = bs;
    for (const line of code.slice(bs, be).split('\n')) {
      lines.push({ start: offset, text: text.slice(offset, offset + line.length), code: line });
      offset += line.length + 1;
    }
  }
  const nextCodeLine = (i: number): string | undefined => lines.slice(i + 1).find(l => l.code.replace(/<\?(?:php|=)?/, '').trim())?.code;

  for (let i = 0; i < lines.length; i++) {
    const { start, code: line } = lines[i];
    const body = line.replace(/^(\s*)<\?(?:php\b|=)?/, (m, ws: string) => ws + ' '.repeat(m.length - ws.length));
    const trimmed = body.trim();
    if (!trimmed || body.includes('?>')) continue;
    const prev = lines.slice(0, i).reverse().find(l => l.code.replace(/<\?(?:php|=)?/, '').trim());
    const prevEnds = !prev || /(?:[;{}]|<\?(?:php)?|\*\/)\s*$/.test(prev.code) || /^\s*(?:<\?php\s*)?$/.test(prev.code);
    const opens = (body.match(/\(/g) ?? []).length;
    const closes = (body.match(/\)/g) ?? []).length;
    const brackets = (body.match(/\[/g) ?? []).length - (body.match(/\]/g) ?? []).length;

    // A statement line without ";" when the next line starts a new statement.
    if (prevEnds && STATEMENT_START.test(body) && !NO_SEMICOLON_START.test(body) && opens === closes && brackets === 0
      && !/[;{}([,.=+\-*/&|?:<>!\\]\s*$/.test(body) && !/\b(?:else|do|try|and|or|xor|new|as|instanceof)\s*$/i.test(body)) {
      const next = nextCodeLine(i);
      if (next === undefined || STATEMENT_START.test(next) || NO_SEMICOLON_START.test(next) || /^\s*(?:\}|\?>)/.test(next)) {
        const end = start + body.trimEnd().length;
        if (!(next !== undefined && /^\s*\?>/.test(next) && i + 1 < lines.length && lines[i + 1].code === next)) {
          problems.push({
            code: 'php-semicolon', start: end - 1, end, severity: 'error', message: 'This line needs ";" at the end: PHP stops here with a syntax error.',
            fixes: [change('Add ";"', end, end, ';', true)],
          });
        }
      }
    }

    // A ")" missing before ";": mysqli_query($conn, $sql;
    if (prevEnds && /;\s*$/.test(body) && opens > closes && !/\bfor\s*\(/.test(body)) {
      const semi = start + body.trimEnd().length - 1;
      const missing = opens - closes;
      problems.push({
        code: 'php-paren', start: semi, end: semi + 1, severity: 'error', message: `${missing === 1 ? 'A ")" is' : `${missing} ")" are`} missing before ";".`,
        fixes: [change(`Add "${')'.repeat(missing)}"`, semi, semi, ')'.repeat(missing), true)],
      });
    }

    // imie = 5; (a variable without $)
    const bare = /^(\s*)([a-zA-Z_]\w*)\s*(?:[.+\-*/]?=(?![=>])|\+\+|--)/.exec(body);
    if (bare && !KEYWORDS.has(bare[2].toLowerCase()) && !/^[A-Z0-9_]+$/.test(bare[2])) {
      const s = start + bare[1].length;
      problems.push({
        code: 'php-dollar', start: s, end: s + bare[2].length, severity: 'error', message: `PHP variables start with $: write $${bare[2]}.`,
        fixes: [change(`Change to $${bare[2]}`, s, s, '$', true)],
      });
    }

    // ehco $x;
    const stmt = /^(\s*)([a-zA-Z_]\w*)(\s+)(?=[$"'(\d])/.exec(body);
    if (stmt && prevEnds && !KEYWORDS.has(stmt[2].toLowerCase()) && !defs.functions.has(stmt[2].toLowerCase())) {
      const near = closestNames(stmt[2].toLowerCase(), VALUE_STATEMENTS).filter(n => editDistance(n, stmt[2].toLowerCase()) <= 2);
      if (near.length) {
        const s = start + stmt[1].length;
        problems.push({
          code: 'php-keyword', start: s, end: s + stmt[2].length, severity: 'error', message: `"${stmt[2]}" is not a PHP word: did you mean ${near[0]}?`,
          fixes: near.map((n, k) => change(`Change to "${n}"`, s, s + stmt[2].length, n, k === 0)),
        });
      }
    }
  }

  for (const [bs, be] of blocks) {
    const block = code.slice(bs, be);

    // Calls: mysql_*, misspelled built-in functions.
    for (const m of block.matchAll(/(?<![$\w>:\\])(?<!->)(?<!new\s)(?<!function\s)([a-zA-Z_]\w*)\s*\(/g)) {
      const name = m[1];
      const lower = name.toLowerCase();
      const s = bs + m.index!;
      if (KEYWORDS.has(lower) || KNOWN.has(lower) || defs.functions.has(lower)) continue;
      if (/(?:->|::|\bnew\s+|\bfunction\s+|&\s*)$/.test(code.slice(Math.max(0, s - 12), s))) continue;
      const old = MYSQL_OLD[lower];
      if (old) {
        problems.push({
          code: 'php-mysql', start: s, end: s + name.length, severity: 'error',
          message: `${name}() was removed in PHP 7: use ${old}()${old === 'mysqli_query' ? ', which takes the connection first: mysqli_query($conn, $sql)' : ''}.`,
          fixes: [change(`Change to ${old}`, s, s + name.length, old, true)],
        });
        continue;
      }
      if (includesUnread && !lower.startsWith('mysqli')) continue;
      const near = closestNames(lower, FUNCTIONS).filter(n => editDistance(n, lower) <= (lower.length > 6 ? 2 : 1)).slice(0, 3);
      if (!near.length) continue;
      problems.push({
        code: 'php-function', start: s, end: s + name.length, severity: 'error', message: `${name}() is not defined: did you mean ${near[0]}()?`,
        fixes: near.map((n, k) => change(`Change to ${n}`, s, s + name.length, n, k === 0)),
      });
    }

    // $_POST[imie]: a key without quotes.
    for (const m of block.matchAll(/\$\w+\s*\[\s*([a-zA-Z_]\w*)\s*\]/g)) {
      const key = m[1];
      if (/^[A-Z0-9_]+$/.test(key) || KEYWORDS.has(key.toLowerCase())) continue;
      const s = bs + m.index! + m[0].lastIndexOf(key);
      problems.push({
        code: 'php-key-quotes', start: s, end: s + key.length, severity: 'error', message: `Array keys are strings: write ['${key}'] (without quotes PHP looks for a constant ${key}).`,
        fixes: [change(`Change to '${key}'`, s, s + key.length, `'${key}'`, true)],
      });
    }

    // if ($a = 5): an assignment where a comparison was meant.
    for (const m of block.matchAll(/\b(if|elseif|while)\s*\(/g)) {
      const open = bs + m.index! + m[0].length - 1;
      let depth = 0;
      let close = -1;
      for (let j = open; j < be; j++) {
        if (code[j] === '(') depth++;
        else if (code[j] === ')' && --depth === 0) {
          close = j;
          break;
        }
      }
      if (close < 0) continue;
      const cond = code.slice(open + 1, close);
      const a = /^\s*\$\w+(?:\[[^\]]*\])?\s*(=)(?![=>])\s*(?:-?\d+(?:\.\d+)?|"[ \t]*"|'[ \t]*'|true|false|null)\s*$/i.exec(cond);
      if (!a) continue;
      const s = open + 1 + a.index + a[0].indexOf('=', a[0].indexOf('$'));
      problems.push({
        code: 'php-assign-condition', start: s, end: s + 1, severity: 'error', message: '"=" gives the variable a new value, so the condition is always the same: compare with "==".',
        fixes: [change('Change to "=="', s, s + 1, '==', true)],
      });
    }
  }

  // "Wynik: " + $x: + adds numbers, "." joins strings.
  for (const str of strings) {
    const content = text.slice(str.start + 1, str.end - 1);
    if (/^\s*-?\d+(?:\.\d+)?\s*$/.test(content)) continue;
    const after = /^\s*(\+=?)(?![+=]|=)/.exec(code.slice(str.end));
    const before = /(\+=?)\s*$/.exec(code.slice(Math.max(0, str.start - 20), str.start));
    const ops: [number, string][] = [];
    if (after && after[1] === '+') ops.push([str.end + after[0].indexOf('+'), '+']);
    if (before) {
      const s = str.start - before[0].length;
      if (code[s - 1] !== '+') ops.push([s, before[1]]);
    }
    for (const [s, op] of ops) {
      if (problems.some(p => p.code === 'php-concat' && p.start === s)) continue;
      const to = op === '+=' ? '.=' : '.';
      problems.push({
        code: 'php-concat', start: s, end: s + op.length, severity: 'error', message: `In PHP "${op}" ${op === '+=' ? 'adds' : 'adds numbers'}: join text with "${to}".`,
        fixes: [change(`Change to "${to}"`, s, s + op.length, to, true)],
      });
    }
  }

  // 'Witaj $imie': single quotes print the name, not the value.
  for (const str of strings) {
    if (str.quote !== "'") continue;
    const content = text.slice(str.start + 1, str.end - 1);
    const vars = [...content.matchAll(/(?<!\\)\$([a-zA-Z_]\w*)/g)].filter(v => usedVars.has(v[1]) && (defs.vars.has(v[1]) || SUPERGLOBALS.has(v[1])));
    if (!vars.length || /^\s*\/|\\\$/.test(content)) continue;
    const inner = content.replace(/\\'/g, "'").replace(/(?<!\\)"/g, '\\"');
    problems.push({
      code: 'php-single-quotes', start: str.start, end: str.end, severity: 'warning',
      message: `In '…' PHP prints "$${vars[0][1]}" as it is written: use "…" to put in the value.`,
      fixes: [change('Change to double quotes', str.start, str.end, `"${inner}"`, true)],
    });
  }

  // $imei where only $imie gets a value.
  if (!dynamicVars) {
    const seen = new Set<string>();
    for (const m of code.matchAll(/\$([a-zA-Z_]\w*)/g)) {
      const v = m[1];
      if (defs.vars.has(v) || SUPERGLOBALS.has(v) || v.length < 3) continue;
      if (/->\s*$|::\s*$/.test(code.slice(Math.max(0, m.index! - 3), m.index!))) continue;
      const near = closestNames(v, defs.vars).filter(n => n !== v && n.length >= 3);
      if (!near.length) continue;
      const s = m.index! + 1;
      problems.push({
        code: 'php-variable', start: m.index!, end: s + v.length, severity: 'warning',
        message: `$${v} never gets a value${seen.has(v) ? '' : ` in this file`}: did you mean $${near[0]}?`,
        fixes: near.map((n, k) => change(`Change to $${n}`, s, s + v.length, n, k === 0)),
      });
      seen.add(v);
    }
  }

  // Braces over all PHP blocks of the file (an if may open in one block and close in another).
  const stack: number[] = [];
  for (const [bs, be] of blocks) {
    for (let j = bs; j < be; j++) {
      if (code[j] === '{') stack.push(j);
      else if (code[j] === '}') {
        if (stack.length) stack.pop();
        else {
          problems.push({
            code: 'php-brace', start: j, end: j + 1, severity: 'error', message: 'This "}" closes nothing.',
            fixes: [{ title: 'Remove this "}"', preferred: true, changes: [removeTag(text, j, j + 1)] }],
          });
        }
      }
    }
  }
  if (stack.length) {
    const open = stack[stack.length - 1];
    const [lbs, lbe] = blocks[blocks.length - 1];
    const closeTag = text.slice(lbs, lbe).endsWith('?>');
    let at = closeTag ? lbe - 2 : text.trimEnd().length;
    while (at > lbs && /[ \t]/.test(text[at - 1])) at--;
    const lineStartAt = text.lastIndexOf('\n', open) + 1;
    const indent = /^[ \t]*/.exec(text.slice(lineStartAt))![0];
    const needsBreak = !/\n\s*$/.test(text.slice(lbs, at));
    problems.push({
      code: 'php-brace', start: open, end: open + 1, severity: 'error',
      message: stack.length === 1 ? 'This "{" is never closed with "}".' : `${stack.length} "{" are never closed with "}".`,
      fixes: [change(`Add "${'}'.repeat(stack.length)}" at the end of the PHP code`, at, at, `${needsBreak ? ctx.eol : ''}${indent}${'}'.repeat(stack.length)}${ctx.eol}`, true)],
    });
  }

  // SQL in strings: "SELECT … FROM …", checked as SQL when the string is the whole query.
  for (const str of strings) {
    const content = text.slice(str.start + 1, str.end - 1);
    if (!/^\s*[a-z]+\s+[\s\S]*\b(?:FROM|INTO|SET|TABLE|WHERE|VALUES|FORM|INOT|VAULES|WHER)\b/i.test(content)) continue;
    if (!/^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|REPLACE|SLECT|SELCT|SELET|ISNERT|INSRT|UDPATE|UPDTE|DELTE|DELET)\b/i.test(content)) continue;
    if (/\.\s*$/.test(code.slice(Math.max(0, str.start - 5), str.start)) || /^\s*\./.test(code.slice(str.end, str.end + 5))) continue;
    problems.push(...checkSql(content, str.start + 1, { schema: ctx.schema ?? new Map(), types: ctx.types, inPhp: true, eol: ctx.eol }));
  }

  return problems.sort((a, b) => a.start - b.start);
}

/** Paths a PHP text includes (include 'db.php', require_once "config.php"). */
export function includedPaths(text: string): string[] {
  return [...text.matchAll(/\b(?:include|require)(?:_once)?\s*\(?\s*(["'])([^"'$]+)\1/g)].map(m => m[2]);
}

