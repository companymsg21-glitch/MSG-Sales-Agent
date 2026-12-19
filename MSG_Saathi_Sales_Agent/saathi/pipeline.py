import time
from datetime import timedelta, datetime,timezone
from .db import now
from .discovery import retrieve
from .qualification import assess,bant
from .llm import Model
from .messaging import draft,schedule_followups,dispatch,auto_approve_templates
from .replies import poll_imap
from .audit import audit_pending
from .router import Router

def qualify(db):
    count=0
    for l in db.rows("SELECT * FROM leads WHERE stage IN ('discovered','research','qualified') AND suppression=0"):
        score,reason,fit=assess(l)
        stage="qualified" if fit else "research"
        with db.tx() as conn:
            conn.execute("UPDATE leads SET score=?,reason=?,stage=?,updated_at=? WHERE id=?",
              (score,reason,stage,now(),l["id"]))
        if fit and l["stage"]!="qualified" and not l["demo"]:
            db.audit("qualified",reason,l["id"]);count+=1
    return count

def cycle(db,c,discover=True,live=False,demo=False):
    started=time.monotonic();added=qualified=drafted=sent=errors=0
    limit=c.num("MAX_BATCH",1000,1,1000)
    if discover:
        try:
            rows=retrieve(c)
            # Scan past existing rows so later runs are not starved.
            for item in rows:
                _,new=db.add(item,demo=demo)
                added+=int(new)
                if added>=limit:break
        except Exception as exc:
            db.audit("source_error",type(exc).__name__);errors+=1
            print("Discovery failed:",type(exc).__name__)
    qualified=qualify(db)
    if not demo: audit_pending(db,c)
    model=Model(c)
    if c.yes("AI_RESEARCH") and c.yes("ALLOW_CLOUD_AI") and not demo:
        for lead in db.rows("""SELECT * FROM leads l WHERE stage='qualified' AND demo=0
            AND NOT EXISTS(SELECT 1 FROM insights i WHERE i.lead_id=l.id) ORDER BY score DESC LIMIT ?""",(limit,)):
            try:
                note=model.research(lead)
                if note:
                    with db.tx() as conn:conn.execute("INSERT OR IGNORE INTO insights VALUES(?,?,?)",(lead["id"],note[:2000],now()))
            except Exception as exc:db.audit("research_error",type(exc).__name__,lead["id"]);errors+=1
    items=db.rows("""SELECT * FROM leads l WHERE stage='qualified' AND suppression=0
      AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.lead_id=l.id AND m.kind='intro' AND m.status!='cancelled')
      ORDER BY demo,score DESC,id LIMIT ?""",(limit,))
    for l in items:
        try: drafted+=int(draft(db,c,model,l))
        except Exception as exc:
            db.audit("draft_error",type(exc).__name__,l["id"]);errors+=1
    if not demo:
        try:
            for profile_id,profile in Router(c).email_inboxes():
                try: poll_imap(db,profile,profile_id)
                except Exception as exc: db.audit("imap_error",profile_id+":"+type(exc).__name__);errors+=1
        except Exception as exc:db.audit("router_error",type(exc).__name__);errors+=1
    drafted+=schedule_followups(db,c)
    auto_approve_templates(db,c)
    if not demo and c.yes("AUTO_SEND"):sent=dispatch(db,c,live)
    with db.tx() as conn:
        conn.execute("INSERT INTO runs(ts,discovered,qualified,drafted,sent,errors,duration_ms) VALUES(?,?,?,?,?,?,?)",
             (now(),added,qualified,drafted,sent,errors,int((time.monotonic()-started)*1000)))
    return {"discovered":added,"qualified_new_real":qualified,"drafted":drafted,"sent_accepted":sent,"errors":errors}
