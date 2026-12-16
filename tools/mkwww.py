"""Copy the story web pages into the app bundle (www/) for offline use.
- strips the admin layout-sync tool
- replaces Google Fonts with bundled font files
"""
import os,re,shutil,glob
SRC='/home/claude/book/app';ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)));DST=os.path.join(ROOT,'www')
if os.path.exists(DST): shutil.rmtree(DST)
shutil.copytree(SRC,DST,ignore=shutil.ignore_patterns('*.bak*','*.py','__pycache__'))
# unused files (not referenced by any page)
for r in ['covers/deco.jpg','covers/bdeco.jpg','covers/gdeco.jpg','covers/sdeco.jpg','covers/pdeco.jpg','deco/pw/basket.webp','deco/pw/basket_empty.webp','deco/pw/tteok.webp','pdeco/bg/inside.jpg']:
    q=os.path.join(DST,r)
    if os.path.exists(q): os.remove(q)
# fonts
fd=os.path.join(DST,'fonts');os.makedirs(fd,exist_ok=True);css=[]
for pkg in ('jua','gowun-dodum'):
    base=os.path.join(ROOT,'node_modules/@fontsource',pkg)
    c=open(os.path.join(base,'index.css')).read()
    c=re.sub(r",\s*url\(\./files/[^)]+\.woff\) format\('woff'\)",'',c).replace('./files/','./')
    css.append(c)
    for f in glob.glob(os.path.join(base,'files','*.woff2')): shutil.copy(f,fd)
open(os.path.join(fd,'fonts.css'),'w').write('\n'.join(css))
link=re.compile(r'<link[^>]*fonts\.googleapis\.com[^>]*>')
pre=re.compile(r'<link[^>]*fonts\.gstatic\.com[^>]*>|<link[^>]*rel="preconnect"[^>]*googleapis[^>]*>')
n=0
for f in glob.glob(os.path.join(DST,'**','*.html'),recursive=True):
    s=open(f).read();rel=os.path.relpath(fd,os.path.dirname(f)).replace(os.sep,'/')
    s=pre.sub('',s);s,k=link.subn(f'<link rel="stylesheet" href="{rel}/fonts.css">',s)
    s=re.sub(r'<script id="dbsync">.*?</script>','',s,flags=re.S)
    assert 'dbsync' not in s and 'googleapis' not in s,(f)
    open(f,'w').write(s);n+=1
print('pages',n,'files',sum(len(x[2]) for x in os.walk(DST)))
