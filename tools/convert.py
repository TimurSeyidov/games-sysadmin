#!/usr/bin/env python3
"""Convert FFDec export (swf.xml + exported assets) into runtime data for the JS player.

Usage: python3 -I tools/convert.py <extract_dir> <out_public_dir>

Produces:
  <out>/data/movie.json      characters, timelines, exports
  <out>/assets/shapes/*.svg  shape/text/morph graphics (copied)
  <out>/assets/sounds/*.mp3  event + stream sounds (copied)
  <out>/assets/fonts/*.ttf   embedded fonts (copied)
"""
import json
import os
import re
import shutil
import sys
import xml.etree.ElementTree as ET

EXTRACT, OUT = sys.argv[1], sys.argv[2]
TW = 20.0  # twips per pixel


def fnum(v, d=0.0):
    return float(v) if v is not None else d


def matrix(el):
    if el is None:
        return None
    a = fnum(el.get('scaleX'), 1.0) if el.get('hasScale') == 'true' else 1.0
    d = fnum(el.get('scaleY'), 1.0) if el.get('hasScale') == 'true' else 1.0
    b = fnum(el.get('rotateSkew0')) if el.get('hasRotate') == 'true' else 0.0
    c = fnum(el.get('rotateSkew1')) if el.get('hasRotate') == 'true' else 0.0
    tx = fnum(el.get('translateX')) / TW
    ty = fnum(el.get('translateY')) / TW
    return [round(a, 6), round(b, 6), round(c, 6), round(d, 6), round(tx, 3), round(ty, 3)]


def cxform(el):
    """Return [rMul,gMul,bMul,aMul,rAdd,gAdd,bAdd,aAdd] with multipliers as 0..1 floats."""
    if el is None:
        return None
    mul = el.get('hasMultTerms') == 'true'
    add = el.get('hasAddTerms') == 'true'
    r = [1.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0]
    if mul:
        r[0] = int(el.get('redMultTerm', 256)) / 256
        r[1] = int(el.get('greenMultTerm', 256)) / 256
        r[2] = int(el.get('blueMultTerm', 256)) / 256
        r[3] = int(el.get('alphaMultTerm', 256)) / 256
    if add:
        r[4] = int(el.get('redAddTerm', 0))
        r[5] = int(el.get('greenAddTerm', 0))
        r[6] = int(el.get('blueAddTerm', 0))
        r[7] = int(el.get('alphaAddTerm', 0))
    return [round(x, 5) for x in r]


def rgba(el):
    if el is None:
        return None
    return [int(el.get('red', 0)), int(el.get('green', 0)), int(el.get('blue', 0)), int(el.get('alpha', 255))]


def filters(el):
    if el is None:
        return None
    out = []
    for f in el:
        t = f.get('type')
        if t == 'BLURFILTER':
            out.append({'t': 'blur', 'bx': fnum(f.get('blurX')), 'by': fnum(f.get('blurY')), 'q': int(f.get('passes', 1))})
        elif t == 'GLOWFILTER':
            out.append({'t': 'glow', 'bx': fnum(f.get('blurX')), 'by': fnum(f.get('blurY')),
                        'str': fnum(f.get('strength'), 1), 'inner': f.get('innerGlow') == 'true',
                        'ko': f.get('knockout') == 'true', 'c': rgba(f.find('glowColor'))})
        elif t == 'DROPSHADOWFILTER':
            out.append({'t': 'shadow', 'bx': fnum(f.get('blurX')), 'by': fnum(f.get('blurY')),
                        'ang': fnum(f.get('angle')), 'dist': fnum(f.get('distance')),
                        'str': fnum(f.get('strength'), 1), 'inner': f.get('innerShadow') == 'true',
                        'ko': f.get('knockout') == 'true', 'c': rgba(f.find('dropShadowColor'))})
        elif t == 'COLORMATRIXFILTER':
            m = f.find('matrix')
            vals = [fnum(x.text) for x in m] if m is not None else []
            out.append({'t': 'cmatrix', 'm': vals})
    return out or None


