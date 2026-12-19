"""Read-only offline dashboard and real funnel metrics."""
import html,csv,json
from datetime import datetime,timezone,timedelta
from .db import now

def esc(v):return html.escape(str(v or ""))
def excel_safe(v):
    s=str(v or "")
    return "'"+s if s.lstrip().startswith(("=","+","-","@")) else s

def metrics(db,c):
    cutoff=(datetime.now(timezone.utc)-timedelta(hours=1)).isoformat(timespec="seconds")
    q=db.one("""SELECT COUNT(DISTINCT e.lead_id) n FROM events e JOIN leads l ON l.id=e.lead_id
      WHERE kind='qualified' AND ts>=? AND l.demo=0""",(cutoff,))["n"]
    candidates=db.one("""SELECT COUNT(DISTINCT e.lead_id) n FROM events e JOIN leads l ON l.id=e.lead_id
      WHERE kind='discovered' AND ts>=? AND l.demo=0""",(cutoff,))["n"]
    m={"candidates_added_last_hour":candidates,"candidate_hourly_goal":c.num("TARGET_CANDIDATES_PER_HOUR",1000,1,1000),
      "qualified_last_hour":q,"qualified_hourly_goal":c.num("TARGET_QUALIFIED_PER_HOUR",10,1,1000)}
    for key,where in {"real_prospects":"1=1","qualified_pipeline":"stage='qualified'","interested":"stage='interested'",
      "meetings_booked":"stage='meeting_booked'","closed_paid":"stage='closed_won'","opted_out":"suppression=1"}.items():
        m[key]=db.one("SELECT COUNT(*) n FROM leads WHERE demo=0 AND "+where)["n"]
    m["sent_accepted"]=db.one("SELECT COUNT(*) n FROM messages m JOIN leads l ON l.id=m.lead_id WHERE m.status='sent' AND l.demo=0")["n"]
    m["pending_drafts"]=db.one("SELECT COUNT(*) n FROM messages m JOIN leads l ON l.id=m.lead_id WHERE m.status IN ('draft','approved') AND l.demo=0")["n"]
    m["uncertain_sends"]=db.one("SELECT COUNT(*) n FROM messages WHERE status='uncertain'")["n"]
    m["demo_records"]=db.one("SELECT COUNT(*) n FROM leads WHERE demo=1")["n"]
    return m

def report(db,c,path):
    ms=metrics(db,c)
    leads=db.rows("SELECT id,company,city,category,score,stage,source_url,reason,demo,(SELECT notes FROM insights WHERE lead_id=leads.id) AS insight,(SELECT observation FROM website_audits WHERE lead_id=leads.id) AS audit FROM leads ORDER BY demo,score DESC,id LIMIT 500")
    msgs=db.rows("SELECT m.id,l.company,m.channel,m.kind,m.status,m.body,l.demo,m.sender_profile FROM messages m JOIN leads l ON l.id=m.lead_id ORDER BY m.id DESC LIMIT 100")
    cards="".join(f'<div class="metric"><b>{esc(v)}</b><span>{esc(k.replace("_"," ").title())}</span></div>' for k,v in ms.items())
    rows="".join("<tr>"+"".join(f"<td>{esc(l[k])}</td>" for k in ("id","company","category","city","score","stage","reason","source_url","insight","audit"))+f"<td>{'DEMO' if l['demo'] else 'REAL'}</td></tr>" for l in leads)
    drafts="".join(f"<article><strong>#{x['id']} · {esc(x['company'])} · {esc(x['channel'])} · {esc(x['sender_profile'])} · {esc(x['status'])}</strong><p>{esc(x['body'])}</p></article>" for x in msgs)
    doc=f"""<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1">
<title>MSG Saathi Sales Agent</title><style>body{{font:15px system-ui;background:#f4f6f9;color:#182638;margin:0}}main{{max-width:1250px;margin:auto;padding:28px}}header{{padding:24px 0;border-bottom:1px solid #ccd5df}}h1{{font-size:32px;margin:0}}h2{{margin-top:32px}}small{{color:#526476}}.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-top:24px}}.metric,article{{background:white;border:1px solid #d8e0e8;padding:18px;border-radius:12px}}.metric b{{display:block;font-size:29px;color:#174e6a}}.metric span{{color:#526476}}table{{width:100%;border-collapse:collapse;background:white}}th,td{{padding:12px;text-align:left;border-bottom:1px solid #e2e7ee;vertical-align:top;overflow-wrap:anywhere}}th{{color:#36526c;background:#e8eef5}}.scroll{{overflow-x:auto}}article{{margin-bottom:8px}}p{{white-space:pre-wrap;overflow-wrap:anywhere}}</style></head><body><main><header><h1>MSG Saathi · Sales Agent</h1><small>Local CRM snapshot · {esc(now())} UTC · Real leads and simulated records are separated. Sent means provider accepted, not delivered or paid.</small></header><div class=grid>{cards}</div><h2>Lead pipeline</h2><div class=scroll><table><thead><tr><th>ID</th><th>Business</th><th>Category</th><th>City</th><th>Score</th><th>Stage</th><th>Reason</th><th>Evidence source</th><th>AI research suggestion</th><th>Site observation</th><th>Data</th></tr></thead><tbody>{rows}</tbody></table></div><h2>Outreach queue</h2>{drafts}</main></body></html>"""
    path.parent.mkdir(parents=True,exist_ok=True);path.write_text(doc,encoding="utf-8")
    return path

def export(db,path):
    rows=db.rows("""SELECT id,company,category,city,website,source_url,signal,evidence,score,stage,reason
      FROM leads WHERE demo=0 ORDER BY score DESC,id""")
    path.parent.mkdir(parents=True,exist_ok=True)
    keys=["id","company","category","city","website","source_url","signal","evidence","score","stage","reason"]
    with path.open("w",encoding="utf-8-sig",newline="") as f:
        w=csv.DictWriter(f,fieldnames=keys);w.writeheader()
        w.writerows([{k:excel_safe(r[k]) for k in keys} for r in rows])
    return path
