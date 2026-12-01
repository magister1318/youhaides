import sys,json
for line in sys.stdin:
    line=line.rstrip()
    sp=line.find(' {')
    if sp<0: print(line[:260]); continue
    name=line[:sp]
    try: d=json.loads(line[sp+1:])
    except Exception: print(line[:260]); continue
    out=[]
    if d['docOverflow']: out.append('DOC-OVERFLOW')
    for g in d['dialogs']:
        out.append('%s %dx%d@%d,%d small=%d%s%s'%(g['cls'][:18],g['w'],g['h'],g['x'],g['y'],g['smallTargets'],' HOVER' if g['hOverflow'] else '',' off=%s'%g['offscreen'] if g['offscreen'] else ''))
    print(name,'|',' ; '.join(out))
