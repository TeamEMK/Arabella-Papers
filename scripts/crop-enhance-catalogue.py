"""
Crop a photographed catalogue page down to the page itself, and sharpen it a
touch. For when a design was photographed on a desk or in a binder rather
than scanned flat: the shot carries the desk, the binder spine, or a shadowed
gap between the page and whatever it was photographed against, and the photo
reads a little flat next to a real scan.

    python scripts/crop-enhance-catalogue.py "Wax Seal" "Ribbon" "Rhinestone"
    python scripts/crop-enhance-catalogue.py "Wax Seal" --live
    python scripts/crop-enhance-catalogue.py "Wax Seal" --dry

Always run against the categories whose CURRENT bytes are the original,
unprocessed photo - running it twice over its own output stacks the crop and
the sharpening a second time and degrades the image. There is no "undo" here;
if a category needs doing again from scratch, re-run
scripts/import-catalogue.py for it first to put the untouched photo back.

HOW THE CROP IS FOUND. A pure-white mounting background and a dark shadow
gap both read as "not the page" against the page's own cream/grey tone - but
a naive single-threshold scan can be fooled by a page whose content happens
to be very dark in one place (the Ribbon PDF has a row of three near-black
ribbons that once made this very script crop off a whole title and two rows
above it). So each edge is found by scanning in from that edge and asking for
a run of SIDE_RUN_FRAC of the image's own width/height, read at full
resolution, that sits in the page's brightness band - long enough that a
single dark design cannot satisfy it by itself, short enough to still find
the page a few dozen pixels past the shadow. Whatever is deep inside the
image is never examined, so a dark block in the middle can never be mistaken
for the image's own background, however dark it runs.

A page with no real background to trim (Wax Seal's two charts are already
full-bleed) is left exactly as it was, since asking for 2.5% of the frame to
be in-band at every edge already fails closed on those.
"""
import argparse
import io
import os
import re

import numpy as np
import pymysql
from PIL import Image, ImageEnhance, ImageFilter, ImageOps

# MEDIUMBLOB's actual ceiling, with room to spare.
MAX_BLOB_BYTES = 16 * 1024 * 1024 - 65536

# How much of the page is page-toned rather than near-white or near-black.
# Below this, a pixel is called background (shadow or mounting white); between
# the two it is called page.
DARK_FLOOR = 60
LIGHT_CEILING = 250

# A run this long, found scanning in from an edge, is trusted as "this is the
# page starting here" - long enough that no single swatch or heading is this
# wide or tall relative to its own page.
SIDE_RUN_FRAC = 0.025
MIN_SIDE_RUN = 40

# Below this fraction of the original width/height, the crop is treated as a
# failed read (an all-background or all-content image) and skipped rather
# than risk mangling a page nothing is actually wrong with.
MIN_KEEP_FRAC = 0.30


def _first_stable_from_left(profile, ok_run):
    run = 0
    for i, v in enumerate(profile):
        if DARK_FLOOR < v < LIGHT_CEILING:
            run += 1
            if run >= ok_run:
                return i - ok_run + 1
        else:
            run = 0
    return 0


def _first_stable_from_right(profile, ok_run):
    run = 0
    n = len(profile)
    for i in range(n - 1, -1, -1):
        v = profile[i]
        if DARK_FLOOR < v < LIGHT_CEILING:
            run += 1
            if run >= ok_run:
                return i + ok_run
        else:
            run = 0
    return n


def page_bbox(img):
    gray = np.array(img.convert('L'))
    h, w = gray.shape
    col_med = np.median(gray, axis=0)
    row_med = np.median(gray, axis=1)
    ok_run_c = max(MIN_SIDE_RUN, int(w * SIDE_RUN_FRAC))
    ok_run_r = max(MIN_SIDE_RUN, int(h * SIDE_RUN_FRAC))
    left = _first_stable_from_left(col_med, ok_run_c)
    right = _first_stable_from_right(col_med, ok_run_c)
    top = _first_stable_from_left(row_med, ok_run_r)
    bottom = _first_stable_from_right(row_med, ok_run_r)
    return left, top, right, bottom


