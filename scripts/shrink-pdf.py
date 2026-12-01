"""Re-cut the bound library so Google will hand it over without a warning.

Google Drive refuses to virus-scan anything over about 100MB and shows a
"download anyway" page instead. The bound library is 152MB, so the one
button the client asked for by name landed on that page. The four shelves
are all under the limit and are untouched.

So the pages are re-rendered at a lower resolution and written to a new PDF.
Nothing is dropped and the order is kept - it is the same book, printed on
lighter paper.

    python shrink-library.py <in.pdf> <out.pdf> [dpi] [quality]

200dpi is the default: a type specimen has to survive being enlarged on
screen, and at 150 the finer scripts start to break up.
"""
import os
import sys

import pymupdf

src, out = sys.argv[1], sys.argv[2]
dpi = int(sys.argv[3]) if len(sys.argv) > 3 else 200
quality = int(sys.argv[4]) if len(sys.argv) > 4 else 80

doc = pymupdf.open(src)
new = pymupdf.open()
for i, page in enumerate(doc, start=1):
    pix = page.get_pixmap(dpi=dpi)
    jpg = pix.tobytes('jpg', jpg_quality=quality)
    pix = None
    sheet = new.new_page(width=page.rect.width, height=page.rect.height)
    sheet.insert_image(sheet.rect, stream=jpg)
    if i % 20 == 0:
        print('  %d pages...' % i, flush=True)
new.save(out, garbage=4, deflate=True)
print('%d pages, %.1f MB -> %.1f MB  (%d dpi, q%d)' % (
    len(doc), os.path.getsize(src) / 1048576, os.path.getsize(out) / 1048576, dpi, quality))
new.close()
doc.close()
