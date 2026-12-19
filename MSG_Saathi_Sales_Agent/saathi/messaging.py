"""Conservative contact gate: opt-in, deduplication, approved templates, TLS, caps."""
import smtplib, ssl, json, re, webbrowser
from email.message import EmailMessage
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen
from datetime import datetime,timezone,timedelta
from .db import now,email_ok
from .router import Router

def template(c, lead, kind="intro"):
    brand=c.get("BRAND","MSG Saathi")
    greeting="Hello,"
    body=(f"{greeting}\n\nI'm the automated sales assistant for {brand}. "
          "We help businesses create professional websites and streamline customer enquiries. "
          "Would you like details or a short demo?")
    if kind=="followup":
        body=(f"{greeting}\n\nI'm following up from {brand}. "
              "If a website or customer-enquiry automation is relevant for your business, we'd be happy to discuss it. "
              "No problem if now isn't the right time.")
    if c.get("BOOKING_URL").startswith("https://"):
        body+="\n\nBooking link: "+c.get("BOOKING_URL")
    return body+"\n\nIf you prefer not to hear from us, reply STOP.\n"+c.get("SENDER_NAME",brand)

def eligible(db,lead,channel):
    if lead["demo"] or lead["suppression"]: return False,"demo or opted out"
    field,consent=("email","consent_email") if channel=="email" else ("phone","consent_wa")
    val=lead[field]
    if not val or not lead[consent]: return False,"missing contact or opt-in evidence"
    if db.one("SELECT contact FROM suppression WHERE contact=?",(val,)): return False,"suppressed contact"
    return True,""

def draft(db,c,model,lead):
    # Select a permitted channel first; no fallback to an unconsented channel.
    channel=("email" if lead["email"] and lead["consent_email"] else
             "whatsapp" if lead["phone"] and lead["consent_wa"] else
             "email" if lead["email"] else "whatsapp" if lead["phone"] else "manual")
    yes,reason=eligible(db,lead,channel) if channel!="manual" else (False,"no contact")
    body=template(c,lead); mode="template"
    # AI is for actionable suggestions and reviewed drafts, not unsupervised commitments.
    if model and not lead["demo"] and c.get("DRAFT_MODE","template")=="ai_review":
        try:
            custom=model.draft(lead)
            if custom:
                body=custom[:1600]+"\n\nIf you prefer not to hear from us, reply STOP."
                mode="manual"
        except Exception as exc:
            db.audit("llm_error",type(exc).__name__,lead["id"])
    status="approved" if yes and mode=="template" and c.yes("CAMPAIGN_APPROVED") else "draft"
    # WhatsApp always uses a separately approved platform template; never send an AI free-form draft.
    if channel=="whatsapp" and mode!="template": status="draft"
    with db.tx() as conn:
        cur=conn.execute("INSERT OR IGNORE INTO messages(lead_id,channel,kind,subject,body,status,approved,mode,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
        (lead["id"],channel,"intro","Website and customer enquiry support",body,status,int(status=="approved"),mode,now()))
    return cur.rowcount==1

def auto_approve_templates(db,c):
    if not c.yes("CAMPAIGN_APPROVED"):return 0
    approved=0
    for m in db.rows("SELECT * FROM messages WHERE status='draft' AND mode='template' AND kind IN ('intro','followup')"):
        lead=db.one("SELECT * FROM leads WHERE id=?",(m["lead_id"],))
        if m["channel"] not in ("email","whatsapp"):continue
        allowed,_=eligible(db,lead,m["channel"])
        if not allowed:continue
        with db.tx() as conn:
            cur=conn.execute("UPDATE messages SET status='approved',approved=1 WHERE id=? AND status='draft'",(m["id"],))
            approved+=cur.rowcount
    return approved

