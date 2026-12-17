"""
Turn the office's catalogue PDFs into the design gallery.

    python scripts/import-catalogue.py "C:\\Users\\user\\Desktop\\arabella"
    python scripts/import-catalogue.py "<folder>" --live      # writes to the live DB
    python scripts/import-catalogue.py "<folder>" --dry       # renders, writes nothing

Why this exists rather than an upload button: seven of the eight volumes are
over 4.5MB, which is the largest request Vercel will pass to the app at all.
They cannot be uploaded through the portal no matter what the form allows, so
they are rendered here and written straight to the database.

One row per page. Each page is a grid of designs with their codes printed
under them - AKM-056, AKM-057 - so a customer zooms a page and quotes the code
they want. Cutting every motif out separately would be the next step up and is
not needed for that.

Re-running replaces a volume's pages rather than adding a second copy, so a
corrected PDF can simply be put through again.
"""
import argparse
import io
import os
import re
import sys

try:
    import pymupdf
except ImportError:  # older wheels only expose the deprecated name
    import fitz as pymupdf

import pymysql


# Two sizes, because one cannot serve both jobs.
#
# The full picture is opened and zoomed into, and a type catalogue that goes
# soft under a closer look is no use - 140dpi, where this started, broke up on
# the font pages the moment anybody enlarged one. 200 holds on any screen;
# 300 was chosen so a customer can go right into a single flourish without it
# softening. It costs about 95MB across the 141 pages against 54 at 200.
#
# The thumbnail exists because that full picture is ~400KB and the grid shows
# a hundred and forty of them in tiles 230 pixels wide: a customer browsing
# would have pulled down 54MB to look at thumbnails. 56dpi is twice the tile's
# width, which is what a sharp screen wants, and a fifteenth of the weight.
DPI = 300
JPEG_QUALITY = 82
THUMB_DPI = 56
THUMB_QUALITY = 72

# The four shelves the font catalogue is cut into. The client sends one PDF
# per shelf and a fifth that is all four bound together; the fifth is the
# download at the top of the page and its pages are the same pages, so it is
# not rendered into the gallery twice - see SKIP_WHOLE_LIBRARY below.
#
# Sans Serif is tested before Serif on purpose: "SANS SERIF FONTS.pdf" ends
# in the word serif too, and the wrong order would file every sans-serif page
# under Serif without anybody noticing until the counts were read.
FONT_SHELVES = [
    ('sans serif', 'Sans Serif'),
    ('sans-serif', 'Sans Serif'),
    ('serif', 'Serif'),
    ('script', 'Script'),
    ('display', 'Display & Decorative'),
    ('decorative', 'Display & Decorative'),
]

# The bound-together volume. It is the file behind "Download the complete
# font library" and nothing else.
SKIP_WHOLE_LIBRARY = 'library'


# MEDIUMBLOB's actual ceiling, with a little room to spare. Catalogue pages
# at 300dpi sit nowhere near this - until a chart printed at poster size
# (Wax Seal Chart's second page is 39.5in x 52.4in) renders to 18MB and the
# whole file's import dies on one oversized page. Shrinking that one page
# alone, rather than lowering DPI for everybody, keeps every normal page at
# full sharpness.
MAX_BLOB_BYTES = 16 * 1024 * 1024 - 65536

# Rendering at the requested DPI needs the WHOLE raw bitmap in memory before
# it is ever compressed - for Wax Seal Chart's 39.5in x 52.4in second page,
# that is ~560MB for one page, and asking for it outright failed outright
# with a malloc error on a machine that otherwise had gigabytes free. Pick a
# starting DPI that keeps the raw bitmap under this many pixels, so the first
# attempt is one mupdf can actually allocate; the loop below still shrinks
# further if even that does not fit a MEDIUMBLOB.
SAFE_START_PIXELS = 40_000_000


def render_fitting(page, dpi, quality):
    """Render a page to JPEG, stepping the DPI down if it will not fit in a
    MEDIUMBLOB. Byte size scales with pixel area, i.e. with dpi squared, so
    one shrink is usually enough; the loop is there for the rare page that
    still does not fit after the first guess."""
    rect = page.rect
    if rect.width > 0 and rect.height > 0:
        safe_dpi = 72 * (SAFE_START_PIXELS / (rect.width * rect.height)) ** 0.5
        dpi = min(dpi, max(72, int(safe_dpi)))

    while True:
        blob = page.get_pixmap(dpi=dpi).tobytes('jpg', jpg_quality=quality)
        if len(blob) <= MAX_BLOB_BYTES or dpi <= 72:
            return blob, dpi
        dpi = max(72, int(dpi * (MAX_BLOB_BYTES / len(blob)) ** 0.5 * 0.95))


def font_shelf(low):
    """Which shelf a font PDF belongs on, or an empty string when it does not say."""
    for word, shelf in FONT_SHELVES:
        if word in low:
            return shelf
    return ''


