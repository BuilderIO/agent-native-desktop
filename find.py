import re,os,sys
# every place that handles typed text by itself: show it, and mark the ones that stop after the first text
for app in sorted(os.listdir('src')):
    hits=[]
    for r,d,fs in os.walk('src/'+app):
        if '/target' in r or '/.git' in r: continue
        for f in fs:
            if not f.endswith('.rs') or 'test' in f: continue
            p=os.path.join(r,f)
            if '/tests' in p: continue
            L=open(p,errors='replace').read().split('\n'); cut=next((i for i,l in enumerate(L) if re.match(r'\s*#\[cfg\(test\)\]',l) and i+1<len(L) and 'mod' in L[i+1]),len(L))
            for i,l in enumerate(L[:cut]):
                if re.search(r'(Event::Text\(|ImeEvent::Commit)',l) and not re.search(r'push\(|vec!\[|=> *\(?"|event\(',l):
                    b='\n'.join(L[i:i+14]); stop=re.search(r'\b(return|break|find_map|find\(|next\(\)|last\(\)|any\()',b)
                    hits.append((p[4:],i+1,bool(stop),L[max(0,i-3):i+14]))
    print(f'##### {app}: {len(hits)} places, {sum(h[2] for h in hits)} that may stop early')
    for p,n,s,c in hits:
        if s: print(f'--- {p}:{n}'); print('\n'.join('    '+x[:170] for x in c))