SVG_SIZE = re.compile(r'height="([\d.\-]+)px" width="([\d.\-]+)px"')
SVG_TR = re.compile(r'<g transform="matrix\(1\.0, 0\.0, 0\.0, 1\.0, ([\d.\-]+), ([\d.\-]+)\)"')


def svg_geom(path):
    """FFDec puts the graphic at (-xmin,-ymin) in an svg of size w x h."""
    with open(path, 'r', encoding='utf-8', errors='replace') as fh:
        head = fh.read(4000)
    m = SVG_SIZE.search(head)
    t = SVG_TR.search(head)
    if not m:
        return None
    h, w = float(m.group(1)), float(m.group(2))
    tx, ty = (float(t.group(1)), float(t.group(2))) if t else (0.0, 0.0)
    return {'x': -tx, 'y': -ty, 'w': w, 'h': h}


chars = {}
exports = {}
root_frames = []
root_labels = {}
fonts = {}

os.makedirs(os.path.join(OUT, 'data'), exist_ok=True)
for sub in ('shapes', 'sounds', 'fonts', 'bitmaps'):
    os.makedirs(os.path.join(OUT, 'assets', sub), exist_ok=True)


def copy_asset(src, sub, name):
    dst = os.path.join(OUT, 'assets', sub, name)
    if not os.path.exists(dst) or os.path.getsize(dst) != os.path.getsize(src):
        shutil.copyfile(src, dst)
    return f'assets/{sub}/{name}'


def add_shape(cid, src_dir):
    src = os.path.join(EXTRACT, src_dir, f'{cid}.svg')
    if not os.path.exists(src):
        print('missing svg', src_dir, cid)
        return None
    g = svg_geom(src)
    g['svg'] = copy_asset(src, 'shapes', f'{cid}.svg')
    return g


def save_stream(cid, st):
    name = f'stream_{cid}.mp3'
    dst = os.path.join(OUT, 'assets', 'sounds', name)
    with open(dst, 'wb') as fh:
        fh.write(st['data'])
    return {'start': st['start'], 'end': st.get('end', st['start']), 'file': f'assets/sounds/{name}'}


def timeline(items, frames, labels, owner):
    """Convert a list of tag elements into per-frame op lists."""
    cur = []
    stream = None
    doaction_count = 0
    for it in items:
        t = it.get('type')
        if t == 'ShowFrameTag':
            frames.append(cur)
            cur = []
            doaction_count = 0
        elif t in ('PlaceObject2Tag', 'PlaceObject3Tag', 'PlaceObjectTag'):
            op = {'d': int(it.get('depth'))}
            if it.get('placeFlagMove') == 'true':
                op['mv'] = 1
            if it.get('placeFlagHasCharacter') == 'true' or it.get('characterId'):
                if it.get('characterId'):
                    op['c'] = int(it.get('characterId'))
            m = matrix(it.find('matrix'))
            if m is not None:
                op['m'] = m
            cx = cxform(it.find('colorTransform'))
            if cx is not None:
                op['cx'] = cx
            if it.get('name'):
                op['n'] = it.get('name')
            if it.get('placeFlagHasRatio') == 'true':
                op['r'] = int(it.get('ratio'))
            if it.get('placeFlagHasClipDepth') == 'true':
                op['cd'] = int(it.get('clipDepth'))
            if it.get('placeFlagHasFilterList') == 'true':
                op['f'] = filters(it.find('surfaceFilterList'))
            if it.get('placeFlagHasBlendMode') == 'true':
                op['bm'] = int(it.get('blendMode'))
            if it.get('placeFlagHasVisible') == 'true':
                op['vis'] = int(it.get('visible', 1))
            if it.get('placeFlagHasClipActions') == 'true':
                op['ca'] = 1  # resolved later against exported scripts
            cur.append(['p', op])
        elif t in ('RemoveObject2Tag', 'RemoveObjectTag'):
            cur.append(['x', int(it.get('depth'))])
        elif t == 'FrameLabelTag':
            labels[it.get('name')] = len(frames) + 1
        elif t == 'DoActionTag':
            doaction_count += 1
            cur.append(['a', doaction_count])
        elif t == 'StartSoundTag':
            si = it.find('soundInfo')
            info = {}
            if si is not None:
                if si.get('syncStop') == 'true':
                    info['stop'] = 1
                if si.get('syncNoMultiple') == 'true':
                    info['nomult'] = 1
                if si.get('hasLoops') == 'true':
                    info['loops'] = int(si.get('loopCount', 1))
            cur.append(['s', int(it.get('soundId')), info])
        elif t in ('SoundStreamHeadTag', 'SoundStreamHead2Tag'):
            if it.get('streamSoundCompression') == '2':
                stream = {'start': None, 'data': bytearray()}
        elif t == 'SoundStreamBlockTag':
            if stream is not None:
                if stream['start'] is None:
                    stream['start'] = len(frames) + 1
                raw = bytes.fromhex(it.get('streamSoundData') or '')
                stream['data'] += raw[4:]  # skip SampleCount + SeekSamples
                stream['end'] = len(frames) + 1
        elif t == 'VideoFrameTag':
            pass  # frame index comes from the PlaceObject ratio
    if cur:
        frames.append(cur)
    return stream


