"""Optional bounded public-site health observations. No scraping of contacts or private pages."""
import socket,ipaddress,ssl
from urllib.parse import urlsplit,urlunsplit
from urllib.request import Request,build_opener,HTTPRedirectHandler,HTTPSHandler
from urllib.error import HTTPError
from urllib.robotparser import RobotFileParser
from html.parser import HTMLParser
from .db import now

UA="MSG-Saathi-Sales-Agent/1.0"
def validate(url):
    p=urlsplit(url)
    if p.scheme not in ("https","http") or p.username or p.password or not p.hostname:
        raise ValueError("Only ordinary public HTTP(S) URLs")
    if p.port not in (None,80,443):raise ValueError("Nonstandard port refused")
    addresses=socket.getaddrinfo(p.hostname,p.port or (443 if p.scheme=="https" else 80))
    if not addresses or any(not ipaddress.ip_address(item[4][0]).is_global for item in addresses):
        raise ValueError("Nonpublic host refused")
    return p

class Redirect(HTTPRedirectHandler):
    max_redirections=3
    def redirect_request(self,req,fp,code,msg,headers,newurl):
        validate(newurl)
        return super().redirect_request(req,fp,code,msg,headers,newurl)

class Page(HTMLParser):
    def __init__(self):
        super().__init__();self.title="";self.in_title=False;self.viewport=False
    def handle_starttag(self,tag,attrs):
        d=dict(attrs)
        if tag=="title":self.in_title=True
        if tag=="meta" and d.get("name","").lower()=="viewport":self.viewport=True
    def handle_endtag(self,tag):
        if tag=="title": self.in_title=False
    def handle_data(self,data):
        if self.in_title:self.title=(self.title+data)[:180]

def inspect_website(url):
    p=validate(url);opener=build_opener(Redirect(),HTTPSHandler(context=ssl.create_default_context()))
    robots=urlunsplit((p.scheme,p.netloc,"/robots.txt","",""))
    parser=RobotFileParser()
    try:
        with opener.open(Request(robots,headers={"User-Agent":UA}),timeout=8) as r:
            parser.parse(r.read(100000).decode("utf-8",errors="replace").splitlines())
        if not parser.can_fetch(UA,url): return "Site robots.txt disallows audit; no page requested"
    except HTTPError as e:
        if e.code not in (404,410):return f"Robots policy unavailable (HTTP {e.code}); skipped"
    except Exception:return "Robots policy unavailable; skipped"
    try:
        with opener.open(Request(url,headers={"User-Agent":UA,"Accept":"text/html"}),timeout=10) as r:
            if "html" not in r.headers.get("Content-Type","").lower():
                return f"HTTP {r.status}; non-HTML response"
            chunk=r.read(200000).decode("utf-8",errors="replace")
            page=Page();page.feed(chunk)
            # An incomplete sample can miss tags. Avoid treating as a proven defect.
            return f"HTTP {r.status}; title observed: {page.title.strip() or 'not observed'}; viewport: {'present' if page.viewport else 'not seen in sampled HTML'}"
    except HTTPError as e:return f"HTTP {e.code} observed once; may be temporary or access restriction"
    except Exception:return "Site request did not complete; no conclusion about site quality"

def audit_pending(db,c):
    if not c.yes("WEBSITE_AUDIT"):return 0
    limit=c.num("WEBSITE_AUDIT_LIMIT",5,1,20);done=0;seen=set()
    for l in db.rows("""SELECT * FROM leads l WHERE demo=0 AND website!='' AND NOT EXISTS(
      SELECT 1 FROM website_audits a WHERE a.lead_id=l.id) ORDER BY score DESC LIMIT ?""",(limit,)):
        try:
            host=urlsplit(l["website"]).hostname
            if host in seen:continue
            seen.add(host)
            result=inspect_website(l["website"])
        except Exception as e:result=f"Audit skipped ({type(e).__name__})"
        with db.tx() as conn:conn.execute("INSERT OR IGNORE INTO website_audits VALUES(?,?,?)",(l["id"],result[:1000],now()))
        done+=1
    return done
