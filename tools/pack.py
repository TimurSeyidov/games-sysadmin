"""Pack the converted assets into a few compact files (run after convert.py).

  public/assets/shapes/*.svg  -> public/assets/shapes.pack  (zlib JSON: compact svg text per shape)
                                 public/assets/images.bin   (bitmaps found inside the svgs, as WebP)
  _extract/video_png/<id>/*.png -> public/assets/video/<id>.bin (frames as WebP)
  public/data/movie.json       -> public/data/movie.json.z  (zlib)

Paths: FFDec writes absolute coordinates with 2 decimals (twips / 20). They are stored as
integer twips, relative to the previous point, in an upper-case `D` attribute that the
player expands back to a normal `d` (lossless).

usage: python3 -I tools/pack.py <public dir> <extract dir>
"""
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import uuid
import zlib
from concurrent.futures import ThreadPoolExecutor

PUB, EXTRACT = sys.argv[1], sys.argv[2]
CACHE = os.path.join(EXTRACT, '.webpcache')
os.makedirs(CACHE, exist_ok=True)
movie_path = os.path.join(PUB, 'data', 'movie.json')
movie = json.load(open(movie_path, encoding='utf-8'))


def webp(png: bytes, q: int) -> bytes:
    """Lossy WebP (smaller of lossy / lossless for small images), cached by content."""
    h = hashlib.sha1(png + bytes([q])).hexdigest()
    out = os.path.join(CACHE, h + '.webp')
    if not os.path.exists(out):
        tmp = os.path.join(CACHE, h + '.' + uuid.uuid4().hex)
        src = tmp + '.png'
        with open(src, 'wb') as fh:
            fh.write(png)
        lossy = tmp + '.a'
        subprocess.run(['cwebp', '-quiet', '-q', str(q), '-alpha_q', '90', '-m', '6', src, '-o', lossy], check=True)
        best = lossy
        if len(png) < 60000:
            ll = tmp + '.b'
            subprocess.run(['cwebp', '-quiet', '-lossless', '-z', '9', src, '-o', ll], check=True)
            if os.path.getsize(ll) < os.path.getsize(lossy):
                best = ll
        os.replace(best, out)
        for f in (src, lossy, tmp + '.b'):
            if os.path.exists(f):
                os.remove(f)
    with open(out, 'rb') as fh:
        return fh.read()


# ---- paths --------------------------------------------------------------------------------
TOK = re.compile(r'[MLQ]|-?\d+(?:\.\d+)?')
PATH_OK = re.compile(r'^[MLQ0-9.\s-]*$')
inexact = 0


def tw(x):
    global inexact
    v = float(x) * 20
    r = round(v)
    if abs(v - r) > 1e-6:
        inexact += 1
    return r


def enc_path(d):
    if not PATH_OK.match(d):
        return None
    toks = TOK.findall(d)
    cx = cy = 0
    i = 0
    cmd = None
    res = []
    last = None
    while i < len(toks):
        t = toks[i]
        if t in 'MLQ':
            cmd = t
            i += 1
            continue
        n = 2 if cmd in 'ML' else 4
        v = [tw(x) for x in toks[i:i + n]]
        i += n
        if cmd == 'M':
            c, nums = 'M', v
            cx, cy = v
        elif cmd == 'L':
            c, nums = 'l', [v[0] - cx, v[1] - cy]
            cx, cy = v
        else:
            c, nums = 'q', [v[0] - cx, v[1] - cy, v[2] - cx, v[3] - cy]
            cx, cy = v[2], v[3]
        s = ''.join(('' if (k < 0 or j == 0) else ' ') + str(k) for j, k in enumerate(nums))
        if c != last or c == 'M':
            res.append(c + s)
        else:
            res.append(('' if s[0] == '-' else ' ') + s)
        last = c
    return ''.join(res)


# ---- shapes + embedded bitmaps --------------------------------------------------------------
IMG = re.compile(r'data:image/(\w+);base64,([A-Za-z0-9+/=]+)')
pngs = []          # unique bitmaps
png_index = {}     # sha1 -> index


def img_ref(m):
    raw = base64.b64decode(m.group(2))
    h = hashlib.sha1(raw).hexdigest()
    if h not in png_index:
        png_index[h] = len(pngs)
        pngs.append(raw)
    return '@' + str(png_index[h])


def path_attr(m):
    e = enc_path(m.group(1))
    return ' d="' + m.group(1) + '"' if e is None else ' D="' + e + '"'