def static_text(it):
    """DefineText -> {m, recs:[{f, s, c, x, y, g:[[glyphIndex, advance], ...]}]} (pixels).
    Font, colour, size and offsets carry over from the previous record when not set."""
    recs = []
    font, size, color, x, y = None, 12, [0, 0, 0, 255], 0.0, 0.0
    tr = it.find('textRecords')
    for r in (tr if tr is not None else []):
        if r.get('styleFlagsHasFont') == 'true':
            font = int(r.get('fontId'))
            size = int(r.get('textHeight')) / TW
        if r.get('styleFlagsHasColor') == 'true':
            color = rgba(r.find('textColor'))
        if r.get('styleFlagsHasXOffset') == 'true':
            x = int(r.get('xOffset')) / TW
        if r.get('styleFlagsHasYOffset') == 'true':
            y = int(r.get('yOffset')) / TW
        ge = r.find('glyphEntries')
        glyphs = []
        for g in (ge if ge is not None else []):
            glyphs.append([int(g.get('glyphIndex')), int(g.get('glyphAdvance')) / TW])
        recs.append({'f': font, 's': size, 'c': color, 'x': x, 'y': y, 'g': glyphs})
        x += sum(a for _, a in glyphs)
    return {'m': matrix(it.find('textMatrix')), 'recs': recs}