def process(blob):
    """Crop to the page, then lift contrast and sharpen a little. Returns
    (full_jpeg_bytes, thumb_jpeg_bytes, crop_box, final_size)."""
    img = Image.open(io.BytesIO(blob)).convert('RGB')
    w, h = img.size
    left, top, right, bottom = page_bbox(img)
    pad = 10
    left = max(0, left - pad)
    top = max(0, top - pad)
    right = min(w, right + pad)
    bottom = min(h, bottom + pad)

    too_small = (right - left) < MIN_KEEP_FRAC * w or (bottom - top) < MIN_KEEP_FRAC * h
    cropped = img if too_small else img.crop((left, top, right, bottom))

    enhanced = ImageOps.autocontrast(cropped, cutoff=1)
    enhanced = ImageEnhance.Contrast(enhanced).enhance(1.08)
    enhanced = enhanced.filter(ImageFilter.UnsharpMask(radius=1.2, percent=40, threshold=3))
    enhanced = ImageEnhance.Brightness(enhanced).enhance(1.02)

    quality = 92
    while True:
        buf = io.BytesIO()
        enhanced.save(buf, format='JPEG', quality=quality)
        data = buf.getvalue()
        if len(data) <= MAX_BLOB_BYTES or quality <= 60:
            break
        quality -= 8

    thumb = enhanced.copy()
    thumb.thumbnail((500, 650))
    tbuf = io.BytesIO()
    thumb.save(tbuf, format='JPEG', quality=75)

    return data, tbuf.getvalue(), (left, top, right, bottom), enhanced.size


def connect(live, db_override=None):
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    if live:
        path = os.path.join(root, '.env.backup')
        line = next(l for l in open(path, encoding='utf-8')
                    if l.startswith('LIVE_DB_URL='))
        url = line.split('=', 1)[1].strip()
        m = re.match(r'mysql://([^:]+):([^@]+)@([^:/]+):(\d+)/(.+)', url)
        user, pwd, host, port, db = m.groups()
        return pymysql.connect(host=host, port=int(port), user=user,
                                password=pwd, database=db.split('?')[0],
                                charset='utf8mb4')
    env = {}
    for raw in open(os.path.join(root, '.env'), encoding='utf-8'):
        if '=' in raw and not raw.strip().startswith('#'):
            k, v = raw.split('=', 1)
            env[k.strip()] = v.strip()
    return pymysql.connect(host=env.get('DB_HOST', 'localhost'),
                            port=int(env.get('DB_PORT', 3306)),
                            user=env.get('DB_USER'), password=env.get('DB_PASSWORD'),
                            database=db_override or env.get('DB_NAME'), charset='utf8mb4')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('categories', nargs='+', help='catalogue_items.category values to process')
    ap.add_argument('--live', action='store_true', help='write to the live database')
    ap.add_argument('--dry', action='store_true', help='process only, write nothing')
    ap.add_argument('--db', help='a different database name, for trying it out')
    args = ap.parse_args()

    conn = None if args.dry else connect(args.live, args.db)
    where = 'DRY RUN - nothing will be written' if args.dry else (
        'LIVE DATABASE' if args.live else (args.db or 'local database'))
    print('Target:', where)
    print()

    cur = (connect(args.live, args.db) if args.dry else conn).cursor()
    placeholders = ','.join(['%s'] * len(args.categories))
    cur.execute(
        f'SELECT id, category, name, bytes FROM catalogue_items '
        f'WHERE category IN ({placeholders}) ORDER BY category, sort_order',
        args.categories,
    )
    rows = cur.fetchall()
    if not rows:
        print('No rows in those categories.')
        return 1

    for id_, cat, name, blob in rows:
        full, thumb, box, size = process(blob)
        print('  %-14s %-10s %s -> %s  %6.2f MB'
              % (cat, name, box, size, len(full) / 1048576))
        if conn:
            with conn.cursor() as w:
                w.execute('UPDATE catalogue_items SET bytes=%s, thumb=%s WHERE id=%s',
                          (full, thumb, id_))

    if conn:
        conn.commit()
        conn.close()

    print()
    print('%d page(s) processed.' % len(rows))
    if args.dry:
        print('Nothing was written.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
