#!/usr/bin/env python3
"""Transpile FFDec-decompiled AS2 timeline scripts into JS source strings for the runtime.

Usage: python3 -I tools/transpile.py <extract_dir>/scripts <out_js>

The runtime compiles each body with `new Function('__s', 'with(__s){...}')` so that
unqualified identifiers resolve against the movie clip (AS2 timeline scope).

Transformations (outside of strings/comments):
  and/or/not/<>          -> && / || / ! / !=
  top-level `var x = v`  -> `x = v`   (AS2: timeline variable)
  top-level `var x;`     -> removed
  top-level function f() -> hoisted `f = function f(){...};`
  eval(                  -> __eval(
"""
import json
import os
import re
import sys


TOKEN = re.compile(r'''
    (?P<ws>\s+)
  | (?P<lc>//[^\n]*)
  | (?P<bc>/\*.*?\*/)
  | (?P<str>"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')
  | (?P<num>0x[0-9a-fA-F]+|\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+)
  | (?P<id>[A-Za-z_$][A-Za-z0-9_$]*)
  | (?P<op><>|===|!==|==|!=|<=|>=|&&|\|\||\+\+|--|[-+*/%]=|<<=|>>>=|>>=|>>>|<<|>>|[{}()\[\];,.<>+\-*/%!=?:&|^~])
''', re.S | re.X)


def tokenize(src):
    out = []
    pos = 0
    while pos < len(src):
        m = TOKEN.match(src, pos)
        if not m:
            raise ValueError(f'cannot tokenize at {pos}: {src[pos:pos+30]!r}')
        kind = m.lastgroup
        out.append((kind, m.group()))
        pos = m.end()
    return out


WORD_OPS = {'and': '&&', 'or': '||', 'not': '!'}


def transform(src):
    toks = tokenize(src)
    # pass 1: word operators, eval
    t2 = []
    for i, (k, v) in enumerate(toks):
        if k == 'id' and v in WORD_OPS:
            # make sure it's not a property access like obj.and
            prev = next((x for x in reversed(t2) if x[0] not in ('ws', 'lc', 'bc')), None)
            if not (prev and prev[1] == '.'):
                t2.append(('op', WORD_OPS[v]))
                if v == 'not':
                    pass
                continue
        if k == 'op' and v == '<>':
            t2.append(('op', '!='))
            continue
        if k == 'id' and v == 'eval':
            prev = next((x for x in reversed(t2) if x[0] not in ('ws', 'lc', 'bc')), None)
            if not (prev and prev[1] == '.'):
                t2.append(('id', '__eval'))
                continue
        t2.append((k, v))
    toks = t2

    # pass 2: top-level var / function handling
    hoisted = []
    body = []
    depth = 0
    paren = 0
    i = 0
    n = len(toks)

    def next_sig(j):
        while j < n and toks[j][0] in ('ws', 'lc', 'bc'):
            j += 1
        return j

    while i < n:
        k, v = toks[i]
        if k == 'op':
            if v == '{':
                depth += 1
            elif v == '}':
                depth -= 1
            elif v == '(':
                paren += 1
            elif v == ')':
                paren -= 1
        if depth == 0 and k == 'id' and v == 'function':
            j = next_sig(i + 1)
            if j < n and toks[j][0] == 'id':
                # function declaration: capture through matching brace
                name = toks[j][1]
                start = i
                # find opening brace
                b = j
                while toks[b][1] != '{':
                    b += 1
                d = 0
                e = b
                while True:
                    if toks[e][1] == '{':
                        d += 1
                    elif toks[e][1] == '}':
                        d -= 1
                        if d == 0:
                            break
                    e += 1
                text = ''.join(x[1] for x in toks[start:e + 1])
                hoisted.append(f'{name} = {text};\n')
                i = e + 1
                continue
        if depth == 0 and k == 'id' and v == 'var':
            j = next_sig(i + 1)
            # `var x;` -> drop entirely
            if j < n and toks[j][0] == 'id':
                j2 = next_sig(j + 1)
                if j2 < n and toks[j2][1] == ';' and paren == 0:
                    i = j2 + 1
                    continue
            i += 1  # drop `var`, keep the rest (assignment)
            # also drop following whitespace
            while i < n and toks[i][0] == 'ws':
                i += 1
            continue
        body.append(v)
        i += 1
    return safe_access(''.join(hoisted) + ''.join(body))