def schedule_followups(db,c):
    # One follow-up max, only for an explicitly opted-in recipient and only when there has been no reply.
    cutoff=(datetime.now(timezone.utc)-timedelta(hours=c.num("MIN_FOLLOWUP_HOURS",48,24,720))).isoformat(timespec="seconds")
    candidates=db.rows("""SELECT l.*,m.channel FROM leads l JOIN messages m ON l.id=m.lead_id
      WHERE m.kind='intro' AND m.status='sent' AND m.sent_at<=? AND l.stage='contacted'
      AND NOT EXISTS(SELECT 1 FROM replies r WHERE r.lead_id=l.id)""",(cutoff,))
    count=0
    for l in candidates:
        allowed,_=eligible(db,l,l["channel"])
        if not allowed or l["channel"]!="email": continue
        status="approved" if c.yes("CAMPAIGN_APPROVED") else "draft"
        with db.tx() as conn:
            cur=conn.execute("INSERT OR IGNORE INTO messages(lead_id,channel,kind,subject,body,status,approved,mode,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
              (l["id"],"email","followup","Re: Website and customer enquiry support",template(c,l,"followup"),
               status,int(status=="approved"),"template",now()))
            count+=cur.rowcount
    return count

def smtp_send(c,to,subject,body):
    c.require("SMTP_HOST","SMTP_USER","SMTP_PASSWORD","FROM_EMAIL")
    if not email_ok(to) or not email_ok(c.get("FROM_EMAIL")): raise ValueError("Invalid email")
    msg=EmailMessage(); msg["From"]=c.get("FROM_EMAIL"); msg["To"]=to
    msg["Subject"]=subject; msg.set_content(body)
    reply=c.get("REPLY_TO")
    if reply and email_ok(reply): msg["Reply-To"]=reply
    # Privacy and TLS: never allow plaintext credential transmission.
    ctx=ssl.create_default_context(); port=c.num("SMTP_PORT",587,1,65535)
    mode=c.get("SMTP_MODE","starttls")
    if mode=="ssl":
        server=smtplib.SMTP_SSL(c.get("SMTP_HOST"),port,timeout=20,context=ctx)
    elif mode=="starttls":
        server=smtplib.SMTP(c.get("SMTP_HOST"),port,timeout=20)
    else: raise ValueError("SMTP_MODE must be ssl or starttls")
    with server:
        if mode=="starttls": server.starttls(context=ctx)
        server.login(c.get("SMTP_USER"),c.get("SMTP_PASSWORD"))
        refused=server.send_message(msg)
        if refused: raise RuntimeError("SMTP declined recipient")
    return "smtp-accepted"

def wa_send(c,to):
    c.require("WA_ACCESS_TOKEN","WA_PHONE_NUMBER_ID","WA_API_VERSION","WA_TEMPLATE_NAME")
    version=c.get("WA_API_VERSION"); number_id=c.get("WA_PHONE_NUMBER_ID")
    if not re.fullmatch(r"v\d+\.\d+",version) or not number_id.isdigit(): raise ValueError("Invalid WA API version or number id")
    url=f"https://graph.facebook.com/{version}/{number_id}/messages"
    payload={"messaging_product":"whatsapp","to":to.lstrip("+"),"type":"template",
      "template":{"name":c.get("WA_TEMPLATE_NAME"),"language":{"code":c.get("WA_TEMPLATE_LANGUAGE","en_US")}}}
    req=Request(url,data=json.dumps(payload).encode(),headers={"Authorization":"Bearer "+c.get("WA_ACCESS_TOKEN"),"Content-Type":"application/json"})
    with urlopen(req,timeout=20) as response: result=json.load(response)
    return result["messages"][0]["id"]