shapes = {}
for cid, c in movie['chars'].items():
    if not c.get('svg'):
        continue
    s = open(os.path.join(PUB, c['svg']), encoding='utf-8').read()
    s = IMG.sub(img_ref, s)
    s = re.sub(r' d="([^"]*)"', path_attr, s)
    s = re.sub(r'<\?xml[^>]*\?>', '', s)
    s = s.replace(' xmlns:ffdec="https://www.free-decompiler.com/flash"', '')
    s = re.sub(r' ffdec:[\w-]+="[^"]*"', '', s)
    s = re.sub(r'>\s+<', '><', s).strip()
    shapes[cid] = s
    del c['svg']
    c['pk'] = 1

with ThreadPoolExecutor(8) as ex:
    webps = list(ex.map(lambda p: webp(p, 85), pngs))
images = []
blob = bytearray()
for w in webps:
    images.append([len(blob), len(w)])
    blob += w
with open(os.path.join(PUB, 'assets', 'images.bin'), 'wb') as fh:
    fh.write(blob)
pack = json.dumps({'shapes': shapes, 'images': images}, ensure_ascii=False, separators=(',', ':')).encode()
with open(os.path.join(PUB, 'assets', 'shapes.pack'), 'wb') as fh:
    fh.write(zlib.compress(pack, 9))
shutil.rmtree(os.path.join(PUB, 'assets', 'shapes'), ignore_errors=True)
shutil.rmtree(os.path.join(PUB, 'assets', 'bitmaps'), ignore_errors=True)
print('shapes', len(shapes), 'pack', len(pack) // 1024, 'KB ->', os.path.getsize(os.path.join(PUB, 'assets', 'shapes.pack')) // 1024, 'KB;',
      'bitmaps', len(pngs), sum(map(len, pngs)) // 1024, 'KB ->', len(blob) // 1024, 'KB; inexact coords', inexact)

# ---- video ----------------------------------------------------------------------------------
vdir = os.path.join(PUB, 'assets', 'video')
for cid, c in movie['chars'].items():
    if c['t'] != 'video':
        continue
    src = os.path.join(EXTRACT, 'video_png', cid)
    # frames the extractor did not produce stay missing (drawn as nothing, as before)
    frames = [open(f, 'rb').read() if os.path.exists(f) else None
              for f in (os.path.join(src, f'{i}.png') for i in range(c.get('n') or 1))]
    with ThreadPoolExecutor(8) as ex:
        ws = list(ex.map(lambda p: p and webp(p, 80), frames))
    offs, blob = [], bytearray()
    for w in ws:
        if w is None:
            offs.append(0)
            continue
        offs.append([len(blob), len(w)])
        blob += w
    shutil.rmtree(os.path.join(vdir, cid), ignore_errors=True)
    os.makedirs(vdir, exist_ok=True)
    with open(os.path.join(vdir, cid + '.bin'), 'wb') as fh:
        fh.write(blob)
    c.pop('dir', None)
    c['bin'] = f'assets/video/{cid}.bin'
    c['fr'] = offs
    print('video', cid, len(frames), 'frames', sum(len(f) for f in frames if f) // 1024, 'KB ->', len(blob) // 1024, 'KB')

# total size of the files the player downloads at start (for the loading screen)
loaded = [c.get('file') for c in movie['chars'].values() if c.get('t') == 'sound']
loaded += [c['stream']['file'] for c in movie['chars'].values() if c.get('stream')]
loaded += [c['bin'] for c in movie['chars'].values() if c.get('bin')]
loaded += [f['file'] for f in movie['fonts'].values() if f.get('file')]
loaded += ['assets/shapes.pack', 'assets/images.bin']
movie['bytes'] = sum(os.path.getsize(os.path.join(PUB, f)) for f in set(filter(None, loaded)))
h = hashlib.sha1()
for f in sorted(set(filter(None, loaded))):
    with open(os.path.join(PUB, f), 'rb') as fh:
        h.update(f.encode() + fh.read())
movie['version'] = h.hexdigest()[:12]
print('download', movie['bytes'] // 1024, 'KB +movie, version', movie['version'])

data = json.dumps(movie, ensure_ascii=False, separators=(',', ':')).encode()
with open(movie_path + '.z', 'wb') as fh:
    fh.write(zlib.compress(data, 9))
os.remove(movie_path)
print('movie.json', len(data) // 1024, 'KB ->', os.path.getsize(movie_path + '.z') // 1024, 'KB')