def handle_top(it):
    t = it.get('type')
    if t in ('DefineShapeTag', 'DefineShape2Tag', 'DefineShape3Tag', 'DefineShape4Tag'):
        cid = int(it.get('shapeId'))
        g = add_shape(cid, 'shapes')
        if g:
            g['t'] = 'shape'
            chars[cid] = g
    elif t in ('DefineMorphShapeTag', 'DefineMorphShape2Tag'):
        cid = int(it.get('characterId'))
        g = add_shape(cid, 'svgx/morphshapes')
        if g:
            g['t'] = 'shape'
            g['morph'] = 1
            chars[cid] = g
    elif t in ('DefineTextTag', 'DefineText2Tag'):
        cid = int(it.get('characterID'))
        g = add_shape(cid, 'svgx/texts')
        if g:
            g['t'] = 'shape'
            g['text'] = 1
            g['st'] = static_text(it)
            chars[cid] = g
    elif t == 'DefineEditTextTag':
        cid = int(it.get('characterID'))
        b = it.find('bounds')
        e = {
            't': 'edit',
            'x': int(b.get('Xmin')) / TW, 'y': int(b.get('Ymin')) / TW,
            'w': (int(b.get('Xmax')) - int(b.get('Xmin'))) / TW,
            'h': (int(b.get('Ymax')) - int(b.get('Ymin'))) / TW,
            'font': int(it.get('fontId')) if it.get('hasFont') == 'true' else None,
            'size': int(it.get('fontHeight', 240)) / TW,
            'color': rgba(it.find('textColor')),
            'align': int(it.get('align', 0)) if it.get('hasLayout') == 'true' else 0,
            'leading': int(it.get('leading', 0)) / TW if it.get('hasLayout') == 'true' else 0,
            'lm': int(it.get('leftMargin', 0)) / TW if it.get('hasLayout') == 'true' else 0,
            'rm': int(it.get('rightMargin', 0)) / TW if it.get('hasLayout') == 'true' else 0,
            'html': it.get('html') == 'true',
            'multiline': it.get('multiline') == 'true',
            'wrap': it.get('wordWrap') == 'true',
            'readOnly': it.get('readOnly') == 'true',
            'noSelect': it.get('noSelect') == 'true',
            'border': it.get('border') == 'true',
            'password': it.get('password') == 'true',
            'autoSize': it.get('autoSize') == 'true',
            'useOutlines': it.get('useOutlines') == 'true',
            'var': it.get('variableName') or None,
            'text': it.get('initialText') if it.get('hasText') == 'true' else '',
        }
        chars[cid] = e
    elif t == 'DefineSpriteTag':
        cid = int(it.get('spriteId'))
        frames, labels = [], {}
        sub = it.find('subTags')
        stream = timeline(list(sub) if sub is not None else [], frames, labels, cid)
        s = {'t': 'sprite', 'frames': frames, 'n': int(it.get('frameCount'))}
        if labels:
            s['labels'] = labels
        if stream and stream['start']:
            s['stream'] = save_stream(cid, stream)
        chars[cid] = s
    elif t in ('DefineButton2Tag', 'DefineButtonTag'):
        cid = int(it.get('buttonId'))
        recs = []
        chs = it.find('characters')
        for r in (chs if chs is not None else []):
            if r.get('type') != 'BUTTONRECORD':
                continue
            st = ''
            st += 'u' if r.get('buttonStateUp') == 'true' else ''
            st += 'o' if r.get('buttonStateOver') == 'true' else ''
            st += 'd' if r.get('buttonStateDown') == 'true' else ''
            st += 'h' if r.get('buttonStateHitTest') == 'true' else ''
            rec = {'c': int(r.get('characterId')), 'd': int(r.get('placeDepth')), 's': st,
                   'm': matrix(r.find('placeMatrix'))}
            cx = cxform(r.find('colorTransform'))
            if cx and cx != [1, 1, 1, 1, 0, 0, 0, 0]:
                rec['cx'] = cx
            if r.get('buttonHasFilterList') == 'true':
                rec['f'] = filters(r.find('filterList'))
            recs.append(rec)
        acts = []
        ac = it.find('actions')
        for a in (ac if ac is not None else []):
            conds = [k for k, v in a.attrib.items() if k.startswith('cond') and v == 'true']
            key = int(a.get('condKeyPress', 0))
            acts.append({'conds': conds, 'key': key})
        chars[cid] = {'t': 'button', 'recs': recs, 'acts': acts,
                      'menu': it.get('trackAsMenu') == 'true'}
    elif t in ('DefineBitsTag', 'DefineBitsJPEG2Tag', 'DefineBitsJPEG3Tag', 'DefineBitsLosslessTag',
               'DefineBitsLossless2Tag'):
        pass  # bitmaps are embedded in the shape SVGs
    elif t in ('DefineSoundTag',):
        cid = int(it.get('soundId'))
        chars[cid] = {'t': 'sound'}
    elif t == 'DefineVideoStreamTag':
        cid = int(it.get('characterID'))
        chars[cid] = {'t': 'video', 'w': int(it.get('width')), 'h': int(it.get('height')),
                      'n': int(it.get('numFrames'))}
    elif t in ('DefineFont2Tag', 'DefineFont3Tag', 'DefineFontTag'):
        cid = int(it.get('fontID') or it.get('fontId'))
        name = (it.get('fontName') or '').replace('\\u0000', '').replace('\x00', '')
        ct = it.find('codeTable')
        codes = [int(x.text) for x in ct] if ct is not None else []
        fonts[cid] = {'codes': codes, 'name': name, 'bold': it.get('fontFlagsBold') == 'true',
                      'italic': it.get('fontFlagsItalic') == 'true',
                      'ascent': int(it.get('fontAscent', 0)) / 20 / 1024 * 20 if it.get('fontAscent') else None}
    elif t == 'ExportAssetsTag':
        tags = [int(x.text) for x in it.find('tags')]
        names = [x.text for x in it.find('names')]
        for i, n in zip(tags, names):
            exports[n] = i


