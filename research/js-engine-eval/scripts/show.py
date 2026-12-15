import sys, json
for l in sys.stdin:
    if l.startswith('@@'):
        d = json.loads(l[2:]); print(d['name'], d['unit'], [round(x, 2) for x in d['samples']])
    else:
        print(l.rstrip()[:300])
