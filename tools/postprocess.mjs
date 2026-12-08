// AST post-processing of transpiled AS2 code: emulate AS2 equality semantics.
//   a == b  -> __eq(a, b)        a != b -> !__eq(a, b)
// (AS2/SWF7+: Number("") is NaN, so "" == 0 is false, unlike JS.)
import * as acorn from 'acorn';
import * as walk from 'acorn-walk';
import MagicString from 'magic-string';
import fs from 'fs';

function transform(code, where) {
  let ast;
  try {
    ast = acorn.parse(code, { ecmaVersion: 2022, sourceType: 'script', allowReturnOutsideFunction: true });
  } catch (e) {
    console.error('parse error', where, e.message);
    return code;
  }
  const s = new MagicString(code);
  const nodes = [];
  walk.full(ast, (n) => {
    if (n.type === 'BinaryExpression' && ['==', '!=', '<=', '>='].includes(n.operator)) nodes.push(n);
  });
  // innermost first is not required with MagicString as long as we only insert around ranges
  for (const n of nodes) {
    if (n.operator === '<=' || n.operator === '>=') {
      // AVM1 has no <= / >=: compilers emit NOT(a > b) / NOT(a < b), which is true for NaN operands
      const between = code.slice(n.left.end, n.right.start);
      const opIdx = between.indexOf(n.operator);
      s.overwrite(n.left.end + opIdx, n.left.end + opIdx + 2, n.operator === '<=' ? '>' : '<');
      s.appendLeft(n.start, '!(');
      s.prependRight(n.end, ')');
      continue;
    }
    const neg = n.operator === '!=';
    // replace operator text between left.end and right.start with ","
    const between = code.slice(n.left.end, n.right.start);
    const opIdx = between.indexOf(n.operator);
    s.overwrite(n.left.end + opIdx, n.left.end + opIdx + 2, ',');
    s.appendLeft(n.start, (neg ? '!' : '') + '__eq(');
    s.prependRight(n.end, ')');
  }
  return s.toString();
}

async function processModule(file, mapFn) {
  const mod = await import('file://' + fs.realpathSync(file) + '?t=' + Date.now());
  const data = mod.default;
  const out = mapFn(data);
  const header = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.startsWith('//')).join('\n');
  fs.writeFileSync(file, header + '\nexport default ' + JSON.stringify(out, null, 0) + ';\n');
}

const [, , scriptsFile, classesFile] = process.argv;
let count = 0;
await processModule(scriptsFile, (d) => {
  const fr = {};
  for (const [k, list] of Object.entries(d.frames)) fr[k] = list.map((b, i) => { count++; return transform(b, k + '#' + i); });
  const mapEv = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([e, l]) => [e, l.map((b) => { count++; return transform(b, k + ' ' + e); })]))]));
  return { frames: fr, clips: mapEv(d.clips), buttons: mapEv(d.buttons) };
});
await processModule(classesFile, (body) => { count++; return transform(body, 'classes'); });
console.log('postprocessed', count, 'bodies');