# Which volume each file belongs to, and what to call it. Taken from the file
# names the office actually uses, so dropping a new "Arabella-Borders_Vol 2"
# into the folder needs no code change.
def classify(filename):
    stem = os.path.splitext(os.path.basename(filename))[0]
    low = stem.lower()

    if 'order' in low and 'form' in low:
        return 'Order Form', ''
    for word, category in (('border', 'Borders'), ('font', 'Fonts'),
                           ('monogram', 'Monograms'), ('motif', 'Motifs'),
                           ('pattern', 'Patterns'), ('wax seal', 'Wax Seal'),
                           ('ribbon', 'Ribbon'), ('rhinestone', 'Rhinestone')):
        if word in low:
            # A font file says which shelf it is, and the shelf is also what
            # its pages are called - "Serif / Page 3" rather than "Vol 2 /
            # Page 3", which told a customer nothing about what was on it.
            shelf = font_shelf(low) if category == 'Fonts' else ''
            if shelf:
                return category, shelf
            # The volume, where the name carries one: Fonts has three files and
            # "Fonts - Page 3" three times over would be unreadable.
            vol = re.search(r'vol[\s_-]*([0-9]+)', low)
            label = ''
            if vol:
                label = 'Vol ' + vol.group(1)
                if 'kpc' in low:
                    label = 'KPC ' + label
            return category, label
    return 'Motifs', stem


def connect(live, db_override=None):
    """The live database only when asked for it in so many words."""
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
    ap.add_argument('folder')
    ap.add_argument('--live', action='store_true', help='write to the live database')
    ap.add_argument('--dry', action='store_true', help='render only, write nothing')
    ap.add_argument('--db', help='a different database name, for trying it out')
    ap.add_argument('--retire-old-fonts', action='store_true',
                    help='delete font pages that belong to no shelf '
                         '(the Vol 1 / Vol 2 / KPC volumes the four replace)')
    args = ap.parse_args()

    pdfs = sorted(f for f in os.listdir(args.folder) if f.lower().endswith('.pdf'))
    if not pdfs:
        print('No PDFs in', args.folder)
        return 1

    conn = None if args.dry else connect(args.live, args.db)
    where = 'DRY RUN - nothing will be written' if args.dry else (
        'LIVE DATABASE' if args.live else (args.db or 'local database'))
    print('Target:', where)
    print()

    total_pages = 0
    total_bytes = 0
    # One counter across the whole run, not the page number. Fonts has three
    # volumes, and ordering by page would interleave them - every volume's
    # page 1 together, then every page 2. Files are walked in name order, so
    # this keeps each volume whole and its pages in sequence.
    position = 0

    for pdf in pdfs:
        path = os.path.join(args.folder, pdf)
        category, label = classify(pdf)
        # The whole library is the four shelves bound together. Rendering it
        # as well would put every page in the gallery twice.
        if (category == 'Fonts' and SKIP_WHOLE_LIBRARY in pdf.lower()
                and not font_shelf(pdf.lower())):
            print('  %-38s %-11s skipped: the bound library, which is the '
                  'download at the top of the page' % (pdf[:38], category))
            continue
        doc = pymupdf.open(path)

        # A volume is replaced, not added to. Running this twice on the same
        # folder would otherwise leave every page in the gallery twice.
        if conn:
            with conn.cursor() as cur:
                cur.execute('DELETE FROM catalogue_items WHERE category = %s AND file_name LIKE %s',
                            (category, pdf + ':%'))

        pages = 0
        size = 0
        for i, page in enumerate(doc, start=1):
            blob, used_dpi = render_fitting(page, DPI, JPEG_QUALITY)
            if used_dpi < DPI:
                print('    page %d is oversized at %ddpi (%s) - rendered at %ddpi instead'
                      % (i, DPI, page.rect, used_dpi))
            small = page.get_pixmap(dpi=THUMB_DPI).tobytes('jpg', jpg_quality=THUMB_QUALITY)
            size += len(blob) + len(small)
            name = ('%s · Page %d' % (label, i)) if label else ('Page %d' % i)

            shelf = font_shelf(pdf.lower()) if category == 'Fonts' else ''
            if conn:
                with conn.cursor() as cur:
                    cur.execute(
                        'INSERT INTO catalogue_items '
                        '(category, sub_category, name, code, file_name, mime_type, '
                        ' bytes, thumb, sort_order, is_active) '
                        'VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,1)',
                        (category, shelf or None, name, '', '%s:%d' % (pdf, i),
                         'image/jpeg', blob, small, position))
            position += 1
            pages += 1

        doc.close()
        total_pages += pages
        total_bytes += size
        print('  %-38s %-11s %3d pages  %6.1f MB'
              % (pdf[:38], category, pages, size / 1048576))

    # THE VOLUMES THE SHELVES REPLACE. The client asked for the old font
    # pages to go: they are the previous cut of the same library, and a
    # customer seeing both would quote a code from a catalogue the office no
    # longer prints. Asked for in so many words rather than done quietly,
    # because it deletes rows.
    if conn and args.retire_old_fonts:
        with conn.cursor() as cur:
            cur.execute('DELETE FROM catalogue_items '
                        ' WHERE category = %s AND (sub_category IS NULL OR sub_category = %s)',
                        ('Fonts', ''))
            print()
            print('  retired %d font page(s) that belong to no shelf' % cur.rowcount)

    if conn:
        conn.commit()
        conn.close()

    print()
    print('%d pages, %.1f MB' % (total_pages, total_bytes / 1048576))
    if args.dry:
        print('Nothing was written.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