# ---- streaming parse of the 190MB xml -------------------------------------------------
path = os.path.join(EXTRACT, 'swf.xml')
depth = 0
root_items = []
header = {}
ctx = ET.iterparse(path, events=('start', 'end'))
for ev, el in ctx:
    if ev == 'start':
        depth += 1
        if depth == 1:
            header = dict(el.attrib)
        continue
    # end
    depth -= 1
    if depth == 2 and el.tag == 'item':  # direct child of <swf><tags>
        t = el.get('type')
        if t in ('ShowFrameTag', 'PlaceObject2Tag', 'PlaceObject3Tag', 'RemoveObject2Tag', 'FrameLabelTag',
                 'DoActionTag', 'StartSoundTag', 'SoundStreamHeadTag', 'SoundStreamHead2Tag',
                 'SoundStreamBlockTag'):
            # keep a lightweight copy for the root timeline
            cp = ET.Element('item', dict(el.attrib))
            for ch in el:
                cp.append(ch)
            root_items.append(cp)
        else:
            handle_top(el)
        el.clear()
    elif depth == 1 and el.tag == 'tags':
        pass

root = {'t': 'sprite', 'frames': [], 'n': int(header.get('frameCount', 1))}
root_lbl = {}
rs = timeline(root_items, root['frames'], root_lbl, 0)
if root_lbl:
    root['labels'] = root_lbl
if rs and rs['start']:
    root['stream'] = save_stream(0, rs)

# ---- scripts: map exported .as files ---------------------------------------------------
# Script ids are referenced from the timeline as ['a', k] meaning k-th DoAction of that frame;
# the transpiler emits them keyed "<owner>:<frame>:<k>", owner = sprite id or 0 for root.

# ---- sounds ---------------------------------------------------------------------------
snd_dir = os.path.join(EXTRACT, 'sounds')
for fn in os.listdir(snd_dir):
    m = re.match(r'^(-?\d+)(?:_(.*))?\.(mp3|wav)$', fn)
    if not m:
        continue
    sid = int(m.group(1))
    if sid < 0:
        continue
    rel = copy_asset(os.path.join(snd_dir, fn), 'sounds', f'{sid}.{m.group(3)}')
    c = chars.get(sid)
    if c is None:
        print('sound file for unknown char', fn)
        continue
    if c['t'] == 'sound':
        c['file'] = rel
    else:
        print('ignoring sound file', fn, c['t'])
if root.get('stream'):
    pass

# ---- fonts ----------------------------------------------------------------------------
font_dir = os.path.join(EXTRACT, 'fonts')
for fn in os.listdir(font_dir):
    m = re.match(r'^(\d+)_(.*)\.ttf$', fn)
    if m:
        fid = int(m.group(1))
        fonts.setdefault(fid, {'name': m.group(2)})
        fonts[fid]['file'] = copy_asset(os.path.join(font_dir, fn), 'fonts', f'{fid}.ttf')

# ---- videos ---------------------------------------------------------------------------
for cid, c in chars.items():
    if c['t'] == 'video':
        c['dir'] = f'assets/video/{cid}'

movie = {
    'w': int(header.get('displayRect', 0) or 800), 'h': 600,
    'fps': float(header.get('frameRate', 24)),
    'frames': int(header.get('frameCount', 1)),
    'chars': {str(k): v for k, v in sorted(chars.items())},
    'fonts': {str(k): v for k, v in sorted(fonts.items())},
    'exports': exports,
    'root': root,
}
movie['w'] = 800
with open(os.path.join(OUT, 'data', 'movie.json'), 'w', encoding='utf-8') as fh:
    json.dump(movie, fh, ensure_ascii=False, separators=(',', ':'))

kinds = {}
for c in chars.values():
    kinds[c['t']] = kinds.get(c['t'], 0) + 1
print('chars', kinds, 'exports', len(exports), 'fonts', len(fonts), 'root frames', len(root['frames']))
print('streams', [(k, v['stream']) for k, v in chars.items() if v.get('t') == 'sprite' and v.get('stream')])