def dispatch(db,c,live=False,smtp=smtp_send,whatsapp=wa_send):
    if not live or not c.yes("LIVE_SEND") or not c.yes("CAMPAIGN_APPROVED"): return 0
    router=Router(c)
    day=now()[:10]
    cap=c.num("DAILY_SEND_CAP",10,1,100)
    followcap=c.num("DAILY_FOLLOWUP_CAP",3,0,20)
    sent=0
    for m in db.rows("SELECT * FROM messages WHERE status='approved' AND approved=1 ORDER BY id"):
        l=db.one("SELECT * FROM leads WHERE id=?",(m["lead_id"],))
        if m["channel"] not in ("email","whatsapp"): continue
        allowed,reason=eligible(db,l,m["channel"])
        if not allowed: continue
        contact=l["email" if m["channel"]=="email" else "phone"]
        try:
            profile_id,profile=router.resolve(db,l["id"],m["channel"])
        except ValueError as exc:
            db.audit("route_needs_review",str(exc),l["id"])
            continue
        # A single contact may appear on multiple business records; never repeat the same kind.
        # Reserve message and enforce caps atomically. An uncertain send needs manual reconciliation.
        with db.tx() as conn:
            conn.execute("BEGIN IMMEDIATE")
            current=conn.execute("SELECT status FROM messages WHERE id=?",(m["id"],)).fetchone()
            if current[0]!="approved": continue
            total=conn.execute("SELECT COUNT(*) FROM messages WHERE (status IN ('sent','sending','uncertain')) AND substr(sent_at,1,10)=?",(day,)).fetchone()[0]
            if total>=cap: break
            if m["kind"]=="followup":
                f=conn.execute("SELECT COUNT(*) FROM messages WHERE kind='followup' AND status IN ('sent','sending','uncertain') AND substr(sent_at,1,10)=?",(day,)).fetchone()[0]
                if f>=followcap: continue
            col="email" if m["channel"]=="email" else "phone"
            # Also keep one initial outreach per business even if both channels are authorized.
            duplicate=conn.execute(f"SELECT 1 FROM messages m JOIN leads l ON m.lead_id=l.id WHERE ((l.{col}=? AND m.channel=?) OR l.id=?) AND m.kind=? AND m.status IN ('sent','sending','uncertain')",(contact,m["channel"],l["id"],m["kind"])).fetchone()
            if duplicate: continue
            if conn.execute("SELECT 1 FROM suppression WHERE contact=?",(contact,)).fetchone(): continue
            conn.execute("UPDATE messages SET status='sending',sent_at=?,sender_profile=? WHERE id=?",(now(),profile_id,m["id"]))
        try:
            if m["channel"]=="email":
                remote=smtp(profile,contact,m["subject"],m["body"])
            else:
                if m["mode"]!="template" or m["kind"]!="intro":
                    raise ValueError("WhatsApp requires configured approved template")
                remote=whatsapp(profile,contact)
        except Exception as exc:
            with db.tx() as conn:
                conn.execute("UPDATE messages SET status='uncertain',error=? WHERE id=?",(type(exc).__name__,m["id"]))
            db.audit("send_needs_reconciliation",type(exc).__name__,l["id"])
            continue
        with db.tx() as conn:
            conn.execute("UPDATE messages SET status='sent',remote_id=? WHERE id=?",(str(remote)[:200],m["id"]))
            if l["stage"] in ("discovered","qualified","research","contacted"):
                conn.execute("UPDATE leads SET stage='contacted',updated_at=? WHERE id=?",(now(),l["id"]))
        db.audit("send_accepted",m["channel"],l["id"]);sent+=1
    return sent

def open_draft(db,id):
    m=db.one("SELECT * FROM messages WHERE id=?",(id,))
    if not m: raise ValueError("Message not found")
    lead=db.one("SELECT * FROM leads WHERE id=?",(m["lead_id"],))
    if m["status"] not in ("draft","approved"): raise ValueError("Draft is not active")
    allowed,reason=eligible(db,lead,m["channel"]) if m["channel"] in ("email","whatsapp") else (False,"no contact")
    if not allowed: raise ValueError(reason)
    if m["channel"]=="whatsapp":
        url="https://wa.me/"+lead["phone"].lstrip("+")+"?"+urlencode({"text":m["body"]})
    else:
        url="mailto:"+quote(lead["email"],safe="@")+"?"+urlencode({"subject":m["subject"],"body":m["body"]})
    webbrowser.open(url)  # Compose only; never click Send.