KEYWORDS = {'return', 'typeof', 'new', 'delete', 'in', 'instanceof', 'case', 'void', 'throw', 'else', 'do',
            'if', 'while', 'for', 'switch', 'catch', 'function', 'var', 'with', 'break', 'continue', 'default',
            'try', 'finally'}
ASSIGN = {'=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '>>>='}


def safe_access(src):
    """Emulate AS2 null tolerance: reads/calls through undefined yield undefined, writes are dropped.

    a.b.c      -> a?.b?.c
    f(x)       -> f?.(x)
    a.b.c = v  -> (a?.b ?? __sink).c = v
    """
    toks = [t for t in tokenize(src)]
    sig = [i for i, t in enumerate(toks) if t[0] not in ('ws', 'lc', 'bc')]
    # mark tokens: we rewrite into a list of strings
    out = [v for _, v in toks]
    kinds = [k for k, _ in toks]

    def prev_sig(pos):
        j = pos - 1
        while j >= 0 and kinds[j] in ('ws', 'lc', 'bc'):
            j -= 1
        return j

    def ends_expr(j):
        if j < 0:
            return False
        k, v = kinds[j], out[j]
        if k == 'id':
            return v not in KEYWORDS or v == 'this'
        if k in ('str', 'num'):
            return True
        return v in (')', ']')

    # 1. find `new` expressions: protect their callee + argument parens from ?.( conversion
    protected_call = set()
    protected_dot = set()
    for idx in sig:
        if kinds[idx] == 'id' and out[idx] == 'new':
            j = idx + 1
            while j < len(out):
                if kinds[j] in ('ws', 'lc', 'bc'):
                    j += 1
                    continue
                if kinds[j] == 'id' or out[j] == '.':
                    if out[j] == '.':
                        protected_dot.add(j)
                    j += 1
                    continue
                if out[j] == '(':
                    protected_call.add(j)
                break
    # 2. convert . [ ( after expressions
    is_member = [False] * len(out)
    for idx in sig:
        v = out[idx]
        if kinds[idx] != 'op':
            continue
        p = prev_sig(idx)
        if v == '.' and idx not in protected_dot and p >= 0 and kinds[p] != 'num':
            out[idx] = '?.'
            is_member[idx] = True
        elif v == '[' and ends_expr(p) and kinds[p] not in ('str', 'num'):
            out[idx] = '?.['
            is_member[idx] = True
        elif v == '(' and idx not in protected_call and ends_expr(p) and kinds[p] not in ('str', 'num'):
            # skip `function name(`
            pp = prev_sig(p)
            if kinds[p] == 'id' and pp >= 0 and out[pp] == 'function':
                continue
            if kinds[p] == 'id' and out[p] in KEYWORDS:
                continue
            out[idx] = '?.('
    # 3. fix assignment targets
    match = {}
    stack = []
    for i, v in enumerate(out):
        if kinds[i] != 'op' and v not in ('?.(', '?.['):
            continue
        if v in ('(', '[', '{', '?.(', '?.['):
            stack.append(i)
        elif v in (')', ']', '}'):
            if stack:
                o = stack.pop()
                match[i] = o
                match[o] = i

    def chain_start(end):
        """Walk back from token index `end` (last token of a member chain) to the chain start."""
        j = end
        last_link = None  # index of the token beginning the last member link
        while j >= 0:
            if kinds[j] in ('ws', 'lc', 'bc'):
                j -= 1
                continue
            v = out[j]
            if v in (')', ']'):
                o = match.get(j)
                if o is None:
                    return None, None
                if last_link is None and out[o] == '?.[':
                    last_link = o
                j = o - 1
                continue
            if kinds[j] == 'id' or kinds[j] in ('str', 'num'):
                p = prev_sig(j)
                if p >= 0 and out[p] in ('?.', '.'):
                    if last_link is None:
                        last_link = p
                    j = p - 1
                    continue
                return j, last_link
            return None, None
        return None, None

    for i, v in enumerate(out):
        if kinds[i] != 'op' or v not in ASSIGN | {'++', '--'}:
            continue
        p = prev_sig(i)
        if v in ('++', '--') and not ends_expr(p):
            continue  # prefix inc/dec: rare in decompiled AS2, leave as is
        if not ends_expr(p):
            continue
        start, link = chain_start(p)
        if start is None or link is None:
            continue
        # turn last link into plain access, wrap object part
        if out[link] == '?.':
            out[link] = '.'
        elif out[link] == '?.[':
            out[link] = '['
        out[start] = '(' + out[start]
        # find token before link to append ` ?? __sink)`
        q = prev_sig(link)
        out[q] = out[q] + ' ?? __sink)'
    return ''.join(out)


HDR = re.compile(r'^\s*(onClipEvent|on)\s*\(([^)]*)\)\s*\{', re.S)


def strip_handler(src):
    m = HDR.match(src)
    if not m:
        return None, None, src
    body = src[m.end():]
    body = body[:body.rstrip().rfind('}')]
    return m.group(1), [e.strip() for e in m.group(2).split(',')], body


def owner_id(dirname):
    if dirname == '.':
        return 0
    m = re.match(r'^(?:DefineSprite|DefineButton2|DefineButton)_(\d+)', dirname)
    return int(m.group(1)) if m else None


def main(SRC, OUT):
    frames = {}
    clips = {}
    buttons = {}
    errors = []


    def compile_js(src, where):
        try:
            return transform(src)
        except Exception as ex:  # noqa
            errors.append((where, str(ex)))
            return '/* transpile error */'


    def doaction_index(fn):
        m = re.match(r'^DoAction(?:_(\d+))?\.as$', fn)
        if not m:
            return None
        return int(m.group(1) or 1)


    for dirpath, dirnames, filenames in os.walk(SRC):
        rel = os.path.relpath(dirpath, SRC)
        if rel.startswith('__Packages'):
            continue
        parts = [] if rel == '.' else rel.split(os.sep)
        for fn in filenames:
            if not fn.endswith('.as'):
                continue
            path = os.path.join(dirpath, fn)
            with open(path, encoding='utf-8') as fh:
                src = fh.read()
            # locate owner + frame
            owner = 0
            rest = parts
            if parts and not parts[0].startswith('frame_'):
                owner = owner_id(parts[0])
                rest = parts[1:]
                if owner is None:
                    continue  # DoInitAction / packages handled by hand
            if parts and parts[0].startswith('DefineButton'):
                kind, events, body = strip_handler(src)
                if kind is None:
                    errors.append((path, 'no handler header'))
                    continue
                js = compile_js(body, path)
                b = buttons.setdefault(str(owner), {})
                for ev in (events or []):
                    b.setdefault(ev, []).append(js)
                continue
            if not rest or not rest[0].startswith('frame_'):
                # e.g. DoInitAction.as directly in sprite dir
                continue
            frame = int(rest[0].split('_')[1])
            if len(rest) == 1:
                idx = doaction_index(fn)
                if idx is None:
                    continue
                key = f'{owner}:{frame}'
                frames.setdefault(key, {})[idx] = compile_js(src, path)
            else:
                m = re.match(r'^PlaceObject\d?_(\d+)_(?:(.*)_)?(\d+)$', rest[1])
                if not m:
                    errors.append((path, 'bad placeobject dir'))
                    continue
                depth = int(m.group(3))
                kind, events, body = strip_handler(src)
                if kind is None:
                    errors.append((path, 'no handler header'))
                    continue
                js = compile_js(body, path)
                key = f'{owner}:{frame}:{depth}'
                c = clips.setdefault(key, {})
                for ev in (events or []):
                    c.setdefault(ev, []).append(js)

    frames_out = {k: [v[i] for i in sorted(v)] for k, v in frames.items()}
    out = {'frames': frames_out, 'clips': clips, 'buttons': buttons}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as fh:
        fh.write('// Generated by tools/transpile.py from the decompiled AS2 sources. Do not edit by hand;\n')
        fh.write('// put fixes in src/game/overrides.js instead.\n')
        fh.write('export default ')
        json.dump(out, fh, ensure_ascii=False, indent=0)
        fh.write(';\n')
    print('frame scripts', sum(len(v) for v in frames_out.values()), 'clip handlers', len(clips), 'buttons', len(buttons))
    for e in errors:
        print('ERR', e)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
