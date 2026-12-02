"""The figures the client gave, on the chips. Local and live.

She sent them on WhatsApp on 1 December: sans serif 125+, serif 195+,
script 355+, decorative/display 75+, "and please write + after each
quantity". They are higher than what the PDFs show (194 / 71 / 156 / 76
specimens counted off the pages) - she is counting what the library holds,
not what is printed in these four books, and the number on the page is hers
to say.

The total follows from hers, so it stays her number too: 750+.

    python scripts/set-font-counts.py           # this machine
    python scripts/set-font-counts.py --live    # the live database

Change the figures in COUNTS below when the office sends new ones. It is a
row per shelf, not code on the page, so nothing has to be deployed - but
keeping the script means the next change is one line and leaves a record of
who asked for what.
"""
import io
import re
import sys

import pymysql

ROOT = 'd:/E-Marketing All Projects/arabella-paper-fms (1)'

COUNTS = {
    'serif': '195+ fonts',
    'sans-serif': '125+ fonts',
    'script': '355+ fonts',
    'display': '75+ fonts',
    'library': '750+ fonts in all',
}


def connect(live):
    if live:
        line = next(l for l in io.open(ROOT + '/.env.backup', encoding='utf-8')
                    if l.startswith('LIVE_DB_URL='))
        m = re.match(r'mysql://([^:]+):([^@]+)@([^:/]+):(\d+)/([^?\s]+)',
                     line.split('=', 1)[1].strip())
        u, p, h, port, db = m.groups()
        return pymysql.connect(host=h, port=int(port), user=u, password=p,
                               database=db, charset='utf8mb4')
    env = {}
    for raw in io.open(ROOT + '/.env', encoding='utf-8'):
        if '=' in raw and not raw.strip().startswith('#'):
            k, v = raw.split('=', 1)
            env[k.strip()] = v.strip()
    return pymysql.connect(host=env.get('DB_HOST', '127.0.0.1'),
                           port=int(env.get('DB_PORT', 3306)),
                           user=env.get('DB_USER'), password=env.get('DB_PASSWORD'),
                           database=env.get('DB_NAME'), charset='utf8mb4')


live = '--live' in sys.argv
c = connect(live)
print('Target:', 'LIVE database' if live else 'local database')
with c.cursor() as cur:
    for shelf, text in COUNTS.items():
        cur.execute('UPDATE font_library SET count_text = %s, updated_by = %s WHERE shelf = %s',
                    (text, 'ojaswini-1-dec', shelf))
    cur.execute('SELECT shelf, label, count_text FROM font_library ORDER BY sort_order')
    for row in cur.fetchall():
        print('  ', row)
c.commit()
c.close()
print('done')
